// .fanote phase 2 on the sync server: the client header, per-device capability records, the per-account migration
// state machine with its leader lease, the 426 gate for old clients, the 256 MiB file limit and what shares expose.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-fanote-migration-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
process.env.FANOTES_MIN_FREE_BYTES = '0'
process.env.FANOTES_FANOTE_MIGRATION = '1'
delete process.env.FANOTES_SYNC_MAX_FILE_BYTES
delete process.env.FANOTES_SHARE_MAX_FILE_BYTES
const { handleSyncRequest, syncLimits } = await import('./sync-api.mjs')
const { parseClientHeader, ClientHeaderError, setFanoteClockForTests, fanoteRecord } = await import('./fanote-migration.mjs')
const { reserveSpool, spoolingBytes, resetDiskGuardForTests } = await import('./disk-guard.mjs')

const serve = async (handler) => {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (await handler(request, response, url)) return
    response.writeHead(404)
    response.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server
}
const server = await serve(handleSyncRequest)
let port = server.address().port

const CAPABLE = 'desktop/2.50.0 (linux); formats=fanote1'
const TABLET = 'tablet/2.50.0 (android); formats=fanote1'
const b64 = (size) => randomBytes(size).toString('base64')
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fileId = () => randomBytes(32).toString('hex')

const call = (method, path, { session, client, headers = {}, body, raw, onRequest, targetPort = port } = {}) => new Promise((resolve, reject) => {
  const payload = raw ?? (body === undefined ? null : JSON.stringify(body))
  const req = httpRequest({
    hostname: '127.0.0.1',
    port: targetPort,
    path: `/api/v1/sync${path}`,
    method,
    headers: {
      ...(session ? { Authorization: `Bearer ${session.token}`, 'X-FaNotes-Account': session.accountId } : {}),
      ...(client ? { 'X-FaNotes-Client': client } : {}),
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
  if (onRequest) {
    onRequest(req)
    return
  }
  if (payload) req.write(payload)
  req.end()
})

const kdf = () => ({ algorithm: 'pbkdf2-sha256', iterations: 300_000, salt: b64(16) })
let accounts = 0
/** A new account with one device; `client` is the header of that first device (null: an old app). */
const signUp = async (client = CAPABLE, extra = {}) => {
  accounts += 1
  const username = `mig${accounts}x${randomBytes(3).toString('hex')}`
  const authKey = b64(32)
  const result = await call('POST', '/register', {
    client,
    body: { username, authKey, kdf: kdf(), vaultKeyWrap: { iv: b64(12), data: b64(48) }, device: { name: 'Laptop', platform: 'linux' }, publicKey: b64(65), userKeyWrap: { iv: b64(12), data: b64(48) }, ...extra },
  })
  assert.equal(result.status, 201, JSON.stringify(result.json))
  return { username, authKey, session: { accountId: result.json.accountId, token: result.json.token, deviceId: result.json.deviceId } }
}
/** A second device of the same account. */
const signIn = async (account, client, name = 'Tablet') => {
  const result = await call('POST', '/login', { client, body: { username: account.username, authKey: account.authKey, device: { name, platform: 'android' } } })
  assert.equal(result.status, 200, JSON.stringify(result.json))
  return { accountId: result.json.accountId, token: result.json.token, deviceId: result.json.deviceId }
}

const accountFile = (accountId) => join(dataDirectory, 'accounts', accountId, 'account.json')
const readAccount = (accountId) => JSON.parse(readFileSync(accountFile(accountId), 'utf8'))
const writeAccount = (account) => writeFileSync(accountFile(account.id), `${JSON.stringify(account, null, 2)}\n`)

const put = (session, id, bytes, base, client = CAPABLE) => call('PUT', `/files/${id}`, {
  session,
  client,
  raw: bytes,
  headers: { 'Content-Type': 'application/octet-stream', 'If-Match': String(base), 'X-FaNotes-Meta': b64(32), 'X-FaNotes-Sha256': sha(bytes) },
})
const fanote = (session, client = CAPABLE) => call('GET', '/formats/fanote', { session, client })
const step = (session, action, client = CAPABLE, body = {}) => call('POST', `/formats/fanote/${action}`, { session, client, body })

let now = Date.now()
setFanoteClockForTests(() => now)

test.after(() => {
  setFanoteClockForTests(null)
  server.close()
  rmSync(dataDirectory, { recursive: true, force: true })
})

// ── The header ──────────────────────────────────────────────────────────────

test('X-FaNotes-Client: valid forms parse, an absent header is an old client', () => {
  assert.equal(parseClientHeader(undefined), null)
  assert.deepEqual(parseClientHeader('desktop/2.50.0 (linux); formats=fanote1'), { product: 'desktop', version: '2.50.0', platform: 'linux', formats: ['fanote1'] })
  assert.deepEqual(parseClientHeader('tablet/2.50.0-beta.2 (android);formats=fanote1,zz2,fanote1'), { product: 'tablet', version: '2.50.0-beta.2', platform: 'android', formats: ['fanote1', 'zz2'] })
  assert.deepEqual(parseClientHeader('kantiplus/1.4 (android)'), { product: 'kantiplus', version: '1.4', platform: 'android', formats: [] })
  assert.deepEqual(parseClientHeader('kanti-web/3.0.0+build.7 (web); formats=fanote1; channel=beta'), { product: 'kanti-web', version: '3.0.0+build.7', platform: 'web', formats: ['fanote1'] }, 'an unknown parameter is ignored')
  assert.equal(parseClientHeader('web/2.50.0 (web); formats=fanote1').product, 'web')
  assert.equal(parseClientHeader('android/2.50.0 (android); formats=fanote1').product, 'android')
})

test('X-FaNotes-Client: anything else is refused, so no free text (names, e-mails) can be stored', () => {
  const bad = [
    '',
    'desktop',
    'desktop/2.50.0',
    'desktop/2.50.0 linux; formats=fanote1',
    'notepad/2.50.0 (linux); formats=fanote1',
    'desktop/v2 (linux); formats=fanote1',
    'desktop/2.50.0 (fabios-laptop); formats=fanote1',
    'desktop/2.50.0 (linux); formats=FANOTE1',
    'desktop/2.50.0 (linux); formats=fanote1; formats=fanote1',
    'desktop/2.50.0 (linux); user=fabio@example.com',
    'desktop/2.50.0 (linux); formats=',
    'desktop/2.50.0 (linux); formats=a,b,c,d,e,f,g,h,i',
    `desktop/2.50.0 (linux); formats=fanote1; x=${'a'.repeat(250)}`,
    'desktop/2.50.0 (linux); formats=fanöte1',
    'desktop/2.50.0 (linux) ; formats=fanote1',
    'Desktop/2.50.0 (linux); formats=fanote1',
  ]
  for (const value of bad) assert.throws(() => parseClientHeader(value), ClientHeaderError, value)
  assert.throws(() => parseClientHeader(['desktop/2.50.0 (linux)', 'web/1.0.0 (web)']), ClientHeaderError)
})

test('a malformed header is a 400 with reason client-header; old clients without it are unchanged', async () => {
  const old = await signUp(null)
  const refused = await call('GET', '/account', { session: old.session, client: 'desktop/2.50.0 (linux); user=me@example.com' })
  assert.equal(refused.status, 400)
  assert.equal(refused.json.reason, 'client-header')
  const account = await call('GET', '/account', { session: old.session })
  assert.equal(account.status, 200)
  assert.equal(account.json.devices[0].client, undefined, 'no record for a client that never sent the header')
  assert.equal(account.json.formats.fanote.state, 'none')
  assert.equal(account.json.formats.fanote.gate, false)
  const id = fileId()
  const stored = await put(old.session, id, randomBytes(200), 0, null)
  assert.equal(stored.status, 200)
  assert.equal((await call('GET', `/files/${id}`, { session: old.session })).status, 200)
  assert.equal((await call('GET', '/changes?since=0', { session: old.session })).status, 200)
})

test('CORS lets the web app and the desktop renderer send X-FaNotes-Client', async () => {
  const preflight = await call('OPTIONS', '/account', { headers: { Origin: 'null', 'Access-Control-Request-Headers': 'x-fanotes-client' } })
  assert.equal(preflight.status, 204)
  assert.match(preflight.headers['access-control-allow-headers'], /X-FaNotes-Client/u)
  assert.match(preflight.headers['access-control-expose-headers'], /X-FaNotes-Rejected/u)
})

// ── Device records ──────────────────────────────────────────────────────────

test('the device record follows the header and is written only when it changes', async () => {
  const owner = await signUp(CAPABLE)
  let record = readAccount(owner.session.accountId).devices[owner.session.deviceId].client
  assert.deepEqual({ ...record, seenAt: undefined }, { product: 'desktop', version: '2.50.0', platform: 'linux', formats: ['fanote1'], seenAt: undefined })
  const firstSeen = record.seenAt
  const before = readFileSync(accountFile(owner.session.accountId), 'utf8')
  for (let index = 0; index < 3; index += 1) assert.equal((await call('GET', '/changes?since=0', { session: owner.session, client: CAPABLE })).status, 200)
  assert.equal(readFileSync(accountFile(owner.session.accountId), 'utf8'), before, 'the same header writes nothing')
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal((await call('GET', '/account', { session: owner.session, client: 'desktop/2.51.0 (linux); formats=fanote1' })).status, 200)
  record = readAccount(owner.session.accountId).devices[owner.session.deviceId].client
  assert.equal(record.version, '2.51.0')
  assert.notEqual(record.seenAt, firstSeen)
  const account = await call('GET', '/account', { session: owner.session })
  assert.equal(account.json.devices[0].client.version, '2.51.0', 'GET /account returns the record')
  assert.equal(account.json.devices[0].current, true)
  // A request without the header (an older copy of the app on the same session) does not erase the record.
  assert.equal(readAccount(owner.session.accountId).devices[owner.session.deviceId].client.version, '2.51.0')
})

// ── Limits ──────────────────────────────────────────────────────────────────

test('GET /limits needs no sign-in and says 1 GiB per file', async () => {
  const limits = await call('GET', '/limits')
  assert.equal(limits.status, 200)
  assert.equal(limits.json.maxFileBytes, 1024 * 1024 * 1024)
  assert.equal(limits.json.encryptionOverheadBytes, 28)
  assert.equal(limits.json.shareMaxFileBytes, 256 * 1024 * 1024)
  assert.equal(limits.json.quotaBytes, 15 * 1024 * 1024 * 1024)
  assert.equal(syncLimits.maxBlobBytes, 1024 * 1024 * 1024)
  const owner = await signUp()
  const account = await call('GET', '/account', { session: owner.session })
  assert.equal(account.json.usage.maxFileBytes, 1024 * 1024 * 1024)
})

test('FANOTES_SYNC_MAX_FILE_BYTES still overrides the limit', () => {
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', "const { syncLimits } = await import('./sync-api.mjs'); process.stdout.write(String(syncLimits.maxBlobBytes))"], {
    cwd: new URL('.', import.meta.url),
    env: { ...process.env, FANOTES_SYNC_MAX_FILE_BYTES: String(100 * 1024 * 1024) },
  }).toString()
  assert.equal(output, String(100 * 1024 * 1024))
})

test('a 256 MiB upload streams to disk; one byte over the 1 GiB limit is refused before the body', async () => {
  const owner = await signUp()
  const size = 256 * 1024 * 1024
  const chunk = randomBytes(1024 * 1024)
  const hash = createHash('sha256')
  for (let index = 0; index < size / chunk.length; index += 1) hash.update(chunk)
  const digest = hash.digest('hex')
  const id = fileId()
  let peak = 0
  const baseline = process.memoryUsage().arrayBuffers
  const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage().arrayBuffers - baseline) }, 5)
  const stored = await call('PUT', `/files/${id}`, {
    session: owner.session,
    client: CAPABLE,
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size), 'If-Match': '0', 'X-FaNotes-Meta': b64(32), 'X-FaNotes-Sha256': digest },
    onRequest: async (req) => {
      for (let index = 0; index < size / chunk.length; index += 1) {
        if (!req.write(chunk)) await new Promise((resolve) => req.once('drain', resolve))
      }
      req.end()
    },
  })
  clearInterval(sampler)
  assert.equal(stored.status, 200, JSON.stringify(stored.json))
  assert.ok(peak < 96 * 1024 * 1024, `the body must not be buffered (peak ${peak} bytes)`)
  assert.equal(spoolingBytes(), 0, 'the spool reservation is released')
  const head = await call('HEAD', `/files/${id}`, { session: owner.session, client: CAPABLE })
  assert.equal(Number(head.headers['content-length']), size)

  const limit = 1024 * 1024 * 1024
  const tooBig = await call('PUT', `/files/${fileId()}`, {
    session: owner.session,
    client: CAPABLE,
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(limit + 1), 'If-Match': '0', 'X-FaNotes-Meta': b64(32), 'X-FaNotes-Sha256': digest },
    onRequest: (req) => { req.on('error', () => {}); req.flushHeaders() },
  })
  assert.equal(tooBig.status, 413)
  const resumable = await call('POST', `/files/${fileId()}/uploads`, {
    session: owner.session,
    client: CAPABLE,
    body: { size: limit + 1 },
    headers: { 'X-FaNotes-Meta': b64(32), 'X-FaNotes-Sha256': digest, 'If-Match': '0' },
  })
  assert.equal(resumable.status, 413)
})

