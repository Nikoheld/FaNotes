// `.fanotes/` metadata and sync: no conflict copies for files that can be merged or that are derived.
//   - The merge rules (src/lib/sync/metaMerge.ts) against the shared vectors (fixtures/meta-merge-vectors.json, also
//     checked by android/core MetaMergeTest) and the per-path policy.
//   - The desktop writers skip unchanged data (electron/data-file-write.cjs): a new timestamp is not a new version.
//   - The web host keeps a worksheet record's own time, so a download is not uploaded again as an edit.
//   - Two devices against the real server module (temp dir, throwaway accounts): concurrent edits of folder colours,
//     subject books, a worksheet record and a PDF text sidecar settle without a conflict copy and keep both changes;
//     a delete is not brought back; a layout-only rewrite is not uploaded; conflict copies left by older versions are
//     merged into their file and removed (to the trash), one that cannot be merged stays and stays listed.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { listenLocal } from './lib/local-http.mjs'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const dataDirectory = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-sync-meta-'))
process.env.FANOTES_SYNC_DIR = join(dataDirectory, 'server')
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const { httpServer, origin: ORIGIN } = await listenLocal()
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const quiet = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; quiet(...args) }
console.warn = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; quiet(...args) }
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
httpServer.on('request', async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const meta = await vite.ssrLoadModule('/src/lib/sync/metaMerge.ts')
const { createBrowserSyncHost } = await vite.ssrLoadModule('/src/lib/sync/browserSyncHost.ts')
const dataFileWrite = require('../electron/data-file-write.cjs')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const nodeFetch = globalThis.fetch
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

// ── Merge rules and policy ──────────────────────────────────────────────
const fixture = JSON.parse(readFileSync(join(appRoot, 'scripts', 'fixtures', 'meta-merge-vectors.json'), 'utf8'))
await check('merge vectors: the TypeScript merge gives the shared expected bytes', () => {
  assert.ok(fixture.vectors.length >= 25)
  for (const vector of fixture.vectors) {
    const out = meta.mergeMetaJson(vector.base === null ? null : encoder.encode(vector.base), encoder.encode(vector.local), encoder.encode(vector.remote), vector.tie, vector.path)
    assert.equal(out ? decoder.decode(out) : null, vector.expected, vector.name)
    const canonical = meta.canonicalMetaBytes(encoder.encode(vector.local))
    assert.equal(canonical ? decoder.decode(canonical) : null, vector.canonicalLocal, `${vector.name} (canonical)`)
  }
})
await check('policy: shared data merges, per-note records need a base, derived files keep the newer copy, the rest is untouched', () => {
  assert.ok(fixture.policies.length >= 20)
  for (const { path, policy } of fixture.policies) assert.equal(meta.metaSyncPolicy(path), policy, path)
})

// ── Desktop writers ─────────────────────────────────────────────────────
await check('desktop writers: unchanged data, or a new timestamp only, is not written again', async () => {
  const directory = mkdtempSync(join(dataDirectory, 'writes-'))
  const target = join(directory, 'recognition-model.json')
  const io = {
    read: async (file) => readFileSync(file, 'utf8'),
    write: async (file, text) => writeFileSync(file, text),
  }
  assert.equal(await dataFileWrite.writeDataFileIfChanged(target, '{"a":1}\n', io), true, 'a missing file is written')
  const before = statSync(target).mtimeMs
  assert.equal(await dataFileWrite.writeDataFileIfChanged(target, '{"a":1}\n', io), false, 'the same text is not written')
  const model = (exportedAt, samples) => `${JSON.stringify({ version: 1, samples, exportedAt })}\n`
  writeFileSync(target, model('2026-01-01T00:00:00.000Z', [{ id: 's1' }]))
  assert.equal(await dataFileWrite.writeDataFileIfChanged(target, model('2026-12-02T10:00:00.000Z', [{ id: 's1' }]), { ...io, ignored: ['exportedAt'] }), false, 'the handwriting model with only a new exportedAt')
  assert.equal(await dataFileWrite.writeDataFileIfChanged(target, model('2026-12-02T10:00:00.000Z', [{ id: 's1' }, { id: 's2' }]), { ...io, ignored: ['exportedAt'] }), true, 'a new sample is written')
  const pageText = (createdAt, producer, text) => `${JSON.stringify({ format: 'fanotes-page-text-v1', path: 'a.pdf', size: 9, stamp: 'abcdef01', pageCount: 1, producer, createdAt, pages: [{ page: 1, source: 'ocr', status: 'ok', text }] })}\n`
  writeFileSync(target, pageText('2026-01-01T00:00:00.000Z', 'fanotes-linux/1', 'Zelle'))
  assert.equal(await dataFileWrite.writeDataFileIfChanged(target, pageText('2026-12-01T00:00:00.000Z', 'fanotes-win32/2', 'Zelle'), { ...io, ignored: ['createdAt', 'producer'] }), false, 'page text extracted again on another desktop')
  assert.equal(await dataFileWrite.writeDataFileIfChanged(target, pageText('2026-12-01T00:00:00.000Z', 'fanotes-win32/2', 'Zellkern'), { ...io, ignored: ['createdAt', 'producer'] }), true, 'other text is written')
  assert.ok(before > 0)
  const mainSource = readFileSync(join(appRoot, 'electron', 'main.cjs'), 'utf8')
  for (const call of ["writeDataFileIfChanged(path.join(internalDirectory, fileName), snapshot)", "writeDataFileIfChanged(path.join(internalDirectory, 'subject-books.json'), snapshot)", "ignored: ['exportedAt']", "ignored: ['createdAt', 'producer']"]) {
    assert.ok(mainSource.includes(call), `main.cjs uses the guarded write: ${call}`)
  }
})

await check('web host: a downloaded worksheet record keeps its own time, so it is not uploaded again', async () => {
  const worksheets = new Map()
  const vault = {
    files: new Map(), folders: new Map(), assets: new Map(), drawings: new Map(), worksheets,
    getSubjectBooks: () => [], setSubjectBooks: async () => undefined, putFile: async () => undefined, deleteFile: async () => undefined,
    putAsset: async () => undefined, deleteAsset: async () => undefined, putDrawing: async () => undefined, deleteDrawing: async () => undefined,
    putWorksheet: async (document) => { worksheets.set(document.id, document) }, deleteWorksheet: async () => undefined, putFolders: async () => undefined,
    readMeta: async () => null, writeMeta: async () => undefined, invalidateTree: () => undefined,
  }
  const host = createBrowserSyncHost(vault)
  const record = { schemaVersion: 1, id: 'ws-meta-1', title: 'Blatt', kind: 'image', mimeType: 'image/png', sourceRelativePath: '.fanotes/worksheets/ws-meta-1.png', updatedAt: '2026-11-03T08:00:00.000Z', textBoxes: [{ id: 't1', text: 'a' }] }
  const stat = await host.write('.fanotes/worksheets/ws-meta-1.json', encoder.encode(JSON.stringify(record)), Date.parse('2026-12-01T00:00:00.000Z'))
  assert.equal(worksheets.get('ws-meta-1').updatedAt, record.updatedAt)
  const scanned = (await host.scan()).find((entry) => entry.path === '.fanotes/worksheets/ws-meta-1.json')
  assert.deepEqual({ size: scanned.size, mtimeMs: scanned.mtimeMs }, { size: stat.size, mtimeMs: stat.mtimeMs }, 'the next scan sees the file as written')
  const read = JSON.parse(decoder.decode(await host.read('.fanotes/worksheets/ws-meta-1.json')))
  assert.equal(meta.canonicalMetaJson(read), meta.canonicalMetaJson(record), 'the same data comes back')
})

// ── Two devices against the server ──────────────────────────────────────
const log = []
const makeDevice = (id, name, { mergeBases = true } = {}) => {
  const files = new Map()
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: new Map() }
  const device = { name, files, store, trash: [], conflicts: [] }
  const host = {
    async vaultId() { return `vault-meta-${id}` },
    async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { const file = files.get(path); if (!file) throw new Error('ENOENT'); return file.bytes },
    async write(path, bytes, mtimeMs) { clock += 1000; files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
    // The desktop host moves a removed file to the system trash.
    async remove(path) { if (files.has(path)) device.trash.push({ path, text: decoder.decode(files.get(path).bytes) }); files.delete(path) },
    async readState(vault) { return store.state.get(vault) ?? null },
    async writeState(vault, json) { if (json === null) store.state.delete(vault); else store.state.set(vault, json) },
    async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
  }
  const fetchImpl = async (input, init = {}) => {
    const response = await nodeFetch(input, init)
    log.push({ device: name, method: init.method ?? 'GET', file: /\/sync\/files\/[a-f0-9]{64}$/u.test(String(input)), status: response.status })
    return response
  }
  device.engine = new SyncEngine(new SyncApi(ORIGIN, fetchImpl))
  device.engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases, isPathBusy: () => false, excludedPrefixes: () => [], onApplied: () => undefined, onConflict: (conflict) => device.conflicts.push(conflict), onSignedOut: () => undefined })
  device.put = (path, text, mtimeMs) => { clock += 1000; files.set(path, { bytes: encoder.encode(text), mtimeMs: mtimeMs ?? clock }) }
  device.text = (path) => (files.has(path) ? decoder.decode(files.get(path).bytes) : null)
  device.json = (path) => (files.has(path) ? JSON.parse(device.text(path)) : null)
  device.sync = async () => { await device.engine.syncNow('manual'); await device.engine.flushMergeBases(); const state = device.engine.getState(); assert.equal(state.status, 'idle', `${name}: ${state.error}`); return state }
  device.copies = () => [...files.keys()].filter((path) => path.includes('(Konflikt'))
  return device
}
let accounts = 0
const world = async (names, options = []) => {
  accounts += 1
  const devices = names.map((name, index) => makeDevice(`${accounts}-${index}`, name, options[index]))
  await devices[0].engine.start()
  await devices[0].engine.register(`meta${accounts}@example.com`, 'korrektes pferd batterie')
  for (const device of devices.slice(1)) {
    device.store.secrets.set('account', devices[0].store.secrets.get('account'))
    await device.engine.start()
  }
  return devices
}
const since = (mark, filter) => log.slice(mark).filter(filter).length
const puts = (mark, device) => since(mark, (item) => item.file && item.method === 'PUT' && item.status < 300 && (!device || item.device === device.name))
const pretty = (value) => `${JSON.stringify(value, null, 2)}\n`
const COLORS = '.fanotes/folder-colors.json'
const BOOKS = '.fanotes/subject-books.json'

