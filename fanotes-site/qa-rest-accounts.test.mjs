// QA round 2026-12-02 (server, batch "rest"): E-2 school address limits, E-6 e-mail enumeration, E-15 look-alike names,
// E-23 profile squatting. Temp directories and synthetic data only.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'qa-rest-accounts-'))
mkdirSync(join(scratch, 'profiles'), { recursive: true })
process.env.FANOTES_SYNC_DIR = join(scratch, 'sync')
process.env.FANOTES_PROFILE_DIR = join(scratch, 'profiles')
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
const { handleSyncRequest } = await import('./sync-api.mjs')
const { handleProfileRequest } = await import('./profile-api.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  if (await handleProfileRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
test.after(async () => {
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
  rmSync(scratch, { recursive: true, force: true })
})

const b64 = (size) => randomBytes(size).toString('base64')
const call = async (method, path, body, { ip = '203.0.113.1', session } = {}) => {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Real-IP': ip,
      ...(session ? { Authorization: `Bearer ${session.token}`, 'X-FaNotes-Account': session.accountId } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = null }
  return { status: response.status, body: json }
}
const device = { name: 'Test', platform: 'linux' }
const registerBody = (username, extra = {}) => ({
  username, authKey: b64(32), device, credential: 'device-key',
  kdf: { algorithm: 'pbkdf2-sha256', iterations: 300_000, salt: b64(16) },
  vaultKeyWrap: { iv: b64(12), data: b64(48) },
  publicKey: b64(65), userKeyWrap: { iv: b64(12), data: b64(48) },
  ...extra,
})
const register = async (username, ip) => {
  const payload = registerBody(username)
  const result = await call('POST', '/api/v1/sync/register', payload, { ip })
  assert.equal(result.status, 201, JSON.stringify(result.body))
  return { authKey: payload.authKey, session: { accountId: result.body.accountId, token: result.body.token } }
}

test('E-2: a class of 35 students can register and sign in from one school address', async () => {
  const school = '198.51.100.7'
  const students = []
  for (let index = 0; index < 35; index += 1) students.push({ name: `student${index}`, ...await register(`student${index}`, school) })
  for (const student of students) {
    const pre = await call('POST', '/api/v1/sync/prelogin', { username: student.name }, { ip: school })
    assert.equal(pre.status, 200, `prelogin ${student.name}`)
    const login = await call('POST', '/api/v1/sync/login', { username: student.name, authKey: student.authKey, device }, { ip: school })
    assert.equal(login.status, 200, `login ${student.name}`)
  }
})

test('E-2: guessing from one address is still stopped by the failure counters', async () => {
  const ip = '198.51.100.8'
  const victim = await register('guess-victim', ip)
  const statuses = []
  for (let index = 0; index < 14; index += 1) {
    statuses.push((await call('POST', '/api/v1/sync/login', { username: 'guess-victim', authKey: b64(32), device }, { ip })).status)
  }
  assert.equal(statuses[0], 401)
  assert.equal(statuses.at(-1), 429)
  // Another client still signs the owner in.
  assert.equal((await call('POST', '/api/v1/sync/login', { username: 'guess-victim', authKey: victim.authKey, device }, { ip: '198.51.100.9' })).status, 200)
})

test('E-6: setting an e-mail address that belongs to another account answers like a free one', async () => {
  const owner = await register('mail-owner', '203.0.113.20')
  const other = await register('mail-other', '203.0.113.21')
  const first = await call('POST', '/api/v1/sync/email', { email: 'shared@example.org', authKey: owner.authKey }, { ip: '203.0.113.20', session: owner.session })
  assert.equal(first.status, 200)
  assert.equal(first.body.email, 'shared@example.org')
  const probe = await call('POST', '/api/v1/sync/email', { email: 'shared@example.org', authKey: other.authKey }, { ip: '203.0.113.21', session: other.session })
  assert.equal(probe.status, 200, 'no 409: a taken address is not revealed')
  assert.equal(probe.body.email, null, 'and it was not given to the second account')
})

test('E-15: names that look like the brand are not available, normal names are', async () => {
  for (const name of ['fanotes-team', 'fanotes.support', 'kantiplus', 'fasrv', 'f4notes', 'Kanti-Team']) {
    const result = await call('POST', '/api/v1/sync/register', registerBody(name), { ip: '203.0.113.30' })
    assert.equal(result.status, 400, name)
  }
  assert.equal((await call('POST', '/api/v1/sync/register', registerBody('anna.meier'), { ip: '203.0.113.30' })).status, 201)
})

test('E-23: a device secret alone cannot take the public profile name of a registered account', async () => {
  const victim = await register('existing5190', '203.0.113.40')
  const attackerOwner = 'ab'.repeat(16)
  const squat = await call('PUT', '/api/v1/profile', { action: 'claim', ownerId: attackerOwner, username: 'existing5190' }, { ip: '203.0.113.41' })
  assert.equal(squat.status, 409)
  const publish = await call('PUT', '/api/v1/profile', { action: 'publish', ownerId: attackerOwner, username: 'existing5190', noteCount: 4242 }, { ip: '203.0.113.41' })
  assert.notEqual(publish.status, 200)
  // The real owner claims through the account.
  const owner = await call('PUT', '/api/v1/profile', { action: 'claim', ownerId: 'cd'.repeat(16), username: 'existing5190', viaAccount: true }, { ip: '203.0.113.40', session: victim.session })
  assert.equal(owner.status, 200, JSON.stringify(owner.body))
  // A free name is still claimable with a device secret (old clients keep working), a brand name is not.
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', ownerId: 'ef'.repeat(16), username: 'freename77' }, { ip: '203.0.113.42' })).status, 200)
  assert.equal((await call('PUT', '/api/v1/profile', { action: 'claim', ownerId: 'ef'.repeat(16), username: 'fanotes-official' }, { ip: '203.0.113.42' })).status, 409)
})