test('upload spools reserve disk space together and leave a floor of the reserve', async (t) => {
  const free = Number(statfsSync(dataDirectory).bavail) * Number(statfsSync(dataDirectory).bsize)
  const GiB = 1024 * 1024 * 1024
  if (free < 4 * GiB) {
    t.skip('needs 4 GiB free on the test disk')
    return
  }
  process.env.FANOTES_MIN_FREE_BYTES = String(4 * GiB)
  resetDiskGuardForTests()
  try {
    // The floor is the smaller of half the reserve (2 GiB) and 1 GiB.
    const first = await reserveSpool(dataDirectory, free - 3 * GiB)
    assert.ok(first)
    const second = await reserveSpool(dataDirectory, GiB)
    assert.ok(second, '2 GiB left, 1 GiB spooled: the floor of 1 GiB stays')
    assert.equal(await reserveSpool(dataDirectory, GiB * 1.5), null, 'a third spool would cut into the floor')
    second()
    second()
    assert.equal(spoolingBytes(), free - 3 * GiB, 'release is idempotent')
    first()
    assert.equal(spoolingBytes(), 0)
    assert.equal(await reserveSpool(dataDirectory, free + GiB), null, 'more than the disk holds is refused')
  } finally {
    process.env.FANOTES_MIN_FREE_BYTES = '0'
    resetDiskGuardForTests()
  }
})