await check('folder pins: concurrent additions and removals merge by path and round-trip through the web vault', async () => {
  const path = '.fanotes/tree-pins.json'
  const [laptop, desktop] = await world(['Laptop', 'Desktop'])
  laptop.put(path, '{"A":true,"B/Text.md":true}')
  await laptop.sync()
  await desktop.sync()
  laptop.put(path, '{"B/Text.md":true,"C":true}')
  desktop.put(path, '{"A":true,"B/Text.md":true,"D/Plan.pdf":true}')
  await laptop.sync()
  await desktop.sync()
  await laptop.sync()
  for (const device of [laptop, desktop]) {
    assert.deepEqual(device.json(path), { 'B/Text.md': true, C: true, 'D/Plan.pdf': true })
    assert.deepEqual(device.copies(), [])
  }
  const assets = new Map()
  const web = createBrowserSyncHost({
    assets, files: new Map(), folders: new Map(), drawings: new Map(), worksheets: new Map(),
    getSubjectBooks: () => [], readMeta: async () => null, writeMeta: async () => undefined,
    putAsset: async (key, blob) => assets.set(key, blob), invalidateTree: () => undefined,
  })
  await assert.rejects(web.read(path), { code: 'ENOENT' })
  await web.write(path, encoder.encode(laptop.text(path)), Date.now())
  assert.equal((await web.scan())[0].path, path)
  assert.equal(decoder.decode(await web.read(path)), laptop.text(path))
})

