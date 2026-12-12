// Chunked (resumable) sync uploads (FANOTE-CHUNKED-UPLOAD, docs/FANOTE_FORMAT.md 8.6): desktop engines on temp vaults
// against the real sync server module (fanotes-site/sync-api.mjs, temp data, 127.0.0.1). A fetch wrapper plays the
// proxy in front of the server (Cloudflare's HTML 413 above a body size) and, unless the server module implements
// the protocol itself, the chunked upload routes: create, PATCH with Upload-Offset and X-FaNotes-Chunk-Sha256, GET,
// DELETE and complete, which hands the assembled body to the real server as a PUT, so stale, guard and the lost
// answer are judged by the real code. Faults are injected on the wire.
// Covers: chunked above minBytes and a plain PUT below, no body above the request limit, the chunk checksums, resume
// after a kill mid-upload (same ciphertext, only the missing bytes), a lost PATCH answer, a damaged chunk, a lost
// complete answer, stale at complete (a conflict copy, never an overwrite), a local change during the upload, an
// expired upload, a 409 offset, the HTML 413 that switches to chunks, progress in the status, and the share size
// rule. Synthetic data only. FANOTES_SITE_DIR=<checkout>/fanotes-site runs it against another server module.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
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
const nodeFetch = globalThis.fetch

const MiB = 1024 * 1024
const LIMITS = { maxSingleRequestBytes: 4 * MiB, minBytes: 2 * MiB, chunkBytes: MiB, maxChunkBytes: 4 * MiB }
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-sync-chunked-'))
process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
// A server module that implements the protocol reads these (FANOTE-CHUNKED-UPLOAD, server rules).
process.env.FANOTES_SYNC_MAX_REQUEST_BYTES = String(LIMITS.maxSingleRequestBytes)
process.env.FANOTES_SYNC_CHUNK_BYTES = String(LIMITS.chunkBytes)
process.env.FANOTES_SYNC_CHUNKED_MIN_BYTES = String(LIMITS.minBytes)
const PORT = 19_900 + Math.floor(Math.random() * 300)
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const siteDir = process.env.FANOTES_SITE_DIR ? path.resolve(process.env.FANOTES_SITE_DIR) : path.resolve(appRoot, '../fanotes-site')
const { handleSyncRequest } = await import(pathToFileURL(path.join(siteDir, 'sync-api.mjs')).href)
const httpServer = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
httpServer.requestTimeout = 0
await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi, parseUploadLimits, DEFAULT_UPLOAD_LIMITS } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { syncStatusLabel } = await vite.ssrLoadModule('/src/lib/sync/status.ts')
const { shareFileLimit, shareTooLargeMessage } = await vite.ssrLoadModule('/src/lib/sync/userShares.ts')

const encoder = new TextEncoder()
const PASSWORD = 'korrektes pferd batterie'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
let seed = 0
/** A PDF note of `size` bytes whose content differs on every call. */
const pdfNote = (size) => {
  const bytes = new Uint8Array(size)
  seed += 1
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 2654435761 + (i >> 9) * 40503 + seed * 977) & 255
  bytes.set(encoder.encode(`%PDF-1.7\n% ${seed}\n`), 0)
  return bytes
}

// Does the server module implement the protocol itself (its /limits advertises it)?
const realLimits = await (await nodeFetch(`${ORIGIN}/api/v1/sync/limits`)).json()
const REAL_CHUNKED = Boolean(realLimits.chunkedUpload)
console.log(`chunked upload routes: ${REAL_CHUNKED ? 'the server module' : 'the fake in this check'}`)