// ── Readiness, lease, gate ──────────────────────────────────────────────────

test('readiness: every device with a live session must report fanote1', async () => {
  const owner = await signUp(CAPABLE)
  const old = await signIn(owner, null, 'Altes Tablet')
  let state = await fanote(owner.session)
  assert.equal(state.status, 200)
  assert.equal(state.json.state, 'none')
  assert.equal(state.json.ready, false)
  assert.deepEqual(state.json.blocking.map((device) => [device.deviceId, device.name, device.reason]), [[old.deviceId, 'Altes Tablet', 'no-client-header']])
  assert.equal(state.json.devices.length, 2)

  const refused = await step(owner.session, 'claim')
  assert.equal(refused.status, 409)
  assert.equal(refused.json.reason, 'not-ready')
  assert.equal(refused.json.blocking[0].deviceId, old.deviceId)

  // The same device reports a version without fanote1: still blocking, with its version.
  assert.equal((await call('GET', '/account', { session: old, client: 'tablet/2.40.0 (android)' })).status, 200)
  state = await fanote(owner.session)
  assert.deepEqual(state.json.blocking.map((device) => [device.reason, device.version]), [['no-fanote1', '2.40.0']])

  // A session that expired (or a device last seen longer ago than the live window) does not count.
  const stored = readAccount(owner.session.accountId)
  for (const session of Object.values(stored.sessions)) if (session.deviceId === old.deviceId) session.expiresAt = new Date(now - 1000).toISOString()
  writeAccount(stored)
  state = await fanote(owner.session)
  assert.deepEqual(state.json.blocking, [])
  assert.equal(state.json.ready, true)
  assert.equal(state.json.devices.find((device) => device.deviceId === old.deviceId).live, false)

  const restored = readAccount(owner.session.accountId)
  for (const session of Object.values(restored.sessions)) if (session.deviceId === old.deviceId) session.expiresAt = new Date(now + 86_400_000).toISOString()
  restored.devices[old.deviceId].lastSeenAt = new Date(now - 91 * 86_400_000).toISOString()
  for (const session of Object.values(restored.sessions)) if (session.deviceId === old.deviceId) session.lastSeenAt = restored.devices[old.deviceId].lastSeenAt
  writeAccount(restored)
  assert.equal((await fanote(owner.session)).json.ready, true, 'seen 91 days ago is not live')
})