await check('folder colours: each device recolours another folder at the same time: both kept, no copy, one round', async () => {
  const [laptop, tablet] = await world(['Laptop', 'Tablet'])
  laptop.put(COLORS, pretty({ version: 1, colors: { Bio: '#ff0000', Chemie: '#00ff00', Physik: '#0000ff' } }))
  await laptop.sync()
  await tablet.sync()
  laptop.put(COLORS, pretty({ version: 1, colors: { Bio: '#111111', Chemie: '#00ff00', Physik: '#0000ff' } }))
  tablet.put(COLORS, pretty({ version: 1, colors: { Bio: '#ff0000', Chemie: '#222222', Physik: '#0000ff' } }))
  await laptop.sync()
  const mark = log.length
  await tablet.sync()
  assert.equal(puts(mark, tablet), 1, 'the tablet uploads the merge in the same cycle')
  await laptop.sync()
  for (const device of [laptop, tablet]) {
    assert.deepEqual(device.json(COLORS).colors, { Bio: '#111111', Chemie: '#222222', Physik: '#0000ff' }, device.name)
    assert.deepEqual(device.copies(), [], `${device.name}: no conflict copy`)
    assert.deepEqual(device.conflicts, [], `${device.name}: no conflict reported`)
    assert.equal(device.engine.getState().openConflicts, 0)
  }
  assert.ok(tablet.engine.getState().log.some((entry) => entry.text.includes('die Änderungen wurden zusammengeführt')))
})