// ── The fake chunked upload server (FANOTE-CHUNKED-UPLOAD, Protocol), shared by all devices ──
const uploads = new Map()
const finished = new Map()
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const publicUpload = (id, upload) => ({ uploadId: id, fileId: upload.fileId, offset: upload.body.length, size: upload.size, chunkBytes: LIMITS.chunkBytes, maxChunkBytes: LIMITS.maxChunkBytes, expiresAt: new Date(Date.now() + 86_400_000).toISOString() })
const putToServer = (fileId, upload, headers, meta) => nodeFetch(`${ORIGIN}/api/v1/sync/files/${fileId}`, {
  method: 'PUT',
  headers: {
    Authorization: headers.get('authorization'),
    'X-FaNotes-Account': headers.get('x-fanotes-account'),
    ...(headers.get('x-fanotes-client') ? { 'X-FaNotes-Client': headers.get('x-fanotes-client') } : {}),
    'Content-Type': 'application/octet-stream',
    'If-Match': String(upload.base),
    'X-FaNotes-Meta': meta,
    'X-FaNotes-Sha256': upload.sha256,
    'X-FaNotes-Blank': upload.blank,
    ...(upload.clear ? { 'X-FaNotes-Clear': '1' } : {}),
  },
  body: upload.body,
})
const fakeUploads = async (method, tail, headers, body) => {
  const owner = headers.get('authorization')
  const create = /^\/files\/([a-f0-9]{64})\/uploads$/u.exec(tail)
  if (create && method === 'POST') {
    const size = Number(JSON.parse(String(body)).size)
    if (!Number.isInteger(size) || size < 28) return json(400, { error: 'Der verschlüsselte Inhalt ist zu kurz.' })
    const id = createHash('sha256').update(`${Math.random()}${Date.now()}`).digest('hex').slice(0, 32)
    const upload = { fileId: create[1], owner, size, sha256: headers.get('x-fanotes-sha256'), base: Number(headers.get('if-match')), blank: headers.get('x-fanotes-blank') ?? '0', clear: headers.get('x-fanotes-clear') === '1', body: Buffer.alloc(0) }
    uploads.set(id, upload)
    return json(201, publicUpload(id, upload))
  }
  const complete = /^\/files\/([a-f0-9]{64})\/uploads\/([a-f0-9]{32})\/complete$/u.exec(tail)
  if (complete && method === 'POST') {
    const upload = uploads.get(complete[2])
    if (!upload || upload.owner !== owner || upload.fileId !== complete[1]) {
      // Repeated after its answer was lost: judged again from the live note (stale with this entry, or 200).
      const done = finished.get(complete[2])
      if (done && done.owner === owner) {
        const response = await putToServer(complete[1], { ...done, base: Number(headers.get('if-match')) }, headers, headers.get('x-fanotes-meta'))
        if (response.ok) return json(200, { ...(await response.json()), uploadId: complete[2] })
        return response
      }
      return json(404, { error: 'Dieser Upload ist nicht bekannt.' })
    }
    if (upload.body.length !== upload.size) return json(409, { error: 'Der Upload ist noch nicht vollständig.', reason: 'incomplete', offset: upload.body.length, size: upload.size })
    if (sha256(upload.body) !== headers.get('x-fanotes-sha256') || upload.sha256 !== headers.get('x-fanotes-sha256')) return json(400, { error: 'Die Datei kam beschädigt an. Bitte erneut versuchen.' })
    const response = await putToServer(upload.fileId, upload, headers, headers.get('x-fanotes-meta'))
    if (response.ok) {
      const answer = await response.json()
      uploads.delete(complete[2])
      finished.set(complete[2], upload)
      return json(200, { revision: answer.revision, tableRevision: answer.revision, uploadId: complete[2] }, { ETag: `"${answer.revision}"` })
    }
    if (response.status === 409 && response.headers.get('x-fanotes-rejected') === 'guard') uploads.delete(complete[2])
    return response
  }
  const one = /^\/files\/([a-f0-9]{64})\/uploads\/([a-f0-9]{32})$/u.exec(tail)
  if (!one) return null
  const upload = uploads.get(one[2])
  if (!upload || upload.owner !== owner || upload.fileId !== one[1]) return json(404, { error: 'Dieser Upload ist nicht bekannt.' })
  if (method === 'GET') return json(200, publicUpload(one[2], upload))
  if (method === 'DELETE') {
    uploads.delete(one[2])
    return new Response(null, { status: 204 })
  }
  if (method !== 'PATCH') return null
  const chunk = Buffer.from(body)
  if (chunk.length > LIMITS.maxChunkBytes) return json(413, { error: 'Das Teilstück ist zu groß.' })
  const declared = headers.get('x-fanotes-chunk-sha256')
  if (declared && sha256(chunk) !== declared) return json(400, { error: 'Das Teilstück kam beschädigt an. Bitte erneut senden.', reason: 'chunk-hash' })
  const offset = Number(headers.get('upload-offset'))
  if (offset !== upload.body.length) {
    const resent = chunk.length > 0 && offset < upload.body.length && offset + chunk.length <= upload.body.length && upload.body.subarray(offset, offset + chunk.length).equals(chunk)
    if (resent) return json(200, publicUpload(one[2], upload), { 'Upload-Offset': String(upload.body.length) })
    return json(409, { error: 'Der Upload setzt an der falschen Stelle fort.', reason: 'offset', offset: upload.body.length, size: upload.size })
  }
  if (upload.body.length + chunk.length > upload.size) return json(400, { error: 'Die Datei ist zu groß für den Sync.' })
  upload.body = Buffer.concat([upload.body, chunk])
  return json(200, publicUpload(one[2], upload), { 'Upload-Offset': String(upload.body.length) })
}

