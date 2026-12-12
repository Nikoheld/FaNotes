// How the server poller reads schulNetz 5.14.1 as a real crawl showed it: every loginto.php?mode=N message and what
// it means, the read-only guard (no table-preference links), the request order and count of a read, the transid a
// browser would send next, why a read failed (logged), forbidden pages, transient sign-in errors and the iCal shape.
// Every page here is synthetic: the structure of the real pages with invented names and values.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createSchulnetzRuntime } from './schulnetz-api.mjs'
import { FORBIDDEN_PAGE_MS, GRADE_PAGE_PAUSE_MS, GRADE_SLA_MS, ICAL_SHAPE_MS, WEEK_BATCH, WEEK_PROBE, forbiddenPagesKept, forbiddenPagesNow, icalShapeDue, pageRefusalsKept, pageRefused, readFailure, schulnetzCallAllowed, sessionDetail, sessionProblem } from './schulnetz-logic.mjs'
import { SCHOOL_QUICK_GAP_MS, SCHOOL_REQUEST_GAP_MS, establishWebSession, findIcalPageLink, scrapeWithSession } from './schulnetz-web.mjs'
import { createPageCapture, describeCalendar } from './schulnetz-capture.mjs'

const BASE = 'https://www.schulnetz-ag.ch/aksa'
const DEVICE = '0123456789abcdef01234567'
const SESSION_ID = 'f1a2b3c4d5e6f708'

/** The login page schulNetz 5.14.1 shows for loginto.php?mode=N: the message sits in a centred mdl-cell under the Login button. */
const loginPage = (message) => `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>BSP schulNetz</title><meta name="robots" content="noindex" /></head>
<body><form method="post" name="standardformular" id="standardformular" action="index.php">
<div class="mdl-grid"><div class="mdl-cell mdl-cell--12-col"><h3>Beispielschule</h3></div>
<div class="mdl-cell mdl-cell--12-col"><a href="https://www.schulnetz-ag.ch/aksa/index.php" class="mdl-button mdl-js-button mdl-button--colored mdl-button--raised">Login</a></div>
${message ? `<div class="mdl-cell mdl-cell--12-col" style="color: #ffb138; text-align: center;">\n    ${message}\n</div>` : ''}
</div></form><script>document.standardformular.user.focus();</script>
<div>01.02.2026 10:00:00</div><div>schulNetz , Version schulNetz 5.14, Copyright 2004-2026 Centerboard AG</div></body></html>`

// Every mode the crawl saw, with its sentence and what the poller does with it.
const MODES = [
  ['0', '', 'login'],
  ['1', 'Der Zugriff wurde verweigert. Ihre Aktion wurde aufgezeichnet.', 'forbidden'],
  ['2', 'Sie wurden abgemeldet. Bitte melden Sie sich neu an.', 'login'],
  ['3', '', 'login'],
  ['4', 'schulNetz kann die vorgängig aufgerufene Seite nicht identifizieren. Sie wurden abgemeldet. Ihre Aktion wurde aufgezeichnet.', 'login'],
  ['5', 'Inaktivitätslimit überschritten. Sie wurden abgemeldet. Bitte melden Sie sich neu an.', 'inactivity'],
  ['6', 'Sie haben keine Berechtigung zum Anzeigen dieser Seite. Ihre Aktion wurde aufgezeichnet. Bitte melden Sie sich neu an.', 'forbidden'],
  ['7', 'Ihre IP-Adresse wurde vom System zurückgewiesen. Ihre Aktion wurde aufgezeichnet. Bitte melden Sie sich neu an.', 'ip'],
  ['8', 'Ihre Browser ID wurde vom System zurückgewiesen. Ihre Aktion wurde aufgezeichnet. Bitte melden Sie sich neu an.', 'rejected'],
  ['9', 'Ihr 2. Faktor wurde vom System zurückgewiesen. Ihre Aktion wurde aufgezeichnet. Bitte melden Sie sich neu an.', 'rejected'],
  ['10', '', 'login'],
  ['11', 'Grafisches Bestätigungsfeld falsch eingegeben. Bitte versuchen Sie es erneut.', 'login'],
  ['12', 'Unverschlüsselter Seitenaufruf, Sie wurden abgemeldet. Bitte verwenden Sie in der URL https anstelle von http', 'login'],
  ['13', '', 'login'],
  ['14', 'Login-Timeout festgestellt. Bitte laden Sie diese Seite neu (hier klicken) und versuchen Sie es noch einmal.', 'login'],
  ['15', 'Sie haben entweder kein Zertifikat oder haben ein ungültiges Zertifikat ausgewählt. Ein Login ist nicht möglich.', 'rejected'],
  ['20', 'SchulNetz Sitzung wurde geschlossen. Bei Bedarf können Sie sich neu einloggen.', 'login'],
  ['99', '', 'login'],
]

test('every loginto mode of schulNetz 5.14.1 maps to its problem, by URL and by the sentence alone', () => {
  for (const [mode, message, problem] of MODES) {
    const detail = sessionDetail(`${BASE}/loginto.php?&mode=${mode}&lang=de`, loginPage(message))
    assert.equal(detail.problem, problem, `mode ${mode}`)
    assert.equal(detail.mode, mode, `mode ${mode}`)
    // A redirect target without a body (the poller never follows it) classifies the same, except the IP sentence.
    if (mode !== '7') assert.equal(sessionDetail(`${BASE}/loginto.php?&mode=${mode}&lang=de`, '').problem, problem, `bare mode ${mode}`)
    // The page alone (no URL), as a parser sees it: the sentence decides; a page without one is not a problem here.
    if (message) assert.equal(sessionProblem('', loginPage(message)), problem, `text mode ${mode}`)
  }
  // The sentence inside a real page (a teacher's message on the start page) is not a login wall.
  const real = `<html><body><a href="index.php?pageid=21311&amp;id=${SESSION_ID}&amp;transid=a1b2c3">Noten</a><p>Sie wurden abgemeldet vom Kurs.</p></body></html>`
  assert.equal(sessionProblem(`${BASE}/index.php?pageid=1&id=${SESSION_ID}&transid=a1b2c3`, real), '')
})

