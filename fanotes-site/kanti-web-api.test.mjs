// Kanti+ im Browser: the browser API against the real sync API and Schulnetz runtime, over HTTP.
// Synthetic accounts and grades only.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { createServiceLog } from './service-log.mjs'

const syncDir = await mkdtemp(join(tmpdir(), 'kanti-web-sync-'))
process.env.FANOTES_SYNC_DIR = syncDir

const { handleSyncRequest } = await import('./sync-api.mjs')
const { createSchulnetzRuntime } = await import('./schulnetz-api.mjs')
const {
  browserLabel,
  createKantiWebApi,
  createKantiWebAppRoutes,
  createKantiWebStore,
  formatPairingCode,
  normalizePairingCode,
  parseCookies,
  PAIR_TTL_MS,
  SESSION_COOKIE,
  SESSION_IDLE_MS,
} = await import('./kanti-web-api.mjs')
const { mergeRevealLedger, newGradeTargetIds, tamSchoolRoot, unrevealedGradeIds, webGradeView, gradeTargetId } = await import('./schulnetz-logic.mjs')

const WEB = 'schulnetz.fasrv.ch'
const ORIGIN = `https://${WEB}`
const DEVICE = '0123456789abcdef01234567'

const grade = (id, title, mark, date = '2026-10-01') => ({ id, course: 'Mathematik', courseId: 'M-2a', subject: 'Mathematik', title, date, mark, weight: 1, comment: '', confirmed: true, courseGrade: 4.75 })
const snapshotWith = (grades, extra = {}) => ({
  fetchedAt: '2026-11-10T08:00:00.000Z',
  gradesReadComplete: true,
  grades,
  events: [{ id: 'l1', eventType: 'lesson', start: '2026-11-10T07:40:00', end: '2026-11-10T08:25:00', text: 'Mathematik', courseName: 'Mathematik', room: 'B101', teachers: ['Xa'], status: '' }],
  exams: [],
  absences: [],
  homework: [],
  messages: [],
  vacations: [],
  konto: [],
  startMessages: [],
  ...extra,
})

const start = async ({ clock, timetables, jsonLog } = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'kanti-web-'))
  const now = clock || (() => new Date())
  const pushes = []
  const store = createKantiWebStore({ root, now })
  const schulnetz = createSchulnetzRuntime({
    root,
    key: randomBytes(32),
    autostart: false,
    now,
    log: () => {},
    fetch: async () => { throw new Error('no network in tests') },
    fcmSend: async (message) => { pushes.push(message); return { status: 200 } },
    web: createKantiWebAppRoutes(store, { now }),
    timetables,
  })
  const web = createKantiWebApi({ store, access: schulnetz.webAccess, now, hosts: [WEB], log: () => {}, jsonLog })
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (await handleSyncRequest(request, response, url)) return
    if (await schulnetz.handle(request, response, url)) return
    if (await web.handle(request, response, url)) return
    response.writeHead(404, { 'Content-Type': 'application/json' })
    response.end('{"error":"fallthrough"}')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${server.address().port}`
  const close = async () => {
    await new Promise((done) => server.close(done))
    await rm(root, { recursive: true, force: true })
  }
  return { base, root, store, schulnetz, pushes, close }
}

/** A browser: keeps its cookies like a real one would for this origin. */
const browser = (base, userAgent = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0') => {
  const jar = {}
  let csrf = ''
  const call = async (method, path, body, extra = {}) => {
    const headers = { 'X-Forwarded-Host': WEB, 'User-Agent': userAgent, ...extra }
    const cookie = Object.entries(jar).map(([name, value]) => `${name}=${value}`).join('; ')
    if (cookie) headers.Cookie = cookie
    if (method !== 'GET') {
      headers.Origin ??= ORIGIN
      headers['Content-Type'] ??= 'application/json'
      if (csrf && !('X-Kanti-CSRF' in extra)) headers['X-Kanti-CSRF'] = csrf
    }
    const response = await fetch(`${base}/api/v1/kanti-web${path}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}) })
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(';').map((part) => part.trim())
      const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]
      assert.ok(attributes.includes('HttpOnly') && attributes.includes('Secure') && attributes.includes('SameSite=Strict') && attributes.includes('Path=/'), line)
      assert.ok(name.startsWith('__Host-'), name)
      if (attributes.includes('Max-Age=0')) delete jar[name]
      else jar[name] = value
    }
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null }
  }
  return {
    jar,
    call,
    async session() {
      const result = await call('GET', '/session')
      // Signed out is an answer (200, signedIn false); the tests read it as 401 like every other route.
      if (result.status === 200 && result.body?.signedIn === false) return { status: 401, body: result.body }
      if (result.status === 200) csrf = result.body.csrf
      return result
    },
    setCsrf(value) { csrf = value },
  }
}

