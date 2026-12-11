// The server's own Microsoft sign-in: when it ends, the phone repairs it with fresh cookies (PUT /link);
// the server retries its stored cookies now and then, never tells the user twice, and keeps push keys.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { randomBytes } from 'node:crypto'
import { createSchulnetzRuntime } from './schulnetz-api.mjs'
import { SIGN_IN_RETRY_MS, signInRetryDue } from './schulnetz-logic.mjs'
import { establishWebSession, signInPageShape } from './schulnetz-web.mjs'

const BASE = 'https://www.schulnetz-ag.ch/aksa'
const DEVICE = '0123456789abcdef01234567'
const TOKEN = `${'f'.repeat(40)}:APA91b${'x'.repeat(120)}`

const response = (status, body, { location = '', cookies = [] } = {}) => ({ status, headers: { get: (name) => (name.toLowerCase() === 'location' ? location : null) }, setCookies: cookies, text: async () => body })
const page = '<html><body><a href="index.php?pageid=21311&amp;id=abc123&amp;transid=a1b2c3">Noten</a></body></html>'
const prompt = '<html><head><title>Sign in</title></head><body><script>var c={"pgid":"ConvergedSignIn","sErrorCode":"50058"};</script><input type="email" name="loginfmt"><div>AADSTS50058 synthetic</div></body></html>'

/** A Schulnetz and Microsoft that sign in with the stored cookies while [microsoftOk()] is true. GET only. */
const fakeSchool = (microsoftOk, calls) => async (url, options = {}) => {
  const target = String(url)
  calls.push(target)
  const cookie = options.headers?.Cookie || ''
  if ((options.method || 'GET') !== 'GET') throw new Error(`not read-only: ${options.method}`)
  if (target.endsWith('/index.php?pageid=1') && !cookie.includes('PHPSESSID=server-session')) return response(302, '', { location: 'https://login.microsoftonline.com/0b1c2d3e-0000-4000-8000-123456789abc/oauth2/v2.0/authorize?client_id=synthetic&state=synthetic-state' })
  if (target.includes('login.microsoftonline.com')) {
    return microsoftOk() ? response(302, '', { location: `${BASE}/?code=synthetic-code` }) : response(200, prompt)
  }
  if (target.includes('/aksa/?code=')) return response(200, page, { cookies: ['PHPSESSID=server-session; Path=/; HttpOnly'] })
  if (target.includes('scheduler_processor')) return response(200, "<?xml version='1.0' encoding='utf-8' ?><data></data>")
  return response(200, page)
}

const call = async (runtime, guest, method, path, body) => {
  const request = Readable.from(body == null ? [] : [Buffer.from(JSON.stringify(body))])
  request.method = method
  request.headers = { authorization: `Bearer ${guest.token}`, 'x-kanti-guest': guest.accountId, 'content-type': 'application/json' }
  request.socket = { remoteAddress: '198.51.100.20' }
  let status = 0
  await runtime.handle(request, { writeHead(code) { status = code }, setHeader() {}, end() {} }, new URL(`http://127.0.0.1/api/v1/schulnetz${path}`))
  return status
}

