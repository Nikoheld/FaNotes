// A .fanote with edits that sit in its working copy (not packed yet) meets a newer revision from another device.
// The sync host packs settled working copies when it scans (electron/sync.cjs beforeScan); the pull must look at the
// archive after that, not before, or it takes the archive for "unchanged here", replaces it, and the pack that follows
// finds both sides changed and writes a conflict copy for two edits the engine would have merged stroke by stroke.
// The working copy layer is played by the memory host: its scan packs like FanoteVault.packSettled (same archive as
// at open: written; another archive: kept beside as a conflict copy).
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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
  const wire = { log: [], reject426: false, accountMaxFileBytes: undefined, beforeUpload: null, proxyMaxBody: null, json413Above: null, maxSingleRequestBytes: undefined, chunkedUpload: undefined }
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


const STAMP = '2026-12-01T08:00:00.000Z'
const stroke = (label, x = 0) => ({ label, color: '#111', width: 2, points: [{ x, y: 0 }, { x: x + 1, y: 1 }, { x: x + 2, y: 2 }] })
const inkNote = async (labels, title = 'Skizze') => {
  const text = famd.serializeFamd('# Skizze\n', { schema: 'fanotes-famd-v1', updatedAt: STAMP, ink: { strokes: labels.map((label, index) => stroke(label, index * 10)), updatedAt: STAMP }, worksheets: [] }, 'v2')
  return (await core.writeFanote({ kind: 'famd', title, created: STAMP, modified: STAMP, generator: GENERATOR, entries: { 'note.famd': encoder.encode(text) } })).bytes
}
const strokeLabels = async (bytes) => (famd.parseFamd(decoder.decode(await core.openFanote(bytes).read('note.famd'))).payload?.ink?.strokes ?? []).map((item) => item.label)
/** The working copy layer of one device: edits made since the archive was opened, packed when the host scans. */
const withWorkingCopy = (device) => {
  const copy = { pending: null }
  const scan = device.host.scan.bind(device.host)
  device.host.scan = async () => {
    if (copy.pending) {
      const { file, bytes, openedSha } = copy.pending
      copy.pending = null
      const onDisk = device.host.bytes(file)
      if (onDisk && await sha256Hex(onDisk) === openedSha) device.host.put(file, bytes)
      else device.host.put(file.replace(/\.fanote$/u, ` (Konflikt ${device.name} Arbeitskopie).fanote`), bytes)
    }
    return scan()
  }
  copy.edit = async (file, bytes) => { copy.pending = { file, bytes, openedSha: await sha256Hex(device.host.bytes(file)) } }
  return copy
}

try {
  const A = createDevice('Laptop')
  const B = createDevice('Tablet')
  await A.engine.start()
  await A.engine.register('session-pack@example.com', PASSWORD)
  await B.engine.start()
  await B.engine.login('session-pack@example.com', PASSWORD)
  await A.engine.fanoteFormatStep('claim')
  await A.engine.fanoteFormatStep('progress', { done: 0, total: 1 })
  await A.engine.fanoteFormatStep('done')

  A.host.put('Skizze.fanote', await inkNote(['s1']))
  await syncOk(A, 'A uploads')
  await syncOk(B, 'B pulls')
  const workingCopy = withWorkingCopy(A)

  // A draws (in its working copy only); B draws elsewhere and uploads before A's copy is packed.
  await workingCopy.edit('Skizze.fanote', await inkNote(['s1', 'laptop']))
  B.host.put('Skizze.fanote', await inkNote(['s1', 'tablet']))
  await syncOk(B, 'B uploads its stroke')
  await syncOk(A, 'A pulls and merges')
  await syncOk(B, 'B pulls the merge')
  await syncOk(A, 'A settles')
  for (const device of [A, B]) {
    assert.deepEqual(conflictCopies(device), [], `${device.name}: no conflict copy for two edits that merge`)
    assert.deepEqual((await strokeLabels(device.host.bytes('Skizze.fanote'))).sort(), ['laptop', 's1', 'tablet'], `${device.name}: strokes of both sides`)
  }
  assert.deepEqual(A.host.bytes('Skizze.fanote'), B.host.bytes('Skizze.fanote'))

  A.engine.dispose()
  B.engine.dispose()
  console.log('check-sync-session-pack: ok')
} finally {
  await vite.close()
  httpServer.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}