/** An app identity (anonymous guest), as the Kanti+ app has one per connection. */
const appIdentity = async (base) => {
  const response = await fetch(`${base}/api/v1/schulnetz/guest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  const { accountId, token } = await response.json()
  const call = async (method, path, body, extraHeaders = {}) => {
    const result = await fetch(`${base}/api/v1/schulnetz${path}`, {
      method,
      headers: { 'X-Kanti-Guest': accountId, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await result.text()
    return { status: result.status, body: text ? JSON.parse(text) : null }
  }
  return { accountId, call }
}

const linkSchulnetz = (app) => app.call('PUT', '/link', {
  mode: 'web',
  baseUrl: 'https://www.schulnetz-ag.ch/aksa',
  deviceId: DEVICE,
  userAgent: 'KantiTest',
  ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-cookie-value' },
})

const pairBrowser = async (base, apps, client = browser(base)) => {
  const started = await client.call('POST', '/pair')
  assert.equal(started.status, 200)
  assert.match(started.body.code, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/u)
  for (const [index, app] of apps.entries()) {
    const joined = await app.call('POST', '/web-pair', { code: started.body.code, connectionId: `c${index}`, label: `Verbindung ${index + 1}`, provider: app.provider || 'schulnetz', finish: index === apps.length - 1 })
    assert.equal(joined.status, 200, JSON.stringify(joined.body))
  }
  const claimed = await client.call('GET', '/pair')
  assert.equal(claimed.body.status, 'approved')
  const session = await client.session()
  assert.equal(session.status, 200)
  return { client, code: started.body.code, session: session.body }
}

test('pairing codes are Crockford base32 and forgive the usual misreadings', () => {
  assert.equal(normalizePairingCode('ab12-cd34'), 'AB12CD34')
  assert.equal(normalizePairingCode(' AB12 CD34 '), 'AB12CD34')
  assert.equal(normalizePairingCode('oIl0-0000'), '0110' + '0000')
  assert.equal(normalizePairingCode('AB12-CD3U'), '')
  assert.equal(normalizePairingCode('AB12-CD3'), '')
  assert.equal(formatPairingCode('AB12CD34'), 'AB12-CD34')
  assert.equal(browserLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0'), 'Edge · Windows')
  assert.equal(browserLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'), 'Safari · macOS')
  assert.equal(browserLabel('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36'), 'Chrome · Android')
  assert.equal(browserLabel(''), 'Browser')
  assert.deepEqual(parseCookies('a=1; __Host-kanti=x.y; b='), { a: '1', '__Host-kanti': 'x.y', b: '' })
})

test('a paired browser reads exactly the shared connections and never a secret', async () => {
  const env = await start()
  try {
    const first = await appIdentity(env.base)
    const second = await appIdentity(env.base)
    const unshared = await appIdentity(env.base)
    for (const app of [first, second, unshared]) assert.equal((await linkSchulnetz(app)).status, 200)
    assert.equal((await first.call('PUT', '/snapshot', snapshotWith([grade('g1', 'Algebra', 5)]))).status, 200)
    assert.equal((await unshared.call('PUT', '/snapshot', snapshotWith([grade('x1', 'Fremd', 3)]))).status, 200)

    const client = browser(env.base)
    const started = await client.call('POST', '/pair')
    // The app sees which browser asks before it approves.
    const looked = await first.call('GET', `/web-pair?code=${encodeURIComponent(started.body.code.toLowerCase())}`)
    assert.equal(looked.status, 200)
    assert.equal(looked.body.browser, 'Firefox · Linux')
    assert.equal((await client.call('GET', '/pair')).body.status, 'waiting')
    assert.equal((await first.call('POST', '/web-pair', { code: started.body.code, label: 'AKSA', finish: false })).status, 200)
    assert.equal((await client.call('GET', '/pair')).body.status, 'waiting')
    assert.equal((await second.call('POST', '/web-pair', { code: started.body.code, label: 'Zweites Konto', finish: true })).status, 200)
    // Finished: nobody can add to it any more, and a second claim finds nothing.
    assert.equal((await unshared.call('POST', '/web-pair', { code: started.body.code, finish: true })).status, 409)
    const claimed = await client.call('GET', '/pair')
    assert.equal(claimed.body.status, 'approved')
    assert.equal(claimed.body.added, 2)
    assert.equal((await client.call('GET', '/pair')).body.status, 'expired')

    const session = await client.session()
    assert.equal(session.status, 200)
    assert.deepEqual(session.body.connections.map((item) => item.label), ['AKSA', 'Zweites Konto'])
    assert.ok(session.body.connections.every((item) => item.linked && item.provider === 'schulnetz' && /^[a-f0-9]{12}$/u.test(item.id)))
    const text = JSON.stringify(session.body)
    for (const secret of [first.accountId, second.accountId, 'synthetic-cookie-value']) assert.equal(text.includes(secret), false)

    const snapshot = await client.call('GET', `/connections/${session.body.connections[0].id}/snapshot`)
    assert.equal(snapshot.status, 200)
    assert.equal(snapshot.body.grades[0].mark, 5)
    assert.equal(snapshot.body.grades[0].targetId, gradeTargetId(grade('g1', 'Algebra', 5)))
    assert.equal(snapshot.body.events.length, 1)
    assert.equal(JSON.stringify(snapshot.body).includes('Fremd'), false)
    // A connection id from another session or a made-up one is not readable.
    assert.equal((await client.call('GET', '/connections/aaaaaaaaaaaa/snapshot')).status, 404)
    // The app lists this browser and can see how many browsers read it.
    const listed = await first.call('GET', '/web-sessions')
    assert.equal(listed.body.sessions.length, 1)
    assert.equal(listed.body.sessions[0].browser, 'Firefox · Linux')
    assert.equal((await first.call('GET', '/status')).body.webSessions, 1)
    assert.equal((await unshared.call('GET', '/status')).body.webSessions, 0)
  } finally {
    await env.close()
  }
})

test('state changes need the origin, JSON and the session CSRF token', async () => {
  const env = await start()
  try {
    const app = await appIdentity(env.base)
    await linkSchulnetz(app)
    const { client, session } = await pairBrowser(env.base, [app])
    const id = session.connections[0].id
    assert.equal((await client.call('PUT', `/connections/${id}/settings`, { grades: false }, { 'X-Kanti-CSRF': '' })).status, 403)
    assert.equal((await client.call('PUT', `/connections/${id}/settings`, { grades: false }, { 'X-Kanti-CSRF': 'wrong' })).status, 403)
    assert.equal((await client.call('PUT', `/connections/${id}/settings`, { grades: false }, { Origin: 'https://evil.example' })).status, 403)
    assert.equal((await client.call('PUT', `/connections/${id}/settings`, { grades: false }, { 'Content-Type': 'text/plain' })).status, 415)
    assert.equal((await client.call('PUT', `/connections/${id}/settings`, { grades: false }, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
    assert.equal((await client.call('POST', '/pair', {}, { Origin: 'https://evil.example' })).status, 403)
    assert.equal((await app.call('GET', '/status')).body.settings.grades, true)
    // With all three, the change reaches the app's own status, stamped so the app adopts it.
    const changed = await client.call('PUT', `/connections/${id}/settings`, { grades: false, guessGrades: true })
    assert.equal(changed.status, 200)
    const status = (await app.call('GET', '/status')).body
    assert.equal(status.settings.grades, false)
    assert.equal(status.settings.guessGrades, true)
    assert.ok(Date.parse(status.settingsUpdatedAt) > 0)
  } finally {
    await env.close()
  }
})

test('the API only answers on the web host', async () => {
  const env = await start()
  try {
    const response = await fetch(`${env.base}/api/v1/kanti-web/session`, { headers: { 'X-Forwarded-Host': 'fanotes.fasrv.ch' } })
    assert.equal((await response.json()).error, 'fallthrough')
    const health = await fetch(`${env.base}/api/v1/kanti-web/health`, { headers: { 'X-Forwarded-Host': WEB } })
    assert.equal((await health.json()).status, 'ok')
    assert.deepEqual((await browser(env.base).call('GET', '/session')).body, { signedIn: false })
    assert.equal((await browser(env.base).call('GET', '/connections/aaaaaaaaaaaa/snapshot')).status, 401)
  } finally {
    await env.close()
  }
})

test('the app can take a connection back, and a deleted identity disappears', async () => {
  const env = await start()
  try {
    const first = await appIdentity(env.base)
    const second = await appIdentity(env.base)
    await linkSchulnetz(first)
    await linkSchulnetz(second)
    const { client } = await pairBrowser(env.base, [first, second])
    const [listed] = (await first.call('GET', '/web-sessions')).body.sessions
    assert.equal((await first.call('DELETE', `/web-sessions/${listed.id}`)).body.removed, true)
    let session = await client.session()
    assert.deepEqual(session.body.connections.map((item) => item.label), ['Verbindung 2'])
    // Deleting the app identity (removing the connection in the app) ends the browser's access at once.
    assert.equal((await second.call('DELETE', '/guest')).status, 200)
    assert.deepEqual(await readdir(join(env.root, 'web', 'sessions')), [])
    session = await client.session()
    assert.equal(session.status, 401)
    assert.equal('__Host-kanti' in client.jar, false)
    assert.deepEqual(await readdir(join(env.root, 'web', 'sessions')), [])
  } finally {
    await env.close()
  }
})

test('codes expire, are single-use and cannot be walked', async () => {
  let at = Date.parse('2026-11-10T08:00:00Z')
  const env = await start({ clock: () => new Date(at) })
  try {
    const app = await appIdentity(env.base)
    await linkSchulnetz(app)
    const client = browser(env.base)
    const started = await client.call('POST', '/pair')
    at += PAIR_TTL_MS + 1000
    assert.equal((await app.call('GET', `/web-pair?code=${started.body.code}`)).status, 404)
    assert.equal((await client.call('GET', '/pair')).body.status, 'expired')
    // A cancelled pairing is gone for the app too.
    const other = browser(env.base)
    const fresh = await other.call('POST', '/pair')
    assert.equal((await other.call('DELETE', '/pair')).body.status, 'cancelled')
    const identity = await appIdentity(env.base)
    assert.equal((await identity.call('POST', '/web-pair', { code: fresh.body.code, finish: true })).status, 404)
    // Twenty wrong codes from one address, then the address waits, whichever identity asks.
    let last = null
    for (let index = 0; index < 20; index += 1) last = await app.call('GET', `/web-pair?code=ZZZZ-${String(index).padStart(4, '0')}`)
    assert.equal(last.status, 429)
    assert.equal((await identity.call('GET', `/web-pair?code=ZZZZ-9999`)).status, 429)
  } finally {
    await env.close()
  }
})

test('an idle session ends after 30 days; use keeps it alive up to 90', async () => {
  let at = Date.parse('2026-11-10T08:00:00Z')
  const env = await start({ clock: () => new Date(at) })
  try {
    const app = await appIdentity(env.base)
    await linkSchulnetz(app)
    const { client } = await pairBrowser(env.base, [app])
    for (let day = 0; day < 80; day += 20) {
      at += 20 * 24 * 3600 * 1000
      assert.equal((await client.session()).status, 200, `day ${day + 20}`)
    }
    at += 15 * 24 * 3600 * 1000
    assert.equal((await client.session()).status, 401, 'past 90 days')
    const idle = await pairBrowser(env.base, [app])
    at += SESSION_IDLE_MS + 1000
    assert.equal((await idle.client.session()).status, 401)
  } finally {
    await env.close()
  }
})

const registerFaNotes = async (base, email, authKey) => {
  const response = await fetch(`${base}/api/v1/sync/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email,
      authKey,
      kdf: { algorithm: 'pbkdf2-sha256', iterations: 600000, salt: randomBytes(16).toString('base64') },
      vaultKeyWrap: { iv: randomBytes(12).toString('base64'), data: randomBytes(48).toString('base64') },
      device: { name: 'Test', platform: 'android' },
    }),
  })
  assert.equal(response.status, 201)
  return response.json()
}

