// Website session for schools whose mobile OAuth redirect is not registered.
// A PHPSESSID is bound to the client IP, so this module always opens its own
// session with the stored Microsoft SSO cookies and never replays a phone cookie.

import { AGENDA_TOGGLE_CODES, checkRange, rangeAnswerUsable, readGradesPage, replaceAppointments, schoolYearRange, terminListOf, weekMondayKey, GRADE_PARSER_VERSION, TRANSIENT_HTTP, agendaPlanPage, agendaToggleAllowed, agendaToggleState, agendaToggleUrl, mentionsEventType, addDays, lessonCheckWeeks, isLesson, carryTimetableExams, vanishedExams, withVanishedExams, ownExams, confirmedLessonStamps, emptyWeekCountsAsRead, fallbackSchoolSpan, retryBackoffMs, schedulerTransid, withoutUnprovenEmptyReads, extractWebIds, findIcalUrl, icalBodyUsable, microsoftLoginHost, microsoftLoginRequired, mondaysBetween, overlayDated, overlayLessons, parseGradesHtml, parseIcs, parseSchedulerXml, parseWeekSpan, planWeekFetches, readFailure, redirectTargetAllowed, schedulerBodyUsable, schedulerFetchUrl, schedulerWeekLoaded, schoolHostAllowed, schulnetzCallAllowed, sessionDetail, spanOfEvents, stripPhpSession, tagErrorStage, weekMonday, zurichToday } from './schulnetz-logic.mjs'

const atStage = (stage, read) => {
  try { return read() } catch (error) { throw tagErrorStage(stage, error) }
}

const USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'

const setCookieLines = (response) => {
  if (typeof response.headers?.getSetCookie === 'function') return response.headers.getSetCookie()
  return response.setCookies || []
}

/**
 * The page text, decoded with the charset the response declares. fetch's text() always reads UTF-8, so a page served
 * as ISO-8859-1 or windows-1252 turned every umlaut into a replacement character and broke names, subjects and the
 * login/session text checks. Without a declared charset (or without arrayBuffer) this is exactly response.text().
 */
export const responseText = async (response) => {
  const type = String(response.headers?.get?.('content-type') || '')
  const charset = /charset\s*=\s*["']?([\w.:-]+)/iu.exec(type)?.[1]?.toLowerCase() || ''
  if (!charset || /^utf-?8$/u.test(charset) || typeof response.arrayBuffer !== 'function') return response.text()
  let decoder
  try { decoder = new TextDecoder(charset) } catch { return response.text() }
  return decoder.decode(await response.arrayBuffer())
}

const storeCookies = (jar, host, lines) => {
  const current = new Map(String(jar[host] || '').split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
    const cut = part.indexOf('=')
    return [part.slice(0, cut), part.slice(cut + 1)]
  }))
  for (const line of lines) {
    const pair = String(line).split(';')[0]
    const cut = pair.indexOf('=')
    if (cut <= 0) continue
    current.set(pair.slice(0, cut).trim(), pair.slice(cut + 1).trim())
  }
  jar[host] = [...current.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
}

const cookieFor = (jar, sso, host) => stripPhpSession(sso[host] || '') || jar[host] || ''

const schoolLanding = (url) => {
  let parsed
  try { parsed = new URL(url) } catch { return false }
  if (!schoolHostAllowed(parsed.hostname)) return false
  // The landing is a plain read: never with an Agenda type toggle (index.php answers it on /aksa/ as well).
  if (mentionsEventType(parsed.search)) return false
  const path = parsed.pathname.replace(/\/+$/u, '')
  return path.endsWith('/aksa') || path === ''
}