test('only a capable request may change the state, and the server switch gates the forward steps', async () => {
  const owner = await signUp(CAPABLE)
  const legacy = await step(owner.session, 'request', null)
  assert.equal(legacy.status, 409)
  assert.equal(legacy.json.reason, 'not-capable')
  process.env.FANOTES_FANOTE_MIGRATION = '0'
  try {
    const disabled = await step(owner.session, 'claim')
    assert.equal(disabled.status, 409)
    assert.equal(disabled.json.reason, 'disabled')
    assert.equal(disabled.json.fanote.enabled, false)
    assert.equal((await step(owner.session, 'request')).json.reason, 'disabled')
    assert.equal((await step(owner.session, 'abort')).status, 200, 'abort and revert stay possible')
  } finally {
    process.env.FANOTES_FANOTE_MIGRATION = '1'
  }
})

test('the full flow: request, claim, gate, lease, handover, progress, done', async () => {
  const owner = await signUp(CAPABLE)
  const tablet = await signIn(owner, TABLET)
  const id = fileId()
  const first = await put(owner.session, id, randomBytes(300), 0, null)
  assert.equal(first.status, 200, 'an old client syncs while the state is none')

  const requested = await step(owner.session, 'request')
  assert.equal(requested.status, 200)
  assert.equal(requested.json.state, 'pending')
  assert.equal(requested.json.gate, false)
  assert.equal((await step(owner.session, 'request')).json.state, 'pending', 'idempotent')
  assert.equal((await put(owner.session, id, randomBytes(300), first.json.revision, null)).status, 200, 'pending does not gate yet')

  const claimed = await step(owner.session, 'claim')
  assert.equal(claimed.status, 200, JSON.stringify(claimed.json))
  assert.equal(claimed.json.state, 'leader-leased')
  assert.equal(claimed.json.youAreLeader, true)
  assert.equal(claimed.json.leader.deviceId, owner.session.deviceId)
  assert.equal(claimed.json.gate, true)
  assert.equal(claimed.json.leaseUntil, new Date(now + 15 * 60 * 1000).toISOString())
  assert.match(claimed.json.migrationId, /^[a-f0-9]{32}$/u)
  const epoch = claimed.json.epoch

  // Old clients: file sync is refused, account and sign-in still work.
  for (const [method, path] of [['GET', '/changes?since=0'], ['GET', `/files/${id}`], ['HEAD', `/files/${id}`], ['GET', `/files/${id}/revisions`]]) {
    const gated = await call(method, path, { session: owner.session, headers: { 'Accept-Language': 'de' } })
    assert.equal(gated.status, 426, `${method} ${path}`)
    assert.equal(gated.headers['x-fanotes-rejected'], 'format')
    if (method !== 'HEAD') {
      assert.equal(gated.json.reason, 'format')
      assert.equal(gated.json.required, 'fanote1')
      assert.match(gated.json.error, /aktualisieren/u)
    }
  }
  const english = await call('GET', '/changes?since=0', { session: owner.session, headers: { 'Accept-Language': 'en' } })
  assert.equal(english.json.error, 'This account uses the new note format. Please update FaNotes to keep syncing.')
  const oldPut = await put(owner.session, id, randomBytes(300), 2, null)
  assert.equal(oldPut.status, 426)
  const oldDelete = await call('DELETE', `/files/${id}`, { session: owner.session, headers: { 'If-Match': '2', 'X-FaNotes-Delete': '1' } })
  assert.equal(oldDelete.status, 426)
  assert.equal((await call('GET', '/account', { session: owner.session })).status, 200)
  const oldLogin = await call('POST', '/login', { body: { username: owner.username, authKey: owner.authKey, device: { name: 'Neu', platform: 'linux' } } })
  assert.equal(oldLogin.status, 200, 'an old app can still sign in and show the account')
  const oldSession = { accountId: oldLogin.json.accountId, token: oldLogin.json.token }
  assert.equal((await call('GET', '/changes?since=0', { session: oldSession })).status, 426)
  assert.equal((await call('DELETE', `/devices/${oldLogin.json.deviceId}`, { session: owner.session, client: CAPABLE })).status, 204)
  // Capable clients keep syncing.
  assert.equal((await call('GET', '/changes?since=0', { session: tablet, client: TABLET })).status, 200)
  const latest = (await call('GET', `/files/${id}`, { session: tablet, client: TABLET }))
  assert.equal(latest.status, 200)

  // The lease belongs to the leader.
  const held = await step(tablet, 'claim', TABLET)
  assert.equal(held.status, 409)
  assert.equal(held.json.reason, 'lease-held')
  assert.equal(held.json.fanote.leader.deviceId, owner.session.deviceId)
  assert.equal((await step(tablet, 'heartbeat', TABLET)).json.reason, 'not-leader')
  assert.equal((await step(tablet, 'progress', TABLET, { done: 1, total: 2 })).json.reason, 'not-leader')
  assert.equal((await step(tablet, 'abort', TABLET)).json.reason, 'lease-held')
  assert.equal((await step(tablet, 'done', TABLET)).json.reason, 'not-leader')

  now += 60_000
  const renewed = await step(owner.session, 'claim')
  assert.equal(renewed.status, 200)
  assert.equal(renewed.json.epoch, epoch, 'claiming again is a renewal')
  assert.equal(renewed.json.leaseUntil, new Date(now + 15 * 60 * 1000).toISOString())
  assert.equal((await step(owner.session, 'progress', CAPABLE, { done: 3, total: 2 })).json.reason, 'progress')
  const converting = await step(owner.session, 'progress', CAPABLE, { done: 50, total: 120 })
  assert.equal(converting.json.state, 'converting')
  assert.deepEqual({ ...converting.json.progress, updatedAt: undefined }, { done: 50, total: 120, updatedAt: undefined })
  assert.ok(converting.json.convertingAt)
  assert.equal((await step(owner.session, 'abort')).json.reason, 'use-revert', 'abort is too late once notes were converted')

  // The leader goes away: after the lease the tablet takes over and continues.
  now += 15 * 60 * 1000 + 1
  assert.equal((await fanote(tablet, TABLET)).json.leaseActive, false)
  const handover = await step(tablet, 'claim', TABLET)
  assert.equal(handover.status, 200)
  assert.equal(handover.json.state, 'converting')
  assert.equal(handover.json.leader.deviceId, tablet.deviceId)
  assert.equal(handover.json.epoch, epoch + 1)
  assert.equal(handover.json.migrationId, claimed.json.migrationId, 'the same migration continues')
  const stale = await step(owner.session, 'heartbeat')
  assert.equal(stale.status, 409)
  assert.equal(stale.json.reason, 'not-leader', 'the old leader learns it lost the lease')
  assert.equal((await step(tablet, 'heartbeat', TABLET)).status, 200)

  const done = await step(tablet, 'done', TABLET)
  assert.equal(done.status, 200)
  assert.equal(done.json.state, 'converted')
  assert.equal(done.json.leader, null)
  assert.ok(done.json.finishedAt)
  assert.equal((await step(tablet, 'done', TABLET)).status, 200, 'done twice is fine')
  assert.equal((await step(owner.session, 'claim')).json.state, 'converted', 'claim after the end changes nothing')
  assert.equal((await call('GET', '/changes?since=0', { session: owner.session })).status, 426, 'converted stays gated for old clients')
  assert.equal((await put(tablet, fileId(), randomBytes(100), 0, TABLET)).status, 200)

  const history = fanoteRecord(readAccount(owner.session.accountId)).history.map((entry) => `${entry.from}>${entry.to}`)
  assert.deepEqual(history, ['none>pending', 'pending>leader-leased', 'leader-leased>converting', 'converting>converted'])
})

