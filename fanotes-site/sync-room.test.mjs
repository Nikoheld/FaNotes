// Storage limits of sync accounts: a new account starts with a smaller quota, an account already above its quota
// keeps reading, replacing and deleting what it has (only growth is refused), the server keeps a free-disk reserve,
// and registrations are limited per IPv6 /64 and for all clients together. Temp directories and synthetic data only.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dataDirectory = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-sync-room-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_SYNC_QUOTA_BYTES = '6000'
process.env.FANOTES_SYNC_NEW_ACCOUNT_QUOTA_BYTES = '3000'
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '10'
process.env.FANOTES_SYNC_REGISTER_ALL_PER_HOUR = '20'
process.env.FANOTES_MIN_FREE_BYTES = '0'
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
const { handleSyncRequest } = await import('./sync-api.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
test.after(() => { server.closeAllConnections?.(); server.close(); rmSync(dataDirectory, { recursive: true, force: true }) })

const b64 = (size) => randomBytes(size).toString('base64')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const meta = b64(32)

const call = (method, path, { token, accountId, headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const url = new URL(path, origin)
  const req = httpRequest({ hostname: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method, headers: {
    ...(token ? { Authorization: `Bearer ${token}`, 'X-FaNotes-Account': accountId } : {}),
    ...headers,
  } }, (response) => {
    const chunks = []
    response.on('data', (chunk) => chunks.push(chunk))
    response.on('end', () => {
      const raw = Buffer.concat(chunks)
      let json = null
      try { json = JSON.parse(raw.toString('utf8')) } catch { /* binary */ }
      resolve({ status: response.statusCode, body: raw, json })
    })
  })
  req.on('error', reject)
  if (body) req.end(body)
  else req.end()
})

let addressCounter = 1
const register = (address = `192.0.2.${addressCounter++}`) => {
  const body = Buffer.from(JSON.stringify({
    username: `room_${randomBytes(4).toString('hex')}`, authKey: b64(32), credential: 'device-key',
    kdf: { algorithm: 'pbkdf2-sha256', iterations: 300000, salt: b64(16) }, vaultKeyWrap: { iv: b64(12), data: b64(32) },
    device: { name: 'Room', platform: 'linux' }, publicKey: b64(65), userKeyWrap: { iv: b64(12), data: b64(48) },
  }))
  return call('POST', '/api/v1/sync/register', { body, headers: { 'Content-Type': 'application/json', 'Content-Length': String(body.length), 'X-Real-IP': address } })
}
const signUp = async () => {
  const answer = await register()
  assert.equal(answer.status, 201, answer.body.toString())
  return { token: answer.json.token, accountId: answer.json.accountId }
}
const put = (session, id, bytes, base) => call('PUT', `/api/v1/sync/files/${id}`, {
  ...session,
  body: bytes,
  headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length), 'If-Match': String(base), 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': sha256(bytes), 'X-FaNotes-Blank': '0' },
})
const fileId = () => randomBytes(32).toString('hex')
/** Moves the account's creation date (the quota depends on the account's age). */
const setCreated = (session, when) => {
  const path = join(dataDirectory, 'accounts', session.accountId, 'account.json')
  const account = JSON.parse(readFileSync(path, 'utf8'))
  account.createdAt = when
  writeFileSync(path, JSON.stringify(account))
}

test('a new account starts with the smaller quota and gets the full one later', async () => {
  const session = await signUp()
  assert.equal((await call('GET', '/api/v1/sync/account', session)).json.usage.quotaBytes, 3000)
  assert.equal((await put(session, fileId(), randomBytes(2500), 0)).status, 200)
  const full = await put(session, fileId(), randomBytes(1000), 0)
  assert.equal(full.status, 507)
  assert.equal(full.json.reason, 'quota', 'the account being full is told apart from the server being full')
  setCreated(session, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString())
  assert.equal((await call('GET', '/api/v1/sync/account', session)).json.usage.quotaBytes, 6000)
  assert.equal((await put(session, fileId(), randomBytes(1000), 0)).status, 200)
})

test('an account above its quota keeps its data: read, replace with the same size or less, delete; no growth', async () => {
  const session = await signUp()
  setCreated(session, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString())
  const ids = [fileId(), fileId(), fileId(), fileId(), fileId()]
  const revision = {}
  for (const id of ids) {
    const stored = await put(session, id, randomBytes(1000), 0)
    assert.equal(stored.status, 200)
    revision[id] = stored.json.revision
  }
  // The quota is lowered under the data (here: the account counts as new again, 3000 bytes).
  setCreated(session, new Date().toISOString())
  const kept = await call('GET', `/api/v1/sync/files/${ids[0]}`, session)
  assert.equal(kept.status, 200)
  assert.equal(kept.body.length, 1000)
  assert.equal((await put(session, ids[0], randomBytes(1000), revision[ids[0]])).status, 200, 'an edit of the same size syncs')
  assert.equal((await put(session, ids[1], randomBytes(900), revision[ids[1]])).status, 200, 'a smaller one too')
  assert.equal((await put(session, ids[2], randomBytes(1300), revision[ids[2]])).status, 507, 'a bigger one is growth')
  assert.equal((await put(session, fileId(), randomBytes(100), 0)).status, 507, 'a new note is growth')
  assert.ok((await call('DELETE', `/api/v1/sync/files/${ids[3]}`, { ...session, headers: { 'If-Match': String(revision[ids[3]]), 'X-FaNotes-Delete': '1' } })).status < 300)
})

test('the server keeps a free-disk reserve: growth is refused, deleting and reading work', async () => {
  const session = await signUp()
  const id = fileId()
  const first = await put(session, id, randomBytes(500), 0)
  assert.equal(first.status, 200)
  process.env.FANOTES_MIN_FREE_BYTES = String(Number.MAX_SAFE_INTEGER)
  try {
    const refused = await put(session, fileId(), randomBytes(500), 0)
    assert.equal(refused.status, 507)
    assert.match(refused.json.error, /Server/u)
    assert.equal(refused.json.reason, 'server-full', 'a short server disk says so, so clients do not call the account full')
    assert.equal((await call('GET', `/api/v1/sync/files/${id}`, session)).status, 200)
    assert.equal((await put(session, id, randomBytes(400), first.json.revision)).status, 200, 'a smaller replacement is no growth')
  } finally {
    process.env.FANOTES_MIN_FREE_BYTES = '0'
  }
})

test('registrations: one IPv6 /64 is one client, and all clients together have an hourly cap', async () => {
  const statuses = []
  for (let index = 1; index <= 11; index += 1) statuses.push((await register(`2001:db8:1:2::${index.toString(16)}`)).status)
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(201))
  assert.equal(statuses[10], 429, 'the eleventh address of the same /64 is the same client')
  // 3 accounts above plus 10 here: the cap of 20 per hour for everybody ends it, whatever the address.
  const more = []
  for (let index = 0; index < 10; index += 1) more.push((await register(`198.51.100.${index + 1}`)).status)
  assert.ok(more.includes(429))
  assert.equal(more.filter((status) => status === 201).length, 20 - 13)
})