test('the guard reads only the pages a read needs and never a table-preference or export link', () => {
  const page = (query) => `${BASE}/index.php?${query}&id=${SESSION_ID}&transid=a1b2c3`
  for (const id of ['1', '21311', '21111', '21411', '22202', '21312']) assert.equal(schulnetzCallAllowed('GET', page(`pageid=${id}`)), true, id)
  // Allowed before but never read; an export without its form state is an HTTP 500.
  // The Terminliste (22108) is not read any more: its appointments come with the timetable's year answer.
  for (const id of ['21200', '22206', '1000', '1001', '1012', '99998', '9999', '23118', '22108']) assert.equal(schulnetzCallAllowed('GET', page(`pageid=${id}`)), false, id)
  // Links on the Terminliste that schulNetz saves as the user's preferences (numRows, sRow, sort, column filters, toggles).
  for (const query of [
    'pageid=22108&numRows=1000000&sRow=0&tblName=tblTerminliste',
    'pageid=22108&sRow=25&tblName=tblTerminliste',
    'pageid=22108&sRow=0&sort=2,down&tblName=tblTerminliste',
    'pageid=22108&ff3=Beispiel&sRow=0&tblName=tblTerminliste',
    'pageid=22108&tblName=tblTerminliste&tblTerminliste_active=show',
    'pageid=22108&tblName=tblTerminliste&tblTerminliste_type=hide',
    'pageid=22108&tblName=tblTerminliste&vc=1',
    'pageid=22202&eventtype=0_stp',
    'pageid=21311&output=pdf',
  ]) assert.equal(schulnetzCallAllowed('GET', page(query)), false, query)
  // The iCal download only as the timetable page links it (student view).
  assert.equal(schulnetzCallAllowed('GET', page('pageid=22250&sicht=s')), true)
  assert.equal(schulnetzCallAllowed('GET', page('pageid=22250')), false)
  assert.equal(schulnetzCallAllowed('GET', page('pageid=22250&sicht=l')), false)
  assert.equal(schulnetzCallAllowed('GET', page('pageid=22250&sicht=s&action=none')), false)
})

test('the iCal link is taken from the timetable page only, with this session id', () => {
  const plan = `<a href="index.php?pageid=22250&amp;sicht=s&amp;id=${SESSION_ID}&amp;transid=c3d4e5" title="Diesen Plan im iCal-Format herunterladen">iCal</a>`
  assert.equal(findIcalPageLink(plan, BASE, SESSION_ID), `${BASE}/index.php?pageid=22250&sicht=s&id=${SESSION_ID}&transid=c3d4e5`)
  assert.equal(findIcalPageLink(plan, BASE, 'aaaabbbbccccdddd'), '')
  assert.equal(findIcalPageLink(plan.replace('sicht=s', 'sicht=k'), BASE, SESSION_ID), '')
  assert.equal(findIcalPageLink('<a href="index.php?pageid=22202">Plan</a>', BASE, SESSION_ID), '')
})

test('failure reasons, forbidden-page memory and the iCal schedule are tokens and times only', () => {
  assert.equal(readFailure({ problem: 'forbidden', problemMode: '6', problemPage: '21311' }), 'forbidden mode=6 seite=21311')
  assert.equal(readFailure({ problem: 'login', problemMode: '', problemPage: 'scheduler' }), 'login seite=scheduler')
  assert.equal(readFailure({ problem: '<b>x</b>', problemMode: 'abc', problemPage: '../x' }), 'unbekannt')
  const at = Date.parse('2026-12-07T08:00:00Z')
  const stored = { 21411: '2026-12-07T07:00:00.000Z', 21111: '2026-12-05T07:00:00.000Z', '../x': '2026-12-07T07:00:00.000Z', 1: 'later' }
  assert.deepEqual(forbiddenPagesNow(stored, at), ['21411'])
  // The start and grades pages pause for an hour only.
  assert.deepEqual(forbiddenPagesNow({ 1: '2026-12-07T07:00:00.000Z', 21311: '2026-12-07T07:00:01.000Z' }, at), ['21311'])
  assert.deepEqual(forbiddenPagesKept(stored, at + FORBIDDEN_PAGE_MS), {})
  assert.deepEqual(forbiddenPagesNow(null, at), [])
  assert.equal(icalShapeDue('', at), true)
  assert.equal(icalShapeDue('2026-12-06T08:00:00Z', at), false)
  assert.equal(icalShapeDue(new Date(at - ICAL_SHAPE_MS).toISOString(), at), true)
})

// ---------------------------------------------------------------------------------------------------------
// A synthetic school for the runtime: every page prints its own fresh transid, as schulNetz does.

const response = (status, body, { location = '', cookies = [], type = '' } = {}) => ({
  status,
  headers: { get: (name) => (name.toLowerCase() === 'location' ? location : name.toLowerCase() === 'content-type' ? type : null) },
  setCookies: cookies,
  text: async () => body,
})

