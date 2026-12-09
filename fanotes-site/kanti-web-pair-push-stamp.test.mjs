// A browser the app paired with a FaNotes account (`source: 'pair'`, with the account's stamp) must stop
// receiving Web Push notices when that account's password changes, even if the browser never asks again.
// Synthetic accounts only; the push service is a stub, nothing leaves the process.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createECDH, randomBytes } from 'node:crypto'
import test from 'node:test'

const syncDir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'kanti-pair-push-sync-'))
process.env.FANOTES_SYNC_DIR = syncDir
const { handleSyncRequest } = await import('./sync-api.mjs')
const { createSchulnetzRuntime } = await import('./schulnetz-api.mjs')
const { createKantiWebApi, createKantiWebAppRoutes, createKantiWebStore } = await import('./kanti-web-api.mjs')
const { createWebPush } = await import('./web-push.mjs')

test.after(() => rm(syncDir, { recursive: true, force: true }))

const WEB = 'schulnetz.fasrv.ch'
const ORIGIN = `https://${WEB}`
const kdf = () => ({ algorithm: 'pbkdf2-sha256', iterations: 600000, salt: randomBytes(16).toString('base64') })
const wrap = () => ({ iv: randomBytes(12).toString('base64'), data: randomBytes(48).toString('base64') })
const LINK = { mode: 'web', baseUrl: 'https://www.schulnetz-ag.ch/aksa', deviceId: '0123456789abcdef01234567', userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-cookie-value' } }
const privateKeyText = (ecdh) => Buffer.from(ecdh.getPrivateKey().toString('hex').padStart(64, '0'), 'hex').toString('base64url')
const vapid = () => {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return { publicKey: ecdh.getPublicKey().toString('base64url'), privateKey: privateKeyText(ecdh) }
}
const subscription = () => {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return { endpoint: 'https://fcm.googleapis.com/fcm/send/paired', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } }
}

/** A FaNotes account, a browser the app paired with it, and push switched on in that browser. */
const pairedWithPush = async (run) => {
  const root = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'kanti-pair-push-'))
  const now = () => new Date('2026-11-10T12:00:00.000Z')
  const store = createKantiWebStore({ root, now })
  const webPush = createWebPush({ keys: vapid(), send: async () => ({ status: 201 }) })
  const schulnetz = createSchulnetzRuntime({
    root, key: randomBytes(32), autostart: false, now, log: () => {},
    fetch: async () => { throw new Error('no network in tests') }, fcmSend: async () => ({ status: 200 }),
    web: createKantiWebAppRoutes(store, { now }),
    webPush,
  })
  const web = createKantiWebApi({ store, access: schulnetz.webAccess, now, hosts: [WEB], log: () => {}, webPush })
  let browserRequests = 0
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (await handleSyncRequest(request, response, url)) return
    if (await schulnetz.handle(request, response, url)) return
    if (url.pathname.startsWith('/api/v1/kanti-web')) browserRequests += 1
    if (await web.handle(request, response, url)) return
    response.writeHead(404).end('{}')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const authKey = randomBytes(32).toString('base64')
    const registered = await fetch(`${base}/api/v1/sync/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `pair-push-${randomBytes(4).toString('hex')}@example.test`, authKey, kdf: kdf(), vaultKeyWrap: wrap(), device: { name: 'Test', platform: 'android' } }),
    })
    assert.equal(registered.status, 201)
    const account = await registered.json()
    await schulnetz.linkAccount(account.accountId, LINK)
    const jar = {}
    const call = async (method, path, body, csrf = '') => {
      const headers = { 'X-Forwarded-Host': WEB, Origin: ORIGIN, 'Content-Type': 'application/json' }
      const cookie = Object.entries(jar).map(([name, value]) => `${name}=${value}`).join('; ')
      if (cookie) headers.Cookie = cookie
      if (csrf) headers['X-Kanti-CSRF'] = csrf
      const response = await fetch(`${base}/api/v1/kanti-web${path}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}) })
      for (const line of response.headers.getSetCookie()) {
        const [pair] = line.split(';')
        const name = pair.slice(0, pair.indexOf('='))
        if (line.includes('Max-Age=0')) delete jar[name]
        else jar[name] = pair.slice(pair.indexOf('=') + 1)
      }
      const text = await response.text()
      return { status: response.status, body: text ? JSON.parse(text) : null }
    }
    const started = await call('POST', '/pair')
    const joined = await fetch(`${base}/api/v1/schulnetz/web-pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${account.token}`, 'X-FaNotes-Account': account.accountId },
      body: JSON.stringify({ code: started.body.code, finish: true }),
    })
    assert.equal(joined.status, 200)
    await call('GET', '/pair')
    const session = (await call('GET', '/session')).body
    assert.equal(session.signedIn, true)
    assert.equal(session.connections.length, 1)
    assert.equal((await call('POST', '/push/subscribe', { subscription: subscription(), connectionId: session.connections[0].id }, session.csrf)).status, 200)
    assert.equal((await store.pushTargets(account.accountId)).length, 1)
    // The paired connection is not a FaNotes sign-in: it is `source: 'pair'` and carries the account's stamp.
    const [file] = await readdir(join(store.root, 'sessions'))
    const saved = JSON.parse(await readFile(join(store.root, 'sessions', file), 'utf8'))
    assert.equal(saved.fanotes ?? null, null)
    assert.equal(saved.connections[0].source, 'pair')
    assert.equal(typeof saved.connections[0].stamp, 'string')

    const changePassword = async () => {
      const changed = await fetch(`${base}/api/v1/sync/password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${account.token}`, 'X-FaNotes-Account': account.accountId },
        body: JSON.stringify({ authKey, newAuthKey: randomBytes(32).toString('base64'), kdf: kdf(), vaultKeyWrap: wrap() }),
      })
      assert.equal(changed.status, 204)
    }
    await run({ store, account, changePassword, browserRequests: () => browserRequests, sessionFiles: () => readdir(join(store.root, 'sessions')) })
  } finally {
    await new Promise((done) => server.close(done))
    await rm(root, { recursive: true, force: true })
  }
}