/**
 * One wrapper per device: the request log, the proxy (HTML 413 above `proxyMaxBody`), the /limits it reports, the
 * fake upload routes and one-shot faults.
 */
const createWire = () => {
  const wire = {
    log: [],
    proxyMaxBody: LIMITS.maxSingleRequestBytes,
    limits: { ...LIMITS },
    dead: false,
    patches: 0,
    faults: {},
    beforePatch: null,
  }
  const lost = () => { throw new TypeError('fetch failed') }
  wire.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url)
    const method = init.method ?? 'GET'
    const headers = new Headers(init.headers)
    const tail = url.pathname.replace('/api/v1/sync', '')
    // Big parts are sent as a Blob.
    let body = init.body instanceof Blob ? new Uint8Array(await init.body.arrayBuffer()) : init.body
    const size = body instanceof Uint8Array ? body.byteLength : typeof body === 'string' ? Buffer.byteLength(body) : 0
    const entry = { method, path: tail, size, chunkSha: headers.get('x-fanotes-chunk-sha256'), offset: headers.get('upload-offset') }
    wire.log.push(entry)
    if (wire.dead) lost()
    if (wire.proxyMaxBody !== null && size > wire.proxyMaxBody) {
      entry.status = 413
      return new Response('<html><head><title>413 Request Entity Too Large</title></head><body><center><h1>413 Request Entity Too Large</h1></center><hr><center>cloudflare</center></body></html>', { status: 413, headers: { 'Content-Type': 'text/html' } })
    }
    if (tail === '/limits' && method === 'GET') {
      const { maxSingleRequestBytes, ...chunked } = wire.limits
      return json(200, { ...realLimits, maxSingleRequestBytes, chunkedUpload: { ...realLimits.chunkedUpload, ...chunked } })
    }
    const isPatch = method === 'PATCH' && /\/uploads\/[a-f0-9]{32}$/u.test(tail)
    let loseAnswer = false
    if (isPatch) {
      wire.patches += 1
      if (wire.beforePatch) await wire.beforePatch(wire.patches)
      const fault = wire.faults
      if (fault.killAfter !== undefined && wire.patches > fault.killAfter) {
        // The app dies with its connection: from here on nothing reaches the server.
        wire.dead = true
        lost()
      }
      if (fault.corrupt === wire.patches) {
        const damaged = new Uint8Array(body)
        damaged[0] ^= 0xff
        body = damaged
        entry.corrupted = true
      }
      if (fault.loseAnswer === wire.patches) loseAnswer = true
      if (fault.expire === wire.patches) {
        // The server dropped the upload (24 h idle, a sweep): the next chunk gets 404.
        await (REAL_CHUNKED ? nodeFetch(url, { method: 'DELETE', headers }) : fakeUploads('DELETE', tail, headers, null))
      }
      if (fault.offsetReset === wire.patches && !REAL_CHUNKED) {
        // The server kept fewer bytes than the client thinks (it lost the tail): 409 with its offset.
        const upload = uploads.get(tail.split('/').pop())
        upload.body = upload.body.subarray(0, 0)
      }
    }
    const isComplete = method === 'POST' && /\/complete$/u.test(tail)
    if (isComplete && wire.faults.loseComplete) {
      wire.faults.loseComplete -= 1
      loseAnswer = true
    }
    let response
    if (!REAL_CHUNKED && /\/uploads(\/|$)/u.test(tail)) response = await fakeUploads(method, tail, headers, body)
    response ??= await nodeFetch(input, { ...init, headers, body })
    entry.status = response.status
    if (loseAnswer) lost()
    return response
  }
  wire.count = (predicate) => wire.log.filter(predicate).length
  return wire
}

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
    async stat(file) { const entry = files.get(file); return entry ? { size: entry.bytes.byteLength, mtimeMs: entry.mtimeMs } : null },
    async read(file) { if (!files.has(file)) throw new Error(`missing ${file}`); return files.get(file).bytes },
    async write(file, bytes, mtimeMs) { clock += 1000; files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
    async remove(file) { files.delete(file) },
    state,
    async readState(vaultId) { return state.get(vaultId) ?? null },
    async writeState(vaultId, value) { if (value === null) state.delete(vaultId); else state.set(vaultId, value) },
    async readSecrets() { return secrets.value },
    async writeSecrets(value) { secrets.value = value },
  }
}

