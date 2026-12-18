// Sync merge of text boxes and annotations (2026-12-08 hunt). Two devices that each add or edit a different text box
// or annotation of one note used to end in a whole-note conflict copy, because the lists were only merged when one
// side left them alone. Now every item is decided by its id against the merge base:
//   - rules (src/lib/sync/autoMerge.ts): adds, edits and deletes of different items merge; the same item changed
//     differently, or deleted on one side and edited on the other, is still refused (both notes are kept);
//   - engine against the real server module: two devices, no conflict copy, every item of both sides present.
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
const merge = await vite.ssrLoadModule('/src/lib/sync/autoMerge.ts')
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

// ── Merge rules ─────────────────────────────────────────────────────────
const STAMP = '2026-01-01T00:00:00.000Z'
const stroke = (label, x = 0) => ({ label, color: '#111', width: 2, points: [{ x, y: 0 }, { x: x + 1, y: 1 }, { x: x + 2, y: 2 }] })
const famd = (prose, strokes, extra = {}) => famdLib.serializeFamd(prose, { schema: 'fanotes-famd-v1', updatedAt: STAMP, ink: { strokes, updatedAt: STAMP }, worksheets: [], ...extra }, 'v1')
const mergeNote = (base, local, remote) => {
  const out = merge.mergeNoteStrict(encoder.encode(base), encoder.encode(local), encoder.encode(remote))
  return out ? decoder.decode(out) : null
}
const labels = (text) => (famdLib.parseFamd(text).payload?.ink?.strokes ?? []).map((item) => item.label)

// ── Rules ──
const tf = (id, text = id, extra = {}) => ({ id, page: 1, x: 0.1, y: 0.1, width: 0.3, fontSize: 16, text, updatedAt: 1_700_000_000_000, ...extra })
const callout = (id, num, lx = 0.5, ly = 0.5) => ({ kind: 'callout', id, page: 1, ax: 0.2, ay: 0.2, lx, ly, text: id, color: '#1d4ed8', num })
const payloadOf = (text) => famdLib.parseFamd(text).payload
await check('items: text boxes and annotations added on both sides are united, in a v1 and a v2 note', () => {
  for (const encoding of ['v1', 'v2']) {
    const make = (extra) => famdLib.serializeFamd('# Heft\n', { schema: 'fanotes-famd-v1', updatedAt: STAMP, ink: { strokes: [stroke('s1')], updatedAt: STAMP }, worksheets: [], ...extra }, encoding)
    const merged = mergeNote(make({}), make({ textFields: [tf('tf-aaaaaa')], annotations: [callout('an-a', 1)] }), make({ textFields: [tf('tf-bbbbbb')], annotations: [callout('an-b', 1, 0.5, 0.9)] }))
    assert.ok(merged, `${encoding}: merged`)
    const payload = payloadOf(merged)
    assert.deepEqual(payload.textFields.map((box) => box.id).sort(), ['tf-aaaaaa', 'tf-bbbbbb'])
    assert.deepEqual(payload.annotations.map((item) => item.id).sort(), ['an-a', 'an-b'])
    assert.deepEqual(payload.annotations.map((item) => item.num).sort(), [1, 2], 'two labels "1" are numbered again')
  }
})
await check('items: an edit on one side, a delete of another box on the other side merge; the delete keeps its tombstone', () => {
  const make = (extra) => famd('# Heft\n', [stroke('s1')], extra)
  const base = make({ textFields: [tf('tf-aaaaaa', 'a'), tf('tf-bbbbbb', 'b')] })
  const local = make({ textFields: [tf('tf-aaaaaa', 'a2', { updatedAt: 1_700_000_000_500 }), tf('tf-bbbbbb', 'b')] })
  const remote = make({ textFields: [tf('tf-aaaaaa', 'a')], textFieldTombstones: [{ id: 'tf-bbbbbb', deletedAt: 1_700_000_000_900 }] })
  const payload = payloadOf(mergeNote(base, local, remote))
  assert.deepEqual(payload.textFields.map((box) => [box.id, box.text]), [['tf-aaaaaa', 'a2']])
  assert.deepEqual(payload.textFieldTombstones, [{ id: 'tf-bbbbbb', deletedAt: 1_700_000_000_900 }])
})
await check('items: the same box edited differently, or deleted here and edited there, is not merged', () => {
  const make = (extra) => famd('# Heft\n', [stroke('s1')], extra)
  const base = make({ textFields: [tf('tf-aaaaaa', 'a')] })
  assert.equal(mergeNote(base, make({ textFields: [tf('tf-aaaaaa', 'links')] }), make({ textFields: [tf('tf-aaaaaa', 'rechts')] })), null)
  assert.equal(mergeNote(base, make({ textFields: [] }), make({ textFields: [tf('tf-aaaaaa', 'rechts')] })), null)
  const note = make({ annotations: [callout('an-a', 1)] })
  assert.equal(mergeNote(note, make({ annotations: [{ ...callout('an-a', 1), text: 'x' }] }), make({ annotations: [{ ...callout('an-a', 1), text: 'y' }] })), null)
})
await check('items: the same box changed in different parts on both sides merges part by part (no copy)', () => {
  const make = (extra) => famd('# Heft\n', [stroke('s1')], extra)
  const base = make({ textFields: [tf('tf-aaaaaa', 'a')] })
  const moved = make({ textFields: [tf('tf-aaaaaa', 'a', { y: 0.8, updatedAt: 1_700_000_000_100 })] })
  const typed = make({ textFields: [tf('tf-aaaaaa', 'a, getippt', { updatedAt: 1_700_000_000_300 })] })
  for (const [local, remote] of [[moved, typed], [typed, moved]]) {
    const payload = payloadOf(mergeNote(base, local, remote))
    assert.deepEqual(payload.textFields.map((box) => [box.text, box.y]), [['a, getippt', 0.8]], 'the move and the typing both survive')
  }
  const styled = make({ textFields: [tf('tf-aaaaaa', 'a', { bold: true, color: '#ff0000', updatedAt: 1_700_000_000_200 })] })
  const merged = payloadOf(mergeNote(base, styled, typed)).textFields[0]
  assert.deepEqual([merged.text, merged.bold, merged.color], ['a, getippt', true, '#ff0000'])
  // The same part changed differently on both sides stays a conflict.
  const movedElsewhere = make({ textFields: [tf('tf-aaaaaa', 'a', { y: 0.3, updatedAt: 1_700_000_000_400 })] })
  assert.equal(mergeNote(base, moved, movedElsewhere), null)
})
await check('items: only the edit time differs on both sides: the later stamp is kept, no refusal', () => {
  const make = (extra) => famd('# Heft\n', [stroke('s1')], extra)
  const base = make({ textFields: [tf('tf-aaaaaa', 'a')] })
  const local = make({ textFields: [tf('tf-aaaaaa', 'neu', { updatedAt: 1_700_000_000_100 })], annotations: [callout('an-a', 1)] })
  const remote = make({ textFields: [tf('tf-aaaaaa', 'neu', { updatedAt: 1_700_000_000_300 })], annotations: [callout('an-b', 1, 0.5, 0.9)] })
  const payload = payloadOf(mergeNote(base, local, remote))
  assert.deepEqual(payload.textFields.map((box) => [box.text, box.updatedAt]), [['neu', 1_700_000_000_300]])
})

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



