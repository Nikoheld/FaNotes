// One username per FaNotes account: the account's username (sync-api) proves a name on editable link shares and
// owns the public profile record of the same name, on every device of the account. Names claimed before with the
// device's profile secret keep working (no destructive rewrite). Temp directories and synthetic data only.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'account-username-'))
const shareDir = join(scratch, 'shares')
const profileDir = join(scratch, 'profiles')
mkdirSync(shareDir, { recursive: true })
mkdirSync(profileDir, { recursive: true })
process.env.FANOTES_SYNC_DIR = join(scratch, 'sync')
process.env.FANOTES_SHARE_DIR = shareDir
process.env.FANOTES_PROFILE_DIR = profileDir
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const { handleSyncRequest } = await import('./sync-api.mjs')
const { handleShareRequest, releaseShareLive } = await import('./share-api.mjs')
const { handleProfileRequest, removeAccountProfile, sweepOrphanProfiles } = await import('./profile-api.mjs')
const { setAccountDeletedHook } = await import('./sync-api.mjs')
// The site's server wires profile cleanup into account deletion exactly like this (server.mjs).
setAccountDeletedHook(async (accountId) => { await removeAccountProfile(accountId) })

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  if (await handleShareRequest(request, response, url)) return
  if (await handleProfileRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
test.after(async () => {
  releaseShareLive()
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
  rmSync(scratch, { recursive: true, force: true })
})

const b64 = (size) => randomBytes(size).toString('base64')
const call = async (method, path, body, session, headers = {}) => {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(session ? { Authorization: `Bearer ${session.token}`, 'X-FaNotes-Account': session.accountId } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = null }
  return { status: response.status, body: json }
}
const device = { name: 'Test', platform: 'linux' }
const register = async (username) => {
  const authKey = b64(32)
  const result = await call('POST', '/api/v1/sync/register', {
    username, authKey, device, credential: 'device-key',
    kdf: { algorithm: 'pbkdf2-sha256', iterations: 300_000, salt: b64(16) },
    vaultKeyWrap: { iv: b64(12), data: b64(48) },
    publicKey: b64(65), userKeyWrap: { iv: b64(12), data: b64(48) },
  })
  assert.equal(result.status, 201, JSON.stringify(result.body))
  return { authKey, session: { accountId: result.body.accountId, token: result.body.token } }
}
/** A second device of the same account: another session, same username. */
const secondDevice = async (username, authKey) => {
  const result = await call('POST', '/api/v1/sync/login', { username, authKey, device: { name: 'Zweitgerät', platform: 'linux' } })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.equal(result.body.username, username, 'the account username is the same on the other device')
  return { accountId: result.body.accountId, token: result.body.token }
}

const sha = (text) => createHash('sha256').update(text).digest('hex')
const newId = () => randomBytes(16).toString('hex')
const writeShare = (editors) => {
  const id = newId()
  writeFileSync(join(shareDir, `${id}.json`), JSON.stringify({
    schemaVersion: 1, id, mode: 'edit', kind: 'note', rootPath: 'Hotel.md', title: 'Hotel',
    notes: [{ path: 'Hotel.md', title: 'Hotel', content: 'Bonjour\n' }],
    updatedAt: '2026-11-24T11:11:54.000Z', stopped: false, editors, present: [], revision: 3, history: [],
  }))
  return id
}
const join_ = (id, body, session, token) => call('POST', `/api/v1/share/${id}/join`, { token: true, ...body }, session, token ? { 'X-FaNotes-Share-Token': token } : {})
const storedEditors = (id) => JSON.parse(readFileSync(join(shareDir, `${id}.json`), 'utf8')).editors

test('the account username proves a share name from any device of the account', async () => {
  const anna = await register('Anna.F')
  const id = writeShare([])
  const first = await join_(id, { name: 'Anna.F', viaAccount: true }, anna.session)
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.ok(first.body.token)
  assert.deepEqual(first.body.editors, [{ name: 'Anna.F', account: 'Anna.F' }])
  // Another device: a fresh session (no editor token yet) joins the same verified name.
  const other = await secondDevice('Anna.F', anna.authKey)
  const second = await join_(id, { name: 'Anna.F', viaAccount: true }, other)
  assert.equal(second.status, 200)
  assert.ok(second.body.token)
  assert.equal(storedEditors(id).filter((person) => person.name === 'Anna.F').length, 1)
  // A stranger typing the name gets nothing, with or without the other spelling.
  assert.equal((await join_(id, { name: 'Anna.F' })).status, 409)
  assert.equal((await join_(id, { name: 'anna.f' })).status, 409)
})

test('a name that is not the account username, or a bad session, is refused', async () => {
  const bob = await register('bob_notes')
  const id = writeShare([])
  assert.equal((await join_(id, { name: 'somebody_else', viaAccount: true }, bob.session)).status, 403)
  assert.equal((await join_(id, { name: 'bob_notes', viaAccount: true }, { accountId: bob.session.accountId, token: 'x'.repeat(43) })).status, 401)
  assert.equal((await join_(id, { name: 'bob_notes', viaAccount: true })).status, 401)
  // Signed out (no viaAccount): the name is an unverified device name, as before.
  const device = await join_(id, { name: 'bob_notes' })
  assert.equal(device.status, 200)
  assert.equal(storedEditors(id)[0].accountVerified, undefined)
})

test('a name verified by the old profile secret keeps working and is not taken over by an account of that name', async () => {
  // Like the production share: its owner is a profile-verified name with an editor token.
  const ownerId = 'f5'.repeat(16)
  mkdirSync(join(profileDir, 'names'), { recursive: true })
  writeFileSync(join(profileDir, 'names', 'fabio.json'), JSON.stringify({ username: 'fabio', ownerId, joinedAt: '2026-11-01T00:00:00.000Z' }))
  const ownerToken = 'a'.repeat(32)
  const id = writeShare([{ name: 'fabio', account: 'fabio', verified: true, tokens: [sha(ownerToken)] }])
  const wasStored = JSON.stringify(storedEditors(id))
  // Another person's sync account happens to be called fabio: no takeover without the token.
  const impostor = await register('fabio')
  const taken = await join_(id, { name: 'fabio', viaAccount: true }, impostor.session)
  assert.equal(taken.status, 409)
  assert.equal(JSON.stringify(storedEditors(id)), wasStored, 'refusing leaves the record untouched')
  // The real owner still proves the name with the profile secret, and with the token.
  const proof = await join_(id, { name: 'fabio', account: 'fabio', ownerId })
  assert.equal(proof.status, 200)
  const holds = await join_(id, { name: 'fabio' }, null, ownerToken)
  assert.equal(holds.status, 200)
  assert.equal(holds.body.token, ownerToken)
  // The reverse: a name verified by an account is not taken over by a profile record of the same name.
  const carol = await register('carol')
  const id2 = writeShare([])
  assert.equal((await join_(id2, { name: 'carol', viaAccount: true }, carol.session)).status, 200)
  writeFileSync(join(profileDir, 'names', 'carol.json'), JSON.stringify({ username: 'carol', ownerId: 'cc'.repeat(16), joinedAt: '2026-11-01T00:00:00.000Z' }))
  assert.equal((await join_(id2, { name: 'carol', account: 'carol', ownerId: 'cc'.repeat(16) })).status, 409)
})

test('the public profile name is the account username; any device of the account manages it', async () => {
  const dora = await register('dora')
  const ownerA = 'a1'.repeat(16)
  const ownerB = 'b2'.repeat(16)
  const claim = await call('PUT', '/api/v1/profile', { action: 'claim', username: 'dora', ownerId: ownerA, viaAccount: true }, dora.session)
  assert.equal(claim.status, 200, JSON.stringify(claim.body))
  // Wrong name for this account, no session.
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'other', ownerId: ownerA, viaAccount: true }, dora.session)).status, 403)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'dora', ownerId: ownerA, viaAccount: true })).status, 401)
  // The second device has another device secret but the same account: it publishes and unpublishes.
  const other = await secondDevice('dora', dora.authKey)
  const publish = await call('PUT', '/api/v1/profile', { action: 'publish', username: 'dora', ownerId: ownerB, viaAccount: true, noteCount: 3, dwellMs: 60000, activeDays: ['2026-11-20'] }, other)
  assert.equal(publish.status, 200, JSON.stringify(publish.body))
  assert.equal(JSON.parse(readFileSync(join(profileDir, 'names', 'dora.json'), 'utf8')).ownerId, ownerA, 'the record keeps its first owner secret')
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'unpublish', username: 'dora', ownerId: ownerB, viaAccount: true }, other)).status, 200)
  // Another account (and a bare device secret) cannot touch it.
  const erin = await register('erin')
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'publish', username: 'dora', ownerId: ownerB }, null)).status, 409)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'erin', ownerId: ownerB, viaAccount: true }, erin.session)).status, 200)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'publish', username: 'dora', ownerId: 'e3'.repeat(16), viaAccount: true, noteCount: 1 }, erin.session)).status, 403)
})