test('revert: converted goes to reverting (still gated) and back to none (old clients sync again)', async () => {
  const owner = await signUp(CAPABLE)
  const tablet = await signIn(owner, TABLET)
  assert.equal((await step(owner.session, 'claim')).json.state, 'leader-leased')
  assert.equal((await step(owner.session, 'done')).json.state, 'converted')
  const reverting = await step(tablet, 'revert', TABLET)
  assert.equal(reverting.status, 200)
  assert.equal(reverting.json.state, 'reverting')
  assert.equal(reverting.json.leader.deviceId, tablet.deviceId)
  assert.equal(reverting.json.gate, true)
  assert.equal((await call('GET', '/changes?since=0', { session: owner.session })).status, 426)
  assert.equal((await step(owner.session, 'revert')).json.reason, 'lease-held')
  assert.equal((await step(owner.session, 'abort')).json.reason, 'reverting')
  process.env.FANOTES_FANOTE_MIGRATION = '0'
  try {
    assert.equal((await step(tablet, 'progress', TABLET, { done: 1, total: 5 })).json.state, 'reverting', 'a revert keeps going with the switch off')
    const back = await step(tablet, 'done', TABLET)
    assert.equal(back.json.state, 'none')
    assert.ok(back.json.revertedAt)
    assert.equal((await step(tablet, 'done', TABLET)).status, 200, 'done twice is fine')
  } finally {
    process.env.FANOTES_FANOTE_MIGRATION = '1'
  }
  assert.equal((await call('GET', '/changes?since=0', { session: owner.session })).status, 200)
  assert.equal((await put(owner.session, fileId(), randomBytes(100), 0, null)).status, 200)
})

