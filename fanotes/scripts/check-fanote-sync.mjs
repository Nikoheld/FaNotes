// .fanote in the sync engine (docs/FANOTE_FORMAT.md section 8): two desktop engines on two temp vaults against the
// real sync server module (fanotes-site/sync-api.mjs, temp data, 127.0.0.1) with a fetch wrapper that plays the
// server side of the format: the capability header log, the 426 gate and the per-file limit in GET /account.
// Covers: .fanote is a note (also with attachments off), local-only internals, present/blank/unreadable, identity by
// content (equal content = one note), preview-only changes losing silently (also on a 409), the entry-wise merge and
// the whole-archive conflict copy, blank/unreadable/PDF-removal guards, the busy check on logical paths, the
// capability header only with the flag, 426 backoff without touching local files, the server's file limit (150 MiB),
// and the sync host's hooks. Synthetic data only.
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const { createSyncHost } = require('../electron/sync.cjs')

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const nodeFetch = globalThis.fetch

const MiB = 1024 * 1024
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-fanote-sync-'))
process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
// The server allows 1 GiB per file (256 MiB before 2026.12.1; FANOTE-SERVER-API 2); the module reads it once at load.
process.env.FANOTES_SYNC_MAX_FILE_BYTES = String(1024 * MiB)
const PORT = 19_600 + Math.floor(Math.random() * 300)
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
// The account moves to the new format through the real migration steps (claim, progress, done).
process.env.FANOTES_FANOTE_MIGRATION = '1'
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
const httpServer = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
httpServer.requestTimeout = 0
await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine, isNoteSyncPath, isSyncablePath, FORMAT_REJECTED_MESSAGE } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { syncPathOfEntry } = await vite.ssrLoadModule('/src/lib/sync/archivePaths.ts')
const { syncStatusLabel } = await vite.ssrLoadModule('/src/lib/sync/status.ts')
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const core = await vite.ssrLoadModule('/src/lib/fanote/index.ts')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const PASSWORD = 'korrektes pferd batterie'
const GENERATOR = { app: 'FaNotes', version: '2026.12.1', platform: 'linux' }
const sha256Hex = async (bytes) => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')

// ── Archives ──
let idCounter = 0
/** A markdown archive. `extra` adds entries (name -> bytes), `preview` is `{ bytes, source? }`. */
const makeNote = async ({ md, extra = {}, preview = null, title = 'Notiz', created = '2026-12-01T08:00:00.000Z', modified = created, kind = 'markdown', famdText = null }) => {
  const entries = kind === 'famd' ? { 'note.famd': encoder.encode(famdText ?? md) } : { 'note.md': encoder.encode(md) }
  if (kind === 'markdown' && famdText !== null) entries['note.famd'] = encoder.encode(famdText)
  for (const [name, bytes] of Object.entries(extra)) entries[name] = bytes
  if (preview) entries['preview.pdf'] = preview.bytes
  const written = await core.writeFanote({
    kind, title, created, modified, generator: GENERATOR, entries,
    ...(preview ? { preview: preview.source ? { source: preview.source } : 'current' } : {}),
  })
  return written
}
const randomBytes = (size) => { const bytes = new Uint8Array(size); for (let i = 0; i < size; i += 1) bytes[i] = (i * 2654435761 + (i >> 7) * 40503 + ++idCounter) & 255; return bytes }
const pdfBytes = (label) => encoder.encode(`%PDF-1.4\n% ${label}\n%%EOF\n`)
const readEntry = async (bytes, name) => decoder.decode(await core.openFanote(bytes).read(name))
const manifestOf = (bytes) => core.openFanote(bytes).manifest