await check('folder colours: a colour removed on one device does not come back from the other', async () => {
  const [laptop, tablet] = await world(['Laptop', 'Tablet'])
  laptop.put(COLORS, pretty({ version: 1, colors: { Bio: '#ff0000', Chemie: '#00ff00' } }))
  await laptop.sync()
  await tablet.sync()
  laptop.put(COLORS, pretty({ version: 1, colors: { Chemie: '#00ff00' } }))
  tablet.put(COLORS, pretty({ version: 1, colors: { Bio: '#ff0000', Chemie: '#00ff00', Geo: '#abcdef' } }))
  await tablet.sync()
  await laptop.sync()
  await tablet.sync()
  for (const device of [laptop, tablet]) {
    assert.deepEqual(device.json(COLORS).colors, { Chemie: '#00ff00', Geo: '#abcdef' }, device.name)
    assert.deepEqual(device.copies(), [])
  }
})

await check('subject books: both devices turn pages in the same book: the newer page wins on both, no copy', async () => {
  const [laptop, tablet] = await world(['Laptop', 'Tablet'])
  const books = (bioPage, mathPage) => ({ version: 1, books: [{ subjectPath: 'Bio', bookPath: 'Bio/Buch.pdf', lastPage: bioPage }, { subjectPath: 'Mathe', bookPath: 'Mathe/Buch.pdf', lastPage: mathPage }] })
  laptop.put(BOOKS, pretty(books(1, 1)))
  await laptop.sync()
  await tablet.sync()
  laptop.put(BOOKS, pretty(books(12, 1)), 1_800_000_000_000)
  // The tablet writes the same list in its own layout (DeskVault.kt): one compact book per line.
  tablet.put(BOOKS, '{"version":1,"books":[\n{"subjectPath":"Bio","bookPath":"Bio/Buch.pdf","lastPage":30},\n{"subjectPath":"Mathe","bookPath":"Mathe/Buch.pdf","lastPage":5}\n]}\n', 1_800_000_100_000)
  await laptop.sync()
  await tablet.sync()
  await laptop.sync()
  for (const device of [laptop, tablet]) {
    assert.deepEqual(device.json(BOOKS).books.map((book) => book.lastPage), [30, 5], `${device.name}: the tablet's later page turn wins`)
    assert.deepEqual(device.copies(), [])
  }
})

