// A browser paired through the app with a FaNotes account ends when that account's password changes, like a
// browser signed in with the password does. A paired guest identity has no password and is not affected.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import test from 'node:test'

const syncDir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'kanti-pair-stamp-sync-'))
process.env.FANOTES_SYNC_DIR = syncDir
const { handleSyncRequest } = await import('./sync-api.mjs')
const { createSchulnetzRuntime } = await import('./schulnetz-api.mjs')
const { createKantiWebApi, createKantiWebAppRoutes, createKantiWebStore } = await import('./kanti-web-api.mjs')

const WEB = 'schulnetz.fasrv.ch'
const ORIGIN = `https://${WEB}`
const kdf = () => ({ algorithm: 'pbkdf2-sha256', iterations: 600000, salt: randomBytes(16).toString('base64') })
const wrap = () => ({ iv: randomBytes(12).toString('base64'), data: randomBytes(48).toString('base64') })
const LINK = { mode: 'web', baseUrl: 'https://www.schulnetz-ag.ch/aksa', deviceId: '0123456789abcdef01234567', userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-cookie-value' } }

test('a browser the app paired with a FaNotes account ends with that account\'s password change', async () => {
  const root = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'kanti-pair-stamp-'))
  const now = () => new Date('2026-11-10T12:00:00.000Z')
  const store = createKantiWebStore({ root, now })
  const schulnetz = createSchulnetzRuntime({
    root, key: randomBytes(32), autostart: false, now, log: () => {},
    fetch: async () => { throw new Error('no network in tests') }, fcmSend: async () => ({ status: 200 }),
    web: createKantiWebAppRoutes(store, { now }),
  })
  const web = createKantiWebApi({ store, access: schulnetz.webAccess, now, hosts: [WEB], log: () => {} })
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
    const registered = await fetch(`${base}/api/v1/sync/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `pair-${randomBytes(4).toString('hex')}@example.test`, authKey, kdf: kdf(), vaultKeyWrap: wrap(), device: { name: 'Test', platform: 'android' } }),
    })
    assert.equal(registered.status, 201)
    const account = await registered.json()
    await schulnetz.linkAccount(account.accountId, LINK)
    const guest = await (await fetch(`${base}/api/v1/schulnetz/guest`, { method: 'POST', body: '{}' })).json()
    const jar = {}
    const call = async (method, path, body) => {
      const headers = { 'X-Forwarded-Host': WEB, Origin: ORIGIN, 'Content-Type': 'application/json' }
      const cookie = Object.entries(jar).map(([name, value]) => `${name}=${value}`).join('; ')
      if (cookie) headers.Cookie = cookie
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
    assert.equal((await call('GET', '/session')).body.signedIn, true)

    const changed = await fetch(`${base}/api/v1/sync/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${account.token}`, 'X-FaNotes-Account': account.accountId },
      body: JSON.stringify({ authKey, newAuthKey: randomBytes(32).toString('base64'), kdf: kdf(), vaultKeyWrap: wrap() }),
    })
    assert.equal(changed.status, 204)
    const after = await call('GET', '/session')
    assert.equal(after.body.signedIn, false, 'the paired browser still reads the account after the password change')
    void guest
  } finally {
    await new Promise((done) => server.close(done))
    await rm(root, { recursive: true, force: true })
    await rm(syncDir, { recursive: true, force: true })
  }
})