test('a profile claimed with a device secret before is linked to the account when its owner signs in', async () => {
  const ownerId = '77'.repeat(16)
  const legacy = await call('PUT', '/api/v1/profile', { action: 'claim', username: 'gustav', ownerId })
  assert.equal(legacy.status, 200)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'publish', username: 'gustav', ownerId, noteCount: 2, dwellMs: 60000, activeDays: ['2026-11-20'] })).status, 200)
  assert.equal(JSON.parse(readFileSync(join(profileDir, 'names', 'gustav.json'), 'utf8')).accountId, undefined)
  // Somebody else's account of that name cannot take a published profile without the old secret.
  const squatter = await register('gustav')
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'gustav', ownerId: '88'.repeat(16), viaAccount: true }, squatter.session)).status, 409)
  // With the old secret the claim links the record (no rewrite of its content), and the secret still works.
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'gustav', ownerId, viaAccount: true }, squatter.session)).status, 200)
  const record = JSON.parse(readFileSync(join(profileDir, 'names', 'gustav.json'), 'utf8'))
  assert.equal(record.accountId, squatter.session.accountId)
  assert.equal(record.ownerId, ownerId)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'publish', username: 'gustav', ownerId, noteCount: 2, dwellMs: 60000, activeDays: ['2026-11-20'] })).status, 200)
})

