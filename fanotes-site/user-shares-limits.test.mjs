// Account-to-account shares and their live relay keep memory and disk bounded: a file upload is authorized before
// its body is read and streams to disk, uploads per account are capped, the shares of one account have a byte
// budget, live buffers have per-share, per-owner and in-memory budgets and leave memory when idle, and five or more
// devices keep their event streams. Account deletion and leaving a share do not leave names or trust behind.
// Temp directories and synthetic accounts only.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dataDirectory = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-user-share-limits-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
process.env.FANOTES_MIN_FREE_BYTES = '0'
process.env.FANOTES_SHARE_MAX_ACCOUNT_BYTES = String(3000)
process.env.FANOTES_LIVE_MAX_STATE_BYTES = String(400 * 1024)
process.env.FANOTES_LIVE_MAX_ACCOUNT_BYTES = String(600 * 1024)
const { handleSyncRequest } = await import('./sync-api.mjs')
const { evictIdleLiveForTests, liveRelayUsage } = await import('./live-relay.mjs')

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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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
const channel = () => randomBytes(16).toString('hex')
const live = (session, shareId, ch, body) => call('POST', `/api/v1/sync/shares/${shareId}/live/${ch}`, { session, body })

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

/** Sends the headers and a first slice of a large body, then waits for an answer without sending the rest. */
const answerBeforeBody = (session, path, declared) => new Promise((resolve) => {
  const bytes = randomBytes(1024)
  const req = httpRequest({ hostname: '127.0.0.1', port, path, method: 'PUT', headers: {
    Authorization: `Bearer ${session.token}`, 'X-FaNotes-Account': session.accountId, ...fileHeaders(0, bytes), 'Content-Length': String(declared),
  } }, (res) => { res.resume(); resolve(res.statusCode); req.destroy() })
  req.on('error', () => {})
  req.write(bytes)
  setTimeout(() => { resolve('no answer before the body'); req.destroy() }, 2000)
})

test('an upload to a share that does not exist, or that the caller may not write, is answered before its body', async () => {
  const { owner, friend, share } = await pair()
  const missing = randomBytes(16).toString('hex')
  assert.equal(await answerBeforeBody(owner, `/api/v1/sync/shares/${missing}/files/${fileId()}`, 40 * 1024 * 1024), 404)
  const id = await share()
  await call('PATCH', `/api/v1/sync/shares/${id}`, { session: owner, body: { permission: 'read' } })
  assert.equal(await answerBeforeBody(friend, `/api/v1/sync/shares/${id}/files/${fileId()}`, 40 * 1024 * 1024), 403)
})