await check('layout only: the same data written in another layout is neither uploaded nor a clash later', async () => {
  const [laptop, tablet] = await world(['Laptop', 'Tablet'])
  laptop.put(COLORS, pretty({ version: 1, colors: { Bio: '#ff0000' } }))
  await laptop.sync()
  await tablet.sync()
  const mark = log.length
  tablet.put(COLORS, '{"colors":{"Bio":"#ff0000"},"version":1}')
  await tablet.sync()
  assert.equal(puts(mark, tablet), 0, 'a rewrite in another layout is not a new version')
  laptop.put(COLORS, pretty({ version: 1, colors: { Bio: '#ff0000', Geo: '#123456' } }))
  await laptop.sync()
  await tablet.sync()
  assert.deepEqual(tablet.json(COLORS).colors, { Bio: '#ff0000', Geo: '#123456' })
  assert.deepEqual(tablet.copies(), [])
})

await check('derived files: a PDF text sidecar built on both devices keeps the newer copy whole, no copy', async () => {
  const [laptop, desktop] = await world(['Laptop', 'Desktop'])
  const SIDE = '.fanotes/page-text/0123456789abcdef0123456789abcdef.json'
  const record = (createdAt, producer) => `${JSON.stringify({ format: 'fanotes-page-text-v1', path: 'Bio/Zelle.pdf', size: 99, stamp: 'abcdef01', pageCount: 1, producer, createdAt, pages: [{ page: 1, source: 'ocr', status: 'ok', text: 'Zelle' }] })}\n`
  laptop.put(SIDE, record('2026-12-01T10:00:00.000Z', 'fanotes-linux/1'), 1_800_000_000_000)
  desktop.put(SIDE, record('2026-12-01T10:05:00.000Z', 'fanotes-win32/1'), 1_800_000_300_000)
  await laptop.sync()
  await desktop.sync()
  await laptop.sync()
  assert.equal(laptop.text(SIDE), desktop.text(SIDE), 'both devices hold the same sidecar')
  assert.ok(laptop.text(SIDE).includes('fanotes-win32/1'), 'the newer one')
  assert.deepEqual([...laptop.copies(), ...desktop.copies()], [])
})

await check('per-note records: a worksheet edited on both devices merges with the common version; without it the copy stays', async () => {
  const [laptop, tablet] = await world(['Laptop', 'Tablet'])
  const SHEET = '.fanotes/worksheets/ws-1.json'
  const sheet = (boxes, updatedAt) => pretty({ schemaVersion: 1, id: 'ws-1', updatedAt, textBoxes: boxes })
  laptop.put(SHEET, sheet([{ id: 'a', text: 'eins' }, { id: 'b', text: 'zwei' }], '2026-12-01T10:00:00.000Z'))
  await laptop.sync()
  await tablet.sync()
  laptop.put(SHEET, sheet([{ id: 'a', text: 'EINS' }, { id: 'b', text: 'zwei' }], '2026-12-01T11:00:00.000Z'))
  tablet.put(SHEET, sheet([{ id: 'a', text: 'eins' }, { id: 'b', text: 'zwei' }, { id: 'c', text: 'drei' }], '2026-12-01T11:05:00.000Z'))
  await laptop.sync()
  await tablet.sync()
  await laptop.sync()
  for (const device of [laptop, tablet]) {
    assert.deepEqual(device.json(SHEET).textBoxes, [{ id: 'a', text: 'EINS' }, { id: 'b', text: 'zwei' }, { id: 'c', text: 'drei' }], device.name)
    assert.deepEqual(device.copies(), [])
  }
  // A device without a stored base (an older build, the web app) keeps both files, as before.
  const [first, second] = await world(['Erstes', 'Zweites'], [{ mergeBases: true }, { mergeBases: false }])
  first.put(SHEET, sheet([{ id: 'a', text: 'x' }], '2026-12-01T10:00:00.000Z'))
  await first.sync()
  await second.sync()
  first.put(SHEET, sheet([{ id: 'a', text: 'y' }], '2026-12-01T11:00:00.000Z'))
  second.put(SHEET, sheet([], '2026-12-01T11:00:00.000Z'))
  await first.sync()
  await second.sync()
  assert.equal(second.copies().length, 1, 'no base: the local record is kept beside it')
  await second.sync()
  assert.equal(second.copies().length, 1, 'and it is not cleared away later: it holds an edit (a removed box)')
})

