// The username rules (src/lib/username.ts): the account's username when signed in, the device-local name when
// not, the migration cases, and how the proof reaches the servers (link-share join, public profile writes).
// Temp data and a fake fetch only. Usage: node scripts/check-username.mjs
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const names = await vite.ssrLoadModule('/src/lib/username.ts')
  const { PublicShareLive } = await vite.ssrLoadModule('/src/lib/collab/publicShareLive.ts')
  const profile = await vite.ssrLoadModule('/src/lib/sync/profile.ts')
  const owner = 'ab'.repeat(16)

  // Finding a person to share with: harmless variants of a username are accepted, an e-mail address is not a name.
  for (const [typed, expected] of [['ben.k', 'ben.k'], ['  Ben.K ', 'Ben.K'], ['@ben.k', 'ben.k'], ['＠ben.k', 'ben.k'], ['ben. k', 'ben.k'], ['https://fanotes.fasrv.ch/user/ben.k', 'ben.k'], ['fanotes.fasrv.ch/user/Ben.K?x=1', 'Ben.K'], ['ben.k.', 'ben.k'], ['ben\u2010k', 'ben-k'], ['\u200bben.k', 'ben.k']]) {
    assert.deepEqual(names.shareLookupName(typed), { name: expected, email: false }, typed)
  }
  assert.deepEqual(names.shareLookupName('ben.k@example.com'), { name: '', email: true })
  assert.deepEqual(names.shareLookupName('@ben@example.org'), { name: '', email: true })
  assert.deepEqual(names.shareLookupName(''), { name: '', email: false })

  // Signed out: the device name, nothing else.
  assert.deepEqual(names.resolveUsername(null, {}), { name: '', source: 'none', deviceName: '', canClaim: false })
  assert.deepEqual(names.resolveUsername(null, { deviceUsername: ' fabio.d ' }), { name: 'fabio.d', source: 'device', deviceName: 'fabio.d', canClaim: false })
  assert.equal(names.resolveUsername(null, { deviceUsername: 'an' }).source, 'none', 'a half-typed name is not a name')
  assert.equal(names.sanitizeDeviceUsername('a\u0000b\n'), 'ab')
  assert.equal(names.sanitizeDeviceUsername('x'.repeat(50)).length, 32)
  assert.equal(names.sanitizeDeviceUsername(`${'a'.repeat(31)} b`), 'a'.repeat(31), 'no trailing space when the cut lands on a space')
  {
    const search = await vite.ssrLoadModule('/src/lib/settingsSearch.ts')
    for (const id of ['settings-sync-status', 'settings-sync-devices', 'settings-sync-shares', 'settings-sync-password', 'settings-sync-delete']) {
      assert.equal(search.settingsSearchTargetAvailable(id, false), false, `${id} does not exist signed out`)
      assert.equal(search.settingsSearchTargetAvailable(id, true), true)
    }
    for (const id of ['settings-sync-options', 'settings-sync-security']) assert.equal(search.settingsSearchTargetAvailable(id, false), false, id)
    for (const id of ['settings-sync-account', 'settings-profile', 'settings-surface']) assert.equal(search.settingsSearchTargetAvailable(id, false), true, id)
    // Konto & Sync: which sub-page a deep link opens, and what is shown when that page does not exist right now.
    const { resolveSyncPage, syncPageForTarget } = await vite.ssrLoadModule('/src/lib/syncSettingsPages.ts')
    const landing = { 'settings-sync-account': 'overview', 'settings-sync-status': 'overview', 'settings-sync-conflicts': 'overview', 'settings-sync-options': 'options', 'settings-sync-deleted': 'options', 'settings-sync-devices': 'devices', 'settings-sync-shares': 'shares', 'settings-profile': 'profile', 'settings-school': 'school', 'settings-sync-security': 'security', 'settings-sync-password': 'security', 'settings-sync-delete': 'security', 'settings-sync-failed': 'failed', 'settings-sync-log': 'log' }
    for (const [target, page] of Object.entries(landing)) assert.equal(syncPageForTarget(target), page, target)
    assert.equal(syncPageForTarget(undefined), 'overview')
    const signedOut = { available: true, signedIn: false, schoolLinked: false, hasLog: false, foreignVault: false }
    const all = { available: true, signedIn: true, schoolLinked: true, hasLog: true, foreignVault: true }
    for (const page of ['options', 'devices', 'shares', 'security', 'failed', 'foreign', 'school', 'log']) {
      assert.equal(resolveSyncPage(page, signedOut), 'overview', `${page} signed out`)
      assert.equal(resolveSyncPage(page, all), page)
    }
    assert.equal(resolveSyncPage('profile', signedOut), 'profile', 'the public profile is reachable signed out')
    assert.equal(resolveSyncPage('log', { ...signedOut, hasLog: true }), 'log')
    assert.equal(resolveSyncPage('foreign', { ...all, foreignVault: false }), 'overview')
  }
  assert.deepEqual(names.shareIdentityFor(null, { deviceUsername: 'fabio.d' }), { name: 'fabio.d' }, 'a device name joins unverified')
  assert.equal(names.shareIdentityFor(null, {}), null)

  // A name claimed for the public page before accounts owned usernames is the device name and keeps its proof.
  const old = { profileUsername: 'fabio', profileOwnerId: owner }
  assert.equal(names.deviceUsernameOf(old), 'fabio')
  assert.deepEqual(names.shareIdentityFor(null, old), { name: 'fabio', account: 'fabio', ownerId: owner })
  assert.deepEqual(names.shareIdentityFor(null, { ...old, deviceUsername: 'laptop.f' }), { name: 'laptop.f' }, 'another device name is unverified')

  // Signed in: the account's username wins everywhere, the device name stays as the fallback.
  const account = { username: 'Anna.F' }
  const mixed = { ...old, deviceUsername: 'laptop.f' }
  assert.deepEqual(names.resolveUsername(account, mixed), { name: 'Anna.F', source: 'account', deviceName: 'laptop.f', canClaim: false })
  assert.deepEqual(names.shareIdentityFor(account, mixed), { name: 'Anna.F', viaAccount: true })
  assert.deepEqual(names.legacyShareIdentity(mixed), { name: 'fabio', account: 'fabio', ownerId: owner }, 'the old proof stays available for earlier bindings')
  // Signing out returns to the device name, with nothing lost.
  assert.deepEqual(names.resolveUsername(null, mixed), { name: 'laptop.f', source: 'device', deviceName: 'laptop.f', canClaim: false })

  // Signed in, the account has no username yet: the device name is used meanwhile and can be claimed.
  assert.deepEqual(names.resolveUsername({ username: null }, mixed), { name: 'laptop.f', source: 'device', deviceName: 'laptop.f', canClaim: true })
  assert.deepEqual(names.shareIdentityFor({ username: null }, { deviceUsername: 'laptop.f' }), { name: 'laptop.f' })
  assert.equal(names.deviceUsernameProblem('laptop.f'), null)
  assert.ok(names.deviceUsernameProblem('ab'))
  assert.ok(names.deviceUsernameProblem('dou..ble'))

  // The public page name: the account's username when it fits, else the earlier claimed one.
  assert.deepEqual(names.publicProfileNameFor({ username: 'Anna_F' }, mixed), { name: 'anna_f', viaAccount: true })
  assert.deepEqual(names.publicProfileNameFor({ username: 'Anna.F' }, mixed), { name: 'anna.f', viaAccount: true }, 'a dot fits the public page (N1-S2)')
  assert.deepEqual(names.publicProfileNameFor({ username: 'A'.repeat(32) }, mixed), { name: 'a'.repeat(32), viaAccount: true })
  assert.deepEqual(names.publicProfileNameFor(null, mixed), { name: 'fabio', viaAccount: false })
  assert.equal(names.publicProfileNameFor(null, {}), null)

  // Public profile writes carry the account session; reads and signed-out writes are unchanged.
  const seen = []
  const base = { exchange: async (request) => { seen.push(request); return { status: 200, body: '{}' } } }
  const session = { Authorization: 'Bearer t', 'X-FaNotes-Account': 'acc' }
  const port = profile.accountProfilePort(base, () => session)
  await port.exchange({ method: 'PUT', url: 'u', headers: { Accept: 'x' }, body: JSON.stringify({ action: 'claim', username: 'anna_f' }) })
  await port.exchange({ method: 'GET', url: 'u', headers: {}, body: '' })
  await profile.accountProfilePort(base, () => null).exchange({ method: 'PUT', url: 'u', headers: {}, body: JSON.stringify({ action: 'claim' }) })
  assert.equal(seen[0].headers.Authorization, 'Bearer t')
  assert.equal(JSON.parse(seen[0].body).viaAccount, true)
  assert.equal(seen[1].headers.Authorization, undefined)
  assert.equal(JSON.parse(seen[2].body).viaAccount, undefined)

  // A link-share join proves the account with the sync session; the old proof and a plain name stay as they were.
  const posts = []
  const fetchStub = async (url, init) => {
    posts.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    return new Response(JSON.stringify({ token: 't'.repeat(32), editors: [{ name: posts.at(-1).body.name }] }), { status: 200 })
  }
  const live = new PublicShareLive()
  let headers = session
  await live.attach({
    vaultId: async () => 'v', readState: async () => null, writeState: async () => undefined, readFile: async () => null, writeFile: async () => undefined,
    origin: () => 'http://127.0.0.1', fetch: fetchStub, authHeaders: () => headers,
  })
  const shareId = 'c'.repeat(32)
  await live.join(shareId, { name: 'Anna.F', viaAccount: true })
  assert.equal(posts[0].headers.Authorization, 'Bearer t')
  assert.equal(posts[0].body.viaAccount, true)
  assert.equal(posts[0].body.ownerId, undefined)
  await live.join(shareId, { name: 'fabio', account: 'fabio', ownerId: owner })
  assert.equal(posts[1].headers.Authorization, undefined)
  assert.equal(posts[1].body.ownerId, owner)
  assert.equal(posts[1].body.viaAccount, undefined)
  await live.join(shareId, { name: 'laptop.f' })
  assert.deepEqual(posts[2].body, { name: 'laptop.f', token: true })
  headers = null
  await assert.rejects(() => live.join(shareId, { name: 'Anna.F', viaAccount: true }), /anmelden/u, 'without a session the account name cannot be proven')
  await live.detach()
  console.log('username checks passed')
} finally {
  await vite.close()
}
