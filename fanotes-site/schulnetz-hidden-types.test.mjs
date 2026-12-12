// Agenda types the owner hid in schulNetz (page 22202 "Schülerinnen- und Schülerplan", toggles 0_stp / 5_trm / 1_pru).
// A GET of a toggle link flips a stored per-user preference: the general guards reject every eventtype URL, and only
// the dedicated toggle path of a full read may switch a hidden type on for its scan and back off afterwards.
// Every page here is synthetic: the structure of the real 5.14.1 markup with invented names, rooms and dates.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createSchulnetzRuntime } from './schulnetz-api.mjs'
import {
  AGENDA_PENDING_MS, AGENDA_TOGGLE_CODES, agendaPendingKept, agendaPendingWith, agendaToggleAllowed, agendaToggleState, agendaToggleUrl, cleanHiddenTypes, diffSnapshots,
  hiddenEventTypes, mondaysBetween, parseRawSnapshot, schulnetzCallAllowed,
} from './schulnetz-logic.mjs'
import { scrapeWithSession } from './schulnetz-web.mjs'
import { createPageCapture } from './schulnetz-capture.mjs'

const BASE = 'https://www.schulnetz-ag.ch/aksa'
const SESSION_ID = 'f1a2b3c4d5e6f708'
const DEVICE = '0123456789abcdef01234567'
const LABELS = { '0_stp': ['Stundenplan', '#77B0D4'], '5_trm': ['Termine', '#B8DAF2'], '1_pru': ['Prüfungen', '#f7bc19'], '3_haa': ['Hausaufgaben', '#c0e0c0'] }

/** One toggle link exactly as schulNetz 5.14.1 prints it: raised when the type is visible, mouse-over styles when hidden. */
const toggleLink = (code, visible, transid, pageId = '22202') => {
  const [label, color] = LABELS[code] || [code, '#cccccc']
  const href = `index.php?pageid=${pageId}&amp;id=${SESSION_ID}&amp;transid=${transid}&amp;eventtype=${code}`
  return visible
    ? `<a href="${href}" class="mdl-button mdl-js-button mdl-button--small mdl-button--raised" style="background-color: ${color}; color: black;">${label}</a>`
    : `<a href="${href}" class="mdl-button mdl-js-button mdl-button--small" style="color: black;" onmouseover="this.style.backgroundColor = '${color}';" onmouseout="this.style.backgroundColor = 'transparent'">${label}</a>`
}

const planPage = (agenda, transid, { extraToggles = '' } = {}) => `<html><body>
<a href="index.php?pageid=1&amp;id=${SESSION_ID}&amp;transid=${transid}">Start</a>
<a href="index.php?pageid=21311&amp;id=${SESSION_ID}&amp;transid=${transid}">Noten</a>
<a href="index.php?pageid=22202&amp;id=${SESSION_ID}&amp;transid=${transid}">Schülerplan</a>
<div class="mdl-cell mdl-cell--12-col">${['0_stp', '5_trm', '1_pru'].map((code) => toggleLink(code, agenda[code], transid)).join('\n')}${extraToggles ? `\n${extraToggles}` : ''}</div>
<div id="scheduler_here" class="dhx_cal_container"></div>
<script>loadStundenplanReal('scheduler_processor.php?view=week&ansicht=schueleransicht&id=${SESSION_ID}&transid=${transid}&pageid=22202');
createGridView({ from: new Date("2026-11-30"), to: new Date("2027-01-03") })</script>
</body></html>`

const otherPage = (pageId, transid) => `<html><body>
<a href="index.php?pageid=1&amp;id=${SESSION_ID}&amp;transid=${transid}">Start</a>
<a href="index.php?pageid=21311&amp;id=${SESSION_ID}&amp;transid=${transid}">Noten</a>
<a href="index.php?pageid=22202&amp;id=${SESSION_ID}&amp;transid=${transid}">Schülerplan</a>
${pageId === '21312' ? `<script>loadStundenplanReal('scheduler_processor.php?view=week&ansicht=klassenuebersicht&id=${SESSION_ID}&transid=${transid}&pageid=21312')</script>` : ''}
<h1>Seite ${pageId}</h1></body></html>`

const addDay = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

const examXml = (id, day, from, to, title, type) => `<event id="${id}"><start_date>${day} ${from}</start_date><end_date>${day} ${to}</end_date><text>${title}</text><event_type>${type}</event_type></event>`

/** The week's events of the visible types only, as the real scheduler answers. [lessons] can change a lesson per week. */
const weekXml = (monday, agenda, lessons = {}, feedExams = {}) => {
  const events = []
  if (agenda['0_stp']) {
    const tuesday = lessons[monday] || {}
    events.push(`<event id="L1"><start_date>${monday} 08:15</start_date><end_date>${monday} 09:00</end_date><text>Zaubertrank</text><zimmerkuerzel>T3</zimmerkuerzel><event_type>0_stp</event_type></event>`)
    events.push(`<event id="L2"><start_date>${addDay(monday, 1)} 10:00</start_date><end_date>${addDay(monday, 1)} 10:45</end_date><text>Sternkunde</text><zimmerkuerzel>${tuesday.room || 'S1'}</zimmerkuerzel><event_type>0_stp</event_type>${tuesday.cancelled ? '<markierung>deleted</markierung>' : ''}</event>`)
  }
  if (agenda['5_trm']) events.push(`<event id="T1"><start_date>${addDay(monday, 2)} 14:00</start_date><end_date>${addDay(monday, 2)} 16:00</end_date><text>Waldlauf</text><event_type>5_trm</event_type></event>`)
  for (const [type, title] of feedExams[monday] || []) if (agenda[type]) events.push(examXml(`F${events.length}`, addDay(monday, 3), '10:00', '10:45', title, type))
  return `<?xml version='1.0' encoding='utf-8' ?><data>${events.join('')}</data>`
}

const reply = (status, body, { location = '', cookies = [] } = {}) => ({
  status,
  headers: { get: (name) => (name.toLowerCase() === 'location' ? location : null) },
  setCookies: cookies,
  text: async () => body,
})

/**
 * A school whose toggle links really flip a stored per-user state and whose every page mints a new transid. The
 * scheduler answers only with the transid of the page opened last (else <data></data>); a toggle only with the
 * latest 22202 page's transid. [rules]: refuse (toggles are answered but nothing flips), failToggles (the next n
 * toggles answer HTTP 500 without flipping), onScheduler(state, url) (an outside change during the read), signIn.
 */
