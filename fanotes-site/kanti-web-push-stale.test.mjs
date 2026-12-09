// A browser session that a FaNotes password change ended must not keep receiving grade pushes.
// Synthetic accounts only; the push service is a stub, nothing leaves the process.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createECDH, randomBytes } from 'node:crypto'
import test from 'node:test'

const syncDir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'kanti-web-stale-sync-'))
process.env.FANOTES_SYNC_DIR = syncDir

const { handleSyncRequest } = await import('./sync-api.mjs')
const { createSchulnetzRuntime } = await import('./schulnetz-api.mjs')
const { createKantiWebApi, createKantiWebAppRoutes, createKantiWebStore } = await import('./kanti-web-api.mjs')
const { createWebPush } = await import('./web-push.mjs')

const WEB = 'schulnetz.fasrv.ch'
const ORIGIN = `https://${WEB}`
const DEVICE = '0123456789abcdef01234567'

const privateKeyText = (ecdh) => Buffer.from(ecdh.getPrivateKey().toString('hex').padStart(64, '0'), 'hex').toString('base64url')
const vapid = () => {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return { publicKey: ecdh.getPublicKey().toString('base64url'), privateKey: privateKeyText(ecdh) }
}
const subscription = () => {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return { endpoint: 'https://fcm.googleapis.com/fcm/send/stale', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } }
}
const grade = (id, title, mark, date = '2026-10-01') => ({ id, course: 'Mathematik', courseId: 'M-2a', subject: 'Mathematik', title, date, mark, weight: 1, comment: '', confirmed: true, courseGrade: 4.75 })
const snapshotWith = (grades) => ({
  fetchedAt: '2026-11-10T08:00:00.000Z', gradesReadComplete: true, grades, events: [], exams: [], absences: [], homework: [], messages: [], vacations: [], konto: [], startMessages: [],
})
const kdf = () => ({ algorithm: 'pbkdf2-sha256', iterations: 600000, salt: randomBytes(16).toString('base64') })
const wrap = () => ({ iv: randomBytes(12).toString('base64'), data: randomBytes(48).toString('base64') })

test('a grade push does not reach a browser whose FaNotes sign-in a password change ended', async () => {
  const root = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'kanti-web-stale-'))
  const now = () => new Date('2026-11-10T12:00:00.000Z')
  const sent = []
  const store = createKantiWebStore({ root, now })
  const webPush = createWebPush({ keys: vapid(), send: async (message) => { sent.push(message); return { status: 201 } } })
  const schulnetz = createSchulnetzRuntime({
    root, key: randomBytes(32), autostart: false, now, log: () => {},
    fetch: async () => { throw new Error('no network in tests') },
    fcmSend: async () => ({ status: 200 }),
    web: createKantiWebAppRoutes(store, { now }),
    webPush,
  })
  const web = createKantiWebApi({ store, access: schulnetz.webAccess, now, hosts: [WEB], log: () => {}, webPush })
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (await handleSyncRequest(request, response, url)) return
    if (await schulnetz.handle(request, response, url)) return
    if (await web.handle(request, response, url)) return
    response.writeHead(404).end('{}')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const authKey = randomBytes(32).toString('base64')
    const email = `stale-${randomBytes(4).toString('hex')}@example.test`
    const registered = await fetch(`${base}/api/v1/sync/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, authKey, kdf: kdf(), vaultKeyWrap: wrap(), device: { name: 'Test', platform: 'android' } }),
    })
    assert.equal(registered.status, 201)
    const account = await registered.json()
    await schulnetz.linkAccount(account.accountId, {
      mode: 'web', baseUrl: 'https://www.schulnetz-ag.ch/aksa', deviceId: DEVICE, userAgent: 'KantiTest',
      ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-cookie-value' },
    })
    const jar = {}
    const call = async (method, path, body, csrf = '') => {
      const headers = { 'X-Forwarded-Host': WEB, Origin: ORIGIN, 'Content-Type': 'application/json' }
      const cookie = Object.entries(jar).map(([name, value]) => `${name}=${value}`).join('; ')
      if (cookie) headers.Cookie = cookie
      if (csrf) headers['X-Kanti-CSRF'] = csrf
      const response = await fetch(`${base}/api/v1/kanti-web${path}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}) })
      for (const line of response.headers.getSetCookie()) {
        const [pair] = line.split(';')
        jar[pair.slice(0, pair.indexOf('='))] = pair.slice(pair.indexOf('=') + 1)
      }
      const text = await response.text()
      return { status: response.status, body: text ? JSON.parse(text) : null }
    }
    assert.equal((await call('POST', '/login', { email, authKey })).status, 200)
    const session = (await call('GET', '/session')).body
    const connectionId = session.connections[0].id
    assert.equal((await call('POST', '/push/subscribe', { subscription: subscription(), connectionId }, session.csrf)).status, 200)
    assert.equal((await store.pushTargets(account.accountId)).length, 1)

    // The password changes: the browser's sign-in is over.
    const newAuthKey = randomBytes(32).toString('base64')
    const changed = await fetch(`${base}/api/v1/sync/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${account.token}`, 'X-FaNotes-Account': account.accountId },
      body: JSON.stringify({ authKey, newAuthKey, kdf: kdf(), vaultKeyWrap: wrap() }),
    })
    assert.equal(changed.status, 204)

    // Nobody has asked the server for that session yet (the thief's tab sits idle): pushes must still stop.
    assert.deepEqual(await store.pushTargets(account.accountId), [], 'the stale session is still a push target')
    const again = await fetch(`${base}/api/v1/sync/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, authKey: newAuthKey, device: { name: 'Test', platform: 'android' } }),
    })
    assert.equal(again.status, 200)
    const fresh = await again.json()
    const put = (grades) => fetch(`${base}/api/v1/schulnetz/snapshot`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fresh.token}`, 'X-FaNotes-Account': account.accountId },
      body: JSON.stringify(snapshotWith(grades)),
    })
    assert.equal((await put([grade('g1', 'Algebra', 5)])).status, 200)
    sent.length = 0
    assert.equal((await put([grade('g1', 'Algebra', 5), grade('g2', 'Geometrie', 4.5, '2026-11-09')])).status, 200)
    assert.equal(sent.length, 0, 'a grade push went to a browser the password change signed out')
  } finally {
    await new Promise((done) => server.close(done))
    await rm(root, { recursive: true, force: true })
    await rm(syncDir, { recursive: true, force: true })
  }
})
