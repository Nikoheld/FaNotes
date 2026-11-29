// Refused uploads (409) are logged per account with an anonymised file key and the base and current revisions,
// and one file refused over and over gets a "sync-conflict-repeat" warning. The 409 body carries everything a
// client needs to settle it in one round trip: the current revision, its hash and its metadata.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-conflict-log-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
const { handleSyncRequest, resetSyncConflictCounters, syncConflictFileKey, syncConflictSummary } = await import('./sync-api.mjs')

const lines = []
const originals = { log: console.log, warn: console.warn, error: console.error }
for (const level of ['log', 'warn', 'error']) {
  console[level] = (...args) => {
    const text = args.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join(' ')
    if (text.startsWith('{"time"')) lines.push(JSON.parse(text))
    else originals[level](...args)
  }
}
const take = () => lines.splice(0)

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
test.after(() => {
  server.close()
  Object.assign(console, originals)
  rmSync(dataDirectory, { recursive: true, force: true })
})

const b64 = (size) => randomBytes(size).toString('base64')
const call = (method, path, { token, accountId, headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const url = new URL(path, origin)
  const req = httpRequest({
    hostname: url.hostname,
    port: url.port,
    path: `${url.pathname}${url.search}`,
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}`, 'X-FaNotes-Account': accountId } : {}), ...headers },
  }, (response) => {
    const chunks = []
    response.on('data', (chunk) => chunks.push(chunk))
    response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }))
  })
  req.on('error', reject)
  req.end(body)
})

const register = async (name) => {
  const body = Buffer.from(JSON.stringify({
    email: `${name}@example.com`,
    authKey: b64(32),
    kdf: { algorithm: 'pbkdf2-sha256', iterations: 300000, salt: b64(16) },
    vaultKeyWrap: { iv: b64(12), data: b64(32) },
    device: { name, platform: 'linux' },
  }))
  const response = await call('POST', '/api/v1/sync/register', { body, headers: { 'Content-Type': 'application/json', 'Content-Length': String(body.length) } })
  assert.equal(response.status, 201, response.body.toString('utf8'))
  const json = JSON.parse(response.body.toString('utf8'))
  return { token: json.token, accountId: json.accountId }
}

const put = (session, fileId, base, bytes = Buffer.concat([randomBytes(64)])) => call('PUT', `/api/v1/sync/files/${fileId}`, {
  ...session,
  body: bytes,
  headers: {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(bytes.length),
    'If-Match': String(base),
    'X-FaNotes-Meta': b64(48),
    'X-FaNotes-Sha256': createHash('sha256').update(bytes).digest('hex'),
    'X-FaNotes-Blank': '0',
  },
})

test('a stale upload is refused with the current entry and logged with an anonymised file key', async () => {
  resetSyncConflictCounters()
  const session = await register('conflict-log-a')
  const fileId = randomBytes(32).toString('hex')
  const first = await put(session, fileId, 0)
  assert.equal(first.status, 200)
  const revision = JSON.parse(first.body.toString('utf8')).revision
  const second = await put(session, fileId, revision)
  assert.equal(second.status, 200)
  const current = JSON.parse(second.body.toString('utf8')).revision
  take()

  const stale = await put(session, fileId, revision)
  assert.equal(stale.status, 409)
  const body = JSON.parse(stale.body.toString('utf8'))
  // One round trip is enough to settle it: the current revision, hash and metadata are in the answer.
  assert.equal(body.reason, 'stale')
  assert.equal(body.entry.id, fileId)
  assert.equal(body.entry.revision, current)
  assert.match(body.entry.sha256, /^[a-f0-9]{64}$/u)
  assert.equal(typeof body.entry.meta, 'string')

  const [line] = take().filter((item) => item.msg === 'sync')
  assert.equal(line.status, 409)
  assert.equal(line.route, '/files/:id')
  assert.equal(line.account, session.accountId)
  assert.equal(line.reason, 'stale')
  assert.equal(line.base, revision)
  assert.equal(line.current, current)
  assert.equal(line.fileKey, syncConflictFileKey(session.accountId, fileId))
  assert.match(line.fileKey, /^[a-f0-9]{16}$/u)
  // The file id itself never appears in the log.
  assert.equal(JSON.stringify(line).includes(fileId), false)
})

test('one file refused again and again gets a repeat warning; a summary counts per account', async () => {
  resetSyncConflictCounters()
  const session = await register('conflict-log-b')
  const loop = randomBytes(32).toString('hex')
  const other = randomBytes(32).toString('hex')
  assert.equal((await put(session, loop, 0)).status, 200)
  assert.equal((await put(session, other, 0)).status, 200)
  take()
  for (let index = 0; index < 10; index += 1) assert.equal((await put(session, loop, 0)).status, 409)
  assert.equal((await put(session, other, 0)).status, 409)
  const logged = take()
  const warnings = logged.filter((item) => item.msg === 'sync-conflict-repeat')
  assert.equal(warnings.length, 1, 'the tenth refusal of one file warns once')
  assert.equal(warnings[0].count, 10)
  assert.equal(warnings[0].fileKey, syncConflictFileKey(session.accountId, loop))
  assert.equal(warnings[0].base, 0)
  assert.equal(warnings[0].account, session.accountId)
  assert.equal(JSON.stringify(warnings).includes(loop), false)
  const summary = syncConflictSummary()[session.accountId]
  assert.deepEqual(summary, { files: 2, refused: 11, top: { fileKey: syncConflictFileKey(session.accountId, loop), count: 10 } })
  // Different accounts never share a key for the same file id.
  assert.notEqual(syncConflictFileKey(session.accountId, loop), syncConflictFileKey('0'.repeat(32), loop))
})

test('a refused delete is logged the same way and a successful request carries no conflict fields', async () => {
  resetSyncConflictCounters()
  const session = await register('conflict-log-c')
  const fileId = randomBytes(32).toString('hex')
  assert.equal((await put(session, fileId, 0)).status, 200)
  const [ok] = take().filter((item) => item.msg === 'sync')
  assert.equal(ok.fileKey, undefined)
  assert.equal(ok.reason, undefined)
  const refused = await call('DELETE', `/api/v1/sync/files/${fileId}`, { ...session, headers: { 'If-Match': '0', 'X-FaNotes-Delete': '1' } })
  assert.equal(refused.status, 409)
  const [line] = take().filter((item) => item.msg === 'sync')
  assert.equal(line.method, 'DELETE')
  assert.equal(line.reason, 'stale')
  assert.equal(line.base, 0)
  assert.equal(line.fileKey, syncConflictFileKey(session.accountId, fileId))
})
