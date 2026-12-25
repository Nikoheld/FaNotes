// Pull-to-refresh reads on the server (POST /refresh), the next read after new cookies, failed reads
// that must not look fresh, and the silent "heal" asks while the server's sign-in stays broken.
// Synthetic data only; the fake Schulnetz answers GET only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { randomBytes } from 'node:crypto'
import { createSchulnetzRuntime } from './schulnetz-api.mjs'
import { HEAL_ASK_GAPS_MS, READ_NOW_FRESH_MS, healAskDue } from './schulnetz-logic.mjs'

const BASE = 'https://www.schulnetz-ag.ch/aksa'
const DEVICE = '0123456789abcdef01234567'
const TOKEN = `${'e'.repeat(40)}:APA91b${'y'.repeat(120)}`

const response = (status, body, { location = '', cookies = [] } = {}) => ({ status, headers: { get: (name) => (name.toLowerCase() === 'location' ? location : null) }, setCookies: cookies, text: async () => body })
const page = '<html><body><a href="index.php?pageid=21311&amp;id=abc123&amp;transid=a1b2c3">Noten</a></body></html>'
const prompt = '<html><head><title>Sign in</title></head><body><script>var c={"pgid":"ConvergedSignIn"};</script><input type="email" name="loginfmt"></body></html>'