const schoolPage = (pageId, transid, extra = '') => `<html><body>
<a href="index.php?pageid=1&amp;id=${SESSION_ID}&amp;transid=${transid}">Start</a>
<a href="index.php?pageid=21311&amp;id=${SESSION_ID}&amp;transid=${transid}">Noten</a>
<a href="index.php?pageid=22202&amp;id=${SESSION_ID}&amp;transid=${transid}">Schülerplan</a>
<a href="index.php?pageid=${pageId}&amp;action=addbookmark&amp;id=${SESSION_ID}&amp;transid=${transid}">Diese Seite hinzufügen</a>
${pageId === '22202' ? `<a href="index.php?pageid=22250&amp;sicht=s&amp;id=${SESSION_ID}&amp;transid=${transid}">Diesen Plan im iCal-Format herunterladen</a>
<script>loadStundenplanReal('scheduler_processor.php?view=week&ansicht=schueleransicht&id=${SESSION_ID}&transid=${transid}&pageid=22202');
createGridView({ from: new Date("2026-08-17"), to: new Date("2027-02-01") })</script>` : ''}
${pageId === '21312' ? `<script>loadStundenplanReal('scheduler_processor.php?view=week&ansicht=klassenuebersicht&id=${SESSION_ID}&transid=${transid}&pageid=21312')</script>` : ''}
${extra}</body></html>`

const ICS = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Beispiel//Plan//DE', 'BEGIN:VEVENT', 'UID:lesson-0001@beispiel.invalid',
  'DTSTART;TZID=Europe/Zurich:20261214T081000', 'DTEND;TZID=Europe/Zurich:20261214T085500', 'SUMMARY:Zaubertrank Z1x Tannenberg',
  'LOCATION:Turm 3', 'DESCRIPTION:Lehrperson: Quirin Tannenberg', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n')

/**
 * [rules]: { forbidden: Set of pageids answered with mode 6 (forbidOnce: one time each), signInRefused:
 * the sign-in itself lands on mode 6, transient: true for a sign-in that answers 503, broken:
 * 'session' (every page answers 500 until a new sign-in) or 'school' (also after one), ical: the 22250 answer,
 * extra(pageId): more markup }.
 */
