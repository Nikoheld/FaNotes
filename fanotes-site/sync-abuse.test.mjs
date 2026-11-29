// Abuse guards of the sync server: login lockout, name squatting, stale partials, failed compaction.
// Fixtures are anonymous. Each test uses its own client address (X-Real-IP) so rate state does not leak between them.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, existsSync, readFileSync, rmSync, utimesSync, writeFileSync, promises as fsPromises } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { mock } from 'node:test'

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-abuse-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_COMPACT_BYTES = '1'
const { handleSyncRequest } = await import('./sync-api.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
test.after(() => new Promise((resolve) => server.close(() => { rmSync(dataDirectory, { recursive: true, force: true }); resolve() })))

const b64 = (size) => randomBytes(size).toString('base64')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

const call = (method, path, { ip, token, accountId, headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = httpRequest({
    hostname: '127.0.0.1',
    port,
    path,
    method,
    headers: { 'X-Real-IP': ip, ...(token ? { Authorization: `Bearer ${token}`, 'X-FaNotes-Account': accountId } : {}), ...headers },
  }, (response) => {
    const chunks = []
    response.on('data', (chunk) => chunks.push(chunk))
    response.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      let json = null
      try { json = JSON.parse(text) } catch { /* binary or empty */ }
      resolve({ status: response.statusCode, json })
    })
  })
  req.on('error', reject)
  req.end(body)
})

const post = (path, payload, ip, extra = {}) => {
  const body = Buffer.from(JSON.stringify(payload))
  return call('POST', path, { ip, body, headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }, ...extra })
}

const device = { name: 'Check', platform: 'linux' }
const registerPayload = (extra) => ({ authKey: b64(32), kdf: { algorithm: 'pbkdf2-sha256', iterations: 300000, salt: b64(16) }, vaultKeyWrap: { iv: b64(12), data: b64(32) }, device, ...extra })

const registerEmail = async (ip) => {
  const payload = registerPayload({ email: `abuse-${randomBytes(4).toString('hex')}@example.com` })
  const response = await post('/api/v1/sync/register', payload, ip)
  assert.equal(response.status, 201, JSON.stringify(response.json))
  return { payload, session: response.json }
}

test('wrong guesses lock out only the guessing client; the owner and correct logins still work', async () => {
  const { payload } = await registerEmail('198.51.100.1')
  const attempt = (authKey, ip) => post('/api/v1/sync/login', { email: payload.email, authKey, device }, ip)
  for (let index = 0; index < 12; index += 1) assert.equal((await attempt(b64(32), '198.51.100.2')).status, 401)
  assert.equal((await attempt(b64(32), '198.51.100.2')).status, 429)
  // The owner on another address is not locked out by the stranger.
  assert.equal((await attempt(payload.authKey, '198.51.100.3')).status, 200)
  // Successful logins do not count toward the failure limit.
  for (let index = 0; index < 14; index += 1) assert.equal((await attempt(payload.authKey, '198.51.100.4')).status, 200)
  // A few typos followed by the right password still sign in and reset the count.
  for (let index = 0; index < 5; index += 1) assert.equal((await attempt(b64(32), '198.51.100.5')).status, 401)
  assert.equal((await attempt(payload.authKey, '198.51.100.5')).status, 200)
  for (let index = 0; index < 11; index += 1) assert.equal((await attempt(b64(32), '198.51.100.5')).status, 401)
  assert.equal((await attempt(payload.authKey, '198.51.100.5')).status, 200)
})

test('a stranger cannot use up the registration limit of a name for everyone else', async () => {
  // The username path needs a public key. Without one every call fails with 400 after the rate check.
  const body = (username) => registerPayload({ username })
  for (let index = 0; index < 8; index += 1) assert.equal((await post('/api/v1/sync/register', body('Squatted-Name'), '198.51.100.20')).status, 400)
  assert.equal((await post('/api/v1/sync/register', body('Squatted-Name'), '198.51.100.20')).status, 429)
  assert.equal((await post('/api/v1/sync/register', body('Squatted-Name'), '198.51.100.21')).status, 400)
})

test('an abandoned resumable upload is swept and no longer holds a slot', async () => {
  const { session } = await registerEmail('198.51.100.30')
  const auth = { ip: '198.51.100.30', token: session.token, accountId: session.accountId }
  const open = async () => {
    const id = randomBytes(32).toString('hex')
    const body = Buffer.from(JSON.stringify({ size: 5000 }))
    const response = await call('POST', `/api/v1/sync/files/${id}/uploads`, {
      ...auth,
      body,
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, 'If-Match': '0', 'X-FaNotes-Meta': b64(32), 'X-FaNotes-Sha256': sha256(randomBytes(8)), 'X-FaNotes-Blank': '0' },
    })
    assert.equal(response.status, 201, JSON.stringify(response.json))
    return response.json.uploadId
  }
  const stale = await open()
  const fresh = await open()
  const directory = (uploadId) => join(dataDirectory, 'accounts', session.accountId, 'partials', uploadId)
  const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
  const metaPath = join(directory(stale), 'meta.json')
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
  writeFileSync(metaPath, JSON.stringify({ ...meta, createdAt: old.toISOString() }))
  utimesSync(join(directory(stale), 'body.bin'), old, old)
  await open()
  assert.equal(existsSync(directory(stale)), false)
  assert.equal(existsSync(directory(fresh)), true)
})

test('a failed log compaction does not fail the write that was already committed', async () => {
  const { session } = await registerEmail('198.51.100.40')
  const auth = { ip: '198.51.100.40', token: session.token, accountId: session.accountId }
  const put = (id, bytes, base) => call('PUT', `/api/v1/sync/files/${id}`, {
    ...auth,
    body: bytes,
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length, 'If-Match': String(base), 'X-FaNotes-Meta': b64(32), 'X-FaNotes-Sha256': sha256(bytes), 'X-FaNotes-Blank': '0' },
  })
  const id = randomBytes(32).toString('hex')
  const bytes = randomBytes(2000)
  const originalRename = fsPromises.rename
  const failing = mock.method(fsPromises, 'rename', async (from, to, ...rest) => {
    if (String(to).endsWith('index.json')) throw new Error('index was not replaced')
    return originalRename.call(fsPromises, from, to, ...rest)
  })
  const warn = mock.method(console, 'warn', () => {})
  try {
    const created = await put(id, bytes, 0)
    assert.equal(created.status, 200, JSON.stringify(created.json))
    assert.ok(failing.mock.callCount() > 0, 'compaction ran')
    // The retry of a committed write is a normal follow-up write, not a conflict.
    const next = await put(id, randomBytes(2100), created.json.revision)
    assert.equal(next.status, 200, JSON.stringify(next.json))
  } finally {
    failing.mock.restore()
    warn.mock.restore()
  }
})
