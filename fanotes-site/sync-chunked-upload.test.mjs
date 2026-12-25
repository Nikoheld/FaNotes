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
const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-chunked-'))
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
const { handleSyncRequest, sweepAllStalePartials, syncRouteTemplate } = await import('./sync-api.mjs')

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
  const email = `chunk${counter}@example.com`
  const authKey = b64(32)
  const result = await call('POST', '/register', { body: { email, authKey, kdf: { algorithm: 'pbkdf2-sha256', iterations: 300_000, salt: b64(16) }, vaultKeyWrap: { iv: b64(12), data: b64(48) }, device: { name: 'Laptop', platform: 'linux' } } })
  assert.equal(result.status, 201, JSON.stringify(result.json))
  return { email, authKey, session: { accountId: result.json.accountId, token: result.json.token, deviceId: result.json.deviceId } }
}
const signIn = async (account) => {
  const result = await call('POST', '/login', { body: { email: account.email, authKey: account.authKey, device: { name: 'Tablet', platform: 'android' } } })
  assert.equal(result.status, 200)
  return { accountId: result.json.accountId, token: result.json.token, deviceId: result.json.deviceId }
}

const meta = b64(32)
const create = (session, id, body, base = 0) => call('POST', `/files/${id}/uploads`, {
  session,
  body: { size: body.length },
  headers: { 'If-Match': String(base), 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': sha(body) },
})
const patch = (session, id, uploadId, offset, bytes, chunkSha = sha(bytes)) => call('PATCH', `/files/${id}/uploads/${uploadId}`, {
  session,
  raw: bytes,
  headers: { 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': String(offset), ...(chunkSha ? { 'X-FaNotes-Chunk-Sha256': chunkSha } : {}) },
})
const status = (session, id, uploadId) => call('GET', `/files/${id}/uploads/${uploadId}`, { session })
const complete = (session, id, uploadId, body, base = 0) => call('POST', `/files/${id}/uploads/${uploadId}/complete`, {
  session,
  headers: { 'If-Match': String(base), 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': sha(body) },
})
const put = (session, id, bytes, base) => call('PUT', `/files/${id}`, {
  session,
  raw: bytes,
  headers: { 'Content-Type': 'application/octet-stream', 'If-Match': String(base), 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': sha(bytes) },
})
const sendAll = async (session, id, uploadId, body, chunk = 512 * 1024, from = 0) => {
  let offset = from
  while (offset < body.length) {
    const piece = body.subarray(offset, Math.min(body.length, offset + chunk))
    const sent = await patch(session, id, uploadId, offset, piece)
    assert.equal(sent.status, 200, JSON.stringify(sent.json))
    offset = Number(sent.headers['upload-offset'])
  }
  return offset
}

test('GET /limits advertises the single-request cap and the chunked upload', async () => {
  const limits = await call('GET', '/limits', { client: null })
  assert.equal(limits.status, 200)
  assert.equal(limits.json.maxSingleRequestBytes, MiB)
  assert.deepEqual(limits.json.chunkedUpload, { minBytes: 256 * 1024, chunkBytes: 512 * 1024, maxChunkBytes: MiB, maxBytes: 1024 * MiB, idleExpiryMs: 86_400_000, maxSessions: 32 })
})

test('a file goes up in chunks, resumes from GET, and commits like a PUT', async () => {
  const { session } = await signUp()
  const id = fileId()
  const body = randomBytes(2 * MiB + 1234)
  const created = await create(session, id, body)
  assert.equal(created.status, 201, JSON.stringify(created.json))
  assert.equal(created.json.offset, 0)
  assert.equal(created.json.chunkBytes, 512 * 1024)
  assert.equal(created.json.maxChunkBytes, MiB)
  assert.ok(Date.parse(created.json.expiresAt) > Date.now() + 23 * 3600 * 1000)
  const { uploadId } = created.json
  assert.equal((await patch(session, id, uploadId, 0, body.subarray(0, 700_000))).status, 200)
  // The app restarts: it asks where to go on.
  const resumed = await status(session, id, uploadId)
  assert.equal(resumed.status, 200)
  assert.equal(resumed.json.offset, 700_000)
  assert.equal(resumed.json.size, body.length)
  assert.equal(await sendAll(session, id, uploadId, body, 512 * 1024, resumed.json.offset), body.length)
  assert.equal((await call('GET', `/files/${id}`, { session })).status, 404, 'nothing is live before complete')
  const done = await complete(session, id, uploadId, body)
  assert.equal(done.status, 200, JSON.stringify(done.json))
  assert.equal(done.json.revision, 1)
  const live = await call('GET', `/files/${id}`, { session })
  assert.equal(live.status, 200)
  assert.equal(sha(live.body), sha(body))
  // A complete repeated after a lost answer: with the original base it is 409 stale, and the entry is exactly the
  // uploaded body (same sha256), which the client takes as success. With the new revision as base it is 200.
  const again = await complete(session, id, uploadId, body)
  assert.equal(again.status, 409)
  assert.equal(again.json.reason, 'stale')
  assert.equal(again.json.entry.sha256, sha(body))
  assert.equal(again.json.entry.revision, 1)
  const repeated = await complete(session, id, uploadId, body, 1)
  assert.equal(repeated.status, 200)
  assert.equal(repeated.json.revision, 1)
  assert.equal(sha((await call('GET', `/files/${id}`, { session })).body), sha(body), 'nothing changed')
  assert.equal((await status(session, id, uploadId)).status, 404, 'the upload is gone after commit')
})

test('a chunk is capped at maxSingleRequestBytes', async () => {
  const { session } = await signUp()
  const id = fileId()
  const body = randomBytes(MiB + 10)
  const created = await create(session, id, body)
  const tooBig = await patch(session, id, created.json.uploadId, 0, body)
  assert.equal(tooBig.status, 413)
  assert.equal((await status(session, id, created.json.uploadId)).json.offset, 0)
})

test('re-sent chunks are idempotent; other bytes at an old offset and wrong order get 409 with the offset', async () => {
  const { session } = await signUp()
  const id = fileId()
  const body = randomBytes(1536 * 1024)
  const created = await create(session, id, body)
  const { uploadId } = created.json
  const first = body.subarray(0, 512 * 1024)
  const second = body.subarray(512 * 1024, 1024 * 1024)
  assert.equal((await patch(session, id, uploadId, 0, first)).status, 200)
  const duplicate = await patch(session, id, uploadId, 0, first)
  assert.equal(duplicate.status, 200, 'the same chunk again (its answer was lost)')
  assert.equal(Number(duplicate.headers['upload-offset']), 512 * 1024)
  const ahead = await patch(session, id, uploadId, 1024 * 1024, body.subarray(1024 * 1024))
  assert.equal(ahead.status, 409, 'a chunk after a missing one')
  assert.equal(ahead.json.reason, 'offset')
  assert.equal(ahead.json.offset, 512 * 1024)
  assert.equal((await patch(session, id, uploadId, 512 * 1024, second)).status, 200)
  const duplicateOfSecond = await patch(session, id, uploadId, 512 * 1024, second, null)
  assert.equal(duplicateOfSecond.status, 200, 'also without the chunk checksum')
  const different = await patch(session, id, uploadId, 0, randomBytes(512 * 1024))
  assert.equal(different.status, 409, 'other bytes at an old offset never overwrite stored ones')
  assert.equal(different.json.offset, 1024 * 1024)
  await sendAll(session, id, uploadId, body, 512 * 1024, 1024 * 1024)
  assert.equal((await complete(session, id, uploadId, body)).status, 200)
  assert.equal(sha((await call('GET', `/files/${id}`, { session })).body), sha(body))
})

test('a wrong chunk checksum stores nothing; a wrong whole checksum or a short body does not commit', async () => {
  const { session } = await signUp()
  const id = fileId()
  const body = randomBytes(800 * 1024)
  const { json: { uploadId } } = await create(session, id, body)
  const piece = body.subarray(0, 400 * 1024)
  const damaged = await patch(session, id, uploadId, 0, piece, sha(randomBytes(8)))
  assert.equal(damaged.status, 400)
  assert.equal(damaged.json.reason, 'chunk-hash')
  assert.equal((await patch(session, id, uploadId, 0, piece, 'not-hex')).json.reason, 'chunk-hash')
  assert.equal((await status(session, id, uploadId)).json.offset, 0)
  assert.equal((await patch(session, id, uploadId, 0, piece)).status, 200)
  const early = await complete(session, id, uploadId, body)
  assert.equal(early.status, 409)
  assert.equal(early.json.reason, 'incomplete')
  assert.equal(early.json.offset, 400 * 1024)
  // The last chunk is corrupted on the way but not checked per chunk: the whole checksum catches it.
  const bad = Buffer.from(body.subarray(400 * 1024))
  bad[10] ^= 0xff
  assert.equal((await patch(session, id, uploadId, 400 * 1024, bad, null)).status, 200)
  const refused = await complete(session, id, uploadId, body)
  assert.equal(refused.status, 400)
  assert.equal((await call('GET', `/files/${id}`, { session })).status, 404)
  assert.equal((await call('DELETE', `/files/${id}/uploads/${uploadId}`, { session })).status, 204)
  assert.equal((await status(session, id, uploadId)).status, 404)
})

test('a newer revision written meanwhile wins: complete answers 409 stale and overwrites nothing', async () => {
  const { session } = await signUp()
  const id = fileId()
  const first = await put(session, id, randomBytes(4000), 0)
  assert.equal(first.status, 200)
  const body = randomBytes(600 * 1024)
  const { json: { uploadId } } = await create(session, id, body, first.json.revision)
  await sendAll(session, id, uploadId, body)
  const newer = randomBytes(5000)
  const other = await put(session, id, newer, first.json.revision)
  assert.equal(other.status, 200)
  const stale = await complete(session, id, uploadId, body, first.json.revision)
  assert.equal(stale.status, 409)
  assert.equal(stale.json.reason, 'stale')
  assert.equal(stale.json.entry.revision, other.json.revision)
  const live = await call('GET', `/files/${id}`, { session })
  assert.equal(sha(live.body), sha(newer), 'the newer note stays')
  // A later complete with a newer If-Match cannot aim the old upload at the newer note.
  const retarget = await complete(session, id, uploadId, body, other.json.revision)
  assert.equal(retarget.status, 409)
  assert.equal(sha((await call('GET', `/files/${id}`, { session })).body), sha(newer))
})

test('X-FaNotes-Exact-Base: an upload never puts a deleted file back from an older base', async () => {
  const { session } = await signUp()
  const EXACT = { 'X-FaNotes-Exact-Base': '1' }
  const heads = (body, base, extra) => ({ 'If-Match': String(base), 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': sha(body), ...extra })
  const send = (id, body, base, extra = {}) => call('PUT', `/files/${id}`, { session, raw: body, headers: { 'Content-Type': 'application/octet-stream', ...heads(body, base, extra) } })
  const chunked = async (id, body, base, atCreate = {}, atComplete = {}) => {
    const { json: { uploadId } } = await call('POST', `/files/${id}/uploads`, { session, body: { size: body.length }, headers: heads(body, base, atCreate) })
    await sendAll(session, id, uploadId, body)
    return call('POST', `/files/${id}/uploads/${uploadId}/complete`, { session, headers: heads(body, base, atComplete) })
  }
  const deleted = async () => {
    const id = fileId()
    const first = await send(id, randomBytes(5000), 0, EXACT)
    assert.equal(first.status, 200, 'a new file is written with it as without')
    const gone = await call('DELETE', `/files/${id}`, { session, headers: { 'If-Match': String(first.json.revision), 'X-FaNotes-Delete': '1' } })
    assert.ok(gone.status < 300)
    const { json } = await call('GET', '/changes?since=0', { session })
    assert.equal(json.exactBase, true)
    const entry = json.entries.find((item) => item.id === id)
    assert.equal(entry.deleted, true)
    return { id, old: first.json.revision, now: entry.revision }
  }
  const edit = randomBytes(5000)
  const ways = {
    put: (id, base) => send(id, edit, base, EXACT),
    'chunked, named at the start': (id, base) => chunked(id, edit, base, EXACT),
    'chunked, named at the end': (id, base) => chunked(id, edit, base, {}, EXACT),
  }
  for (const [way, write] of Object.entries(ways)) {
    const { id, old, now } = await deleted()
    for (const base of [old, 0]) {
      const refused = await write(id, base)
      assert.deepEqual([refused.status, refused.json.reason], [409, 'stale'], `${way}, base ${base}`)
    }
    // A short body from the older base is the same answer: the client reads again either way.
    assert.equal((await send(id, randomBytes(40), old, EXACT)).json.reason, 'stale')
    assert.equal((await call('GET', '/changes?since=0', { session })).json.entries.find((item) => item.id === id).deleted, true, way)
    assert.equal((await write(id, now)).status, 200, `${way}: the current revision may be written`)
  }
  // Without the header nothing changes: an edit beats a deletion.
  for (const write of [(id, base) => send(id, edit, base), (id, base) => chunked(id, edit, base)]) {
    const { id, old } = await deleted()
    assert.equal((await write(id, old)).status, 200)
  }
})

test('quota counts open uploads at create and again at complete', async () => {
  const { session } = await signUp()
  const big = randomBytes(7 * MiB)
  const one = await create(session, fileId(), big)
  assert.equal(one.status, 201)
  const two = await create(session, fileId(), randomBytes(6 * MiB))
  assert.equal(two.status, 507, 'the first upload already reserves 7 of 12 MiB')
  const direct = await put(session, fileId(), randomBytes(6 * MiB), 0)
  assert.equal(direct.status, 507, 'a direct PUT sees the reservation too')
})

test('only the device that created an upload can use it; another account cannot see it', async () => {
  const owner = await signUp()
  const tablet = await signIn(owner)
  const stranger = await signUp()
  const id = fileId()
  const body = randomBytes(600 * 1024)
  const { json: { uploadId } } = await create(owner.session, id, body)
  await sendAll(owner.session, id, uploadId, body)
  for (const session of [tablet, stranger.session]) {
    assert.equal((await status(session, id, uploadId)).status, 404)
    assert.equal((await patch(session, id, uploadId, body.length, randomBytes(10))).status, 404)
    assert.equal((await complete(session, id, uploadId, body)).status, 404)
    assert.equal((await call('DELETE', `/files/${id}/uploads/${uploadId}`, { session })).status, 404)
  }
  assert.equal((await complete(owner.session, id, uploadId, body)).status, 200)
  assert.equal((await call('GET', `/files/${id}`, { session: stranger.session })).status, 404)
})

test('idle uploads expire after 24 h: on access and in the sweep over all accounts', async () => {
  const first = await signUp()
  const second = await signUp()
  const age = (session, uploadId) => {
    const directory = join(dataDirectory, 'accounts', session.accountId, 'partials', uploadId)
    const metaPath = join(directory, 'meta.json')
    const stored = JSON.parse(readFileSync(metaPath, 'utf8'))
    const old = new Date(Date.now() - 25 * 3600 * 1000)
    stored.createdAt = old.toISOString()
    if (stored.activeAt) stored.activeAt = old.toISOString()
    writeFileSync(metaPath, `${JSON.stringify(stored)}\n`)
    utimesSync(join(directory, 'body.bin'), old, old)
    return directory
  }
  const id = fileId()
  const body = randomBytes(300 * 1024)
  const opened = await create(first.session, id, body)
  await patch(first.session, id, opened.json.uploadId, 0, body.subarray(0, 100_000))
  const firstDirectory = age(first.session, opened.json.uploadId)
  assert.equal((await status(first.session, id, opened.json.uploadId)).status, 404)
  assert.equal(existsSync(firstDirectory), false, 'deleted when it was asked for')

  const otherId = fileId()
  const other = await create(second.session, otherId, body)
  const fresh = await create(second.session, fileId(), body)
  const secondDirectory = age(second.session, other.json.uploadId)
  await sweepAllStalePartials()
  assert.equal(existsSync(secondDirectory), false, 'the hourly sweep removes it without any request')
  assert.equal((await status(second.session, otherId, other.json.uploadId)).status, 404)
  assert.ok(existsSync(join(dataDirectory, 'accounts', second.session.accountId, 'partials', fresh.json.uploadId)), 'a live upload stays')
})

test('the .fanote gate applies to every upload route; logs name no file', async () => {
  const owner = await signUp()
  const id = fileId()
  const body = randomBytes(300 * 1024)
  const { json: { uploadId } } = await create(owner.session, id, body)
  assert.equal((await call('POST', '/formats/fanote/claim', { session: owner.session, body: {} })).status, 200)
  for (const response of [
    await call('POST', `/files/${fileId()}/uploads`, { session: owner.session, client: null, body: { size: 100 }, headers: { 'If-Match': '0', 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': sha(body) } }),
    await call('PATCH', `/files/${id}/uploads/${uploadId}`, { session: owner.session, client: null, raw: body.subarray(0, 10), headers: { 'Upload-Offset': '0' } }),
    await call('GET', `/files/${id}/uploads/${uploadId}`, { session: owner.session, client: null }),
    await call('POST', `/files/${id}/uploads/${uploadId}/complete`, { session: owner.session, client: null, headers: { 'If-Match': '0', 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': sha(body) } }),
  ]) {
    assert.equal(response.status, 426)
    assert.equal(response.headers['x-fanotes-rejected'], 'format')
  }
  assert.equal((await status(owner.session, id, uploadId)).json.offset, 0, 'a capable client goes on')
  assert.equal(syncRouteTemplate(`/files/${id}/uploads/${uploadId}/complete`), '/files/:id/uploads/:uploadId/complete')
})