test('a revert lease expires and hands over like a conversion lease', async () => {
  const owner = await signUp(CAPABLE)
  const tablet = await signIn(owner, TABLET)
  await step(owner.session, 'claim')
  await step(owner.session, 'progress', CAPABLE, { done: 0, total: 3 })
  assert.equal((await step(tablet, 'revert', TABLET)).json.reason, 'lease-held', 'a live conversion is not reverted by another device')
  now += 16 * 60 * 1000
  assert.equal((await step(tablet, 'revert', TABLET)).json.state, 'reverting', 'after the lease ran out it may')
  now += 16 * 60 * 1000
  const taken = await step(owner.session, 'revert')
  assert.equal(taken.json.state, 'reverting')
  assert.equal(taken.json.leader.deviceId, owner.session.deviceId)
  assert.equal((await step(owner.session, 'done')).json.state, 'none')
})

test('release and abort before any note was converted open the gate again', async () => {
  const owner = await signUp(CAPABLE)
  await step(owner.session, 'claim')
  const released = await step(owner.session, 'release')
  assert.equal(released.json.state, 'pending')
  assert.equal(released.json.leader, null)
  assert.equal(released.json.gate, false)
  assert.equal((await step(owner.session, 'release')).status, 200, 'releasing twice is fine')
  assert.equal((await step(owner.session, 'heartbeat')).json.reason, 'no-lease')
  assert.equal((await step(owner.session, 'claim')).json.state, 'leader-leased')
  const aborted = await step(owner.session, 'abort')
  assert.equal(aborted.json.state, 'none')
  assert.equal((await step(owner.session, 'abort')).status, 200, 'abort twice is fine')
  assert.equal((await call('GET', '/changes?since=0', { session: owner.session })).status, 200)
  // A converting lease released by its leader keeps the state; any capable device may claim it at once.
  const tablet = await signIn(owner, TABLET)
  await step(owner.session, 'claim')
  await step(owner.session, 'progress', CAPABLE, { done: 1, total: 4 })
  assert.equal((await step(owner.session, 'release')).json.state, 'converting')
  const next = await step(tablet, 'claim', TABLET)
  assert.equal(next.json.leader.deviceId, tablet.deviceId)
})