test('FaNotes sign-in shows the account connection and ends with a password change', async () => {
  const env = await start()
  try {
    const authKey = randomBytes(32).toString('base64')
    const email = `web-${randomBytes(4).toString('hex')}@example.test`
    const account = await registerFaNotes(env.base, email, authKey)
    // The account's school link, as the app stores it for the primary connection.
    await env.schulnetz.linkAccount(account.accountId, {
      mode: 'web', baseUrl: 'https://www.schulnetz-ag.ch/aksa', deviceId: DEVICE, userAgent: 'KantiTest',
      ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-cookie-value' },
    })
    const client = browser(env.base)
    const pre = await client.call('POST', '/prelogin', { email })
    assert.equal(pre.status, 200)
    assert.equal(pre.body.kdf.iterations, 600000)
    // An unknown address gets a stable answer of the same shape.
    const unknown = await client.call('POST', '/prelogin', { email: 'nobody@example.test' })
    assert.deepEqual(Object.keys(unknown.body.kdf).sort(), ['algorithm', 'iterations', 'salt'])
    assert.equal((await client.call('POST', '/login', { email, authKey: randomBytes(32).toString('base64') })).status, 401)
    assert.equal((await client.call('POST', '/login', { email: 'nobody@example.test', authKey })).status, 401)
    assert.equal((await client.call('POST', '/login', { email, authKey }, { Origin: 'https://evil.example' })).status, 403)
    const login = await client.call('POST', '/login', { email, authKey })
    assert.equal(login.status, 200)
    const session = await client.session()
    assert.equal(session.body.account, 'fanotes')
    assert.equal(session.body.connections.length, 1)
    assert.equal(session.body.connections[0].source, 'fanotes')
    assert.equal(session.body.connections[0].linked, true)
    assert.equal(JSON.stringify(session.body).includes(email), false)

    // Password change in the app: every other session ends, this one too.
    const password = await fetch(`${env.base}/api/v1/sync/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${account.token}`, 'X-FaNotes-Account': account.accountId },
      body: JSON.stringify({
        authKey,
        newAuthKey: randomBytes(32).toString('base64'),
        kdf: { algorithm: 'pbkdf2-sha256', iterations: 600000, salt: randomBytes(16).toString('base64') },
        vaultKeyWrap: { iv: randomBytes(12).toString('base64'), data: randomBytes(48).toString('base64') },
      }),
    })
    assert.equal(password.status, 204)
    assert.equal((await client.session()).status, 401)
  } finally {
    await env.close()
  }
})

test('hidden grades: a new mark never reaches the browser until it is revealed', async () => {
  // Changes are stamped with this clock. A live clock's milliseconds can contain the digits 3.5.
  const env = await start({ clock: () => new Date('2026-11-10T12:00:00.000Z') })
  try {
    const app = await appIdentity(env.base)
    await linkSchulnetz(app)
    assert.equal((await app.call('PUT', '/settings', { guessGrades: true })).status, 200)
    const first = [grade('g1', 'Algebra', 5), { ...grade('avg', 'Durchschnitt', 4.75), date: '' }]
    assert.equal((await app.call('PUT', '/snapshot', snapshotWith(first))).status, 200)
    const fresh = grade('g2', 'Geometrie', 3.5, '2026-11-09')
    assert.equal((await app.call('PUT', '/snapshot', snapshotWith([...first, fresh]))).body.changes, 1)
    const hiddenId = gradeTargetId(fresh)
    assert.deepEqual(unrevealedGradeIds((await app.call('GET', '/reveals')).body), [hiddenId])

    const { client, session } = await pairBrowser(env.base, [app])
    const id = session.connections[0].id
    let snapshot = (await client.call('GET', `/connections/${id}/snapshot`)).body
    const shown = snapshot.grades.find((item) => item.title === 'Geometrie')
    assert.equal(shown.hidden, true)
    assert.equal(shown.mark, null)
    // Neither the course average nor a summary row of that course gives it away.
    assert.ok(snapshot.grades.every((item) => item.courseGrade == null))
    assert.equal(snapshot.grades.find((item) => item.title === 'Durchschnitt').mark, null)
    assert.equal(JSON.stringify(snapshot).includes('3.5'), false)
    const changes = (await client.call('GET', `/connections/${id}/changes?since=0`)).body.changes
    assert.ok(changes.length >= 1)
    assert.equal(JSON.stringify(changes).includes('3.5'), false)

    const revealed = await client.call('POST', `/connections/${id}/reveal`, { ids: [hiddenId] })
    assert.deepEqual(revealed.body.hidden, [])
    snapshot = (await client.call('GET', `/connections/${id}/snapshot`)).body
    assert.equal(snapshot.grades.find((item) => item.title === 'Geometrie').mark, 3.5)
    // The app learns the reveal from the shared ledger.
    assert.deepEqual((await app.call('GET', '/reveals')).body.revealed, [hiddenId])
  } finally {
    await env.close()
  }
})

test('a delayed phone upload older than the stored grade read changes nothing; a newer one is taken', async () => {
  const env = await start({ clock: () => new Date('2026-11-10T12:00:00.000Z') })
  try {
    const app = await appIdentity(env.base)
    await linkSchulnetz(app)
    const algebra = grade('g1', 'Algebra', 5)
    const geometry = grade('g2', 'Geometrie', 4, '2026-11-02')
    const stamped = (grades, at) => snapshotWith(grades, { gradesFetchedAt: at })
    const read = async () => (await app.call('GET', '/snapshot', undefined, { 'X-Kanti-Grades': 'history' })).body
    await app.call('PUT', '/snapshot', stamped([algebra, geometry], '2026-11-10T10:00:00.000Z'))
    // The phone read before that and arrives late with fewer grades.
    assert.equal((await app.call('PUT', '/snapshot', stamped([algebra], '2026-11-10T09:00:00.000Z'))).status, 200)
    let body = await read()
    assert.deepEqual(body.grades.map((item) => item.id), ['g1', 'g2'])
    assert.equal(body.gradesFetchedAt, '2026-11-10T10:00:00.000Z')
    assert.equal(body.gradeHistory.some((track) => track.removedAt), false)
    // The app itself sends only fetchedAt, the time of its read: an older one is just as stale.
    const { gradesFetchedAt: _unused, ...appStyle } = snapshotWith([algebra], { fetchedAt: '2026-11-10T09:30:00.000Z' })
    assert.equal((await app.call('PUT', '/snapshot', appStyle)).status, 200)
    body = await read()
    assert.deepEqual(body.grades.map((item) => item.id), ['g1', 'g2'])
    assert.equal(body.gradeHistory.some((track) => track.removedAt), false)
    // A newer upload is taken as before.
    await app.call('PUT', '/snapshot', stamped([algebra], '2026-11-10T11:00:00.000Z'))
    body = await read()
    assert.deepEqual(body.grades.map((item) => item.id), ['g1'])
    assert.equal(body.gradesFetchedAt, '2026-11-10T11:00:00.000Z')
    assert.equal(body.gradeHistory.filter((track) => track.removedAt).length, 1)
  } finally {
    await env.close()
  }
})

