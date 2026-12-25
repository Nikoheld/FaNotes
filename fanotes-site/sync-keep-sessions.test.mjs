// POST /password with keepSessions (FN-75): renewing the key derivation of the same password signs nobody out.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-keep-sessions-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const { handleSyncRequest, syncAuthStamp } = await import('./sync-api.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port

const b64 = (size) => randomBytes(size).toString('base64')

const call = (method, path, { session, headers = {}, body, raw } = {}) => new Promise((resolve, reject) => {
  const payload = raw ?? (body === undefined ? null : JSON.stringify(body))
  const req = httpRequest({
    hostname: '127.0.0.1',
    port,
    path,
    method,
    headers: {
      ...(session ? { Authorization: `Bearer ${session.token}`, 'X-FaNotes-Account': session.accountId } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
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
  req.on('error', reject)
  if (payload) req.write(payload)
  req.end()
})

const kdf = () => ({ algorithm: 'pbkdf2-sha256', iterations: 600_000, salt: b64(16) })
const wrap = () => ({ iv: b64(12), data: b64(48) })
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const newId = () => randomBytes(32).toString('hex')

const account = async () => {
  const username = `k_${randomBytes(4).toString('hex')}`
  const authKey = b64(32)
  const made = await call('POST', '/api/v1/sync/register', { body: { username, authKey, kdf: kdf(), vaultKeyWrap: wrap(), device: { name: 'A', platform: 'linux' }, publicKey: b64(65), userKeyWrap: wrap() } })
  assert.equal(made.status, 201, made.body.toString())
  const second = await signIn(username, authKey)
  return { username, authKey, first: made.json, second: second.json }
}
const signIn = (username, authKey) => call('POST', '/api/v1/sync/login', { body: { username, authKey, device: { name: 'B', platform: 'android' } } })
const change = (one, fields) => call('POST', '/api/v1/sync/password', { session: one.first, body: { authKey: one.authKey, newAuthKey: b64(32), kdf: kdf(), vaultKeyWrap: wrap(), ...fields } })
const write = (session, id, base, bytes) => call('PUT', `/api/v1/sync/files/${id}`, { session, raw: bytes, headers: { 'Content-Type': 'application/octet-stream', 'If-Match': String(base), 'X-FaNotes-Meta': b64(40), 'X-FaNotes-Sha256': sha(bytes) } })

test('keepSessions: the other device stays signed in, reads and writes, and only the new key signs in', async () => {
  const one = await account()
  const id = newId()
  const before = randomBytes(300)
  const written = await write(one.first, id, 0, before)
  assert.equal(written.status, 200)
  const stamp = await syncAuthStamp(one.first.accountId)
  const newAuthKey = b64(32)
  const newKdf = kdf()
  const newWrap = wrap()
  assert.equal((await change(one, { newAuthKey, kdf: newKdf, vaultKeyWrap: newWrap, keepSessions: true })).status, 204)
  for (const session of [one.second, one.first]) {
    assert.equal((await call('GET', '/api/v1/sync/account', { session })).json.devices.length, 2)
    assert.deepEqual((await call('GET', `/api/v1/sync/files/${id}`, { session })).body, before)
    assert.equal((await write(session, newId(), 0, randomBytes(100))).status, 200)
  }
  const after = randomBytes(310)
  assert.equal((await write(one.second, id, written.json.revision, after)).status, 200)
  assert.deepEqual((await call('GET', `/api/v1/sync/files/${id}`, { session: one.first })).body, after)
  assert.equal((await call('GET', '/api/v1/sync/shares', { session: one.second })).status, 200)
  assert.equal(await syncAuthStamp(one.first.accountId), stamp, 'a Kanti+ web session stays too')
  assert.equal((await signIn(one.username, one.authKey)).status, 401, 'the old key is gone')
  const fresh = await signIn(one.username, newAuthKey)
  assert.equal(fresh.status, 200)
  assert.deepEqual(fresh.json.kdf, newKdf)
  assert.deepEqual(fresh.json.vaultKeyWrap, newWrap)
  // Once more, then a real change: that one signs everyone else out, the web sessions as well.
  const third = b64(32)
  assert.equal((await change({ ...one, authKey: newAuthKey }, { newAuthKey: third, keepSessions: true })).status, 204)
  assert.equal(await syncAuthStamp(one.first.accountId), stamp)
  assert.equal((await change({ ...one, authKey: third }, {})).status, 204)
  assert.notEqual(await syncAuthStamp(one.first.accountId), stamp)
  assert.equal((await call('GET', '/api/v1/sync/account', { session: one.second })).status, 401)
  assert.equal((await call('GET', '/api/v1/sync/account', { session: fresh.json })).status, 401)
  assert.equal((await call('GET', '/api/v1/sync/account', { session: one.first })).json.devices.length, 1)
})

test('without the literal true everybody else is signed out, as before', async () => {
  for (const keepSessions of [undefined, false, 'true', 1, null, {}]) {
    const one = await account()
    const stamp = await syncAuthStamp(one.first.accountId)
    assert.equal((await change(one, { keepSessions })).status, 204)
    assert.equal((await call('GET', '/api/v1/sync/account', { session: one.second })).status, 401, String(keepSessions))
    assert.equal((await call('GET', '/api/v1/sync/account', { session: one.first })).status, 200)
    assert.notEqual(await syncAuthStamp(one.first.accountId), stamp)
  }
})

test('keepSessions still needs the current key, and changes nothing without it', async () => {
  const one = await account()
  assert.equal((await change({ ...one, authKey: b64(32) }, { keepSessions: true })).status, 403)
  assert.equal((await signIn(one.username, one.authKey)).status, 200)
  assert.equal((await call('GET', '/api/v1/sync/account', { session: one.second })).status, 200)
})

test.after(() => { server.closeAllConnections?.(); server.close(); rmSync(dataDirectory, { recursive: true, force: true }) })