test('N1-S2: account usernames with dots and 32 characters are valid profile names', async () => {
  const long = 'Anna.Maria-Schmidt_Notes.2026-x1'
  assert.equal(long.length, 32)
  const user = await register(long)
  const ownerId = '31'.repeat(16)
  const claim = await call('PUT', '/api/v1/profile', { action: 'claim', username: long, ownerId, viaAccount: true }, user.session)
  assert.equal(claim.status, 200, JSON.stringify(claim.body))
  assert.equal(claim.body.username, long.toLowerCase())
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'a..b', ownerId })).status, 400)
})

test('N1-S2: an account wins over an unpublished device pre-claim of its username', async () => {
  const squatterOwner = '41'.repeat(16)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'hanna.k', ownerId: squatterOwner })).status, 200)
  const hanna = await register('Hanna.K')
  const ownerId = '42'.repeat(16)
  const claim = await call('PUT', '/api/v1/profile', { action: 'claim', username: 'hanna.k', ownerId, viaAccount: true }, hanna.session)
  assert.equal(claim.status, 200, JSON.stringify(claim.body))
  const record = JSON.parse(readFileSync(join(profileDir, 'names', 'hanna.k.json'), 'utf8'))
  assert.equal(record.ownerId, ownerId)
  assert.equal(record.accountId, hanna.session.accountId)
  // The squatter's secret no longer works for the name.
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'publish', username: 'hanna.k', ownerId: squatterOwner, noteCount: 1, dwellMs: 60000, activeDays: ['2026-11-20'] })).status, 409)
})

test('N1-S3: a username freed by account deletion does not inherit the old account share identity', async () => {
  const first = await register('ivo.meier')
  const id = writeShare([])
  const joined = await join_(id, { name: 'ivo.meier', viaAccount: true }, first.session)
  assert.equal(joined.status, 200)
  assert.equal(storedEditors(id)[0].accountId, first.session.accountId)
  const removed = await call('DELETE', '/api/v1/sync/account', { authKey: first.authKey }, first.session)
  assert.equal(removed.status, 204, JSON.stringify(removed.body))
  const second = await register('ivo.meier')
  assert.notEqual(second.session.accountId, first.session.accountId)
  const again = await join_(id, { name: 'ivo.meier', viaAccount: true }, second.session)
  assert.equal(again.status, 409, 'the new account is not the old accountVerified person')
  assert.equal(storedEditors(id)[0].accountId, first.session.accountId)
  // Entries stored before the id existed bind on the next matching join (no regression for live shares).
  const legacyId = writeShare([{ name: 'ivo.meier', account: 'ivo.meier', accountVerified: true }])
  assert.equal((await join_(legacyId, { name: 'ivo.meier', viaAccount: true }, second.session)).status, 200)
  assert.equal(storedEditors(legacyId)[0].accountId, second.session.accountId)
})