test('grade history: versions and removals are stored, served to the app on request and withheld for hidden grades', async () => {
  const env = await start({ clock: () => new Date('2026-11-10T12:00:00.000Z') })
  try {
    const app = await appIdentity(env.base)
    await linkSchulnetz(app)
    const file = join(env.root, 'accounts', app.accountId, 'grade-history.json')
    const algebra = grade('g1', 'Algebra', 5)
    const geometry = grade('g2', 'Geometrie', 4, '2026-11-02')
    await app.call('PUT', '/snapshot', snapshotWith([algebra, geometry]))
    await app.call('PUT', '/snapshot', snapshotWith([{ ...algebra, mark: 4.5 }, geometry]))
    // A partial read (not complete) must not remove anything.
    await app.call('PUT', '/snapshot', snapshotWith([{ ...algebra, mark: 4.5 }], { gradesReadComplete: false }))
    const partial = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(partial.version, 1)
    assert.equal(partial.tracks.some((track) => track.removedAt), false)
    await app.call('PUT', '/snapshot', snapshotWith([{ ...algebra, mark: 4.5 }]))

    // Older apps send no header and see no new field.
    assert.equal('gradeHistory' in (await app.call('GET', '/snapshot')).body, false)
    const served = (await app.call('GET', '/snapshot', undefined, { 'X-Kanti-Grades': 'history' })).body.gradeHistory
    assert.equal(served.length, 2)
    assert.deepEqual(served[0].versions.map((version) => version.mark), [5, 4.5])
    assert.equal(served[0].removedAt, undefined)
    assert.equal(served[1].removedAt, '2026-11-10T12:00:00.000Z')
    assert.equal(served[1].versions[0].mark, 4)

    // The browser gets the same history; a hidden grade keeps every version's mark back, removed or not.
    assert.equal((await app.call('PUT', '/settings', { guessGrades: true })).status, 200)
    const fresh = grade('g3', 'Trigonometrie', 3.5, '2026-11-09')
    await app.call('PUT', '/snapshot', snapshotWith([{ ...algebra, mark: 4.5 }, fresh]))
    await app.call('PUT', '/snapshot', snapshotWith([{ ...algebra, mark: 4.5 }, { ...fresh, mark: 2.5 }]))
    const { client, session } = await pairBrowser(env.base, [app])
    const id = session.connections[0].id
    let history = (await client.call('GET', `/connections/${id}/snapshot`)).body.gradeHistory
    const hidden = history.find((track) => track.title === 'Trigonometrie')
    assert.equal(hidden.hidden, true)
    assert.equal(hidden.versions.length, 2)
    assert.ok(hidden.versions.every((version) => version.mark === null))
    assert.deepEqual(history.find((track) => track.title === 'Algebra').versions.map((version) => version.mark), [5, 4.5])
    assert.deepEqual(history.find((track) => track.title === 'Geometrie').versions.map((version) => version.mark), [4])
    await app.call('PUT', '/snapshot', snapshotWith([{ ...algebra, mark: 4.5 }]))
    history = (await client.call('GET', `/connections/${id}/snapshot`)).body.gradeHistory
    const gone = history.find((track) => track.title === 'Trigonometrie')
    assert.ok(gone.removedAt)
    assert.ok(gone.versions.every((version) => version.mark === null))
    assert.equal(JSON.stringify(history).includes('3.5'), false)
    await client.call('POST', `/connections/${id}/reveal`, { ids: [gradeTargetId(fresh)] })
    history = (await client.call('GET', `/connections/${id}/snapshot`)).body.gradeHistory
    assert.deepEqual(history.find((track) => track.title === 'Trigonometrie').versions.map((version) => version.mark), [3.5, 2.5])

    // It goes away with the rest of the guest's school data.
    assert.equal((await app.call('DELETE', '/link')).status, 200)
    await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' })
  } finally {
    await env.close()
  }
})

test('the app hides grades it still hides when it pairs', async () => {
  const env = await start()
  try {
    const app = await appIdentity(env.base)
    await linkSchulnetz(app)
    await app.call('PUT', '/settings', { guessGrades: true })
    const hiddenGrade = grade('g7', 'Funktionen', 6)
    await app.call('PUT', '/snapshot', snapshotWith([hiddenGrade]))
    const client = browser(env.base)
    const started = await client.call('POST', '/pair')
    await app.call('POST', '/web-pair', { code: started.body.code, finish: true, unrevealed: [gradeTargetId(hiddenGrade)] })
    await client.call('GET', '/pair')
    const session = await client.session()
    const snapshot = (await client.call('GET', `/connections/${session.body.connections[0].id}/snapshot`)).body
    assert.equal(snapshot.grades[0].mark, null)
  } finally {
    await env.close()
  }
})

test('a TAM connection is a device link: never polled, never pushed, shown in the browser', async () => {
  const env = await start()
  try {
    const tam = await appIdentity(env.base)
    tam.provider = 'tam'
    assert.equal((await tam.call('PUT', '/link', { mode: 'device', provider: 'tam', baseUrl: 'https://evil.example/bmz', deviceId: DEVICE })).status, 400)
    const linked = await tam.call('PUT', '/link', { mode: 'device', provider: 'tam', baseUrl: 'intranet.tam.ch/bmz/timetable', deviceId: DEVICE })
    assert.equal(linked.status, 200)
    assert.equal(linked.body.mode, 'device')
    assert.equal(linked.body.provider, 'tam')
    assert.equal(linked.body.baseUrl, 'https://intranet.tam.ch/bmz')
    assert.equal((await tam.call('PUT', '/push-token', { token: 'f'.repeat(40) })).status, 200)
    assert.deepEqual(await env.schulnetz.pollAccount(tam.accountId), { skipped: true })
    await tam.call('PUT', '/snapshot', snapshotWith([grade('t1', 'Aufsatz', 5)]))
    await tam.call('PUT', '/snapshot', snapshotWith([grade('t1', 'Aufsatz', 5), grade('t2', 'Vortrag', 5.5, '2026-11-08')]))
    assert.equal(env.pushes.length, 0)
    const link = JSON.parse(await readFile(join(env.root, 'accounts', tam.accountId, 'link.json'), 'utf8'))
    assert.equal(link.sso, undefined)
    const { client, session } = await pairBrowser(env.base, [tam])
    assert.equal(session.connections[0].provider, 'tam')
    const id = session.connections[0].id
    assert.equal((await client.call('GET', `/connections/${id}/snapshot`)).body.grades.length, 2)
    assert.ok((await client.call('GET', `/connections/${id}/changes?since=0`)).body.changes.some((change) => change.category === 'grade'))

    // A Schulnetz link with sealed cookies is never replaced by a device link.
    const school = await appIdentity(env.base)
    await linkSchulnetz(school)
    assert.equal((await school.call('PUT', '/link', { mode: 'device', provider: 'tam', baseUrl: 'bmz', deviceId: DEVICE })).status, 409)
  } finally {
    await env.close()
  }
})

test('a browser can pair again to add a connection, at most six', async () => {
  const env = await start()
  try {
    const apps = []
    for (let index = 0; index < 7; index += 1) {
      const app = await appIdentity(env.base)
      await linkSchulnetz(app)
      apps.push(app)
    }
    const { client } = await pairBrowser(env.base, apps.slice(0, 2))
    await pairBrowser(env.base, apps.slice(2, 6), client)
    assert.equal((await client.session()).body.connections.length, 6)
    await pairBrowser(env.base, [apps[6]], client)
    assert.equal((await client.session()).body.connections.length, 6)
    // Rename and remove only change this browser.
    const session = (await client.session()).body
    const renamed = await client.call('PATCH', `/connections/${session.connections[0].id}`, { label: '  Mein   Konto  ' })
    assert.equal(renamed.body.label, 'Mein Konto')
    assert.equal((await client.call('DELETE', `/connections/${session.connections[1].id}`)).body.removed, true)
    assert.equal((await client.session()).body.connections.length, 5)
    assert.equal((await apps[1].call('GET', '/status')).body.linked, true)
    assert.equal((await client.call('POST', '/logout')).body.signedOut, true)
    assert.equal((await client.session()).status, 401)
  } finally {
    await env.close()
  }
})

