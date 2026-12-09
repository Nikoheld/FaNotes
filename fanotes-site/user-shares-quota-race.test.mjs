// The byte budget of all shares an account owns holds when uploads into different shares of that account finish at
// the same moment (each share has its own lock, so the budget check must not run beside another share's commit).
// Temp directories and synthetic accounts only.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dataDirectory = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-user-share-quota-race-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
process.env.FANOTES_MIN_FREE_BYTES = '0'
process.env.FANOTES_SHARE_MAX_ACCOUNT_BYTES = String(3000)
process.env.FANOTES_LIVE_MAX_STATE_BYTES = String(400 * 1024)
process.env.FANOTES_LIVE_MAX_ACCOUNT_BYTES = String(600 * 1024)
const { handleSyncRequest } = await import('./sync-api.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
test.after(() => { server.closeAllConnections?.(); server.close(); rmSync(dataDirectory, { recursive: true, force: true }) })

const b64 = (size) => randomBytes(size).toString('base64')
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

const call = (method, path, { session, headers = {}, body, raw } = {}) => new Promise((resolve, reject) => {
  const payload = raw ?? (body === undefined ? null : JSON.stringify(body))
  const req = httpRequest({
    hostname: '127.0.0.1', port, path, method,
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
      resolve({ status: res.statusCode, json })
    })
  })
  req.on('error', reject)
  if (payload) req.write(payload)
  req.end()
})

const register = async (username) => {
  const result = await call('POST', '/api/v1/sync/register', { body: {
    username, authKey: b64(32), kdf: { algorithm: 'pbkdf2-sha256', iterations: 300_000, salt: b64(16) }, vaultKeyWrap: { iv: b64(12), data: b64(48) },
    device: { name: 'Test', platform: 'linux' }, credential: 'device-key', publicKey: b64(65), userKeyWrap: { iv: b64(12), data: b64(48) },
  } })
  return { accountId: result.json.accountId, token: result.json.token }
}
const wrap = () => ({ epk: b64(65), iv: b64(12), data: b64(48) })
const shareBody = (recipient, permission = 'edit') => ({ recipient, kind: 'note', permission, keyWrap: wrap(), ownerKeyWrap: wrap(), nameEnc: { iv: b64(12), data: b64(40) } })
const fileId = () => randomBytes(32).toString('hex')
const fileHeaders = (base, bytes) => ({ 'Content-Type': 'application/octet-stream', 'If-Match': String(base), 'X-FaNotes-Meta': b64(40), 'X-FaNotes-Sha256': sha(bytes) })
const putFile = (session, shareId, id, base, bytes) => call('PUT', `/api/v1/sync/shares/${shareId}/files/${id}`, { session, raw: bytes, headers: fileHeaders(base, bytes) })

const pair = async () => {
  const tag = randomBytes(3).toString('hex')
  const owner = await register(`lim_o_${tag}`)
  const friend = await register(`lim_f_${tag}`)
  const share = async () => {
    const created = await call('POST', '/api/v1/sync/shares', { session: owner, body: shareBody(`lim_f_${tag}`) })
    assert.equal(created.status, 201)
    const id = created.json.share.id
    await call('POST', `/api/v1/sync/shares/${id}/respond`, { session: friend, body: { accept: true } })
    return id
  }
  return { owner, friend, share, tag }
}

test('parallel uploads into different shares of one owner cannot pass the owner\'s byte budget', async () => {
  const { owner, share } = await pair()
  const ids = [await share(), await share(), await share()]
  // Budget 3000: each body fits alone, three together (4 x 1000... below) do not.
  const results = await Promise.all(ids.map((id) => putFile(owner, id, fileId(), 0, randomBytes(1400))))
  const accepted = results.filter((result) => result.status === 200).length
  assert.equal(accepted, 2, `statuses ${results.map((result) => result.status)}: 3 x 1400 bytes must not all fit in 3000`)
})