test('profile names without an account request behave as before', async () => {
  const ownerId = '99'.repeat(16)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'plain_user', ownerId })).status, 200)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'plain_user', ownerId: '98'.repeat(16) })).status, 409)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'publish', username: 'plain_user', ownerId: '98'.repeat(16) })).status, 409)
})

const syncDir = process.env.FANOTES_SYNC_DIR
const profileRecord = (name) => (existsSync(join(profileDir, 'names', `${name}.json`)) ? JSON.parse(readFileSync(join(profileDir, 'names', `${name}.json`), 'utf8')) : null)
const publishBody = (username, ownerId) => ({ action: 'publish', username, ownerId, viaAccount: true, noteCount: 2, dwellMs: 60000, activeDays: ['2026-11-20'] })

test('N1-SA1: deleting an account removes its public profile and frees the username claim', async () => {
  const lena = await register('lena.s')
  const ownerId = 'c1'.repeat(16)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'lena.s', ownerId, viaAccount: true }, lena.session)).status, 200)
  assert.equal((await call('PUT', '/api/v1/profile', publishBody('lena.s', ownerId), lena.session)).status, 200)
  assert.equal((await call('GET', '/api/v1/profile/lena.s')).status, 200, 'the profile is public before')
  assert.equal((await call('DELETE', '/api/v1/sync/account', { authKey: lena.authKey }, lena.session)).status, 204)
  assert.equal((await call('GET', '/api/v1/profile/lena.s')).status, 404, 'the profile is gone with the account')
  assert.equal(profileRecord('lena.s'), null)
  assert.equal(existsSync(join(profileDir, 'owners', ownerId)), false, 'the owner link goes too')
  assert.equal(existsSync(join(syncDir, 'accounts', lena.session.accountId)), false, 'held/ and the rest left with the account directory')
  // The name can be registered and claimed again by a new person.
  const again = await register('lena.s')
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'lena.s', ownerId: 'c2'.repeat(16), viaAccount: true }, again.session)).status, 200)
})

test('N1-SA1: another account profile is untouched when an account is deleted', async () => {
  const keep = await register('keep.me')
  const drop = await register('drop.me')
  for (const [who, name, owner] of [[keep, 'keep.me', 'd1'.repeat(16)], [drop, 'drop.me', 'd2'.repeat(16)]]) {
    assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: name, ownerId: owner, viaAccount: true }, who.session)).status, 200)
  }
  assert.equal((await call('DELETE', '/api/v1/sync/account', { authKey: drop.authKey }, drop.session)).status, 204)
  assert.equal(profileRecord('keep.me')?.accountId, keep.session.accountId)
  assert.equal(profileRecord('drop.me'), null)
})

test('N1-SA1: a claim left behind by an already deleted account heals', async () => {
  const ghostAccount = 'ab'.repeat(16)
  const ghostOwner = 'e1'.repeat(16)
  mkdirSync(join(profileDir, 'names'), { recursive: true })
  mkdirSync(join(profileDir, 'owners'), { recursive: true })
  const stuck = (name) => {
    writeFileSync(join(profileDir, 'names', `${name}.json`), JSON.stringify({ username: name, ownerId: ghostOwner, accountId: ghostAccount, joinedAt: '2026-11-01T00:00:00.000Z', public: true, noteCount: 1, dwellMs: 1, durationLabel: '1 min', activeDays: [] }))
    writeFileSync(join(profileDir, 'owners', ghostOwner), name)
  }
  stuck('ghost.one')
  stuck('ghost.two')
  assert.equal((await call('GET', '/api/v1/profile/ghost.one')).status, 200, 'stuck public profile (the bug)')
  // A new account of that name takes the claim over.
  const claimant = await register('ghost.one')
  const claim = await call('PUT', '/api/v1/profile', { action: 'claim', username: 'ghost.one', ownerId: 'e2'.repeat(16), viaAccount: true }, claimant.session)
  assert.equal(claim.status, 200, JSON.stringify(claim.body))
  assert.equal(profileRecord('ghost.one').accountId, claimant.session.accountId)
  assert.notEqual(profileRecord('ghost.one').public, true, 'the stale public data is not inherited')
  // The startup sweep removes the rest; a live account's profile is never swept.
  const live = await register('live.one')
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'live.one', ownerId: 'e3'.repeat(16), viaAccount: true }, live.session)).status, 200)
  assert.equal(await sweepOrphanProfiles(), 1)
  assert.equal(profileRecord('ghost.two'), null)
  assert.equal((await call('GET', '/api/v1/profile/ghost.two')).status, 404)
  assert.ok(profileRecord('live.one'))
  assert.ok(profileRecord('ghost.one'))
})