// ── Hosts ──
const createMemoryHost = (id) => {
  const files = new Map()
  const state = new Map()
  const secrets = { value: null }
  let clock = 1_700_000_000_000
  return {
    files,
    put(file, bytes) { clock += 1000; files.set(file, { bytes, mtimeMs: clock }) },
    bytes(file) { return files.has(file) ? files.get(file).bytes : null },
    names() { return [...files.keys()].sort() },
    async vaultId() { return `vault-${id}` },
    async scan() { return [...files].map(([file, entry]) => ({ path: file, size: entry.bytes.byteLength, mtimeMs: entry.mtimeMs })) },
    async read(file) { if (!files.has(file)) throw new Error(`missing ${file}`); return files.get(file).bytes },
    async write(file, bytes, mtimeMs) { clock += 1000; files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
    async remove(file) { files.delete(file) },
    state,
    async readState(vaultId) { return state.get(vaultId) ?? null },
    async writeState(vaultId, json) { if (json === null) state.delete(vaultId); else state.set(vaultId, json) },
    async readSecrets() { return secrets.value },
    async writeSecrets(json) { secrets.value = json },
  }
}

// ── The server side of the format, around the real server ──
/** One wrapper per device: the request log, the 426 gate, the account patch and a hook before the next upload. */
const createWire = () => {
  const wire = { log: [], reject426: false, accountMaxFileBytes: undefined, beforeUpload: null, proxyMaxBody: null, json413Above: null, failAbove: null, maxSingleRequestBytes: undefined, chunkedUpload: undefined }
  wire.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url)
    const method = init.method ?? 'GET'
    const headers = new Headers(init.headers)
    const tail = url.pathname.replace('/api/v1/sync', '')
    const size = Number(headers.get('content-length') ?? 0)
    wire.log.push({ method, path: tail, client: headers.get('x-fanotes-client'), size })
    // A proxy in front of the server (Cloudflare) refuses a large body with its own HTML page; the server is never reached.
    if (wire.proxyMaxBody !== null && size > wire.proxyMaxBody) {
      return new Response('<html><head><title>413 Request Entity Too Large</title></head><body><center><h1>413 Request Entity Too Large</h1></center><hr><center>cloudflare</center></body></html>', { status: 413, headers: { 'Content-Type': 'text/html' } })
    }
    const declared = method === 'POST' && /\/uploads$/u.test(tail) ? Number(JSON.parse(String(init.body ?? '{}')).size) : size
    if (wire.json413Above !== null && (method === 'PUT' || (method === 'POST' && /\/uploads$/u.test(tail))) && declared > wire.json413Above) {
      return new Response(JSON.stringify({ error: 'Die Datei ist zu groß.' }), { status: 413, headers: { 'Content-Type': 'application/json' } })
    }
    // `{ bytes, status }`: a full server disk (507), or no connection at all (0), for the big uploads only.
    if (wire.failAbove && method === 'PUT' && size > wire.failAbove.bytes) {
      if (!wire.failAbove.status) throw new TypeError('fetch failed')
      return new Response(JSON.stringify({ error: 'Der Server ist voll.' }), { status: wire.failAbove.status, headers: { 'Content-Type': 'application/json' } })
    }
    if (wire.reject426 && /^\/(changes|files)/u.test(tail)) {
      return new Response(JSON.stringify({ error: 'Dieses Konto verwendet das neue Notizformat.', reason: 'format', required: 'fanote1' }), { status: 426, headers: { 'Content-Type': 'application/json', 'X-FaNotes-Rejected': 'format' } })
    }
    if (method === 'PUT' && wire.beforeUpload) {
      const hook = wire.beforeUpload
      wire.beforeUpload = null
      await hook()
    }
    if (!headers.has('accept-language')) headers.set('Accept-Language', 'de-CH,de;q=0.9')
    const response = await nodeFetch(input, { ...init, headers })
    if (method === 'GET' && tail === '/limits' && response.ok) {
      // A server that says how big one request may be (a direct host, or a proxy it knows about). Chunked uploads
      // are advertised only where a case asks for them (the server module may offer them).
      const body = await response.json()
      if (wire.maxSingleRequestBytes !== undefined) body.maxSingleRequestBytes = wire.maxSingleRequestBytes
      if (wire.chunkedUpload) body.chunkedUpload = wire.chunkedUpload
      else delete body.chunkedUpload
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (method === 'GET' && tail === '/account' && response.ok && 'accountMaxFileBytes' in wire && wire.accountMaxFileBytes !== undefined) {
      const body = await response.json()
      if (wire.accountMaxFileBytes === null) delete body.usage.maxFileBytes
      else body.usage.maxFileBytes = wire.accountMaxFileBytes
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return response
  }
  wire.count = (predicate) => wire.log.filter(predicate).length
  return wire
}

const createDevice = (name, { busy = () => false, now = undefined } = {}) => {
  const host = createMemoryHost(name)
  const wire = createWire()
  const flags = { capable: true, attachments: false, busy }
  const engine = new SyncEngine(new SyncApi(ORIGIN, wire.fetch))
  engine.attach(host, {
    platform: 'linux',
    deviceName: () => name,
    automatic: () => false,
    mergeBases: true,
    includeAttachments: () => flags.attachments,
    isPathBusy: (file) => flags.busy(file),
    fanoteCapable: () => flags.capable,
    appVersion: () => '2026.12.1',
    ...(now ? { now } : {}),
  })
  return { name, host, wire, flags, engine }
}
const syncOk = async (device, label) => {
  await device.engine.syncNow('manual')
  const state = device.engine.getState()
  assert.equal(state.status, 'idle', `${label}: ${state.error}`)
  return state
}
const conflictCopies = (device) => device.host.names().filter((name) => name.includes('(Konflikt'))
const logText = (device) => device.engine.getState().log.map((entry) => entry.text).join('\n')

try {
  // ── Path rules ──
  assert.ok(isNoteSyncPath('Fach/Notiz.fanote'), '.fanote is a note')
  assert.ok(isSyncablePath('Fach/Notiz.fanote', { includeAttachments: false }), 'a .fanote syncs with attachments off')
  assert.ok(!isNoteSyncPath('Fach/bild.png'))
  assert.ok(!isSyncablePath('.fanotes/legacy-backup/m1/Notiz.md'), 'the legacy backup is never synced')
  assert.ok(!isSyncablePath('.fanotes/legacy-backup/m1/Notiz.fanote', { includeAttachments: true, includeHistory: true }))
  assert.ok(!isSyncablePath('.fanotes/fanote-migration.json'), 'the migration journal is local')
  assert.ok(isSyncablePath('.fanotes/fanote-aliases.json'), 'the alias map is note metadata')

  // ── noteSyncKind / identity of archives ──
  {
    const full = (await makeNote({ md: '# Titel\n\nText\n' })).bytes
    assert.equal(famd.noteSyncKind('A/X.fanote', full), 'present')
    const blank = (await makeNote({ md: '   \n' })).bytes
    assert.equal(famd.noteSyncKind('A/X.fanote', blank), 'blank')
    const blankWithPreview = (await makeNote({ md: '', preview: { bytes: pdfBytes('big preview') } })).bytes
    assert.equal(famd.noteSyncKind('A/X.fanote', blankWithPreview), 'blank', 'preview.pdf never counts as content')
    const blankWithPdf = (await makeNote({ md: '', extra: { 'document.pdf': pdfBytes('doc') } })).bytes
    assert.equal(famd.noteSyncKind('A/X.fanote', blankWithPdf), 'present', 'a stored document.pdf is content')
    const pdfNote = (await core.writeFanote({ kind: 'pdf', title: 'P', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: GENERATOR, entries: { 'document.pdf': pdfBytes('x') } })).bytes
    assert.equal(famd.noteSyncKind('A/X.fanote', pdfNote), 'present')
    const emptyStory = (await core.writeFanote({ kind: 'story', title: 'S', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: GENERATOR, entries: { 'story.json': encoder.encode(JSON.stringify({ format: 'fanotes-story', binder: [] })) } })).bytes
    assert.equal(famd.noteSyncKind('A/X.fanote', emptyStory), 'blank', 'a story with an empty binder and no other entries is blank')
    const story = (await core.writeFanote({ kind: 'story', title: 'S', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: GENERATOR, entries: { 'story.json': encoder.encode(JSON.stringify({ binder: [] })), 'scenes/a.md': encoder.encode('Szene') } })).bytes
    assert.equal(famd.noteSyncKind('A/X.fanote', story), 'present', 'a story with a scene is content')
    assert.equal(famd.noteSyncKind('A/X.fanote', full.subarray(0, full.length - 40)), 'unreadable', 'a truncated archive is unreadable')
    assert.equal(famd.noteSyncKind('A/X.fanote', encoder.encode('not a zip at all')), 'unreadable')
    assert.equal(famd.noteSyncKind('A/X.fanote', new Uint8Array(0)), 'blank', 'an empty file is blank, as for every note')
    // The CRC of the main entry decides: flip one byte of its stored data.
    const stored = (await makeNote({ md: 'x'.repeat(5000) + '\n' })).bytes
    const directory = core.readZipDirectory(stored)
    const entry = directory.byName.get('note.md')
    const damaged = stored.slice()
    damaged[entry.dataOffset + Math.min(5, entry.compressedSize - 1)] ^= 0xff
    assert.equal(famd.noteSyncKind('A/X.fanote', damaged), 'unreadable', 'a main entry that fails its CRC is unreadable')
    // Identity: content only (preview, title and timestamps do not count).
    const idBytes = async (bytes) => Buffer.from(famd.identitySyncBytes('A/X.fanote', bytes)).toString('hex')
    const one = (await makeNote({ md: 'gleich\n', title: 'Eins', preview: { bytes: pdfBytes('eins') } })).bytes
    const two = (await makeNote({ md: 'gleich\n', title: 'Zwei', modified: '2026-12-02T09:00:00.000Z', preview: { bytes: pdfBytes('zwei zwei') } })).bytes
    const three = (await makeNote({ md: 'anders\n' })).bytes
    assert.equal(await idBytes(one), await idBytes(two), 'same entries = same note')
    assert.notEqual(await idBytes(one), await idBytes(three))
    assert.equal(famd.identitySyncBytes('A/X.fanote', damaged.subarray(0, 100)), null)
  }

  // ── Devices ──
  const A = createDevice('Laptop')
  const B = createDevice('Zweitgerät')
  await A.engine.start()
  await A.engine.register('fanote-sync@example.com', PASSWORD)
  await B.engine.start()
  await B.engine.login('fanote-sync@example.com', PASSWORD)

  // ── The capability header: from every build that reads archives, whatever the flag (review 1, high) ──
  const base1 = await makeNote({ md: '# Erste\n\nDrei\n\nAbsätze\n', title: 'Erste' })
  A.wire.log.length = 0
  B.wire.log.length = 0
  await syncOk(A, 'A, flag off')
  await syncOk(B, 'B, flag off')
  assert.ok(A.wire.log.length > 0 && B.wire.log.length > 0)
  for (const request of [...A.wire.log, ...B.wire.log]) assert.match(request.client ?? '', /^desktop\/2026\.12\.1 \(linux\); formats=fanote1$/u, `${request.method} ${request.path} carries the header`)
  {
    // A build that cannot read archives (an old one) sends none.
    const old = createDevice('Altgerät')
    old.flags.capable = false
    await old.engine.start()
    await old.engine.login('fanote-sync@example.com', PASSWORD)
    await syncOk(old, 'an incapable device')
    assert.ok(old.wire.log.length > 0 && old.wire.log.every((request) => request.client === null), 'no header without the capability')
    old.engine.dispose()
    // It counts as a live device that blocks the conversion; remove it so the account can convert below.
    const devices = (await A.engine.refreshAccount()).devices ?? []
    for (const device of devices) if (device.name === 'Altgerät') await A.engine.removeDevice(device.id)
  }

  // ── Before the account converts, archives and the deletes of the legacy notes they replace wait (review 1, blocker 8) ──
  A.host.put('Alt/Vorher.md', encoder.encode('# Vorher\n\nlegacy\n'))
  await syncOk(A, 'A uploads a legacy note')
  await syncOk(B, 'B pulls it')
  assert.ok(B.host.bytes('Alt/Vorher.md'))
  A.host.put('Erste.fanote', base1.bytes)
  const vorher = await makeNote({ md: '# Vorher\n\nlegacy\n', title: 'Vorher' })
  A.host.put('Alt/Vorher.fanote', vorher.bytes)
  A.host.files.delete('Alt/Vorher.md')
  A.engine.markDeleted('Alt/Vorher.md')
  let heldState = await syncOk(A, 'A while the account is not converted')
  assert.equal(heldState.formatHeld, 3, 'two archives and one legacy delete wait')
  await syncOk(B, 'B pulls')
  assert.equal(B.host.bytes('Erste.fanote'), null, 'no archive reaches the server before the conversion')
  assert.ok(B.host.bytes('Alt/Vorher.md'), 'the legacy note is not deleted before the conversion')
  // A legacy note that vanished next to its archive (no delete mark) is neither downloaded again nor deleted.
  A.host.put('Alt/Weg.md', encoder.encode('weg\n'))
  await syncOk(A, 'A uploads Weg.md')
  A.host.put('Alt/Weg.fanote', (await makeNote({ md: 'weg\n', title: 'Weg' })).bytes)
  A.host.files.delete('Alt/Weg.md')
  heldState = await syncOk(A, 'A after Weg.md vanished')
  assert.equal(A.host.bytes('Alt/Weg.md'), null, 'not put back next to its archive (a duplicate)')
  await syncOk(B, 'B pulls')
  assert.ok(B.host.bytes('Alt/Weg.md'), 'and not deleted on the server')
  // The account converts (A leads): the gate closes and what waited goes out.
  await A.engine.fanoteFormatStep('claim')
  await A.engine.fanoteFormatStep('progress', { done: 0, total: 1 })
  await A.engine.fanoteFormatStep('done')
  assert.equal((await B.engine.fanoteFormatState()).state, 'converted')
  heldState = await syncOk(A, 'A after the conversion')
  assert.equal(heldState.formatHeld, 1, 'only the vanished legacy note (no delete mark) still waits')
  await syncOk(B, 'B pulls the conversion')
  assert.deepEqual(B.host.bytes('Erste.fanote'), base1.bytes, 'a new .fanote on A arrives on B unchanged')
  assert.ok(B.host.bytes('Alt/Vorher.fanote'))
  assert.equal(B.host.bytes('Alt/Vorher.md'), null, 'the replaced legacy note is deleted once the account converted')
  A.engine.markDeleted('Alt/Weg.md')
  heldState = await syncOk(A, 'A marks Weg.md')
  assert.equal(heldState.formatHeld, 0)
  await syncOk(B, 'B pulls')
  assert.equal(B.host.bytes('Alt/Weg.md'), null)

  // ── Delete, rename and move of an archive note go out under the archive path (review 1, blocker 2) ──
  {
    for (const name of ['Weg1', 'Weg2', 'Umbenannt', 'Verschoben']) A.host.put(`Ordner/${name}.fanote`, (await makeNote({ md: `${name}\n`, title: name })).bytes)
    await syncOk(A, 'A uploads four archive notes')
    await syncOk(B, 'B pulls them')
    const tree = [{ name: 'Ordner', relativePath: 'Ordner', kind: 'folder', children: ['Weg1', 'Weg2', 'Umbenannt', 'Verschoben'].map((name) => ({ name: `${name}.md`, relativePath: `Ordner/${name}.md`, kind: 'file', extension: 'md', archivePath: `Ordner/${name}.fanote` })) }]
    assert.equal(syncPathOfEntry(tree, 'Ordner/Weg1.md'), 'Ordner/Weg1.fanote')
    assert.equal(syncPathOfEntry(tree, 'Ordner'), 'Ordner', 'a folder keeps its path')
    assert.equal(syncPathOfEntry(tree, 'Ordner/Neu.md'), 'Ordner/Neu.md', 'an unknown entry keeps its path')
    // Trash (App.tsx trashEntry): the archive goes, the app marks what the tree entry names.
    A.host.files.delete('Ordner/Weg1.fanote')
    A.engine.markDeleted(syncPathOfEntry(tree, 'Ordner/Weg1.md'))
    // A caller that only knows the logical path: the engine maps it to the tracked archive.
    A.host.files.delete('Ordner/Weg2.fanote')
    A.engine.markDeleted('Ordner/Weg2.md')
    // Rename and move: the old archive name is marked, the new one is a new file.
    A.host.files.set('Ordner/Neu benannt.fanote', A.host.files.get('Ordner/Umbenannt.fanote'))
    A.host.files.delete('Ordner/Umbenannt.fanote')
    A.engine.markDeleted(syncPathOfEntry(tree, 'Ordner/Umbenannt.md'))
    A.host.files.set('Anderswo/Verschoben.fanote', A.host.files.get('Ordner/Verschoben.fanote'))
    A.host.files.delete('Ordner/Verschoben.fanote')
    A.engine.markDeleted(syncPathOfEntry(tree, 'Ordner/Verschoben.md'))
    await syncOk(A, 'A after trash, rename and move')
    for (const name of ['Weg1', 'Weg2', 'Umbenannt', 'Verschoben']) assert.equal(A.host.bytes(`Ordner/${name}.fanote`), null, `${name}: not downloaded again on A`)
    await syncOk(B, 'B pulls')
    for (const name of ['Weg1', 'Weg2', 'Umbenannt', 'Verschoben']) assert.equal(B.host.bytes(`Ordner/${name}.fanote`), null, `${name}: gone on B`)
    assert.ok(B.host.bytes('Ordner/Neu benannt.fanote'))
    assert.ok(B.host.bytes('Anderswo/Verschoben.fanote'))
  }

  // ── A legacy delete goes out only once the archive that replaced it is on the server (review 2, B-new) ──
  {
    let clock = Date.parse('2026-12-04T08:00:00.000Z')
    const C = createDevice('Umwandler', { now: () => clock })
    await C.engine.start()
    await C.engine.login('fanote-sync@example.com', PASSWORD)
    await syncOk(C, 'C pulls')
    const pdf = new Uint8Array([...pdfBytes('Buch'), ...randomBytes(40 * 1024)])
    const md = encoder.encode(`# Buch\n\n${'Zeile mit Text. '.repeat(2000)}`)
    C.host.put('Buch.pdf', pdf)
    C.host.put('Buch.md', md)
    await syncOk(C, 'C uploads the legacy note')
    await syncOk(B, 'B pulls it')
    assert.deepEqual(B.host.bytes('Buch.pdf'), pdf)
    // The conversion on C: one archive bigger than what the proxy takes, while each legacy file was smaller.
    const archive = await core.writeFanote({ kind: 'pdf', title: 'Buch', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: GENERATOR, entries: { 'document.pdf': new Uint8Array([...pdf, ...randomBytes(80 * 1024)]), 'note.md': md } })
    C.wire.proxyMaxBody = 60 * 1024
    assert.ok(archive.bytes.byteLength > C.wire.proxyMaxBody && pdf.byteLength + 28 < C.wire.proxyMaxBody && md.byteLength + 28 < C.wire.proxyMaxBody)
    C.host.put('Buch.fanote', archive.bytes)
    C.host.files.delete('Buch.pdf')
    C.host.files.delete('Buch.md')
    C.engine.markDeleted('Buch.pdf')
    C.engine.markDeleted('Buch.md')
    C.wire.log.length = 0
    let state = await syncOk(C, 'C: the archive meets the proxy 413')
    assert.ok(state.failed.some((item) => item.path === 'Buch.fanote'), 'the archive is listed as not synced')
    assert.equal(C.wire.count((request) => request.method === 'DELETE'), 0, 'no legacy delete was sent')
    assert.equal(state.formatHeld, 2, 'both deletes wait, and the status says so')
    assert.match(syncStatusLabel(state), / · 2 Notizen im neuen Format warten$/u, 'the status line shows what waits')
    await syncOk(B, 'B pulls')
    assert.deepEqual(B.host.bytes('Buch.pdf'), pdf, 'the note is still on the other device')
    assert.deepEqual(B.host.bytes('Buch.md'), md)
    // A later cycle that still cannot send the archive keeps waiting; the legacy files are not put back on C either.
    state = await syncOk(C, 'C again')
    assert.equal(C.host.bytes('Buch.pdf'), null)
    assert.equal(state.formatHeld, 2)
    // Once the archive goes through, the deletes follow in the same cycle.
    clock += 7 * 60 * 60 * 1000
    C.wire.proxyMaxBody = null
    state = await syncOk(C, 'C after the limit is gone')
    assert.ok(!state.failed.some((item) => item.path === 'Buch.fanote'))
    assert.equal(state.formatHeld, 0)
    await syncOk(B, 'B pulls the conversion')
    assert.deepEqual(B.host.bytes('Buch.fanote'), archive.bytes)
    assert.equal(B.host.bytes('Buch.pdf'), null)
    assert.equal(B.host.bytes('Buch.md'), null)
    C.engine.dispose()
  }

  // ── The pictures and PDF side pages of a converted note go only once every archive that holds them is on the server ──
  {
    let clock = Date.parse('2026-12-18T08:00:00.000Z')
    const P = createDevice('Bilder-Laptop', { now: () => clock })
    const Q = createDevice('Bilder-Tablet')
    for (const device of [P, Q]) {
      await device.engine.start()
      await device.engine.login('fanote-sync@example.com', PASSWORD)
      await syncOk(device, `${device.name} starts`)
    }
    const shown = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
    const single = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'
    const orphan = 'cccccccc-3333-4333-8333-cccccccccccc'
    const sheet = (id, extension = 'png') => `.fanotes/worksheets/${id}.${extension}`
    const marker = (id) => `<!-- fanotes-worksheet:${id} -->\n`
    const side = '.fanotes/pdf-side/Bilder/Skript.pdf.famd'
    const loose = {
      'Bilder/Gross.md': encoder.encode(`${marker(shown)}Gross\n`), 'Bilder/Klein.md': encoder.encode(`${marker(shown)}${marker(single)}Klein\n`),
      'Bilder/Skript.pdf': pdfBytes('Skript'), [side]: encoder.encode('# Seite daneben\n'),
      [sheet(shown)]: randomBytes(900), [sheet(shown, 'json')]: encoder.encode(`{"id":"${shown}"}`), [sheet(single)]: randomBytes(700), [sheet(orphan)]: randomBytes(500),
    }
    for (const [name, bytes] of Object.entries(loose)) P.host.put(name, bytes)
    await syncOk(P, 'P uploads the old notes')
    await syncOk(Q, 'Q pulls them')
    for (const name of Object.keys(loose)) assert.deepEqual(Q.host.bytes(name), loose[name], name)
    // The conversion on P. `Gross` and `Skript` are bigger than what goes through, `Klein` is not; `Gross` and `Klein` show the same picture.
    const pictures = (...ids) => Object.fromEntries(ids.flatMap((id) => ['png', 'json'].filter((extension) => loose[sheet(id, extension)]).map((extension) => [`pictures/${id}.${extension}`, loose[sheet(id, extension)]])))
    const big = new Uint8Array(90 * 1024) // random: it must not compress
    for (let at = 0; at < big.length; at += 30 * 1024) crypto.getRandomValues(big.subarray(at, at + 30 * 1024))
    const archives = {
      'Bilder/Gross.fanote': (await makeNote({ md: `${marker(shown)}Gross\n`, title: 'Gross', extra: { ...pictures(shown), 'files/anhang.bin': big } })).bytes,
      'Bilder/Klein.fanote': (await makeNote({ md: `${marker(shown)}${marker(single)}Klein\n`, title: 'Klein', extra: pictures(shown, single) })).bytes,
      'Bilder/Skript.fanote': (await core.writeFanote({ kind: 'pdf', title: 'Skript', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: GENERATOR, entries: { 'document.pdf': pdfBytes('Skript'), 'side-pages.famd': loose[side], 'files/anhang.bin': big } })).bytes,
    }
    assert.ok(archives['Bilder/Gross.fanote'].byteLength > 80 * 1024 && archives['Bilder/Skript.fanote'].byteLength > 80 * 1024 && archives['Bilder/Klein.fanote'].byteLength < 20 * 1024)
    for (const [name, bytes] of Object.entries(archives)) P.host.put(name, bytes)
    for (const name of Object.keys(loose)) { P.host.files.delete(name); P.engine.markDeleted(name) }
    const deletes = () => P.wire.count((request) => request.method === 'DELETE')
    const still = [`Bilder/Gross.md`, 'Bilder/Skript.pdf', side, sheet(shown), sheet(shown, 'json')]
    for (const [label, refuse, allow] of [
      ['the server disk is full (507)', () => { P.wire.failAbove = { bytes: 60 * 1024, status: 507 } }, () => { P.wire.failAbove = null }],
      ['no connection', () => { P.wire.failAbove = { bytes: 60 * 1024, status: 0 } }, () => { P.wire.failAbove = null }],
      ['413', () => { P.wire.proxyMaxBody = 60 * 1024 }, () => {}],
    ]) {
      refuse()
      for (let cycle = 0; cycle < 2; cycle += 1) await P.engine.syncNow('manual')
      allow()
      await syncOk(Q, `${label}: Q pulls`)
      for (const name of still) assert.deepEqual(Q.host.bytes(name), loose[name], `${label}: ${name} is still on the other device, like the note that shows it`)
      for (const name of Object.keys(loose)) assert.equal(P.host.bytes(name), null, `${label}: ${name} does not come back on P`)
    }
    // What does not depend on a refused archive is gone: the picture only `Klein` shows, and one that nothing shows.
    assert.deepEqual(Q.host.bytes('Bilder/Klein.fanote'), archives['Bilder/Klein.fanote'])
    for (const name of ['Bilder/Klein.md', sheet(single), sheet(orphan)]) assert.equal(Q.host.bytes(name), null, `${name} waits for nothing`)
    assert.equal(P.engine.getState().formatHeld, 2, 'the status counts notes, not their pictures')
    assert.match(logText(P), /Bilder und Zusatzseiten werden erst gelöscht/u)
    // Once the archives go through, the rest follows in the same cycle.
    clock += 7 * 60 * 60 * 1000
    P.wire.proxyMaxBody = null
    await syncOk(P, 'P after the limit is gone')
    await syncOk(Q, 'Q pulls the conversion')
    for (const [name, bytes] of Object.entries(archives)) assert.deepEqual(Q.host.bytes(name), bytes, name)
    for (const name of Object.keys(loose)) assert.equal(Q.host.bytes(name), null, `${name} is gone on Q`)

    // An archive that cannot be read may hold any picture: pictures wait for it, but for a day at most.
    const late = 'dddddddd-4444-4444-8444-dddddddddddd'
    P.host.put(sheet(late), randomBytes(400))
    await syncOk(P, 'P uploads one more picture')
    await syncOk(Q, 'Q pulls it')
    P.host.files.set('Bilder/Defekt.fanote', { bytes: encoder.encode('kein Archiv'), mtimeMs: clock })
    P.host.files.delete(sheet(late))
    P.engine.markDeleted(sheet(late))
    let before = deletes()
    await P.engine.syncNow('manual')
    assert.equal(deletes(), before, 'waits: the unreadable archive is new')
    clock += 25 * 60 * 60 * 1000
    before = deletes()
    await P.engine.syncNow('manual')
    assert.equal(deletes(), before + 1, 'not for ever')
    await syncOk(Q, 'Q pulls the delete')
    assert.equal(Q.host.bytes(sheet(late)), null)
    P.host.files.delete('Bilder/Defekt.fanote')
    P.engine.dispose()
    Q.engine.dispose()
  }

  // ── An edit on A reaches B ──
  const edit1 = await makeNote({ md: '# Erste\n\nDrei\n\nAbsätze mit Änderung\n', title: 'Erste', created: manifestOf(base1.bytes).created, modified: '2026-12-01T09:00:00.000Z' })
  A.host.put('Erste.fanote', edit1.bytes)
  await syncOk(A, 'A uploads the edit')
  await syncOk(B, 'B pulls the edit')
  assert.deepEqual(B.host.bytes('Erste.fanote'), edit1.bytes, 'an edit arrives')
  assert.deepEqual(conflictCopies(B), [])

  // ── Concurrent edits of different entries merge, no conflict copy ──
  {
    const paragraphs = ['Eins', 'Zwei', 'Drei', 'Vier', 'Fünf', 'Sechs', 'Sieben'].map((word) => `${word} Absatz\n`).join('\n')
    const original = await makeNote({ md: paragraphs, title: 'Merge', extra: { 'pictures/a.png': randomBytes(300) }, preview: { bytes: pdfBytes('v0') } })
    A.host.put('Merge.fanote', original.bytes)
    await syncOk(A, 'A uploads Merge')
    await syncOk(B, 'B pulls Merge')
    const created = manifestOf(original.bytes).created
    // A edits the first paragraph; B edits the last one and adds a picture. Both offline.
    const basePicture = await core.openFanote(original.bytes).read('pictures/a.png')
    const fromA = await makeNote({ md: paragraphs.replace('Eins Absatz', 'Eins von A'), title: 'Merge', created, modified: '2026-12-01T10:00:00.000Z', extra: { 'pictures/a.png': basePicture }, preview: { bytes: pdfBytes('v0'), source: manifestOf(original.bytes).contentHash } })
    const fromB = await makeNote({ md: paragraphs.replace('Sieben Absatz', 'Sieben von B'), title: 'Merge', created, modified: '2026-12-01T10:05:00.000Z', extra: { 'pictures/a.png': basePicture, 'pictures/b.png': randomBytes(500) }, preview: { bytes: pdfBytes('v0'), source: manifestOf(original.bytes).contentHash } })
    A.host.put('Merge.fanote', fromA.bytes)
    B.host.put('Merge.fanote', fromB.bytes)
    await syncOk(A, 'A uploads its edit')
    await syncOk(B, 'B pulls, merges and uploads')
    assert.deepEqual(conflictCopies(B), [], 'merged entries never leave a conflict copy')
    assert.equal(B.engine.getState().conflicts.length, 0)
    const mergedOnB = B.host.bytes('Merge.fanote')
    const archive = core.openFanote(mergedOnB)
    const text = await archive.readText('note.md')
    assert.match(text, /Eins von A/u, "A's edit is in the merge")
    assert.match(text, /Sieben von B/u, "B's edit is in the merge")
    assert.ok(archive.has('pictures/b.png'), "B's new picture is in the merge")
    assert.ok(archive.has('pictures/a.png'))
    assert.equal(archive.manifest.created, created, 'created is kept')
    assert.ok(archive.manifest.preview && archive.manifest.preview.stale, 'the merged preview is kept and stale')
    assert.equal(archive.manifest.preview.source, manifestOf(original.bytes).contentHash, 'it keeps its old source')
    assert.deepEqual(archive.warnings, [], 'the merged archive is clean')
    await syncOk(A, 'A pulls the merge')
    assert.deepEqual(A.host.bytes('Merge.fanote'), mergedOnB, 'both devices end on the same bytes')
    assert.deepEqual(conflictCopies(A), [])
    assert.match(logText(B), /zusammengeführt/u)
  }

  // ── The same entry changed differently: one whole-archive conflict copy holding both versions ──
  {
    const original = await makeNote({ md: 'Alles gleich\n', title: 'Streit', extra: { 'files/x.txt': encoder.encode('basis') } })
    A.host.put('Streit.fanote', original.bytes)
    await syncOk(A, 'A uploads Streit')
    await syncOk(B, 'B pulls Streit')
    const created = manifestOf(original.bytes).created
    const fromA = await makeNote({ md: 'Alles gleich\n', title: 'Streit', created, modified: '2026-12-01T11:00:00.000Z', extra: { 'files/x.txt': encoder.encode('von A') } })
    const fromB = await makeNote({ md: 'Alles gleich\n', title: 'Streit', created, modified: '2026-12-01T11:01:00.000Z', extra: { 'files/x.txt': encoder.encode('von B') } })
    A.host.put('Streit.fanote', fromA.bytes)
    B.host.put('Streit.fanote', fromB.bytes)
    await syncOk(A, 'A uploads its edit')
    await syncOk(B, 'B pulls and keeps both')
    const copies = conflictCopies(B)
    assert.equal(copies.length, 1, `exactly one conflict copy: ${copies.join(', ')}`)
    assert.match(copies[0], /^Streit \(Konflikt Zweitgerät \d{4}-\d{2}-\d{2} \d{2}-\d{2}\)\.fanote$/u, 'the copy is one .fanote file')
    assert.deepEqual(B.host.bytes('Streit.fanote'), fromA.bytes, "the server's version keeps the path")
    assert.deepEqual(B.host.bytes(copies[0]), fromB.bytes, "B's version is kept whole in the copy")
    assert.equal(B.engine.getState().conflicts.length, 1)
    assert.equal(await readEntry(B.host.bytes(copies[0]), 'files/x.txt'), 'von B')
    // Text edited on the same lines on both sides cannot merge either.
    const text0 = await makeNote({ md: 'Zeile eins\n\nZeile zwei\n', title: 'Text' })
    A.host.put('Text.fanote', text0.bytes)
    await syncOk(A, 'A uploads Text')
    await syncOk(B, 'B pulls Text')
    const tc = manifestOf(text0.bytes).created
    A.host.put('Text.fanote', (await makeNote({ md: 'Zeile eins A\n\nZeile zwei\n', title: 'Text', created: tc, modified: '2026-12-01T12:00:00.000Z' })).bytes)
    B.host.put('Text.fanote', (await makeNote({ md: 'Zeile eins B\n\nZeile zwei\n', title: 'Text', created: tc, modified: '2026-12-01T12:01:00.000Z' })).bytes)
    await syncOk(A, 'A uploads Text')
    await syncOk(B, 'B pulls Text with a clash')
    assert.equal(conflictCopies(B).filter((name) => name.startsWith('Text (')).length, 1, 'a clash in the text itself is one copy as well')
    await syncOk(B, 'B settles')
    await syncOk(A, 'A settles')
  }

  // ── Equal content = the same note: the server's version, no copy ──
  {
    const first = await makeNote({ md: 'Dieselbe Notiz\n', title: 'Gleich', modified: '2026-12-01T13:00:00.000Z', preview: { bytes: pdfBytes('preview von A') } })
    const second = await makeNote({ md: 'Dieselbe Notiz\n', title: 'Gleich', modified: '2026-12-01T13:30:00.000Z', preview: { bytes: pdfBytes('ganz anderes preview von B') } })
    assert.notDeepEqual(first.bytes, second.bytes)
    assert.equal(first.manifest.contentHash, second.manifest.contentHash)
    const conflictsBefore = B.engine.getState().conflicts.length
    A.host.put('Gleich.fanote', first.bytes)
    B.host.put('Gleich.fanote', second.bytes)
    await syncOk(A, 'A uploads Gleich')
    await syncOk(B, 'B meets the same note')
    assert.deepEqual(conflictCopies(B).filter((name) => name.startsWith('Gleich')), [], 'no copy for equal content')
    assert.deepEqual(B.host.bytes('Gleich.fanote'), first.bytes, "B takes the server's version")
    assert.equal(B.engine.getState().conflicts.length, conflictsBefore, 'no new conflict entry')
  }

  // ── Preview-only changes lose silently ──
  {
    const original = await makeNote({ md: '# Vorschau\n\nText\n', title: 'Vorschau', preview: { bytes: pdfBytes('alt') } })
    const created = manifestOf(original.bytes).created
    A.host.put('Vorschau.fanote', original.bytes)
    await syncOk(A, 'A uploads Vorschau')
    await syncOk(B, 'B pulls Vorschau')
    // B refreshes the preview only (same content); meanwhile A edits the note.
    const refreshed = await makeNote({ md: '# Vorschau\n\nText\n', title: 'Vorschau', created, modified: manifestOf(original.bytes).modified, preview: { bytes: pdfBytes('neu von B') } })
    assert.equal(refreshed.manifest.contentHash, manifestOf(original.bytes).contentHash)
    B.host.put('Vorschau.fanote', refreshed.bytes)
    const edited = await makeNote({ md: '# Vorschau\n\nText, geändert\n', title: 'Vorschau', created, modified: '2026-12-01T14:00:00.000Z', preview: { bytes: pdfBytes('alt'), source: manifestOf(original.bytes).contentHash } })
    A.host.put('Vorschau.fanote', edited.bytes)
    await syncOk(A, 'A uploads the edit')
    B.wire.log.length = 0
    await syncOk(B, 'B: the preview-only change loses')
    assert.deepEqual(B.host.bytes('Vorschau.fanote'), edited.bytes, "the remote change wins")
    assert.deepEqual(conflictCopies(B).filter((name) => name.startsWith('Vorschau')), [])
    assert.equal(B.wire.count((request) => request.method === 'PUT'), 0, 'no upload, no 409 loop')

    // The same race inside the push: the new revision arrives between B's pull and its upload (a 409).
    const second = await makeNote({ md: '# Vorschau\n\nText, geändert\n', title: 'Vorschau', created, modified: manifestOf(edited.bytes).modified, preview: { bytes: pdfBytes('zweite vorschau von B') , source: manifestOf(edited.bytes).contentHash } })
    B.host.put('Vorschau.fanote', second.bytes)
    const raceEdit = await makeNote({ md: '# Vorschau\n\nText, nochmals geändert\n', title: 'Vorschau', created, modified: '2026-12-01T15:00:00.000Z' })
    B.wire.log.length = 0
    B.wire.beforeUpload = async () => {
      A.host.put('Vorschau.fanote', raceEdit.bytes)
      await syncOk(A, 'A uploads during B\'s push')
    }
    await syncOk(B, 'B: preview-only upload refused by a newer revision')
    assert.deepEqual(B.host.bytes('Vorschau.fanote'), raceEdit.bytes, 'the 409 applies the newer revision')
    assert.deepEqual(conflictCopies(B).filter((name) => name.startsWith('Vorschau')), [], 'no copy on a 409 either')
    assert.equal(B.wire.count((request) => request.method === 'PUT'), 1, 'one refused upload, no retry loop')
    await syncOk(B, 'B settles')

    // Preview-only and nothing remote: the refreshed preview does reach the other device.
    const refreshAgain = await makeNote({ md: '# Vorschau\n\nText, nochmals geändert\n', title: 'Vorschau', created, modified: manifestOf(raceEdit.bytes).modified, preview: { bytes: pdfBytes('frisch') } })
    B.host.put('Vorschau.fanote', refreshAgain.bytes)
    await syncOk(B, 'B uploads the refreshed preview')
    await syncOk(A, 'A pulls the preview')
    assert.deepEqual(A.host.bytes('Vorschau.fanote'), refreshAgain.bytes, 'a preview refresh propagates when nothing else changed')

    // A real edit here against a preview-only revision from elsewhere: the edit stays and is uploaded, no copy.
    const aPreview = await makeNote({ md: '# Vorschau\n\nText, nochmals geändert\n', title: 'Vorschau', created, modified: manifestOf(raceEdit.bytes).modified, preview: { bytes: pdfBytes('A rendert neu') } })
    A.host.put('Vorschau.fanote', aPreview.bytes)
    await syncOk(A, 'A uploads a preview-only revision')
    const bEdit = await makeNote({ md: '# Vorschau\n\nText, B tippt weiter\n', title: 'Vorschau', created, modified: '2026-12-01T16:00:00.000Z', preview: { bytes: pdfBytes('frisch'), source: manifestOf(refreshAgain.bytes).contentHash } })
    B.host.put('Vorschau.fanote', bEdit.bytes)
    await syncOk(B, "B's edit survives a remote preview-only revision")
    assert.deepEqual(conflictCopies(B).filter((name) => name.startsWith('Vorschau')), [])
    await syncOk(A, 'A pulls the edit')
    assert.match(await readEntry(A.host.bytes('Vorschau.fanote'), 'note.md'), /B tippt weiter/u)
  }

  /** The tablet's placeholder page, byte for byte (placeholderPreviewPdf in FanoteWorkspace.kt), and the source it writes for every preview. */
  const TABLET_SOURCE = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  const tabletPlaceholder = () => {
    const text = 'BT /F1 18 Tf 72 720 Td (Vorschau wird auf dem Computer erstellt.) Tj ET'
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>', `<< /Length ${text.length} >>\nstream\n${text}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
    let out = '%PDF-1.4\n'
    const offsets = objects.map((body, index) => { const at = out.length; out += `${index + 1} 0 obj\n${body}\nendobj\n`; return at })
    const xref = out.length
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
    return encoder.encode(out)
  }

  // ── A short note: the rendered preview is most of its bytes. An archive without one is no wiped note ──
  {
    // Two devices of an account of their own: many notes, and the server allows each account 1200 requests a minute.
    const [A, B] = [createDevice('Laptop'), createDevice('Zweitgerät')]
    await A.engine.start()
    await A.engine.register('fanote-preview@example.com', PASSWORD)
    await B.engine.start()
    await B.engine.login('fanote-preview@example.com', PASSWORD)
    await A.engine.fanoteFormatStep('claim')
    await A.engine.fanoteFormatStep('progress', { done: 0, total: 0 })
    await A.engine.fanoteFormatStep('done')
    await B.engine.fanoteFormatState()

    const { placeholderPreviewPdf } = require('../electron/fanote-store.cjs')
    const desktopPage = Buffer.from(placeholderPreviewPdf())
    const fanoteMerge = await vite.ssrLoadModule('/src/lib/sync/fanoteMerge.ts')
    assert.deepEqual([...fanoteMerge.PLACEHOLDER_PREVIEWS], [desktopPage, tabletPlaceholder()].map((page) => `${crc32(page) >>> 0}:${page.byteLength}`), 'the placeholder pages of both apps, as they write them')
    const ZEROS = '0'.repeat(64)
    const bigPage = () => Buffer.concat([pdfBytes('gerendert'), randomBytes(20_000)])
    for (const [title, own, sourceOfB] of [
      ['Kurz Computer', { bytes: desktopPage, source: ZEROS }],
      ['Kurz Tablet', { bytes: tabletPlaceholder(), source: TABLET_SOURCE }],
      // The bytes tell, not the source: a placeholder put in for size keeps the source of the preview it replaced...
      ['Kurz alte Quelle', { bytes: tabletPlaceholder(), source: 'a'.repeat(64) }],
      // ...and the tablet writes its "never rendered" source for a preview it did render.
      ['Kurz vom Tablet gerendert', { bytes: desktopPage, source: ZEROS }, TABLET_SOURCE],
      ['Kurz ohne Vorschau', null],
    ]) for (const alsoText of [false, true]) {
      const name = `${title}${alsoText ? ' zwei' : ''}.fanote`
      const body = '# Kurz\n\nEins\n\nZwei\n\nDrei\n'
      const original = await makeNote({ md: body, title: 'Kurz', preview: own })
      const { created, modified } = manifestOf(original.bytes)
      A.host.put(name, original.bytes)
      await syncOk(A, 'A uploads a short note')
      await syncOk(B, 'B pulls the short note')
      const fromB = await makeNote({ md: alsoText ? body.replace('Drei', 'Drei von B') : body, title: 'Kurz', created, modified: alsoText ? '2026-12-01T16:20:00.000Z' : modified, preview: { bytes: bigPage(), ...(sourceOfB ? { source: sourceOfB } : {}) } })
      B.host.put(name, fromB.bytes)
      await syncOk(B, 'B uploads it with a rendered preview')
      A.host.put(name, (await makeNote({ md: body.replace('Eins', 'Eins von A'), title: 'Kurz', created, modified: '2026-12-01T16:10:00.000Z', preview: own })).bytes)
      for (let round = 0; round < 2; round += 1) { await syncOk(A, "A's edit goes on top"); await syncOk(B, 'B pulls it') }
      for (const device of [A, B]) {
        assert.deepEqual(conflictCopies(device).filter((copy) => copy.startsWith('Kurz')), [], `${name}: no conflict copy`)
        const text = await readEntry(device.host.bytes(name), 'note.md')
        assert.match(text, /Eins von A/u, 'the edit is in the note')
        if (alsoText) assert.match(text, /Drei von B/u, 'and the other one, too')
        const { preview } = core.openFanote(device.host.bytes(name)).manifest
        assert.deepEqual([preview.stale, preview.source], [true, manifestOf(fromB.bytes).preview.source], `${name}: the rendered preview is kept with its old source, so it is rendered again`)
        assert.ok(device.host.bytes(name).byteLength > 20_000, `${name}: with the rendered page`)
      }
    }

    // ── Too large for the sync with the rendered preview: a placeholder, and that is no wiped note either ──
    for (const alsoText of [false, true]) {
      const name = alsoText ? 'Zu gross zwei.fanote' : 'Zu gross.fanote'
      const picture = randomBytes(5_000)
      const note = (md, modified, preview) => makeNote({ md, title: 'Gross', modified, extra: { 'pictures/a.png': picture }, preview })
      const [body, own] = ['# Gross\n\nEins\n\nZwei\n\nDrei\n', { bytes: desktopPage, source: ZEROS }]
      A.host.put(name, (await note(body, '2026-12-01T09:00:00.000Z', own)).bytes)
      await syncOk(A, 'A uploads')
      await syncOk(B, 'B pulls')
      B.host.put(name, (await note(alsoText ? body.replace('Drei', 'Drei von B') : body, alsoText ? '2026-12-01T16:20:00.000Z' : '2026-12-01T09:00:00.000Z', { bytes: Buffer.concat([pdfBytes('gross'), randomBytes(60_000)]) })).bytes)
      await syncOk(B, 'B uploads it with a large rendered preview')
      A.host.put(name, (await note(body.replace('Eins', 'Eins von A'), '2026-12-01T16:10:00.000Z', own)).bytes)
      A.engine.maxFileBytes = () => 30_000
      for (let round = 0; round < 2; round += 1) { await syncOk(A, "A's edit goes up without the large preview"); await syncOk(B, 'B pulls it') }
      delete A.engine.maxFileBytes
      for (const device of [A, B]) {
        assert.deepEqual(conflictCopies(device).filter((copy) => copy.startsWith('Zu gross')), [], `${name}: no conflict copy`)
        const text = await readEntry(device.host.bytes(name), 'note.md')
        assert.ok(text.includes('Eins von A') && text.includes('Drei von B') === alsoText, text)
        const page = core.openFanote(device.host.bytes(name)).directory.byName.get('preview.pdf')
        assert.ok(fanoteMerge.PLACEHOLDER_PREVIEWS.has(`${page.crc32}:${page.size}`), `${name}: a placeholder`)
      }
    }

    // ── An archive that lost only its preview goes up over the size guard; one that lost anything else does not ──
    {
      const record = JSON.stringify({ strokes: Array.from({ length: 120 }, (_, index) => ({ id: `strich-${index}`, at: index })) })
      const files = { 'pictures/a.png': randomBytes(60_000), 'assets/zeichnung.json': encoder.encode(record) }
      const body = `# Verlust\n\nEins\n\n${'Ein Satz mit Inhalt. '.repeat(20)}\n\nDrei\n`
      const edited = body.replace('Eins', 'Eins von A')
      const own = { bytes: desktopPage, source: ZEROS }
      const { 'assets/zeichnung.json': _record, ...withoutRecord } = files
      for (const [title, uploads, changed, during] of [
        ['Verlust Vorschau', true, { md: edited, extra: files, preview: own }],
        ['Verlust ohne Seite', true, { md: edited, extra: files }],
        ['Verlust Text', false, { md: 'x\n', extra: files, preview: own }],
        ['Verlust Zeichnung', false, { md: edited, extra: { ...files, 'assets/zeichnung.json': encoder.encode('{"strokes":[]}') }, preview: own }],
        ['Verlust Eintrag', false, { md: edited, extra: withoutRecord, preview: own }],
        ['Verlust Bild', false, { md: edited, extra: { 'assets/zeichnung.json': files['assets/zeichnung.json'] }, preview: own }],
        ['Verlust inzwischen', true, { md: edited, extra: files, preview: own }, true],
      ]) {
        const name = `${title}.fanote`
        const first = await makeNote({ md: body, title, extra: files, preview: { bytes: Buffer.concat([pdfBytes('gerendert'), randomBytes(300_000)]) } })
        A.host.put(name, first.bytes)
        await syncOk(A, 'A uploads it with its rendered preview')
        await syncOk(B, 'B pulls it')
        A.host.put(name, (await makeNote({ ...changed, title, modified: '2026-12-01T16:10:00.000Z' })).bytes)
        // Another device is faster: the flag names the revision it was judged by, so the newer one is merged, not replaced.
        if (during) A.wire.beforeUpload = async () => {
          B.host.put(name, (await makeNote({ md: body.replace('Drei', 'Drei von B'), title, extra: files, modified: '2026-12-01T16:05:00.000Z', preview: { bytes: Buffer.concat([pdfBytes('von B'), randomBytes(300_000)]) } })).bytes)
          await syncOk(B, 'B uploads in between')
        }
        for (let round = 0; round < 2; round += 1) { await syncOk(A, `${title}: A uploads`); await syncOk(B, 'B pulls') }
        const copies = conflictCopies(A).filter((copy) => copy.startsWith(title))
        if (uploads) {
          assert.deepEqual(copies, [], `${title}: no conflict copy`)
          for (const device of [A, B]) {
            const text = await readEntry(device.host.bytes(name), 'note.md')
            assert.ok(text.includes('Eins von A') && text.includes('Drei von B') === Boolean(during), `${title}: ${text}`)
          }
        } else {
          for (const device of [A, B]) assert.deepEqual(device.host.bytes(name), first.bytes, `${title}: the whole note stays everywhere`)
          assert.equal(copies.length, 1, `${title}: the smaller one is kept beside it`)
        }
      }
    }

    // ── A wiped note is still stopped: the preview of the server's version must not make it look whole ──
    for (const [title, left, alsoText] of [['Leer eins', '', false], ['Leer zwei', 'x\n', false], ['Leer drei', '# Leer\n\nRest\n', false], ['Leer vier', '# Leer\n\nRest\n', true]]) {
      const name = `${title}.fanote`
      const body = `# Leer\n\n${Array.from({ length: 300 }, (_, line) => `Zeile ${line} mit Inhalt`).join('\n')}\n\nRest\n`
      const placeholder = { bytes: desktopPage, source: ZEROS }
      const original = await makeNote({ md: body, title, preview: placeholder })
      const { created, modified } = manifestOf(original.bytes)
      A.host.put(name, original.bytes)
      await syncOk(A, 'A uploads the long note')
      await syncOk(B, 'B pulls the long note')
      const fromB = await makeNote({ md: alsoText ? body.replace('Rest', 'Rest von B') : body, title, created, modified: alsoText ? '2026-12-01T16:20:00.000Z' : modified, preview: { bytes: Buffer.concat([pdfBytes('gerendert'), randomBytes(20_000)]) } })
      B.host.put(name, fromB.bytes)
      await syncOk(B, 'B uploads it with a rendered preview')
      const wiped = await makeNote({ md: left, title, created, modified: '2026-12-01T16:10:00.000Z', preview: placeholder })
      A.host.put(name, wiped.bytes)
      for (let round = 0; round < 2; round += 1) { await syncOk(A, 'A tries to upload the wiped note'); await syncOk(B, 'B pulls') }
      for (const device of [A, B]) assert.deepEqual(device.host.bytes(name), fromB.bytes, `${title}: the long note stays everywhere`)
      const kept = conflictCopies(A).filter((copy) => copy.startsWith(title))
      assert.equal(kept.length, 1, `${title}: the short version is kept beside it`)
      assert.equal(await readEntry(A.host.bytes(kept[0]), 'note.md'), left)
    }
    A.engine.dispose()
    B.engine.dispose()
  }

  // ── Guards: blank over content, unreadable, a removed PDF ──
  {
    const original = await makeNote({ md: '# Wichtig\n\n' + 'Inhalt, der nicht verloren gehen darf. '.repeat(200) + '\n', title: 'Wichtig' })
    A.host.put('Wichtig.fanote', original.bytes)
    await syncOk(A, 'A uploads Wichtig')
    await syncOk(B, 'B pulls Wichtig')
    // Blank over content.
    const blank = await makeNote({ md: '', title: 'Wichtig', created: manifestOf(original.bytes).created, modified: '2026-12-01T17:00:00.000Z' })
    B.host.put('Wichtig.fanote', blank.bytes)
    await syncOk(B, 'B tries to upload a blank archive')
    assert.deepEqual(B.host.bytes('Wichtig.fanote'), original.bytes, 'the server version is put back')
    const copies = conflictCopies(B).filter((name) => name.startsWith('Wichtig'))
    assert.equal(copies.length, 1, 'the blank archive is kept beside it')
    assert.deepEqual(B.host.bytes(copies[0]), blank.bytes)
    await syncOk(A, 'A sees nothing new')
    assert.deepEqual(A.host.bytes('Wichtig.fanote'), original.bytes, 'the blank archive never reached the server')

    // Unreadable: never uploaded, never overwrites.
    const garbage = original.bytes.subarray(0, original.bytes.length - 30)
    B.host.put('Wichtig.fanote', garbage)
    await syncOk(B, 'B holds a truncated archive')
    assert.ok(B.engine.getState().failed.some((item) => item.path === 'Wichtig.fanote') || conflictCopies(B).length > copies.length, 'the damage is reported or the file kept')
    await syncOk(A, 'A pulls')
    assert.deepEqual(A.host.bytes('Wichtig.fanote'), original.bytes, 'a damaged archive is never uploaded')
    const keptSomewhere = [...B.host.files.values()].some((file) => file.bytes.byteLength === garbage.byteLength && file.bytes.every((value, index) => value === garbage[index]))
    assert.ok(keptSomewhere, 'the damaged file itself is not destroyed')
    B.host.put('Wichtig.fanote', original.bytes)
    await syncOk(B, 'B restored')

    // Removing a stored document.pdf is a severe shrink even when the archive stays large.
    const text = Array.from({ length: 400 }, (_, i) => `Zeile ${i} ${(i * 7919).toString(36)}`).join('\n') + '\n'
    const withPdf = await makeNote({ md: text, title: 'MitPdf', extra: { 'document.pdf': randomBytes(1500) } })
    A.host.put('MitPdf.fanote', withPdf.bytes)
    await syncOk(A, 'A uploads MitPdf')
    await syncOk(B, 'B pulls MitPdf')
    const withoutPdf = await makeNote({ md: text, title: 'MitPdf', created: manifestOf(withPdf.bytes).created, modified: '2026-12-01T18:00:00.000Z' })
    assert.ok(withoutPdf.bytes.byteLength * 4 > withPdf.bytes.byteLength, 'not a size shrink by itself')
    B.host.put('MitPdf.fanote', withoutPdf.bytes)
    await syncOk(B, 'B removes the stored PDF')
    assert.deepEqual(B.host.bytes('MitPdf.fanote'), withPdf.bytes, 'the archive with the PDF is put back')
    assert.equal(conflictCopies(B).filter((name) => name.startsWith('MitPdf')).length, 1, 'the one without it is kept beside')

    // A cleared note goes through.
    const clearedNote = await makeNote({ md: '# Weg\n\n' + 'viel Text '.repeat(300) + '\n', title: 'Leer' })
    A.host.put('Leer.fanote', clearedNote.bytes)
    await syncOk(A, 'A uploads Leer')
    await syncOk(B, 'B pulls Leer')
    A.host.put('Leer.fanote', (await makeNote({ md: '', title: 'Leer', created: manifestOf(clearedNote.bytes).created, modified: '2026-12-01T19:00:00.000Z' })).bytes)
    A.engine.markCleared('Leer.fanote')
    await syncOk(A, 'A uploads the cleared note')
    await syncOk(B, 'B pulls the cleared note')
    assert.equal(famd.noteSyncKind('Leer.fanote', B.host.bytes('Leer.fanote')), 'blank', 'a cleared note passes the guards')
  }

  // ── Busy check on logical paths ──
  {
    const busyPaths = new Set()
    const C = createDevice('Drittgerät', { busy: (file) => busyPaths.has(file) })
    await C.engine.start()
    await C.engine.login('fanote-sync@example.com', PASSWORD)
    await syncOk(C, 'C first sync')
    const v1 = await makeNote({ md: 'Beschäftigt eins\n', title: 'Busy' })
    A.host.put('Ordner/Busy.fanote', v1.bytes)
    await syncOk(A, 'A uploads Busy')
    await syncOk(C, 'C pulls Busy')
    const v2 = await makeNote({ md: 'Beschäftigt zwei\n', title: 'Busy', created: manifestOf(v1.bytes).created, modified: '2026-12-01T20:00:00.000Z' })
    A.host.put('Ordner/Busy.fanote', v2.bytes)
    await syncOk(A, 'A uploads Busy v2')
    for (const logical of ['Ordner/Busy.md', 'Ordner/Busy.markdown', 'Ordner/Busy.famd', 'Ordner/Busy.pdf', 'Ordner/Busy.story']) {
      busyPaths.clear()
      busyPaths.add(logical)
      await syncOk(C, `C while ${logical} is open`)
      assert.deepEqual(C.host.bytes('Ordner/Busy.fanote'), v1.bytes, `${logical} open: the archive is not replaced`)
    }
    busyPaths.clear()
    await syncOk(C, 'C when the note is closed')
    assert.deepEqual(C.host.bytes('Ordner/Busy.fanote'), v2.bytes, 'the held version arrives once the note is closed')
    C.engine.dispose()
  }

  // ── 426: backoff, nothing changes locally, a clear status, resumes ──
  {
    const local = await makeNote({ md: 'Lokale Änderung bleibt\n', title: 'Lokal' })
    B.host.put('Lokal.fanote', local.bytes)
    const before = new Map([...B.host.files].map(([file, entry]) => [file, entry.bytes]))
    B.wire.reject426 = true
    B.wire.log.length = 0
    await B.engine.syncNow('manual')
    let state = B.engine.getState()
    assert.equal(state.status, 'error')
    assert.equal(state.error, FORMAT_REJECTED_MESSAGE)
    assert.equal(state.error, 'Dieses Konto nutzt das neue Notizformat. Bitte FaNotes aktualisieren.')
    assert.equal(B.wire.count((request) => /^\/(changes|files)/u.test(request.path)), 1, 'one refused request ends the cycle')
    // Nothing starts another cycle by itself: edits, focus and timers all wait.
    const requests = B.wire.log.length
    for (const reason of ['timer', 'focus', 'online', 'queued', 'local']) await B.engine.syncNow(reason)
    assert.equal(B.wire.log.length, requests, 'no request while backing off')
    for (const [file, bytes] of before) assert.deepEqual(B.host.bytes(file), bytes, `${file} is untouched`)
    assert.equal(B.host.names().length, before.size, 'no file was added or removed')
    // The user's own "sync now" asks again, once.
    await B.engine.syncNow('manual')
    assert.equal(B.wire.log.length, requests + 1)
    assert.equal(B.engine.getState().error, FORMAT_REJECTED_MESSAGE)
    // The server accepts again: the next manual sync goes through and uploads the local note.
    B.wire.reject426 = false
    await syncOk(B, 'B after the server accepts again')
    assert.equal(B.engine.getState().error, null)
    await syncOk(A, 'A pulls what B kept')
    assert.deepEqual(A.host.bytes('Lokal.fanote'), local.bytes, 'the local note was uploaded after the 426')
    // Also during the pull of a file: a 426 in the middle of the cycle ends it without a conflict.
  }

  // ── Host hooks and local-only internals (electron/sync.cjs) ──
  {
    const vault = path.join(temporary, 'host-vault')
    const userData = path.join(temporary, 'host-userdata')
    fs.mkdirSync(path.join(vault, '.fanotes', 'legacy-backup', 'm1'), { recursive: true })
    fs.mkdirSync(userData, { recursive: true })
    fs.writeFileSync(path.join(vault, 'Alt.md'), 'alt\n')
    fs.writeFileSync(path.join(vault, '.fanotes', 'fanote-migration.json'), '{}')
    fs.writeFileSync(path.join(vault, '.fanotes', 'fanote-aliases.json'), '{"v":1,"aliases":{}}')
    fs.writeFileSync(path.join(vault, '.fanotes', 'legacy-backup', 'm1', 'Alt.md'), 'backup\n')
    const calls = []
    const make = (hooks) => createSyncHost({ vaultRoot: async () => vault, userDataDirectory: userData, safeStorage: { isEncryptionAvailable: () => false }, trashItem: async (target) => { fs.rmSync(target) }, ...hooks })
    const plain = make({})
    const scanned = (await plain.scan()).map((entry) => entry.path).sort()
    assert.deepEqual(scanned, ['.fanotes/fanote-aliases.json', 'Alt.md'], 'the journal and the legacy backup are not scanned')
    // The hooks are optional: the default host does nothing extra.
    await plain.write('Neu.fanote', new Uint8Array([1, 2, 3]), Date.now())
    await plain.remove('Neu.fanote')
    const hooked = make({
      beforeScan: async (root) => { calls.push(['beforeScan', root]) },
      afterWrite: async (relative) => { calls.push(['afterWrite', relative]) },
      afterRemove: async (relative) => { calls.push(['afterRemove', relative]) },
    })
    await hooked.scan()
    await hooked.write('Ordner/Neu.fanote', new Uint8Array([1, 2, 3]), Date.now())
    await hooked.write('Text.md', encoder.encode('x'), Date.now())
    await hooked.remove('Fehlt.fanote')
    await hooked.remove('Ordner/Neu.fanote')
    await hooked.remove('Text.md')
    assert.deepEqual(calls, [['beforeScan', vault], ['afterWrite', 'Ordner/Neu.fanote'], ['afterRemove', 'Ordner/Neu.fanote']], 'hooks run for scans and for .fanote writes and removals that happened')
    const failing = make({ beforeScan: async () => { throw new Error('pack failed') }, afterWrite: () => { throw new Error('reload failed') } })
    assert.ok((await failing.scan()).length > 0, 'a failing beforeScan does not stop the scan')
    await failing.write('X.fanote', new Uint8Array([1]), Date.now())
    // The host reads files above the old 100 MiB (the engine enforces the server's limit).
    const sparse = path.join(vault, 'Gross.fanote')
    fs.closeSync(fs.openSync(sparse, 'w'))
    fs.truncateSync(sparse, 120 * MiB)
    assert.equal((await plain.read('Gross.fanote')).byteLength, 120 * MiB)
    fs.rmSync(sparse)
  }

  // ── The server's per-file limit ──
  {
    const sent = (request) => request.method === 'PUT' || /\/uploads/u.test(request.path)
    const CHUNKED = { minBytes: 16 * MiB, chunkBytes: 32 * MiB, maxChunkBytes: 90 * MiB }
    const bigNote = await core.writeFanote({ kind: 'pdf', title: 'Gross', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: GENERATOR, entries: { 'document.pdf': new Uint8Array(150 * MiB) } })
    assert.ok(bigNote.bytes.byteLength > 150 * MiB)
    // The server says 100 MiB (or says nothing): the file is skipped with a clear reason and never sent.
    const small = createDevice('Limit100')
    await small.engine.start()
    await small.engine.login('fanote-sync@example.com', PASSWORD)
    small.wire.maxSingleRequestBytes = 300 * MiB
    small.wire.accountMaxFileBytes = 100 * MiB
    small.host.put('Gross.fanote', bigNote.bytes)
    await syncOk(small, 'a 150 MiB archive with a 100 MiB limit')
    assert.equal(small.wire.count(sent), 0, 'nothing was sent')
    const failed = small.engine.getState().failed.find((item) => item.path === 'Gross.fanote')
    assert.ok(failed, 'the file is listed as not synced')
    assert.match(failed.reason ?? failed.message ?? '', /Größer als 100 MB/u)
    small.wire.accountMaxFileBytes = null
    small.engine.getState().info = null
    await small.engine.refreshAccount().catch(() => undefined)
    await syncOk(small, 'the field is missing: 100 MiB applies')
    assert.equal(small.wire.count(sent), 0)
    small.engine.dispose()
    // The server says 256 MiB, but one request may carry ~90 MiB (the proxy; no chunked upload advertised): the file
    // can never arrive in one PUT, so it is listed with the limit that applies and never sent (review 2).
    const proxied = createDevice('Limit256Proxy')
    await proxied.engine.start()
    await proxied.engine.login('fanote-sync@example.com', PASSWORD)
    proxied.host.put('Gross.fanote', bigNote.bytes)
    await syncOk(proxied, 'a 150 MiB archive, 256 MiB limit, one request ~90 MiB')
    assert.equal(proxied.wire.count((request) => request.method === 'PUT'), 0, 'nothing was sent')
    assert.match(proxied.engine.getState().failed.find((item) => item.path === 'Gross.fanote')?.reason ?? '', /^Größer als 90 MB/u)
    assert.equal(proxied.wire.count((request) => request.path === '/limits'), 1, 'the limits were asked once')
    proxied.engine.dispose()
    // The server says 256 MiB and one request may be that big (a direct host): the same archive syncs.
    const large = createDevice('Limit256')
    await large.engine.start()
    await large.engine.login('fanote-sync@example.com', PASSWORD)
    large.wire.maxSingleRequestBytes = 300 * MiB
    large.wire.chunkedUpload = CHUNKED
    large.host.put('Gross.fanote', bigNote.bytes)
    await syncOk(large, 'a 150 MiB archive with a 256 MiB limit')
    assert.equal(large.wire.count((request) => /\/complete$/u.test(request.path)), 1, 'the big archive was uploaded (in chunks)')
    assert.equal(large.wire.count((request) => request.method === 'PUT'), 0)
    assert.ok(!large.engine.getState().failed.some((item) => item.path === 'Gross.fanote'))
    large.engine.dispose()
    // Above the old 256 MiB ceiling: the server says 1 GiB and a 300 MiB archive goes up in chunks.
    const huge = createDevice('Limit1GiB')
    await huge.engine.start()
    await huge.engine.login('fanote-sync@example.com', PASSWORD)
    huge.wire.maxSingleRequestBytes = 90 * MiB
    huge.wire.chunkedUpload = CHUNKED
    huge.host.put('Enorm.fanote', (await core.writeFanote({ kind: 'pdf', title: 'Enorm', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: GENERATOR, entries: { 'document.pdf': new Uint8Array(300 * MiB) } })).bytes)
    await syncOk(huge, 'a 300 MiB archive with a 1 GiB limit')
    assert.equal(huge.wire.count((request) => /\/complete$/u.test(request.path)), 1, 'the 300 MiB archive was uploaded (in chunks)')
    assert.equal(huge.wire.count((request) => request.method === 'PUT'), 0)
    assert.ok(!huge.engine.getState().failed.some((item) => item.path === 'Enorm.fanote'))
    huge.engine.dispose()

    // ── The proxy in front of the server (Cloudflare) refuses bodies over ~100 MB with an HTML 413: big files go in chunks ──
    const clock = Date.parse('2026-12-03T08:00:00.000Z')
    const proxy = createDevice('Proxy100', { now: () => clock })
    await proxy.engine.start()
    await proxy.engine.login('fanote-sync@example.com', PASSWORD)
    // The server believes one request may be large (an older nginx-only setup); Cloudflare in front still refuses it.
    proxy.wire.maxSingleRequestBytes = 300 * MiB
    proxy.wire.chunkedUpload = CHUNKED
    proxy.wire.proxyMaxBody = 100 * 1000 * 1000
    const klein = await makeNote({ md: 'Klein bleibt im Sync\n', title: 'Klein' })
    // Not the archive above (that one is on the server already, from the 256 MiB device).
    const riesig = await core.writeFanote({ kind: 'pdf', title: 'Riesig', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: GENERATOR, entries: { 'document.pdf': new Uint8Array(150 * MiB) } })
    proxy.host.put('Riesig.fanote', riesig.bytes)
    proxy.host.put('Klein.fanote', klein.bytes)
    proxy.wire.log.length = 0
    const proxyState = await syncOk(proxy, 'a 150 MiB archive behind a 100 MB proxy')
    assert.equal(proxy.wire.count((request) => request.size > 100 * 1000 * 1000), 0, 'no request body above the proxy limit')
    assert.ok(proxy.wire.count((request) => request.method === 'PATCH') >= 5, 'the archive went up in chunks')
    assert.equal(proxy.wire.count((request) => /\/complete$/u.test(request.path)), 1)
    assert.ok(!proxyState.failed.some((item) => item.path === 'Riesig.fanote' || item.path === 'Klein.fanote'), 'both synced')
    assert.deepEqual(proxy.host.bytes('Riesig.fanote'), riesig.bytes, 'the local archive is untouched')
    proxy.engine.dispose()

    // ── The same proxy page, but the server offers no chunked upload: "too large" for this file, never chunked ──
    const plain = createDevice('ProxyNoChunks', { now: () => clock })
    await plain.engine.start()
    await plain.engine.login('fanote-sync@example.com', PASSWORD)
    plain.wire.maxSingleRequestBytes = 300 * MiB
    await syncOk(plain, 'pull first')
    plain.wire.proxyMaxBody = 40 * 1000 * 1000
    const mittel = await core.writeFanote({ kind: 'pdf', title: 'Mittel', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: GENERATOR, entries: { 'document.pdf': randomBytes(50 * MiB) } })
    plain.host.put('Mittel.fanote', mittel.bytes)
    plain.wire.log.length = 0
    const plainState = await syncOk(plain, 'an HTML 413 without chunked uploads')
    assert.equal(plain.wire.count((request) => /\/uploads/u.test(request.path)), 0, 'no chunked upload against a server that does not offer it')
    assert.equal(plain.wire.count((request) => request.method === 'PUT' && request.path.startsWith('/files/')), 1, 'one plain PUT')
    assert.ok(plainState.failed.some((item) => item.path === 'Mittel.fanote'), 'listed as not synced')
    assert.deepEqual(plain.host.bytes('Mittel.fanote'), mittel.bytes)
    plain.engine.dispose()

    // ── A 413 from the sync server itself (JSON, the file is above its limit): its own sentence, not sent again ──
    const server = createDevice('Server413', { now: () => clock })
    await server.engine.start()
    await server.engine.login('fanote-sync@example.com', PASSWORD)
    server.wire.maxSingleRequestBytes = 300 * MiB
    server.wire.chunkedUpload = CHUNKED
    await syncOk(server, 'pull first')
    server.wire.json413Above = 100 * 1000 * 1000
    const third = await core.writeFanote({ kind: 'pdf', title: 'Dritt', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: GENERATOR, entries: { 'document.pdf': randomBytes(110 * MiB) } })
    server.host.put('Dritt.fanote', third.bytes)
    server.wire.log.length = 0
    const creates = (request) => request.method === 'POST' && /\/uploads$/u.test(request.path)
    const serverState = await syncOk(server, 'a JSON 413')
    const refusal = serverState.failed.find((item) => item.path === 'Dritt.fanote')
    assert.equal(refusal?.reason, 'Die Datei ist zu groß.', "the server's own sentence")
    assert.equal(server.wire.count(creates), 1)
    await syncOk(server, 'again')
    assert.equal(server.wire.count(creates), 1, 'not sent again')
    assert.equal(server.engine.getState().failed.find((item) => item.path === 'Dritt.fanote')?.reason, 'Die Datei ist zu groß.')
    assert.deepEqual(server.host.bytes('Dritt.fanote'), third.bytes)
    server.engine.dispose()
  }

  // ── Open, close, sync, idle: statistics are no edit (owner report 2026-12-07: ~40 conflict copies a day) ──
  {
    const pageStats = await vite.ssrLoadModule('/src/lib/pageStats.ts')
    const inkOf = (ids) => ({ schemaVersion: 1, title: 'Skizze', paperStyle: 'dots', sourceWidth: 800, sourceHeight: 1000, sourceOriginX: 0, sourceOriginY: 0, strokes: ids.map((id, index) => ({ id, tool: 'pen', color: '#111111', width: 2, points: [{ x: 10 + index * 40, y: 10, p: 0.5, t: 0 }, { x: 50 + index * 40, y: 60, p: 0.5, t: 10 }, { x: 90 + index * 40, y: 20, p: 0.6, t: 20 }] })) })
    let visit = 0
    const statCopies = (device) => conflictCopies(device).filter((name) => name.startsWith('Statistik/'))
    /** What the app writes after one open and close of a handwriting note: same strokes and prose, new statistics and timestamps. */
    const visited = async (current, device, { ids = null, markdown = null } = {}) => {
      const read = current ? famd.parseFamd(await readEntry(current, 'note.famd')) : null
      visit += 1
      const at = Date.parse('2026-12-07T08:00:00.000Z') + visit * 60_000
      const stats = read?.payload?.pageStats ?? pageStats.emptyPageStats(at)
      const nextStats = { ...stats, openCount: stats.openCount + 1, saveCount: stats.saveCount + 1, lastOpenedAt: new Date(at).toISOString(), lastSavedAt: new Date(at + 5000).toISOString(), dwellMs: stats.dwellMs + 4000 + visit, focusMs: stats.focusMs + 3000 + visit, modifiedAt: new Date(at + 5000).toISOString() }
      const ink = ids ? inkOf(ids) : read.payload.ink
      const text = famd.serializeFamd(markdown ?? read?.markdown ?? '# Skizze\n\nErste Zeile\n', { ...famd.emptyFamdPayload(new Date(at + 5000).toISOString()), ink, pageStats: nextStats }, 'v2')
      const made = await makeNote({ kind: 'famd', md: '', famdText: text, title: 'Skizze', modified: new Date(at).toISOString(), preview: { bytes: pdfBytes('vorschau') } })
      device.host.put('Statistik/Skizze.fanote', made.bytes)
      return made.bytes
    }
    const D1 = createDevice('Laptop-Statistik')
    const D2 = createDevice('PC-Statistik')
    for (const device of [D1, D2]) {
      await device.engine.start()
      await device.engine.login('fanote-sync@example.com', PASSWORD)
    }
    await visited(null, D1, { ids: ['s1', 's2'] })
    await syncOk(D1, 'D1 uploads the note')
    await syncOk(D2, 'D2 pulls the note')
    assert.ok(D2.host.bytes('Statistik/Skizze.fanote'), 'the note arrived')
    D1.wire.log.length = 0
    D2.wire.log.length = 0
    const rounds = 12
    for (let round = 0; round < rounds; round += 1) {
      // Both devices open and close the note between two syncs, in either order, and sit idle for a cycle.
      await visited(D1.host.bytes('Statistik/Skizze.fanote'), D1)
      await visited(D2.host.bytes('Statistik/Skizze.fanote'), D2)
      await syncOk(round % 2 ? D1 : D2, `round ${round}: first sync`)
      await syncOk(round % 2 ? D2 : D1, `round ${round}: second sync`)
      await syncOk(D1, `round ${round}: idle`)
      await syncOk(D2, `round ${round}: idle`)
    }
    assert.equal(statCopies(D1).length + statCopies(D2).length, 0, `no conflict copy after ${rounds} rounds of open, close and sync on two devices`)
    assert.equal(D1.wire.count((request) => request.method === 'PUT' && request.path.startsWith('/files/')) + D2.wire.count((request) => request.method === 'PUT' && request.path.startsWith('/files/')), 0, 'statistics and timestamps alone are never uploaded')
    assert.deepEqual(D1.engine.getState().conflicts, [], 'the engine counts no conflict')

    // Real edits that touch different strokes on both devices: both are kept, no copy.
    await visited(D1.host.bytes('Statistik/Skizze.fanote'), D1, { ids: ['s1', 's2', 'von-d1'] })
    await visited(D2.host.bytes('Statistik/Skizze.fanote'), D2, { ids: ['s1', 's2', 'von-d2'] })
    await syncOk(D1, 'D1 uploads its stroke')
    await syncOk(D2, 'D2 meets the other stroke')
    await syncOk(D1, 'D1 gets the merge')
    await syncOk(D2, 'settled')
    assert.equal(statCopies(D1).length + statCopies(D2).length, 0, 'strokes on both devices merge without a copy')
    for (const device of [D1, D2]) {
      const ink = famd.parseFamd(await readEntry(device.host.bytes('Statistik/Skizze.fanote'), 'note.famd')).payload.ink
      const ids = (typeof ink === 'string' ? JSON.parse(ink) : ink).strokes.map((stroke) => stroke.id).sort()
      assert.deepEqual(ids, ['s1', 's2', 'von-d1', 'von-d2'], `${device.name}: no stroke lost`)
    }

    // A real concurrent edit of the same line still keeps both versions: exactly one copy.
    const text1 = (await makeNote({ md: '# Streit\n\nDie Zeile.\n', title: 'Streit', preview: { bytes: pdfBytes('streit') } })).bytes
    D1.host.put('Statistik/Streit.fanote', text1)
    await syncOk(D1, 'D1 uploads the note to fight about')
    await syncOk(D2, 'D2 pulls it')
    D1.host.put('Statistik/Streit.fanote', (await makeNote({ md: '# Streit\n\nDie Zeile von D1.\n', title: 'Streit', modified: '2026-12-07T10:00:00.000Z', preview: { bytes: pdfBytes('streit') } })).bytes)
    D2.host.put('Statistik/Streit.fanote', (await makeNote({ md: '# Streit\n\nDie Zeile von D2.\n', title: 'Streit', modified: '2026-12-07T10:01:00.000Z', preview: { bytes: pdfBytes('streit') } })).bytes)
    await syncOk(D1, 'D1 uploads')
    await syncOk(D2, 'D2 meets the other edit')
    await syncOk(D1, 'D1 settles')
    await syncOk(D2, 'D2 settles')
    const copies = [...new Set([...statCopies(D1), ...statCopies(D2)])].filter((name) => name.includes('Streit'))
    assert.equal(copies.length, 1, `a real concurrent edit makes exactly one conflict copy (${copies.join(', ')})`)
    D1.engine.dispose()
    D2.engine.dispose()
  }

  // ── Another note at the same name (made later than the one synced) is never mixed with the old one ──
  {
    const LATER = '2026-12-05T08:00:00.000Z'
    const files = { 'files/x.txt': encoder.encode('basis') }
    const [replacedHere, replacedThere] = ['Tausch hier.fanote', 'Tausch dort.fanote']
    const old = { md: 'Alte Notiz\n', title: 'Tausch', extra: files }
    for (const name of [replacedHere, replacedThere]) A.host.put(name, (await makeNote(old)).bytes)
    await syncOk(A, 'A uploads two notes')
    await syncOk(B, 'B pulls them')
    // Different entries on the two sides: without the rule the new text got the old note's file.
    const another = (await makeNote({ md: 'Ganz andere Notiz\n', title: 'Tausch', created: LATER, extra: files })).bytes
    const edited = (await makeNote({ ...old, modified: LATER, extra: { 'files/x.txt': encoder.encode('alte Notiz, bearbeitet') } })).bytes
    A.host.put(replacedThere, another)
    B.host.put(replacedThere, edited)
    A.host.put(replacedHere, edited)
    B.host.put(replacedHere, another)
    await syncOk(A, 'A uploads its two')
    await syncOk(B, 'B pulls them and keeps both notes')
    // The new note keeps the name on whichever side it is; the edit of the old one gets a file of its own.
    const onlyCopy = (device, name) => {
      const copies = conflictCopies(device).filter((copy) => copy.startsWith(`${name.slice(0, -'.fanote'.length)} (`))
      assert.equal(copies.length, 1, `${name}: one copy beside it on ${device.name}`)
      return copies[0]
    }
    const bothKept = (device, name) => {
      assert.deepEqual(device.host.bytes(name), another, `${name}: the new note as it is on ${device.name}`)
      assert.deepEqual(device.host.bytes(onlyCopy(device, name)), edited, `${name}: the edited old note whole in the copy on ${device.name}`)
    }
    for (const name of [replacedThere, replacedHere]) bothKept(B, name)
    await syncOk(B, 'B settles')
    await syncOk(A, 'A settles')
    for (const name of [replacedThere, replacedHere]) {
      for (const device of [A, B]) bothKept(device, name)
      assert.equal(onlyCopy(A, name), onlyCopy(B, name), `${name}: the same copy on both computers`)
    }
  }

  A.engine.dispose()
  B.engine.dispose()
  console.log('check-fanote-sync: ok')
} finally {
  await vite.close()
  httpServer.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}