test('shared helpers behave like the app', () => {
  assert.equal(tamSchoolRoot('BMZ'), 'https://intranet.tam.ch/bmz')
  assert.equal(tamSchoolRoot('https://intranet.tam.ch/auth/azure'), null)
  assert.equal(tamSchoolRoot('http://intranet.tam.ch/bmz'), null)
  assert.deepEqual(newGradeTargetIds([
    { id: 'a', category: 'grade', targetIds: ['x', 'y'] },
    { id: 'b', category: 'grade', targetId: 'z' },
    { id: 'probe:1', category: 'grade', targetId: 'p' },
    { id: 'c', category: 'exam', targetId: 'e' },
  ]), ['x', 'y', 'z'])
  const merged = mergeRevealLedger({ hidden: ['a'], revealed: [] }, { hidden: ['b', 'a'], revealed: ['a', '../x'] })
  assert.deepEqual(merged, { version: 1, hidden: ['b', 'a'], revealed: ['a'] })
  assert.deepEqual(unrevealedGradeIds(merged), ['b'])
  const view = webGradeView([grade('g1', 'A', 5), { ...grade('g2', 'B', 4), courseId: 'D-1', course: 'Deutsch' }], [gradeTargetId(grade('g1', 'A', 5))], true)
  assert.equal(view[0].mark, null)
  assert.equal(view[1].mark, 4)
  assert.equal(view[1].courseGrade, 4.75)
  assert.equal(webGradeView([grade('g1', 'A', 5)], [gradeTargetId(grade('g1', 'A', 5))], false)[0].mark, 5)
})

test.after(async () => {
  await rm(syncDir, { recursive: true, force: true })
  await writeFile(join(tmpdir(), '.kanti-web-test-done'), '').catch(() => undefined)
})

test('the other direction: the app shows a code, the browser types it in (also on a phone)', async () => {
  const env = await start()
  try {
    const phone = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
    const app = await appIdentity(env.base)
    assert.equal((await linkSchulnetz(app)).status, 200)
    const offer = await app.call('POST', '/web-pair/offer', {})
    assert.equal(offer.status, 200)
    assert.match(offer.body.code, /^[0-9A-HJKMNP-TV-Z]{8}$/u)
    const client = browser(env.base, phone)
    // Not approved yet: the browser is told to confirm in the app.
    assert.equal((await client.call('POST', '/pair/claim', { code: offer.body.code })).status, 409)
    // An app cannot look an offer up as if a browser waited for it.
    assert.equal((await app.call('GET', `/web-pair?code=${offer.body.code}`)).status, 404)
    assert.equal((await app.call('POST', '/web-pair', { code: offer.body.code, connectionId: 'c0', label: 'Kanti', provider: 'schulnetz', finish: true })).status, 200)
    // Typed with a dash, lower case and a misread O: still the same code.
    const typed = `${offer.body.code.slice(0, 4)}-${offer.body.code.slice(4)}`.toLowerCase().replace(/0/gu, 'o')
    const claimed = await client.call('POST', '/pair/claim', { code: typed })
    assert.equal(claimed.status, 200, JSON.stringify(claimed.body))
    assert.equal(claimed.body.added, 1)
    const session = await client.session()
    assert.equal(session.status, 200)
    assert.equal(session.body.connections.length, 1)
    // Single use; a foreign origin is refused; wrong codes are counted.
    assert.equal((await client.call('POST', '/pair/claim', { code: offer.body.code })).status, 404)
    assert.equal((await browser(env.base, phone).call('POST', '/pair/claim', { code: offer.body.code }, { Origin: 'https://evil.example' })).status, 403)
    const walker = browser(env.base, phone)
    let last = 0
    for (let index = 0; index < 22; index += 1) last = (await walker.call('POST', '/pair/claim', { code: 'ZZZZZZZZ' })).status
    assert.equal(last, 429)
  } finally {
    await env.close()
  }
})

test('the phone’s own read errors stay with the phone when the server reads the school itself', async () => {
  const env = await start()
  try {
    const app = await appIdentity(env.base)
    assert.equal((await linkSchulnetz(app)).status, 200)
    const upload = await app.call('PUT', '/snapshot', snapshotWith([grade('g1', 'Probe', 5)], { readErrors: Array(10).fill('Laden fehlgeschlagen') }))
    assert.equal(upload.status, 200)
    const { client } = await pairBrowser(env.base, [app])
    const id = (await client.session()).body.connections[0].id
    const snapshot = await client.call('GET', `/connections/${id}/snapshot`)
    assert.equal(snapshot.status, 200)
    assert.deepEqual(snapshot.body.readErrors, [])
    assert.equal(snapshot.body.deviceReadErrors.length, 10)
  } finally {
    await env.close()
  }
})

test('list queries reject garbage, and limit pages a long list without changing the default', async () => {
  const classes = Array.from({ length: 5 }, (_, index) => ({ code: `G26${String.fromCharCode(65 + index)}`, teacher: 'Probe' }))
  const rooms = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3']
  const env = await start({
    timetables: {
      summary: async () => ({ available: true, uploadedAt: '2026-11-01T00:00:00.000Z', semester: '2026/27', classes, rooms }),
    },
  })
  try {
    const app = await appIdentity(env.base)
    assert.equal((await linkSchulnetz(app)).status, 200)
    const lines = Array.from({ length: 8 }, (_, index) => JSON.stringify({
      id: `msg-${index}`,
      revision: index + 1,
      category: 'message',
      title: `Hinweis ${index}`,
      body: 'synthetic',
      at: '2026-11-10T08:00:00.000Z',
      target: 'messages',
      targetId: `m${index}`,
      courseId: '',
    }))
    await writeFile(join(env.root, 'accounts', app.accountId, 'changes.jsonl'), `${lines.join('\n')}\n`)
    const { client, session } = await pairBrowser(env.base, [app])
    const id = session.connections[0].id
    const full = await client.call('GET', `/connections/${id}/changes?since=0`)
    assert.equal(full.status, 200)
    assert.ok(full.body.changes.length >= 5)
    assert.deepEqual(Object.keys(full.body), ['changes'])

    const badSince = await client.call('GET', `/connections/${id}/changes?since=foo`)
    assert.equal(badSince.status, 400)
    assert.deepEqual(Object.keys(badSince.body), ['error'])
    assert.equal((await client.call('GET', `/connections/${id}/changes?since=-1`)).status, 400)
    assert.equal((await client.call('GET', `/connections/${id}/changes?since=1.5`)).status, 400)
    assert.equal((await client.call('GET', `/connections/${id}/changes?since=0&since=1`)).status, 400)
    assert.equal((await client.call('GET', `/connections/${id}/changes?since=0&limit=0`)).status, 400)
    assert.equal((await client.call('GET', `/connections/${id}/changes?since=0&limit=101`)).status, 400)
    assert.equal((await client.call('GET', `/connections/${id}/changes?since=0&offset=1`)).status, 400)

    const page = await client.call('GET', `/connections/${id}/changes?since=0&limit=2`)
    assert.equal(page.status, 200)
    assert.equal(page.body.changes.length, 2)
    assert.equal(page.body.total, full.body.changes.length)
    assert.equal(page.body.next, 2)
    assert.deepEqual(page.body.changes, full.body.changes.slice(0, 2))
    const last = await client.call('GET', `/connections/${id}/changes?since=0&limit=100&offset=${full.body.changes.length - 1}`)
    assert.equal(last.body.changes.length, 1)
    assert.equal(last.body.next, null)
    const none = await client.call('GET', `/connections/${id}/changes?since=999999`)
    assert.deepEqual(none.body, { changes: [] })

    const summary = await client.call('GET', `/connections/${id}/timetables`)
    assert.equal(summary.body.classes.length, 5)
    assert.equal(summary.body.rooms.length, 6)
    assert.equal(summary.body.classTotal, undefined)
    const timetablePage = await client.call('GET', `/connections/${id}/timetables?limit=2&offset=2`)
    assert.equal(timetablePage.body.classes.length, 2)
    assert.equal(timetablePage.body.rooms.length, 2)
    assert.equal(timetablePage.body.classTotal, 5)
    assert.equal(timetablePage.body.roomTotal, 6)
    assert.equal(timetablePage.body.next, 4)
    assert.equal((await client.call('GET', `/connections/${id}/timetables?limit=2&offset=4`)).body.next, null)
    assert.equal((await client.call('GET', `/connections/${id}/timetables?limit=no`)).status, 400)

    const badType = await client.call('GET', `/connections/${id}/commute/connections?from=Brugg&to=Aarau&timeType=sideways`)
    assert.equal(badType.status, 400)
    assert.equal(typeof badType.body.error, 'string')
    assert.equal((await client.call('GET', `/connections/${id}/commute/stops?q=${'a'.repeat(61)}`)).status, 400)
    assert.equal((await client.call('GET', `/connections/${id}/commute/board?route=not-a-route`)).status, 400)
    assert.equal((await client.call('GET', `/connections/${id}/commute/trips?route=abcdefabcdef&at=tomorrow&timeType=depart`)).status, 400)
    assert.equal((await client.call('GET', `/connections/${id}/commute/connections?from=Brugg&to=Aarau&via=1&via=2&via=3`)).status, 400)

    const reveals = await client.call('GET', `/connections/${id}/reveals`)
    const badReveal = await client.call('POST', `/connections/${id}/reveal`, { ids: ['../secret'] })
    assert.equal(badReveal.status, 400)
    assert.deepEqual(Object.keys(badReveal.body), ['error'])
    assert.deepEqual((await client.call('GET', `/connections/${id}/reveals`)).body, reveals.body)
    const tooMany = Array.from({ length: 201 }, (_, index) => `g${index}`)
    assert.equal((await client.call('POST', `/connections/${id}/reveal`, { ids: tooMany })).status, 400)
    assert.equal((await client.call('GET', `/connections/${id}/nope`)).body.error, 'Diesen Endpunkt gibt es nicht.')
  } finally {
    await env.close()
  }
})

