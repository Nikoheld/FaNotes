// The window's preview listener (lib/useFanotePreviewRenderer.ts): a request that arrives while the window re-renders
// with new callbacks (a tab opened or closed) is still answered, one that arrives right at the start too, and a request
// is acknowledged at once, before an earlier render has finished. Without a DOM: the hook runs on scripts/lib/mini-react.mjs.
// PREVIEW_HOOK=<file under src/lib> runs the same cases against another version of the hook (the pre-fix one, for the red run).
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const hookFile = process.env.PREVIEW_HOOK || 'src/lib/useFanotePreviewRenderer.ts'
const server = await createServer({ configFile: false, root, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', optimizeDeps: { noDiscovery: true }, resolve: { alias: { react: path.join(root, 'scripts', 'lib', 'mini-react.mjs') } }, ssr: { noExternal: ['react'] } })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
try {
  const react = await server.ssrLoadModule('/scripts/lib/mini-react.mjs')
  const { useFanotePreviewRenderer } = await server.ssrLoadModule(`/${hookFile}`)

  const listeners = new Set()
  const acked = []
  const answered = []
  globalThis.window = globalThis
  globalThis.window.fanotes = {
    onFanotePreviewRequest: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    fanotePreviewAck: async (id) => { acked.push(id); return true },
    fanotePreviewResult: async (id) => { answered.push(id); return true },
    readAssetBytes: async () => null,
  }
  /** What the main process does: sends to whoever listens now. Returns how many windows' listeners got it. */
  const send = (id, kind = 'story') => { const taking = [...listeners]; for (const fn of taking) fn({ requestId: id, kind, path: 'a.md' }); return taking.length }
  const render = () => { react.beginRender(); useFanotePreviewRenderer({ activePath: () => null, renderActive: async () => null }); react.flushEffects() }

  // The first render: a request right away.
  render()
  assert.equal(send(1), 1, 'a request right after the first render found no listener')
  await sleep(50)
  assert.deepEqual(answered, [1])

  // Every render brings new callbacks (the window re-renders with tabs opening and closing): a request between two of
  // them, before anything could be awaited, is taken.
  for (let id = 2; id < 7; id += 1) {
    render()
    assert.equal(send(id), 1, `request ${id}: no listener while the window re-rendered`)
  }
  await sleep(100)
  assert.deepEqual(answered.slice().sort((a, b) => a - b), [1, 2, 3, 4, 5, 6], 'every request got an answer')

  // Acknowledged at once, even while an earlier render is still running.
  acked.length = 0
  let release
  const slow = new Promise((resolve) => { release = resolve })
  react.resetHooks()
  globalThis.window.fanotes.fanotePreviewResult = async (id) => { answered.push(id); return true }
  const { installFanotePreviewRenderer } = await server.ssrLoadModule('/src/lib/fanotePreview.ts')
  globalThis.document = { hidden: true, hasFocus: () => false }
  const off = installFanotePreviewRenderer({ activePath: () => 'a.md', renderActive: () => slow })
  send(10, 'famd')
  send(11)
  await sleep(50)
  assert.ok(acked.includes(10) && acked.includes(11), 'a request was acknowledged only after the render before it')
  assert.ok(!answered.includes(10), 'the first render is still running')
  release(null)
  await sleep(50)
  assert.ok(answered.includes(10) && answered.includes(11))
  off()

  // A request the main process gave up (its acknowledgement says so) is not rendered.
  const rendered = []
  answered.length = 0
  globalThis.window.fanotes.fanotePreviewAck = async (id) => id !== 20
  const offGivenUp = installFanotePreviewRenderer({ activePath: () => 'a.md', renderActive: async () => { rendered.push(1); return null } })
  send(20, 'famd')
  await sleep(50)
  assert.deepEqual([rendered.length, answered], [0, []], 'a request nobody waits for was rendered')
  offGivenUp()

  // A render that never ends does not hold up the ones behind it for ever.
  globalThis.window.fanotes.fanotePreviewAck = async () => true
  const offHung = installFanotePreviewRenderer({ activePath: () => 'a.md', renderActive: () => new Promise(() => {}), renderLimitMs: 100 })
  send(30, 'famd')
  send(31)
  await sleep(400)
  assert.deepEqual(answered, [30, 31], 'a render that never ends blocked the queue')
  offHung()
  console.log('fanote preview listener: ok')
} finally {
  await server.close()
}