await check('engine: text boxes added on two devices merge without a conflict copy', async () => {
  const [a, b] = await world(['Laptop', 'Tablet'])
  a.put('Heft.famd', famd('# Heft\n', [stroke('s1')]))
  await a.sync()
  await b.sync()
  a.put('Heft.famd', famd('# Heft\n', [stroke('s1')], { textFields: [tf('tf-aaaaaa', 'vom Laptop')] }))
  b.put('Heft.famd', famd('# Heft\n', [stroke('s1')], { textFields: [tf('tf-bbbbbb', 'vom Tablet', { page: 2 })] }))
  await a.sync()
  await b.sync()
  await a.sync()
  await b.sync()
  for (const device of [a, b]) {
    assert.deepEqual(device.copies(), [], `${device.name}: no conflict copy`)
    assert.deepEqual(payloadOf(device.text('Heft.famd')).textFields.map((box) => box.text).sort(), ['vom Laptop', 'vom Tablet'], `${device.name}: both boxes`)
  }
  assert.equal(a.text('Heft.famd'), b.text('Heft.famd'))
})
await check('engine: the same box edited on two devices still keeps both notes', async () => {
  const [a, b] = await world(['Laptop', 'Tablet'])
  a.put('Heft.famd', famd('# Heft\n', [stroke('s1')], { textFields: [tf('tf-aaaaaa', 'a')] }))
  await a.sync()
  await b.sync()
  a.put('Heft.famd', famd('# Heft\n', [stroke('s1')], { textFields: [tf('tf-aaaaaa', 'links', { updatedAt: 1_700_000_000_500 })] }))
  b.put('Heft.famd', famd('# Heft\n', [stroke('s1')], { textFields: [tf('tf-aaaaaa', 'rechts', { updatedAt: 1_700_000_000_600 })] }))
  await a.sync()
  await b.sync()
  await a.sync()
  assert.equal(b.copies().length, 1, 'a real clash of one box is kept as a copy')
})
await check('engine: a move on one device and typing on the other in the same box merge without a copy', async () => {
  const [a, b] = await world(['Laptop', 'Tablet'])
  a.put('Heft.famd', famd('# Heft\n', [stroke('s1')], { textFields: [tf('tf-aaaaaa', 'a')] }))
  await a.sync()
  await b.sync()
  a.put('Heft.famd', famd('# Heft\n', [stroke('s1')], { textFields: [tf('tf-aaaaaa', 'a', { y: 0.8, updatedAt: 1_700_000_000_500 })] }))
  b.put('Heft.famd', famd('# Heft\n', [stroke('s1')], { textFields: [tf('tf-aaaaaa', 'a, getippt', { updatedAt: 1_700_000_000_600 })] }))
  await a.sync()
  await b.sync()
  await a.sync()
  assert.equal(a.copies().length + b.copies().length, 0, 'no conflict copy')
  for (const device of [a, b]) assert.deepEqual(payloadOf(device.text('Heft.famd')).textFields.map((box) => [box.text, box.y]), [['a, getippt', 0.8]], device.name)
})

console.log(`check-sync-item-merge: ok (${passed} checks)`)
await vite.close()
httpServer.close()
rmSync(dataDirectory, { recursive: true, force: true })
process.exit(0)
