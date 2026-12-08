// A deliberate clear (the owner empties a note on one device): the other device, whose copy is unchanged since the
// last sync, applies it without a conflict copy (the host keeps the replaced version in the note history). A copy
// that was edited there as well keeps its conflict copy, and nothing is lost.
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-conflicts-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const PORT = await new Promise((resolve) => { const probe = createHttpServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) }) })
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const silence = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; silence(...args) }
console.warn = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; silence(...args) }
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
const httpServer = createHttpServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const famdLib = await vite.ssrLoadModule('/src/lib/famd.ts')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const nodeFetch = globalThis.fetch
const PASSWORD = 'korrektes pferd batterie'
let passed = 0
const check = async (name, run) => {
  try {
    await run()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    console.error(`FAILED: ${name}`)
    throw error
  }
}

// ── Engine against the server ───────────────────────────────────────────
const log = []
const makeDevice = (id, name, { mergeBases = true, vaultSync, apiOptions } = {}) => {
  const files = new Map()
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: new Map() }
  const device = { name, files, store, busy: new Set(), conflicts: [] }
  const host = {
    async vaultId() { return device.vaultName ?? `vault-conflicts-${id}` },
    async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { const file = files.get(path); if (!file) throw new Error('ENOENT'); return file.bytes },
    async write(path, bytes, mtimeMs) { clock += 1000; files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
    async remove(path) { files.delete(path) },
    async readState(vault) { if (device.slowState?.(vault)) await new Promise((resolve) => setTimeout(resolve, 400)); return store.state.get(vault) ?? null },
    async writeState(vault, json) {
      // A slow disk under the merge-base writer: the write lands after the caller moved on.
      if (device.slowBases && typeof json === 'string' && json.includes('"kind":"merge-base"')) await new Promise((resolve) => setTimeout(resolve, 150))
      if (json === null) store.state.delete(vault); else store.state.set(vault, json)
    },
    async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
  }
  const fetchImpl = async (input, init = {}) => {
    const url = String(input)
    // A server that accepts the connection and never answers. Only an abort ends the request.
    if (device.hang?.(url, init)) {
      log.push({ device: name, method: init.method ?? 'GET', file: /\/sync\/files\/[a-f0-9]{64}$/u.test(url), status: 'hung' })
      return new Promise((_resolve, reject) => {
        const abort = () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }))
        if (init.signal?.aborted) abort()
        init.signal?.addEventListener('abort', abort)
      })
    }
    if (device.expired?.(url, init)) return new Response(JSON.stringify({ error: 'Die Anmeldung ist abgelaufen.' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
    if (device.slowPut && (init.method ?? 'GET') === 'PUT') await new Promise((resolve) => setTimeout(resolve, device.slowPut))
    const response = await nodeFetch(input, init)
    log.push({ device: name, method: init.method ?? 'GET', file: /\/sync\/files\/[a-f0-9]{64}$/u.test(url), status: response.status })
    // A stop (sign-out, sync switched off, quit) that arrives right after an upload landed.
    if ((init.method ?? 'GET') === 'PUT' && device.stopAfterPut) { device.stopAfterPut = false; device.engine.requestStop() }
    return response
  }
  device.engine = new SyncEngine(new SyncApi(ORIGIN, fetchImpl, apiOptions))
  device.engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases, ...(vaultSync ? { vaultSync } : {}), isPathBusy: (path) => device.busy.has(path), excludedPrefixes: () => device.excluded ?? [], onApplied: () => undefined, onConflict: (conflict) => device.conflicts.push(conflict), onSignedOut: () => undefined })
  device.put = (path, text) => { clock += 1000; files.set(path, { bytes: encoder.encode(text), mtimeMs: clock }) }
  device.text = (path) => (files.has(path) ? decoder.decode(files.get(path).bytes) : null)
  device.sync = async () => { await device.engine.syncNow('manual'); await device.engine.flushMergeBases(); const state = device.engine.getState(); assert.equal(state.status, 'idle', `${name}: ${state.error}`); return state }
  device.copies = () => [...files.keys()].filter((path) => path.includes('(Konflikt'))
  return device
}
let accounts = 0
const world = async (names, options = []) => {
  accounts += 1
  const devices = names.map((name, index) => makeDevice(`${accounts}-${index}`, name, options[index]))
  await devices[0].engine.start()
  await devices[0].engine.register(`conflicts${accounts}@example.com`, PASSWORD)
  for (const device of devices.slice(1)) {
    device.store.secrets.set('account', devices[0].store.secrets.get('account'))
    await device.engine.start()
  }
  return devices
}
const since = (mark, filter) => log.slice(mark).filter(filter).length
const refused = (mark, device) => since(mark, (item) => item.file && item.method === 'PUT' && item.status === 409 && (!device || item.device === device.name))
const puts = (mark, device) => since(mark, (item) => item.file && item.method === 'PUT' && (!device || item.device === device.name))



const famdOf = (prose, strokes) => famdLib.serializeFamd(prose, { schema: 'fanotes-famd-v1', updatedAt: '2026-01-01T00:00:00.000Z', ink: { strokes, updatedAt: '2026-01-01T00:00:00.000Z' }, worksheets: [] }, 'v1')
const stroke = (label) => ({ label, color: '#111', width: 2, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] })
await check('clear: an unchanged copy takes the other device\'s deliberate clear without a conflict copy', async () => {
  const [a, b] = await world(['Laptop', 'Tablet'])
  a.put('N.famd', famdOf('# Notiz\n\ntext\n', [stroke('s1')]))
  await a.sync()
  await b.sync()
  a.engine.markCleared('N.famd')
  a.put('N.famd', famdOf('', []))
  await a.sync()
  await b.sync()
  await a.sync()
  assert.deepEqual(b.copies(), [], 'no copy on the tablet')
  assert.deepEqual(a.copies(), [])
  assert.equal(famdLib.noteSyncKind('N.famd', b.files.get('N.famd').bytes), 'blank', 'the clear arrived')
})
await check('clear: a copy edited here as well keeps its conflict copy', async () => {
  const [a, b] = await world(['Laptop', 'Tablet'])
  a.put('N.famd', famdOf('# Notiz\n\ntext\n', [stroke('s1')]))
  await a.sync()
  await b.sync()
  a.engine.markCleared('N.famd')
  a.put('N.famd', famdOf('', []))
  await a.sync()
  b.put('N.famd', famdOf('# Notiz\n\ntext\n\nnoch mehr\n', [stroke('s1')]))
  await b.sync()
  await a.sync()
  const kept = [...b.files.keys(), ...a.files.keys()].filter((path) => path.includes('(Konflikt'))
  const all = [...a.files, ...b.files].map(([, file]) => decoder.decode(file.bytes)).join('\n')
  assert.ok(all.includes('noch mehr'), 'the edit made here is still somewhere (' + kept.length + ' copies)')
})
console.log(`check-sync-clear: ok (${passed} checks)`)
await vite.close()
httpServer.close()
rmSync(dataDirectory, { recursive: true, force: true })
process.exit(0)