test('a request is logged as JSON with a request id and without cookies or the query', async () => {
  const lines = []
  const jsonLog = createServiceLog('kanti-web', (line) => lines.push(line), () => new Date('2026-11-15T11:00:00.000Z'))
  const env = await start({ jsonLog })
  try {
    const health = await fetch(`${env.base}/api/v1/kanti-web/health`, {
      headers: {
        'X-Forwarded-Host': WEB,
        'X-Request-Id': 'req-1234.ok',
        Cookie: 'session=secret-cookie',
        Authorization: 'Bearer secret-token',
      },
    })
    assert.equal(health.status, 200)
    assert.equal(health.headers.get('x-request-id'), 'req-1234.ok')
    assert.equal(lines.length, 1)
    const row = JSON.parse(lines[0])
    assert.equal(row.service, 'kanti-web')
    assert.equal(row.level, 'info')
    assert.equal(row.requestId, 'req-1234.ok')
    assert.equal(row.method, 'GET')
    assert.equal(row.route, '/api/v1/kanti-web/health')
    assert.equal(row.status, 200)
    assert.equal(typeof row.ms, 'number')
    assert.equal(lines[0].includes('secret'), false)

    lines.length = 0
    const changes = await fetch(`${env.base}/api/v1/kanti-web/connections/abcdefabcdef/changes?since=foo&token=secret-token`, {
      headers: {
        'X-Forwarded-Host': WEB,
        Cookie: 'session=secret-cookie',
        Authorization: 'Bearer secret-token',
      },
    })
    assert.equal(changes.status, 401)
    assert.equal(lines.length, 1)
    const denied = JSON.parse(lines[0])
    assert.equal(denied.route, '/api/v1/kanti-web/connections/:id/changes')
    assert.equal(denied.status, 401)
    assert.equal(denied.level, 'info')
    assert.match(denied.requestId, /^[a-f0-9]{16}$/u)
    assert.equal(lines[0].includes('?'), false)
    assert.equal(lines[0].includes('secret'), false)
    assert.equal(lines[0].includes('abcdef'), false)
    assert.equal(changes.headers.get('x-request-id'), denied.requestId)
  } finally {
    await env.close()
  }
})

test('an unreadable session file is kept and the browser cookie stays', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kanti-web-read-'))
  const store = createKantiWebStore({ root, now: () => new Date('2026-11-15T12:00:00.000Z') })
  const sessions = join(store.root, 'sessions')
  const pairings = join(store.root, 'pairings')
  let sessionFile
  let pairingFile
  try {
    const created = await store.createSession('Browser', [])
    sessionFile = join(sessions, `${created.hash}.json`)
    const before = await readFile(sessionFile)
    const pairing = await store.createPairing('Browser')
    assert.equal(typeof pairing.code, 'string')
    const pairingNames = await readdir(pairings)
    assert.equal(pairingNames.length, 1)
    pairingFile = join(pairings, pairingNames[0])
    const pairingBefore = await readFile(pairingFile)
    const stale = await store.createSession('Old', [])
    const staleFile = join(sessions, `${stale.hash}.json`)
    const staleJson = JSON.parse(await readFile(staleFile, 'utf8'))
    staleJson.expiresAt = '2020-01-01T00:00:00.000Z'
    await writeFile(staleFile, JSON.stringify(staleJson))

    await chmod(sessionFile, 0o000)
    await chmod(pairingFile, 0o000)
    await assert.rejects(() => store.sessionFromToken(created.token), { code: 'EACCES' })
    await assert.rejects(() => store.updateSession(created.hash, (session) => ({ ...session, browser: 'Other' })), { code: 'EACCES' })
    const reread = createKantiWebStore({ root, now: () => new Date('2026-11-15T12:00:00.000Z') })
    assert.deepEqual(await reread.sessionsFor('none'), [])
    await store.sweep(true)
    assert.equal((await readdir(sessions)).includes(`${stale.hash}.json`), false)
    await chmod(sessionFile, 0o600)
    await chmod(pairingFile, 0o600)
    assert.deepEqual(await readFile(sessionFile), before)
    assert.deepEqual(await readFile(pairingFile), pairingBefore)
    assert.equal((await store.sessionFromToken(created.token)).session.browser, 'Browser')

    await writeFile(staleFile, '{')
    await store.sweep(true)
    assert.equal((await readdir(sessions)).includes(`${stale.hash}.json`), false)
  } finally {
    if (sessionFile) await chmod(sessionFile, 0o600).catch(() => undefined)
    if (pairingFile) await chmod(pairingFile, 0o600).catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  }

  const env = await start({ clock: () => new Date('2026-11-15T12:00:00.000Z') })
  let liveFile
  try {
    const app = await appIdentity(env.base)
    const created = await env.store.createSession('Browser', [env.store.newConnection({
      accountId: app.accountId,
      provider: 'schulnetz',
      label: 'Schule',
      baseUrl: '',
      source: 'pair',
    })])
    liveFile = join(env.store.root, 'sessions', `${created.hash}.json`)
    const before = await readFile(liveFile)
    const client = browser(env.base)
    client.jar[SESSION_COOKIE] = created.token
    await chmod(liveFile, 0o000)
    const during = await client.call('GET', '/session')
    assert.equal(during.status, 500)
    assert.equal(during.body.error, 'Kanti+ ist vorübergehend nicht erreichbar.')
    assert.equal(client.jar[SESSION_COOKIE], created.token)
    await env.store.sweep(true)
    await chmod(liveFile, 0o600)
    assert.deepEqual(await readFile(liveFile), before)
    const after = await client.session()
    assert.equal(after.status, 200)
    assert.equal(after.body.signedIn, true)
    assert.equal(after.body.browser, 'Browser')
  } finally {
    if (liveFile) await chmod(liveFile, 0o600).catch(() => undefined)
    await env.close()
  }
})

test('a failed session replace removes its temporary file and keeps the session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kanti-web-write-'))
  const store = createKantiWebStore({ root, now: () => new Date('2026-11-15T12:00:00.000Z') })
  const sessions = join(store.root, 'sessions')
  try {
    const created = await store.createSession('Browser', [])
    const file = join(sessions, `${created.hash}.json`)
    const before = await readFile(file, 'utf8')
    await chmod(sessions, 0o500)
    await assert.rejects(() => store.updateSession(created.hash, (session) => ({ ...session, browser: 'Other' })), { code: 'EACCES' })
    await chmod(sessions, 0o700)
    assert.equal(await readFile(file, 'utf8'), before)
    assert.equal((await readdir(sessions)).some((name) => name.endsWith('.tmp')), false)
    assert.equal(before.includes('Other'), false)
  } finally {
    await chmod(sessions, 0o700).catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  }
})

