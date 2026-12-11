// Chunked (resumable) uploads for files above the proxy's request-size limit (Cloudflare refuses bodies over 100 MB):
// limits, resume, re-sent chunks, chunk checksums, order, commit conflicts, expiry, quota and ownership.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const MiB = 1024 * 1024
const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-range-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
process.env.FANOTES_MIN_FREE_BYTES = '0'
process.env.FANOTES_SYNC_QUOTA_BYTES = String(12 * MiB)
process.env.FANOTES_SYNC_NEW_ACCOUNT_QUOTA_BYTES = String(12 * MiB)
process.env.FANOTES_SYNC_MAX_REQUEST_BYTES = String(MiB)
process.env.FANOTES_SYNC_CHUNK_BYTES = String(512 * 1024)
process.env.FANOTES_SYNC_CHUNKED_MIN_BYTES = String(256 * 1024)
process.env.FANOTES_FANOTE_MIGRATION = '1'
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
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fileId = () => randomBytes(32).toString('hex')

const call = (method, path, { session, headers = {}, body, raw, client = CLIENT } = {}) => new Promise((resolve, reject) => {
  const payload = raw ?? (body === undefined ? null : Buffer.from(JSON.stringify(body)))
  const req = httpRequest({
    hostname: '127.0.0.1',
    port,
    path: `/api/v1/sync${path}`,
    method,
    headers: {
      ...(session ? { Authorization: `Bearer ${session.token}`, 'X-FaNotes-Account': session.accountId } : {}),
      ...(client ? { 'X-FaNotes-Client': client } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      'Content-Length': String(payload ? payload.length : 0),
      ...headers,
    },
  }, (res) => {
    const chunks = []
    res.on('data', (chunk) => chunks.push(chunk))
    res.on('end', () => {
      const text = Buffer.concat(chunks)
      let json = null
      try { json = JSON.parse(text.toString('utf8')) } catch { /* binary */ }
      resolve({ status: res.statusCode, json, body: text, headers: res.headers })
    })
  })
  req.on('error', (error) => { if (error.code === 'EPIPE' || error.code === 'ECONNRESET') return; reject(error) })
  if (payload) req.write(payload)
  req.end()
})

let counter = 0
const signUp = async () => {
  counter += 1
  const email = `range${counter}@example.com`
  const authKey = b64(32)
  const result = await call('POST', '/register', { body: { email, authKey, kdf: { algorithm: 'pbkdf2-sha256', iterations: 300_000, salt: b64(16) }, vaultKeyWrap: { iv: b64(12), data: b64(48) }, device: { name: 'Laptop', platform: 'linux' } } })
  assert.equal(result.status, 201, JSON.stringify(result.json))
  return { email, authKey, session: { accountId: result.json.accountId, token: result.json.token, deviceId: result.json.deviceId } }
}

const meta = b64(32)
const put = (session, id, bytes, base) => call('PUT', `/files/${id}`, {
  session,
  raw: bytes,
  headers: { 'Content-Type': 'application/octet-stream', 'If-Match': String(base), 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': sha(bytes), 'X-FaNotes-Blank': '0' },
})
const get = (session, id, headers = {}, method = 'GET') => call(method, `/files/${id}`, { session, headers })
const setup = async (size = 300_000) => {
  const { session } = await signUp()
  const id = fileId()
  const body = randomBytes(size)
  const stored = await put(session, id, body, 0)
  assert.equal(stored.status, 200, JSON.stringify(stored.json))
  return { session, id, body }
}

test('a full GET advertises Accept-Ranges and returns the whole blob', async () => {
  const { session, id, body } = await setup()
  const res = await get(session, id)
  assert.equal(res.status, 200)
  assert.equal(res.headers['accept-ranges'], 'bytes')
  assert.equal(res.headers['content-length'], String(body.length))
  assert.ok(res.body.equals(body))
})

test('Range bytes=N- returns the tail with the whole-blob checksum', async () => {
  const { session, id, body } = await setup()
  const full = await get(session, id)
  const res = await get(session, id, { Range: 'bytes=100000-' })
  assert.equal(res.status, 206)
  assert.equal(res.headers['content-range'], `bytes 100000-${body.length - 1}/${body.length}`)
  assert.equal(res.headers['content-length'], String(body.length - 100000))
  assert.equal(res.headers['accept-ranges'], 'bytes')
  assert.ok(res.body.equals(body.subarray(100000)))
  assert.equal(res.headers['x-fanotes-sha256'], sha(body))
  for (const name of ['etag', 'x-fanotes-revision', 'x-fanotes-meta', 'content-type']) assert.equal(res.headers[name], full.headers[name], name)
})

test('Range bytes=a-b returns the slice, clamps END, and tolerates whitespace', async () => {
  const { session, id, body } = await setup()
  const slice = await get(session, id, { Range: 'bytes=10-99' })
  assert.equal(slice.status, 206)
  assert.equal(slice.headers['content-range'], `bytes 10-99/${body.length}`)
  assert.ok(slice.body.equals(body.subarray(10, 100)))
  const clamped = await get(session, id, { Range: ' bytes = 5 - 99999999 ' })
  assert.equal(clamped.status, 206)
  assert.equal(clamped.headers['content-range'], `bytes 5-${body.length - 1}/${body.length}`)
  assert.ok(clamped.body.equals(body.subarray(5)))
})

test('HEAD with Range sends the 206 headers and no body', async () => {
  const { session, id, body } = await setup()
  const res = await get(session, id, { Range: 'bytes=10-19' }, 'HEAD')
  assert.equal(res.status, 206)
  assert.equal(res.headers['content-length'], '10')
  assert.equal(res.headers['content-range'], `bytes 10-19/${body.length}`)
  assert.equal(res.body.length, 0)
})

test('If-Range with the current ETag honours the range, a stale one sends the full body', async () => {
  const { session, id, body } = await setup()
  const full = await get(session, id)
  const match = await get(session, id, { Range: 'bytes=1000-', 'If-Range': full.headers.etag })
  assert.equal(match.status, 206)
  assert.ok(match.body.equals(body.subarray(1000)))
  for (const stale of ['"0"', '"999"', 'W/"1"', 'garbage']) {
    const res = await get(session, id, { Range: 'bytes=1000-', 'If-Range': stale })
    assert.equal(res.status, 200, stale)
    assert.ok(res.body.equals(body), stale)
  }
})

test('START at or past the end answers 416 with Content-Range bytes */size', async () => {
  const { session, id, body } = await setup()
  for (const range of [`bytes=${body.length}-`, `bytes=${body.length + 50}-`, `bytes=${body.length}-${body.length + 9}`, 'bytes=20-10']) {
    const res = await get(session, id, { Range: range })
    assert.equal(res.status, 416, range)
    assert.equal(res.headers['content-range'], `bytes */${body.length}`, range)
    assert.equal(res.headers['x-fanotes-sha256'], sha(body))
    assert.ok(res.headers.etag && res.headers['x-fanotes-revision'] && res.headers['x-fanotes-meta'])
    assert.equal(res.body.length, 0)
  }
})

test('malformed, multi-range and suffix ranges are ignored', async () => {
  const { session, id, body } = await setup()
  for (const range of ['bytes=0-1,5-9', 'bytes=-100', 'items=0-5', 'bytes=abc-', 'bytes=', 'bytes=1-2-3', 'garbage']) {
    const res = await get(session, id, { Range: range })
    assert.equal(res.status, 200, range)
    assert.ok(res.body.equals(body), range)
  }
})

test('a new revision makes an If-Range with the old ETag return the new full body', async () => {
  const { session, id, body } = await setup()
  const first = await get(session, id)
  const next = randomBytes(310_000)
  const stored = await put(session, id, next, 1)
  assert.equal(stored.status, 200, JSON.stringify(stored.json))
  const res = await get(session, id, { Range: 'bytes=1000-', 'If-Range': first.headers.etag })
  assert.equal(res.status, 200)
  assert.ok(res.body.equals(next))
  assert.equal(res.headers['x-fanotes-sha256'], sha(next))
  assert.notEqual(sha(next), sha(body))
})

test('a partial download plus a resumed range reproduces the blob and its checksum', async () => {
  const { session, id, body } = await setup(500_000)
  const k = 123_457
  const head = await get(session, id, { Range: `bytes=0-${k - 1}` })
  assert.equal(head.status, 206)
  assert.equal(head.body.length, k)
  const tail = await get(session, id, { Range: `bytes=${k}-`, 'If-Range': head.headers.etag })
  assert.equal(tail.status, 206)
  const joined = Buffer.concat([head.body, tail.body])
  assert.ok(joined.equals(body))
  assert.equal(sha(joined), tail.headers['x-fanotes-sha256'])
})