/** Signs in while [school.microsoftOk]; the grades page answers 404 while [school.gradesBroken]. GET only. */
const fakeSchool = (school) => async (url, options = {}) => {
  const target = String(url)
  if ((options.method || 'GET') !== 'GET') throw new Error(`not read-only: ${options.method}`)
  school.calls.push(target)
  school.methods.push(options.method || 'GET')
  if (school.gate) await school.gate
  const cookie = options.headers?.Cookie || ''
  if (target.endsWith('/index.php?pageid=1') && !cookie.includes('PHPSESSID=server-session')) return response(302, '', { location: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=synthetic' })
  if (target.includes('login.microsoftonline.com')) return school.microsoftOk ? response(302, '', { location: `${BASE}/?code=synthetic-code` }) : response(200, prompt)
  if (target.includes('/aksa/?code=')) return response(200, page, { cookies: ['PHPSESSID=server-session; Path=/; HttpOnly'] })
  if (target.includes('scheduler_processor')) return response(200, "<?xml version='1.0' encoding='utf-8' ?><data></data>")
  if (school.gradesBroken && target.includes('pageid=21311')) return response(404, 'gone')
  return response(200, page)
}

const call = async (runtime, guest, method, path, body) => {
  const request = Readable.from(body == null ? [] : [Buffer.from(JSON.stringify(body))])
  request.method = method
  request.headers = { authorization: `Bearer ${guest.token}`, 'x-kanti-guest': guest.accountId, 'content-type': 'application/json' }
  request.socket = { remoteAddress: '198.51.100.21' }
  let status = 0
  let text = ''
  await runtime.handle(request, { writeHead(code) { status = code }, setHeader() {}, end(chunk) { text = chunk ? String(chunk) : '' } }, new URL(`http://127.0.0.1/api/v1/schulnetz${path}`))
  return { status, body: text ? JSON.parse(text) : null }
}

const setup = async (name, { readNow = true, microsoftOk = true, clock = '2026-12-09T09:00:00Z', extra = {} } = {}) => {
  const root = await mkdtemp(join(tmpdir(), name))
  const school = { microsoftOk, gradesBroken: false, calls: [], methods: [], gate: null }
  const state = { clock: Date.parse(clock), sent: [], web: [], logs: [] }
  const runtime = createSchulnetzRuntime({
    root, key: randomBytes(32), autostart: false, spacingMs: 0, readNow, ...extra,
    fetch: fakeSchool(school),
    now: () => new Date(state.clock),
    log: (level, message) => state.logs.push(`${level} ${message}`),
    fcmSend: async (message) => { state.sent.push({ event: message.message.data.event, priority: message.message.android.priority }); return { status: 200 } },
    web: {
      pushTargets: async () => [{ hash: 'h', subscription: { endpoint: 'https://push.example.test/synthetic' }, connectionId: 'c1', label: 'Kanti+', lang: 'de' }],
      dropPush: async () => {},
      countFor: async () => 0,
    },
    webPush: { enabled: async () => true, send: async ({ payload }) => { state.web.push(payload); return { status: 201 } } },
  })
  const guest = await runtime.createGuest('203.0.113.81')
  await runtime.linkAccount(guest.accountId, { mode: 'web', baseUrl: BASE, deviceId: DEVICE, userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-old' } })
  assert.equal((await call(runtime, guest, 'PUT', '/push-token', { token: TOKEN, key: randomBytes(32).toString('base64') })).status, 200)
  const linkPath = join(root, 'accounts', guest.accountId, 'link.json')
  const snapshotPath = join(root, 'accounts', guest.accountId, 'snapshot.json')
  return {
    root, runtime, guest, state, school,
    link: async () => JSON.parse(await readFile(linkPath, 'utf8')),
    writeLink: async (value) => writeFile(linkPath, JSON.stringify(value)),
    snapshot: async () => JSON.parse(await readFile(snapshotPath, 'utf8')),
  }
}

test('POST /refresh reads now, takes the place of the next planned read, and a second pull shares or reuses it', async () => {
  const { root, runtime, guest, state, school } = await setup('read-now-')
  try {
    // Before: the round has planned this account (a full read in a while).
    await runtime.scheduler.tick()
    const plannedAfterTick = runtime.scheduler.due.get(guest.accountId)
    // Just past the freshness window of the round's read (and before its next planned read is long due).
    state.clock += READ_NOW_FRESH_MS + 5_000
    let release
    school.gate = new Promise((done) => { release = done })
    const before = school.calls.length
    const first = call(runtime, guest, 'POST', '/refresh', {})
    const second = call(runtime, guest, 'POST', '/refresh', {})
    await new Promise((done) => setImmediate(done))
    release()
    school.gate = null
    const [a, b] = await Promise.all([first, second])
    assert.equal(a.status, 200)
    assert.equal(a.body.ok, true)
    assert.equal(a.body.read, true)
    assert.equal(a.body.needsReauth, false)
    assert.ok(a.body.revision > 0)
    assert.deepEqual(b.body, a.body, 'two pulls at once share one read')
    const pages = school.calls.slice(before).filter((url) => url.includes('pageid=21311'))
    assert.equal(pages.length, 1, 'one grades page read for both pulls')
    // The next planned reads start from now: asking does not add a read on top of the plan.
    assert.ok(runtime.scheduler.due.get(guest.accountId) > state.clock)
    assert.ok(runtime.scheduler.due.get(guest.accountId) !== plannedAfterTick)
    assert.ok(runtime.scheduler.gradeDue.get(guest.accountId) > state.clock)
    // A pull right after answers from that read, without touching Schulnetz.
    state.clock += READ_NOW_FRESH_MS - 1_000
    const quiet = school.calls.length
    const again = await call(runtime, guest, 'POST', '/refresh', {})
    assert.equal(again.body.ok, true)
    assert.equal(again.body.read, false)
    assert.equal(school.calls.length, quiet)
    // Later it reads again.
    state.clock += 2_000
    const later = await call(runtime, guest, 'POST', '/refresh', {})
    assert.equal(later.body.read, true)
    assert.ok(school.calls.length > quiet)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('POST /refresh never reads beside another poller, for a device link, or with a broken sign-in', async () => {
  const off = await setup('read-now-off-', { readNow: false })
  try {
    const before = off.school.calls.length
    const answer = await call(off.runtime, off.guest, 'POST', '/refresh', {})
    assert.equal(answer.status, 503, 'only the process holding the poller lock reads')
    assert.equal(off.school.calls.length, before)
  } finally {
    await rm(off.root, { recursive: true, force: true })
  }
  const signedOut = await setup('read-now-reauth-', { microsoftOk: false })
  try {
    await signedOut.runtime.pollAccount(signedOut.guest.accountId)
    assert.equal((await signedOut.link()).needsReauth, true)
    const before = signedOut.school.calls.length
    const answer = await call(signedOut.runtime, signedOut.guest, 'POST', '/refresh', {})
    assert.equal(answer.status, 200)
    assert.equal(answer.body.ok, false)
    assert.equal(answer.body.needsReauth, true, 'the phone reads itself and hands over its cookies')
    assert.equal(signedOut.school.calls.length, before, 'no sign-in attempt from a pull')
  } finally {
    await rm(signedOut.root, { recursive: true, force: true })
  }
  const device = await setup('read-now-device-')
  try {
    await device.runtime.unlink(device.guest.accountId)
    await device.runtime.linkAccount(device.guest.accountId, { mode: 'device', provider: 'tam', baseUrl: 'https://intranet.tam.ch/kzo', deviceId: DEVICE })
    const answer = await call(device.runtime, device.guest, 'POST', '/refresh', {})
    assert.ok(answer.status === 409 || answer.status === 404, `device link: ${answer.status}`)
  } finally {
    await rm(device.root, { recursive: true, force: true })
  }
})

test('new cookies are read in the next round, not up to four minutes later', async () => {
  const { root, runtime, guest, state } = await setup('read-soon-')
  try {
    await runtime.scheduler.tick()
    assert.ok(runtime.scheduler.due.get(guest.accountId) > state.clock + 60_000)
    state.clock += 30_000
    const relinked = await call(runtime, guest, 'PUT', '/link', { mode: 'web', baseUrl: BASE, deviceId: DEVICE, userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-new' } })
    assert.equal(relinked.status, 200)
    assert.ok(runtime.scheduler.due.get(guest.accountId) <= state.clock)
    assert.equal(await runtime.scheduler.tick(), 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a full read that failed keeps the old read times, so stale data never looks fresh', async () => {
  const { root, runtime, guest, state, school, link, snapshot } = await setup('read-failed-')
  try {
    assert.equal((await runtime.pollAccount(guest.accountId)).gradesOk, true)
    const goodAt = (await snapshot()).fetchedAt
    assert.equal((await link()).lastPollAt, goodAt)
    state.clock += 10 * 60_000
    school.gradesBroken = true
    const result = await runtime.pollAccount(guest.accountId)
    assert.equal(result.failed, true)
    assert.equal(result.gradesOk, false)
    assert.equal((await snapshot()).fetchedAt, goodAt, 'the snapshot keeps its last good read time')
    assert.equal((await link()).lastPollAt, goodAt, '/status keeps its last good read time')
    // A pull does not call that failed read fresh either.
    state.clock += READ_NOW_FRESH_MS
    const pulled = await call(runtime, guest, 'POST', '/refresh', {})
    assert.equal(pulled.body.ok, false)
    school.gradesBroken = false
    state.clock += READ_NOW_FRESH_MS
    const fixed = await call(runtime, guest, 'POST', '/refresh', {})
    assert.equal(fixed.body.ok, true)
    assert.ok(Date.parse((await snapshot()).fetchedAt) > Date.parse(goodAt))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('while the sign-in stays broken the phone is asked again silently, with growing gaps, by day only', async () => {
  // 06:00 UTC = 07:00 Zurich (winter).
  const { root, runtime, guest, state, school, link, writeLink } = await setup('heal-ask-', { microsoftOk: false, clock: '2026-12-09T06:00:00Z' })
  try {
    await runtime.pollAccount(guest.accountId)
    assert.deepEqual(state.sent.map((item) => item.event), ['reauth'])
    const webAfterReauth = state.web.length
    const poll = async (minutes) => { state.clock += minutes * 60_000; await runtime.pollAccount(guest.accountId) }
    // Not before the first gap.
    await poll(30)
    assert.deepEqual(state.sent.map((item) => item.event), ['reauth'])
    await poll(30)
    assert.deepEqual(state.sent.map((item) => item.event), ['reauth', 'heal'])
    assert.equal(state.sent.at(-1).priority, 'NORMAL')
    assert.equal(state.web.length, webAfterReauth, 'a browser never gets the ask')
    assert.ok(state.logs.some((line) => /Telefon um stille Anmeldung gebeten [0-9a-f]{8} \(1\.\) FCM 200/u.test(line)))
    // The second gap is longer.
    await poll(HEAL_ASK_GAPS_MS[1] / 60_000 - 5)
    assert.equal(state.sent.filter((item) => item.event === 'heal').length, 1)
    await poll(5)
    assert.equal(state.sent.filter((item) => item.event === 'heal').length, 2)
    // The phone hands over cookies that fail on the server too: the asks do not restart at the shortest gap.
    const asked = (await link()).healAskedAt
    assert.equal((await call(runtime, guest, 'PUT', '/link', { mode: 'web', baseUrl: BASE, deviceId: DEVICE, userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-new' } })).status, 200)
    await runtime.pollAccount(guest.accountId)
    const after = await link()
    assert.equal(after.needsReauth, true)
    assert.equal(after.healAskedAt, asked)
    assert.equal(after.healAsks, 2)
    // Never at night (22:30 Zurich), even when a gap has passed.
    const night = await link()
    night.healAskedAt = new Date(Date.parse('2026-12-09T08:00:00Z')).toISOString()
    await writeLink(night)
    state.clock = Date.parse('2026-12-09T21:30:00Z')
    const count = state.sent.length
    await runtime.pollAccount(guest.accountId)
    assert.equal(state.sent.length, count)
    // Signed in again: the asks end and start over with the next lost sign-in.
    school.microsoftOk = true
    state.clock = Date.parse('2026-12-10T07:00:00Z')
    const healed = await call(runtime, guest, 'PUT', '/link', { mode: 'web', baseUrl: BASE, deviceId: DEVICE, userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-good' } })
    assert.equal(healed.status, 200)
    assert.equal((await runtime.pollAccount(guest.accountId)).gradesOk, true)
    const stored = await link()
    assert.equal(stored.healAskedAt, undefined)
    assert.equal(stored.healAsks, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the ask schedule', () => {
  const day = Date.parse('2026-12-09T10:00:00Z')
  assert.equal(healAskDue({ askedAt: '', nowMs: day }), true, 'a link that signed out before asks were counted is asked in the day')
  assert.equal(healAskDue({ askedAt: '', nowMs: Date.parse('2026-12-09T05:30:00Z') }), false, '06:30 Zurich is still night')
  assert.equal(healAskDue({ askedAt: '', nowMs: Date.parse('2026-12-09T20:00:00Z') }), false, '21:00 Zurich is night')
  assert.equal(healAskDue({ askedAt: new Date(day - HEAL_ASK_GAPS_MS[0] + 1).toISOString(), asks: 0, nowMs: day }), false)
  assert.equal(healAskDue({ askedAt: new Date(day - HEAL_ASK_GAPS_MS[0]).toISOString(), asks: 0, nowMs: day }), true)
  assert.equal(healAskDue({ askedAt: new Date(day - HEAL_ASK_GAPS_MS[0]).toISOString(), asks: 1, nowMs: day }), false)
  assert.equal(healAskDue({ askedAt: new Date(day - 12 * 3_600_000).toISOString(), asks: 40, nowMs: day }), true, 'the gap stops growing at 12 hours')
  assert.equal(healAskDue({ askedAt: new Date(day + 60_000).toISOString(), asks: 3, nowMs: day }), true, 'a clock that went back never blocks it')
})

test('a failed read after a fine link shows in /status and keeps the last read time', async () => {
  const { root, runtime, guest, state, school, link, snapshot } = await setup('read-failed-status-')
  try {
    assert.equal((await runtime.pollAccount(guest.accountId)).gradesOk, true)
    const goodAt = (await link()).lastPollAt
    assert.equal((await link()).lastError, '')
    state.clock += 10 * 60_000
    school.gradesBroken = true
    assert.equal((await runtime.pollAccount(guest.accountId)).failed, true)
    const status = await call(runtime, guest, 'GET', '/status')
    assert.match(status.body.lastError, /^Schulnetz: \S+/u)
    assert.equal(status.body.lastError, (await snapshot()).readErrors[0])
    assert.equal(status.body.lastPollAt, goodAt)
    assert.equal((await link()).needsReauth, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a sign-in retry that succeeds but whose read fails keeps the reauth state until a read works', async () => {
  const { root, runtime, guest, state, school, link, writeLink } = await setup('read-failed-reauth-', { clock: '2026-12-09T06:00:00Z' })
  try {
    assert.equal((await runtime.pollAccount(guest.accountId)).gradesOk, true)
    const stuck = await link()
    const askedAt = new Date(state.clock).toISOString()
    Object.assign(stuck, { needsReauth: true, loginPushSent: true, healAskedAt: askedAt, healAsks: 1, signInRetryAt: new Date(state.clock - 3_600_000).toISOString(), serverSession: null, lastError: 'microsoft' })
    await writeLink(stuck)
    state.clock += 60_000
    school.gradesBroken = true
    assert.equal((await runtime.pollAccount(guest.accountId)).failed, true)
    const kept = await link()
    assert.match(kept.lastError, /^Schulnetz: /u)
    assert.equal(kept.needsReauth, true)
    assert.equal(kept.loginPushSent, true)
    assert.equal(kept.healAskedAt, askedAt)
    assert.equal(kept.healAsks, 1)
    // The next successful read clears all of it.
    school.gradesBroken = false
    state.clock += 3_600_000
    assert.equal((await runtime.pollAccount(guest.accountId)).gradesOk, true)
    const healed = await link()
    assert.equal(healed.lastError, '')
    assert.equal(healed.needsReauth, false)
    assert.equal(healed.loginPushSent, false)
    assert.equal(healed.healAskedAt, undefined)
    assert.equal(healed.healAsks, undefined)
    assert.equal(healed.signInRetryAt, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/** Three linked accounts on one runtime whose fake Schulnetz blocks every request until released. */
const gatedSetup = async (name, extra) => {
  const ctx = await setup(name, { extra })
  const guests = [ctx.guest]
  for (const address of ['203.0.113.82', '203.0.113.83']) {
    const guest = await ctx.runtime.createGuest(address)
    await ctx.runtime.linkAccount(guest.accountId, { mode: 'web', baseUrl: BASE, deviceId: DEVICE, userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-old' } })
    guests.push(guest)
  }
  return { ...ctx, guests }
}
/** Polls for [ready]: a busy machine needs longer than any fixed pause, a real fault fails after the limit. */
const until = async (ready, what) => {
  const limit = Date.now() + 10_000
  while (!ready()) {
    assert.ok(Date.now() < limit, `timed out waiting for ${what}`)
    await new Promise((done) => setTimeout(done, 5))
  }
}
const pagesRead = (school) => school.calls.filter((url) => url.includes('pageid=21311')).length

test('pull-to-refresh reads are capped globally: at most the limit in flight, the rest answer busy without a request', async () => {
  const { root, runtime, guests, school } = await gatedSetup('read-gate-busy-', { readNowLimit: 2, readNowWaitMs: 30 })
  try {
    let release
    school.gate = new Promise((done) => { release = done })
    let answered = 0
    const pulls = guests.map((guest) => call(runtime, guest, 'POST', '/refresh', {}).finally(() => { answered += 1 }))
    // Both slots are blocked at Schulnetz, and the third pull has given up.
    await until(() => school.calls.length >= 2 && answered >= 1, 'two reads and one busy answer')
    const callsWhileBlocked = school.calls.length
    release()
    school.gate = null
    const answers = await Promise.all(pulls)
    const busy = answers.filter((item) => item.body.busy === true)
    assert.equal(busy.length, 1)
    assert.equal(busy[0].status, 200)
    assert.equal(busy[0].body.ok, false)
    assert.equal(busy[0].body.read, false)
    const done = answers.filter((item) => item.body.busy === false)
    assert.equal(done.length, 2)
    assert.ok(done.every((item) => item.body.ok === true && item.body.read === true))
    assert.ok(callsWhileBlocked > 0)
    // Only two accounts reached Schulnetz.
    assert.equal(pagesRead(school), 2)
    assert.ok(school.methods.every((method) => method === 'GET'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a pull that waits long enough reads after a slot frees', async () => {
  const { root, runtime, guests, school } = await gatedSetup('read-gate-wait-', { readNowLimit: 2, readNowWaitMs: 5_000 })
  try {
    let release
    school.gate = new Promise((done) => { release = done })
    const pulls = guests.map((guest) => call(runtime, guest, 'POST', '/refresh', {}))
    await until(() => school.calls.length >= 2, 'two reads at Schulnetz')
    release()
    school.gate = null
    const answers = await Promise.all(pulls)
    assert.ok(answers.every((item) => item.body.busy === false && item.body.ok === true && item.body.read === true))
    assert.equal(pagesRead(school), 3)
    assert.ok(school.methods.every((method) => method === 'GET'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a fresh account answers at once while every slot is busy', async () => {
  const { root, runtime, guests, school, state } = await gatedSetup('read-gate-fresh-', { readNowLimit: 1, readNowWaitMs: 5_000 })
  try {
    assert.equal((await runtime.pollAccount(guests[2].accountId)).gradesOk, true)
    state.clock += READ_NOW_FRESH_MS - 1_000
    let release
    school.gate = new Promise((done) => { release = done })
    const before = school.calls.length
    const slow = call(runtime, guests[0], 'POST', '/refresh', {})
    await until(() => school.calls.length > before, 'the slow read at Schulnetz')
    const quiet = school.calls.length
    const fresh = await call(runtime, guests[2], 'POST', '/refresh', {})
    assert.equal(fresh.body.ok, true)
    assert.equal(fresh.body.read, false)
    assert.equal(fresh.body.busy, false)
    assert.equal(school.calls.length, quiet, 'no Schulnetz request for the fresh answer')
    release()
    school.gate = null
    assert.equal((await slow).body.read, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