const toggleSchool = (state, rules = {}) => async (url, options = {}) => {
  const target = String(url)
  state.calls.push(target)
  if ((options.method || 'GET') !== 'GET') throw new Error(`not a GET: ${options.method}`)
  if (rules.signIn) {
    if (target.includes('login.microsoftonline.com')) return reply(302, '', { location: `${BASE}/?code=synthetic-code` })
    if (target.includes('/aksa/?code=')) {
      state.transid += 1
      state.last = { pageId: '1', transid: state.transid.toString(16) }
      return reply(200, otherPage('1', state.last.transid), { cookies: ['PHPSESSID=server-session; Path=/; HttpOnly'] })
    }
    if (!String(options.headers?.Cookie || '').includes('PHPSESSID=server-session')) {
      return reply(302, '', { location: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=synthetic' })
    }
  }
  const query = new URL(target).searchParams
  const pageId = query.get('pageid') || ''
  if (target.includes('scheduler_processor')) {
    rules.onScheduler?.(state, target)
    const fresh = state.last.pageId === pageId && query.get('transid') === state.last.transid
    // A year request answers with every week of its range, one week's answer after the other.
    const mondays = mondaysBetween(query.get('min_date'), addDay(query.get('max_date'), -1))
    const inner = (xml) => xml.replace(/^[\s\S]*?<data>/u, '').replace(/<\/data>\s*$/u, '')
    if (fresh && pageId === '21312' && mondays.some((monday) => state.planExams[monday])) {
      const events = mondays.filter((monday) => state.planExams[monday]).map((monday) => examXml('P1', addDay(monday, 4), '08:15', '09:00', state.planExams[monday], '1_pru'))
      return reply(200, `<?xml version='1.0' encoding='utf-8' ?><data>${events.join('')}</data>`)
    }
    if (!fresh || pageId !== '22202') return reply(200, "<?xml version='1.0' encoding='utf-8' ?><data></data>")
    return reply(200, `<?xml version='1.0' encoding='utf-8' ?><data>${mondays.map((monday) => inner(weekXml(monday, state.agenda, state.lessons, state.feedExams))).join('')}</data>`)
  }
  const code = query.get('eventtype')
  if (code) {
    state.toggles.push({ code, transid: query.get('transid'), latest: state.last.pageId === '22202' ? state.last.transid : '', at: state.calls.length - 1 })
    if (state.last.pageId !== '22202' || query.get('transid') !== state.last.transid) {
      state.stale += 1
      return reply(302, '', { location: `${BASE}/loginto.php?mode=4&lang=de` })
    }
    if (rules.failToggles > 0) {
      rules.failToggles -= 1
      return reply(500, 'Internal Server Error')
    }
    if (!rules.refuse) state.agenda[code] = !state.agenda[code]
  }
  state.transid += 1
  const transid = state.transid.toString(16)
  state.last = { pageId, transid }
  if (pageId === '22202') {
    state.plans.push({ transid, agenda: { ...state.agenda } })
    return reply(200, planPage(state.agenda, transid, { extraToggles: rules.extraToggles ? toggleLink('3_haa', false, transid) : '' }))
  }
  return reply(200, otherPage(pageId, transid))
}

const schoolState = (agenda) => ({ calls: [], toggles: [], plans: [], stale: 0, transid: 0xa000, last: { pageId: '', transid: '' }, agenda: { '0_stp': true, '5_trm': true, '1_pru': true, '3_haa': false, ...agenda }, lessons: {}, feedExams: {}, planExams: {} })
const session = { php: 'php', id: SESSION_ID, transid: 'a000', userAgent: 'KantiTest' }
const NOW = '2026-12-07T08:00:00Z'
const TODAY = '2026-12-07'
const toggleCalls = (calls) => calls.filter((url) => /eventtype/iu.test(url))
const lessonCalls = (calls) => calls.filter((url) => url.includes('scheduler_processor') && url.includes('pageid=22202'))
const storedLesson = (monday, room = 'S0') => ({ id: 'L2', start: `${addDay(monday, 1)}T10:00:00`, end: `${addDay(monday, 1)}T10:45:00`, text: 'Sternkunde', courseName: 'Sternkunde', teachers: [], status: '', eventType: 'lesson', room })
/** Where a direct read stores its pending types (the runtime uses the account's link). */
const pendingStore = (initial = []) => {
  const store = { codes: [...initial], saves: [] }
  store.options = { agendaPending: async (codes) => { store.codes = [...codes]; store.saves.push([...codes]) } }
  return store
}
const scrape = (state, rules = {}, options = {}) => scrapeWithSession(BASE, session, toggleSchool(state, rules), { today: TODAY, now: NOW, ...pendingStore().options, ...options })

// --- parsing ------------------------------------------------------------------------------------------------

test('hidden types come from the 22202 toggle links: raised is visible, the mouse-over link is hidden', () => {
  const all = { '0_stp': true, '5_trm': true, '1_pru': true }
  assert.deepEqual(hiddenEventTypes(planPage(all, 'c0ffee')), [])
  assert.deepEqual(hiddenEventTypes(planPage({ ...all, '0_stp': false }, 'c0ffee')), ['0_stp'])
  assert.deepEqual(hiddenEventTypes(planPage({ '0_stp': false, '5_trm': true, '1_pru': false }, 'c0ffee')), ['0_stp', '1_pru'])
  assert.equal(agendaToggleState(planPage({ ...all, '5_trm': false }, 'c0ffee'), '5_trm'), 'off')
  assert.equal(agendaToggleState(planPage(all, 'c0ffee'), '5_trm'), 'on')
  // No toggle links (another page, a login wall): nothing is known, every type counts as visible.
  assert.deepEqual(hiddenEventTypes(otherPage('21311', 'c0ffee')), [])
  assert.equal(agendaToggleState(otherPage('21311', 'c0ffee'), '0_stp'), '')
  // Two links of one type that disagree: no clear state, so nothing is ever toggled on it.
  assert.equal(agendaToggleState(`${toggleLink('0_stp', true, 'c0ffee')}${toggleLink('0_stp', false, 'c0ffee')}`, '0_stp'), '')
  assert.deepEqual(cleanHiddenTypes({ hiddenTypes: ['1_pru', '0_stp', 'x', 7, '0_stp'] }), ['0_stp', '1_pru'])
  assert.deepEqual(cleanHiddenTypes({ hiddenTypes: 'eventtype' }), [])
  assert.deepEqual(parseRawSnapshot({}).hiddenTypes, [])
})

// --- guards -------------------------------------------------------------------------------------------------

test('the general read guard rejects every eventtype URL, on 22202 and 21374, plain or encoded', () => {
  for (const code of ['0_stp', '1_pru', '3_haa', '4_spl', '5_trm', '6_lrn', '7_beo']) {
    for (const pageId of ['22202', '21374']) {
      const query = `pageid=${pageId}&id=${SESSION_ID}&transid=a1b2c3&eventtype=${code}`
      assert.equal(schulnetzCallAllowed('GET', `${BASE}/index.php?${query}`), false, query)
      assert.equal(schulnetzCallAllowed('GET', `${BASE}/index.php?${query.replace('eventtype', 'event%74ype')}`), false, `encoded ${query}`)
      assert.equal(schulnetzCallAllowed('GET', `${BASE}/scheduler_processor.php?${query}`), false, `scheduler ${query}`)
      assert.equal(schulnetzCallAllowed('GET', `${BASE}/?${query}`), false, `landing ${query}`)
    }
  }
  assert.equal(schulnetzCallAllowed('GET', `${BASE}/index.php?pageid=22202&id=${SESSION_ID}&transid=a1b2c3`), true)
})

test('only the narrow toggle check lets a type toggle through: 22202, three codes, this session, a link of the page', () => {
  const page = planPage({ '0_stp': false, '5_trm': false, '1_pru': false }, 'b0b0b0', { extraToggles: toggleLink('3_haa', false, 'b0b0b0') })
  const link = (code, transid = 'b0b0b0', pageId = '22202') => `${BASE}/index.php?pageid=${pageId}&id=${SESSION_ID}&transid=${transid}&eventtype=${code}`
  for (const code of AGENDA_TOGGLE_CODES) {
    assert.equal(agendaToggleAllowed(link(code), { html: page, sessionId: SESSION_ID, root: BASE }), true, code)
    assert.equal(agendaToggleUrl(page, code, BASE, SESSION_ID), link(code))
  }
  const refused = [
    [link('3_haa'), page, SESSION_ID],
    [link('0_stp', 'a0a0a0'), page, SESSION_ID],
    [link('0_stp'), planPage({ '0_stp': false }, 'a0a0a0'), SESSION_ID],
    [link('0_stp'), page, 'abcdef0123456789'],
    [link('0_stp', 'b0b0b0', '21374'), page, SESSION_ID],
    [`${link('0_stp')}&action=none`, page, SESSION_ID],
    [`${link('0_stp')}&numRows=99`, page, SESSION_ID],
    [`${link('0_stp')}#x`, page, SESSION_ID],
    [link('0_stp').replace('eventtype', 'event%74ype'), page, SESSION_ID],
    [link('0_stp').replace('https:', 'http:'), page, SESSION_ID],
    [link('0_stp').replace('www.schulnetz-ag.ch', 'schulnetz.evil.tld'), page, SESSION_ID],
    [link('0_stp').replace('/aksa/index.php', '/aksa/'), page, SESSION_ID],
    [link('0_stp'), page, ''],
  ]
  for (const [url, html, id] of refused) assert.equal(agendaToggleAllowed(url, { html, sessionId: id, root: BASE }), false, url)
  assert.equal(agendaToggleUrl(page, '3_haa', BASE, SESSION_ID), '')
  assert.equal(agendaToggleUrl(page, '0_stp', BASE, 'abcdef0123456789'), '')
  // The 21374 overview prints seven toggles; none of them is ever a toggle this code sends.
  const overview = ['0_stp', '1_pru', '3_haa', '4_spl', '5_trm', '6_lrn', '7_beo'].map((code) => toggleLink(code, false, 'b0b0b0', '21374')).join('')
  for (const code of ['0_stp', '1_pru', '3_haa', '4_spl', '5_trm', '6_lrn', '7_beo']) {
    assert.equal(agendaToggleUrl(overview, code, BASE, SESSION_ID), '', code)
    assert.equal(agendaToggleAllowed(link(code, 'b0b0b0', '21374'), { html: overview, sessionId: SESSION_ID, root: BASE }), false, code)
  }
})

// --- the read -----------------------------------------------------------------------------------------------

test('a hidden timetable is switched on for the scan and back off: two toggles, the ON page transid, final state OFF', async () => {
  const state = schoolState({ '0_stp': false })
  const read = await scrape(state)
  assert.equal(read.problem, '')
  assert.deepEqual(state.toggles.map((toggle) => toggle.code), ['0_stp', '0_stp'])
  assert.equal(state.agenda['0_stp'], false, 'the owner setting is as it was')
  assert.equal(state.stale, 0)
  // Every toggle used the transid of the 22202 page loaded right before it.
  for (const toggle of state.toggles) assert.equal(toggle.transid, toggle.latest)
  const [on, off] = state.toggles.map((toggle) => toggle.at)
  const weeks = state.calls.slice(on + 1, off).filter((url) => url.includes('scheduler_processor') && url.includes('pageid=22202'))
  assert.ok(weeks.length > 0)
  const onPage = state.plans.find((plan) => plan.agenda['0_stp'])
  for (const url of weeks) assert.equal(new URL(url).searchParams.get('transid'), onPage.transid)
  assert.equal(lessonCalls(state.calls).length, weeks.length, 'no lesson week outside the ON window')
  assert.ok(read.events.some((event) => event.id === 'L1'))
  assert.deepEqual(read.hiddenTypes, [])
  assert.deepEqual(read.agendaUnrestored, [])
  assert.deepEqual(read.agendaLog, ['agenda-toggle 0_stp on ok', 'agenda-toggle 0_stp off ok'])
})

test('all three hidden: switched on in the order 0_stp, 5_trm, 1_pru and back, each link from the latest page', async () => {
  const state = schoolState({ '0_stp': false, '5_trm': false, '1_pru': false })
  const read = await scrape(state, { extraToggles: true })
  assert.deepEqual(state.toggles.map((toggle) => toggle.code), ['0_stp', '5_trm', '1_pru', '0_stp', '5_trm', '1_pru'])
  for (const toggle of state.toggles) assert.equal(toggle.transid, toggle.latest)
  assert.equal(state.stale, 0)
  assert.deepEqual(state.agenda, { '0_stp': false, '5_trm': false, '1_pru': false, '3_haa': false })
  assert.deepEqual(read.hiddenTypes, [])
  assert.equal(toggleCalls(state.calls).filter((url) => url.includes('3_haa')).length, 0, '3_haa is never toggled')
})

test('a visible type is never toggled; a visible plan is read with no toggle at all', async () => {
  const state = schoolState({})
  const read = await scrape(state, { extraToggles: true })
  assert.deepEqual(toggleCalls(state.calls), [])
  assert.ok(lessonCalls(state.calls).length > 0)
  assert.deepEqual(read.hiddenTypes, [])
})

test('a toggle that does not switch on: lessons kept, nothing read, hiddenTypes set, nothing switched back', async () => {
  const state = schoolState({ '0_stp': false })
  const previousEvents = [storedLesson('2026-12-07'), storedLesson('2026-12-14')]
  const weekRead = { '2026-12-07': '2026-12-01T08:00:00.000Z', '2026-12-14': '2026-12-01T08:00:00.000Z' }
  const weekFetched = { ...weekRead }
  const read = await scrape(state, { refuse: true }, { previousEvents, weekRead, weekFetched })
  assert.equal(toggleCalls(state.calls).length, 1, 'one attempt to switch on, no restore of what never switched on')
  assert.equal(state.agenda['0_stp'], false)
  assert.deepEqual(lessonCalls(state.calls), [], 'no lesson week is asked for')
  assert.deepEqual(read.events, previousEvents)
  assert.deepEqual(read.weekRead, weekRead)
  assert.deepEqual(read.weekFetched, weekFetched)
  assert.deepEqual(read.hiddenTypes, ['0_stp'])
  assert.ok(read.agendaLog.includes('agenda-toggle 0_stp on failed fallback'))
  assert.ok(read.agendaLog.includes('hidden types=0_stp lessons kept'))
})

test('the switch-on fails after the first type: the rest stay unread, the first is still switched back', async () => {
  const state = schoolState({ '0_stp': false, '5_trm': false })
  let toggles = 0
  const school = toggleSchool(state)
  const read = await scrapeWithSession(BASE, session, async (url, options) => {
    if (String(url).includes('eventtype=5_trm') && toggles++ === 0) {
      state.calls.push(String(url))
      state.toggles.push({ code: '5_trm', transid: '', latest: '' })
      return reply(500, 'Internal Server Error')
    }
    return school(url, options)
  }, { today: TODAY, now: NOW, ...pendingStore().options })
  assert.deepEqual(state.toggles.map((toggle) => toggle.code), ['0_stp', '5_trm', '0_stp'])
  assert.deepEqual(state.agenda, { '0_stp': false, '5_trm': false, '1_pru': true, '3_haa': false })
  assert.deepEqual(read.hiddenTypes, ['5_trm'])
  assert.ok(read.events.some((event) => event.id === 'L1'), 'the timetable was read')
})

test('the network drops right after a type was switched on: the read fails, the type is still switched back', async () => {
  const state = schoolState({ '0_stp': false, '5_trm': false })
  const school = toggleSchool(state)
  const agendaLog = []
  let drops = 0
  await assert.rejects(scrapeWithSession(BASE, session, async (url, options) => {
    const target = String(url)
    // The second switch-on gets no answer, and neither do the three tries of the plain page after it.
    if (target.includes('eventtype=5_trm') || (drops > 0 && drops < 4)) {
      drops += 1
      throw new Error('synthetic network error')
    }
    return school(url, options)
  }, { today: TODAY, now: NOW, agendaLog, ...pendingStore().options }))
  assert.deepEqual(state.toggles.map((toggle) => toggle.code), ['0_stp', '0_stp'])
  assert.equal(state.agenda['0_stp'], false, 'switched back although the read threw')
  assert.equal(state.agenda['5_trm'], false)
  assert.equal(state.stale, 0)
  assert.ok(agendaLog.includes('agenda-toggle 0_stp off ok'), 'the caller has the lines of a read that threw')
})

test('a switch-on without an answer that takes effect late is still switched back', async () => {
  const state = schoolState({ '0_stp': false })
  const school = toggleSchool(state)
  let late = false
  const read = await scrapeWithSession(BASE, session, async (url, options) => {
    const target = String(url)
    if (target.includes('eventtype') && !late) {
      late = true
      throw new Error('synthetic timeout')
    }
    const answer = await school(url, options)
    // The plain page after it still shows the type hidden; only then the school applies the toggle.
    if (late && state.toggles.length === 0 && target.includes('pageid=22202') && !state.agenda['0_stp']) state.agenda['0_stp'] = true
    return answer
  }, { today: TODAY, now: NOW, ...pendingStore().options })
  assert.deepEqual(read.hiddenTypes, ['0_stp'])
  assert.equal(state.toggles.length, 1, 'only the switch back reached the school')
  assert.equal(state.agenda['0_stp'], false)
  assert.deepEqual(read.agendaUnrestored, ['0_stp'], 'the next read looks once more: the unanswered toggle could still take effect')
})

test('a restore that fails once is retried once after a fresh state check; failing twice there is no third', async () => {
  // The first toggle switches on; the next one (the restore) answers 500 without flipping.
  const once = schoolState({ '0_stp': false })
  const rulesOnce = {}
  const read = await scrapeWithSession(BASE, session, async (url, options) => {
    if (String(url).includes('eventtype') && once.toggles.length === 1) rulesOnce.failToggles = 1
    return toggleSchool(once, rulesOnce)(url, options)
  }, { today: TODAY, now: NOW, ...pendingStore().options })
  assert.deepEqual(once.toggles.map((toggle) => toggle.code), ['0_stp', '0_stp', '0_stp'])
  assert.equal(once.agenda['0_stp'], false)
  assert.equal(once.stale, 0, 'the retry took its link from a fresh 22202 page')
  assert.ok(read.agendaLog.includes('agenda-toggle 0_stp off retry'))
  assert.ok(read.agendaLog.includes('agenda-toggle 0_stp off ok'))
  assert.deepEqual(read.agendaUnrestored, [])

  const twice = schoolState({ '0_stp': false })
  const rulesTwice = {}
  const failed = await scrapeWithSession(BASE, session, async (url, options) => {
    if (String(url).includes('eventtype') && twice.toggles.length === 1) rulesTwice.failToggles = 5
    return toggleSchool(twice, rulesTwice)(url, options)
  }, { today: TODAY, now: NOW, ...pendingStore().options })
  assert.equal(twice.toggles.length, 3, 'one switch-on, one restore, one retry: never a third restore')
  assert.equal(twice.stale, 0)
  assert.ok(failed.agendaLog.includes('agenda-toggle 0_stp off failed'))
  assert.deepEqual(failed.agendaUnrestored, ['0_stp'])
  assert.deepEqual(failed.hiddenTypes, [], 'the data was read while it was on')
})

test('a restore answered with the page still ON is retried from that page; a type already OFF is never flipped', async () => {
  const state = schoolState({ '0_stp': false })
  const rules = {}
  const read = await scrapeWithSession(BASE, session, async (url, options) => {
    // The restore is answered, but the school keeps the type on once.
    rules.refuse = String(url).includes('eventtype') && state.toggles.length === 1
    return toggleSchool(state, rules)(url, options)
  }, { today: TODAY, now: NOW, ...pendingStore().options })
  assert.equal(state.toggles.length, 3)
  for (const toggle of state.toggles) assert.equal(toggle.transid, toggle.latest)
  assert.equal(state.agenda['0_stp'], false)
  assert.deepEqual(read.agendaUnrestored, [])

  // Someone else switched it off meanwhile (the app's own read): the state check sees OFF and sends nothing.
  const other = schoolState({ '0_stp': false })
  let flipped = false
  const quiet = await scrape(other, { onScheduler: (school) => { if (!flipped) { flipped = true; school.agenda['0_stp'] = false } } })
  assert.equal(other.toggles.length, 1, 'switched on once, never flipped back blind')
  assert.equal(other.agenda['0_stp'], false)
  assert.ok(quiet.agendaLog.includes('agenda-toggle 0_stp off already') || quiet.agendaLog.includes('agenda-toggle 0_stp hidden meanwhile lessons kept'))
})

test('another reader hides the timetable mid-read: one plain 22202 check, lesson weeks not read, nothing toggled', async () => {
  const state = schoolState({})
  const previousEvents = ['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'].map((monday) => storedLesson(monday))
  const weekRead = Object.fromEntries(['2026-11-30', '2026-12-07'].map((monday) => [monday, '2026-12-01T08:00:00.000Z']))
  let seen = 0
  const read = await scrape(state, {
    // The app switched 0_stp on before this read and switches it off while this read's year request is answered.
    onScheduler: (school, url) => { if (url.includes('pageid=22202') && ++seen === 1) school.agenda['0_stp'] = false },
  }, { previousEvents, weekRead, weekFetched: { ...weekRead } })
  assert.deepEqual(toggleCalls(state.calls), [])
  assert.equal(state.calls.filter((url) => url.includes('/index.php?') && url.includes('pageid=22202')).length, 2, 'the plan page and one plain check')
  assert.deepEqual(read.events.filter((event) => event.id === 'L2' && event.room === 'S0').length, previousEvents.length, 'stored lessons stay')
  assert.deepEqual(read.weekRead, weekRead)
  assert.deepEqual(read.hiddenTypes, ['0_stp'])
})

test('a grade check never toggles; with the timetable hidden it asks for no lesson week and keeps the stored types', async () => {
  const state = schoolState({ '0_stp': false })
  const previousEvents = [storedLesson('2026-12-07')]
  const read = await scrape(state, {}, { gradesOnly: true, previousEvents, weekFetched: { '2026-12-07': '2026-12-06T08:00:00.000Z' } })
  assert.ok(state.calls.some((url) => url.includes('pageid=22202')), 'the lesson check opened the plan page')
  assert.deepEqual(toggleCalls(state.calls), [])
  assert.deepEqual(lessonCalls(state.calls), [])
  assert.deepEqual(read.events, previousEvents)
  assert.equal(read.lessonsRead, false)
  assert.equal(read.hiddenTypes, null, 'a grade check does not decide the stored hidden types')
})

// --- pending types: "on for the scan, then off again" survives anything ------------------------------------------

test('each type is stored before its toggle is sent and removed only after it was seen off', async () => {
  const state = schoolState({ '0_stp': false, '1_pru': false })
  const steps = []
  const school = toggleSchool(state)
  await scrapeWithSession(BASE, session, async (url, options) => {
    if (String(url).includes('eventtype')) steps.push(`toggle ${new URL(String(url)).searchParams.get('eventtype')}`)
    return school(url, options)
  }, { today: TODAY, now: NOW, agendaPending: async (codes) => { steps.push(`store ${codes.join(',') || '-'}`) } })
  assert.deepEqual(steps, ['store 0_stp', 'toggle 0_stp', 'store 0_stp,1_pru', 'toggle 1_pru', 'toggle 0_stp', 'store 1_pru', 'toggle 1_pru', 'store -'])
})

test('nothing is switched on when it cannot be stored first', async () => {
  for (const agendaPending of [async () => { throw new Error('synthetic disk full') }, undefined]) {
    const state = schoolState({ '0_stp': false, '5_trm': false })
    const previousEvents = [storedLesson('2026-12-07')]
    const read = await scrape(state, {}, { agendaPending, previousEvents })
    assert.equal(read.problem, '')
    assert.deepEqual(toggleCalls(state.calls), [])
    assert.deepEqual(read.events, previousEvents, 'stored lessons stay')
    assert.deepEqual(read.hiddenTypes, ['0_stp', '5_trm'])
    assert.deepEqual(read.agendaUnrestored, [])
  }
  // The second type cannot be stored: it is not switched on, the first still goes back off.
  const state = schoolState({ '0_stp': false, '5_trm': false })
  await scrape(state, {}, { agendaPending: async (codes) => { if (codes.includes('5_trm')) throw new Error('synthetic disk full') } })
  assert.deepEqual(state.toggles.map((toggle) => toggle.code), ['0_stp', '0_stp'])
  assert.equal(state.agenda['0_stp'], false)
})

test('a stored type that a read finds off is cleared without a toggle; one found on is switched off once', async () => {
  const weekFetched = { '2026-12-07': '2026-12-06T08:00:00.000Z' }
  const off = schoolState({ '1_pru': false })
  const cleared = pendingStore(['1_pru'])
  const read = await scrape(off, {}, { gradesOnly: true, weekFetched, restoreAgenda: ['1_pru'], ...cleared.options })
  assert.deepEqual(toggleCalls(off.calls), [])
  assert.deepEqual(cleared.saves, [[]])
  assert.deepEqual(read.agendaUnrestored, [])

  const on = schoolState({})
  const restored = pendingStore(['1_pru'])
  const full = await scrape(on, {}, { restoreAgenda: ['1_pru'], ...restored.options })
  assert.deepEqual(on.toggles.map((toggle) => toggle.code), ['1_pru'])
  assert.equal(on.agenda['1_pru'], false)
  assert.deepEqual(restored.saves, [[]])
  assert.deepEqual(full.hiddenTypes, [], 'it was visible while the weeks were read')
})

test('a grade check keeps its grades when the session ends while it switches a stored type off', async () => {
  const state = schoolState({})
  const school = toggleSchool(state)
  let weeksRead = false
  const store = pendingStore(['5_trm'])
  const read = await scrapeWithSession(BASE, session, async (url, options) => {
    const target = String(url)
    if (target.includes('scheduler_processor')) weeksRead = true
    else if (weeksRead) return reply(302, '', { location: 'loginto.php?&mode=5&lang=de' })
    return school(url, options)
  }, { today: TODAY, now: NOW, gradesOnly: true, weekFetched: { '2026-12-07': '2026-12-06T08:00:00.000Z' }, restoreAgenda: ['5_trm'], ...store.options })
  assert.equal(read.problem, '')
  assert.equal(read.gradesRead, true)
  assert.match(read.sessionEnded, /^inactivity/u)
  assert.deepEqual(read.agendaUnrestored, ['5_trm'])
  assert.deepEqual(store.codes, ['5_trm'])
})

test('the stored pending types: clean codes and times only, 24 hours, and a known code keeps its time', () => {
  const at = Date.parse(NOW)
  const iso = (ms) => new Date(at + ms).toISOString()
  const stored = { '0_stp': iso(-1000), '5_trm': iso(-AGENDA_PENDING_MS), '1_pru': iso(3_600_000), '3_haa': iso(-1000), x: 1 }
  assert.deepEqual(agendaPendingKept(stored, at), { '0_stp': iso(-1000) })
  assert.deepEqual(agendaPendingWith(stored, ['0_stp', '1_pru', '3_haa'], at), { '0_stp': iso(-1000), '1_pru': iso(0) })
  for (const junk of [null, 'x', [], { '0_stp': 'later' }]) assert.deepEqual(agendaPendingKept(junk, at), {})
})

/** The server runtime over one data folder; [restart] is a new process on the same files. */
const server = async (agenda, rules) => {
  const root = await mkdtemp(join(tmpdir(), 'pending-types-'))
  const state = { ...schoolState(agenda), clock: Date.parse(NOW), sent: [], logs: [] }
  const key = randomBytes(32)
  const start = (fetch = toggleSchool(state, rules)) => createSchulnetzRuntime({
    root, key, autostart: false, spacingMs: 0, fetch,
    now: () => new Date(state.clock),
    log: (level, message) => state.logs.push(`${level} ${message}`),
    fcmSend: async (message) => { state.sent.push(message.message.data.event); return { status: 200 } },
    pageCapture: createPageCapture({ root, enabled: false }),
  })
  const runtime = start()
  const guest = await runtime.createGuest('203.0.113.92')
  const signIn = { mode: 'web', baseUrl: BASE, deviceId: DEVICE, userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic' } }
  await runtime.linkAccount(guest.accountId, signIn)
  const link = async () => JSON.parse(await readFile(join(root, 'accounts', guest.accountId, 'link.json'), 'utf8'))
  return { root, state, start, runtime, id: guest.accountId, link, signIn }
}

test('the process dies right after switching a type on: the next process switches it off exactly once', async () => {
  const rules = { signIn: true }
  const { root, state, start, id, link } = await server({ '1_pru': false }, rules)
  try {
    const school = toggleSchool(state, rules)
    let died
    const dead = new Promise((resolveDead) => { died = resolveDead })
    // Every request after the switch-on never returns: this process is gone.
    const first = start(async (url, options) => {
      if (state.toggles.length) { died(); return new Promise(() => {}) }
      return school(url, options)
    })
    void first.pollAccount(id)
    await dead
    assert.equal(state.agenda['1_pru'], true, 'left switched on')
    assert.deepEqual(Object.keys((await link()).agendaPending), ['1_pru'])
    const next = start()
    state.clock += 3 * 60_000
    const result = await next.pollAccount(id)
    assert.equal(result.failed, false, state.logs.join('\n'))
    assert.deepEqual(state.toggles.map((toggle) => toggle.code), ['1_pru', '1_pru'])
    assert.equal(state.agenda['1_pru'], false)
    assert.equal((await link()).agendaPending, undefined)
    // Nothing is left over: the next read is a normal one, on for its scan and off again.
    state.clock += 31 * 60_000
    await next.pollAccount(id)
    assert.equal(state.toggles.length, 4)
    assert.equal(state.agenda['1_pru'], false)
    assert.equal((await link()).agendaPending, undefined)
    assert.equal(state.stale, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the network goes away after switching on, the read throws: other saves keep the entry, the next poll switches off', async () => {
  const rules = { signIn: true }
  const { root, state, start, id, link } = await server({ '0_stp': false }, rules)
  try {
    const school = toggleSchool(state, rules)
    let down = true
    const runtime = start(async (url, options) => {
      if (down && state.toggles.length) throw new Error('synthetic network error')
      return school(url, options)
    })
    await assert.rejects(runtime.pollAccount(id))
    assert.equal(state.agenda['0_stp'], true)
    const at = (await link()).agendaPending['0_stp']
    assert.ok(at)
    // Another writer of the link (a push token) leaves it alone.
    await runtime.addFcmToken(id, `${'e'.repeat(40)}:APA91b${'y'.repeat(120)}`)
    assert.deepEqual((await link()).agendaPending, { '0_stp': at })
    // Still down: the time of the first switch stays.
    state.clock += 3 * 60_000
    await assert.rejects(runtime.pollAccount(id))
    assert.deepEqual((await link()).agendaPending, { '0_stp': at })
    down = false
    state.clock += 3 * 60_000
    await runtime.pollAccount(id)
    assert.deepEqual(state.toggles.map((toggle) => toggle.code), ['0_stp', '0_stp'])
    assert.equal(state.agenda['0_stp'], false)
    assert.equal((await link()).agendaPending, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the session is lost after switching on, and so is the next one, and then the sign-in: a new sign-in still switches off', async () => {
  const rules = { signIn: true }
  const { root, state, start, id, link, signIn } = await server({ '5_trm': false }, rules)
  try {
    const school = toggleSchool(state, rules)
    let lost = true
    let signInDead = false
    const runtime = start(async (url, options) => {
      const target = String(url)
      if (signInDead && target.includes('login.microsoftonline.com')) return reply(200, '<html><head><title>Sign in</title></head><body><form action="https://login.microsoftonline.com/common/login"><input type="password" name="passwd"></form></body></html>')
      // Once the type is on, every page of every session answers "inactive" (mode 5).
      if (lost && state.toggles.length && target.includes('/aksa/index.php') && /[?&]id=/u.test(target)) return reply(302, '', { location: 'loginto.php?&mode=5&lang=de' })
      if (signInDead && target.includes('/aksa/') && !target.includes('login')) return reply(302, '', { location: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=synthetic' })
      return school(url, options)
    })
    await runtime.pollAccount(id)
    assert.equal(state.agenda['5_trm'], true)
    assert.equal(state.toggles.length, 1, 'neither session could switch it off')
    assert.deepEqual(Object.keys((await link()).agendaPending), ['5_trm'])
    // Now the sign-in itself ends and needs the user.
    signInDead = true
    state.clock += 3 * 60_000
    await runtime.pollAccount(id)
    assert.equal((await link()).needsReauth, true, state.logs.join('\n'))
    assert.deepEqual(Object.keys((await link()).agendaPending), ['5_trm'])
    // The user signs in again hours later: the rebuilt link keeps it, the first read switches it off.
    signInDead = false
    lost = false
    state.clock += 5 * 3_600_000
    await runtime.linkAccount(id, signIn)
    assert.deepEqual(Object.keys((await link()).agendaPending), ['5_trm'])
    await runtime.pollAccount(id)
    assert.deepEqual(state.toggles.map((toggle) => toggle.code), ['5_trm', '5_trm'])
    assert.equal(state.agenda['5_trm'], false)
    assert.equal((await link()).agendaPending, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('after 24 hours a stored type is dropped, never switched off: the owner may have shown it on purpose', async () => {
  const rules = { signIn: true }
  const { root, state, runtime, id, link } = await server({}, rules)
  try {
    await runtime.pollAccount(id)
    const file = join(root, 'accounts', id, 'link.json')
    await writeFile(file, JSON.stringify({ ...(await link()), agendaPending: { '1_pru': new Date(state.clock).toISOString() } }))
    state.clock += AGENDA_PENDING_MS
    await runtime.pollAccount(id)
    assert.deepEqual(state.toggles, [])
    assert.equal(state.agenda['1_pru'], true)
    assert.equal((await link()).agendaPending, undefined)
    assert.ok(state.logs.some((line) => /^warn agenda-toggle 1_pru pending expired [a-f0-9]{8}$/u.test(line)), state.logs.join('\n'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// --- another reader hides exams or appointments during the weeks --------------------------------------------------

const planVisits = (calls) => calls.filter((url) => url.includes('/index.php?') && url.includes('pageid=22202')).length
const fedExam = (monday, title = 'Prüfung Besenflug') => ({ id: 'F9', start: `${addDay(monday, 3)}T10:00:00`, end: `${addDay(monday, 3)}T10:45:00`, text: title, courseName: title, teachers: [], status: '', eventType: 'exam', room: '' })

test('an exam only the timetable feed lists goes missing while another reader hides its type: one look, it stays', async () => {
  for (const [type, title] of [['1_pru', 'Prüfung Besenflug'], ['5_trm', 'Prüfung Waldkunde']]) {
    const state = schoolState({})
    state.feedExams['2026-12-14'] = [[type, title]]
    state.planExams['2026-12-14'] = 'Prüfung Zaubertrank'
    const first = await scrape(state)
    assert.equal(planVisits(state.calls), 1, 'nothing went missing: no extra request')
    const stored = first.exams.filter((event) => event.text === title)
    assert.equal(stored.length, 1)
    assert.equal(first.exams.length, 2)
    const again = schoolState({})
    Object.assign(again, { feedExams: state.feedExams, planExams: state.planExams })
    const same = await scrape(again, {}, { previousExams: first.exams, previousEvents: first.events })
    assert.equal(planVisits(again.calls), 1, 'nothing went missing: no extra request')
    assert.equal(same.exams.length, 2)
    // The app switched the type on for its scan and off again right before this read's week of 14 December.
    const raced = schoolState({})
    Object.assign(raced, { feedExams: state.feedExams, planExams: state.planExams })
    const read = await scrape(raced, {
      // While the year request is answered.
      onScheduler: (school, url) => { if (url.includes('pageid=22202')) school.agenda[type] = false },
    }, { previousExams: first.exams, previousEvents: first.events })
    assert.equal(planVisits(raced.calls), 2, 'the plan page and one plain look')
    assert.deepEqual(toggleCalls(raced.calls), [])
    assert.deepEqual(read.hiddenTypes, [type])
    assert.deepEqual(read.exams.filter((event) => event.text === title), stored, 'kept as stored')
    assert.equal(read.exams.length, 2)
    const week = { '2026-12-14': '2026-12-01T08:00:00.000Z' }
    const snapshot = (source) => ({ grades: [], events: source.events, exams: source.exams, hiddenTypes: source.hiddenTypes, weekFetched: week, weekRead: week, examWeekFetched: week })
    assert.deepEqual(diffSnapshots(snapshot(first), snapshot(read), {}, TODAY, new Date(NOW)), [], 'no "Prüfung entfällt"')
    // Visible again: the exam comes back as nothing new.
    assert.deepEqual(diffSnapshots(snapshot(read), snapshot(same), {}, TODAY, new Date(NOW)), [])
  }
})

test('an exam that is really gone is removed after the one look; a failed look keeps it', async () => {
  const gone = fedExam('2026-12-14')
  const state = schoolState({})
  state.planExams['2026-12-14'] = 'Prüfung Zaubertrank'
  const read = await scrape(state, {}, { previousExams: [gone] })
  assert.equal(planVisits(state.calls), 2)
  assert.deepEqual(read.exams.map((event) => event.text), ['Prüfung Zaubertrank'])
  assert.deepEqual(read.hiddenTypes, [])

  const unknown = schoolState({})
  unknown.planExams['2026-12-14'] = 'Prüfung Zaubertrank'
  const school = toggleSchool(unknown)
  const kept = await scrapeWithSession(BASE, session, async (url, options) => {
    if (String(url).includes('/index.php?') && String(url).includes('pageid=22202') && planVisits(unknown.calls) === 1) throw new Error('synthetic network error')
    return school(url, options)
  }, { today: TODAY, now: NOW, previousExams: [gone], ...pendingStore().options })
  assert.equal(kept.problem, '')
  assert.equal(kept.exams.length, 2)
})

test('this read switched another type on: the look before switching back also shows a type hidden meanwhile', async () => {
  const state = schoolState({ '0_stp': false })
  state.planExams['2026-12-14'] = 'Prüfung Zaubertrank'
  const read = await scrape(state, {
    onScheduler: (school, url) => { if (url.includes('pageid=22202')) school.agenda['1_pru'] = false },
  }, { previousExams: [fedExam('2026-12-14')] })
  assert.deepEqual(state.toggles.map((toggle) => toggle.code), ['0_stp', '0_stp'], 'the type another reader hid is never touched')
  assert.deepEqual(read.hiddenTypes, ['1_pru'])
  assert.equal(read.exams.length, 2)
  assert.equal(planVisits(state.calls), 4, 'plan, on, the look before switching back, off: no request for the missing exam')
})

// --- diffs --------------------------------------------------------------------------------------------------

test('no timetable, exam-removal or cancel news while a type is hidden, before or now', () => {
  const lesson = (extra = {}) => ({ id: 'L2', start: '2026-12-15T10:00:00', end: '2026-12-15T10:45:00', text: 'Sternkunde', courseName: 'Sternkunde', teachers: [], status: '', eventType: 'lesson', room: 'S1', marker: '', ...extra })
  const exam = { id: 'P1', start: '2026-12-17T10:00:00', end: '2026-12-17T10:45:00', text: 'Sternkunde Prüfung', courseName: 'Sternkunde', teachers: [], status: '', eventType: 'exam', room: 'S1' }
  const week = { '2026-12-14': '2026-12-01T08:00:00.000Z' }
  const base = { grades: [], events: [lesson()], exams: [exam], weekFetched: week, examWeekFetched: week, weekRead: week }
  const today = '2026-12-07'
  const at = new Date('2026-12-07T08:00:00Z')
  const titles = (previous, next) => diffSnapshots(previous, next, {}, today, at).map((change) => change.title)
  // The controls: with nothing hidden, each change is news.
  assert.deepEqual(titles(base, { ...base, events: [lesson({ status: 'cancelled', marker: 'cancelled' })] }), ['Lektion fällt aus'])
  assert.deepEqual(titles(base, { ...base, events: [lesson({ room: 'S9' })] }), ['Raum geändert'])
  const otherExam = { ...exam, id: 'P2', start: '2026-12-18T08:00:00', end: '2026-12-18T08:45:00', text: 'Zaubertrank Prüfung', courseName: 'Zaubertrank' }
  assert.ok(titles({ ...base, exams: [exam, otherExam] }, { ...base, exams: [otherExam] }).includes('Prüfung entfällt'))
  for (const side of ['previous', 'next', 'both']) {
    const hide = (code) => ({ previous: side !== 'next' ? [code] : [], next: side !== 'previous' ? [code] : [] })
    const stp = hide('0_stp')
    assert.deepEqual(titles({ ...base, hiddenTypes: stp.previous }, { ...base, hiddenTypes: stp.next, events: [lesson({ status: 'cancelled', marker: 'cancelled' })] }), [], side)
    assert.deepEqual(titles({ ...base, hiddenTypes: stp.previous }, { ...base, hiddenTypes: stp.next, events: [] }), [], side)
    assert.deepEqual(titles({ ...base, hiddenTypes: stp.previous }, { ...base, hiddenTypes: stp.next, events: [lesson({ room: 'S9' })] }), [], side)
    const pru = hide('1_pru')
    assert.deepEqual(titles({ ...base, exams: [exam, otherExam], hiddenTypes: pru.previous }, { ...base, exams: [otherExam], hiddenTypes: pru.next }), [], side)
    assert.deepEqual(titles({ ...base, hiddenTypes: pru.previous }, { ...base, exams: [{ ...exam, status: 'cancelled' }], hiddenTypes: pru.next }), [], side)
    // A moved exam (from the exam plan) is still news while exams are hidden.
    assert.deepEqual(titles({ ...base, hiddenTypes: pru.previous }, { ...base, exams: [{ ...exam, start: '2026-12-17T13:00:00', end: '2026-12-17T13:45:00' }], hiddenTypes: pru.next }), ['Prüfung verschoben'], side)
    // Termine hidden: lessons are still news.
    const trm = hide('5_trm')
    // An exam that is only missing proves nothing while any type is hidden; one the plan marks as cancelled does.
    for (const hidden of [stp, trm]) {
      assert.deepEqual(titles({ ...base, exams: [exam, otherExam], hiddenTypes: hidden.previous }, { ...base, exams: [otherExam], hiddenTypes: hidden.next }), [], side)
      assert.deepEqual(titles({ ...base, hiddenTypes: hidden.previous }, { ...base, exams: [{ ...exam, status: 'cancelled' }], hiddenTypes: hidden.next }), ['Prüfung fällt aus'], side)
    }
    assert.deepEqual(titles({ ...base, hiddenTypes: trm.previous }, { ...base, events: [lesson({ room: 'S9' })], hiddenTypes: trm.next }), ['Raum geändert'], side)
  }
})

// --- the server runtime -------------------------------------------------------------------------------------

test('server polls: hiding the timetable stores nothing new and pushes nothing; showing it again is no burst', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hidden-types-'))
  const state = { ...schoolState({}), clock: Date.parse(NOW), sent: [], logs: [] }
  const rules = { signIn: true }
  try {
    const runtime = createSchulnetzRuntime({
      root, key: randomBytes(32), autostart: false, spacingMs: 0,
      fetch: toggleSchool(state, rules),
      now: () => new Date(state.clock),
      log: (level, message) => state.logs.push(`${level} ${message}`),
      fcmSend: async (message) => { state.sent.push(message.message.data.event); return { status: 200 } },
      pageCapture: createPageCapture({ root, enabled: false }),
    })
    const guest = await runtime.createGuest('203.0.113.91')
    await runtime.linkAccount(guest.accountId, { mode: 'web', baseUrl: BASE, deviceId: DEVICE, userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic' } })
    await runtime.addFcmToken(guest.accountId, `${'e'.repeat(40)}:APA91b${'y'.repeat(120)}`)
    const poll = async (options = {}) => {
      state.calls.length = 0
      state.sent.length = 0
      state.clock += 31 * 60_000
      const result = await runtime.pollAccount(guest.accountId, options)
      return { result, snapshot: JSON.parse(await readFile(join(root, 'accounts', guest.accountId, 'snapshot.json'), 'utf8')), calls: [...state.calls], sent: [...state.sent] }
    }
    const lessonsOf = (snapshot) => snapshot.events.filter((event) => event.id === 'L1' || event.id === 'L2').map((event) => `${event.start}|${event.room}|${event.status}`).sort()

    const first = await poll()
    assert.ok(lessonsOf(first.snapshot).length > 0, state.logs.join('\n'))
    // The control: with the timetable visible a cancelled lesson is news and pushed.
    state.lessons['2026-12-14'] = { cancelled: true }
    const control = await poll()
    assert.ok(control.result.changes >= 1 && control.sent.includes('sync'), JSON.stringify(control.result))
    const before = lessonsOf(control.snapshot)

    // The owner hides Stundenplan, and the school does not let it be switched on (toggle answered, nothing flips).
    state.agenda['0_stp'] = false
    state.lessons['2026-12-14'] = { room: 'X9' }
    for (const options of [{ gradesOnly: true }, {}]) {
      rules.refuse = true
      const hidden = await poll(options)
      assert.deepEqual(lessonsOf(hidden.snapshot), before, 'stored lessons unchanged')
      assert.equal(hidden.result.changes, 0)
      assert.deepEqual(hidden.sent, [])
      assert.deepEqual(lessonCalls(hidden.calls), [])
      if (options.gradesOnly) assert.deepEqual(toggleCalls(hidden.calls), [], 'a grade check sends no toggle')
      else {
        assert.equal(toggleCalls(hidden.calls).length, 1, 'one switch-on attempt, nothing switched back')
        assert.deepEqual(hidden.snapshot.hiddenTypes, ['0_stp'])
      }
    }
    assert.equal(state.agenda['0_stp'], false)
    // A grade check after the fallback keeps the stored hidden types.
    const check = await poll({ gradesOnly: true })
    assert.deepEqual(check.snapshot.hiddenTypes, ['0_stp'])
    assert.deepEqual(toggleCalls(check.calls), [])

    // Switching on works again: the read sees the changed room, but the first read after the fallback is no news.
    rules.refuse = false
    const back = await poll()
    assert.equal(toggleCalls(back.calls).length, 2)
    assert.equal(state.agenda['0_stp'], false, 'switched back off')
    assert.deepEqual(back.snapshot.hiddenTypes, [])
    assert.ok(lessonsOf(back.snapshot).some((line) => line.includes('|X9|')))
    assert.equal(back.result.changes, 0)
    assert.deepEqual(back.sent, [])
    assert.ok(state.logs.some((line) => /^info agenda-toggle 0_stp on ok [a-f0-9]{8}$/u.test(line)), state.logs.join('\n'))
    // From then on a change is news again (another lesson: a cancellation already pushed is never pushed twice).
    state.lessons['2026-12-07'] = { cancelled: true }
    const later = await poll()
    assert.ok(later.result.changes >= 1 && later.sent.includes('sync'), JSON.stringify({ r: later.result, s: later.sent, l: lessonsOf(later.snapshot), t: toggleCalls(later.calls).length }))
    assert.equal(state.stale, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