test('an unreadable account keeps the browser session', async () => {
  const env = await start({ clock: () => new Date('2026-11-15T12:00:00.000Z') })
  let guestFile
  try {
    const app = await appIdentity(env.base)
    const paired = await pairBrowser(env.base, [app])
    guestFile = join(env.root, 'accounts', app.accountId, 'guest.json')
    const guestBefore = await readFile(guestFile)
    const sessions = join(env.store.root, 'sessions')
    const [sessionName] = await readdir(sessions)
    const sessionBefore = await readFile(join(sessions, sessionName))
    await chmod(guestFile, 0o000)
    const during = await paired.client.session()
    assert.equal(during.status, 200)
    assert.equal(during.body.signedIn, true)
    assert.equal(during.body.connections.length, 1)
    assert.equal(typeof paired.client.jar[SESSION_COOKIE], 'string')
    await chmod(guestFile, 0o600)
    assert.deepEqual(await readFile(guestFile), guestBefore)
    assert.deepEqual(await readFile(join(sessions, sessionName)), sessionBefore)
    const gone = await env.store.createSession('Browser', [env.store.newConnection({
      accountId: 'a'.repeat(32),
      provider: 'schulnetz',
      label: 'Weg',
      baseUrl: '',
      source: 'pair',
    })])
    const other = browser(env.base)
    other.jar[SESSION_COOKIE] = gone.token
    const dropped = await other.session()
    assert.equal(dropped.status, 401)
    assert.equal(other.jar[SESSION_COOKIE], undefined)
    const left = await readdir(sessions)
    assert.equal(left.includes(`${gone.hash}.json`), false)
    assert.equal(left.includes(sessionName), true)
  } finally {
    if (guestFile) await chmod(guestFile, 0o600).catch(() => undefined)
    await env.close()
  }
})

test('a browser session that is not the known shape is left in place', async () => {
  const env = await start({ clock: () => new Date('2026-11-15T12:00:00.000Z') })
  try {
    const created = await env.store.createSession('Browser', [env.store.newConnection({
      accountId: 'b'.repeat(32),
      provider: 'schulnetz',
      label: 'Bleibt',
      baseUrl: '',
      source: 'pair',
    })])
    const file = join(env.store.root, 'sessions', `${created.hash}.json`)
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    parsed.v = 2
    const stored = `${JSON.stringify(parsed)}\n`
    await writeFile(file, stored)
    const client = browser(env.base)
    client.jar[SESSION_COOKIE] = created.token
    const result = await client.call('GET', '/session')
    assert.equal(result.status, 500)
    assert.equal(client.jar[SESSION_COOKIE], created.token)
    assert.equal(await readFile(file, 'utf8'), stored)
    await env.store.sweep(true)
    assert.equal(await readFile(file, 'utf8'), stored)
    const expired = await env.store.createSession('Browser', [])
    const expiredFile = join(env.store.root, 'sessions', `${expired.hash}.json`)
    const old = JSON.parse(await readFile(expiredFile, 'utf8'))
    old.expiresAt = '2020-01-01T00:00:00.000Z'
    old.maxUntil = '2020-01-01T00:00:00.000Z'
    await writeFile(expiredFile, JSON.stringify(old))
    await env.store.sweep(true)
    await assert.rejects(readFile(expiredFile), (error) => error?.code === 'ENOENT')
    assert.equal(await readFile(file, 'utf8'), stored)
  } finally {
    await env.close()
  }
})

test('a browser session whose version is not a number is left in place', async () => {
  const env = await start({ clock: () => new Date('2026-11-15T12:00:00.000Z') })
  try {
    const created = await env.store.createSession('Browser', [env.store.newConnection({
      accountId: 'c'.repeat(32),
      provider: 'schulnetz',
      label: 'Bleibt',
      baseUrl: '',
      source: 'pair',
    })])
    const file = join(env.store.root, 'sessions', `${created.hash}.json`)
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    parsed.v = '2'
    const stored = `${JSON.stringify(parsed)}\n`
    await writeFile(file, stored)
    const client = browser(env.base)
    client.jar[SESSION_COOKIE] = created.token
    const result = await client.call('GET', '/session')
    assert.equal(result.status, 500)
    assert.equal(client.jar[SESSION_COOKIE], created.token)
    assert.equal(await readFile(file, 'utf8'), stored)
    await env.store.sweep(true)
    assert.equal(await readFile(file, 'utf8'), stored)
  } finally {
    await env.close()
  }
})

test('a browser session whose connections are not connections is left in place', async () => {
  const env = await start({ clock: () => new Date('2026-11-16T12:00:00.000Z') })
  try {
    const app = await appIdentity(env.base)
    const created = await env.store.createSession('Browser', [env.store.newConnection({
      accountId: app.accountId,
      provider: 'schulnetz',
      label: 'Bleibt',
      baseUrl: '',
      source: 'pair',
    })])
    const file = join(env.store.root, 'sessions', `${created.hash}.json`)
    const valid = await readFile(file, 'utf8')
    const parsed = JSON.parse(valid)
    const client = browser(env.base)
    client.jar[SESSION_COOKIE] = created.token
    const opened = await client.session()
    assert.equal(opened.status, 200)
    assert.equal(opened.body.connections.length, 1)
    assert.equal(await readFile(file, 'utf8'), valid)
    const keep = async (value) => {
      const stored = JSON.stringify(value)
      await writeFile(file, stored)
      const result = await client.call('GET', '/session')
      assert.equal(result.status, 500)
      assert.equal(client.jar[SESSION_COOKIE], created.token)
      assert.equal(await readFile(file, 'utf8'), stored)
      await assert.rejects(
        () => env.store.revoke(app.accountId, created.session.publicId),
        (error) => error?.code === 'EBADMSG',
      )
      assert.equal(await readFile(file, 'utf8'), stored)
      await env.store.sweep(true)
      assert.equal(await readFile(file, 'utf8'), stored)
    }
    await keep({ ...parsed, connections: 'kept' })
    await keep({ ...parsed, connections: null })
    await keep({ ...parsed, connections: [{ kept: true }] })
    await keep({ ...parsed, connections: [...parsed.connections, { kept: true }] })
    await keep({ ...parsed, fanotes: 'kept' })
    await keep({ ...parsed, fanotes: { kept: true } })
    await writeFile(file, valid)
    const restored = await client.session()
    assert.equal(restored.status, 200)
    assert.equal(restored.body.connections.length, 1)
    assert.equal(await readFile(file, 'utf8'), valid)
    await writeFile(file, JSON.stringify({ ...parsed, connections: [] }))
    const dropped = await client.session()
    assert.equal(dropped.status, 401)
    assert.equal(client.jar[SESSION_COOKIE], undefined)
    await assert.rejects(readFile(file), (error) => error?.code === 'ENOENT')
  } finally {
    await env.close()
  }
})