const setup = async (name, microsoftOk) => {
  const root = await mkdtemp(join(tmpdir(), name))
  const state = { clock: Date.parse('2026-12-07T05:00:00Z'), sent: [], logs: [], calls: [] }
  const runtime = createSchulnetzRuntime({
    root, key: randomBytes(32), autostart: false, spacingMs: 0,
    fetch: fakeSchool(microsoftOk, state.calls),
    now: () => new Date(state.clock),
    log: (level, message) => state.logs.push(`${level} ${message}`),
    fcmSend: async (message) => { state.sent.push(message.message.data.event); return { status: 200 } },
  })
  const guest = await runtime.createGuest('203.0.113.80')
  await runtime.linkAccount(guest.accountId, { mode: 'web', baseUrl: BASE, deviceId: DEVICE, userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-old' } })
  assert.equal(await call(runtime, guest, 'PUT', '/push-token', { token: TOKEN, key: randomBytes(32).toString('base64') }), 200)
  const linkPath = join(root, 'accounts', guest.accountId, 'link.json')
  return { root, runtime, guest, state, linkPath, link: async () => JSON.parse(await readFile(linkPath, 'utf8')) }
}

test('a signed-out web link is tried again hourly with its stored cookies, told once, and recovers', async () => {
  let microsoftOk = false
  const { root, runtime, guest, state, link } = await setup('signin-retry-', () => microsoftOk)
  try {
    await runtime.pollAccount(guest.accountId)
    let stored = await link()
    assert.equal(stored.needsReauth, true)
    assert.deepEqual(state.sent, ['reauth'])
    // The log says what Microsoft answered, by shape only: no query, cookie, code or tenant id.
    const line = state.logs.find((entry) => entry.includes('Anmeldung nicht erneuert'))
    assert.ok(line, 'the failed renewal is logged')
    assert.match(line, /error=microsoft host=microsoft path=\/<tenant>\/oauth2\/v2\.0\/authorize status=200 markers=ConvergedSignIn,loginfmt codes=50058/u)
    assert.ok(!/synthetic|state=|client_id|ESTSAUTH|0b1c2d3e/u.test(line), line)
    // Not again within the hour.
    state.clock += 10 * 60_000
    const before = state.calls.length
    assert.equal((await runtime.pollAccount(guest.accountId)).skipped, true)
    assert.equal(state.calls.length, before)
    // An hour later it tries again; still failing, nobody is told twice (the phone is only asked, silently, to repair it).
    state.clock += SIGN_IN_RETRY_MS
    await runtime.pollAccount(guest.accountId)
    assert.ok(state.calls.length > before)
    assert.deepEqual(state.sent, ['reauth', 'heal'])
    // Microsoft signs in again: the next retry reads, and the next lost sign-in would be told again.
    microsoftOk = true
    state.clock += SIGN_IN_RETRY_MS
    const result = await runtime.pollAccount(guest.accountId)
    assert.equal(result.gradesOk, true)
    stored = await link()
    assert.equal(stored.needsReauth, false)
    assert.equal(stored.loginPushSent, false)
    assert.equal(stored.signInRetryAt, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a phone upload does not hide that the server lost its sign-in, so it is not told again on every upload', async () => {
  const { root, runtime, guest, state, link } = await setup('signin-upload-', () => false)
  try {
    await runtime.pollAccount(guest.accountId)
    assert.deepEqual(state.sent, ['reauth'])
    assert.equal(await call(runtime, guest, 'PUT', '/snapshot', { fetchedAt: new Date(state.clock).toISOString(), grades: [], events: [] }), 200)
    const stored = await link()
    assert.equal(stored.needsReauth, true)
    assert.equal(stored.loginPushSent, true)
    assert.equal((await runtime.publicStatusOf(guest.accountId)).needsReauth, true, 'the phone sees that the server needs its cookies')
    state.clock += 5 * 60_000
    await runtime.pollAccount(guest.accountId)
    assert.deepEqual(state.sent, ['reauth'], 'no second "sign in again" after the upload')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('fresh cookies from the phone repair the link and keep its push keys and settings stamp', async () => {
  let microsoftOk = false
  const { root, runtime, guest, state, link } = await setup('signin-relink-', () => microsoftOk)
  try {
    await runtime.pollAccount(guest.accountId)
    const signedOut = await link()
    assert.equal(signedOut.needsReauth, true)
    const keys = JSON.stringify(signedOut.pushKeys)
    assert.ok(Object.keys(signedOut.pushKeys || {}).length === 1)
    // The phone signed in again by itself and hands over its cookies (the same PUT /link as a visible sign-in).
    microsoftOk = true
    assert.equal(await call(runtime, guest, 'PUT', '/link', { mode: 'web', baseUrl: BASE, deviceId: DEVICE, userAgent: 'KantiTest', displayName: 'Kanti+', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-new' } }), 200)
    const relinked = await link()
    assert.equal(relinked.needsReauth, false)
    assert.equal(JSON.stringify(relinked.pushKeys), keys, 'sealed pushes keep working')
    assert.deepEqual(relinked.fcmTokens, [TOKEN])
    // The phone already knows; if these cookies failed too it would not be told again.
    assert.equal(relinked.loginPushSent, true)
    const result = await runtime.pollAccount(guest.accountId)
    assert.equal(result.gradesOk, true)
    assert.deepEqual(state.sent, ['reauth'])
    assert.equal((await link()).loginPushSent, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a relink after a healthy link does not suppress a later sign-in alert', async () => {
  let microsoftOk = true
  const { root, runtime, guest, state, link } = await setup('signin-healthy-', () => microsoftOk)
  try {
    assert.equal((await runtime.pollAccount(guest.accountId)).gradesOk, true)
    assert.equal(await call(runtime, guest, 'PUT', '/link', { mode: 'web', baseUrl: BASE, deviceId: DEVICE, userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-new' } }), 200)
    assert.equal((await link()).loginPushSent, false)
    microsoftOk = false
    const stored = await link()
    stored.serverSession = null
    await writeFile(join(root, 'accounts', guest.accountId, 'link.json'), JSON.stringify(stored))
    state.clock += 5 * 60_000
    await runtime.pollAccount(guest.accountId)
    assert.deepEqual(state.sent, ['reauth'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the retry gap and the page shape', async () => {
  const now = Date.parse('2026-12-07T06:00:00Z')
  assert.equal(signInRetryDue('', now), true)
  assert.equal(signInRetryDue('not a time', now), true)
  assert.equal(signInRetryDue(new Date(now - SIGN_IN_RETRY_MS + 1).toISOString(), now), false)
  assert.equal(signInRetryDue(new Date(now - SIGN_IN_RETRY_MS).toISOString(), now), true)
  assert.equal(signInRetryDue(new Date(now + 60_000).toISOString(), now), true, 'a clock that went back never blocks it')
  const handBack = '<html><head><title>Working...</title></head><body><form method="POST" name="hiddenform" action="https://www.schulnetz-ag.ch/aksa/"><input type="hidden" name="code" value="synthetic-secret"></form></body></html>'
  const shape = signInPageShape('https://login.microsoftonline.com/common/oauth2/authorize?code=synthetic-secret', handBack, 200)
  assert.equal(shape, 'host=microsoft path=/common/oauth2/authorize status=200 markers=hiddenform codes=-')
  // establishWebSession reports the shape with the error (GET only, as before).
  const calls = []
  const result = await establishWebSession(BASE, { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic' }, fakeSchool(() => false, calls))
  assert.equal(result.needsInteraction, true)
  assert.equal(result.error, 'microsoft')
  assert.match(result.shape, /^host=microsoft /u)
})
