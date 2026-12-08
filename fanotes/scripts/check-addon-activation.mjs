// Add-on runtime activation races: concurrent activate() must start one worker, a disabled or uninstalled
// add-on must not be started by a late activation or a pending crash restart.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const manifest = await server.ssrLoadModule('/src/lib/addons/manifest.ts')
  const workers = []
  class FakeWorker {
    constructor(url, options) { this.name = options?.name; this.listeners = new Map(); this.sent = []; workers.push(this) }
    addEventListener(type, fn) { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)).add(fn) }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn) }
    emit(type, data) { for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ data, preventDefault() {} }) }
    postMessage(message) {
      this.sent.push(message)
      if (message.t === 'init') queueMicrotask(() => this.emit('message', { t: 'ready', exports: [] }))
      else if (message.t === 'invoke') queueMicrotask(() => this.emit('message', { t: 'result', id: message.id, ok: true, value: true }))
      else if (message.t === 'ping') queueMicrotask(() => this.emit('message', { t: 'pong', id: message.id }))
    }
    terminate() { this.terminated = true }
  }
  globalThis.Worker = FakeWorker
  globalThis.window = { setTimeout, clearTimeout }
  if (!URL.createObjectURL) { URL.createObjectURL = () => `blob:fake/${Math.random()}`; URL.revokeObjectURL = () => {} }
  if (typeof globalThis.structuredClone !== 'function') globalThis.structuredClone = (v) => JSON.parse(JSON.stringify(v))

  const { AddonRuntime } = await server.ssrLoadModule('/src/lib/addons/runtime.ts')
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const files = new Map()
  const records = new Map()
  let readDelay = 0
  const port = {
    list: async () => [...records.values()],
    save: async (r) => { records.set(r.id, r) },
    remove: async (id) => { records.delete(id); files.delete(id) },
    readFile: async (id, name) => { await sleep(readDelay); return files.get(id)?.[name] ?? null },
    writeFiles: async (id, next) => { files.set(id, { ...(files.get(id) ?? {}), ...next }) },
    readData: async () => null,
    writeData: async () => {},
  }
  const bridge = { appVersion: '2026.9.21', platform: 'linux', language: 'de', web: false, ui: { toast() {} } }
  const runtime = new AddonRuntime()
  runtime.attach(bridge, port)
  await runtime.start()
  const m = manifest.parseAddonManifest({ id: 'racy', name: 'Racy', version: '1.0.0', description: 'd', author: 'a', permissions: ['ui'] }).manifest
  await runtime.installLocal({ manifest: JSON.stringify(m), main: 'export {}' })
  const live = () => workers.filter((w) => w.name === 'fanotes-addon:racy' && !w.terminated)

  // Two overlapping activations (start loop + a toggle) must yield exactly one worker.
  await runtime.deactivate('racy')
  workers.length = 0
  readDelay = 10
  const results = await Promise.all([runtime.activate('racy'), runtime.activate('racy')])
  assert.deepEqual(results, [true, true])
  assert.equal(live().length, 1, 'overlapping activate() calls start one worker')
  assert.equal(runtime.runningCount(), 1)

  // Uninstalling while an activation is still reading main.js must not leave a running worker behind.
  await runtime.deactivate('racy')
  workers.length = 0
  const pending = runtime.activate('racy')
  await sleep(2)
  await runtime.uninstall('racy')
  await pending
  assert.equal(live().length, 0, 'an add-on uninstalled mid-activation is not started')
  assert.equal(runtime.runningCount(), 0)
  assert.equal(runtime.getState().installed.length, 0)
  // A restart that overlaps a cancelled activation still ends with the add-on running.
  const m2 = manifest.parseAddonManifest({ id: 'again', name: 'Again', version: '1.0.0', description: 'd', author: 'a', permissions: ['ui'] }).manifest
  await runtime.installLocal({ manifest: JSON.stringify(m2), main: 'export {}' })
  await runtime.deactivate('again')
  const first = runtime.activate('again')
  await sleep(2)
  await runtime.deactivate('again')
  assert.equal(await runtime.activate('again'), true)
  await first
  assert.equal(workers.filter((w) => w.name === 'fanotes-addon:again' && !w.terminated).length, 1)

  // A crash restart that is already scheduled must not revive an add-on the user disabled in the meantime.
  const { ADDON_LIMITS } = await server.ssrLoadModule('/src/lib/addons/protocol.ts')
  readDelay = 0
  const m3 = manifest.parseAddonManifest({ id: 'hung', name: 'Hung', version: '1.0.0', description: 'd', author: 'a', permissions: ['ui'] }).manifest
  await runtime.installLocal({ manifest: JSON.stringify(m3), main: 'export {}' })
  const timers = []
  globalThis.window = { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length }, clearTimeout() {} }
  const hung = workers.filter((w) => w.name === 'fanotes-addon:hung').at(-1)
  hung.postMessage = (message) => { hung.sent.push(message) } // never answers the ping
  hung.emit('message', { t: 'pong', id: 0 }) // re-arms the ping timer through the window stub
  timers.find((t) => t.ms === ADDON_LIMITS.pingIntervalMs).fn()
  timers.find((t) => t.ms === ADDON_LIMITS.pingTimeoutMs).fn() // the worker never answered: terminate and schedule a restart
  const restart = timers.find((t) => t.ms === 1200)
  assert.ok(restart, 'a hung add-on is scheduled for restart')
  assert.equal(runtime.getState().statuses.hung.state, 'crashed')
  const before = workers.length
  await runtime.setEnabled('hung', false)
  restart.fn()
  await sleep(20)
  assert.equal(workers.length, before, 'a disabled add-on is not restarted by a stale crash timer')
  assert.equal(runtime.getState().statuses.hung.state, 'disabled')

  console.log('check-addon-activation ok')
} finally {
  await server.close()
}
