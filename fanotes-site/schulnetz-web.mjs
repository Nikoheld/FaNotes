// Website session for schools whose mobile OAuth redirect is not registered.
// A PHPSESSID is bound to the client IP, so this module always opens its own
// session with the stored Microsoft SSO cookies and never replays a phone cookie.

import { GRADE_PARSER_VERSION, TRANSIENT_HTTP, addDays, lessonCheckWeeks, isLesson, carryTimetableExams, ownExams, confirmedLessonStamps, emptyWeekCountsAsRead, fallbackSchoolSpan, retryBackoffMs, schedulerTransid, withoutUnprovenEmptyReads, extractWebIds, findIcalUrl, icalBodyUsable, microsoftLoginHost, microsoftLoginRequired, mondaysBetween, overlayDated, overlayLessons, parseGradesHtml, parseIcs, parseSchedulerXml, parseWeekSpan, planWeekFetches, readFailure, redirectTargetAllowed, schedulerBodyUsable, schedulerFetchUrl, schedulerWeekLoaded, schoolHostAllowed, schulnetzCallAllowed, sessionDetail, spanOfEvents, stripPhpSession, tagErrorStage, weekMonday, zurichToday } from './schulnetz-logic.mjs'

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
 * is never the read's ([sessionEnded] says when that answer ended the session).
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
  const examWeekFetched = { ...(options.examWeekFetched || {}) }
  let weekSpanStart = options.weekSpanStart || ''
  let weekSpanEnd = options.weekSpanEnd || ''
  let icalFetchedAt = options.icalFetchedAt || ''
  let events = previousEvents
  let exams = previousExams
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
    const lessonTransid = !plan.fetch.length || pages.problem ? transid
      : pages['21312'] ? await reopen('22202') : schedulerTransid(pages['22202'], '22202') || transid
    for (const monday of plan.fetch) {
      if (pages.problem) break
      const max = addDays(monday, 7)
      const curr = monday === current ? today : monday
      const lessonUrl = schedulerFetchUrl({ root, pageId: '22202', ansicht: 'schueleransicht', id: session.id, transid: lessonTransid, today: curr, min: monday, max, extra: '' })
      const lessonBody = await get(lessonUrl)
      if (schedulerWeekLoaded(lessonBody)) {
        // Only lessons inside the requested week answer for it. An answer for another week must not
        // empty this one; the week then stays unread and is asked again.
        const parsed = atStage('timetable', () => parseSchedulerXml(lessonBody)).filter((event) => weekMonday(String(event.start || '').slice(0, 10)) === monday)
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
    const examTransid = plan.fetch.length && !pages.problem && !options.gradesOnly && !skip.has('21312') ? await reopen('21312') : transid
    const examEmpty = []
    let examAnswered = false
    for (const monday of options.gradesOnly || skip.has('21312') ? [] : plan.fetch) {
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
    const lessonEvents = Object.values(lessonWeeks).flat()
    events = overlayLessons(previousEvents, lessonEvents, new Set(Object.keys(lessonWeeks)))
    exams = carryTimetableExams(lessonEvents, overlayDated(previousExams, Object.values(examWeeks).flat(), new Set(Object.keys(examWeeks))))
    // An empty answer proves a free week only when the scheduler returned lessons for some week
    // in this read, or the week is a holiday. Otherwise the week stays "not loaded".
    for (const monday of emptyWeeks) if (emptyWeekCountsAsRead(monday, schedulerGaveLessons, vacations)) weekRead[monday] = nowIso
    if (currentEmptyUsable && !Object.hasOwn(lessonWeeks, current) && emptyWeekCountsAsRead(current, schedulerGaveLessons, vacations)) weekRead[current] = nowIso
    if (!schedulerGaveLessons && plan.fetch.length) {
      const kept = withoutUnprovenEmptyReads(weekRead, events, vacations)
      for (const key of Object.keys(weekRead)) if (!Object.hasOwn(kept, key)) delete weekRead[key]
    }
    if (plan.fetchIcal && icalAvailable && !pages.problem) {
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
        events = overlayLessons(events, icalEvents, uncovered)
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
  let sessionEnded = ''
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
  return {
    problem: pages.problem || '',
    problemMode: pages.problem ? pages.problemMode || '' : '',
    problemPage: pages.problem ? pages.problemPage || '' : '',
    icalShapeRead,
    sessionEnded,
    lessonsRead: Boolean(options.gradesOnly && lessonCheck.length && !pages.problem && pages['22202']),
    grades: atStage('grades', () => parseGradesHtml(pages['21311'] || '')),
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
