// Files above the old 256 MiB limit: the per-file limit is 1 GiB (ciphertext), a 400 MiB body goes up in 90 MiB parts
// through the chunked upload and comes back through a streamed GET, with the server's memory flat. The bodies are
// generated block by block (never held whole, never written by the test); the one 400 MiB blob the server stores is
// removed with the data directory at the end. Limits and rejections above the limit are checked without sending data.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

const MiB = 1024 * 1024
const GiB = 1024 * MiB
const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-large-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
process.env.FANOTES_MIN_FREE_BYTES = '0'
process.env.FANOTES_SYNC_QUOTA_BYTES = String(2 * GiB)
process.env.FANOTES_SYNC_NEW_ACCOUNT_QUOTA_BYTES = String(2 * GiB)
process.env.FANOTES_FANOTE_MIGRATION = '1'
// The production defaults: no FANOTES_SYNC_MAX_FILE_BYTES, 90 MiB parts.
delete process.env.FANOTES_SYNC_MAX_FILE_BYTES
delete process.env.FANOTES_SYNC_MAX_REQUEST_BYTES
const { handleSyncRequest } = await import('./sync-api.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
test.after(() => {
  server.close()
  rmSync(dataDirectory, { recursive: true, force: true })
})

const CLIENT = 'desktop/2.60.0 (linux); formats=fanote1'
const b64 = (size) => randomBytes(size).toString('base64')
const META = b64(32)
const PART = 90 * MiB

// The test body: 1 MiB blocks of one random block with the block number in front, so every offset differs.
const BASE_BLOCK = randomBytes(MiB)
const block = (index) => {
  const out = Buffer.from(BASE_BLOCK)
  out.writeUInt32BE(index, 0)
  return out
}
/** Bytes [start, start + length) of a body of whole blocks, as a stream that holds one block at a time. */
const bodyStream = (start, length) => Readable.from((async function* generate() {
  let position = start
  const end = start + length
  while (position < end) {
    const index = Math.floor(position / MiB)
    const inside = position - index * MiB
    const piece = block(index).subarray(inside, Math.min(MiB, inside + end - position))
    position += piece.length
    yield piece
  }
})())
const bodySha = async (size) => {
  const hash = createHash('sha256')
  for await (const piece of bodyStream(0, size)) hash.update(piece)
  return hash.digest('hex')
}

const call = (method, path, { session, headers = {}, json, stream, length, client = CLIENT, onData } = {}) => new Promise((resolve, reject) => {
  const payload = json === undefined ? null : Buffer.from(JSON.stringify(json))
  const req = httpRequest({
    hostname: '127.0.0.1',
    port,
    path: `/api/v1/sync${path}`,
    method,
    headers: {
      ...(session ? { Authorization: `Bearer ${session.token}`, 'X-FaNotes-Account': session.accountId } : {}),
      ...(client ? { 'X-FaNotes-Client': client } : {}),
      ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      'Content-Length': String(payload ? payload.length : (length ?? 0)),
      ...headers,
    },
  }, (res) => {
    const chunks = []
    res.on('data', (chunk) => { if (onData) onData(chunk); else chunks.push(chunk) })
    res.on('end', () => {
      const text = Buffer.concat(chunks)
      let parsed = null
      try { parsed = JSON.parse(text.toString('utf8')) } catch { /* binary or empty */ }
      resolve({ status: res.statusCode, json: parsed, headers: res.headers })
    })
  })
  req.on('error', (error) => { if (error.code === 'EPIPE' || error.code === 'ECONNRESET') return; reject(error) })
  if (stream) stream.pipe(req)
  else { if (payload) req.write(payload); req.end() }
})

const signUp = async () => {
  const result = await call('POST', '/register', { json: { email: `large${randomBytes(4).toString('hex')}@example.com`, authKey: b64(32), kdf: { algorithm: 'pbkdf2-sha256', iterations: 300_000, salt: b64(16) }, vaultKeyWrap: { iv: b64(12), data: b64(48) }, device: { name: 'Laptop', platform: 'linux' } } })
  assert.equal(result.status, 201, JSON.stringify(result.json))
  return { accountId: result.json.accountId, token: result.json.token, deviceId: result.json.deviceId }
}
const fileId = () => randomBytes(32).toString('hex')
const create = (session, id, size, sha = 'a'.repeat(64)) => call('POST', `/files/${id}/uploads`, { session, json: { size }, headers: { 'If-Match': '0', 'X-FaNotes-Meta': META, 'X-FaNotes-Sha256': sha } })

test('GET /limits and GET /account advertise a 1 GiB file limit with 90 MiB parts', async () => {
  const limits = await call('GET', '/limits', { client: null })
  assert.equal(limits.status, 200)
  assert.equal(limits.json.maxFileBytes, GiB)
  assert.equal(limits.json.maxSingleRequestBytes, PART)
  assert.equal(limits.json.chunkedUpload.maxBytes, GiB)
  assert.ok(limits.json.chunkedUpload.maxChunkBytes <= PART)
  const session = await signUp()
  const account = await call('GET', '/account', { session })
  assert.equal(account.json.usage.maxFileBytes, GiB)
})

test('a body above the limit is refused at create, before any part is accepted; exactly the limit is accepted', async () => {
  const session = await signUp()
  const over = await create(session, fileId(), GiB + 1)
  assert.equal(over.status, 413)
  const way = await create(session, fileId(), 3 * GiB)
  assert.equal(way.status, 413)
  const exact = await create(session, fileId(), GiB)
  assert.equal(exact.status, 201, JSON.stringify(exact.json))
  assert.equal(exact.json.size, GiB)
  const parts = readdirSync(join(dataDirectory, 'accounts', session.accountId, 'partials'))
  assert.equal(parts.length, 1)
})

test('a part beyond the declared size is refused and stores nothing', async () => {
  const session = await signUp()
  const id = fileId()
  const size = 3 * MiB
  const created = await create(session, id, size)
  assert.equal(created.status, 201)
  const uploadId = created.json.uploadId
  const tooMuch = await call('PATCH', `/files/${id}/uploads/${uploadId}`, { session, stream: bodyStream(0, 4 * MiB), length: 4 * MiB, headers: { 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': '0' } })
  assert.equal(tooMuch.status, 400)
  const status = await call('GET', `/files/${id}/uploads/${uploadId}`, { session })
  assert.equal(status.json.offset, 0)
  const incoming = join(dataDirectory, 'accounts', session.accountId, 'incoming')
  assert.deepEqual(existsSync(incoming) ? readdirSync(incoming) : [], [])
})

test('a 400 MiB body (above the old 256 MiB limit) uploads in 90 MiB parts and downloads streamed, with flat memory', { timeout: 600_000 }, async () => {
  const session = await signUp()
  const id = fileId()
  const size = 400 * MiB
  const sha = await bodySha(size)
  const created = await create(session, id, size, sha)
  assert.equal(created.status, 201, JSON.stringify(created.json))

  if (global.gc) global.gc()
  const before = process.memoryUsage().rss
  let peak = before
  const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss) }, 25)
  try {
    let offset = 0
    let parts = 0
    while (offset < size) {
      const length = Math.min(PART, size - offset)
      const sent = await call('PATCH', `/files/${id}/uploads/${created.json.uploadId}`, { session, stream: bodyStream(offset, length), length, headers: { 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': String(offset) } })
      assert.equal(sent.status, 200, JSON.stringify(sent.json))
      offset = Number(sent.headers['upload-offset'])
      parts += 1
    }
    assert.equal(offset, size)
    assert.equal(parts, 5)

    const done = await call('POST', `/files/${id}/uploads/${created.json.uploadId}/complete`, { session, headers: { 'If-Match': '0', 'X-FaNotes-Meta': META, 'X-FaNotes-Sha256': sha } })
    assert.equal(done.status, 200, JSON.stringify(done.json))

    const hash = createHash('sha256')
    let received = 0
    const downloaded = await call('GET', `/files/${id}`, { session, onData: (chunk) => { received += chunk.length; hash.update(chunk) } })
    assert.equal(downloaded.status, 200)
    assert.equal(Number(downloaded.headers['content-length']), size)
    assert.equal(received, size)
    assert.equal(hash.digest('hex'), sha)
    assert.equal(downloaded.headers['x-fanotes-sha256'], sha)
  } finally {
    clearInterval(sampler)
  }
  // A server that buffered a part or the file would grow by 90 MiB or 400 MiB. Allocator slack stays far below that.
  const growth = (peak - before) / MiB
  assert.ok(growth < 150, `RSS grew by ${growth.toFixed(0)} MiB while 400 MiB went up and down`)

  // No spool and no partial is left behind; the account shows the file.
  const account = join(dataDirectory, 'accounts', session.accountId)
  assert.deepEqual(readdirSync(join(account, 'partials')), [])
  assert.deepEqual(existsSync(join(account, 'incoming')) ? readdirSync(join(account, 'incoming')) : [], [])
  const info = await call('GET', '/account', { session })
  assert.equal(info.json.usage.bytes, size)
})

test('the quota is checked at create, before parts: a body that does not fit the account is refused', async () => {
  const session = await signUp()
  const first = await create(session, fileId(), GiB)
  assert.equal(first.status, 201)
  const second = await create(session, fileId(), GiB)
  assert.equal(second.status, 201)
  // 2 GiB quota, two open 1 GiB reservations: a third body has no room.
  const third = await create(session, fileId(), 64 * MiB)
  assert.equal(third.status, 507)
})