/** An engine on a host; a second call on the same host and wire is the app started again. */
const startEngine = async (device) => {
  device.engine?.dispose()
  device.engine = new SyncEngine(new SyncApi(ORIGIN, device.wire.fetch))
  device.engine.attach(device.host, { platform: 'linux', deviceName: () => device.name, automatic: () => false, mergeBases: true, includeAttachments: () => false, isPathBusy: () => false, appVersion: () => '2026.12.1' })
  await device.engine.start()
  return device
}
const createDevice = async (name) => startEngine({ name, host: createMemoryHost(name), wire: createWire(), engine: null })
const syncOk = async (device, label) => {
  await device.engine.syncNow('manual')
  const state = device.engine.getState()
  assert.equal(state.status, 'idle', `${label}: ${state.error}`)
  return state
}
const failure = (device, file) => device.engine.getState().failed.find((item) => item.path === file)?.reason ?? null
const patches = (device) => device.wire.log.filter((request) => request.method === 'PATCH')
const completes = (device) => device.wire.count((request) => request.method === 'POST' && /\/complete$/u.test(request.path))
const creates = (device) => device.wire.count((request) => request.method === 'POST' && /\/uploads$/u.test(request.path))
const pendingUploads = (device) => JSON.parse(device.host.state.get(`vault-${device.name}`) ?? '{}').uploads ?? {}
let checks = 0
const check = async (label, run) => {
  await run()
  checks += 1
  console.log(`  ok  ${label}`)
}