test('N1-SA3: sync and profile share one reserved-name list; existing holders of such names keep working', async () => {
  for (const name of ['owner', 'team', 'system', 'staff', 'moderator']) {
    assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: name, ownerId: '71'.repeat(16) })).status, 400, `${name} is reserved for profiles`)
  }
  for (const name of ['Login', 'Settings', 'Notes', 'viewer', 'profile']) {
    const result = await call('POST', '/api/v1/sync/register', {
      username: name, authKey: b64(32), device, credential: 'device-key',
      kdf: { algorithm: 'pbkdf2-sha256', iterations: 300_000, salt: b64(16) }, vaultKeyWrap: { iv: b64(12), data: b64(48) },
      publicKey: b64(65), userKeyWrap: { iv: b64(12), data: b64(48) },
    })
    assert.equal(result.status, 400, `${name} can no longer be registered`)
  }
  // An account that holds a now-reserved name (made before) can still sign in.
  const old = await register('vera.old')
  const accountFile = join(syncDir, 'accounts', old.session.accountId, 'account.json')
  const account = JSON.parse(readFileSync(accountFile, 'utf8'))
  mkdirSync(join(syncDir, 'usernames'), { recursive: true })
  writeFileSync(join(syncDir, 'usernames', sha('notes')), account.id)
  writeFileSync(accountFile, JSON.stringify({ ...account, username: 'Notes', usernameKey: 'notes' }))
  const login = await call('POST', '/api/v1/sync/login', { username: 'Notes', authKey: old.authKey, device })
  assert.equal(login.status, 200, JSON.stringify(login.body))
  // A profile that already exists under a name the list now reserves keeps working.
  const legacyOwner = '72'.repeat(16)
  writeFileSync(join(profileDir, 'names', 'webmaster.json'), JSON.stringify({ username: 'webmaster', ownerId: legacyOwner, joinedAt: '2026-11-01T00:00:00.000Z' }))
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'publish', username: 'webmaster', ownerId: legacyOwner, noteCount: 1, dwellMs: 60000, activeDays: ['2026-11-20'] })).status, 200)
  assert.equal((await call('GET', '/api/v1/profile/webmaster')).status, 200)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', username: 'webmaster', ownerId: '73'.repeat(16) })).status, 409)
})

test('N1-SA4: an upload that races an account deletion is refused and recreates no directory', async () => {
  const racer = await register('race.r')
  const accountId = racer.session.accountId
  const bytes = randomBytes(600)
  const fileId = randomBytes(32).toString('hex')
  const status = await new Promise((resolve, reject) => {
    const req = httpRequest(`${origin}/api/v1/sync/files/${fileId}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${racer.session.token}`, 'X-FaNotes-Account': accountId, 'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.length), 'If-Match': '0', 'X-FaNotes-Meta': b64(32), 'X-FaNotes-Sha256': sha256hex(bytes), 'X-FaNotes-Blank': '0',
      },
    }, (response) => { response.resume(); response.on('end', () => resolve(response.statusCode)) })
    req.on('error', reject)
    req.write(bytes.subarray(0, 300))
    setTimeout(async () => {
      try {
        const removed = await call('DELETE', '/api/v1/sync/account', { authKey: racer.authKey }, racer.session)
        assert.equal(removed.status, 204)
        req.end(bytes.subarray(300))
      } catch (error) { reject(error) }
    }, 150)
  })
  assert.ok(status === 401 || status === 404, `status ${status}`)
  assert.equal(existsSync(join(syncDir, 'accounts', accountId)), false, 'no orphan account directory')
})
const sha256hex = (bytes) => createHash('sha256').update(bytes).digest('hex')