await check('leftover copies: merged into their file and moved to the trash everywhere; unmergeable ones stay listed', async () => {
  const [laptop, tablet] = await world(['Laptop', 'Tablet'])
  const COPY = '.fanotes/folder-colors (Konflikt Tablet 2026-11-30 10-00).json'
  const BROKEN = '.fanotes/file-colors (Konflikt Tablet 2026-11-30 10-00).json'
  const ASSET = '.fanotes/assets/ink-1.json'
  const ASSET_SAME = '.fanotes/assets/ink-1 (Konflikt Tablet 2026-11-30 10-00).json'
  const ASSET_MORE = '.fanotes/assets/ink-1 (Konflikt Tablet 2026-11-30 10-05).json'
  const ink = (strokes) => JSON.stringify({ schemaVersion: 1, strokes: strokes.map((label) => ({ label, points: [{ x: 1, y: 2 }] })) })
  // What an older version left: copies already on the server and on both devices (a copy waits while its file is missing).
  laptop.put(COPY, pretty({ version: 1, colors: { Bio: '#ff0000', Geo: '#abcdef' } }))
  laptop.put(BROKEN, '{"version":1,"colors":')
  laptop.put(ASSET_SAME, ink(['s1']))
  laptop.put(ASSET_MORE, ink(['s1', 'erased?']))
  await laptop.sync()
  await tablet.sync()
  assert.ok(tablet.files.has(COPY) && tablet.files.has(ASSET_MORE))
  laptop.put(COLORS, pretty({ version: 1, colors: { Bio: '#111111', Chemie: '#00ff00' } }))
  laptop.put('.fanotes/file-colors.json', pretty({ version: 1, colors: {} }))
  laptop.put(ASSET, ink(['s1', 's2']))
  await laptop.sync()
  assert.ok(!laptop.files.has(COPY), 'the colour copy is merged on the next sync')
  await tablet.sync()
  await laptop.sync()
  for (const device of [laptop, tablet]) {
    assert.deepEqual(device.json(COLORS).colors, { Bio: '#111111', Chemie: '#00ff00', Geo: '#abcdef' }, `${device.name}: the file's own values win, the copy's new folder is added`)
    assert.ok(!device.files.has(COPY), `${device.name}: the merged copy is gone`)
    assert.ok(!device.files.has(ASSET_SAME), `${device.name}: an ink copy with nothing new is gone`)
    assert.ok(device.files.has(BROKEN), `${device.name}: a copy that is not JSON stays`)
    assert.ok(device.files.has(ASSET_MORE), `${device.name}: an ink copy with strokes the file lacks stays (no common version)`)
  }
  assert.ok(laptop.trash.some((item) => item.path === COPY && item.text.includes('#abcdef')), 'the copy went to the trash (recoverable), not deleted')
  assert.ok(tablet.trash.some((item) => item.path === COPY), 'the other device moves its copy to the trash too')
  await tablet.sync()
  assert.equal(tablet.engine.getState().openConflicts, 2, 'only the two copies that stay are counted')
  const mark = log.length
  await tablet.sync()
  await laptop.sync()
  assert.equal(since(mark, (item) => item.file && item.method !== 'GET'), 0, 'settled: nothing more to send')
})

console.log(`check-sync-meta: ok (${passed} checks)`)
await vite.close()
httpServer.close()
rmSync(dataDirectory, { recursive: true, force: true })
process.exit(0)