test('removing or signing out the leader device drops its lease at once', async () => {
  const owner = await signUp(CAPABLE)
  const tablet = await signIn(owner, TABLET)
  await step(tablet, 'claim', TABLET)
  await step(tablet, 'progress', TABLET, { done: 1, total: 9 })
  assert.equal((await call('DELETE', `/devices/${tablet.deviceId}`, { session: owner.session, client: CAPABLE })).status, 204)
  const after = await fanote(owner.session)
  assert.equal(after.json.state, 'converting')
  assert.equal(after.json.leader, null)
  assert.equal((await step(owner.session, 'claim')).json.leader.deviceId, owner.session.deviceId)

  const second = await signUp(CAPABLE)
  const laptop = await signIn(second, CAPABLE, 'Laptop 2')
  await step(laptop, 'claim')
  assert.equal((await call('POST', '/logout', { session: laptop, client: CAPABLE })).status, 204)
  const left = await fanote(second.session)
  assert.equal(left.json.state, 'pending', 'a bare lease of a signed-out leader goes back to pending')
})

test('the state survives a restart (a fresh module instance reads account.json)', async () => {
  const owner = await signUp(CAPABLE)
  await step(owner.session, 'claim')
  await step(owner.session, 'progress', CAPABLE, { done: 7, total: 10 })
  const onDisk = readAccount(owner.session.accountId)
  assert.equal(onDisk.formats.fanote.state, 'converting')
  assert.equal(onDisk.formats.fanote.leader, owner.session.deviceId)
  const fresh = await import(`./sync-api.mjs?restart=${Date.now()}`)
  const restarted = await serve(fresh.handleSyncRequest)
  try {
    const targetPort = restarted.address().port
    const state = await call('GET', '/formats/fanote', { session: owner.session, client: CAPABLE, targetPort })
    assert.equal(state.json.state, 'converting')
    assert.deepEqual([state.json.progress.done, state.json.progress.total], [7, 10])
    assert.equal(state.json.youAreLeader, true)
    assert.equal((await call('GET', '/changes?since=0', { session: owner.session, targetPort })).status, 426)
  } finally {
    restarted.close()
  }
})

test('the change feed names the state beside the file list, on every page and after every step', async () => {
  const owner = await signUp(CAPABLE)
  const feed = async (since = 0) => (await call('GET', `/changes?since=${since}`, { session: owner.session, client: CAPABLE })).json
  const seen = async () => { const { fanote: { state, epoch } } = await feed(); return [state, epoch] }
  const told = async () => { const { json } = await fanote(owner.session); return [json.state, json.epoch] }
  assert.deepEqual((await feed()).fanote, { state: 'none', epoch: 0 })
  assert.equal((await feed(999)).fanote.state, 'none', 'also when nothing is new')
  for (const [action, body, state] of [['claim', {}, 'leader-leased'], ['progress', { done: 1, total: 1 }, 'converting'], ['done', {}, 'converted'], ['revert', {}, 'reverting'], ['done', {}, 'none']]) {
    assert.equal((await step(owner.session, action, CAPABLE, body)).status, 200, action)
    assert.equal((await seen())[0], state)
    assert.deepEqual(await seen(), await told())
  }
})

