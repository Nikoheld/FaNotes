// Refused uploads (quarantine) count, are limited and expire; nothing else does (FN-21). Deleted notes go only when the user says so (FN-20).
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-quarantine-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_SYNC_QUOTA_BYTES = '300000'
process.env.FANOTES_SYNC_MAX_QUARANTINE_BYTES = '100000'
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
const { handleSyncRequest, sweepAllStalePartials } = await import('./sync-api.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

const b64 = (size) => randomBytes(size).toString('base64')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const meta = b64(32)
const authKey = b64(32)

const call = (method, path, { token, accountId, headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const url = new URL(path, origin)
  const req = httpRequest({
    hostname: url.hostname,
    port: url.port,
    path: `${url.pathname}${url.search}`,
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}`, 'X-FaNotes-Account': accountId } : {}),
      ...headers,
    },
  }, (response) => {
    const chunks = []
    response.on('data', (chunk) => chunks.push(chunk))
    response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks) }))
  })
  req.on('error', reject)
  if (body) req.end(body)
  else req.end()
})

const jsonCall = async (method, path, payload, token, accountId, headers = {}) => {
  const body = Buffer.from(JSON.stringify(payload ?? {}))
  const response = await call(method, path, {
    token,
    accountId,
    body,
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(body.length), ...headers },
  })
  return { status: response.status, json: JSON.parse(response.body.toString('utf8')) }
}

const registered = await jsonCall('POST', '/api/v1/sync/register', {
  email: 'quota@example.com',
  authKey,
  kdf: { algorithm: 'pbkdf2-sha256', iterations: 300000, salt: b64(16) },
  vaultKeyWrap: { iv: b64(12), data: b64(32) },
  device: { name: 'Quota', platform: 'linux' },
})
assert.equal(registered.status, 201, JSON.stringify(registered.json))
const token = registered.json.token
const accountId = registered.json.accountId

const putFile = (id, bytes, base, blank = '0') => call('PUT', `/api/v1/sync/files/${id}`, {
  token,
  accountId,
  body: bytes,
  headers: {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(bytes.length),
    'If-Match': String(base),
    'X-FaNotes-Meta': meta,
    'X-FaNotes-Sha256': sha256(bytes),
    'X-FaNotes-Blank': blank,
  },
})

const account = join(dataDirectory, 'accounts', accountId)
const quarantine = join(account, 'quarantine')
const newId = () => randomBytes(32).toString('hex')
const quarantinedBytes = () => (existsSync(quarantine) ? readdirSync(quarantine, { recursive: true }) : []).map((name) => statSync(join(quarantine, name))).filter((stat) => stat.isFile()).reduce((sum, stat) => sum + stat.size, 0)
const refuse = async (bytes) => {
  const id = newId()
  const created = await putFile(id, randomBytes(100), 0)
  assert.equal(created.status, 200, created.body.toString())
  const refused = await putFile(id, bytes, JSON.parse(created.body).revision, '1')
  assert.equal(refused.status, 409, refused.body.toString())
  return id
}

test('refused uploads stay inside their limit and never take room from a note', async () => {
  for (let index = 0; index < 12; index += 1) await refuse(randomBytes(20_000))
  assert.equal(quarantinedBytes(), 100_000)
  // The spool file goes right after the answer.
  for (let index = 0; index < 50 && readdirSync(join(account, 'incoming')).length; index += 1) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(readdirSync(join(account, 'incoming')), [], 'what is not kept is not left behind')
  // 300 kB quota: the notes may use all of it although 100 kB of refused uploads are kept.
  const big = newId()
  assert.equal((await putFile(big, randomBytes(290_000), 0)).status, 200)
})

test('without room in the quota a refused upload is refused the same way, and an upload in parts leaves nothing', async () => {
  rmSync(quarantine, { recursive: true, force: true })
  await refuse(randomBytes(20_000))
  assert.equal(quarantinedBytes(), 0)
  // Refused uploads already fill their own limit.
  mkdirSync(join(quarantine, newId()), { recursive: true })
  writeFileSync(join(quarantine, readdirSync(quarantine)[0], '1'), randomBytes(99_000))
  const id = newId()
  const created = JSON.parse((await putFile(id, randomBytes(100), 0)).body)
  const body = randomBytes(5000)
  const headers = { 'If-Match': String(created.revision), 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': sha256(body) }
  const opened = await jsonCall('POST', `/api/v1/sync/files/${id}/uploads`, { size: body.length }, token, accountId, headers)
  assert.equal(opened.status, 201, JSON.stringify(opened.json))
  const path = `/api/v1/sync/files/${id}/uploads/${opened.json.uploadId}`
  const sent = await call('PATCH', path, { token, accountId, body, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length), 'Upload-Offset': '0' } })
  assert.ok(sent.status < 300, `${sent.status} ${sent.body}`)
  const done = await jsonCall('POST', `${path}/complete`, {}, token, accountId, { ...headers, 'X-FaNotes-Blank': '1' })
  assert.equal(done.status, 409, JSON.stringify(done.json))
  assert.equal(done.json.reason, 'guard')
  assert.equal(quarantinedBytes(), 99_000)
  assert.deepEqual(readdirSync(join(account, 'partials')), [], 'the refused upload does not keep its reservation')
})

test('old refused uploads and dead spool files expire, everything a row names and everything recent stays', async () => {
  rmSync(quarantine, { recursive: true, force: true })
  const id = newId()
  const live = randomBytes(300)
  assert.equal((await putFile(id, live, 0)).status, 200)
  const other = newId()
  mkdirSync(join(quarantine, id), { recursive: true })
  mkdirSync(join(quarantine, other), { recursive: true })
  const day = 24 * 60 * 60 * 1000
  const place = (path, bytes, age) => { writeFileSync(path, bytes); const at = new Date(Date.now() - age); utimesSync(path, at, at) }
  place(join(quarantine, id, '1'), live, 200 * day)
  place(join(quarantine, id, '2'), randomBytes(50), 200 * day)
  place(join(quarantine, id, '3'), randomBytes(50), 80 * day)
  place(join(quarantine, other, '1'), randomBytes(50), 200 * day)
  const spool = join(account, 'incoming')
  place(join(spool, `123.${'a'.repeat(12)}.part`), 'x', 2 * day)
  place(join(spool, `123.${'b'.repeat(12)}.part`), 'x', 60_000)
  place(join(spool, 'note.txt'), 'x', 900 * day)
  const revisions = join(account, 'revisions', other)
  mkdirSync(revisions, { recursive: true })
  place(join(revisions, '1'), randomBytes(50), 900 * day)
  await sweepAllStalePartials()
  assert.deepEqual(readdirSync(join(quarantine, id)).sort(), ['1', '3'])
  assert.equal(existsSync(join(quarantine, other)), false)
  assert.deepEqual(readdirSync(spool).sort(), [`123.${'b'.repeat(12)}.part`, 'note.txt'])
  assert.deepEqual(readdirSync(revisions), ['1'])
  assert.deepEqual((await call('GET', `/api/v1/sync/files/${id}`, { token, accountId })).body, live)
})

test('FN-20: deleting for good frees the space of a deleted note only, and the mark that it is deleted stays', async () => {
  const used = async () => JSON.parse((await call('GET', '/api/v1/sync/account', { token, accountId })).body).usage.bytes
  const deletedList = async () => JSON.parse((await call('GET', '/api/v1/sync/deleted', { token, accountId })).body)
  const purge = (id, revision, headers = {}) => call('DELETE', `/api/v1/sync/files/${id}/revisions`, { token, accountId, headers: { 'If-Match': String(revision), 'X-FaNotes-Delete': '1', ...headers } })
  const id = newId()
  const kept = newId()
  const one = JSON.parse((await putFile(id, randomBytes(700), 0)).body)
  const two = JSON.parse((await putFile(id, randomBytes(800), one.revision)).body)
  const other = JSON.parse((await putFile(kept, randomBytes(500), 0)).body)
  const otherNew = JSON.parse((await putFile(kept, randomBytes(510), other.revision)).body)
  assert.equal((await purge(id, two.revision)).status, 409, 'a note that is not deleted keeps its versions')
  const removed = JSON.parse((await call('DELETE', `/api/v1/sync/files/${id}`, { token, accountId, headers: { 'If-Match': String(two.revision), 'X-FaNotes-Delete': '1' } })).body)
  const before = await used()
  const listed = (await deletedList()).deleted.filter((item) => item.id === id || item.id === kept)
  assert.deepEqual(listed.map(({ id: item, revision, bytes, meta: name }) => ({ item, revision, bytes, name })), [{ item: id, revision: removed.revision, bytes: 1500, name: meta }])
  assert.equal((await purge(id, removed.revision, { 'X-FaNotes-Delete': '' })).status, 428)
  assert.equal((await purge(id, two.revision)).status, 409)
  assert.equal((await purge(newId(), 0)).status, 404)
  assert.equal(await used(), before)
  const gone = await purge(id, removed.revision)
  assert.equal(gone.status, 200, gone.body.toString())
  assert.equal(JSON.parse(gone.body).freedBytes, 1500)
  assert.equal(await used(), before - 1500)
  assert.equal(existsSync(join(account, 'revisions', id)), false)
  assert.equal((await deletedList()).deleted.some((item) => item.id === id), false)
  assert.equal((await purge(id, removed.revision)).status, 200, 'a repeated request is fine')
  assert.ok(JSON.parse((await call('GET', '/api/v1/sync/changes?since=0', { token, accountId })).body).entries.some((entry) => entry.id === id && entry.deleted), 'the mark stays')
  assert.equal(JSON.parse((await call('GET', `/api/v1/sync/files/${kept}/revisions`, { token, accountId })).body).revisions.length, 1)
  assert.equal(JSON.parse((await call('GET', '/api/v1/sync/account', { token, accountId })).body).revision, removed.revision)
  assert.ok(otherNew.revision)
})

test.after(() => { server.closeAllConnections?.(); server.close(); rmSync(dataDirectory, { recursive: true, force: true }) })