test('a browser session whose expiry is not a time is left in place', async () => {
  const env = await start({ clock: () => new Date('2026-11-16T12:00:00.000Z') })
  try {
    const app = await appIdentity(env.base)
    const created = await env.store.createSession('Browser', [env.store.newConnection({
      accountId: app.accountId,
      provider: 'schulnetz',
      label: 'Bleibt',
      baseUrl: '',
      source: 'pair',
    })])
    const file = join(env.store.root, 'sessions', `${created.hash}.json`)
    const valid = await readFile(file, 'utf8')
    const parsed = JSON.parse(valid)
    const client = browser(env.base)
    client.jar[SESSION_COOKIE] = created.token
    const opened = await client.session()
    assert.equal(opened.status, 200)
    assert.equal(opened.body.connections.length, 1)
    assert.equal(await readFile(file, 'utf8'), valid)
    const keep = async (value) => {
      const stored = JSON.stringify(value)
      await writeFile(file, stored)
      const result = await client.call('GET', '/session')
      assert.equal(result.status, 500)
      assert.equal(client.jar[SESSION_COOKIE], created.token)
      assert.equal(await readFile(file, 'utf8'), stored)
      await env.store.sweep(true)
      assert.equal(await readFile(file, 'utf8'), stored)
    }
    await keep({ ...parsed, expiresAt: 'tomorrow' })
    await keep({ ...parsed, expiresAt: 1_700_000_000_000 })
    await keep({ ...parsed, maxUntil: 'later' })
    await keep({ ...parsed, maxUntil: 1 })
    await writeFile(file, valid)
    const restored = await client.session()
    assert.equal(restored.status, 200)
    assert.equal(restored.body.connections.length, 1)
    assert.equal(await readFile(file, 'utf8'), valid)
    const blank = { ...parsed, expiresAt: '' }
    await writeFile(file, JSON.stringify(blank))
    const ended = await client.session()
    assert.equal(ended.status, 401)
    assert.equal(client.jar[SESSION_COOKIE], undefined)
    await assert.rejects(readFile(file), (error) => error?.code === 'ENOENT')
    const expired = await env.store.createSession('Browser', [env.store.newConnection({
      accountId: app.accountId,
      provider: 'schulnetz',
      label: 'Weg',
      baseUrl: '',
      source: 'pair',
    })])
    const expiredFile = join(env.store.root, 'sessions', `${expired.hash}.json`)
    const old = JSON.parse(await readFile(expiredFile, 'utf8'))
    old.expiresAt = '2020-01-01T00:00:00.000Z'
    old.maxUntil = '2020-01-01T00:00:00.000Z'
    await writeFile(expiredFile, JSON.stringify(old))
    await env.store.sweep(true)
    await assert.rejects(readFile(expiredFile), (error) => error?.code === 'ENOENT')
  } finally {
    await env.close()
  }
})

test('a claimed pairing does not keep a connection id from the code', async () => {
  const env = await start({ clock: () => new Date('2026-11-15T12:00:00.000Z') })
  try {
    const offer = await env.store.createOffer()
    const pairings = join(env.store.root, 'pairings')
    const [name] = await readdir(pairings)
    const file = join(pairings, name)
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    const accountId = 'a'.repeat(32)
    parsed.finished = true
    parsed.connections = [{ accountId, id: 'not-a-connection', provider: 'tam', label: '  TAM  ', baseUrl: 'https://school.example' }]
    await writeFile(file, JSON.stringify(parsed))
    const claimed = await env.store.claimOffer(offer.code, 'Browser', null)
    assert.equal(claimed.added, 1)
    const [connection] = claimed.session.connections
    assert.match(connection.id, /^[a-f0-9]{12}$/u)
    assert.equal(connection.provider, 'tam')
    assert.equal(connection.label, 'TAM')
    assert.equal(connection.baseUrl, 'https://school.example')
    assert.equal(connection.source, 'pair')
    await assert.rejects(readFile(file), (error) => error?.code === 'ENOENT')
  } finally {
    await env.close()
  }
})

test('a pairing code whose connections are not a list is left in place', async () => {
  const env = await start({ clock: () => new Date('2026-11-15T12:00:00.000Z') })
  try {
    const offer = await env.store.createOffer()
    const pairings = join(env.store.root, 'pairings')
    const [name] = await readdir(pairings)
    const file = join(pairings, name)
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    const keep = async (value) => {
      const stored = `${JSON.stringify(value)}\n`
      await writeFile(file, stored)
      await assert.rejects(() => env.store.lookupPairing(offer.code), (error) => error?.code === 'EBADMSG')
      await env.store.sweep(true)
      assert.equal(await readFile(file, 'utf8'), stored)
    }
    await keep({ ...parsed, connections: { accountId: 'd'.repeat(32) } })
    await keep({ ...parsed, finished: 'yes' })
    await keep({ ...parsed, connections: [{ accountId: 'not-an-id' }] })
  } finally {
    await env.close()
  }
})

test('a pairing code of another version is left in place', async () => {
  const env = await start({ clock: () => new Date('2026-11-15T12:00:00.000Z') })
  try {
    const offer = await env.store.createOffer()
    const pairings = join(env.store.root, 'pairings')
    const [name] = await readdir(pairings)
    const file = join(pairings, name)
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    parsed.v = '2'
    parsed.expiresAt = '2020-01-01T00:00:00.000Z'
    parsed.connections = [{ accountId: 'd'.repeat(32), kept: true }]
    const stored = `${JSON.stringify(parsed)}\n`
    await writeFile(file, stored)
    await assert.rejects(() => env.store.lookupPairing(offer.code), (error) => error?.code === 'EBADMSG')
    await env.store.sweep(true)
    assert.equal(await readFile(file, 'utf8'), stored)
    const odd = await env.store.createOffer()
    const oddName = (await readdir(pairings)).find((item) => item !== name)
    const oddFile = join(pairings, oddName)
    const oddParsed = JSON.parse(await readFile(oddFile, 'utf8'))
    const oddStored = `${JSON.stringify({ ...oddParsed, expiresAt: 'tomorrow' })}\n`
    await writeFile(oddFile, oddStored)
    await assert.rejects(() => env.store.lookupPairing(odd.code), (error) => error?.code === 'EBADMSG')
    await env.store.sweep(true)
    assert.equal(await readFile(oddFile, 'utf8'), oddStored)
    assert.equal(await readFile(file, 'utf8'), stored)
    const expired = await env.store.createOffer()
    const names = await readdir(pairings)
    const expiredName = names.find((item) => item !== name && item !== oddName)
    const expiredFile = join(pairings, expiredName)
    const old = JSON.parse(await readFile(expiredFile, 'utf8'))
    old.expiresAt = '2020-01-01T00:00:00.000Z'
    await writeFile(expiredFile, JSON.stringify(old))
    await env.store.sweep(true)
    await assert.rejects(readFile(expiredFile), (error) => error?.code === 'ENOENT')
    assert.equal(await readFile(file, 'utf8'), stored)
  } finally {
    await env.close()
  }
})

test('a pairing claim reports only the connections it really added, and a full session makes room for a FaNotes sign-in', async () => {
  const env = await start({ clock: () => new Date('2026-11-15T12:00:00.000Z') })
  try {
    const own = (index) => env.store.newConnection({ accountId: String(index).repeat(32), provider: 'schulnetz', label: `K${index}`, baseUrl: '', source: 'pair' })
    const created = await env.store.createSession('Browser', [1, 2, 3, 4, 5].map(own))
    const offer = await env.store.createOffer()
    const pairings = join(env.store.root, 'pairings')
    const [name] = await readdir(pairings)
    const file = join(pairings, name)
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    parsed.finished = true
    parsed.connections = [
      { accountId: '1'.repeat(32), provider: 'tam', label: 'Known', baseUrl: 'https://school.example' },
      { accountId: '8'.repeat(32), provider: 'tam', label: 'New A', baseUrl: 'https://school.example' },
      { accountId: '9'.repeat(32), provider: 'tam', label: 'New B', baseUrl: 'https://school.example' },
    ]
    await writeFile(file, JSON.stringify(parsed))
    const claimed = await env.store.claimOffer(offer.code, 'Browser', { hash: created.hash })
    assert.equal(claimed.session.connections.length, 6)
    assert.equal(claimed.added, 1)
    const entry = { accountId: 'f'.repeat(32), provider: 'schulnetz', label: 'Schulnetz', baseUrl: '', source: 'fanotes' }
    const full = { connections: claimed.session.connections }
    assert.equal(env.store.mergeConnections(full, [entry]).some((item) => item.accountId === entry.accountId), false)
    const roomy = env.store.mergeConnections(full, [entry], { makeRoom: true })
    assert.equal(roomy.length, 6)
    assert.equal(roomy.some((item) => item.accountId === entry.accountId), true)
    assert.equal(roomy.some((item) => item.id === full.connections[0].id), false)
  } finally {
    await env.close()
  }
})