test('the other devices hear about a new state on their event stream', async () => {
  const owner = await signUp(CAPABLE)
  const tablet = await signIn(owner, TABLET)
  const events = []
  const stream = await new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path: '/api/v1/sync/events', method: 'GET', headers: { Authorization: `Bearer ${tablet.token}`, 'X-FaNotes-Account': tablet.accountId, 'X-FaNotes-Client': TABLET } }, (res) => {
      res.setEncoding('utf8')
      res.on('data', (chunk) => events.push(chunk))
      resolve(req)
    })
    req.on('error', (error) => { if (error.code !== 'ECONNRESET') reject(error) })
    req.end()
  })
  try {
    await step(owner.session, 'claim')
    const deadline = Date.now() + 2000
    while (!events.join('').includes('event: formats') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
    const text = events.join('')
    assert.match(text, /event: formats\ndata: \{"fanote":\{"state":"leader-leased"/u)
  } finally {
    stream.destroy()
  }
})

// ── Shares ──────────────────────────────────────────────────────────────────

test('shares expose both accounts\' state and send the legacy family until both converted', async () => {
  const alice = await signUp(CAPABLE)
  const bob = await signUp(CAPABLE)
  const lookup = await call('POST', '/users/lookup', { session: alice.session, client: CAPABLE, body: { username: bob.username } })
  assert.equal(lookup.status, 200)
  assert.deepEqual(lookup.json.formats, { fanote: 'none' })
  const wrap = () => ({ epk: b64(65), iv: b64(12), data: b64(48) })
  const created = await call('POST', '/shares', { session: alice.session, client: CAPABLE, body: { recipient: bob.username, kind: 'note', permission: 'edit', keyWrap: wrap(), ownerKeyWrap: wrap(), nameEnc: { iv: b64(12), data: b64(40) } } })
  assert.equal(created.status, 201, JSON.stringify(created.json))
  assert.deepEqual(created.json.share.formats, { fanote: { owner: 'none', recipient: 'none', wire: 'legacy' } })

  await step(alice.session, 'claim')
  await step(alice.session, 'done')
  let list = await call('GET', '/shares', { session: alice.session, client: CAPABLE })
  assert.deepEqual(list.json.outgoing[0].formats, { fanote: { owner: 'converted', recipient: 'none', wire: 'legacy' } })
  assert.equal((await call('POST', '/users/lookup', { session: alice.session, client: CAPABLE, body: { username: bob.username } })).json.formats.fanote, 'none')

  await step(bob.session, 'claim')
  list = await call('GET', '/shares', { session: bob.session, client: CAPABLE })
  assert.deepEqual(list.json.incoming[0].formats, { fanote: { owner: 'converted', recipient: 'leader-leased', wire: 'legacy' } }, 'converting is not converted')
  await step(bob.session, 'done')
  list = await call('GET', '/shares', { session: alice.session, client: CAPABLE })
  assert.equal(list.json.outgoing[0].formats.fanote.wire, 'fanote')
  assert.equal((await call('POST', '/users/lookup', { session: alice.session, client: CAPABLE, body: { username: bob.username } })).json.formats.fanote, 'converted')
  // Shares are not gated: an old app of a converted account still lists them.
  assert.equal((await call('GET', '/shares', { session: bob.session })).status, 200)
})

test('a shared file streams back intact', async () => {
  const alice = await signUp(CAPABLE)
  const bob = await signUp(CAPABLE)
  const wrap = () => ({ epk: b64(65), iv: b64(12), data: b64(48) })
  const created = await call('POST', '/shares', { session: alice.session, client: CAPABLE, body: { recipient: bob.username, kind: 'note', permission: 'read', keyWrap: wrap(), ownerKeyWrap: wrap(), nameEnc: { iv: b64(12), data: b64(40) } } })
  const shareId = created.json.share.id
  const id = fileId()
  const bytes = randomBytes(3 * 1024 * 1024 + 17)
  const stored = await call('PUT', `/shares/${shareId}/files/${id}`, { session: alice.session, client: CAPABLE, raw: bytes, headers: { 'Content-Type': 'application/octet-stream', 'If-Match': '0', 'X-FaNotes-Meta': b64(32), 'X-FaNotes-Sha256': sha(bytes) } })
  assert.equal(stored.status, 200, JSON.stringify(stored.json))
  assert.equal(spoolingBytes(), 0)
  const fetched = await call('GET', `/shares/${shareId}/files/${id}`, { session: alice.session, client: CAPABLE })
  assert.equal(fetched.status, 200)
  assert.equal(Number(fetched.headers['content-length']), bytes.length)
  assert.equal(sha(fetched.body), sha(bytes))
})