const fakeSchool = (state, rules = {}) => async (url, options = {}) => {
  const target = String(url)
  state.calls.push(target)
  state.times.push(Date.now())
  if ((options.method || 'GET') !== 'GET') throw new Error(`not read-only: ${options.method}`)
  const cookie = options.headers?.Cookie || ''
  if (target.includes('login.microsoftonline.com')) return response(302, '', { location: `${BASE}/?code=synthetic-code` })
  if (target.includes('loginto.php')) return response(200, loginPage(MODES.find(([mode]) => mode === '6')[1]))
  if (target.includes('/aksa/?code=')) {
    if (rules.signInRefused) return response(302, '', { location: `${BASE}/loginto.php?&mode=6&lang=de` })
    state.sessions += 1
    state.transid += 1
    if (rules.broken === 'session') rules.broken = ''
    return response(200, schoolPage('1', state.transid.toString(16)), { cookies: ['PHPSESSID=server-session; Path=/; HttpOnly'] })
  }
  if (!cookie.includes('PHPSESSID=server-session') || state.dead) {
    if (rules.transient) return response(503, 'Service Unavailable')
    state.dead = false
    return response(302, '', { location: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=synthetic' })
  }
  if (rules.broken) return response(500, 'Internal Server Error')
  const pageId = /[?&]pageid=(\d+)/u.exec(target)?.[1] || ''
  if (target.includes('scheduler_processor')) return response(200, "<?xml version='1.0' encoding='utf-8' ?><data></data>")
  if (rules.forbidden?.has(pageId)) {
    if (rules.forbidOnce) rules.forbidden.delete(pageId)
    state.dead = true
    return response(302, '', { location: 'loginto.php?&mode=6&lang=de' })
  }
  if (rules.loginMode && rules.loginMode.page === pageId && !rules.loginMode.done) {
    rules.loginMode.done = true
    state.dead = true
    return response(302, '', { location: `${BASE}/loginto.php?mode=${rules.loginMode.mode}&lang=de` })
  }
  if (pageId === '22250' && rules.ical) return rules.ical(state)
  if (pageId === '22250') return response(200, ICS, { type: 'text/calendar; charset=utf-8' })
  state.transid += 1
  return response(200, schoolPage(pageId, state.transid.toString(16), rules.extra?.(pageId) || ''))
}

const setup = async (name, rules = {}, extra = {}) => {
  const root = await mkdtemp(join(tmpdir(), name))
  const state = { clock: Date.parse('2026-12-07T08:00:00Z'), logs: [], calls: [], times: [], sent: [], sessions: 0, transid: 0xa000, dead: false }
  const runtime = createSchulnetzRuntime({
    root, key: randomBytes(32), autostart: false, spacingMs: 0,
    fetch: fakeSchool(state, rules),
    now: () => new Date(state.clock),
    log: (level, message) => state.logs.push(`${level} ${message}`),
    fcmSend: async (message) => { state.sent.push(message.message.data.event); return { status: 200 } },
    pageCapture: extra.pageCapture || createPageCapture({ root, enabled: false }),
    ...(extra.options || {}),
  })
  const guest = await runtime.createGuest('203.0.113.90')
  await runtime.linkAccount(guest.accountId, { mode: 'web', baseUrl: BASE, deviceId: DEVICE, userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic' } })
  const linkPath = join(root, 'accounts', guest.accountId, 'link.json')
  return { root, runtime, guest, state, link: async () => JSON.parse(await readFile(linkPath, 'utf8')) }
}

const pagesOf = (calls) => calls.filter((url) => url.includes('/index.php?')).map((url) => /[?&]pageid=(\d+)/u.exec(url)?.[1])

test('a full read opens five pages (no Agenda, no Terminliste) and a later read sends the transid the last page printed', async () => {
  const { root, runtime, guest, state, link } = await setup('session-order-')
  try {
    await runtime.pollAccount(guest.accountId)
    // pageid=1 once to sign in, then the read itself.
    // Sign-in (pageid=1 without a session), the five pages, the timetable weeks right after the timetable page
    // (no second visit), then the exam plan for its weeks.
    const first = pagesOf(state.calls)
    assert.deepEqual(first, ['1', '1', '21311', '21111', '21411', '22202', '21312'])
    const planAt = state.calls.findIndex((url) => url.includes('pageid=22202&'))
    assert.ok(state.calls[planAt + 1].includes('scheduler_processor') && state.calls[planAt + 1].includes('pageid=22202'), 'the weeks follow the timetable page')
    assert.ok(!first.includes('21200') && !first.includes('22108'), 'pages the server never used are not read')
    assert.ok(state.logs.some((line) => /^info Sitzung erneuert [a-f0-9]{8} grund=keine-sitzung$/u.test(line)), state.logs.join('\n'))
    const lastPrinted = state.transid.toString(16)
    // The next read starts with the stored session and the transid the last page printed, as a browser would.
    state.calls.length = 0
    state.clock += 3 * 60_000
    await runtime.pollAccount(guest.accountId, { gradesOnly: true })
    assert.ok(state.calls[0].includes('pageid=1&') && state.calls[0].includes(`transid=${lastPrinted}`), state.calls[0])
    assert.equal(state.sessions, 1, 'the stored session is kept')
    assert.equal((await link()).needsReauth, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a session schulNetz ended (mode 4) is renewed silently and the reason is logged', async () => {
  const rules = {}
  const { root, runtime, guest, state, link } = await setup('session-mode4-', rules)
  try {
    await runtime.pollAccount(guest.accountId)
    // The stored session is ended by schulNetz while it is idle; the next read meets mode 4 on the grades page.
    rules.loginMode = { page: '21311', mode: '4' }
    state.clock += 3 * 60_000
    const result = await runtime.pollAccount(guest.accountId, { gradesOnly: true })
    assert.equal(result.failed, false, state.logs.join('\n'))
    assert.ok(state.logs.some((line) => /^info Sitzung erneuert [a-f0-9]{8} grund=login mode=4 seite=21311$/u.test(line)), state.logs.join('\n'))
    const stored = await link()
    assert.equal(stored.needsReauth, false)
    assert.deepEqual(state.sent, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a forbidden page (mode 6) is not asked for again: no second try in the same read, skipped for a day, logged', async () => {
  const rules = { forbidden: new Set(['21411']) }
  const { root, runtime, guest, state, link } = await setup('session-forbidden-', rules)
  try {
    const result = await runtime.pollAccount(guest.accountId)
    assert.equal(result.failed, true)
    assert.equal(state.calls.filter((url) => url.includes('pageid=21411')).length, 1, 'never retried in the same read')
    let stored = await link()
    assert.deepEqual(Object.keys(stored.forbiddenPages), ['21411'])
    assert.equal(stored.needsReauth, false, 'a forbidden page is no reason to ask the user to sign in')
    assert.ok(state.logs.some((line) => /^warn Schulnetz verweigert Seite 21411 [a-f0-9]{8} mode=6/u.test(line)), state.logs.join('\n'))
    assert.ok(state.logs.some((line) => /fehlgeschlagen \d+ ms grund=forbidden mode=6 seite=21411$/u.test(line)), state.logs.join('\n'))
    // The next read signs in again and reads everything else; the refused page is left out.
    state.calls.length = 0
    state.clock += 3 * 60_000
    const next = await runtime.pollAccount(guest.accountId)
    assert.equal(next.failed, false)
    assert.ok(!state.calls.some((url) => url.includes('pageid=21411')))
    assert.ok(state.calls.some((url) => url.includes('pageid=21311')))
    // After a day it is tried again.
    state.clock += FORBIDDEN_PAGE_MS
    state.calls.length = 0
    rules.forbidden.clear()
    await runtime.pollAccount(guest.accountId)
    assert.ok(state.calls.some((url) => url.includes('pageid=21411')))
    stored = await link()
    assert.deepEqual(stored.forbiddenPages, {})
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a sign-in that meets an HTTP 503 is an outage: no new sign-in is asked for, the reason is logged', async () => {
  const { root, runtime, guest, state, link } = await setup('session-transient-', { transient: true })
  try {
    const result = await runtime.pollAccount(guest.accountId)
    assert.equal(result.failed, true)
    const stored = await link()
    assert.equal(stored.needsReauth, false)
    assert.deepEqual(state.sent, [])
    assert.ok(state.logs.some((line) => /^info Anmeldung vorübergehend nicht möglich [a-f0-9]{8} error=http-503 \(keine-sitzung\)$/u.test(line)), state.logs.join('\n'))
    assert.ok(state.logs.some((line) => /fehlgeschlagen \d+ ms grund=http-503 nach keine-sitzung$/u.test(line)), state.logs.join('\n'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('establishing a session: maintenance and 5xx are transient, mode 6 or a rejected client need the user', async () => {
  const run = (answer) => establishWebSession(BASE, {}, async (url) => (String(url).includes('pageid=1') && !String(url).includes('loginto') ? answer(url) : response(200, '')), 'KantiTest')
  assert.deepEqual(await run(() => response(502, 'Bad Gateway')), { transient: true, error: 'http-502' })
  const maintenance = await establishWebSession(BASE, {}, async (url) => (String(url).endsWith('/aksa/')
    ? response(200, '<html><body>Wegen Wartungsarbeiten ist schulNetz nicht erreichbar.</body></html>')
    : response(302, '', { location: `${BASE}/` })), 'KantiTest')
  assert.deepEqual(maintenance, { transient: true, error: 'maintenance' })
  const forbidden = await establishWebSession(BASE, {}, async (url) => (String(url).includes('loginto')
    ? response(200, loginPage(MODES[6][1]))
    : response(302, '', { location: `${BASE}/loginto.php?&mode=6&lang=de` })), 'KantiTest')
  assert.equal(forbidden.needsInteraction, true)
  assert.equal(forbidden.error, 'forbidden')
  assert.equal(forbidden.mode, '6')
  const second = await establishWebSession(BASE, {}, async (url) => (String(url).includes('loginto')
    ? response(200, loginPage(MODES[9][1]))
    : response(302, '', { location: `${BASE}/loginto.php?mode=9&lang=de` })), 'KantiTest')
  assert.equal(second.needsInteraction, true)
  assert.equal(second.error, 'rejected')
})

test('the requests of one read start at least the configured gap apart', async () => {
  const state = { calls: [], times: [], transid: 0xb000, sessions: 1, dead: false }
  const fetchImpl = fakeSchool(state)
  const read = await scrapeWithSession(BASE, { php: 'server-session', id: SESSION_ID, transid: 'a1b2c3', userAgent: 'KantiTest' }, fetchImpl, { gradesOnly: true, requestGapMs: 40, today: '2026-12-07', now: '2026-12-07T08:00:00.000Z' })
  assert.equal(read.problem, '')
  assert.ok(state.times.length >= 2)
  for (let index = 1; index < state.times.length; index += 1) assert.ok(state.times[index] - state.times[index - 1] >= 35, `gap ${state.times[index] - state.times[index - 1]} ms`)
})

test('the iCal file is opened once a week for its anonymized shape only; nothing of its content is kept', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-ical-'))
  const capture = createPageCapture({ root, enabled: true, now: () => new Date('2026-12-07T08:00:00Z') })
  const { runtime, guest, state, link } = await setup('session-ical-run-', {}, { pageCapture: capture })
  try {
    await runtime.pollAccount(guest.accountId)
    await capture.idle()
    assert.equal(state.calls.filter((url) => url.includes('pageid=22250')).length, 1)
    assert.ok((await link()).icalShapeAt)
    const files = (await readdir(join(root, 'captures'))).filter((name) => name.endsWith('.json'))
    assert.equal(files.length, 1)
    const stored = await readFile(join(root, 'captures', files[0]), 'utf8')
    const record = JSON.parse(stored)
    assert.deepEqual(record.reasons, { 'ical-shape': 1 })
    assert.equal(record.calendar.events, 1)
    assert.ok(record.calendar.timeForms['DTSTART;TZID:YYYYMMDDTHHMMSS'])
    for (const secret of ['Zaubertrank', 'Tannenberg', 'Quirin', 'Turm', '20261214', 'lesson-0001', SESSION_ID]) assert.ok(!stored.includes(secret), secret)
    // Not again within the week, and never in a grade check.
    state.calls.length = 0
    state.clock += 3 * 60_000
    await runtime.pollAccount(guest.accountId)
    await runtime.pollAccount(guest.accountId, { gradesOnly: true })
    assert.ok(!state.calls.some((url) => url.includes('pageid=22250')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the calendar shape keeps structure and drops every value', () => {
  const shape = describeCalendar(ICS.replace('SUMMARY:Zaubertrank Z1x Tannenberg', 'SUMMARY:Zaubertrank Z1x\r\n  Tannenberg'))
  assert.equal(shape.calendar.events, 1)
  assert.equal(shape.calendar.folded, 1)
  assert.match(shape.ics, /^DTSTART;TZID=Europe\/Zurich:YYYYMMDDTHHMMSS$/mu)
  assert.match(shape.ics, /^DESCRIPTION:Lehrperson: Xx+ Xx+$/mu)
  for (const secret of ['Zaubertrank', 'Tannenberg', 'Turm', '0814', 'beispiel.invalid']) assert.ok(!shape.ics.includes(secret), secret)
})

// ---------------------------------------------------------------------------------------------------------
// A session the school answers with errors, the optional capture, and the pace of the requests.

const gradesTable = (marks) => `<table><tr><td><b>ZT-1x-Qu</b></td><td>5</td></tr><tr><td><table>${marks.map(([date, title, mark]) => `<tr><td>${date}</td><td>${title}</td><td>${mark}</td><td>1</td></tr>`).join('')}</table></td></tr></table>`
const snapshotOf = async (root, accountId) => JSON.parse(await readFile(join(root, 'accounts', accountId, 'snapshot.json'), 'utf8'))

test('a stored session that only answers HTTP 500 is replaced by the second failed poll; the grade arrives inside the SLA', async () => {
  let marks = [['20.10.2026', 'Kesselprobe', '5']]
  const rules = { extra: (pageId) => (pageId === '21311' ? gradesTable(marks) : '') }
  const { root, runtime, guest, state, link } = await setup('session-stuck-', rules)
  try {
    const runFor = async (ms) => { const stop = state.clock + ms; while (state.clock < stop) { await runtime.scheduler.tick(); state.clock += 15_000 } }
    await runFor(10 * 60_000)
    assert.equal(state.sessions, 1)
    // From now on the school answers this session with 500, a new one normally; a new grade appears at the same time.
    rules.broken = 'session'
    marks = [...marks, ['07.12.2026', 'Besenflug', '6']]
    const appeared = state.clock
    const arrived = async () => JSON.stringify((await snapshotOf(root, guest.accountId)).grades).includes('Besenflug')
    while (!(await arrived()) && state.clock < appeared + 60 * 60_000) { await runtime.scheduler.tick(); state.clock += 15_000 }
    assert.ok(await arrived(), state.logs.slice(-8).join('\n'))
    assert.ok(state.clock - appeared <= GRADE_SLA_MS, `${(state.clock - appeared) / 1000} s`)
    assert.equal(state.sessions, 2, 'exactly one new sign-in')
    assert.equal(state.logs.filter((line) => /fehlgeschlagen \d+ ms grund=read-failed mode=500/u.test(line)).length, 1, 'one failed read, the second poll repaired it')
    assert.ok(state.logs.some((line) => /^info Sitzung erneuert [a-f0-9]{8} grund=read-failed mode=500 seite=1$/u.test(line)), state.logs.join('\n'))
    const stored = await link()
    assert.equal(stored.needsReauth, false)
    assert.equal(stored.readFailures, undefined)
    assert.ok(!state.sent.includes('reauth'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('one refusal of the start or grades page is followed by a normal read; the grade arrives inside the SLA', async () => {
  for (const page of ['1', '21311']) {
    let marks = [['20.10.2026', 'Kesselprobe', '5']]
    const rules = { forbidOnce: true, forbidden: new Set(), extra: (pageId) => (pageId === '21311' ? gradesTable(marks) : '') }
    const { root, runtime, guest, state, link } = await setup('session-refused-once-', rules)
    try {
      const runFor = async (ms) => { const stop = state.clock + ms; while (state.clock < stop) { await runtime.scheduler.tick(); state.clock += 15_000 } }
      await runFor(10 * 60_000)
      rules.forbidden.add(page)
      marks = [...marks, ['07.12.2026', 'Besenflug', '6']]
      const appeared = state.clock
      const arrived = async () => JSON.stringify((await snapshotOf(root, guest.accountId)).grades).includes('Besenflug')
      while (!(await arrived()) && state.clock < appeared + 60 * 60_000) { await runtime.scheduler.tick(); state.clock += 15_000 }
      assert.ok(await arrived(), state.logs.slice(-8).join('\n'))
      assert.equal(rules.forbidden.size, 0, 'the page was refused once')
      assert.ok(state.clock - appeared <= GRADE_SLA_MS, `${page}: ${(state.clock - appeared) / 1000} s`)
      assert.equal(state.sessions, 2, 'exactly one new sign-in')
      const stored = await link()
      assert.deepEqual(stored.forbiddenPages, {})
      assert.deepEqual(stored.pageRefusals, {}, 'the read cleared the count')
      assert.equal(stored.needsReauth, false)
      assert.ok(!state.sent.includes('reauth'))
      assert.ok(!state.logs.some((line) => line.startsWith('warn Schulnetz verweigert')), state.logs.join('\n'))
      assert.equal((await runtime.health()).status, 'ok')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})

test('a start or grades page refused again on the fresh session pauses for an hour: warned, overdue in health, then read again', async () => {
  for (const page of ['1', '21311']) {
    const rules = { forbidden: new Set() }
    const { root, runtime, guest, state, link } = await setup('session-refused-twice-', rules)
    const poll = async () => { state.clock += 4 * 60_000; return runtime.pollAccount(guest.accountId, { gradesOnly: true }) }
    const asked = () => state.calls.filter((url) => new RegExp(`[?&]pageid=${page}(&|$)`, 'u').test(url)).length
    const warned = () => state.logs.filter((line) => new RegExp(`^warn Schulnetz verweigert Seite ${page} [a-f0-9]{8} mode=6: 1 h nicht mehr gelesen$`, 'u').test(line)).length
    try {
      await runtime.pollAccount(guest.accountId)
      rules.forbidden.add(page)
      assert.equal((await poll()).failed, true)
      let stored = await link()
      assert.deepEqual(stored.pageRefusals, { [page]: 1 })
      assert.deepEqual(stored.forbiddenPages, {}, 'not left out after one refusal')
      assert.equal(stored.serverSession, null)
      assert.equal(warned(), 0)
      assert.equal((await poll()).failed, true)
      stored = await link()
      assert.deepEqual(Object.keys(stored.forbiddenPages), [page])
      assert.equal(stored.needsReauth, false, 'nobody is asked to sign in')
      assert.deepEqual(state.sent, [])
      assert.equal(warned(), 1)
      // Late for certain: degraded at once, not only when the last good check is ten minutes old.
      let health = await runtime.health()
      assert.equal(health.status, 'degraded')
      assert.equal(health.reason, 'overdue')
      assert.equal(health.gradeChecks.overdue, 1)
      // In the pause the page is not opened; a check without it, short or full, is never a good one.
      const before = asked()
      const snapshot = await snapshotOf(root, guest.accountId)
      state.calls.length = 0
      for (let index = 0; index < 10; index += 1) assert.notEqual((await poll()).gradesOk, true)
      assert.notEqual((await runtime.pollAccount(guest.accountId)).gradesOk, true)
      if (page === '1') assert.equal(state.calls.length, 0, 'no sign-in either: it opens the start page')
      else assert.equal(asked(), 0)
      assert.ok(before > 0)
      const later = await snapshotOf(root, guest.accountId)
      assert.equal(later.gradesFetchedAt, snapshot.gradesFetchedAt)
      assert.equal(later.fetchedAt, snapshot.fetchedAt, 'a read without the grades page is not a fresh one')
      health = await runtime.health()
      assert.equal(health.gradeChecks.overdue, 1)
      assert.ok(health.gradeChecks.maxAgeSeconds > 40 * 60)
      // After the hour it is tried once; refused again, it pauses again at once.
      state.clock += GRADE_PAGE_PAUSE_MS
      assert.notEqual((await poll()).gradesOk, true)
      assert.equal(warned(), 2)
      assert.equal((await runtime.health()).status, 'degraded')
      // The school answers normally after the next pause: all good, and the count starts over.
      rules.forbidden.clear()
      state.clock += GRADE_PAGE_PAUSE_MS
      assert.equal((await poll()).gradesOk, true)
      stored = await link()
      assert.deepEqual(stored.forbiddenPages, {})
      assert.deepEqual(stored.pageRefusals, {})
      assert.equal((await runtime.health()).status, 'ok')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})

test('a sign-in that lands on a refused start page follows the same rule and asks nobody to sign in', async () => {
  const rules = { signInRefused: true }
  const { root, runtime, guest, state, link } = await setup('session-refused-sign-in-', rules)
  const poll = async () => { state.clock += 4 * 60_000; return runtime.pollAccount(guest.accountId, { gradesOnly: true }) }
  try {
    assert.equal((await poll()).failed, true)
    assert.deepEqual((await link()).pageRefusals, { 1: 1 })
    assert.equal((await poll()).failed, true)
    const stored = await link()
    assert.deepEqual(Object.keys(stored.forbiddenPages), ['1'])
    assert.equal(stored.needsReauth, false)
    assert.deepEqual(state.sent, [])
    assert.equal((await runtime.health()).status, 'degraded')
    state.calls.length = 0
    assert.equal((await poll()).failed, true)
    assert.equal(state.calls.length, 0)
    rules.signInRefused = false
    state.clock += GRADE_PAGE_PAUSE_MS
    assert.equal((await poll()).failed, false)
    assert.deepEqual((await link()).pageRefusals, {})
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('refusal counts: only for the start and grades pages, cleared by a read, capped, and junk is dropped', () => {
  const at = Date.parse('2026-12-07T08:00:00Z')
  const iso = new Date(at).toISOString()
  assert.deepEqual(pageRefused({}, '21311', at), { forbiddenPages: {}, pageRefusals: { 21311: 1 }, pauseMs: 0 })
  assert.deepEqual(pageRefused({ pageRefusals: { 21311: 1 } }, '21311', at), { forbiddenPages: { 21311: iso }, pageRefusals: { 21311: 2 }, pauseMs: GRADE_PAGE_PAUSE_MS })
  assert.deepEqual(pageRefused({ pageRefusals: { 1: 1 } }, '21411', at), { forbiddenPages: { 21411: iso }, pageRefusals: { 1: 1 }, pauseMs: FORBIDDEN_PAGE_MS })
  assert.deepEqual(pageRefused({}, 'scheduler', at), { forbiddenPages: {}, pageRefusals: {}, pauseMs: 0 })
  assert.equal(pageRefused({ pageRefusals: { 1: 99 } }, '1', at).pageRefusals[1], 99)
  assert.deepEqual(pageRefusalsKept({ 1: 2, 21311: 1, 21411: 5, x: 1 }, ['1', '21111']), { 21311: 1 })
  assert.deepEqual(pageRefusalsKept({ 1: '2', 21311: -1 }), {})
  assert.deepEqual(pageRefusalsKept(null, ['1']), {})
})

test('one failed read keeps the session; an outage of the whole school signs in every second poll at most and asks nobody', async () => {
  const rules = {}
  const { root, runtime, guest, state, link } = await setup('session-doubt-', rules)
  const poll = async () => { state.clock += 4 * 60_000; return runtime.pollAccount(guest.accountId, { gradesOnly: true }) }
  try {
    await runtime.pollAccount(guest.accountId)
    rules.broken = 'school'
    assert.equal((await poll()).failed, true)
    assert.equal((await link()).readFailures, 1)
    rules.broken = ''
    assert.equal((await poll()).failed, false)
    assert.equal(state.sessions, 1, 'a single failure keeps the session')
    assert.equal((await link()).readFailures, undefined)
    rules.broken = 'school'
    for (let index = 0; index < 6; index += 1) assert.equal((await poll()).failed, true)
    assert.equal(state.sessions, 4, 'three sign-ins in six failed polls')
    assert.equal((await link()).needsReauth, false)
    assert.deepEqual(state.sent, [])
    rules.broken = ''
    assert.equal((await poll()).failed, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('maintenance: a login page that only announces it is a login page, and a sign-in outage is believed for a day at most', async () => {
  const notice = 'Am Samstag ist schulNetz wegen Wartungsarbeiten nicht erreichbar.'
  assert.equal(sessionDetail(`${BASE}/loginto.php?mode=2&lang=de`, loginPage(notice)).problem, 'login')
  assert.equal(sessionDetail(`${BASE}/`, loginPage(notice)).problem, 'login')
  assert.equal(sessionDetail(`${BASE}/`, `<html><body>${notice}</body></html>`).problem, 'maintenance')
  // A notice on a signed-in page was never a match: it prints page ids.
  assert.equal(sessionDetail(`${BASE}/index.php?pageid=1`, schoolPage('1', 'a1b2c3', notice)).problem, '')

  const { root, runtime, guest, state, link } = await setup('session-outage-', { transient: true })
  try {
    await runtime.pollAccount(guest.accountId)
    state.clock += 23 * 3600_000
    await runtime.pollAccount(guest.accountId)
    assert.equal((await link()).needsReauth, false)
    assert.deepEqual(state.sent, [])
    state.clock += 3600_000
    await runtime.pollAccount(guest.accountId)
    assert.equal((await link()).needsReauth, true, 'a day without one sign-in: the user is asked')
    state.clock += 3600_000
    await runtime.pollAccount(guest.accountId)
    assert.equal(state.logs.filter((line) => /Anmeldung nicht erneuert/u.test(line)).length >= 1, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the iCal shape capture never fails the read: 500, no answer, forbidden and a lost session', async () => {
  const cases = [
    ['500', () => response(500, 'Internal Server Error'), false],
    ['no answer', () => { throw new Error('synthetic network error') }, false],
    ['forbidden', (state) => { state.dead = true; return response(302, '', { location: 'loginto.php?&mode=6&lang=de' }) }, true],
    ['lost session', (state) => { state.dead = true; return response(302, '', { location: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=synthetic' }) }, true],
  ]
  for (const [name, ical, ended] of cases) {
    const captureRoot = await mkdtemp(join(tmpdir(), 'session-ical-fail-'))
    const capture = createPageCapture({ root: captureRoot, enabled: true, now: () => new Date('2026-12-07T08:00:00Z') })
    const { root, runtime, guest, state, link } = await setup('session-ical-fail-run-', { ical, extra: (pageId) => (pageId === '21311' ? gradesTable([['20.10.2026', 'Kesselprobe', '5']]) : '') }, { pageCapture: capture })
    try {
      const result = await runtime.pollAccount(guest.accountId)
      assert.ok(state.calls.some((url) => url.includes('pageid=22250')), name)
      assert.equal(result.failed, false, name)
      assert.equal(result.gradesOk, true, name)
      const snapshot = await snapshotOf(root, guest.accountId)
      assert.deepEqual(snapshot.readErrors, [], name)
      assert.equal(snapshot.grades.length > 0, true, name)
      const stored = await link()
      assert.equal(stored.lastError, '', name)
      assert.equal(stored.needsReauth, false, name)
      assert.equal(stored.serverSession == null, ended, `${name}: only an ended session is dropped`)
      assert.deepEqual(stored.forbiddenPages || {}, {}, name)
      // The next poll goes on quietly, with a new session only when the old one ended.
      state.clock += 3 * 60_000
      assert.equal((await runtime.pollAccount(guest.accountId, { gradesOnly: true })).gradesOk, true, name)
      assert.equal(state.sessions, ended ? 2 : 1, name)
      assert.deepEqual(state.sent, [], name)
    } finally {
      await capture.idle()
      await rm(root, { recursive: true, force: true })
      await rm(captureRoot, { recursive: true, force: true })
    }
  }
})

test('pace: 1 s for a background full read, 250 ms for a grade check and a pull, also one that waits behind a background read', async () => {
  assert.equal(SCHOOL_REQUEST_GAP_MS, 1000)
  assert.equal(SCHOOL_QUICK_GAP_MS, 250)
  const { root, runtime, guest, state } = await setup('session-pace-', {}, { options: { requestGapMs: 700, quickGapMs: 0, readNow: true } })
  const gaps = (from) => state.times.slice(from + 1).map((at, index) => at - state.times[from + index])
  const refresh = async () => {
    const request = Readable.from([])
    Object.assign(request, { method: 'POST', headers: { authorization: `Bearer ${guest.token}`, 'x-kanti-guest': guest.accountId }, socket: { remoteAddress: '198.51.100.10' } })
    let body = ''
    await runtime.handle(request, { writeHead() {}, end(chunk) { body = String(chunk || '') } }, new URL('http://127.0.0.1/api/v1/schulnetz/refresh'))
    return JSON.parse(body)
  }
  try {
    // The first read of a connection is waited for: quick.
    let started = Date.now()
    await runtime.pollAccount(guest.accountId)
    assert.ok(Date.now() - started < 3500, 'first read')
    let from = state.times.length
    state.clock += 5 * 60_000
    started = Date.now()
    await runtime.pollAccount(guest.accountId, { gradesOnly: true })
    assert.ok(Date.now() - started < 700, 'a grade check is not slowed down')
    // A background full read keeps the long gap until someone pulls to refresh, then finishes at the quick one.
    state.clock += 5 * 60_000
    from = state.times.length
    const background = runtime.pollAccount(guest.accountId)
    while (state.times.length < from + 3) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(Math.min(...gaps(from)) >= 690, `background gaps ${gaps(from)}`)
    started = Date.now()
    const answer = await refresh()
    await background
    assert.equal(answer.ok, true, JSON.stringify(answer))
    const rest = state.times.length - from - 3
    assert.ok(rest >= 3, `${rest} requests were left`)
    assert.ok(Date.now() - started < rest * 700 * 0.8, 'the waiting pull sped the background read up')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the largest read: a year request fails, 17 due weeks follow: 42 requests, 43 with the capture', async () => {
  const state = { calls: [], times: [], transid: 0xb000, sessions: 1, dead: false }
  const read = await scrapeWithSession(BASE, { php: 'server-session', id: SESSION_ID, transid: 'a1b2c3', userAgent: 'KantiTest' }, fakeSchool(state), { icalShape: true, today: '2026-11-11', now: '2026-11-11T08:00:00.000Z' })
  assert.equal(read.problem, '')
  const weeks = (pageId) => state.calls.filter((url) => url.includes('scheduler_processor') && url.includes(`pageid=${pageId}`)).length
  assert.deepEqual([weeks('22202'), weeks('21312')], [2 * WEEK_PROBE + 1 + WEEK_BATCH + 1, 2 * WEEK_PROBE + 1 + WEEK_BATCH + 1])
  assert.equal(state.calls.length, 43)
})
