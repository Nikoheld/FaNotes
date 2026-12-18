// A worker whose postMessage throws must not stay "busy" for good: the idle shutdown (which frees the ~400 MB model
// heap) only runs when no request is in flight.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const stubWorker = {
  name: 'stub-trocr-worker',
  enforce: 'pre',
  resolveId: (id) => (id.includes('trocrWorker?worker') ? '\0stub-worker' : null),
  load: (id) => (id === '\0stub-worker'
    ? 'export default class { constructor() { (globalThis.__workers ??= []).push(this) } postMessage(message) { if (globalThis.__okPost) { (this.posts ??= []).push(message); return } throw new Error("DataCloneError") } terminate() { this.terminated = true } }'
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
  // A changed OCR thread setting: the worker rejects a different runtime configuration, so a fresh worker must take
  // the next request, while the old one finishes what it already accepted and is only then stopped.
  client.resetTrocrRecognitionForTests()
  globalThis.__workers.length = 0
  globalThis.__okPost = true
  assert.ok((navigator.hardwareConcurrency || 2) >= 2, 'test needs two hardware threads')
  const px = new Uint8ClampedArray(4 * 4 * 4)
  const send = () => { const promise = client.recognizeTrocrLineCandidates(px, 4, 4); promise.catch(() => {}); return promise }
  document.documentElement.dataset.fanotesOcrThreads = '1'
  const first = send()
  await new Promise((resolve) => realSet(resolve, 20))
  const [oldWorker] = globalThis.__workers
  assert.equal(oldWorker.posts[0].threads, 1)
  document.documentElement.dataset.fanotesOcrThreads = '2'
  send()
  await new Promise((resolve) => realSet(resolve, 20))
  assert.equal(globalThis.__workers.length, 2, 'a new worker is started for the new configuration')
  assert.equal(globalThis.__workers[1].posts[0].threads, 2)
  assert.ok(!oldWorker.terminated, 'the busy old worker is not terminated mid-request')
  oldWorker.onmessage({ data: { id: oldWorker.posts[0].id, text: 'a', candidates: [] } })
  assert.equal((await first).text, 'a', 'the in-flight request finishes on the old worker')
  assert.ok(oldWorker.terminated, 'the old worker stops once it is done')
  assert.ok(!globalThis.__workers[1].terminated)
  globalThis.__okPost = false

  client.resetTrocrRecognitionForTests()
  console.log('trocr client: ok')
} finally {
  await server.close()
}