const SHAPE_MARKERS = [
  ['ConvergedSignIn', /ConvergedSignIn/u],
  ['ConvergedTFA', /ConvergedTFA/u],
  ['ProofUp', /ProofUp/u],
  ['Kmsi', /KmsiInterrupt/u],
  ['hiddenform', /name=["']?hiddenform/iu],
  ['sso_reload', /sso_reload/iu],
  ['password', /type=["']?password/iu],
  ['loginfmt', /name=["']?loginfmt/iu],
]

/**
 * What a page that ended a sign-in looked like, for the log: host kind, path, status, page markers
 * and Microsoft error codes. Never a query, cookie, token or page text. Tenant ids become <tenant>.
 */
export const signInPageShape = (url, html, status) => {
  let parsed = null
  try { parsed = new URL(String(url || '')) } catch { parsed = null }
  const host = parsed ? (microsoftLoginHost(parsed.hostname) ? 'microsoft' : schoolHostAllowed(parsed.hostname) ? 'school' : 'other') : 'none'
  const path = (parsed?.pathname || '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, '<tenant>')
    .replace(/[^A-Za-z0-9/._<>-]/gu, '')
    .slice(0, 80)
  const text = String(html || '')
  const markers = SHAPE_MARKERS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name)
  const codes = [...new Set([...text.matchAll(/AADSTS(\d{5,6})/gu)].map((match) => match[1]))].slice(0, 3)
  return `host=${host} path=${path || '-'} status=${Number(status) || 0} markers=${markers.join(',') || '-'} codes=${codes.join(',') || '-'}`
}

/**
 * The iCal link the timetable page prints for its own plan (index.php?pageid=22250&sicht=s&id=…&transid=…), only
 * when it carries this session's id and passes the read-only guard. Never built: a page without the link has none.
 */
export const findIcalPageLink = (html, root, sessionId = '') => {
  const text = String(html || '').replace(/&amp;/gu, '&').replace(/&#38;/gu, '&')
  for (const match of text.matchAll(/href\s*=\s*["']([^"']*pageid=22250[^"']*)["']/giu)) {
    let url
    try { url = new URL(match[1], `${root}/`).toString() } catch { continue }
    const id = /[?&]id=([a-f0-9]{4,})/iu.exec(url)?.[1] || ''
    if (sessionId && id.toLowerCase() !== String(sessionId).toLowerCase()) continue
    if (redirectTargetAllowed(url) && schulnetzCallAllowed('GET', url)) return url
  }
  return ''
}

export const establishWebSession = async (baseUrl, ssoCookies, fetchImpl, userAgent = USER_AGENT) => {
  const sso = {}
  for (const [host, value] of Object.entries(ssoCookies || {})) sso[host] = stripPhpSession(value)
  const jar = {}
  let url = `${baseUrl.replace(/\/+$/u, '')}/index.php?pageid=1`
  let html = ''
  for (let hop = 0; hop < 8; hop += 1) {
    const current = new URL(url)
    if (current.protocol !== 'https:') return { needsInteraction: true, error: 'https' }
    const headers = {
      Accept: 'text/html,application/xhtml+xml',
      'User-Agent': userAgent,
      Referer: `${baseUrl.replace(/\/+$/u, '')}/`,
    }
    const cookie = cookieFor(jar, sso, current.host)
    if (cookie) headers.Cookie = cookie
    if (!redirectTargetAllowed(url)) return { needsInteraction: true, error: 'blocked' }
    if (!schulnetzCallAllowed('GET', url) && !microsoftLoginHost(current.hostname) && !schoolLanding(url)) {
      return { needsInteraction: true, error: 'blocked' }
    }
    if (current.pathname.endsWith('/authorize.php')) return { needsInteraction: true, error: 'mobile-oauth' }
    const response = await fetchImpl(url, { method: 'GET', headers, redirect: 'manual' })
    storeCookies(jar, current.host, setCookieLines(response))
    // A school or Microsoft error answer (5xx, 429) says nothing about the sign-in: try again later, never ask the user.
    if (TRANSIENT_HTTP.has(response.status)) return { transient: true, error: `http-${response.status}` }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) return { needsInteraction: true, error: 'redirect' }
      try { url = new URL(location, url).toString() } catch { return { needsInteraction: true, error: 'redirect' } }
      if (!redirectTargetAllowed(url)) return { needsInteraction: true, error: 'blocked' }
      continue
    }
    html = await responseText(response)
    const { problem, mode } = sessionDetail(url, html)
    if (problem === 'microsoft') return { needsInteraction: true, error: 'microsoft', shape: signInPageShape(url, html, response.status) }
    // Maintenance is not a lost sign-in: the next poll tries again.
    if (problem === 'maintenance') return { transient: true, error: 'maintenance' }
    if (problem === 'ip' || problem === 'inactivity' || problem === 'login' || problem === 'rejected') {
      if (hop === 0) {
        url = `${baseUrl.replace(/\/+$/u, '')}/index.php?pageid=1`
        continue
      }
      return { needsInteraction: true, error: problem, mode, shape: signInPageShape(url, html, response.status) }
    }
    if (problem === 'forbidden' || problem === 'oauth') return { needsInteraction: true, error: problem, mode, shape: signInPageShape(url, html, response.status) }
    const ids = extractWebIds(url, html)
    const php = /PHPSESSID=([^;]+)/i.exec(jar[current.host] || '')?.[1] || ''
    if (ids && php) return { php, id: ids.id, transid: ids.transid, html, jar, userAgent }
    if (microsoftLoginHost(current.hostname) && /type=["']password["']/i.test(html)) return { needsInteraction: true, error: 'password', shape: signInPageShape(url, html, response.status) }
    return { needsInteraction: true, error: 'no-session', shape: signInPageShape(url, html, response.status) }
  }
  return { needsInteraction: true, error: 'hops' }
}

/** Which page a request was for, for the log: the pageid, or scheduler / ical. Never a value from the query. */
const requestPage = (url) => {
  if (String(url).includes('scheduler_processor')) return 'scheduler'
  return /[?&]pageid=(\d{1,6})(?:&|$)/u.exec(String(url))?.[1] || ''
}

/** The loginto.php mode and problem a redirect points at (schulNetz answers a dead session or a forbidden page with one). */
const redirectProblem = (location, from) => {
  let target = ''
  try { target = new URL(location, from).toString() } catch { target = '' }
  if (!target) return { problem: 'login', mode: '' }
  const detail = sessionDetail(target, '')
  return detail.problem ? { problem: detail.problem, mode: detail.mode } : { problem: 'login', mode: '' }
}

/** Pause between the starts of two school requests of a background full read: under one request per second. */
export const SCHOOL_REQUEST_GAP_MS = 1000
/** The same for a grade check and for a read someone waits for (pull-to-refresh, the first read of a connection). */
export const SCHOOL_QUICK_GAP_MS = 250

/**
 * One read with an open schulNetz session (php, id, transid). Pages in this order: start, grades, absences, class
 * cash, then the timetable page right before its weeks (the scheduler only accepts the transid of the page opened
 * last) and the exam plan right before its weeks. A grade check ([options.gradesOnly]) reads the start and grades
 * pages, plus this and next week's lessons when they are due. [options.skipPages] are pages schulNetz refused
 * (forbidden): they are not asked for again. [options.requestGapMs] spaces the requests: a number, or a function asked
 * before each one, so a background read speeds up once someone waits for it. [options.icalShape] also opens the
 * timetable page's iCal link once, for an anonymized shape capture only: its content is never used and its failure
 * is never the read's ([sessionEnded] says when that answer ended the session). [options.agendaPending] stores the
 * Agenda types this read is about to switch on, awaited before each switch, and again after each one seen off;
 * without it nothing is ever switched on. [options.restoreAgenda] are the types an earlier read left stored there.
 */
export const scrapeWithSession = async (baseUrl, session, fetchImpl, options = {}) => {
  const root = baseUrl.replace(/\/+$/u, '')
  const pages = {}
  let transid = session.transid
  // A browser sends the open page as referer when its scheduler loads a week.
  let openPage = `${root}/`
  const skip = new Set(Array.isArray(options.skipPages) ? options.skipPages.map(String) : [])
  const gapNow = () => Math.max(0, Number(typeof options.requestGapMs === 'function' ? options.requestGapMs() : options.requestGapMs) || 0)
  let lastStart = 0
  const pace = async () => {
    const gapMs = gapNow()
    const wait = lastStart + gapMs - Date.now()
    if (wait > 0) await new Promise((resolvePause) => setTimeout(resolvePause, wait))
    lastStart = Date.now()
  }
  const fail = (problem, url, mode = '') => {
    pages.problem = problem
    pages.problemMode = mode
    pages.problemPage = requestPage(url)
  }
  const get = async (path) => {
    const url = path.startsWith('http') ? path : `${root}${path}`
    if (!redirectTargetAllowed(url) || (!schulnetzCallAllowed('GET', url) && !schoolLanding(url))) {
      pages.error = 'blocked'
      return ''
    }
    let response
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt) await new Promise((resolvePause) => setTimeout(resolvePause, retryBackoffMs(attempt - 1)))
      await pace()
      try {
        response = await fetchImpl(url, {
          method: 'GET',
          headers: {
            Accept: url.includes('scheduler_processor') ? 'text/xml' : requestPage(url) === '22250' ? 'text/calendar' : 'text/html',
            Cookie: `PHPSESSID=${session.php}`,
            'User-Agent': session.userAgent,
            Referer: url.includes('scheduler_processor') ? openPage : `${root}/`,
          },
          redirect: 'manual',
        })
      } catch (error) {
        if (attempt === 2) throw error
        continue
      }
      if (!TRANSIENT_HTTP.has(response.status)) break
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get?.('location') || ''
      const found = microsoftLoginRequired(location, '') ? { problem: 'microsoft', mode: '' } : redirectProblem(location, url)
      fail(found.problem, url, found.mode)
      return ''
    }
    if (response.status < 200 || response.status >= 300) {
      fail('read-failed', url, String(response.status))
      return ''
    }
    const body = await responseText(response)
    const { problem, mode } = sessionDetail(url, body)
    if (problem) {
      fail(problem, url, mode)
      return ''
    }
    // A download (the iCal file) prints no links; its URL's transid is not a newer one.
    const fresh = requestPage(url) === '22250' ? null : extractWebIds(url, body)
    if (fresh?.transid) transid = fresh.transid
    if (!url.includes('scheduler_processor')) openPage = url
    return body
  }
  // Agenda types hidden in schulNetz (see agendaToggleAllowed). The most recently loaded 22202 page: every toggle
  // takes its link from this page and checks its state here first; '' after an answer that was not a 22202 page.
  let latestPlan = ''
  // The caller's list, so the lines survive a read that throws.
  const agendaLog = Array.isArray(options.agendaLog) ? options.agendaLog : []
  /**
   * The only request of a read that changes something in schulNetz: one Agenda type toggle of page 22202 (its GET
   * flips a stored per-user preference). Never through get(): only a URL agendaToggleAllowed accepts for [page],
   * one attempt, no retry here (a retry could flip it twice), redirects not followed. Returns { sent, page, late }:
   * page is the 22202 page it answered with, else ''; late means no answer came, so it may still take effect.
   */
  const sendToggle = async (url, page) => {
    if (!agendaToggleAllowed(url, { html: page, sessionId: session.id, root })) return { sent: false, page: '' }
    await pace()
    let response
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'text/html', Cookie: `PHPSESSID=${session.php}`, 'User-Agent': session.userAgent, Referer: openPage },
        redirect: 'manual',
      })
    } catch {
      return { sent: true, page: '', late: true }
    }
    if (response.status < 200 || response.status >= 300) return { sent: true, page: '' }
    let body = ''
    try { body = await responseText(response) } catch { return { sent: true, page: '' } }
    if (sessionDetail(url, body).problem || !agendaPlanPage(body)) return { sent: true, page: '' }
    const fresh = extractWebIds(url, body)
    if (fresh?.transid) transid = fresh.transid
    return { sent: true, page: body }
  }
  /** A plain read of 22202 (the general guard), when the latest page is not one or its state must be seen again. */
  const reloadPlan = async () => {
    const body = await get(`/index.php?pageid=22202&id=${session.id}&transid=${transid}`)
    latestPlan = body && agendaPlanPage(body) ? body : ''
    if (latestPlan) pages['22202'] = latestPlan
    return Boolean(latestPlan)
  }
  /** After a lost session nothing is sent any more; a single failed page (read-failed) leaves the session usable. */
  const sessionUsable = () => !pages.problem || pages.problem === 'read-failed'
  const nowIso = options.now || new Date().toISOString()
  const today = options.today || zurichToday(new Date(nowIso))
  // A grade check (the 10-minute grade promise) reads the start page and the grades page, and this
  // and next week's lessons when their last read is old, so a cancelled lesson arrives as fast.
  const lessonCheck = options.gradesOnly
    ? lessonCheckWeeks({ weekFetched: options.weekFetched || {}, today, now: nowIso, spanStart: options.weekSpanStart || '', spanEnd: options.weekSpanEnd || '' })
    : []
  // The Agenda (21200) and the Terminliste (22108) were read here before but never used by the server. The timetable
  // page comes last, so the transid it printed is still the fresh one for its scheduler weeks.
  const order = (options.gradesOnly ? ['1', '21311', ...(lessonCheck.length ? ['22202'] : [])] : ['1', '21311', '21111', '21411', '22202'])
    .filter((pageId) => !skip.has(pageId))
  for (const pageId of order) {
    const body = await get(`/index.php?pageid=${pageId}&id=${session.id}&transid=${transid}`)
    pages[pageId] = body
    if (pages.problem) break
  }
  // The exam plan carries the same semester range; it is opened first only when the timetable page has none.
  if (!options.gradesOnly && !pages.problem && pages['22202'] && !parseWeekSpan(pages['22202']) && !skip.has('21312')) {
    pages['21312'] = await get(`/index.php?pageid=21312&id=${session.id}&transid=${transid}`)
  }
  const previousEvents = Array.isArray(options.previousEvents) ? options.previousEvents : []
  const previousExams = Array.isArray(options.previousExams) ? options.previousExams : []
  const weekFetched = { ...(options.weekFetched || {}) }
  const weekRead = { ...(options.weekRead || {}) }
  if (!Object.keys(weekRead).length) Object.assign(weekRead, confirmedLessonStamps(previousEvents, weekFetched, {}))
  const weekReadBefore = { ...weekRead }
  const examWeekFetched = { ...(options.examWeekFetched || {}) }
  let hiddenTypes = null
  // Types switched on and not yet seen off again, by this read or an earlier one: the caller's stored list.
  const pending = new Set(AGENDA_TOGGLE_CODES.filter((code) => Array.isArray(options.restoreAgenda) && options.restoreAgenda.includes(code)))
  const savePending = typeof options.agendaPending === 'function' ? () => options.agendaPending([...pending]) : null
  // A toggle without an answer may take effect any time later: its type stays stored for the next read's look.
  const lateToggles = new Set()
  /** [code] was seen off on a 22202 page. If storing that fails, the next read sees it off again and clears it. */
  const settled = async (code) => {
    if (lateToggles.has(code) || !pending.delete(code) || !savePending) return
    try { await savePending() } catch { agendaLog.push(`agenda-toggle ${code} pending save failed`) }
  }
  let sessionEnded = ''
  let lessonsSkipped = false
  let weekSpanStart = options.weekSpanStart || ''
  let weekSpanEnd = options.weekSpanEnd || ''
  let icalFetchedAt = options.icalFetchedAt || ''
  let events = previousEvents
  let exams = previousExams
  // A good year answer replaced the appointments: their stamp and the list (null: stored appointments stay).
  let termineFetchedAt = ''
  let termineList = null
  let termineRange = null
  let rangeGood = false
  const feedExtra = []
  if (!pages.problem && pages['22202']) {
    // The semester Schulnetz offers; Prüfungsplan carries the same range.
    const htmlSpan = parseWeekSpan(pages['22202']) || parseWeekSpan(pages['21312'] || '')
    if (htmlSpan) {
      weekSpanStart = htmlSpan.start
      weekSpanEnd = htmlSpan.end
    }
    const vacations = Array.isArray(options.vacations) ? options.vacations : []
    // Without a range on the page, plan the school year from appointments and holidays,
    // not only the four weeks around today.
    const span = weekSpanStart && weekSpanEnd ? { start: weekSpanStart, end: weekSpanEnd } : fallbackSchoolSpan(previousEvents, vacations, today, previousExams)
    const icalUrl = findIcalUrl(pages['22202'], root)
    const icalAvailable = Boolean(icalUrl && schulnetzCallAllowed('GET', icalUrl))
    const plan = options.gradesOnly ? { fetch: lessonCheck, fetchIcal: false } : planWeekFetches({
      mondays: span ? mondaysBetween(span.start, span.end) : [],
      // Retry timing follows every attempt, so an unread week is not requested on every sync.
      fetchedAt: { ...weekFetched, ...confirmedLessonStamps(previousEvents, weekFetched, weekRead) },
      icalFetchedAt,
      now: nowIso,
      today,
      icalAvailable,
      emptyWeeks: new Set(Object.keys(weekRead).filter((week) => !previousEvents.some((event) => isLesson(event) && weekMonday(String(event.start || '').slice(0, 10)) === week))),
      // Asked before but never confirmed (an empty answer without proof): ask again soon.
      unreadWeeks: new Set(Object.keys(weekFetched).filter((week) => !Object.hasOwn(weekRead, week))),
    })
    const lessonWeeks = {}
    const examWeeks = {}
    const current = weekMonday(today)
    let currentEmptyUsable = false
    const emptyWeeks = []
    let schedulerGaveLessons = false
    // Schulnetz mints a new transid with every page and prints it into that page's links and its
    // own scheduler call. The scheduler answers only with that fresh transid; a replayed one returns
    // an empty <data></data>. So each page is opened right before its weeks and its printed transid is used.
    const reopen = async (pageId) => {
      const body = await get(`/index.php?pageid=${pageId}&id=${session.id}&transid=${transid}`)
      if (body) pages[pageId] = body
      return schedulerTransid(body, pageId) || transid
    }
    // The timetable page was the last page opened (also in a full read), so the transid it printed is still the fresh one.
    if (plan.fetch.length && !pages.problem && pages['21312']) await reopen('22202')
    latestPlan = agendaPlanPage(pages['22202']) ? pages['22202'] : ''
    // Types hidden in schulNetz: a full read switches each on for its scan (in AGENDA_TOGGLE_CODES order, every link
    // from the latest 22202 page after a state check there) and back off afterwards. A type it could not switch on
    // is "unread hidden": its stored data is kept and the planner says why. A grade check never toggles.
    const hiddenAtStart = AGENDA_TOGGLE_CODES.filter((code) => agendaToggleState(latestPlan, code) === 'off')
    // Without a place to store what it switches on, a read that dies half way would leave the type on for good.
    const fullScan = !options.gradesOnly && plan.fetch.length > 0 && !pages.problem
    const mayToggle = fullScan && savePending !== null
    for (const code of [...pending]) if (agendaToggleState(latestPlan, code) === 'off') await settled(code)
    const unreadHidden = new Set(mayToggle ? [] : hiddenAtStart)
    let stopped = false
    let lessonsUnread = false
    let lessonTransid = transid
    const weekFetchedBefore = { ...weekFetched }
    const hadLessons = (monday) => previousEvents.some((event) => isLesson(event) && weekMonday(String(event.start || '').slice(0, 10)) === monday)
    let rechecked = false
    let looked = false
    let switchedBack = false
    // Types seen off on a 22202 page opened after the first lesson week, before this read switched anything back:
    // another reader (the app) hid them meanwhile.
    let hiddenMeanwhile = []
    const lookForHidden = () => {
      looked = true
      hiddenMeanwhile = AGENDA_TOGGLE_CODES.filter((code) => agendaToggleState(latestPlan, code) === 'off')
    }
    // The switching itself is inside the try: whatever fails after the first toggle, the restore runs.
    try {
      for (const code of mayToggle ? hiddenAtStart : []) {
        if (stopped || !sessionUsable()) { unreadHidden.add(code); continue }
        // Every toggle is preceded by a state check on the latest page: a type shown meanwhile is not flipped.
        if (agendaToggleState(latestPlan, code) === 'on') continue
        const url = agendaToggleState(latestPlan, code) === 'off' ? agendaToggleUrl(latestPlan, code, root, session.id) : ''
        if (url) {
          // Stored first: whatever happens to this process from here on, a later read switches the type off again.
          pending.add(code)
          try { await savePending() } catch {
            pending.delete(code)
            unreadHidden.add(code)
            stopped = true
            agendaLog.push(`agenda-toggle ${code} on skipped pending save failed`)
            continue
          }
        }
        const sent = url ? await sendToggle(url, latestPlan) : { sent: false, page: '' }
        if (sent.late) lateToggles.add(code)
        if (url && !sent.sent) await settled(code)
        // Whatever the answer says, a sent toggle may (still) take effect: the restore below looks at the state again.
        if (sent.sent) latestPlan = sent.page
        if (sent.page) pages['22202'] = sent.page
        // An answer that is not a 22202 page leaves the outcome open: read the plain page and look.
        else if (sent.sent && sessionUsable()) await reloadPlan()
        if (agendaToggleState(latestPlan, code) === 'on') {
          agendaLog.push(`agenda-toggle ${code} on ok`)
        } else {
          unreadHidden.add(code)
          stopped = true
          agendaLog.push(`agenda-toggle ${code} on failed fallback`)
        }
      }
      lessonsUnread = unreadHidden.has('0_stp')
      if (lessonsUnread && plan.fetch.length) agendaLog.push('hidden types=0_stp lessons kept')
      lessonTransid = schedulerTransid(latestPlan, '22202') || transid
      // One request for the whole school year (a grade check: this and next week) instead of one per week. An
      // answer that is not usable (no closing </data>, empty although lessons are stored, an HTTP error) is not
      // used at all: the weeks are then asked one by one, as before.
      const lessonRange = options.gradesOnly ? checkRange(lessonCheck) : schoolYearRange(today, weekSpanStart && weekSpanEnd ? { start: weekSpanStart, end: weekSpanEnd } : null)
      if (!lessonsUnread && !pages.problem && lessonRange && plan.fetch.length) {
        const rangeUrl = schedulerFetchUrl({ root, pageId: '22202', ansicht: 'schueleransicht', id: session.id, transid: lessonTransid, today, min: lessonRange.start, max: lessonRange.end, extra: '' })
        const rangeBody = await get(rangeUrl)
        if (!pages.problem && rangeAnswerUsable(rangeBody)) {
          const answer = atStage('timetable', () => parseSchedulerXml(rangeBody)).filter((event) => {
            const day = String(event.start || '').slice(0, 10)
            return day >= lessonRange.start && day <= lessonRange.end
          })
          const answerLessons = answer.filter(isLesson)
          const byWeek = {}
          for (const event of answer) (byWeek[weekMondayKey(event.start)] ||= []).push(event)
          // Weeks inside the semester the page prints are read, also when empty (the answer holds lessons, so an
          // empty week is a free one). Weeks outside it only when they have lessons: the next semester is not published.
          const refresh = new Set(Object.keys(byWeek).filter((monday) => byWeek[monday].some(isLesson)))
          if (options.gradesOnly) for (const monday of lessonCheck) refresh.add(monday)
          else if (weekSpanStart && weekSpanEnd) for (const monday of mondaysBetween(weekSpanStart, weekSpanEnd)) if (monday >= weekMonday(lessonRange.start) && monday <= lessonRange.end) refresh.add(monday)
          // Another reader (the app) may hide the timetable again while this one reads: a week that had lessons and
          // now has none is checked once on a plain 22202 page. Hidden then: nothing of this answer is used.
          let usable = true
          if (!rechecked && agendaToggleState(latestPlan, '0_stp') === 'on' && [...refresh].some((monday) => hadLessons(monday) && !(byWeek[monday] || []).some(isLesson))) {
            rechecked = true
            if (!(await reloadPlan())) {
              usable = false
              if (!pages.problem) lessonTransid = transid
            } else {
              lookForHidden()
              if (agendaToggleState(latestPlan, '0_stp') === 'off') {
                lessonsUnread = true
                usable = false
                agendaLog.push('agenda-toggle 0_stp hidden meanwhile lessons kept')
              }
            }
          }
          if (usable) {
            rangeGood = true
            schedulerGaveLessons = answerLessons.length > 0
            if (schedulerGaveLessons) {
              for (const monday of refresh) {
                lessonWeeks[monday] = byWeek[monday] || []
                weekFetched[monday] = nowIso
                weekRead[monday] = nowIso
              }
              // Exams and appointments of weeks that have no lessons: the exam list still takes them.
              for (const monday of Object.keys(byWeek)) if (!refresh.has(monday)) feedExtra.push(...byWeek[monday])
            }
            // The appointments of the answer ARE the appointments (the Terminliste is not read any more). A type
            // that could not be switched on (5_trm hidden) says nothing: stored appointments and their stamp stay.
            if (!options.gradesOnly && !unreadHidden.has('5_trm') && schedulerGaveLessons) {
              termineList = terminListOf(answer)
              termineRange = lessonRange
              termineFetchedAt = nowIso
            }
          }
        }
      }
      for (const monday of lessonsUnread || rangeGood ? [] : plan.fetch) {
        if (pages.problem) break
        const max = addDays(monday, 7)
        const curr = monday === current ? today : monday
        const lessonUrl = schedulerFetchUrl({ root, pageId: '22202', ansicht: 'schueleransicht', id: session.id, transid: lessonTransid, today: curr, min: monday, max, extra: '' })
        const lessonBody = await get(lessonUrl)
        const loaded = schedulerWeekLoaded(lessonBody)
        // Only lessons inside the requested week answer for it. An answer for another week must not
        // empty this one; the week then stays unread and is asked again.
        const parsed = loaded ? atStage('timetable', () => parseSchedulerXml(lessonBody)).filter((event) => weekMonday(String(event.start || '').slice(0, 10)) === monday) : []
        // Another reader (the app) may hide the timetable again while this one reads: a week that had lessons and
        // now has none is checked once on a plain 22202 page. Hidden then: this read's lesson weeks are not read.
        if (!rechecked && agendaToggleState(latestPlan, '0_stp') === 'on' && hadLessons(monday) && !parsed.some(isLesson) && (loaded || schedulerBodyUsable(lessonBody))) {
          rechecked = true
          if (!(await reloadPlan())) {
            if (pages.problem) break
            lessonTransid = transid
            continue
          }
          lookForHidden()
          if (agendaToggleState(latestPlan, '0_stp') === 'off') {
            lessonsUnread = true
            agendaLog.push('agenda-toggle 0_stp hidden meanwhile lessons kept')
            break
          }
          lessonTransid = schedulerTransid(latestPlan, '22202') || transid
        }
        if (loaded) {
          if (parsed.length) {
            lessonWeeks[monday] = parsed
            weekFetched[monday] = nowIso
            weekRead[monday] = nowIso
            schedulerGaveLessons = true
          }
        } else if (schedulerBodyUsable(lessonBody)) {
          if (monday !== current) {
            weekFetched[monday] = nowIso
            emptyWeeks.push(monday)
          } else {
            currentEmptyUsable = true
          }
        }
      }
    } finally {
      const restoreCodes = AGENDA_TOGGLE_CODES.filter((code) => pending.has(code))
      switchedBack = restoreCodes.length > 0
      const problemBefore = pages.problem
      // Back off, even when a week failed: only the codes a read switched on, each after a state check on the
      // latest 22202 page, at most one retry, never a toggle of a type that already is what it was. The latest page
      // is read fresh first: another reader (the app) may have switched a type off during the weeks, and a flip
      // judged on the older page would switch it on again.
      if (restoreCodes.length && sessionUsable()) {
        try { if (await reloadPlan()) lookForHidden() } catch { latestPlan = '' }
      }
      for (const code of restoreCodes) {
        let done = false
        for (let attempt = 0; attempt < 2 && !done; attempt += 1) {
          if (!sessionUsable()) break
          if (attempt) agendaLog.push(`agenda-toggle ${code} off retry`)
          try {
            if (!latestPlan && !(await reloadPlan())) break
            const state = agendaToggleState(latestPlan, code)
            if (state === 'off') {
              done = true
              agendaLog.push(`agenda-toggle ${code} off already`)
              break
            }
            const url = state === 'on' ? agendaToggleUrl(latestPlan, code, root, session.id) : ''
            if (!url) break
            const sent = await sendToggle(url, latestPlan)
            if (sent.late) lateToggles.add(code)
            if (sent.sent) latestPlan = sent.page
            if (sent.page) pages['22202'] = sent.page
            if (agendaToggleState(sent.page, code) === 'off') {
              done = true
              agendaLog.push(`agenda-toggle ${code} off ok`)
            }
          } catch {
            latestPlan = ''
          }
        }
        if (done) await settled(code)
        else agendaLog.push(`agenda-toggle ${code} off failed`)
      }
      // A grade check has its grades by now: a session lost while switching back must not cost them.
      if (options.gradesOnly && pages.problem && !problemBefore) {
        if (pages.problem !== 'read-failed') sessionEnded = readFailure(pages)
        for (const key of ['problem', 'problemMode', 'problemPage']) delete pages[key]
      }
    }
    // Another reader (the app) hid the Termine meanwhile, or the answer lists none although some are stored: that says
    // nothing about the appointments, they stay (and so does their stamp).
    if (termineList && (hiddenMeanwhile.includes('5_trm') || (!termineList.length && previousEvents.some((event) => !isLesson(event) && String(event.start || '').slice(0, 10) >= termineRange.start && String(event.start || '').slice(0, 10) <= termineRange.end)))) {
      termineList = null
      termineRange = null
      termineFetchedAt = ''
    }
    if (lessonsUnread) {
      // Not read: no lesson week is replaced, stamped fetched or read; the stored lessons stay exactly as they were.
      for (const monday of Object.keys(lessonWeeks)) delete lessonWeeks[monday]
      emptyWeeks.length = 0
      currentEmptyUsable = false
      schedulerGaveLessons = false
      for (const key of Object.keys(weekFetched)) if (!Object.hasOwn(weekFetchedBefore, key)) delete weekFetched[key]
      Object.assign(weekFetched, weekFetchedBefore)
      for (const key of Object.keys(weekRead)) delete weekRead[key]
      Object.assign(weekRead, weekReadBefore)
    }
    // Only a full read that scanned the weeks says which types it could not see; otherwise the stored value stays.
    if (fullScan) hiddenTypes = [...new Set([...unreadHidden, ...(lessonsUnread ? ['0_stp'] : [])])].sort()
    lessonsSkipped = lessonsUnread
    const examTransid = plan.fetch.length && !pages.problem && !options.gradesOnly && !skip.has('21312') ? await reopen('21312') : transid
    const examEmpty = []
    let examAnswered = false
    // The exam plan takes the same free range: one request for the school year, the weeks one by one only when
    // that answer is not usable.
    let examRangeGood = false
    const examRange = options.gradesOnly || skip.has('21312') || !plan.fetch.length ? null : schoolYearRange(today, weekSpanStart && weekSpanEnd ? { start: weekSpanStart, end: weekSpanEnd } : null)
    if (examRange && !pages.problem) {
      const examUrl = schedulerFetchUrl({ root, pageId: '21312', ansicht: 'klassenuebersicht', id: session.id, transid: examTransid, today, min: examRange.start, max: examRange.end, extra: 'showOnlyThisClass=-1' })
      const examBody = await get(examUrl)
      if (!pages.problem && rangeAnswerUsable(examBody)) {
        const parsed = atStage('exams', () => parseSchedulerXml(examBody)).filter((event) => {
          const day = String(event.start || '').slice(0, 10)
          return day >= examRange.start && day <= examRange.end
        }).map((event) => ({ ...event, eventType: event.eventType && event.eventType !== 'lesson' ? event.eventType : 'exam' }))
        examRangeGood = true
        if (parsed.length || schedulerGaveLessons) {
          // A bare <data></data> is also what a stale transid returns: weeks count as read only when an answer of
          // this read held entries.
          const byWeek = {}
          for (const event of parsed) (byWeek[weekMondayKey(event.start)] ||= []).push(event)
          const refresh = new Set(Object.keys(byWeek))
          if (weekSpanStart && weekSpanEnd) for (const monday of mondaysBetween(weekSpanStart, weekSpanEnd)) if (monday >= weekMonday(examRange.start) && monday <= examRange.end) refresh.add(monday)
          for (const monday of refresh) {
            examWeeks[monday] = byWeek[monday] || []
            examWeekFetched[monday] = nowIso
          }
          examAnswered = parsed.length > 0
        }
      }
    }
    for (const monday of options.gradesOnly || skip.has('21312') || examRangeGood ? [] : plan.fetch) {
      if (pages.problem) break
      const max = addDays(monday, 7)
      const curr = monday === current ? today : monday
      const examUrl = schedulerFetchUrl({ root, pageId: '21312', ansicht: 'klassenuebersicht', id: session.id, transid: examTransid, today: curr, min: monday, max, extra: 'showOnlyThisClass=-1' })
      const examBody = await get(examUrl)
      if (schedulerWeekLoaded(examBody)) {
        const parsed = atStage('exams', () => parseSchedulerXml(examBody)).map((event) => ({
          ...event,
          eventType: event.eventType && event.eventType !== 'lesson' ? event.eventType : 'exam',
        }))
        if (parsed.length) {
          examWeeks[monday] = parsed
          examWeekFetched[monday] = nowIso
          examAnswered = true
        }
      } else if (schedulerBodyUsable(examBody) && !previousExams.some((event) => weekMonday(String(event.start || '').slice(0, 10)) === monday)) {
        examEmpty.push(monday)
      }
    }
    // A bare <data></data> is also what a stale transid returns: an empty exam week only counts when
    // a scheduler of this read returned something.
    if (examAnswered || schedulerGaveLessons) for (const monday of examEmpty) examWeekFetched[monday] = nowIso
    const lessonEvents = [...Object.values(lessonWeeks).flat(), ...feedExtra]
    events = overlayLessons(previousEvents, lessonEvents, new Set(Object.keys(lessonWeeks)))
    exams = carryTimetableExams(lessonEvents, overlayDated(previousExams, Object.values(examWeeks).flat(), new Set(Object.keys(examWeeks))))
    if (termineList) events = replaceAppointments(events, termineList, termineRange.start, termineRange.end)
    // An exam only the timetable feed lists also goes missing when its type is hidden, or was hidden by another reader
    // during this read. Only when one is missing, and no 22202 page was opened after the weeks yet, one plain look.
    const vanished = pages.problem ? [] : vanishedExams(previousExams, exams, new Set(Object.keys(examWeeks)))
    if (vanished.length) {
      // After this read's own switching back, or a check that failed, a new look would say nothing about the weeks.
      if (!looked && !rechecked && !switchedBack && !hiddenTypes?.length) {
        try { if (await reloadPlan()) lookForHidden() } catch { /* unknown: the exams stay */ }
      }
      const hidden = [...new Set([...(hiddenTypes || []), ...hiddenMeanwhile])].sort()
      // Hidden, or the look itself failed: missing proves nothing, the stored exams stay.
      if (hidden.length || !looked) {
        exams = withVanishedExams(exams, vanished)
        if (fullScan) hiddenTypes = hidden
        agendaLog.push(`hidden types=${hidden.join(',') || 'unknown'} exams kept=${vanished.length}`)
      }
    }
    // An empty answer proves a free week only when the scheduler returned lessons for some week
    // in this read, or the week is a holiday. Otherwise the week stays "not loaded".
    for (const monday of emptyWeeks) if (emptyWeekCountsAsRead(monday, schedulerGaveLessons, vacations)) weekRead[monday] = nowIso
    if (currentEmptyUsable && !Object.hasOwn(lessonWeeks, current) && emptyWeekCountsAsRead(current, schedulerGaveLessons, vacations)) weekRead[current] = nowIso
    if (!schedulerGaveLessons && plan.fetch.length && !lessonsSkipped) {
      const kept = withoutUnprovenEmptyReads(weekRead, events, vacations)
      for (const key of Object.keys(weekRead)) if (!Object.hasOwn(kept, key)) delete weekRead[key]
    }
    // iCal is only the fallback for a year answer that was not usable.
    if (plan.fetchIcal && icalAvailable && !pages.problem && !rangeGood) {
      const body = await get(icalUrl)
      if (icalBodyUsable(body)) {
        const icalEvents = parseIcs(body)
        icalFetchedAt = nowIso
        if (!htmlSpan) {
          const icalSpan = spanOfEvents(icalEvents)
          if (icalSpan) {
            weekSpanStart = icalSpan.start
            weekSpanEnd = icalSpan.end
          }
        }
        const refreshed = new Set(Object.keys(lessonWeeks))
        const covered = new Set(weekSpanStart && weekSpanEnd ? mondaysBetween(weekSpanStart, weekSpanEnd) : icalEvents.map((event) => weekMonday(String(event.start || '').slice(0, 10))).filter(Boolean))
        // iCal only replaces lessons in weeks it has lessons for; a feed without lessons for a week
        // (or without any) must not empty the scheduler's weeks.
        const icalLessonWeeks = new Set(icalEvents.filter(isLesson).map((event) => weekMonday(String(event.start || '').slice(0, 10))))
        const uncovered = new Set([...covered].filter((monday) => !refreshed.has(monday) && icalLessonWeeks.has(monday)))
        // The timetable hidden in schulNetz and not switched on: lessons are kept, from no source.
        if (!lessonsSkipped) events = overlayLessons(events, icalEvents, uncovered)
        exams = carryTimetableExams(icalEvents.filter((event) => !Object.hasOwn(examWeeks, weekMonday(String(event.start || '').slice(0, 10)))), exams)
        for (const monday of covered) {
          if (icalEvents.some((event) => event.eventType === 'exam' && weekMonday(String(event.start || '').slice(0, 10)) === monday) ||
            !previousExams.some((event) => weekMonday(String(event.start || '').slice(0, 10)) === monday)) examWeekFetched[monday] = nowIso
        }
      }
    }
  }
  // The timetable page's iCal download ("Diesen Plan im iCal-Format herunterladen", pageid 22250 with sicht=s). Its
  // format is not known yet, so it is only opened for the anonymized shape capture and its content is never used.
  let icalShapeRead = false
  if (options.icalShape && !options.gradesOnly && !pages.problem && pages['22202'] && !skip.has('22250')) {
    const icalLink = findIcalPageLink(pages['22202'], root, session.id)
    if (icalLink) {
      icalShapeRead = true
      // Everything of this read is already here: no answer to the capture may fail it, not even a thrown one.
      const { error } = pages
      try { await get(icalLink) } catch { /* the capture is optional */ }
      if (pages.problem && pages.problem !== 'read-failed') sessionEnded = readFailure(pages)
      for (const key of ['problem', 'problemMode', 'problemPage']) delete pages[key]
      pages.error = error
    }
  }
  // Only the student's own exams leave the scraper (the class overview lists the whole Abteilung).
  const own = ownExams(exams, events)
  const gradePage = atStage('grades', () => readGradesPage(pages['21311'] || ''))
  return {
    termineFetchedAt,
    problem: pages.problem || '',
    problemMode: pages.problem ? pages.problemMode || '' : '',
    problemPage: pages.problem ? pages.problemPage || '' : '',
    icalShapeRead,
    sessionEnded,
    lessonsRead: Boolean(options.gradesOnly && lessonCheck.length && !pages.problem && pages['22202'] && !lessonsSkipped),
    // Agenda types hidden in schulNetz that this read could not see (null: not known from this read, keep the stored).
    hiddenTypes,
    // Types still switched on by a read: stored through options.agendaPending, the next read switches them off.
    agendaUnrestored: AGENDA_TOGGLE_CODES.filter((code) => pending.has(code)),
    agendaLog,
    grades: gradePage.grades,
    // The stars of the grades page (grades not released yet); only meaningful together with [grades].
    unreleasedGrades: gradePage.unreleased,
    gradeParser: GRADE_PARSER_VERSION,
    gradesRead: !pages.problem && Boolean(pages['21311']),
    // The pages this read opened, also when a later one failed: they are not refused (any more).
    pagesRead: Object.keys(pages).filter((key) => /^\d+$/u.test(key) && pages[key]),
    events,
    exams: own.exams,
    examsUnfiltered: own.unfiltered,
    startHtml: pages['1'] || '',
    absencesHtml: pages['21111'] || '',
    kontoHtml: pages['21411'] || '',
    examsHtml: pages['21312'] || '',
    transid,
    weekFetched,
    weekRead,
    examWeekFetched,
    weekSpanStart,
    weekSpanEnd,
    icalFetchedAt,
  }
}
