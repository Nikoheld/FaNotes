// A worker whose postMessage throws must not stay "busy" for good: the idle shutdown (which frees the ~400 MB model
// heap) only runs when no request is in flight.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const stubWorker = {
  name: 'stub-trocr-worker',
  enforce: 'pre',
  resolveId: (id) => (id.includes('trocrWorker?worker') ? '\0stub-worker' : null),
  load: (id) => (id === '\0stub-worker'
    ? 'export default class { constructor() { (globalThis.__workers ??= []).push(this) } postMessage() { throw new Error("DataCloneError") } terminate() { this.terminated = true } }'
    : null),
}
const server = await createServer({ appType: 'custom', logLevel: 'error', plugins: [stubWorker], optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  globalThis.window = { fanotes: { platform: 'web' } }
  globalThis.document = { baseURI: 'http://localhost/', documentElement: { dataset: {} }, body: { dataset: {} } }
  const client = await server.ssrLoadModule('/src/lib/trocrClient.ts')
  const timers = []
  const realSet = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...rest) => { const handle = realSet(fn, 1e9, ...rest); timers.push([fn, ms, handle]); return handle }
  await assert.rejects(() => client.recognizeTrocrLineCandidates(new Uint8ClampedArray(4 * 4 * 4), 4, 4), /DataCloneError/)
  // An idle shutdown must be scheduled now (stopWorker terminates the worker when it fires).
  // 60 s is the request timeout; the default keep-alive (120 s) is the idle shutdown.
  assert.ok(timers.some(([, ms]) => ms === 120_000), 'idle shutdown scheduled after the failed send')
  for (const [, , handle] of timers) clearTimeout(handle)
  globalThis.setTimeout = realSet
  client.resetTrocrRecognitionForTests()
  console.log('trocr client: ok')
} finally {
  await server.close()
}