try {
  // ── Limits ──
  await check('limits: fields of /limits, fallbacks for an older server', async () => {
    assert.deepEqual(parseUploadLimits({}), DEFAULT_UPLOAD_LIMITS)
    assert.equal(DEFAULT_UPLOAD_LIMITS.minChunkedBytes, 16 * MiB)
    assert.equal(DEFAULT_UPLOAD_LIMITS.chunkBytes, 32 * MiB)
    assert.equal(DEFAULT_UPLOAD_LIMITS.maxSingleRequestBytes, 90 * MiB)
    const parsed = parseUploadLimits({ maxSingleRequestBytes: 94371840, shareMaxFileBytes: 268435456, chunkedUpload: { minBytes: 16777216, chunkBytes: 33554432, maxChunkBytes: 94371840 } })
    assert.deepEqual(parsed, { maxSingleRequestBytes: 94371840, minChunkedBytes: 16777216, chunkBytes: 33554432, maxChunkBytes: 94371840, shareMaxFileBytes: 268435456, chunked: true })
    assert.equal(DEFAULT_UPLOAD_LIMITS.chunked, false, 'an older server: no chunked upload')
    assert.equal(parseUploadLimits({ maxSingleRequestBytes: 94371840 }).chunked, false, 'chunked only when advertised')
    // Nothing above one request, whatever the fields say.
    assert.equal(parseUploadLimits({ maxSingleRequestBytes: 10, chunkedUpload: { minBytes: 99, chunkBytes: 99, maxChunkBytes: 99 } }).chunkBytes, 10)
  })

  const A = await createDevice('Laptop')
  await A.engine.register('chunked@example.com', PASSWORD)
  const B = await createDevice('Tablet')
  await B.engine.login('chunked@example.com', PASSWORD)
  const C = await createDevice('Dritter')
  await C.engine.login('chunked@example.com', PASSWORD)
  /** Pulls with C and returns what C holds for `file`. */
  const onServer = async (file) => {
    await syncOk(C, `C pulls ${file}`)
    return C.host.bytes(file)
  }

  await check('a large file goes up in sequential chunks with checksums; a small one as one PUT', async () => {
    const big = pdfNote(6 * MiB + 12345)
    const small = pdfNote(64 * 1024)
    A.host.put('Gross.pdf', big)
    A.host.put('Klein.pdf', small)
    A.wire.log.length = 0
    await syncOk(A, 'A uploads')
    const sent = patches(A)
    assert.equal(creates(A), 1)
    assert.equal(sent.length, 7, '6 MiB + a bit in 1 MiB chunks')
    assert.ok(sent.every((request) => request.size <= LIMITS.chunkBytes && /^[0-9a-f]{64}$/u.test(request.chunkSha)), 'every chunk within the chunk size, with its SHA-256')
    assert.deepEqual(sent.map((request) => Number(request.offset)), sent.map((_, index) => index * LIMITS.chunkBytes), 'sequential offsets')
    assert.equal(completes(A), 1)
    assert.equal(A.wire.count((request) => request.method === 'PUT'), 1, 'the small file is one PUT')
    assert.equal(A.wire.count((request) => request.size > LIMITS.maxSingleRequestBytes), 0, 'no body above one request')
    assert.deepEqual(pendingUploads(A), {}, 'nothing left in the sync state')
    assert.deepEqual(await onServer('Gross.pdf'), big)
    assert.deepEqual(await onServer('Klein.pdf'), small)
  })

  await check('resume after a kill mid-upload: the same ciphertext, only the missing chunks', async () => {
    const big = pdfNote(5 * MiB + 77)
    A.host.put('Abbruch.pdf', big)
    A.wire.log.length = 0
    A.wire.patches = 0
    A.wire.faults = { killAfter: 3 }
    await A.engine.syncNow('manual')
    assert.notEqual(A.engine.getState().status, 'idle', 'the cycle ended without a connection')
    const kept = pendingUploads(A)['Abbruch.pdf']
    assert.ok(kept && /^[0-9a-f]{32}$/u.test(kept.uploadId) && kept.size > 5 * MiB && /^[0-9a-f]{64}$/u.test(kept.sha256), 'path, upload id, size and SHA-256 are in the sync state')
    assert.equal(kept.baseRevision, 0)
    // The app is started again, on the same vault and session.
    A.wire.dead = false
    A.wire.faults = {}
    A.wire.log.length = 0
    await startEngine(A)
    await syncOk(A, 'A after the restart')
    assert.equal(creates(A), 0, 'no new upload')
    assert.equal(A.wire.count((request) => request.method === 'GET' && request.path.endsWith(`/uploads/${kept.uploadId}`)), 1, 'asked the server where it stands')
    const resumed = patches(A)
    assert.equal(Number(resumed[0].offset), 3 * LIMITS.chunkBytes, 'continued at the server offset')
    assert.equal(resumed.length, 3, 'only the missing chunks')
    assert.equal(completes(A), 1)
    assert.deepEqual(pendingUploads(A), {})
    assert.deepEqual(await onServer('Abbruch.pdf'), big)
  })

  await check('resume after an edit of the same size: the old upload is dropped, not finished with mixed bytes', async () => {
    const big = pdfNote(5 * MiB + 91)
    A.host.put('Gleich gross.pdf', big)
    A.wire.log.length = 0
    A.wire.patches = 0
    A.wire.faults = { killAfter: 3 }
    await A.engine.syncNow('manual')
    assert.ok(pendingUploads(A)['Gleich gross.pdf'], 'an upload is left behind')
    // The file is edited while the app is closed: same length, other bytes.
    const edited = new Uint8Array(big)
    edited[big.length - 100] ^= 0xff
    edited[2 * MiB] ^= 0x55
    A.host.put('Gleich gross.pdf', edited)
    A.wire.dead = false
    A.wire.faults = {}
    A.wire.log.length = 0
    await startEngine(A)
    await syncOk(A, 'A after the restart and the edit')
    assert.equal(creates(A), 1, 'one new upload at once')
    assert.equal(A.wire.count((request) => request.method === 'POST' && /\/complete$/u.test(request.path) && request.status === 400), 0, 'no complete of mixed bytes')
    assert.equal(patches(A).length, Math.ceil((5 * MiB + 91) / LIMITS.chunkBytes) + 0, 'every chunk of the new version once, no wasted rest of the old one')
    assert.deepEqual(await onServer('Gleich gross.pdf'), edited)
  })

  await check('a lost PATCH answer: the chunk is sent again and accepted once', async () => {
    const big = pdfNote(3 * MiB + 5)
    A.host.put('Verloren.pdf', big)
    A.wire.log.length = 0
    A.wire.patches = 0
    A.wire.faults = { loseAnswer: 2 }
    await syncOk(A, 'A with a lost answer')
    const sent = patches(A)
    assert.equal(sent.length, 5, 'four chunks plus one re-send')
    assert.equal(sent[1].offset, sent[2].offset, 'the same chunk again')
    assert.equal(sent[2].status, 200, 'the re-send is accepted')
    assert.deepEqual(await onServer('Verloren.pdf'), big)
  })

  await check('a damaged chunk: refused by its checksum, sent again, nothing stored twice', async () => {
    const big = pdfNote(3 * MiB + 9)
    A.host.put('Beschaedigt.pdf', big)
    A.wire.log.length = 0
    A.wire.patches = 0
    A.wire.faults = { corrupt: 2 }
    await syncOk(A, 'A with a damaged chunk')
    const sent = patches(A)
    assert.equal(sent[1].status, 400)
    assert.ok(sent[1].corrupted)
    assert.equal(sent[2].offset, sent[1].offset, 'the same chunk again')
    assert.equal(sent.length, 5)
    assert.deepEqual(await onServer('Beschaedigt.pdf'), big)
  })

  await check('a lost complete answer: complete is repeated, the revision adopted, no second upload', async () => {
    const big = pdfNote(3 * MiB + 11)
    A.host.put('Abschluss.pdf', big)
    A.wire.log.length = 0
    A.wire.faults = { loseComplete: 1 }
    await syncOk(A, 'A with a lost complete answer')
    assert.equal(creates(A), 1, 'one upload')
    assert.equal(completes(A), 2, 'complete sent twice')
    assert.equal(patches(A).length, 4, 'the bytes went once')
    assert.deepEqual(pendingUploads(A), {})
    // Settled: the next cycle sends nothing for it.
    A.wire.log.length = 0
    await syncOk(A, 'A again')
    assert.equal(A.wire.count((request) => request.method === 'PUT' || /\/uploads/u.test(request.path)), 0, 'nothing sent again')
    assert.deepEqual(await onServer('Abschluss.pdf'), big)
  })

  await check('stale at complete: the newer server version stays, the local one becomes a conflict copy', async () => {
    const start = pdfNote(3 * MiB)
    A.host.put('Beide.pdf', start)
    await syncOk(A, 'A uploads the start')
    await syncOk(B, 'B pulls it')
    assert.deepEqual(B.host.bytes('Beide.pdf'), start)
    const fromB = pdfNote(3 * MiB + 100)
    const fromA = pdfNote(3 * MiB + 200)
    A.host.put('Beide.pdf', fromA)
    B.host.put('Beide.pdf', fromB)
    A.wire.patches = 0
    // B uploads its version while A is in the middle of its chunks.
    A.wire.beforePatch = async (count) => {
      if (count !== 2) return
      A.wire.beforePatch = null
      await syncOk(B, 'B uploads first')
    }
    A.wire.log.length = 0
    await syncOk(A, 'A completes against a stale base')
    const stale = A.wire.log.find((request) => /\/complete$/u.test(request.path))
    assert.equal(stale.status, 409, 'complete refused as stale')
    assert.deepEqual(await onServer('Beide.pdf'), fromB, "the server kept B's version")
    const copies = A.host.names().filter((name) => name.startsWith('Beide (Konflikt'))
    assert.equal(copies.length, 1, 'A made a conflict copy')
    const versions = [A.host.bytes('Beide.pdf'), A.host.bytes(copies[0])].map((bytes) => sha256(bytes)).sort()
    assert.deepEqual(versions, [sha256(fromA), sha256(fromB)].sort(), 'both versions are on A')
    await syncOk(A, 'A uploads the conflict copy')
    assert.deepEqual(await onServer(copies[0]), A.host.bytes(copies[0]), "A's version reached the server as the copy")
    assert.deepEqual(pendingUploads(A), {})
  })

  await check('a local change during the upload: the old upload is dropped, the new version goes up', async () => {
    const first = pdfNote(3 * MiB + 1)
    const second = pdfNote(4 * MiB + 3)
    A.host.put('Geaendert.pdf', first)
    A.wire.patches = 0
    A.wire.beforePatch = async (count) => {
      if (count !== 2) return
      A.wire.beforePatch = null
      A.host.put('Geaendert.pdf', second)
    }
    A.wire.log.length = 0
    await syncOk(A, 'A while the file changes')
    assert.equal(completes(A), 0, 'the old version was not committed')
    assert.equal(A.wire.count((request) => request.method === 'DELETE' && /\/uploads\//u.test(request.path)), 1, 'its upload was dropped on the server')
    assert.deepEqual(A.host.bytes('Geaendert.pdf'), second, 'the local file is the new one')
    await syncOk(A, 'A uploads the new version')
    assert.equal(completes(A), 1)
    assert.deepEqual(await onServer('Geaendert.pdf'), second)
  })

  await check('an expired upload (404): a new upload, the file still arrives', async () => {
    const big = pdfNote(3 * MiB + 21)
    A.host.put('Abgelaufen.pdf', big)
    A.wire.log.length = 0
    A.wire.patches = 0
    A.wire.faults = { expire: 3 }
    await syncOk(A, 'A with an expired upload')
    assert.equal(creates(A), 2, 'created again after the 404')
    assert.deepEqual(await onServer('Abgelaufen.pdf'), big)
  })

  if (!REAL_CHUNKED) {
    await check('409 offset: the client continues from the server offset', async () => {
      const big = pdfNote(3 * MiB + 31)
      A.host.put('Versatz.pdf', big)
      A.wire.log.length = 0
      A.wire.patches = 0
      A.wire.faults = { offsetReset: 3 }
      await syncOk(A, 'A with an offset mismatch')
      const sent = patches(A)
      assert.equal(sent[2].status, 409)
      assert.equal(Number(sent[3].offset), 0, 'back to the server offset')
      assert.deepEqual(await onServer('Versatz.pdf'), big)
    })
  }

  await check('Cloudflare HTML 413 on a PUT: the same file goes up in chunks', async () => {
    // A server whose chunked minimum is above what the proxy takes (or an older one): the PUT hits the proxy.
    const D = await createDevice('Proxy')
    await D.engine.login('chunked@example.com', PASSWORD)
    await syncOk(D, 'D pulls')
    D.wire.limits = { ...LIMITS, minBytes: 8 * MiB, maxSingleRequestBytes: 16 * MiB, maxChunkBytes: 16 * MiB }
    D.wire.proxyMaxBody = 2 * MiB
    const big = pdfNote(3 * MiB + 41)
    D.host.put('Proxy.pdf', big)
    D.wire.log.length = 0
    await syncOk(D, 'D through the proxy')
    const put = D.wire.log.find((request) => request.method === 'PUT')
    assert.equal(put?.status, 413, 'the PUT met the HTML 413')
    assert.equal(creates(D), 1, 'switched to the chunked upload')
    assert.equal(completes(D), 1)
    assert.equal(failure(D, 'Proxy.pdf'), null, 'not listed as failed')
    assert.deepEqual(await onServer('Proxy.pdf'), big)
    D.engine.dispose()
  })

  await check('progress: the status shows the share of a chunked upload', async () => {
    const big = pdfNote(4 * MiB + 51)
    A.host.put('Fortschritt.pdf', big)
    const seen = []
    A.wire.beforePatch = async () => { seen.push(syncStatusLabel(A.engine.getState())) }
    await syncOk(A, 'A with progress')
    A.wire.beforePatch = null
    assert.ok(seen.some((label) => / · \d+ %$/u.test(label)), `a percentage in the status (${seen.join(' | ')})`)
    assert.equal(A.engine.getState().progress, null)
  })

  await check('share uploads: one request at most, with a clear size message', async () => {
    const limits = parseUploadLimits({ maxSingleRequestBytes: 90 * MiB, shareMaxFileBytes: 256 * MiB })
    assert.equal(shareFileLimit(limits), 90 * MiB - 28, 'the request limit, not the share limit')
    assert.equal(shareFileLimit(parseUploadLimits({ maxSingleRequestBytes: 90 * MiB, shareMaxFileBytes: 50 * MiB })), 50 * MiB - 28)
    assert.equal(shareFileLimit(DEFAULT_UPLOAD_LIMITS), 50 * MiB - 28, 'an older server: 50 MiB')
    assert.equal(shareTooLargeMessage(['Skript.pdf'], shareFileLimit(limits)), '„Skript.pdf“ ist zu groß zum Teilen (höchstens 89 MB pro Datei). Die Datei bleibt auf diesem Gerät.')
    assert.match(shareTooLargeMessage(['a.pdf', 'b.pdf'], shareFileLimit(limits)), /^2 Dateien sind zu groß zum Teilen/u)
  })

  for (const device of [A, B, C]) device.engine.dispose()
  console.log(`check-sync-chunked: ok (${checks} checks)`)
} finally {
  await vite.close()
  httpServer.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}