test('uploads stream to disk, at most four at once per account', async () => {
  const { owner, share } = await pair()
  const id = await share()
  const open = []
  for (let index = 0; index < 4; index += 1) {
    open.push(new Promise((resolve) => {
      const bytes = randomBytes(64)
      const req = httpRequest({ hostname: '127.0.0.1', port, path: `/api/v1/sync/shares/${id}/files/${fileId()}`, method: 'PUT', headers: {
        Authorization: `Bearer ${owner.token}`, 'X-FaNotes-Account': owner.accountId, ...fileHeaders(0, bytes), 'Content-Length': '2000',
      } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
      req.on('error', () => resolve('error'))
      req.write(bytes)
      setTimeout(() => req.destroy(), 600)
    }))
  }
  await sleep(150)
  assert.equal((await putFile(owner, id, fileId(), 0, randomBytes(64))).status, 429)
  await Promise.all(open)
  await sleep(50)
  assert.equal((await putFile(owner, id, fileId(), 0, randomBytes(64))).status, 200, 'slots are given back')
})

test('the shares of one account have a byte budget; data over it can still be replaced by smaller data', async () => {
  const { owner, friend, share } = await pair()
  const first = await share()
  const second = await share()
  const a = fileId()
  assert.equal((await putFile(owner, first, a, 0, randomBytes(1400))).status, 200)
  assert.equal((await putFile(friend, second, fileId(), 0, randomBytes(1400))).status, 200, 'the recipient\'s upload counts for the owner')
  assert.equal((await putFile(owner, second, fileId(), 0, randomBytes(400))).status, 413)
  assert.equal((await putFile(owner, first, a, 1, randomBytes(1000))).status, 200, 'replacing with less is fine')
  assert.equal((await putFile(owner, second, fileId(), 0, randomBytes(150))).status, 200)
})

test('live buffers: per share and per owner budgets ask for compaction; idle buffers leave memory', async () => {
  const { owner, share } = await pair()
  const shareA = await share()
  const shareB = await share()
  const chA = channel()
  const chB = channel()
  const update = () => ({ k: 'u', d: randomBytes(190 * 1024).toString('base64') })
  assert.equal((await live(owner, shareA, chA, update())).status, 200)
  assert.equal((await live(owner, shareA, chA, update())).status, 200)
  const full = await live(owner, shareA, chA, update())
  assert.equal(full.status, 413, 'the share budget')
  assert.equal(full.json.compact, true)
  assert.equal((await live(owner, shareB, chB, update())).status, 200)
  const overAccount = await live(owner, shareB, chB, update())
  assert.equal(overAccount.status, 413, 'the owner budget across shares')
  assert.ok(liveRelayUsage(owner.accountId).owner <= 600 * 1024)
  // A snapshot compacts share A: room for share B again.
  const snapshot = await live(owner, shareA, chA, { k: 's', d: randomBytes(1024).toString('base64'), upTo: full.json.seq })
  assert.equal(snapshot.status, 200)
  assert.equal((await live(owner, shareB, chB, update())).status, 200)
  // Idle: once written to disk, the buffers leave memory; they are read back when needed.
  await sleep(1500)
  evictIdleLiveForTests(Date.now() + 60 * 60_000)
  assert.equal(liveRelayUsage(owner.accountId).states, 0)
  assert.equal(liveRelayUsage(owner.accountId).loaded, 0)
  assert.ok(liveRelayUsage(owner.accountId).owner > 0, 'what is on disk still counts for the owner')
  const fetched = await call('GET', `/api/v1/sync/shares/${shareB}/live/${chB}?since=0`, { session: owner })
  assert.equal(fetched.status, 200)
  assert.equal(fetched.json.updates.length, 2)
})

test('five and more devices keep their event streams', async () => {
  const account = await register(`lim_s_${randomBytes(3).toString('hex')}`)
  const streams = []
  for (let index = 0; index < 6; index += 1) {
    streams.push(await new Promise((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port, path: '/api/v1/sync/events', method: 'GET', headers: { Authorization: `Bearer ${account.token}`, 'X-FaNotes-Account': account.accountId } }, (res) => {
        const stream = { closed: false, req }
        res.on('data', () => {})
        res.on('end', () => { stream.closed = true })
        res.on('close', () => { stream.closed = true })
        resolve(stream)
      })
      req.on('error', reject)
      req.end()
    }))
    await sleep(50)
  }
  await sleep(200)
  assert.deepEqual(streams.map((stream) => stream.closed), [false, false, false, false, false, false])
  for (const stream of streams) stream.req.destroy()
})

test('leaving a share ends the trust; a deleted recipient leaves no name in the owner\'s list', async () => {
  const { owner, friend, share, tag } = await pair()
  const id = await share()
  // Accepted once: the owner is trusted, so the next share is accepted at once.
  const next = await call('POST', '/api/v1/sync/shares', { session: owner, body: shareBody(`lim_f_${tag}`) })
  assert.equal(next.json.share.status, 'accepted')
  assert.equal((await call('DELETE', `/api/v1/sync/shares/${id}`, { session: friend })).status, 200)
  const after = await call('POST', '/api/v1/sync/shares', { session: owner, body: shareBody(`lim_f_${tag}`) })
  assert.equal(after.json.share.status, 'pending', 'after leaving, the owner needs approval again')

  const { owner: owner2, friend: friend2, share: share2 } = await pair()
  const kept = await share2()
  assert.equal(kept.length, 32)
  // What DELETE /api/v1/sync/account does for shares.
  const { removeAccountShares } = await import('./user-shares.mjs')
  await removeAccountShares(friend2.accountId)
  const list = await call('GET', '/api/v1/sync/shares', { session: owner2 })
  const entry = list.json.outgoing.find((item) => item.id === kept)
  assert.equal(entry.status, 'left')
  assert.equal(entry.recipient.username, 'Gelöschtes Konto')
})