test('a paired browser gets no push after the account\'s password change, without asking again', async () => {
  await pairedWithPush(async ({ store, account, changePassword, browserRequests, sessionFiles }) => {
    const before = browserRequests()
    await changePassword()
    assert.deepEqual(await store.pushTargets(account.accountId), [], 'the paired browser is still a push target')
    assert.equal(browserRequests(), before, 'the browser had to ask before its pushes stopped')
    // The ended connection was its only one, so the whole session is pruned, as authorize would do.
    assert.deepEqual(await sessionFiles(), [])
    assert.deepEqual(await store.pushTargets(account.accountId), [])
  })
})

test('a paired browser keeps its push target while the password stays the same', async () => {
  await pairedWithPush(async ({ store, account, sessionFiles }) => {
    assert.equal((await store.pushTargets(account.accountId)).length, 1)
    assert.equal((await store.pushTargets(account.accountId)).length, 1)
    assert.equal((await sessionFiles()).length, 1)
  })
})

test('a paired connection without a stamp keeps its push target, as on a request', async () => {
  const root = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'kanti-pair-push-legacy-'))
  try {
    const accountId = randomBytes(16).toString('hex')
    let stamp = 'stamp-one'
    const store = createKantiWebStore({ root, now: () => new Date('2026-11-10T12:00:00.000Z'), syncAuthStamp: async () => stamp })
    const legacy = store.newConnection({ accountId, provider: 'schulnetz', label: 'Schulnetz', baseUrl: '', source: 'pair' })
    const stamped = store.newConnection({ accountId, provider: 'schulnetz', label: 'Schulnetz 2', baseUrl: '', source: 'pair', stamp: 'stamp-one' })
    const { hash } = await store.createSession({ name: 'Browser' }, [legacy, stamped])
    const sub = subscription()
    const keys = { endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth }
    await store.addPush(hash, keys, legacy.id, 'de')
    await store.addPush(hash, keys, stamped.id, 'de')
    assert.deepEqual((await store.pushTargets(accountId)).map((target) => target.connectionId).sort(), [legacy.id, stamped.id].sort())
    stamp = 'stamp-two'
    assert.deepEqual((await store.pushTargets(accountId)).map((target) => target.connectionId), [legacy.id])
    // Only the ended connection is pruned; the session and the other connection's subscription stay.
    assert.deepEqual((await store.pushTargets(accountId)).map((target) => target.connectionId), [legacy.id])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
