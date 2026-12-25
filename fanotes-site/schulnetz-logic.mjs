// Pure Schulnetz parsing, grade maths, diffing and the read-only allow-list.
// The phone app has the same rules in android/core/.../schulnetz. Keep the
// change-id formula identical: category:entityId:key.

import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'

const PASS = 4

export const REST_GET = new Set([
  '/rest/v1/me',
  '/rest/v1/me/grades',
  '/rest/v1/me/events',
  '/rest/v1/me/exams',
  '/rest/v1/me/absences',
  '/rest/v1/me/absencenotices',
  '/rest/v1/me/vacations',
  '/rest/v1/me/notes/homework',
  '/rest/v1/me/notes/objectives',
  '/rest/v1/me/notifications/push',
  '/rest/v1/me/notifications/topics',
  '/rest/v1/me/courses',
  '/rest/v1/me/certificates/grades',
  '/rest/v1/me/lateness',
  '/rest/v1/config/settings',
  '/rest/v1/config/lists/absencenoticestatus',
])

// The pages a reader may open (index.php?pageid=…), all from the student-role page map of a real schulNetz 5.14.1
// crawl. 22250 is the timetable page's iCal download (only with sicht=s). The Agenda (21200), the timetable views
// (22206) and the exports (1000/1001/1012) were allowed but never read; an export without its form state is an HTTP 500.
// Android has the same list (SchulnetzReadOnly.kt) without 22250.
const READ_PAGES = new Set(['1', '21311', '21111', '21411', '22202', '21312', '22250'])
// The only query parameters a read sends to index.php. Table links carry more (numRows, sRow, sort, ffN, tblName,
// …_active, …_type, vc, export_all): schulNetz saves those as the user's table preferences, so they are never sent.
const READ_PARAMS = new Set(['pageid', 'id', 'transid'])
const BLOCKED_PAGES = ['23118', '23100', '23104', '23102', '23182', '23150', '23156', '9999']

export const numKey = (value) => {
  if (value == null || Number.isNaN(Number(value))) return ''
  const rounded = Math.round(Number(value) * 1000) / 1000
  return String(rounded)
}

export const parseMark = (raw) => {
  const text = String(raw ?? '').trim()
  if (!text || text === '-' || text.toLowerCase() === 'null') return null
  // The mark cell can also hold the point count. Joining the digits would hide the mark.
  const match = /-?\d+(?:[.,]\d+)?/u.exec(text.replace(/['’\u00a0]/g, ''))
  if (!match) return null
  const value = Number(match[0].replace(',', '.'))
  if (!Number.isFinite(value) || value < 1 || value > 6) return null
  return value
}

export const parseWeight = (raw) => {
  const text = String(raw ?? '').trim().replace(',', '.')
  if (!text) return 1
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0 || value > 100) return 1
  return value
}

const text = (obj, ...keys) => {
  for (const key of keys) {
    const value = obj?.[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    if (typeof value === 'boolean') return value ? 'true' : 'false'
  }
  return ''
}

const flag = (obj, ...keys) => {
  for (const key of keys) {
    const value = obj?.[key]
    if (typeof value === 'boolean') return value
    if (typeof value === 'number') return value !== 0
    if (typeof value === 'string') return value === '1' || value.toLowerCase() === 'true'
  }
  return false
}

const list = (payload) => {
  if (!payload) return []
  const root = typeof payload === 'string' ? JSON.parse(payload) : payload
  if (Array.isArray(root)) return root.filter((item) => item && typeof item === 'object')
  if (!root || typeof root !== 'object') return []
  for (const key of ['data', 'items', 'results', 'grades', 'events', 'exams', 'absences', 'homework', 'notifications', 'vacations', 'messages', 'value', 'lateness']) {
    if (Array.isArray(root[key])) return root[key].filter((item) => item && typeof item === 'object')
  }
  if (root.mark != null || root.startDate || root.dateFrom || root.title || root.id) return [root]
  return []
}

const safeList = (payload) => {
  if (payload == null || payload === '') return []
  try { return list(payload) } catch { return [] }
}

const stableId = (prefix, ...parts) => {
  let hash = 2166136261
  const basis = parts.join('|')
  for (const char of basis) {
    hash ^= char.codePointAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return `${prefix}-${(hash >>> 0).toString(16)}`
}

const strings = (obj, ...keys) => {
  for (const key of keys) {
    const value = obj?.[key]
    if (Array.isArray(value)) {
      return value.map((item) => {
        if (typeof item === 'string') return item.trim()
        if (item && typeof item === 'object') return text(item, 'name', 'token', 'id')
        return ''
      }).filter(Boolean)
    }
    if (typeof value === 'string') return value.split(',').map((item) => item.trim()).filter(Boolean)
  }
  return []
}

const teacherAbsenceFieldOf = (html, readAt) => {
  const field = teacherAbsenceField(html, readAt)
  return field ? { teacherAbsences: field } : {}
}

export const parseRawSnapshot = (raw, fetchedAt = '') => ({
  revision: 0,
  fetchedAt,
  profile: parseProfile(raw.me),
  grades: safeList(raw.grades).map(parseGrade).filter(Boolean).filter((grade) => !isSummaryGrade(grade)),
  events: safeList(raw.events).map(parseEvent).filter(Boolean),
  exams: safeList(raw.exams).map(parseEvent).filter(Boolean),
  absences: [...safeList(raw.absences).map(parseAbsence).filter(Boolean), ...safeList(raw.lateness).map(parseLate).filter(Boolean)],
  homework: safeList(raw.homework).map(parseHomework).filter(Boolean),
  messages: parseMessages(raw.messages),
  vacations: safeList(raw.vacations).map(parseVacation).filter(Boolean),
  konto: parseKontoauszug(raw.kontoHtml || ''),
  kontoSaldo: parseKontoSaldo(raw.kontoHtml || ''),
  startMessages: parseStartMessages(raw.startHtml || ''),
  ...teacherAbsenceFieldOf(raw.startHtml, fetchedAt),
  // Agenda types hidden in schulNetz whose data this read could not see (only a web read of 22202 knows).
  hiddenTypes: [],
})

const parseProfile = (payload) => {
  if (!payload) return null
  let obj
  try { obj = typeof payload === 'string' ? JSON.parse(payload) : payload } catch { return null }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const classes = Array.isArray(obj.regularClasses) ? obj.regularClasses : []
  const profile = {
    id: text(obj, 'id', 'idNr'),
    firstName: text(obj, 'firstName', 'firstname', 'vorname'),
    lastName: text(obj, 'lastName', 'lastname', 'name'),
    className: text(classes[0] || {}, 'className', 'name', 'classId'),
    email: text(obj, 'email'),
  }
  const display = [profile.firstName, profile.lastName].filter(Boolean).join(' ')
  return display || profile.id ? profile : null
}

const parseGrade = (obj) => {
  const course = text(obj, 'course', 'courseName', 'kurs')
  const subject = text(obj, 'subject', 'fach')
  const title = text(obj, 'title', 'name', 'description')
  const date = text(obj, 'date', 'examDate').slice(0, 10)
  const mark = parseMark(text(obj, 'mark', 'grade', 'note'))
  if (!course && !subject && !title && mark == null) return null
  if (isSummaryGradeTitle(title)) return null
  return {
    id: text(obj, 'id') || stableId('grade', course, subject, title, date, numKey(mark)),
    course,
    courseId: text(obj, 'courseId', 'courseToken'),
    subject,
    title,
    date,
    mark,
    weight: parseWeight(text(obj, 'weight', 'gewichtung')),
    confirmed: flag(obj, 'isConfirmed', 'confirmed'),
    courseGrade: parseMark(text(obj, 'courseGrade', 'classGrade', 'average')),
    comment: text(obj, 'comment', 'remark'),
  }
}

const parseEvent = (obj) => {
  const start = text(obj, 'startDate', 'start', 'from')
  const label = text(obj, 'text', 'title', 'name')
  const courseName = text(obj, 'courseName', 'course', 'subject')
  if (!start && !label && !courseName) return null
  const end = text(obj, 'endDate', 'end', 'to') || start
  return {
    id: text(obj, 'id') || stableId('event', start, end, label, courseName),
    start,
    end,
    text: label,
    comment: text(obj, 'comment'),
    room: text(obj, 'roomToken', 'room', 'roomName'),
    teachers: strings(obj, 'teachers', 'teacher'),
    courseId: text(obj, 'courseId', 'courseToken'),
    courseName,
    status: text(obj, 'status'),
    eventType: text(obj, 'eventType', 'type'),
    color: text(obj, 'color'),
    timetableText: text(obj, 'timetableText'),
    // Lesson marks (lessonMarker) when a client sends them; absent stays absent (seedLessonMarks).
    ...(Object.hasOwn(obj || {}, 'marker') ? { marker: text(obj, 'marker') } : {}),
    ...(text(obj, 'substitute') ? { substitute: text(obj, 'substitute') } : {}),
  }
}

const parseAbsence = (obj) => {
  const dateFrom = text(obj, 'dateFrom', 'date', 'from')
  const subject = text(obj, 'subject', 'course', 'courseName')
  const reason = text(obj, 'reason', 'comment')
  if (!dateFrom && !subject && !reason) return null
  return {
    id: text(obj, 'id') || stableId('absence', dateFrom, subject, reason),
    dateFrom: dateFrom.slice(0, 10),
    dateTo: (text(obj, 'dateTo', 'to') || dateFrom).slice(0, 10),
    hourFrom: text(obj, 'hourFrom', 'fromTime'),
    hourTo: text(obj, 'hourTo', 'toTime'),
    subject,
    reason,
    excused: flag(obj, 'isExcused', 'excused'),
    acknowledged: flag(obj, 'isAcknowledged', 'acknowledged'),
    status: text(obj, 'statusEAE', 'status') || text(obj, 'statusEAB'),
    excuseUntil: text(obj, 'excuseUntil', 'excuseDeadline', 'deadline', 'entschuldigenBis'),
  }
}

const parseLate = (obj) => {
  const date = text(obj, 'date').slice(0, 10)
  if (!date) return null
  const excused = flag(obj, 'excused')
  return {
    id: text(obj, 'id') || stableId('late', date, text(obj, 'courseToken')),
    dateFrom: date,
    dateTo: date,
    hourFrom: text(obj, 'startTime'),
    hourTo: text(obj, 'endTime'),
    subject: text(obj, 'courseToken', 'courseId'),
    reason: text(obj, 'reason') || 'Verspätung',
    excused,
    acknowledged: excused,
    status: excused ? 'entschuldigt' : 'offen',
    excuseUntil: text(obj, 'excuseUntil', 'excuseDeadline', 'deadline'),
  }
}

const parseHomework = (obj) => {
  const title = text(obj, 'title', 'name', 'text')
  if (!title) return null
  return {
    id: text(obj, 'id') || stableId('hw', title, text(obj, 'dueDate')),
    title,
    description: text(obj, 'description', 'comment', 'notes'),
    dueDate: text(obj, 'dueDate', 'date').slice(0, 10),
    courseId: text(obj, 'courseId'),
    courseName: text(obj, 'courseName', 'course', 'subject'),
  }
}

const parseMessages = (payload) => {
  if (!payload) return []
  let root
  try { root = typeof payload === 'string' ? JSON.parse(payload) : payload } catch { return [] }
  if (Array.isArray(root) && root.every((item) => typeof item === 'string')) {
    return root.map((item) => item.trim()).filter(Boolean).map((body) => ({ id: stableId('msg', body), title: 'Mitteilung', body, at: '' }))
  }
  return safeList(root).map((obj) => {
    const body = text(obj, 'body', 'message', 'text', 'content', 'description')
    const title = text(obj, 'title', 'subject', 'name')
    if (!body && !title) return null
    return { id: text(obj, 'id') || stableId('msg', title, body), title, body: body || title, at: text(obj, 'date', 'createdAt', 'at', 'timestamp') }
  }).filter(Boolean)
}

const parseVacation = (obj) => {
  const name = text(obj, 'name', 'title', 'text')
  const start = text(obj, 'startDate', 'start', 'from', 'dateFrom')
  if (!name && !start) return null
  return { id: text(obj, 'id') || stableId('vac', name, start), name: name || 'Ferien', start, end: text(obj, 'endDate', 'end', 'to', 'dateTo') }
}

const HTML_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
  eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', acirc: 'â', ccedil: 'ç', ocirc: 'ô', icirc: 'î', ucirc: 'û', Eacute: 'É', ndash: '–', mdash: '—',
  euro: '€', hellip: '…', laquo: '«', raquo: '»',
}

/** Named and numeric HTML entities in one pass, so "&amp;uuml;" stays "&uuml;". Unknown or invalid ones stay as they are. */
export const decodeHtmlEntities = (raw) => String(raw ?? '').replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,8}));/gu, (whole, dec, hex, name) => {
  if (name) return Object.hasOwn(HTML_ENTITIES, name) ? HTML_ENTITIES[name] : whole
  const code = dec ? Number(dec) : Number.parseInt(hex, 16)
  if (code === 160) return ' '
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole
  return String.fromCodePoint(code)
})

const htmlText = (raw) => decodeHtmlEntities(String(raw).replace(/<[^>]+>/g, ' '))
  .replace(/\s+/g, ' ')
  .trim()

/**
 * Schulnetz page 21411 leaves <tr>/<td> unclosed, so rows are split on the opening tags.
 * Text after the closing </table> (for example the "confirm balance" action link) is never read.
 */
const kontoRows = (html) => {
  const cleaned = String(html || '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  const rows = []
  for (const chunk of cleaned.split(/<tr\b/i).slice(1)) {
    const body = chunk.split(/<\/table\b/i)[0].replace(/^[^>]*>/, '')
    const cells = body.split(/<t[dh]\b[^>]*>/i).slice(1).map(htmlText).filter(Boolean)
    if (cells.length) rows.push(cells)
  }
  return rows
}

export const parseKontoauszug = (html) => {
  if (!html) return []
  const lines = []
  for (const cells of kontoRows(html)) {
    if (cells.length < 3 || !/\d{1,2}\.\d{1,2}\.\d{2,4}/.test(cells[0])) continue
    lines.push({ date: cells[0], label: cells[1], amount: cells[2], balance: cells[3] || '' })
  }
  return lines
}

/** Final "Saldo" row of the statement (for example "5.40 CHF"), or ''. */
export const parseKontoSaldo = (html) => {
  if (!html) return ''
  let saldo = ''
  for (const cells of kontoRows(html)) {
    if (cells.length >= 2 && /^saldo:?$/i.test(cells[0])) saldo = cells[cells.length - 1]
  }
  return saldo
}

/**
 * True when this body is the Kontoauszug. An empty body, a sign-in wall or another
 * page is not a statement, and callers keep the stored rows instead of clearing them.
 */
export const kontoStatementRead = (html) => {
  if (!html || sessionProblem('', html)) return false
  return kontoRows(html).some((cells) => cells.some((cell) => /^datum$/i.test(cell) || /^saldo:?$/i.test(cell) || /\d{1,2}\.\d{1,2}\.\d{2,4}/.test(cell)))
}

export const parseStartMessages = (html) => {
  if (!html) return []
  const cleaned = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  const found = []
  const pattern = /<(div|article|li|p)\b[^>]*class="[^"]*(mitteilung|message|news|ankündigung|ankuendigung|cls-start)[^"]*"[^>]*>([\s\S]*?)<\/\1>/gi
  for (const match of cleaned.matchAll(pattern)) {
    const line = htmlText(match[3])
    if (line.length >= 3 && line.length <= 500 && !found.includes(line)) found.push(line)
  }
  return found.slice(0, 20)
}

const TEACHER_ABSENT_LABEL = /Abwesende(?:\s|&nbsp;|&#160;)+Lehrpersonen/iu
const TEACHER_EXCURSION_LABEL = /Lehrpersonen(?:\s|&nbsp;|&#160;)+auf(?:\s|&nbsp;|&#160;)+Exkursion/iu
export const TEACHER_ABSENCE_MAX_ENTRIES = 40
export const TEACHER_ABSENCE_MAX_CHARS = 120

const teacherText = (raw) => htmlText(raw)
  .replace(/^[\s:\-–—]+|[\s:\-–—]+$/gu, '')

/** One section of the card: text after the label up to the next label, a "---" marker or the end of the card. Entries split on <br> and paragraphs only. */
const teacherSection = (html, label, other) => {
  const start = label.exec(html)
  if (!start) return []
  let rest = html.slice(start.index + start[0].length)
  const stops = [other.exec(rest)?.index, rest.search(/-{3}/), rest.search(/<\/div\b/i)].filter((index) => index != null && index >= 0)
  if (stops.length) rest = rest.slice(0, Math.min(...stops))
  const entries = []
  for (const piece of rest.replace(/<br\s*\/?>|<\/?(?:p|li|div)\b[^>]*>/gi, '\n').split('\n')) {
    const entry = teacherText(piece).trim()
    if (!entry) continue
    // Schulnetz writes a teacher's note on the next line of the same paragraph: "Name<br>(ab 10.15 Uhr: …)".
    // It belongs to that teacher and is not another one.
    if (entry.startsWith('(') && entries.length) entries[entries.length - 1] = `${entries.at(-1)} ${entry}`.slice(0, TEACHER_ABSENCE_MAX_CHARS).trim()
    else if (entries.length < TEACHER_ABSENCE_MAX_ENTRIES) entries.push(entry.slice(0, TEACHER_ABSENCE_MAX_CHARS).trim())
  }
  return entries
}

/**
 * Absent teachers and teachers on an excursion from the information card of the start page.
 * Null for a blank body, a sign-in wall or a page without page links; empty lists for a start page without the card.
 */
export const parseTeacherAbsences = (html) => {
  const text = String(html || '')
  if (!text.trim() || sessionProblem('', text) || !/pageid=\d/i.test(text)) return null
  const cleaned = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  return {
    absent: teacherSection(cleaned, TEACHER_ABSENT_LABEL, TEACHER_EXCURSION_LABEL),
    excursion: teacherSection(cleaned, TEACHER_EXCURSION_LABEL, TEACHER_ABSENT_LABEL),
  }
}

/** The snapshot field: the parse with the Europe/Zurich day of the read, or null when the page was not a start page. */
export const teacherAbsenceField = (html, readAt) => {
  const parsed = parseTeacherAbsences(html)
  if (!parsed) return null
  const at = new Date(readAt)
  return { day: zurichToday(Number.isFinite(at.getTime()) ? at : new Date()), ...parsed }
}

/** A stored or uploaded teacherAbsences value in its known shape, or null. */
const cleanTeacherAbsences = (value) => {
  if (!value || typeof value !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(String(value.day || ''))) return null
  const list = (items) => (Array.isArray(items) ? items : []).filter((item) => typeof item === 'string')
    .map((item) => item.trim().slice(0, TEACHER_ABSENCE_MAX_CHARS)).filter(Boolean).slice(0, TEACHER_ABSENCE_MAX_ENTRIES)
  return { day: value.day, absent: list(value.absent), excursion: list(value.excursion) }
}

/** The entry with the newer day; on the same day the later argument wins. A missing or malformed one loses. */
export const newerTeacherAbsences = (earlier, later) => {
  const a = cleanTeacherAbsences(earlier)
  const b = cleanTeacherAbsences(later)
  if (!a) return b || undefined
  if (!b) return a
  return b.day >= a.day ? b : a
}

const cancelledBlob = (event) => `${event.status} ${event.eventType} ${event.text} ${event.comment} ${event.timetableText}`.toLowerCase()

export const isCancelled = (event) => ['cancel', 'cancelled', 'canceled', 'abgesagt', 'fällt', 'faellt', 'entfällt', 'entfaellt', 'ausgefallen', 'cancellation', 'annull']
  .some((word) => cancelledBlob(event).includes(word))

export const isSubstitution = (event) => Boolean(cleanSchulnetzText(event?.substitute)) || ['substitution', 'vertretung', 'suppl', 'supply', 'stellvertretung']
  .some((word) => cancelledBlob(event).includes(word))

const cdataWrapped = /^<!\[CDATA\[([\s\S]*)\]\]>$/iu

/** Schulnetz wraps scheduler fields in CDATA. The brackets are not part of the value. */
export const unwrapSchulnetz = (raw) => {
  let value = String(raw || '').trim()
  let match = cdataWrapped.exec(value)
  while (match) {
    value = match[1].trim()
    match = cdataWrapped.exec(value)
  }
  return value
}

/** Drop CDATA markup, including a wrapper that sits inside a longer field. */
export const cleanSchulnetzText = (raw) => {
  let value = unwrapSchulnetz(raw)
  let previous = ''
  while (value !== previous) {
    previous = value
    value = value.replace(/<!\[CDATA\[/iu, '').replace(/\]\]>/u, '')
  }
  return value.replace(/\s+/gu, ' ').trim()
}

/** A real HH:mm. The T inside `<![CDATA[` is not a time, and a date alone is not 00:00. */
export const schulnetzClock = (raw) => {
  const match = /(?:^|[\sT])([01]\d|2[0-3]):([0-5]\d)\b/u.exec(cleanSchulnetzText(raw))
  return match ? `${match[1]}:${match[2]}` : ''
}

export const eventDayKey = (raw) => {
  const text = cleanSchulnetzText(raw)
  const iso = /(\d{4}-\d{2}-\d{2})/u.exec(text)
  if (iso) return iso[1]
  const swiss = /(\d{1,2})\.(\d{1,2})\.(\d{4})/u.exec(text)
  if (!swiss) return ''
  return `${swiss[3]}-${swiss[2].padStart(2, '0')}-${swiss[1].padStart(2, '0')}`
}

/** Clock text for a notification. Midnight is shown only when the event also ends at a later time. */
export const displayClock = (start, end = '') => {
  const from = schulnetzClock(start)
  const to = schulnetzClock(end)
  if (!from || (from === '00:00' && (!to || to === '00:00'))) return ''
  if (!to || to === from) return from
  return `${from}–${to}`
}

const realClock = (raw) => {
  const clock = schulnetzClock(raw)
  return clock === '00:00' ? '' : clock
}

const pruefungCode = /(?:^|_)pru(?:fung)?$/iu
const examToken = /(?:^|[^a-zäöü])test(?:[^a-zäöü]|$)/iu
const examLeadRegex = /^(?:prüfung|pruefung|klausur|test)\b/iu

/** Scheduler codes such as `1_pru`, plus the words exam, Prüfung, Klausur, and Test. */
export const examMarker = (raw) => {
  const kind = cleanSchulnetzText(raw).toLowerCase()
  if (!kind) return false
  if (kind === '1_pru' || pruefungCode.test(kind)) return true
  if (kind.includes('prüfung') || kind.includes('pruefung') || kind.includes('klausur') || kind.includes('exam')) return true
  return examToken.test(kind)
}

/** A leading Test/Prüfung/Klausur on a title. Lesetest and other longer words do not match. */
export const examLead = (raw) => {
  const line = cleanSchulnetzText(raw).split(/\r?\n/u).find((part) => part.trim()) || ''
  return examLeadRegex.test(line.trim())
}

export const canonicalEventType = (raw) => {
  const kind = cleanSchulnetzText(raw)
  if (!kind) return 'lesson'
  if (examMarker(kind)) return 'exam'
  return kind
}

export const isExamLike = (event) => examMarker(event?.eventType) || examLead(event?.text) || examLead(event?.timetableText)

export const isLesson = (event) => {
  if (isExamLike(event)) return false
  const kind = cleanSchulnetzText(event?.eventType).toLowerCase()
  if (!kind || kind === '0_stp') return true
  return kind.includes('lesson') || kind.includes('unterricht') || kind.includes('timetable') || kind === 'period' || kind === 'stunde'
}

// Schulnetz reuses a lesson id in every week, so a lesson's identity is its id and its start. An id
// alone would keep only the first week's lesson and drop every later one.
const mergeKey = (event) => (isLesson(event) ? `lesson|${event.id}|${event.start}` : event.id)

export const mergeEventsById = (base, incoming, keyOf = mergeKey) => {
  const extra = incoming || []
  if (!extra.length) return base || []
  const incomingById = new Map(extra.map((event) => [keyOf(event), event]))
  const seen = new Set()
  const out = []
  for (const event of base || []) {
    const key = keyOf(event)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(incomingById.get(key) || event)
  }
  for (const event of extra) {
    const key = keyOf(event)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(event)
  }
  return out
}

/**
 * A bare number is a scheduler id: the entry's position in one week's answer (0, 1, 2… again every
 * week, and the class overview counts separately from the timetable; the live feed had 43 ids for 786
 * entries). It names an exam only together with its time. Any other id (an iCal UID, a REST id) is
 * the exam's own. Kotlin mirror: positionalScheduleId (WeekRange.kt).
 */
export const positionalScheduleId = (event) => /^\d+$/u.test(cleanSchulnetzText(event?.id || ''))
const examMergeKey = (event) => (positionalScheduleId(event) ? `${cleanSchulnetzText(event.id)}|${event.start}` : event.id)

/** Exams found inside the timetable feed stay on the exam list after lesson overlay drops them. */
// An exam listed both in the timetable and in the overview (same slot, same label) is one exam.
// Merged by id and start: by id alone, exam 1 of one week replaced exam 1 of every other week.
export const carryTimetableExams = (events, exams) => distinctExams(mergeEventsById(exams || [], (events || []).filter(isExamLike), examMergeKey))

/**
 * Stored exams of the [weeks] (Mondays) just replaced that [exams] no longer lists, neither by their own id nor at
 * the same time. One that only the timetable feed lists also vanishes when its Agenda type is hidden.
 */
export const vanishedExams = (previousExams, exams, weeks) => {
  const listed = exams || []
  return (previousExams || []).filter((event) => weeks.has(weekMondayKey(event.start)) &&
    !(event.id && !positionalScheduleId(event) && listed.some((other) => other.id === event.id)) &&
    distinctExams([...listed, event]).length > distinctExams(listed).length)
}

/** [vanished] exams stay stored next to [exams]. */
export const withVanishedExams = (exams, vanished) => distinctExams([...(exams || []), ...vanished])

/**
 * Course identity of a Schulnetz course label. A label starts with the subject, then a group part
 * (a class group such as `G24a`, or a group number such as `2.3`), then optionally a teacher. Both
 * `_` and a space separate the parts (`Sub_G24a_Teach`, `Subj 2.3`). Anything without a group part
 * (`Bio Test ...`, a class appointment) has no course identity and is never filtered.
 * Kotlin mirror: courseIdentity (OwnExams.kt).
 */
const courseGroupToken = /^(?:[a-z]{1,2}\d{2}[a-z]{0,2}|\d+(?:\.\d+)+)$/iu
export const courseIdentity = (label) => {
  const head = cleanSchulnetzText(label).split(/\r?\n/u)[0].trim()
  const match = /^([^\s_]+)(?:([_\s])([^\s_]+))?(?:([_\s])([^\s_]+))?/u.exec(head)
  if (!match) return null
  const group = match[3] || ''
  if (!courseGroupToken.test(group)) return null
  // A teacher only counts when the code joins it with `_`; after a space the words are the exam title.
  const teacher = match[4] === '_' && /^[a-zäöüéèà]+$/iu.test(match[5] || '') ? match[5].toLowerCase() : ''
  return { subject: match[1].toLowerCase(), group: group.toLowerCase(), teacher }
}

const sameCourse = (own, exam) => own.subject === exam.subject && own.group === exam.group &&
  (!own.teacher || !exam.teacher || own.teacher === exam.teacher)

/**
 * The student's own exams: a class-overview, Prüfungsplan or REST exam stays unless it names a course
 * (subject plus group) that matches no lesson of the personal timetable. Lessons of every loaded
 * week count, not only the exam week. Without any lesson the timetable has not loaded: nothing is
 * filtered and `unfiltered` says so. Kotlin mirror: ownExams (OwnExams.kt).
 */
export const ownExams = (exams, events) => {
  const list = exams || []
  const lessons = (events || []).filter(isLesson)
  if (!lessons.length) return { exams: list, unfiltered: list.length > 0 }
  const courses = lessons.map((event) => courseIdentity(event.courseName) || courseIdentity(event.text)).filter(Boolean)
  const kept = list.filter((exam) => {
    const identity = courseIdentity(exam.courseName) || courseIdentity(exam.text) || courseIdentity(exam.timetableText)
    return !identity || courses.some((own) => sameCourse(own, identity))
  })
  return { exams: kept, unfiltered: false }
}

const gradeKey = (grade) => [numKey(grade.mark), numKey(grade.weight), grade.title || '', grade.date || ''].join('|')

const eventKey = (event) => [
  eventDayKey(event.start), realClock(event.start), realClock(event.end), cleanSchulnetzText(event.room),
  cleanSchulnetzText(event.status), cleanSchulnetzText(event.text),
  (event.teachers || []).map((teacher) => cleanSchulnetzText(teacher)).join(','),
  isCancelled(event) ? 'aus' : 'da', cleanSchulnetzText(event.courseName),
  // A substitute teacher (`neuerlehrer`) is part of the lesson; absent, the key stays as before.
  ...(cleanSchulnetzText(event.substitute) ? [cleanSchulnetzText(event.substitute)] : []),
].join('|')

const formatMark = (value) => {
  if (value == null || !Number.isFinite(Number(value))) return '–'
  const rounded = Math.round(Number(value) * 100) / 100
  return rounded.toLocaleString('de-CH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
}

const eventBody = (event) => {
  const time = displayClock(` ${noticeClock(event.start)}`, ` ${noticeClock(event.end)}`)
  const room = cleanSchulnetzText(event.room)
  const label = [event.courseName, event.text, event.timetableText].map((part) => cleanSchulnetzText(part)).find((part) => part) || ''
  const day = parsedDay(eventDay(event)) ? eventDay(event).split('-').reverse().join('.') : ''
  return [day, label, time, room ? `Raum ${room}` : '', isCancelled(event) ? 'fällt aus' : '', isSubstitution(event) ? 'Vertretung' : '', cleanSchulnetzText(event.comment)]
    .filter(Boolean)
    .join(' · ')
}

const eventMatchLabel = (event) => [event?.courseName, event?.text, event?.timetableText]
  .map((part) => cleanSchulnetzText(part).toLowerCase())
  .find((part) => part) || ''

const courseKeys = (event) => {
  const texts = [event?.courseName, event?.text, event?.timetableText, event?.courseId]
    .map((part) => cleanSchulnetzText(part).toLowerCase())
    .filter(Boolean)
  return new Set(texts.flatMap((text) => [text, text.split(' ')[0], text.split('(')[0].trim()]).filter((text) => text.length >= 2))
}

/** Same lesson after an id or parser change. Course, clock, and room identify it. */
const sameLessonSlot = (left, right) => {
  const leftDay = eventDayKey(left?.start)
  const rightDay = eventDayKey(right?.start)
  if (!leftDay || leftDay !== rightDay) return false
  const leftKeys = courseKeys(left)
  const rightKeys = courseKeys(right)
  if (![...leftKeys].some((key) => rightKeys.has(key))) return false
  const leftClock = realClock(left?.start)
  const rightClock = realClock(right?.start)
  if (!leftClock || !rightClock || leftClock !== rightClock) return false
  const leftRoom = cleanSchulnetzText(left?.room)
  const rightRoom = cleanSchulnetzText(right?.room)
  return !leftRoom || !rightRoom || leftRoom.toLowerCase() === rightRoom.toLowerCase()
}

const namedTeachers = (event) => (event?.teachers || []).map((teacher) => cleanSchulnetzText(teacher)).filter(Boolean)

const lessonContentChanged = (previous, next) => {
  if (schoolEventMoved(previous, next)) return true
  if (isCancelled(next) !== isCancelled(previous)) return true
  const before = namedTeachers(previous)
  const after = namedTeachers(next)
  if (before.length && after.length && before.join() !== after.join()) return true
  return isSubstitution(next) !== isSubstitution(previous)
}

/** A notification body still carries course, clock, and room when the stored id is gone. */
const noticeLesson = (link) => {
  const body = String(link?.body || '')
  const clock = body.match(/(?<!\d)(\d{2}:\d{2})/u)?.[1] || ''
  const room = body.match(/Raum\s+([^\s·]+)/u)?.[1] || ''
  const name = body.split('·').map(cleanSchulnetzText).find((part) => !/^\d{2}\.\d{2}\.\d{4}$/u.test(part)) || ''
  const day = String(link?.date || '').slice(0, 10)
  const start = day && clock ? `${day}T${clock}:00` : day
  return {
    id: '',
    start,
    end: start,
    text: name,
    courseName: name || link?.courseId || '',
    courseId: link?.courseId || '',
    timetableText: name,
    room,
    eventType: 'lesson',
    teachers: [],
    status: '',
  }
}

/** Same subject on the same day. A missing clock still matches, so a stored lesson can be the same test. */
const sameSchoolSlot = (left, right) => {
  if (left?.id && left.id === right?.id) return true
  const leftLabel = eventMatchLabel(left)
  const rightLabel = eventMatchLabel(right)
  if (!leftLabel || leftLabel !== rightLabel) return false
  const leftDay = eventDayKey(left?.start)
  const rightDay = eventDayKey(right?.start)
  return Boolean(leftDay) && leftDay === rightDay
}

const schoolEventMoved = (left, right) => {
  const leftClock = realClock(left?.start)
  const rightClock = realClock(right?.start)
  if (leftClock && rightClock && leftClock !== rightClock) return true
  const leftRoom = cleanSchulnetzText(left?.room)
  const rightRoom = cleanSchulnetzText(right?.room)
  return Boolean(leftRoom) && Boolean(rightRoom) && leftRoom !== rightRoom
}

const messageIdentity = (message) => {
  const title = cleanSchulnetzText(message?.title).toLowerCase()
  const body = cleanSchulnetzText(message?.body).toLowerCase()
  if (!title && !body) return ''
  return `${title}|${body}`
}

const deduped = (changes) => {
  const seen = new Set()
  return changes.filter((change) => {
    if (change.category !== 'exam' && change.category !== 'event' && change.category !== 'timetable') return true
    const key = `${change.category}|${change.title}|${cleanSchulnetzText(change.body)}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export const parseSchoolDate = (raw) => {
  const match = String(raw || '').match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/u)
  if (!match) return null
  const iso = `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`
  const parsed = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return null
  if (parsed.getUTCFullYear() !== Number(match[3]) || parsed.getUTCMonth() + 1 !== Number(match[2]) || parsed.getUTCDate() !== Number(match[1])) return null
  return iso
}

export const zurichToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(now)

const daysUntil = (today, deadline) => Math.round((Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000)

/** One reminder per open absence while the excuse deadline is inside the window. Excused rows and missing dates produce nothing. */
export const excuseReminders = (absences, today, withinDays = 2) => {
  if (!Number.isFinite(withinDays) || withinDays < 0) return []
  return (absences || []).flatMap((absence) => {
    if (!absence || absence.excused) return []
    const deadline = parseSchoolDate(absence.excuseUntil)
    if (!deadline) return []
    const days = daysUntil(today, deadline)
    if (days < 0 || days > withinDays) return []
    const whenText = days === 0 ? 'heute' : days === 1 ? 'morgen' : `in ${days} Tagen`
    return [linkedChange(`deadline:${absence.id}:${deadline}`, 'deadline', 'Entschuldigung läuft ab', [absence.subject || 'Absenz', absence.reason || '', `Frist ${whenText} (${deadline.split('-').reverse().join('.')})`].filter(Boolean).join(' · '), {
      targetId: absenceTargetId(absence),
      date: (absence.dateFrom || '').slice(0, 10),
    })]
  })
}

/** Drops change ids that were already stored, so a deadline inside the window is pushed once. */
export const unseenChanges = (changes, knownIds) => {
  const known = knownIds instanceof Set ? knownIds : new Set(knownIds || [])
  const seen = new Set()
  return (changes || []).filter((change) => {
    if (!change?.id || known.has(change.id) || seen.has(change.id)) return false
    seen.add(change.id)
    return true
  })
}

export const notifyHash = (...parts) => {
  let hash = 2166136261
  const raw = parts.map((part) => String(part ?? '').trim().toLowerCase()).join('|')
  for (const char of raw) {
    hash ^= char.codePointAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16)
}

const courseKeyOf = (grade) => grade.courseId || grade.course || grade.subject || ''

/** dd.mm.yyyy and yyyy-mm-dd become yyyy-mm-dd. Anything else is kept, lowercased. */
export const normalizeGradeDate = (raw) => {
  const value = String(raw || '').trim()
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const de = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(value)
  if (de) return `${de[3]}-${de[2].padStart(2, '0')}-${de[1].padStart(2, '0')}`
  return value.toLowerCase()
}

export const normalizeGradeText = (raw) => String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ')

const gradeContentParts = (grade) => [
  normalizeGradeText(courseKeyOf(grade)),
  normalizeGradeDate(grade?.date),
  normalizeGradeText(grade?.title),
  numKey(grade?.mark),
  numKey(grade?.weight),
]

const gradeLooseParts = (grade) => [
  normalizeGradeDate(grade?.date),
  normalizeGradeText(grade?.title),
  numKey(grade?.mark),
  numKey(grade?.weight),
]

const partKey = (parts) => parts.join('\u0000')

/** Hash of course + date + title + mark + weight. Stable when the row id changes. */
export const gradeContentHash = (grade) => notifyHash('c', ...gradeContentParts(grade))

/**
 * Hash without the course. The HTML parser stamps every row with the first
 * bold course label on the page, so a label change rewrites every id and
 * every course string at once. The loose hash still matches that grade.
 */
export const gradeLooseHash = (grade) => notifyHash('l', ...gradeLooseParts(grade))

const looseCounts = (grades) => {
  const counts = new Map()
  for (const grade of withoutSummaryGrades(grades)) {
    const key = partKey(gradeLooseParts(grade))
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  return counts
}

export const gradeNotifyKeys = (grade, uniqueLoose) => {
  const keys = [`c:${gradeContentHash(grade)}`]
  if (uniqueLoose) keys.push(`l:${gradeLooseHash(grade)}`)
  return keys
}

/**
 * Identity keys for every real grade. The loose key is always stored so two
 * parser representations of one grade (different course label, same mark)
 * stay one grade. A change only carries the loose key when that mark is
 * unique in the snapshot, so a second subject with the same mark is not swallowed.
 */
export const gradeLedgerEntries = (grades) => {
  const keys = []
  for (const grade of withoutSummaryGrades(grades)) {
    keys.push(`c:${gradeContentHash(grade)}`, `l:${gradeLooseHash(grade)}`)
  }
  return [...new Set(keys)]
}

/** Delivery-test rows. They are not school records and must not enter the grade ledger. */
export const isNotificationProbe = (id) => String(id || '').startsWith('probe:')

/** Stable device id for probe rows. The raw push token is not stored. */
export const probeDeviceKey = (token) => {
  const value = String(token || '')
  if (!value) return ''
  return createHash('sha256').update(value).digest('hex').slice(0, 32)
}

/** School rows stay account-wide. A probe row is visible only to the device that was addressed. */
export const changeVisibleToDevice = (change, deviceHash) => {
  if (!change || typeof change !== 'object') return false
  if (!isNotificationProbe(change.id)) return true
  const hash = String(deviceHash || '')
  return /^[a-f0-9]{32}$/u.test(hash) && change.device === hash
}

/**
 * Decide which changes may be announced and which identity keys to store.
 * `ledger === null` means the account has no notified-grades file yet: every
 * grade currently on file is marked seen and none of them are announced.
 * A later mark or weight is a new key and is announced once.
 * Probe rows stay visible and do not add keys.
 */
export const settleGradeNotifications = (changes, grades, ledger) => {
  const pool = gradeLedgerEntries(grades)
  if (ledger == null) {
    return {
      changes: (changes || []).filter((change) => change?.category !== 'grade' || isNotificationProbe(change?.id)),
      keys: pool,
      migrated: true,
    }
  }
  const known = new Set(ledger)
  const fresh = []
  for (const change of changes || []) {
    if (isNotificationProbe(change?.id)) {
      fresh.push(change)
      continue
    }
    if (change?.category !== 'grade') {
      fresh.push(change)
      continue
    }
    const keys = (change.gradeKeys || []).filter(Boolean)
    if (keys.length > 0 && keys.some((key) => known.has(key))) continue
    fresh.push(change)
    for (const key of keys) known.add(key)
  }
  for (const key of pool) known.add(key)
  return { changes: fresh, keys: [...known], migrated: false }
}

/** A failed or empty scrape must not wipe a grade list that was already loaded. */
export const placeholderCourse = (value) => {
  const words = String(value || '').toLowerCase().trim().split(/[^a-zäöü]+/u).filter(Boolean)
  return words.length === 0 || words.every((word) => ['fach', 'kurs', 'course', 'subject'].includes(word))
}

export const trustedGradeRead = (snapshot) => snapshot?.gradesReadComplete !== false &&
  !(snapshot?.readErrors || []).some((error) => /inaktivit|ip.adresse|neu anmelden|anmeldung|login|not(en|es):.*(nicht lesbar|failed)/iu.test(String(error)))

/** Raw upload limit for an app snapshot; nginx takes 1 MB for this site. */
export const SNAPSHOT_BODY_LIMIT = 960 * 1024
/** A gzip upload may expand to this much JSON, no more (a semester of lessons is well below). */
export const SNAPSHOT_JSON_LIMIT = 8 * 1024 * 1024

/**
 * The JSON an app sent, plain or gzip (Content-Encoding: gzip). Throws { status } for a body that is
 * too large once inflated (413), an encoding other than gzip (415), or broken gzip or JSON (400).
 */
export const decodeRequestJson = (raw, encoding = '', maxJson = SNAPSHOT_JSON_LIMIT) => {
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }
  const kind = String(encoding || '').trim().toLowerCase()
  let bytes = raw
  if (kind === 'gzip') {
    try {
      bytes = gunzipSync(raw, { maxOutputLength: maxJson })
    } catch (error) {
      if (error?.code === 'ERR_BUFFER_TOO_LARGE' || error?.code === 'ERR_OUT_OF_RANGE' || /larger than|maxOutputLength/iu.test(String(error?.message))) fail(413, 'Die Anfrage ist zu gross.')
      fail(400, 'Ungültige Komprimierung.')
    }
  } else if (kind && kind !== 'identity') {
    fail(415, 'Diese Komprimierung wird nicht unterstützt.')
  }
  if (bytes.length > maxJson) fail(413, 'Die Anfrage ist zu gross.')
  if (!bytes.length) return {}
  try { return JSON.parse(bytes.toString('utf8')) } catch { fail(400, 'Ungültiges JSON.') }
}

/** 2: marks with an info tooltip and rows still waiting for a mark are read (the app reads them too). */
export const GRADE_PARSER_VERSION = 2

/**
 * The previous snapshot as the notification diff should see it. When it came from an older grade
 * parser, grades that only the new parser reads are not news: the grade diff starts from the new list
 * and the ledger takes every key, so nothing that was already in Schulnetz is announced.
 */
export const gradeDiffBase = (previous, next) => {
  if (!previous || (Number(previous.gradeParser) || 0) >= GRADE_PARSER_VERSION) return previous
  if (!Array.isArray(next?.grades) || !next.grades.length) return previous
  return { ...previous, grades: next.grades }
}

/** More new absences or messages than this in one upload are a list reappearing, not news. */
export const UPLOAD_LIST_BURST = 3

/**
 * The previous snapshot as the diff of an app upload should see it. The server never reads
 * absences, start-page appointments or the Terminliste itself; they only arrive with uploads (which
 * were refused with 413 for days). A list the server never held, or one that grows by more than
 * UPLOAD_LIST_BURST at once, is taken as the baseline instead of being announced item by item.
 */
export const uploadDiffBase = (previous, next) => {
  if (!previous || !next) return previous
  const base = { ...previous }
  for (const field of ['absences', 'messages']) {
    const known = new Set((previous[field] || []).map((item) => item?.id))
    const fresh = (next[field] || []).filter((item) => !known.has(item?.id)).length
    if (!(previous[field] || []).length || fresh > UPLOAD_LIST_BURST) base[field] = next[field] || []
  }
  if (!(previous.events || []).some((event) => !isLesson(event))) {
    base.events = [...(previous.events || []), ...(next.events || []).filter((event) => !isLesson(event))]
  }
  return base
}

export const keepLoadedGrades = (previousGrades, nextGrades, complete = true) => {
  const next = Array.isArray(nextGrades) ? nextGrades : []
  const prev = Array.isArray(previousGrades) ? previousGrades : []
  if (!complete || next.length === 0 || next.some((grade) => placeholderCourse(grade.course || grade.subject || grade.courseId))) return prev
  return next
}

/** At most this many versions are kept per grade: the first and the newest GRADE_HISTORY_MAX_VERSIONS - 1. */
export const GRADE_HISTORY_MAX_VERSIONS = 30
/** At most this many grades are tracked; the oldest removed ones go first. */
export const GRADE_HISTORY_MAX_TRACKS = 3000

const historyText = (value) => String(value ?? '').trim().replace(/\s+/g, ' ')
const historyNumber = (value) => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value))

const gradeVersion = (grade, at) => ({
  mark: historyNumber(grade.mark),
  weight: historyNumber(grade.weight) ?? 1,
  title: String(grade.title ?? ''),
  date: String(grade.date ?? ''),
  seenAt: at,
})

const sameGradeVersion = (a, b) => numKey(a.mark) === numKey(b.mark) && numKey(a.weight ?? 1) === numKey(b.weight ?? 1)
  && historyText(a.title) === historyText(b.title) && normalizeGradeDate(a.date) === normalizeGradeDate(b.date)

/** A track as a grade row, so the shared matcher can match it. Its content is its newest version. */
const trackAsGrade = (track) => {
  const last = track.versions[track.versions.length - 1]
  return { id: track.gradeId, courseId: track.courseId, course: track.course, date: last.date, title: last.title, mark: last.mark, weight: last.weight }
}

const cloneTrack = (track) => ({ ...track, versions: (track.versions || []).map((version) => ({ ...version })) })

const trimHistory = (tracks) => {
  for (const track of tracks) {
    if (track.versions.length > GRADE_HISTORY_MAX_VERSIONS) {
      track.versions = [track.versions[0], ...track.versions.slice(-(GRADE_HISTORY_MAX_VERSIONS - 1))]
    }
  }
  let excess = tracks.length - GRADE_HISTORY_MAX_TRACKS
  if (excess <= 0) return tracks
  const drop = new Set()
  const ageOf = (entry) => String(entry.track.removedAt || entry.track.firstSeenAt)
  // Plain code-unit order (like the app's String compare), ties by position.
  const byAge = (a, b) => (ageOf(a) < ageOf(b) ? -1 : ageOf(a) > ageOf(b) ? 1 : a.index - b.index)
  const entries = tracks.map((track, index) => ({ track, index }))
  for (const entry of entries.filter((item) => item.track.removedAt).sort(byAge)) {
    if (excess-- <= 0) break
    drop.add(entry.index)
  }
  for (const entry of entries.filter((item) => !item.track.removedAt).sort(byAge)) {
    if (excess-- <= 0) break
    drop.add(entry.index)
  }
  return tracks.filter((_, index) => !drop.has(index))
}

/** From this many missing grades on, "nearly all" of a course or of the list can be the end of a period. */
export const GRADE_PERIOD_MIN_GONE = 3

/** Nearly all of what was listed is gone: at least GRADE_PERIOD_MIN_GONE grades and three quarters of them. */
const nearlyAllGone = (gone, known) => gone >= GRADE_PERIOD_MIN_GONE && gone * 4 >= known * 3

const trackCourseIs = (track, grade) => {
  const course = normalizeGradeText(track.course)
  return normalizeGradeText(track.courseId || track.course) === normalizeGradeText(courseKeyOf(grade))
    || (Boolean(course) && course === normalizeGradeText(grade.course || grade.subject))
}

// How a row under a new id can still be the grade of a track. The website read's row ids hold the mark,
// so a changed mark is a new id that no matcher of the notification diff knows.
const lastOf = (track) => track.versions[track.versions.length - 1]
const sameDayAs = (track, grade) => Boolean(normalizeGradeDate(grade.date)) && normalizeGradeDate(lastOf(track).date) === normalizeGradeDate(grade.date)
const sameNameAs = (track, grade) => Boolean(normalizeGradeText(grade.title)) && normalizeGradeText(lastOf(track).title) === normalizeGradeText(grade.title)
const sameValueAs = (track, grade) => grade.mark != null && numKey(lastOf(track).mark) === numKey(grade.mark)
  && numKey(lastOf(track).weight ?? 1) === numKey(grade.weight ?? 1)
/** Same day and title: the mark or weight changed. */
const newValueOf = (track, grade) => sameDayAs(track, grade) && sameNameAs(track, grade)
/** Same day, mark and weight: the title changed. */
const newNameOf = (track, grade) => sameDayAs(track, grade) && sameValueAs(track, grade)
/** Same title, and the day changed or there never was one. Only for courses that go on: titles repeat every period. */
const newDayOf = (track, grade) => sameNameAs(track, grade)
  && (sameValueAs(track, grade) || (!normalizeGradeDate(grade.date) && !normalizeGradeDate(lastOf(track).date)))

/** [added] begins in the very read that found [removed] missing, as the same course's grade of that day and name. */
const falseRemoval = (removed, added) => {
  if (removed === added || !removed.removedAt || removed.removedAt !== added.firstSeenAt) return false
  if ((removed.courseId || removed.course) !== (added.courseId || added.course)) return false
  const [before, after] = [lastOf(removed), added.versions[0]]
  const day = normalizeGradeDate(before.date)
  const name = normalizeGradeText(before.title)
  return Boolean(day && name) && day === normalizeGradeDate(after.date) && name === normalizeGradeText(after.title)
}

/** One track of a false "removed + new" pair, under the old id and with every state of both. */
const joinedRemoval = (removed, added) => {
  const rest = added.versions.slice(sameGradeVersion(lastOf(removed), added.versions[0]) ? 1 : 0)
  const versions = [...removed.versions, ...rest]
  const sealed = [...new Set([...(removed.sealed || []), ...(added.sealed || [])])]
  const newest = versions[versions.length - 1]
  return {
    ...added,
    id: removed.id,
    title: newest.title,
    date: newest.date,
    firstSeenAt: removed.firstSeenAt,
    versions,
    ...(sealed.length ? { sealed } : {}),
  }
}

/**
 * Repairs histories of before newValueOf: a changed mark under a new row id was stored as one grade deleted and
 * another added by the same read. Joined only where that is certain: exactly one removed and one new track fit
 * each other (falseRemoval). Anything else stays as it is, no state is dropped, and a second run finds nothing.
 */
export const joinFalseRemovals = (tracks) => {
  let joined = tracks
  for (;;) {
    let pair = null
    for (const removed of joined) {
      const added = joined.filter((track) => falseRemoval(removed, track))
      if (added.length !== 1 || joined.filter((track) => falseRemoval(track, added[0])).length !== 1) continue
      // A longer history than is kept would lose states.
      if (removed.versions.length + added[0].versions.length > GRADE_HISTORY_MAX_VERSIONS) continue
      pair = [removed, added[0]]
      break
    }
    if (!pair) return joined
    const [removed, added] = pair
    joined = joined.filter((track) => track !== added).map((track) => (track === removed ? joinedRemoval(removed, added) : track))
  }
}

/**
 * The version history of every grade. [history] is a list of tracks, one per grade:
 * { id, gradeId, courseId, course, title, date, firstSeenAt, versions: [{ mark, weight, title, date, seenAt }], removedAt? }.
 * Grade rows are matched with matchGradeLists, the matcher of the notification diff, so history and
 * notifications agree. A changed mark, weight, title or day appends a version; a row still waiting for
 * its mark makes none. The first call (no tracks yet) seeds one version per grade with the current
 * time and removes nothing.
 *
 * `removedAt` says a grade was deleted, so it is only set when that is the likely reason (a missed
 * deletion is better than an invented one): the read is [trusted] (complete and taken over), the
 * previous list held the grade, its course still lists another grade it held before, and neither the
 * course nor the whole list lost nearly all of them (nearlyAllGone). Else the school started a new
 * period (or the read is not what it looks like), and the track stays as it is: not listed, not
 * deleted. A grade that reappears is its old track again and loses `removedAt`.
 * [previousGrades] should be the list the notification diff compared against, so a parser upgrade
 * (previous = next) makes no versions. Returns a new list.
 */
export const updateGradeHistory = (history, previousGrades, nextGrades, { at, trusted = false } = {}) => {
  const stamp = typeof at === 'string' ? at : new Date(at ?? Date.now()).toISOString()
  const stored = (Array.isArray(history) ? history : []).filter((track) => track?.versions?.length).map(cloneTrack)
  const next = withoutSummaryGrades(nextGrades)
  const prev = withoutSummaryGrades(previousGrades)
  let seq = stored.reduce((max, track) => Math.max(max, Number(/^g(\d+)$/u.exec(track.id)?.[1]) || 0), 0)
  const tracks = joinFalseRemovals(stored)
  const addTrack = (grade) => {
    seq += 1
    tracks.push({
      id: `g${seq}`,
      gradeId: grade.id,
      courseId: grade.courseId || '',
      course: grade.course || grade.subject || '',
      title: String(grade.title ?? ''),
      date: String(grade.date ?? ''),
      firstSeenAt: stamp,
      versions: [gradeVersion(grade, stamp)],
    })
  }
  if (!tracks.length) {
    for (const grade of next) if (grade.mark != null) addTrack(grade)
    return trimHistory(tracks)
  }

  const live = tracks.filter((track) => !track.removedAt)
  const prevToLive = matchGradeLists(live.map(trackAsGrade), prev).matches
  const nextToPrev = matchGradeLists(prev, next).matches
  const claimed = new Set()
  const found = next.map((_, position) => {
    const prevIndex = nextToPrev[position]
    const track = prevIndex == null || prevToLive[prevIndex] == null ? null : live[prevToLive[prevIndex]]
    if (track) claimed.add(track)
    return track
  })
  const direct = (grade, pool) => {
    const candidates = pool.filter((track) => !claimed.has(track))
    const index = matchGradeLists(candidates.map(trackAsGrade), [grade]).matches[0]
    return index == null ? null : candidates[index]
  }
  const removed = tracks.filter((track) => track.removedAt)
  next.forEach((grade, position) => {
    if (found[position] || nextToPrev[position] != null) return
    // A grade the previous list did not hold: a tracked one the list lost earlier, or a removed one back.
    const track = direct(grade, live) || direct(grade, removed)
    if (track) {
      found[position] = track
      claimed.add(track)
    }
  })

  // What the previous list held, with the course it was listed under: only these can be missing now.
  const listed = new Map()
  prevToLive.forEach((at, prevIndex) => { if (at != null) listed.set(live[at], normalizeGradeText(courseKeyOf(prev[prevIndex]))) })
  const unmatchedRows = () => next.map((grade, position) => position).filter((position) => !found[position] && nextToPrev[position] == null)
  /** Joins unmatched rows to tracks where [same] holds for exactly one of each within a course. */
  const join = (pool, same) => {
    const rows = unmatchedRows().filter((position) => next[position].mark != null)
    const open = pool.filter((track) => !claimed.has(track))
    const fits = (track, position) => trackCourseIs(track, next[position]) && same(track, next[position])
    const pairs = rows.flatMap((position) => {
      const candidates = open.filter((track) => fits(track, position))
      return candidates.length === 1 && rows.filter((other) => fits(candidates[0], other)).length === 1 ? [[position, candidates[0]]] : []
    })
    for (const [position, track] of pairs) {
      found[position] = track
      claimed.add(track)
    }
  }
  join(live, newValueOf)
  join(live, newNameOf)

  const courses = new Map()
  for (const [track, course] of listed) {
    const count = courses.get(course) || { known: 0, gone: 0 }
    count.known += 1
    if (!claimed.has(track)) count.gone += 1
    courses.set(course, count)
  }
  const allGone = [...courses.values()].reduce((sum, count) => sum + count.gone, 0)
  const listEnded = nearlyAllGone(allGone, listed.size)
  const ended = (course) => {
    const { known, gone } = courses.get(course)
    return listEnded || gone === known || nearlyAllGone(gone, known)
  }
  join([...listed.keys()].filter((track) => !ended(listed.get(track))), newDayOf)

  next.forEach((grade, position) => {
    const track = found[position]
    if (!track) {
      if (grade.mark != null) addTrack(grade)
      return
    }
    delete track.removedAt
    track.gradeId = grade.id
    if (grade.mark == null) return
    const prevIndex = nextToPrev[position]
    const changed = prevIndex == null || !sameGradeContent(prev[prevIndex], grade)
    const last = track.versions[track.versions.length - 1]
    track.courseId = grade.courseId || track.courseId
    track.course = grade.course || grade.subject || track.course
    if (changed && !sameGradeVersion(last, grade)) track.versions.push(gradeVersion(grade, stamp))
    const newest = track.versions[track.versions.length - 1]
    track.title = newest.title
    track.date = newest.date
  })

  if (trusted && next.length > 0) {
    // A row that could be this grade but could not be joined to it leaves the reason open.
    const doubtful = unmatchedRows().map((position) => next[position])
    for (const [track, course] of listed) {
      if (claimed.has(track) || ended(course)) continue
      if (doubtful.some((grade) => trackCourseIs(track, grade) && (newValueOf(track, grade) || newNameOf(track, grade)))) continue
      track.removedAt = stamp
    }
  }
  return trimHistory(tracks)
}

// ---------------------------------------------------------------------------------------------
// Kept grade history. A FaNotes account that asks for it keeps the changed and deleted grades of a
// school after it is disconnected. The file is { version: 1, baseUrl, tracks, kept? }: `tracks` is
// the live history of the school at `baseUrl`, `kept` lists { baseUrl, tracks } set aside per school.
// One school's history is never matched against another school's grades.

/** The grades a teacher changed or deleted: all an account keeps of a school it disconnects. */
export const changedGradeTracks = (tracks) => (Array.isArray(tracks) ? tracks : [])
  .filter((track) => track?.versions?.length && (track.removedAt || track.versions.length > 1))

/** The target ids (gradeTargetId) a track has or had: what a hidden grade is recognised by. */
export const gradeTrackTargetIds = (track) => [...new Set([track, ...(track.versions || [])]
  .map((row) => gradeTargetId({ courseId: track.courseId, course: track.course, date: row.date, title: row.title })))]

/** A track without any of its marks. `gradeId` of a website read holds the mark, so it goes too. */
const redactGradeTrack = (track) => ({
  ...track,
  ...(track.gradeId ? { gradeId: `hidden:${gradeTrackTargetIds(track)[0]}` } : {}),
  hidden: true,
  versions: (track.versions || []).map((version) => ({ ...version, mark: null })),
})

/**
 * The reveal ledger goes with a disconnect, so a kept track notes on itself (`sealed`) which of its
 * ids are still hidden. Ids in [hidden] are added, ids in [revealed] are dropped.
 */
export const sealGradeTracks = (tracks, hidden, revealed) => {
  const wanted = new Set(hidden || [])
  const shown = new Set(revealed || [])
  return tracks.map((track) => {
    const { sealed: before = [], ...rest } = track
    const sealed = [...new Set([...before, ...gradeTrackTargetIds(track).filter((id) => wanted.has(id))])].filter((id) => !shown.has(id))
    return sealed.length ? { ...rest, sealed } : rest
  })
}

/** Every mark of [tracks] hidden: for a school that no reveal ledger speaks for any more. */
export const sealAllGradeTracks = (tracks) => sealGradeTracks(tracks, tracks.flatMap(gradeTrackTargetIds))

/** Tracks as they may be sent out: while one sealed id is not revealed, no mark of the track leaves the server. */
export const unsealedGradeTracks = (tracks, revealed) => {
  const shown = new Set(revealed || [])
  return tracks.map((track) => {
    if (!track.sealed) return track
    const { sealed, ...rest } = track
    return sealed.every((id) => shown.has(id)) ? rest : redactGradeTrack(rest)
  })
}

const sameTrackCourse = (a, b) => normalizeGradeText(a.courseId || a.course) === normalizeGradeText(b.courseId || b.course)
  || (Boolean(normalizeGradeText(a.course)) && normalizeGradeText(a.course) === normalizeGradeText(b.course))

const anyVersionPair = (test) => (a, b) => a.versions.some((left) => b.versions.some((right) => test(left, right)))

/** The passes that find the same grade in two histories, surest first. The last one only takes a single candidate. */
const SAME_GRADE_PASSES = [
  [anyVersionPair((a, b) => a.seenAt === b.seenAt && sameGradeVersion(a, b))],
  [anyVersionPair(sameGradeVersion)],
  [anyVersionPair((a, b) => Boolean(normalizeGradeDate(a.date)) && normalizeGradeDate(a.date) === normalizeGradeDate(b.date) && historyText(a.title) === historyText(b.title)), true],
]

/**
 * The versions of one grade seen by two histories. Where the later one begins with what the earlier one
 * ends with, those are the same states seen twice and count once. Otherwise they go in the order they
 * were seen, so a mark set back while nothing was read is still a change.
 */
const joinGradeVersions = (left, right) => {
  const order = (a, b) => (String(a.seenAt) < String(b.seenAt) ? -1 : String(a.seenAt) > String(b.seenAt) ? 1 : 0)
  const [first, second] = order(left[0], right[0]) > 0 ? [right, left] : [left, right]
  // Both begin with one and the same sighting (a sign-out copied the history): each later state has its own time,
  // and an overlap would repeat states, for example a mark that was set back.
  const copied = first[0].seenAt === second[0].seenAt && sameGradeVersion(first[0], second[0])
  for (let shared = copied ? 0 : Math.min(first.length, second.length); shared > 0; shared -= 1) {
    if (first.slice(-shared).every((version, at) => sameGradeVersion(version, second[at]))) return [...first, ...second.slice(shared)]
  }
  const versions = []
  for (const version of [...first, ...second].sort(order)) {
    if (!versions.length || !sameGradeVersion(versions[versions.length - 1], version)) versions.push(version)
  }
  return versions
}

/** Two tracks of one grade. [base] says what the grade is now. */
const joinGradeTracks = (base, other) => {
  const versions = joinGradeVersions(base.versions, other.versions).map((version) => ({ ...version }))
  const newest = versions[versions.length - 1]
  const sealed = [...new Set([...(base.sealed || []), ...(other.sealed || [])])]
  return {
    ...base,
    title: newest.title,
    date: newest.date,
    firstSeenAt: String(other.firstSeenAt) < String(base.firstSeenAt) ? other.firstSeenAt : base.firstSeenAt,
    versions,
    ...(sealed.length ? { sealed } : {}),
  }
}

/** [tracks] plus [more] as further grades, under ids that are free. */
export const appendGradeTracks = (tracks, more) => {
  let seq = tracks.reduce((max, track) => Math.max(max, Number(/^g(\d+)$/u.exec(track.id)?.[1]) || 0), 0)
  return [...tracks, ...more.map((track) => ({ ...cloneTrack(track), id: `g${++seq}` }))]
}

/**
 * [incoming] folded into [base], both of the same school: `tracks` is [base] in its order with the
 * matching incoming versions joined in, `unmatched` the incoming tracks of no grade in [base].
 */
export const mergeGradeHistories = (base, incoming) => {
  const tracks = base.map(cloneTrack)
  const partner = new Map()
  const used = new Set()
  for (const [matches, onlyOne] of SAME_GRADE_PASSES) {
    const same = (a, b) => sameTrackCourse(a, b) && matches(a, b)
    incoming.forEach((track, index) => {
      if (partner.has(index)) return
      const found = base.map((_, at) => at).filter((at) => !used.has(at) && same(base[at], track))
      if (!found.length) return
      if (onlyOne && (found.length > 1 || incoming.some((other, at) => at !== index && !partner.has(at) && same(base[found[0]], other)))) return
      partner.set(index, found[0])
      used.add(found[0])
    })
  }
  for (const [index, at] of partner) tracks[at] = joinGradeTracks(tracks[at], incoming[index])
  return { tracks, unmatched: incoming.filter((_, index) => !partner.has(index)) }
}

/** Both histories of one school in one list, without a grade twice. */
export const combineGradeHistories = (base, incoming) => {
  const merged = mergeGradeHistories(base, incoming)
  return trimHistory(appendGradeTracks(merged.tracks, merged.unmatched))
}

/** [kept] with the changed and deleted grades of [tracks] set aside for [school]. TAM history is never kept. */
export const keepGradeTracks = (kept, school, tracks) => {
  const changed = changedGradeTracks(tracks)
  if (!changed.length || tamSchoolRoot(school)) return kept
  const section = kept.find((item) => sameSchool(item.baseUrl, school))
  const next = { baseUrl: school, tracks: section ? combineGradeHistories(changed, section.tracks) : changed.map(cloneTrack) }
  return section ? kept.map((item) => (item === section ? next : item)) : [...kept, next]
}

/**
 * One grade read of [school] recorded in a history file ({ baseUrl, tracks, kept }), with what was
 * set aside for that school. It is matched after the read, so only within a course: a deleted grade
 * that is listed again is one track again, the others are deleted ones again; changed ones wait until
 * the school lists them, so a list that is gone or a new semester never marks them deleted.
 * `returned` are the tracks that came back.
 */
export const recordSchoolGrades = (file, school, previousGrades, nextGrades, { at, trusted = false } = {}) => {
  let { baseUrl, tracks, kept } = file
  const moved = Boolean(baseUrl && school && !sameSchool(baseUrl, school))
  // A read that was not taken over still holds the other school's grades.
  if (moved && !trusted) return { file, returned: [] }
  if (moved) {
    kept = keepGradeTracks(kept, baseUrl, sealAllGradeTracks(tracks))
    tracks = []
  }
  const aside = school ? kept.find((item) => sameSchool(item.baseUrl, school)) : null
  const known = new Set(tracks.map((track) => track.id))
  let after = updateGradeHistory(tracks, moved ? [] : previousGrades, nextGrades, { at, trusted })
  let returned = []
  if (aside) {
    const merged = mergeGradeHistories(after.filter((track) => !known.has(track.id)), aside.tracks)
    const deleted = merged.unmatched.filter((track) => track.removedAt)
    const waiting = merged.unmatched.filter((track) => !track.removedAt)
    after = appendGradeTracks([...after.filter((track) => known.has(track.id)), ...merged.tracks], deleted)
    returned = aside.tracks.filter((track) => !waiting.includes(track))
    kept = kept.flatMap((item) => (item !== aside ? [item] : waiting.length ? [{ baseUrl: school, tracks: waiting }] : []))
  }
  return { file: { baseUrl: school || baseUrl, tracks: after, kept }, returned }
}

/**
 * The phone still reads an explicit weight of 0 as 1. An upload of that list must not
 * replace the server's 0, or every upload and the next Schulnetz read announce each other.
 * A different mark, title, day or course is left alone, and a weight other than 1 is kept.
 */
export const preserveExplicitZeroWeight = (previousGrades, nextGrades) => {
  const next = Array.isArray(nextGrades) ? nextGrades : []
  const zeros = new Map()
  for (const grade of Array.isArray(previousGrades) ? previousGrades : []) {
    if (Number(grade?.weight) !== 0 || grade?.mark == null) continue
    zeros.set([
      normalizeGradeText(grade.courseId || grade.course || grade.subject || ''),
      normalizeGradeDate(grade.date),
      normalizeGradeText(grade.title),
      numKey(grade.mark),
    ].join('\u0000'), grade)
  }
  if (!zeros.size) return next
  let changed = false
  const kept = next.map((grade) => {
    if (Number(grade?.weight) !== 1 || grade?.mark == null) return grade
    const key = [
      normalizeGradeText(grade.courseId || grade.course || grade.subject || ''),
      normalizeGradeDate(grade.date),
      normalizeGradeText(grade.title),
      numKey(grade.mark),
    ].join('\u0000')
    if (!zeros.has(key)) return grade
    changed = true
    return { ...grade, weight: 0 }
  })
  return changed ? kept : next
}
export const eventLabel = (event) => cleanSchulnetzText(event.courseName) || cleanSchulnetzText(event.text) || cleanSchulnetzText(event.timetableText) || 'Lektion'
const noticeClock = (raw) => {
  const text = cleanSchulnetzText(raw)
  if (/(?:Z|[+-]\d{2}:?\d{2})$/iu.test(text) && Number.isFinite(Date.parse(text))) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(text))
  }
  return schulnetzClock(text)
}
export const eventDay = (event) => {
  const text = cleanSchulnetzText(event.start)
  if (/(?:Z|[+-]\d{2}:?\d{2})$/iu.test(text) && Number.isFinite(Date.parse(text))) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(text))
  }
  return eventDayKey(text)
}
export const eventClock = (event) => {
  const clock = noticeClock(event.start)
  return clock === '00:00' ? '' : clock
}
export const gradeTargetId = (grade) => notifyHash(courseKeyOf(grade), grade.date || '', grade.title || '')
export const lessonTargetId = (event) => notifyHash(eventDay(event), eventClock(event), eventLabel(event))
export const absenceTargetId = (absence) => notifyHash(absence.id || '', absence.dateFrom || '', absence.subject || '', absence.reason || '')
export const messageTargetId = (message) => notifyHash(message.id || '', message.title || '', message.body || '')

export const defaultTarget = (category) => {
  if (category === 'grade') return 'grades'
  if (category === 'timetable') return 'plan'
  if (category === 'exam') return 'exams'
  if (category === 'absence' || category === 'deadline') return 'absences'
  if (category === 'settings') return 'settings'
  if (category === 'commute') return 'commute'
  return 'events'
}

export const linkedChange = (id, category, title, body, extra = {}) => {
  const targetId = extra.targetId || ''
  const targetIds = extra.targetIds || (targetId ? [targetId] : [])
  const gradeKeys = Array.isArray(extra.gradeKeys) ? extra.gradeKeys.filter((key) => typeof key === 'string' && key) : []
  const change = {
    id,
    category,
    title,
    body,
    target: extra.target || defaultTarget(category),
    targetId,
    courseId: extra.courseId || '',
    date: extra.date || '',
    targetIds,
    gradeKeys,
    serverAt: extra.serverAt || '',
  }
  if (typeof extra.correlation === 'string' && extra.correlation) change.correlation = extra.correlation
  if (Number.isInteger(extra.sequence) && extra.sequence > 0) change.sequence = extra.sequence
  return change
}

/** `2026-11-07` becomes `07.11.2026`. Anything else stays blank. */
export const formatProbeDay = (isoDate) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(String(isoDate || ''))
  if (!match) return ''
  return `${match[3]}.${match[2]}.${match[1]}`
}

/**
 * Six synthetic notices for one delivery test. Titles start with "Test:",
 * the day is DD.MM.YYYY, and no numeric mark is included.
 */
export const notificationProbeChanges = ({ serverAt, day } = {}) => {
  const stamp = String(serverAt || '').replace(/[^0-9]/gu, '').slice(0, 17) || '0'
  const label = formatProbeDay(day)
  const dated = (detail) => `Test · ${detail} · Datum ${label}`
  const one = (kind, category, title, detail, extra = {}) => linkedChange(
    `probe:${stamp}:${kind}`,
    category,
    `Test: ${title}`,
    dated(detail),
    { ...extra, date: day || '', serverAt: serverAt || '' },
  )
  return [
    one('grade-new', 'grade', 'Neue Note', 'Testfach · Testprobe', {
      targetId: `probe-target:${stamp}:grade-new`,
      courseId: 'probe-course',
      gradeKeys: [`probe:key:${stamp}:grade-new`],
      courseLabel: 'Testfach',
      examTitle: 'Testprobe',
    }),
    one('grade-changed', 'grade', 'Notenänderung', 'Testfach · Testprobe', {
      targetId: `probe-target:${stamp}:grade-changed`,
      courseId: 'probe-course',
      gradeKeys: [`probe:key:${stamp}:grade-changed`],
      courseLabel: 'Testfach',
      examTitle: 'Testprobe',
    }),
    one('exam-moved', 'exam', 'Prüfung verschoben', 'Testprüfung verschoben', {
      targetId: `probe-target:${stamp}:exam-moved`,
    }),
    one('exam-cancelled', 'exam', 'Prüfung abgesagt', 'Testprüfung abgesagt', {
      targetId: `probe-target:${stamp}:exam-cancelled`,
    }),
    one('lesson-cancelled', 'timetable', 'Lektion abgesagt', 'Testlektion abgesagt', {
      targetId: `probe-target:${stamp}:lesson-cancelled`,
    }),
    one('appointment-changed', 'event', 'Termin geändert', 'Testtermin geändert', {
      targetId: `probe-target:${stamp}:appointment-changed`,
    }),
  ]
}

/** Remote delivery variants. `reorder` keeps one server clock so receipt matching still works. */
export const PROBE_SCENARIOS = new Set(['standard', 'duplicate', 'reorder'])

export const notificationProbeBatch = ({ serverAt, day, scenario } = {}) => {
  const name = String(scenario || 'standard').trim().toLowerCase()
  if (!PROBE_SCENARIOS.has(name)) return null
  const stamp = String(serverAt || '').replace(/[^0-9]/gu, '').slice(0, 17) || '0'
  const correlation = `probe:${stamp}`
  const changes = notificationProbeChanges({ serverAt, day }).map((change, index) => {
    const sequence = index + 1
    return { ...change, correlation, sequence, body: `${change.body} · Folge ${sequence}` }
  })
  if (name === 'duplicate') return [...changes, { ...changes[0] }]
  if (name === 'reorder') return [...changes].reverse()
  return changes
}

export const notifyKindOf = (category, id = '', title = '') => {
  if (category === 'settings' || id === 'push-test' || String(title).includes('Testbenachrichtigung')) return 'settings'
  if (id === 'schulnetz-login-required' || String(id).startsWith('reauth:')) return 'home'
  if (category === 'deadline') return 'deadline'
  return category
}

export const notifyPayload = (change) => JSON.stringify({
  id: change.id,
  category: change.category,
  title: change.title,
  body: change.body,
  target: change.target || defaultTarget(change.category),
  targetId: change.targetId || (change.targetIds || []).join(','),
  courseId: change.courseId || '',
  date: change.date || '',
  targetIds: change.targetIds || (change.targetId ? String(change.targetId).split(',').filter(Boolean) : []),
  gradeKeys: Array.isArray(change.gradeKeys) ? change.gradeKeys : [],
})

export const parseNotifyLink = (json) => {
  let obj
  try { obj = typeof json === 'string' ? JSON.parse(json) : json } catch { return null }
  if (!obj || typeof obj !== 'object') return null
  if (obj.event === 'keepalive' || obj.event === 'open') return null
  let source = obj
  if (typeof obj.message === 'string') {
    try {
      const nested = JSON.parse(obj.message)
      if (nested && typeof nested === 'object') source = nested
    } catch { /* body is plain text */ }
  }
  const category = source.category || obj.category || 'event'
  const title = source.title || obj.title || ''
  const id = source.id || obj.id || ''
  const fromArray = Array.isArray(source.targetIds) ? source.targetIds.filter((item) => typeof item === 'string' && item) : []
  const fromField = String(source.targetId || obj.targetId || '').split(',').map((item) => item.trim()).filter(Boolean)
  const ids = [...new Set([...fromArray, ...fromField])]
  return {
    kind: notifyKindOf(category, id, title),
    ids: ids.length ? ids : (id ? [id] : []),
    courseId: source.courseId || obj.courseId || '',
    date: source.date || obj.date || '',
    body: source.body || obj.body || '',
  }
}

/** A title that speaks of a changed mark, in German or as the server words it for an English app. */
const isChangedGradeTitle = (title) => /änderung|aenderung|grade change/iu.test(String(title || ''))

/** The title of one notice for [count] grades, [changed] of them a changed mark: that one is not called new. */
export const groupedGradeTitle = (count, changed) => {
  if (!changed) return `${count} neue Noten`
  return changed === count ? `${count} Notenänderungen` : `${count} neue oder geänderte Noten`
}

export const hiddenGradeTitle = (change, course) => {
  const subject = course || 'einem Fach'
  const kind = isChangedGradeTitle(change?.title) ? 'Notenänderung' : 'Neue Note'
  return `${kind} in ${subject} – tippen zum Aufdecken`
}

export const hiddenGradeBody = (examTitle) => (examTitle && String(examTitle).trim()) || 'Tippen zum Aufdecken'

export const publicGradeChangeId = (id) => {
  const raw = String(id || '')
  if (!raw.startsWith('grade:')) return raw
  const entity = raw.split(':')[1]
  // Website-scraped grades all start with "web:". Their ids carry the course, date, topic and mark, so one hash of
  // the whole id keeps every hidden notice distinct without showing any of it.
  if (entity === 'web') return `grade:${createHash('sha256').update(raw).digest('hex').slice(0, 16)}:hidden`
  return entity ? `grade:${entity}:hidden` : 'grade:hidden'
}

export const redactGradeChange = (change) => {
  // A notice about a grade not released yet shows no mark and has nothing to reveal.
  if (!change || change.category !== 'grade' || isUnreleasedChange(change)) return change
  if (String(change.title || '').includes('Aufdecken')) return { ...change, id: publicGradeChangeId(change.id) }
  const parts = String(change.body || '').split(' · ').map((part) => part.trim()).filter(Boolean)
  const course = change.courseLabel || parts[0] || change.courseId || 'einem Fach'
  const exam = parts[1] && !/^gewicht/i.test(parts[1]) ? parts[1] : (change.examTitle || 'Note')
  return { ...change, id: publicGradeChangeId(change.id), title: hiddenGradeTitle(change, course), body: hiddenGradeBody(exam) }
}

export const prepareGradeNotifications = (changes, guessGrades) => {
  if (!guessGrades) return groupGradeChanges(changes)
  return (changes || []).map(redactGradeChange)
}

export const groupGradeChanges = (changes) => {
  const list = changes || []
  const probes = list.filter((change) => isNotificationProbe(change?.id))
  const ordinary = list.filter((change) => !isNotificationProbe(change?.id))
  // An unreleased-grade notice is no mark: it is never folded into "N neue Noten".
  const grades = ordinary.filter((change) => change.category === 'grade' && !isUnreleasedChange(change))
  if (grades.length <= 1) return list
  const rest = ordinary.filter((change) => change.category !== 'grade' || isUnreleasedChange(change))
  const ids = [...new Set(grades.flatMap((change) => change.targetIds || String(change.targetId || '').split(',').filter(Boolean)))]
  const courses = [...new Set(grades.map((change) => change.courseId).filter(Boolean))]
  const gradeKeys = [...new Set(grades.flatMap((change) => change.gradeKeys || []))]
  const changed = grades.filter((change) => isChangedGradeTitle(change.title)).length
  return [linkedChange(`grades:${ids.slice().sort().join(',')}`, 'grade', groupedGradeTitle(grades.length, changed), grades.map((change) => change.body).join('\n'), {
    target: 'grades',
    targetId: ids.join(','),
    courseId: courses.length === 1 ? courses[0] : '',
    targetIds: ids,
    gradeKeys,
  }), ...rest, ...probes]
}

export const routeNotify = (link, snapshot = {}) => {
  if (link.kind === 'settings') return { tab: 'Mehr', section: 'Einstellungen', found: true, highlightIds: [], hint: '' }
  if (link.kind === 'home') return { tab: 'Heute', section: 'Menu', found: true, highlightIds: [], hint: '' }
  if (link.kind === 'grade') {
    const found = (snapshot.grades || []).filter((grade) => link.ids.includes(gradeTargetId(grade)) || link.ids.includes(grade.id))
    const courses = [...new Set(found.map((grade) => courseKeyOf(grade)))]
    return {
      tab: 'Noten',
      section: 'Menu',
      courseId: courses.length === 1 ? courses[0] : link.courseId || '',
      highlightIds: found.length ? found.map(gradeTargetId) : link.ids,
      hint: found.length ? '' : 'Die Note ist nicht mehr im letzten Stand.',
      found: found.length > 0,
    }
  }
  if (link.kind === 'timetable') {
    const found = (snapshot.events || []).filter((event) => link.ids.includes(lessonTargetId(event)) || link.ids.includes(event.id))
    const notice = noticeLesson(link)
    const event = found[0] || (snapshot.events || []).find((candidate) => isLesson(candidate) && sameLessonSlot(candidate, notice))
    return {
      tab: 'Plan',
      section: 'Menu',
      highlightIds: event ? [lessonTargetId(event)] : link.ids,
      day: event ? eventDay(event) : link.date || '',
      hint: event ? '' : 'Die Lektion ist nicht mehr im letzten Stand.',
      found: Boolean(event),
    }
  }
  if (link.kind === 'exam') {
    const pool = [...(snapshot.exams || []), ...(snapshot.events || []).filter(isExamLike)]
    const found = pool.filter((event) => link.ids.includes(lessonTargetId(event)) || link.ids.includes(event.id))
    const event = found[0]
    return {
      tab: 'Mehr',
      section: 'Pruefungen',
      highlightIds: event ? [lessonTargetId(event)] : link.ids,
      day: event ? eventDay(event) : link.date || '',
      hint: event ? '' : 'Die Prüfung ist nicht mehr im letzten Stand.',
      found: Boolean(event),
    }
  }
  if (link.kind === 'deadline' || link.kind === 'absence') {
    const found = (snapshot.absences || []).filter((absence) => link.ids.includes(absenceTargetId(absence)) || link.ids.includes(absence.id))
    return {
      tab: 'Mehr',
      section: 'Absenzen',
      highlightIds: found.length ? found.map(absenceTargetId) : link.ids,
      hint: found.length ? '' : 'Die Absenz ist nicht mehr im letzten Stand.',
      found: found.length > 0,
    }
  }
  const messages = (snapshot.messages || []).filter((message) => link.ids.includes(messageTargetId(message)) || link.ids.includes(message.id))
  if (messages.length) return { tab: 'Mehr', section: 'Termine', highlightIds: messages.map(messageTargetId), found: true, hint: '' }
  const events = (snapshot.events || []).filter((event) => !isLesson(event) && (link.ids.includes(lessonTargetId(event)) || link.ids.includes(event.id)))
  return {
    tab: 'Mehr',
    section: 'Termine',
    highlightIds: events.length ? events.map(lessonTargetId) : link.ids,
    hint: events.length ? '' : 'Der Termin ist nicht mehr im letzten Stand.',
    found: events.length > 0,
  }
}

export const isSummaryGradeTitle = (title) => {
  const raw = String(title || '').trim()
  if (raw === 'Ø' || raw === 'ø') return true
  const folded = raw.toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  if (!folded) return false
  if (folded === 'o' || folded === 'avg' || folded === 'average') return true
  if (folded === 'durchschnitt' || folded === 'schnitt') return true
  if (folded === 'notendurchschnitt' || folded === 'notenschnitt') return true
  return folded.startsWith('aktueller durchschnitt')
}

export const isSummaryGrade = (grade) => isSummaryGradeTitle(grade?.title)

export const withoutSummaryGrades = (grades) => (grades || []).filter((grade) => !isSummaryGrade(grade))

const ALERT_PARENT = {
  'grade-new': 'grades',
  'grade-changed': 'grades',
  'lesson-cancelled': 'timetable',
  'lesson-changed': 'timetable',
  'exam-new': 'exams',
  'exam-moved': 'exams',
  'exam-cancelled': 'exams',
  'exam-room': 'exams',
  'exam-other': 'exams',
  'appointment-new': 'events',
  'message-new': 'events',
  'absence-new': 'absences',
  deadline: 'deadlines',
  'commute-delay': 'commute',
  'commute-cancelled': 'commute',
  'commute-lesson': 'commute',
}

const ALERT_FINE = {
  'grade-new': 'gradeNew',
  'grade-changed': 'gradeChanged',
  'lesson-cancelled': 'lessonCancelled',
  'lesson-changed': 'lessonChanged',
  'exam-new': 'examNew',
  'exam-moved': 'examMoved',
  'exam-cancelled': 'examCancelled',
  'exam-room': 'examRoom',
  'appointment-new': 'appointmentNew',
  'message-new': 'messageNew',
  'commute-delay': 'commuteDelay',
  'commute-cancelled': 'commuteCancelled',
  'commute-lesson': 'commuteLessonEnd',
}

/** Real school-alert kind. Blank for probes, tests, and categories this diff does not emit. */
export const notifyAlertKind = (change) => {
  const category = String(change?.category || '')
  const title = String(change?.title || '')
  if (category === 'grade') return isChangedGradeTitle(title) ? 'grade-changed' : 'grade-new'
  if (category === 'exam') {
    if (title === 'Neue Prüfung') return 'exam-new'
    if (title === 'Prüfung verschoben') return 'exam-moved'
    if (title === 'Prüfung fällt aus' || title === 'Prüfung entfällt') return 'exam-cancelled'
    if (title === 'Raum geändert') return 'exam-room'
    return 'exam-other'
  }
  if (category === 'timetable') {
    if (title === 'Lektion fällt aus' || title === 'Lektion entfernt') return 'lesson-cancelled'
    return 'lesson-changed'
  }
  if (category === 'event') return title === 'Neuer Termin' ? 'appointment-new' : 'message-new'
  if (category === 'absence') return 'absence-new'
  if (category === 'deadline') return 'deadline'
  if (category === 'commute') {
    if (title === 'Fällt aus' || title === 'Anschluss verpasst' || title === 'Verbindung fehlt') return 'commute-cancelled'
    if (title === 'Früher nach Hause' || title === 'Später zur Schule') return 'commute-lesson'
    return 'commute-delay'
  }
  return ''
}

/**
 * Fills an older stored settings object. A missing fine switch follows its
 * category. A missing master switch stays on. Hidden grades stay off.
 * An older server that ignores unknown keys never sees `enabled`.
 */
export const resolvedAlertSettings = (stored = {}) => {
  const source = stored && typeof stored === 'object' ? stored : {}
  const parent = (name) => source[name] !== false
  const grades = parent('grades')
  const timetable = parent('timetable')
  const exams = parent('exams')
  const events = parent('events')
  const fine = (name, fallback) => (typeof source[name] === 'boolean' ? source[name] : fallback)
  return {
    enabled: source.enabled !== false,
    grades,
    gradeNew: fine('gradeNew', grades),
    gradeChanged: fine('gradeChanged', grades),
    timetable,
    lessonCancelled: fine('lessonCancelled', timetable),
    lessonChanged: fine('lessonChanged', timetable),
    exams,
    examNew: fine('examNew', exams),
    examMoved: fine('examMoved', exams),
    examCancelled: fine('examCancelled', exams),
    examRoom: fine('examRoom', exams),
    absences: parent('absences'),
    events,
    appointmentNew: fine('appointmentNew', events),
    messageNew: fine('messageNew', events),
    deadlines: parent('deadlines'),
    commute: parent('commute'),
    commuteDelay: fine('commuteDelay', parent('commute')),
    commuteCancelled: fine('commuteCancelled', parent('commute')),
    commuteLessonEnd: fine('commuteLessonEnd', parent('commute')),
    guessGrades: source.guessGrades === true,
  }
}

/**
 * A missing fine flag follows the older category switch. `enabled: false` blocks
 * every school alert. Delivery probes stay visible because the user asked for them.
 */
export const alertAllowed = (settings = {}, change) => {
  if (isNotificationProbe(change?.id)) return true
  const kind = notifyAlertKind(change)
  // The master switch is "Schul-Updates"; commute alerts have their own parent switch.
  if (settings?.enabled === false && !String(kind).startsWith('commute-')) return false
  if (!kind) return true
  const parent = ALERT_PARENT[kind]
  if (parent && settings?.[parent] === false) return false
  const fine = ALERT_FINE[kind]
  if (fine && settings?.[fine] === false) return false
  return true
}

export const diffSnapshots = (previous, next, settings = {}, today = zurichToday(), now = today === zurichToday() ? new Date() : new Date(`${today}T00:00:00Z`)) => {
  if (!previous) return []
  // Master off: do not build rows. The caller still stores the snapshot.
  if (settings?.enabled === false) return []
  // A type hidden in schulNetz before or now (also the first read after it is shown again) is not news: its data
  // was kept, not read, and coming back is not a change. Kotlin mirror: diffSnapshots in SchulnetzDiff.kt.
  const hiddenNow = new Set([...cleanHiddenTypes(previous), ...cleanHiddenTypes(next)])
  // Only the student's own exams are news. A foreign exam that the filter now drops from the stored
  // list leaves silently, so both sides are filtered before they are compared.
  const lessonPool = [...(next.events || []), ...(previous.events || [])]
  previous = { ...previous, exams: ownExams(previous.exams, lessonPool).exams }
  next = { ...next, exams: ownExams(next.exams, lessonPool).exams }
  const freshWeeks = new Set([...introducedWeeks(previous, next), ...legacyBackfillWeeks(previous, next), ...lessonSeedWeeks(previous, next)])
  previous = { ...previous, grades: withoutSummaryGrades(previous.grades) }
  next = { ...next, grades: withoutSummaryGrades(next.grades) }
  const prefs = {
    grades: settings.grades !== false,
    timetable: settings.timetable !== false,
    exams: settings.exams !== false,
    absences: settings.absences !== false,
    events: settings.events !== false,
    deadlines: settings.deadlines !== false,
  }
  const changes = []
  if (prefs.grades) {
    diffGradeList(previous.grades || [], next.grades || [], changes)
    diffUnreleased(previous, next, changes)
  }
  if (prefs.timetable && !hiddenNow.has('0_stp')) {
    const lessonChanges = []
    const nextLessons = (next.events || []).filter(isLesson)
    diffAgenda(seedLessonMarks((previous.events || []).filter(isLesson), nextLessons, now), nextLessons, 'timetable', 'Stundenplan geändert', 'Lektion entfernt', lessonChanges, freshWeeks, next.exams || [])
    // So many lesson changes in one read is the timetable reloading, not news.
    if (lessonChanges.length <= TIMETABLE_BURST) changes.push(...lessonChanges)
  }
  if (prefs.exams) {
    // Exams also come from the timetable feed (1_pru, and 0_stp or 5_trm entries titled as a test), so while any type
    // is hidden a missing exam proves nothing.
    // An exam-like appointment that is still listed has not been cancelled.
    const stillListed = new Set((next.events || []).map((event) => event.id))
    diffExams([...(previous.exams || []), ...(previous.events || []).filter((event) => isExamLike(event) && !stillListed.has(event.id))], next.exams || [], changes, freshWeeks, !hiddenNow.size, !hiddenNow.has('1_pru'))
  }
  // The first read with the points parser gives the rows new ids: a baseline, not news.
  if (prefs.absences && !absenceSeedRead(previous, next)) {
    const before = new Set((previous.absences || []).map((item) => item.id))
    let tally = null
    for (const absence of next.absences || []) {
      if (before.has(absence.id)) continue
      tally ||= absenceTally(next)
      changes.push(linkedChange(`absence:${absence.id}`, 'absence', 'Neue Absenz', absenceNoticeBody(absence, tally), {
        targetId: absenceTargetId(absence),
        date: (absence.dateFrom || '').slice(0, 10),
      }))
    }
  }
  if (prefs.deadlines) changes.push(...excuseReminders(next.absences || [], today))
  if (prefs.events) {
    const beforeMessages = new Set((previous.messages || []).map((item) => item.id))
    const knownMessages = new Set((previous.messages || []).map(messageIdentity).filter(Boolean))
    for (const message of next.messages || []) {
      if (beforeMessages.has(message.id)) continue
      const identity = messageIdentity(message)
      if (identity && knownMessages.has(identity)) continue
      const title = cleanSchulnetzText(message.title) || 'Neue Mitteilung'
      const body = cleanSchulnetzText(message.body) || cleanSchulnetzText(message.title)
      if (!body) continue
      changes.push(linkedChange(`event:${message.id}`, 'event', title, body, { targetId: messageTargetId(message) }))
    }
    const beforeEvents = new Set((previous.events || []).map((item) => item.id))
    const knownEvents = [...(previous.events || []), ...(previous.exams || []), ...(next.exams || [])]
    // Only the range the previous appointment list already covered can hold news; later
    // appointments are the list reaching further. A large batch is the list growing too.
    const horizon = appointmentHorizon(previous)
    const appointments = (next.events || []).filter((event) => !freshWeeks.has(weekMondayKey(event.start)) && !isLesson(event) && !isExamLike(event) &&
      !beforeEvents.has(event.id) && !knownEvents.some((known) => sameSchoolSlot(event, known)) && eventBody(event) &&
      (!horizon || (eventDay(event) && eventDay(event) <= horizon)) &&
      // Appointments already over (the year read lists the past too) are neither news nor part of a burst.
      !changeIsOver({ category: 'event', date: eventDay(event), body: eventBody(event) }, now))
    // The first appointments from the timetable (termineFetchedAt) also hold entries the Terminliste never listed: a baseline.
    const termineSeed = Boolean(next.termineFetchedAt) && !previous.termineFetchedAt
    for (const event of termineSeed || appointments.length > APPOINTMENT_BURST ? [] : appointments) {
      const body = eventBody(event)
      changes.push(linkedChange(`event:${event.id}:${eventKey(event)}`, 'event', 'Neuer Termin', body, {
        targetId: lessonTargetId(event),
        courseId: event.courseId || eventLabel(event),
        date: eventDay(event),
      }))
    }
  }
  // A notice about a lesson, exam or appointment that has already ended is never sent.
  return deduped(changes).filter((change) => alertAllowed(settings, change) && !changeIsOver(change, now))
}

/** A change about a grade the school has not released yet (a `*` on the grades page). It is no mark. */
export const isUnreleasedChange = (change) => String(change?.id || '').startsWith('unreleased:')

export const cleanUnreleasedList = (value) => (Array.isArray(value) ? value : [])
  .filter((entry) => entry && typeof entry === 'object')
  .map((entry) => ({ courseId: cleanSchulnetzText(entry.courseId), course: cleanSchulnetzText(entry.course), title: cleanSchulnetzText(entry.title), date: cleanSchulnetzText(entry.date) }))
  .filter((entry) => entry.courseId || entry.course)

/** The grade list's unreleased stars of a snapshot, or null when the snapshot never carried the field (a baseline). */
export const unreleasedOf = (snapshot) => (Array.isArray(snapshot?.unreleasedGrades) ? cleanUnreleasedList(snapshot.unreleasedGrades) : null)

/**
 * A star that is new compared with the previous snapshot. A previous snapshot without the field (an update, an upload
 * or a copy from an older app) is the baseline. A star moving between the course (title '') and one of its exams is
 * not news; a further exam with its own star is. The id carries the number of the course's marks, so a star that
 * flaps is one notice, and after a release (the marks grow) the next star is news again.
 * Kotlin mirror: diffUnreleased (SchulnetzDiff.kt).
 */
const diffUnreleased = (previous, next, changes) => {
  const before = unreleasedOf(previous)
  const after = unreleasedOf(next)
  if (!before || !after) return
  const sameCourse = (left, right) => (left.courseId || left.course) === (right.courseId || right.course)
  const sameStar = (left, right) => sameCourse(left, right) && left.title === right.title && left.date === right.date
  const fresh = after.filter((entry) => !before.some((old) => sameStar(old, entry)))
  const gone = before.filter((old) => !after.some((entry) => sameStar(old, entry)))
  const moved = new Set()
  for (const entry of fresh) {
    // Course level to exam level, or back: the star is the same one.
    const twin = gone.find((old) => !moved.has(old) && sameCourse(old, entry) && Boolean(old.title) !== Boolean(entry.title))
    if (twin) { moved.add(twin); continue }
    const marks = (next.grades || []).filter((grade) => grade.mark != null && (grade.courseId || grade.course || grade.subject) === (entry.courseId || entry.course)).length
    const course = entry.course || entry.courseId
    changes.push(linkedChange(`unreleased:${entry.courseId || entry.course}:${entry.date}:${entry.title}:${marks}`, 'grade', 'Note eingetragen',
      `${entry.title ? `${course} · ${entry.title}` : course}: noch nicht freigegeben`, {
        target: 'grades', courseId: entry.courseId || entry.course, date: entry.date,
      }))
  }
}

/**
 * Same mark under a new row id, or the same mark after the course label
 * changes, is not a new grade. A different mark on the same row is.
 */
/**
 * The one matcher of old grade rows to new ones: row id first, then identical content, then the
 * loose key (no course) when that mark is unique on both sides. Each old row is used at most once.
 * The notification diff and the grade history both call this, so they always agree on what is
 * "the same grade". Returns, per grade of [next], the index into [previous] or null, plus the loose
 * key counts of [next] (the diff needs them for the notification keys).
 */
export const matchGradeLists = (previous, next) => {
  const consumed = new Set()
  const prevById = new Map(previous.map((grade, index) => [grade.id, index]))
  const prevByContent = new Map()
  const looseBuckets = new Map()
  previous.forEach((grade, index) => {
    const content = partKey(gradeContentParts(grade))
    const loose = partKey(gradeLooseParts(grade))
    if (!prevByContent.has(content)) prevByContent.set(content, [])
    prevByContent.get(content).push(index)
    if (!looseBuckets.has(loose)) looseBuckets.set(loose, [])
    looseBuckets.get(loose).push(index)
  })
  const nextLooseCounts = looseCounts(next)
  const matches = next.map((grade) => {
    const content = partKey(gradeContentParts(grade))
    const loose = partKey(gradeLooseParts(grade))
    let matchedIndex = null
    const idIndex = prevById.get(grade.id)
    if (idIndex != null && !consumed.has(idIndex)) matchedIndex = idIndex
    if (matchedIndex == null) {
      matchedIndex = (prevByContent.get(content) || []).find((index) => !consumed.has(index)) ?? null
    }
    if (matchedIndex == null && nextLooseCounts.get(loose) === 1) {
      const bucket = looseBuckets.get(loose) || []
      if (bucket.length === 1 && !consumed.has(bucket[0])) matchedIndex = bucket[0]
    }
    if (matchedIndex != null) consumed.add(matchedIndex)
    return matchedIndex
  })
  return { matches, nextLooseCounts }
}

/** True when a matched old and new row carry the same grade (the notification diff's "not news"). */
export const sameGradeContent = (matched, grade) =>
  partKey(gradeContentParts(matched)) === partKey(gradeContentParts(grade))
  || partKey(gradeLooseParts(matched)) === partKey(gradeLooseParts(grade))
  || gradeKey(matched) === gradeKey(grade)

/**
 * A website row has its mark in its id, so a changed mark arrives as one row gone and another one new. Of the rows
 * the matcher paired with nothing, an old and a new one are that grade when course, day and name agree and no other
 * such row fits either of them. Returns the positions in [next] of those rows. Only the wording of the notice
 * depends on it: ids and notification keys stay as they are.
 */
const remarkedRows = (previous, next, matches) => {
  const matched = new Set(matches)
  const rows = new Map()
  const add = (grade, side, value) => {
    const day = normalizeGradeDate(grade.date)
    const name = normalizeGradeText(grade.title)
    if (!day || !name) return
    const key = JSON.stringify([normalizeGradeText(courseKeyOf(grade)), day, name])
    if (!rows.has(key)) rows.set(key, { old: [], now: [] })
    rows.get(key)[side].push(value)
  }
  previous.forEach((grade, index) => { if (!matched.has(index)) add(grade, 'old', grade) })
  next.forEach((grade, position) => { if (matches[position] == null) add(grade, 'now', position) })
  const pairs = [...rows.values()].filter(({ old, now }) => old.length === 1 && now.length === 1 && old[0].mark != null)
  return new Set(pairs.map(({ now }) => now[0]))
}

const diffGradeList = (previous, next, changes) => {
  const { matches, nextLooseCounts } = matchGradeLists(previous, next)
  const remarked = remarkedRows(previous, next, matches)
  for (const [position, grade] of next.entries()) {
    const loose = partKey(gradeLooseParts(grade))
    const matchedIndex = matches[position]
    const matched = matchedIndex == null ? null : previous[matchedIndex]
    if (matched && sameGradeContent(matched, grade)) continue
    // A row still waiting for its mark is not news. Its mark arriving is a new grade.
    if (grade.mark == null) continue
    const key = gradeKey(grade)
    const course = grade.course || grade.subject || grade.courseId || 'Kurs'
    changes.push(linkedChange(`grade:${grade.id}:${key}`, 'grade', (matched && matched.mark != null) || remarked.has(position) ? 'Notenänderung' : 'Neue Note', `${course} · ${grade.title || 'Note'} · ${formatMark(grade.mark)} · Gewicht ${formatMark(grade.weight)}`, {
      targetId: gradeTargetId(grade),
      courseId: courseKeyOf(grade),
      date: grade.date || '',
      gradeKeys: gradeNotifyKeys(grade, nextLooseCounts.get(loose) === 1),
    }))
  }
}

/** A mark the first read with marks finds on a lesson up to this far ahead is still news. */
export const LESSON_MARK_NEWS_MS = 14 * 24 * 60 * 60 * 1000

/**
 * Lessons read before [lessonMarker] existed carry no `marker` field, so they cannot say whether they
 * were already cancelled. For those, the first read with marks is the baseline: its cancellation and
 * substitute count as known, except for lessons still to come within [LESSON_MARK_NEWS_MS], which
 * nobody has been told about yet. So the first read does not announce a semester of past changes.
 */
export const seedLessonMarks = (previous, next, now = new Date()) => {
  const at = now instanceof Date ? now.getTime() : Date.parse(now)
  const marked = next.filter((event) => Object.hasOwn(event, 'marker'))
  if (!marked.length) return previous
  const weekId = (event) => `${event.id}|${weekMondayKey(event.start) || ''}`
  const byWeekId = new Map(marked.map((event) => [weekId(event), event]))
  return previous.map((event) => {
    if (Object.hasOwn(event, 'marker')) return event
    const fresh = byWeekId.get(weekId(event)) || marked.find((candidate) => sameLessonSlot(event, candidate))
    if (!fresh) return event
    const start = schoolStamp(fresh.start)
    const end = schoolStamp(fresh.end || fresh.start)
    const upcoming = Number.isFinite(start) && Number.isFinite(end) && end > at && start - at <= LESSON_MARK_NEWS_MS
    if (upcoming) return { ...event, marker: '' }
    return { ...event, status: fresh.status, marker: fresh.marker, substitute: fresh.substitute || '' }
  })
}

/**
 * An id the scheduler itself keeps (identity: `<n>_rv_-<n>`, `pru<n>`, `trm<n>`), as opposed to a position in one
 * answer (positionalScheduleId) or a made-up fallback. Stored data, older apps and uploads still hold positions.
 */
const stableScheduleId = (event) => {
  const id = cleanSchulnetzText(event?.id || '')
  return Boolean(id) && !positionalScheduleId(event) && !id.startsWith('sched:')
}

/** [sameLessonSlot] without the room: a position id becoming an identity can come with a real room change. */
const sameLessonSlotAnyRoom = (left, right) => {
  const day = eventDayKey(left?.start)
  if (!day || day !== eventDayKey(right?.start)) return false
  const leftKeys = courseKeys(left)
  const rightKeys = courseKeys(right)
  if (![...leftKeys].some((key) => rightKeys.has(key))) return false
  const clock = realClock(left?.start)
  return Boolean(clock) && clock === realClock(right?.start)
}

const diffAgenda = (previous, next, category, created, removed, changes, skipWeeks = new Set(), spareAgainst = []) => {
  // Schulnetz reuses a lesson id across weeks, so an id only names the same lesson within a week.
  const weekId = (event) => `${event.id}|${weekMondayKey(event.start) || ''}`
  const before = new Map(previous.map((event) => [weekId(event), event]))
  const after = new Set(next.map(weekId))
  const lessons = category === 'timetable'
  // A scheduler identity names a lesson in every week: moved to another day or week it is one change, not a
  // removal plus a new lesson.
  const stableBefore = new Map()
  if (lessons) {
    for (const event of previous) if (stableScheduleId(event)) stableBefore.set(event.id, stableBefore.has(event.id) ? null : event)
  }
  const stableAfter = new Set(lessons ? next.filter(stableScheduleId).map((event) => event.id) : [])
  const paired = new Set()
  for (const event of next) {
    const old = before.get(weekId(event))
    // Only a lesson that left its old place (its old week no longer lists it): a reused id stays a new lesson.
    let mover = !old && lessons && stableScheduleId(event) ? stableBefore.get(event.id) || null : null
    if (mover && (after.has(weekId(mover)) || paired.has(mover))) mover = null
    if (mover) paired.add(mover)
    if (!old && !mover && skipWeeks.has(weekMondayKey(event.start))) continue
    let slotTwin = !old && !mover && lessons ? previous.find((candidate) => sameLessonSlot(event, candidate)) : null
    if (slotTwin && paired.has(slotTwin)) slotTwin = null
    // The first read with identities: the stored position ids become identities. Same course and clock on the
    // same day is the same lesson, also when its room changed in that very read (one change, not two).
    if (!old && !mover && !slotTwin && lessons && stableScheduleId(event)) {
      const loose = previous.filter((candidate) => positionalScheduleId(candidate) && !paired.has(candidate) && sameLessonSlotAnyRoom(event, candidate))
      if (loose.length === 1) slotTwin = loose[0]
    }
    if (slotTwin) paired.add(slotTwin)
    const prior = old || mover || slotTwin
    if (prior && lessons && !lessonContentChanged(prior, event) && !(mover && eventDayKey(mover.start) !== eventDayKey(event.start))) continue
    const key = eventKey(event)
    if (old && eventKey(old) === key) continue
    let title
    if (!prior) title = category === 'exam' ? 'Neue Prüfung' : created
    else if (isCancelled(event) && !isCancelled(prior)) title = category === 'exam' ? 'Prüfung fällt aus' : 'Lektion fällt aus'
    else if ((event.teachers || []).join() !== (prior.teachers || []).join() || (isSubstitution(event) && !isSubstitution(prior))) title = 'Vertretung'
    else if (event.room !== prior.room && (event.start !== prior.start || event.end !== prior.end)) title = category === 'exam' ? 'Prüfung geändert' : 'Stundenplan geändert'
    else if (event.room !== prior.room) title = 'Raum geändert'
    else if (event.start !== prior.start || event.end !== prior.end) title = 'Zeit geändert'
    else title = category === 'exam' ? 'Prüfung geändert' : 'Stundenplan geändert'
    const body = eventBody(event)
    if (!body) continue
    changes.push(linkedChange(`${category}:${event.id}:${key}`, category, title, body, {
      targetId: lessonTargetId(event),
      courseId: event.courseId || eventLabel(event),
      date: eventDay(event),
    }))
  }
  for (const event of previous) {
    if (after.has(weekId(event))) continue
    if (paired.has(event)) continue
    if (lessons && stableScheduleId(event) && stableAfter.has(event.id)) continue
    if (skipWeeks.has(weekMondayKey(event.start))) continue
    if (spareAgainst.some((candidate) => sameSchoolSlot(event, candidate))) continue
    if (lessons && next.some((candidate) => sameLessonSlot(event, candidate))) continue
    const body = eventBody(event)
    if (!body) continue
    changes.push(linkedChange(`${category}:${event.id}:removed`, category, removed, body, {
      targetId: lessonTargetId(event),
      courseId: event.courseId || eventLabel(event),
      date: eventDay(event),
    }))
  }
}

// Marks are scaled to hundredths and weights to thousandths so the average is one exact integer division:
// a true tie such as 3.75 is then the exact double 3.75, not 3.7499999999999996. Inputs with more decimals
// fall back to the plain floating-point sum. Keep identical to GradeMath.kt and fanotes/src/lib/schulnetz/grades.ts.
const scaledInt = (value, scale) => {
  const scaled = Math.round(value * scale)
  return Math.abs(value * scale - scaled) < 1e-6 ? scaled : null
}

export const weightedAverage = (marks) => {
  const usable = marks.filter((mark) => mark.weight > 0 && Number.isFinite(mark.mark))
  const weight = usable.reduce((sum, mark) => sum + mark.weight, 0)
  if (weight <= 0) return null
  let num = 0
  let den = 0
  for (const mark of usable) {
    const m = scaledInt(mark.mark, 100)
    const w = scaledInt(mark.weight, 1000)
    if (m == null || w == null) { num = NaN; break }
    num += m * w
    den += w
  }
  if (Number.isSafeInteger(num) && Number.isSafeInteger(den * 100) && den > 0) return num / (den * 100)
  return usable.reduce((sum, mark) => sum + mark.mark * mark.weight, 0) / weight
}

export const pluspunkte = (marks) => marks
  .filter((mark) => mark.weight > 0 && Number.isFinite(mark.mark))
  .reduce((sum, mark) => sum + (mark.mark - PASS) * mark.weight, 0)

/** Aargau gymnasium promotion: round the course average to 0.5, then Note−4 or twice below 4. */
export const roundToHalf = (value) => {
  if (!Number.isFinite(value)) return value
  // Snap float noise (x.2499999999) to 1e-9 first so exact ties always round up.
  return Math.round(Math.round(value * 2 * 1e9) / 1e9) / 2
}

export const isSportCourse = (name) => {
  const blob = String(name || '').trim().toLowerCase()
  if (blob.includes('turnen')) return true
  return blob.split(/[\s_/()+\-]+/u).some((token) => token === 'sport' || token.startsWith('sport'))
}

export const promotionPoints = (zeugnis) => {
  if (!Number.isFinite(zeugnis)) return null
  return zeugnis + 1e-9 >= PASS ? zeugnis - PASS : -2 * (PASS - zeugnis)
}

export const wunschnote = (current, target, nextWeight) => {
  if (!Number.isFinite(target) || target < 1 || target > 6) return { achievable: false, alreadyMet: false, needed: null }
  if (!Number.isFinite(nextWeight) || nextWeight <= 0) return { achievable: false, alreadyMet: false, needed: null }
  const usable = current.filter((mark) => mark.weight > 0 && Number.isFinite(mark.mark))
  const weight = usable.reduce((sum, mark) => sum + mark.weight, 0)
  const sum = usable.reduce((total, mark) => total + mark.mark * mark.weight, 0)
  const needed = (target * (weight + nextWeight) - sum) / nextWeight
  if (!Number.isFinite(needed)) return { achievable: false, alreadyMet: false, needed: null }
  if (needed > 6) return { achievable: false, alreadyMet: false, needed }
  if (needed <= 1) return { achievable: true, alreadyMet: true, needed: 1 }
  return { achievable: true, alreadyMet: false, needed, neededHalf: Math.ceil(needed * 2 - 1e-9) / 2 }
}

/** A query or body that names schulNetz's Agenda type toggle (eventtype=…), also percent-encoded. */
export const mentionsEventType = (value) => {
  const blob = String(value || '').toLowerCase()
  if (blob.includes('eventtype')) return true
  try { return decodeURIComponent(blob).includes('eventtype') } catch { return blob.replace(/%[0-9a-f]{2}/gu, (hex) => String.fromCharCode(parseInt(hex.slice(1), 16))).includes('eventtype') }
}

const blocked = (value) => {
  if (!value) return false
  const blob = value.toLowerCase()
  // A GET of an Agenda type link (eventtype=…) flips a stored preference. Only agendaToggleAllowed may send one.
  if (mentionsEventType(blob)) return true
  if (blob.includes('eschool') || blob.includes('e-school') || blob.includes('e_school')) return true
  if (blob.includes('notifications/token') || blob.includes('isalreadyconfirmed')) return true
  if (blob.includes('bestaetigen') || blob.includes('best%c3%a4tigen') || blob.includes('bestätigen')) return true
  if (blob.includes('action=confirm') || blob.includes('action=global_logout')) return true
  if (blob.includes('gradeconfirm') || blob.includes('/enroll')) return true
  return BLOCKED_PAGES.some((pageId) => blob.includes(`pageid=${pageId}`))
}

const EXACT_SCHOOL_HOSTS = new Set(['www.schulnetz-ag.ch', 'schulnetz-ag.ch', 'schulnetz.web.app'])
const SCHOOL_HOST_SUFFIXES = ['.schulnetz-ag.ch', '.schulnetz.ch', '.schulnetz.com']
const MICROSOFT_LOGIN_HOSTS = new Set([
  'login.microsoftonline.com',
  'login.microsoft.com',
  'login.live.com',
  'login.windows.net',
])
const MICROSOFT_LOGIN_SUFFIXES = ['.login.microsoftonline.com', '.msidentity.com', '.msauth.net', '.msftauth.net']

export const ipLiteral = (host) => isIP(String(host || '').replace(/^\[|\]$/u, '')) !== 0

export const schoolHostAllowed = (host) => {
  const name = String(host || '').toLowerCase().replace(/\.$/u, '')
  if (!name || ipLiteral(name)) return false
  if (EXACT_SCHOOL_HOSTS.has(name)) return true
  return SCHOOL_HOST_SUFFIXES.some((suffix) => name.endsWith(suffix) && name.length > suffix.length)
}

export const microsoftLoginHost = (host) => {
  const name = String(host || '').toLowerCase().replace(/\.$/u, '')
  if (!name || ipLiteral(name)) return false
  if (MICROSOFT_LOGIN_HOSTS.has(name)) return true
  return MICROSOFT_LOGIN_SUFFIXES.some((suffix) => name.endsWith(suffix) && name.length > suffix.length)
}

/** HTTPS school or Microsoft login host. IP literals, including loopback, are rejected. */
export const redirectTargetAllowed = (url) => {
  let parsed
  try { parsed = new URL(String(url || '')) } catch { return false }
  if (parsed.protocol !== 'https:') return false
  if (ipLiteral(parsed.hostname)) return false
  return schoolHostAllowed(parsed.hostname) || microsoftLoginHost(parsed.hostname)
}

export const schulnetzCallAllowed = (method, url, body = '') => {
  const verb = String(method || '').toUpperCase()
  if (!['GET', 'HEAD', 'POST'].includes(verb)) return false
  let parsed
  try { parsed = new URL(url) } catch { return false }
  if (parsed.protocol !== 'https:') return false
  if (ipLiteral(parsed.hostname)) return false
  const host = parsed.hostname.toLowerCase()
  if (!schoolHostAllowed(host)) return false
  const path = parsed.pathname.toLowerCase()
  const query = parsed.search.replace(/^\?/, '').toLowerCase()
  if (blocked(`${path}?${query}`) || blocked(String(body || '').toLowerCase())) return false
  if (path.endsWith('/authorize.php')) return false
  // The server decodes parameter names before it reads them: "act%69on=confirm" is an action, and when a name
  // repeats, PHP keeps the last value while the checks below read the first.
  const params = new URLSearchParams(query)
  if ([...params.keys()].some((key) => key.trim().toLowerCase() === 'action')) return false
  if ([...params.keys()].some((key) => key.trim().toLowerCase() === 'eventtype')) return false
  if (params.getAll('pageid').length > 1) return false
  if (verb === 'POST') return tokenPostAllowed(path, body)
  if (path.endsWith('/token.php') || path.endsWith('/loginto.php')) return !query.includes('action=')
  const restIndex = path.indexOf('/rest/v1/')
  if (restIndex >= 0) return REST_GET.has(path.slice(restIndex).replace(/\/+$/, ''))
  if (path.endsWith('/index.php')) {
    if (query.includes('action=')) return false
    const pageId = params.get('pageid') || ''
    if (!READ_PAGES.has(pageId)) return false
    // The iCal download is the student view only (sicht=s), the way the timetable page links it.
    if (pageId === '22250' && params.get('sicht') !== 's') return false
    return [...params.keys()].every((key) => READ_PARAMS.has(key) || (pageId === '22250' && key === 'sicht'))
  }
  if (path.endsWith('/scheduler_processor.php')) {
    return !query.includes('action=') && (query.includes('pageid=22202') || query.includes('pageid=21312') || query.includes('ansicht=schueleransicht') || query.includes('ansicht=klassenuebersicht'))
  }
  if (verb === 'GET' && path.endsWith('.ics') && !query.includes('action=')) return true
  return false
}

const tokenPostAllowed = (path, body) => {
  if (!path.endsWith('/token.php')) return false
  const form = String(body || '').toLowerCase()
  if (form.includes('passwort') || form.includes('loginhash') || form.includes('eschool')) return false
  const params = new URLSearchParams(form)
  const grant = params.get('grant_type')
  return grant === 'authorization_code' || grant === 'refresh_token'
}

export const normalizeSchoolBase = (baseUrl) => {
  let parsed
  try { parsed = new URL(String(baseUrl || '').trim()) } catch { return null }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
  const host = parsed.hostname.toLowerCase()
  if (!/^[a-z0-9.-]+$/.test(host) || !schoolHostAllowed(host)) return null
  return `https://${host}${parsed.pathname.replace(/\/+$/, '')}`
}

const cookieHeaderNames = (header) => String(header || '').split(';').map((part) => part.trim().split('=')[0]).filter(Boolean)

export const redactSecrets = (value) => String(value ?? '')
  .replace(/(Cookie\s*:\s*)([^\r\n]+)/gi, (_, prefix, header) => `${prefix}names=${cookieHeaderNames(header).join(',')}`)
  .replace(/([?&#\s]|^)(code_verifier|code|flowToken|access_token|refresh_token|id_token|client_secret|sFT|canary|buid|fpc|esctx)=([^&\s#"'<>]+)/gi, '$1$2=[redacted]')
  .replace(/"(flowToken|access_token|refresh_token|id_token|client_secret|code|sFT|canary|buid|fpc|esctx)"\s*:\s*"[^"]*"/gi, '"$1":"[redacted]"')
  .replace(/\b(PHPSESSID|ESTSAUTH[A-Z0-9]*|SignInStateCookie|esctx|buid|fpc|x-ms-RefreshTokenCredential)=([^;\s,]+)/gi, '$1=[redacted]')
  .replace(/([?&#\s]|^)(transid|id)=([^&\s#"'<>]+)/gi, '$1$2=[redacted]')
  .replace(/(Authorization\s*:\s*)\S+/gi, '$1[redacted]')
  .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')

export const usesWebsiteSession = (baseUrl) => {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    return schoolHostAllowed(host) && (host === 'schulnetz-ag.ch' || host.endsWith('.schulnetz-ag.ch'))
  } catch {
    return false
  }
}

export const FETCH_TIMEOUT_MS = 20_000
export const TRANSIENT_HTTP = new Set([429, 500, 502, 503, 504])

/** Jittered wait before retry n (0 is the first retry). A full second at most. */
export const retryBackoffMs = (attempt, random = Math.random) => {
  const cap = Math.min(1_000, 200 * 2 ** Math.max(0, attempt))
  return Math.round(cap * (0.5 + random() * 0.5))
}

const MAINTENANCE_TEXT = ['wartungsarbeiten', 'wegen wartung', 'maintenance mode', 'temporarily unavailable']

export const maintenancePage = (html) => {
  const lower = String(html || '').toLowerCase()
  return MAINTENANCE_TEXT.some((phrase) => lower.includes(phrase))
}

const IP_REJECTED_TEXT = [
  'ihre ip-adresse wurde vom system zurückgewiesen',
  'ihre ip-adresse wurde vom system zurueckgewiesen',
]
const INACTIVITY_TEXT = [
  'inaktivitätslimit überschritten',
  'inaktivitaetslimit ueberschritten',
]

const schoolHost = (host) => schoolHostAllowed(host)

/**
 * What each loginto.php?mode=N means, from the messages a real schulNetz 5.14.1 shows (the mode is in the final URL,
 * e.g. loginto.php?&mode=6&lang=de, and the sentence in the page):
 * - 1 "Der Zugriff wurde verweigert", 6 "keine Berechtigung zum Anzeigen dieser Seite" (both "Ihre Aktion wurde
 *   aufgezeichnet"): forbidden. The school logs it and signs the session out; the page is not asked for again.
 * - 5 "Inaktivitätslimit überschritten": inactivity, renewed silently.
 * - 7 IP address, 8 browser id, 9 second factor, 15 certificate "vom System zurückgewiesen": the school refused this
 *   client (ip for 7, rejected for the rest).
 * - 17 / "Login nicht erfolgreich": the OAuth handshake failed.
 * - 2 "Sie wurden abgemeldet", 4 "kann die vorgängig aufgerufene Seite nicht identifizieren" (a transid it did not
 *   accept), 14 "Login-Timeout", 20 "Sitzung wurde geschlossen", 0/3/10/11/12/13/99 (plain login page): the session
 *   ended. A fresh one is opened silently.
 */
const LOGIN_MODES = new Map([['1', 'forbidden'], ['6', 'forbidden'], ['5', 'inactivity'], ['7', 'ip'], ['8', 'rejected'], ['9', 'rejected'], ['15', 'rejected'], ['17', 'oauth']])
/** The login page's own sentence when the final URL is not known. Most specific first ("Sie wurden abgemeldet" ends several). */
const LOGIN_TEXT = [
  ['der zugriff wurde verweigert', 'forbidden', '1'],
  ['keine berechtigung zum anzeigen dieser seite', 'forbidden', '6'],
  ['ihre browser id wurde vom system zurückgewiesen', 'rejected', '8'],
  ['ihr 2. faktor wurde vom system zurückgewiesen', 'rejected', '9'],
  ['kein zertifikat oder haben ein ungültiges zertifikat', 'rejected', '15'],
  ['vorgängig aufgerufene seite nicht identifizieren', 'login', '4'],
  ['login-timeout festgestellt', 'login', '14'],
  ['grafisches bestätigungsfeld falsch eingegeben', 'login', '11'],
  ['sitzung wurde geschlossen', 'login', '20'],
  ['sie wurden abgemeldet', 'login', '2'],
]

/** Session problems a fresh session can repair at once. forbidden is never repaired by one; see SESSION_DOUBTFUL. */
export const SESSION_LOST = new Set(['login', 'inactivity', 'ip', 'rejected', 'microsoft', 'oauth'])
/**
 * A failed page or a maintenance answer may be the school's outage or a session it no longer serves. The first one
 * keeps the session, the second in a row opens a fresh one in the same poll. Grade checks come at most 3.94 min
 * apart and never back off, so a stuck session costs at most two of them: inside the 10-minute grade promise.
 */
export const SESSION_DOUBTFUL = new Set(['read-failed', 'maintenance'])
export const SESSION_DOUBT_LIMIT = 2
/** Sign-ins that only met outages (5xx, maintenance) for this long are treated as a lost sign-in: the user is asked once. */
export const SIGN_IN_OUTAGE_MS = 24 * 60 * 60 * 1000

/**
 * The session problem of a page and why: `{ problem, mode, rule }`. problem is '' for a normal page, else microsoft,
 * ip, maintenance, inactivity, oauth, forbidden, rejected or login. mode is the loginto.php mode ('' when unknown).
 * Final URL, a missing page id, or the exact login-page sentence. Menu logout links are not a signal.
 */
export const sessionDetail = (url, html) => {
  const text = String(html || '')
  let parsed = null
  try { parsed = new URL(String(url || 'https://invalid.local')) } catch { parsed = null }
  const host = parsed?.hostname?.toLowerCase() || ''
  const found = (problem, rule, mode = '') => ({ problem, mode, rule })
  if (microsoftLoginHost(host)) return found('microsoft', 'microsoft-host')
  if (text.includes('ConvergedSignIn')) return found('microsoft', 'converged-sign-in')
  if (text.includes('AADSTS50058')) return found('microsoft', 'aadsts50058')
  if (/"sErrorCode"\s*:\s*"50058"/.test(text) || /sErrorCode\\?"?\s*:\s*\\?"?50058/.test(text)) return found('microsoft', 'serrorcode-50058')
  if (text.includes('stsErrorCode') && text.includes('50058')) return found('microsoft', 'stserrorcode-50058')
  const lower = text.toLowerCase()
  const path = (parsed?.pathname || '').toLowerCase()
  const loginPath = path.includes('loginto.php')
  const mode = loginPath ? (parsed?.searchParams.get('mode') || '').trim() : ''
  if (IP_REJECTED_TEXT.some((phrase) => lower.includes(phrase))) return found('ip', 'ip-reject-message', mode || '7')
  // A login page that only announces maintenance works: it is judged as the login page below.
  const loginForm = loginPath || /<form\b[^>]*\bname=["']?standardformular/iu.test(text)
  if (maintenancePage(text) && !loginForm && !/pageid=\d+/iu.test(`${parsed?.search || ''} ${text}`)) return found('maintenance', 'maintenance')
  if (INACTIVITY_TEXT.some((phrase) => lower.includes(phrase))) return found('inactivity', 'inactivity-message', mode || '5')
  if (loginPath && LOGIN_MODES.has(mode)) return found(LOGIN_MODES.get(mode), `url-mode-${mode}`, mode)
  if (loginPath && lower.includes('login nicht erfolgreich')) return found('oauth', 'login-nicht-erfolgreich', mode)
  const body = text.replace(/&amp;/g, '&')
  const htmlPage = /<html|<body|<main/i.test(text)
  const noPageId = !/(?:^|[?&])pageid=\d+/i.test(parsed?.search || '') && !/pageid=\d+/i.test(body)
  // The sentence only counts on the login page itself (no page id anywhere), never inside a message on a real page.
  if (loginPath || (htmlPage && noPageId)) {
    const sentence = LOGIN_TEXT.find(([phrase]) => lower.includes(phrase))
    if (sentence) return found(sentence[1], `message-mode-${sentence[2]}`, mode || sentence[2])
  }
  if (loginPath) return found('login', mode ? `url-mode-${mode.replace(/[^0-9]/gu, '').slice(0, 3) || 'x'}` : 'url-loginto', mode.replace(/[^0-9]/gu, '').slice(0, 3))
  if (parsed && schoolHost(host) && noPageId && htmlPage) return found('login', 'missing-page-id')
  return found('', 'ok')
}

/** Final URL, a missing page id, or the exact login-page sentence (see sessionDetail). */
export const sessionProblem = (url, html) => sessionDetail(url, html).problem

/** Why a web read failed, for the log: the problem, the loginto mode and the page id. Tokens only, never page text. */
export const readFailure = (scraped) => {
  const token = (value, pattern) => (pattern.test(String(value || '')) ? String(value) : '')
  const problem = token(scraped?.problem, /^[a-z-]{1,20}$/u) || 'unbekannt'
  const mode = token(scraped?.problemMode, /^\d{1,3}$/u)
  const page = token(scraped?.problemPage, /^(?:\d{1,6}|scheduler)$/u)
  return `${problem}${mode ? ` mode=${mode}` : ''}${page ? ` seite=${page}` : ''}`
}

/** How long a page schulNetz refused (loginto mode 1/6) is left out of the reads. */
export const FORBIDDEN_PAGE_MS = 24 * 60 * 60 * 1000
/**
 * The start page (a sign-in lands on it) and the grades page carry the 10-minute grade promise, so one refusal never
 * leaves them out: it only drops the session. Refused again on the fresh one, they pause for an hour.
 */
export const GRADE_PAGES = new Set(['1', '21311'])
export const GRADE_PAGE_PAUSE_MS = 60 * 60 * 1000
export const GRADE_PAGE_REFUSALS = 2
const forbiddenPauseMs = (page) => (GRADE_PAGES.has(page) ? GRADE_PAGE_PAUSE_MS : FORBIDDEN_PAGE_MS)

/** The refused pages ({ pageid: ISO time }) that are still left out at [nowMs]. Anything malformed is dropped. */
export const forbiddenPagesKept = (stored, nowMs) => {
  const kept = {}
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return kept
  for (const [page, at] of Object.entries(stored)) {
    const time = Date.parse(String(at || ''))
    if (/^\d{1,6}$/u.test(page) && Number.isFinite(time) && nowMs - time < forbiddenPauseMs(page) && time <= nowMs + 60_000) kept[page] = String(at)
  }
  return kept
}

export const forbiddenPagesNow = (stored, nowMs) => Object.keys(forbiddenPagesKept(stored, nowMs))

/** Refusals in a row per grade page ({ page: count }), without the pages a read opened ([pagesRead]). */
export const pageRefusalsKept = (stored, pagesRead = []) => Object.fromEntries(Object.entries(stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {})
  .filter(([page, count]) => GRADE_PAGES.has(page) && Number.isInteger(count) && count > 0 && !pagesRead.includes(page)))

/**
 * schulNetz refused [page]: the pages left out from now on and the refusals in a row. A grade page is left out from
 * its second refusal on, and again after each pause that ends with another one; every other page at once.
 * Kotlin mirror: pageRefused (ReadGuard.kt).
 */
export const pageRefused = ({ forbiddenPages, pageRefusals } = {}, page, nowMs) => {
  const kept = forbiddenPagesKept(forbiddenPages, nowMs)
  const counts = pageRefusalsKept(pageRefusals)
  if (!/^\d{1,6}$/u.test(String(page))) return { forbiddenPages: kept, pageRefusals: counts, pauseMs: 0 }
  if (GRADE_PAGES.has(page)) counts[page] = Math.min(99, (counts[page] || 0) + 1)
  const pauseMs = GRADE_PAGES.has(page) && counts[page] < GRADE_PAGE_REFUSALS ? 0 : forbiddenPauseMs(page)
  if (pauseMs) kept[page] = new Date(nowMs).toISOString()
  return { forbiddenPages: kept, pageRefusals: counts, pauseMs }
}

/** The iCal shape is captured at most this often (a full download of the timetable, about 300 KB). */
export const ICAL_SHAPE_MS = 7 * 24 * 60 * 60 * 1000

export const icalShapeDue = (lastAt, nowMs) => {
  const last = Date.parse(String(lastAt || ''))
  return !Number.isFinite(last) || nowMs < last || nowMs - last >= ICAL_SHAPE_MS
}

export const microsoftLoginRequired = (url, html) => sessionProblem(url, html) === 'microsoft'

export const stripPhpSession = (cookieHeader) => String(cookieHeader || '')
  .split(';')
  .map((part) => part.trim())
  .filter((part) => part && !/^PHPSESSID=/i.test(part))
  .join('; ')

// Schulnetz pads cells with a non-breaking space; the entity is not a mark.
const clean = (value) => htmlText(value || '')

/** Read own table rows/cells only; descendant exam tables never supply a course label. */
const gradeTables = (html) => {
  const tables = []
  const stack = []
  // Schulnetz puts an info icon and a hidden .mdl-tooltip (with more numbers) after some marks.
  // Its text is not part of the cell; the mark is the cell's own text.
  let tooltipDepth = 0
  let boldDepth = 0
  for (const token of String(html || '').matchAll(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<[^>]+>|[^<]+/gi)) {
    const part = token[0]
    const div = /^<(\/)?div\b/i.exec(part)
    if (tooltipDepth > 0) {
      if (div) tooltipDepth += div[1] ? -1 : 1
      continue
    }
    if (div && !div[1] && /\bclass\s*=\s*["'][^"']*\bmdl-tooltip\b/i.test(part)) {
      tooltipDepth = 1
      continue
    }
    const tag = /^<(\/)?(table|tr|td|th)\b/i.exec(part)
    if (tag) {
      const close = Boolean(tag[1])
      const name = tag[2].toLowerCase()
      if (name === 'table') {
        if (close) stack.pop()
        else {
          const table = { rows: [], row: null, cell: null }
          if (stack.length && stack.at(-1).row) stack.at(-1).row.nested.push(table)
          tables.push(table)
          stack.push(table)
        }
      } else if (stack.length) {
        const table = stack.at(-1)
        if (name === 'tr') {
          table.cell = null
          boldDepth = 0
          table.row = close ? null : { cells: [], nested: [] }
          if (table.row) table.rows.push(table.row)
        } else if (close) {
          table.cell = null
          boldDepth = 0
        } else if (table.row) {
          boldDepth = 0
          table.cell = { text: '', bold: '', header: name === 'th' }
          table.row.cells.push(table.cell)
        }
      }
    } else if (stack.length && stack.at(-1).cell) {
      const emphasis = /^<(\/)?(?:b|strong)\b/i.exec(part)
      if (emphasis) boldDepth = Math.max(0, boldDepth + (emphasis[1] ? -1 : 1))
      else if (!part.startsWith('<')) {
        const cell = stack.at(-1).cell
        cell.text += part + ' '
        if (boldDepth > 0) cell.bold += part + ' '
      }
    }
  }
  return tables
}

// A grade the school has not released yet is marked with `*` in the cell. The star is never part of a
// mark, weight, title, date, course or id: derived values read the cell without it.
const STAR = /\*/u
const withoutStar = (value) => String(value ?? '').replace(/(?:^|\s)\*+(?=\s|$)|(?<=\S)\*+(?=\s|$)|^\*+(?=\S)/gu, ' ').replace(/\s+/gu, ' ').trim()
const LEGEND_TEXT = /markierung[\s\S]*nicht\s+freigegeben/iu
const starIn = (cells) => cells.some((cell) => STAR.test(cell) && !LEGEND_TEXT.test(cell))

/**
 * The grades page as { grades, unreleased }. [unreleased] has one entry per star in a table cell of a
 * course's own row or its detail rows (tooltips, scripts, the legend and everything outside the grades
 * table are never looked at): an exam row with a star gives that exam, a star elsewhere in the course gives
 * one course entry, and only when no exam of the course has its own star.
 */
export const readGradesPage = (html) => {
  if (sessionProblem('', html)) return { grades: [], unreleased: [] }
  const grades = []
  const unreleased = []
  const seenIds = new Map()
  const tokenPattern = /^[A-Za-zÄÖÜäöü0-9 ()]+-[A-Za-z0-9]+-[A-Za-zÄÖÜäöü0-9]+/u
  const tables = gradeTables(html)
  const expected = tables.flatMap((table) => table.rows).filter((row) => {
    const values = row.cells.map((cell) => withoutStar(clean(cell.text)))
    if (values[0] === '') values.shift()
    // A blank Thema does not make a row a non-grade: a dated row with a mark is read with title ''.
    return /^\d{2}\.\d{2}\.\d{4}$/u.test(values[0] || '') && !isSummaryGradeTitle(values[1] || '') && parseMark(values[2] || '') != null
  }).length
  for (const table of tables) {
    let course = ''
    let courseId = ''
    let average = null
    let courseStar = false
    let examStars = 0
    const closeCourse = () => {
      if (course && courseStar && !examStars) unreleased.push({ courseId, course, title: '', date: '' })
      courseStar = false
      examStars = 0
    }
    const header = table.rows[0]?.cells.map((cell) => clean(cell.text).toLowerCase()) || []
    const courseTable = header.some((cell) => placeholderCourse(cell) && /fach|kurs/u.test(cell)) && header.some((cell) => cell.includes('durchschnitt'))
    for (const row of table.rows) {
      const rawCells = row.cells.map((cell) => clean(cell.text))
      const cells = rawCells.map(withoutStar)
      if (row.nested.length) {
        if (!course) continue
        // The detail row's own cells (outside the nested table) can carry the star of the course.
        if (!row.cells.some((cell) => cell.header) && starIn(rawCells)) courseStar = true
        for (const detail of row.nested) for (const exam of detail.rows) {
          const rawValues = exam.cells.map((cell) => clean(cell.text))
          const values = rawValues.map(withoutStar)
          const starred = !exam.cells.some((cell) => cell.header) && starIn(rawValues)
          // Exactly the four grade columns (Datum, Thema, Bewertung, Gewichtung) with an empty date
          // is a grade without a date; a leading empty cell before a date is the indented layout.
          const undated = values.length === 4 && values[0] === '' && Boolean(values[1]) && !/\d{2}\.\d{2}\.\d{4}/u.test(values[1]) &&
            !isSummaryGradeTitle(values[1]) && (parseMark(values[2]) != null || /\d/u.test(values[3] || ''))
          if (values[0] === '' && !undated) values.shift()
          const [date, topic = '', markText, weight] = values
          if ((!undated && !/^\d{2}\.\d{2}\.\d{4}$/u.test(date || '')) || (!topic && parseMark(markText || '') == null) || isSummaryGradeTitle(topic)) {
            if (starred) courseStar = true
            continue
          }
          if (starred) {
            examStars += 1
            unreleased.push({ courseId, course, title: topic, date: undated ? '' : `${date.slice(6, 10)}-${date.slice(3, 5)}-${date.slice(0, 2)}` })
          }
          // A row still waiting for its mark is kept with mark null, as the app reads it.
          const mark = parseMark(markText || '')
          const baseId = `web:${courseId}:${undated ? '' : date}:${topic}:${numKey(mark)}`
          const occurrence = (seenIds.get(baseId) || 0) + 1
          seenIds.set(baseId, occurrence)
          grades.push({
            id: occurrence === 1 ? baseId : `${baseId}:${occurrence}`,
            course, courseId, subject: course, title: topic,
            date: undated ? '' : `${date.slice(6, 10)}-${date.slice(3, 5)}-${date.slice(0, 2)}`,
            mark, weight: parseWeight(weight || '1'), confirmed: true, courseGrade: average, comment: '',
          })
        }
        continue
      }
      const name = cells[0] || ''
      if (placeholderCourse(name) || row.cells.some((cell) => cell.header)) {
        closeCourse()
        course = ''
        continue
      }
      const token = tokenPattern.exec(name)?.[0]
      if (!token && !courseTable) continue
      closeCourse()
      course = token ? name.slice(token.length).trim() || token : name
      // The bold label is the course code (`Kurs 2.1 (GF)`). The first word alone is `Kurs` for every such course.
      const bold = withoutStar(clean(row.cells[0]?.bold || ''))
      courseId = token || bold || name.split(' ')[0]
      average = parseMark(cells[1] || '')
      courseStar = starIn(rawCells)
    }
    closeCourse()
  }
  // A page that lost rows is not read: neither its grades nor its stars count.
  return grades.length < expected ? { grades: [], unreleased: [] } : { grades, unreleased }
}

export const parseGradesHtml = (html) => readGradesPage(html).grades
export const parseUnreleasedGrades = (html) => readGradesPage(html).unreleased

const hasSchedulerDay = (raw) => /\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{4}/u.test(String(raw || ''))

/** `start_date` when it carries a day. Prüfungsplan rows often leave it blank and use von/bis instead. */
const schedulerStamp = (direct, day, clock) => {
  const dated = hasSchedulerDay(direct) ? direct : ''
  const raw = dated || (hasSchedulerDay(day) ? (/\d{2}:\d{2}/u.test(clock || '') ? `${day} ${clock}` : day) : '')
  if (!raw) return ''
  const swiss = String(raw).match(/(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ T](\d{2}:\d{2}))?/u)
  if (!swiss) return raw
  const date = `${swiss[3]}-${swiss[2].padStart(2, '0')}-${swiss[1].padStart(2, '0')}`
  return swiss[4] ? `${date} ${swiss[4]}` : date
}

const schedulerTime = (raw) => {
  const text = String(raw || '').replace(' ', 'T')
  return text.length === 16 ? `${text}:00` : text
}

/** Short Schulnetz tokens such as `PHY` or `M4a`. Ordinary subject names are not codes. */
export const looksLikeCourseCode = (raw) => {
  const text = String(raw || '').trim()
  if (text.length < 2 || text.length > 12 || /\s/u.test(text)) return false
  if (![...text].every((char) => /[0-9A-Za-z_./-]/u.test(char))) return false
  const letters = [...text].filter((char) => /[A-Za-z]/u.test(char)).join('')
  if (!letters) return false
  if (/[0-9_/]/u.test(text)) return true
  if (text.includes('.') && letters.length <= 6) return true
  return letters.length <= 6 && letters === letters.toUpperCase()
}

export const parseSchedulerXml = (xml) => {
  const events = []
  for (const block of String(xml).matchAll(/<event\b([^>]*)>([\s\S]*?)<\/event>/giu)) {
    // The id attribute is only the entry's position in THIS answer (it differs between a week and a range answer
    // and shifts when an entry is added); <identity> is the stable one. The position is used only without it.
    const positional = /\bid=["']([^"']+)["']/u.exec(block[1])?.[1] || ''
    const field = (name) => decodeHtmlEntities(cleanSchulnetzText(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'iu').exec(block[2])?.[1] || ''))
    const start = schedulerStamp(field('start_date'), field('vdatum'), field('vzeit'))
    if (!start) continue
    const end = schedulerStamp(field('end_date'), field('bdatum'), field('bzeit')) || start
    const note = field('kommentar')
    const rawMark = field('markierung')
    const marker = lessonMarker(field('event_type'), rawMark, field('textdeco'))
    // On an exam the same field is the exam material, not a lesson mark. "none" is an empty mark.
    const kind = canonicalEventType(field('event_type'))
    const material = kind === 'exam' && rawMark && !/^none$/iu.test(rawMark) && !/^keine(?:\s+markierung)?$/iu.test(rawMark) ? rawMark : ''
    const comment = note && material && note !== material ? `${note} · ${material}` : (note || material)
    const named = ['fachbezeichnung', 'kursbezeichnung', 'bezeichnung', 'fach'].map((name) => field(name)).find((value) => value && !looksLikeCourseCode(value)) || ''
    const rawText = field('text')
    const text = named && (!rawText || looksLikeCourseCode(rawText)) ? named : rawText
    const course = field('kurskuerzel') || field('fachkuerzel') || text
    const startIso = schedulerTime(start)
    const endIso = schedulerTime(end)
    events.push({
      id: field('identity') || positional || `sched:${startIso}:${course}`,
      start: startIso,
      end: endIso,
      text,
      comment,
      room: field('zimmerkuerzel') || field('zimmer'),
      teachers: field('lehrerkuerzelname') ? [field('lehrerkuerzelname')] : [],
      courseId: field('kursid'),
      courseName: course,
      status: marker === 'cancelled' || /fällt|faellt/iu.test(note) ? 'cancelled' : '',
      eventType: canonicalEventType(field('event_type')),
      color: field('color'),
      timetableText: text,
      marker,
      substitute: marker ? field('neuerlehrername') || field('neuerlehrer') : '',
    })
  }
  return events
}

/**
 * The mark a school puts on a timetable lesson (`markierung`, offered as "Keine Markierung", "Neu
 * eingefügt", "Verschoben", "Gelöscht" and school-defined labels such as "Geändert"). Schulnetz draws
 * a deleted lesson struck through (`textdeco` line-through). Only lessons carry these marks: on an
 * exam the same field holds the exam material.
 */
export const LESSON_MARKERS = ['cancelled', 'added', 'moved', 'changed']
export const lessonMarker = (eventType, markierung, textdeco) => {
  const kind = cleanSchulnetzText(eventType).toLowerCase()
  if (kind && kind !== '0_stp' && kind !== 'lesson') return ''
  const mark = cleanSchulnetzText(markierung).toLowerCase()
  if (mark === 'deleted' || /line-through/iu.test(cleanSchulnetzText(textdeco))) return 'cancelled'
  if (!mark || mark === 'none') return ''
  if (mark === 'new') return 'added'
  if (mark === 'moved') return 'moved'
  return 'changed'
}

/** Next Terminliste page (`sRow`), not a filter, sort, show-all, or the page just loaded. */
export const terminlisteNextUrl = (html, baseUrl, currentRow = 0) => {
  let best = null
  let bestRow = 0
  for (const match of String(html || '').matchAll(/href\s*=\s*["']([^"']+)["']/giu)) {
    const href = match[1].replace(/&amp;/gu, '&')
    if (!href.includes('pageid=22108') || !href.includes('sRow=')) continue
    if (/(?:^|[?&])ff=/iu.test(href) || href.includes('sort=') || href.includes('action=') || href.includes('numRows=')) continue
    const row = Number(href.match(/sRow=(\d+)/u)?.[1] || 0)
    if (!row || row <= currentRow) continue
    if (best == null || row < bestRow) {
      best = href
      bestRow = row
    }
  }
  if (!best) return ''
  if (best.startsWith('http')) return best
  return `${String(baseUrl || '').replace(/\/+$/u, '')}/${best.replace(/^\/+/u, '')}`
}

/**
 * The transid a loaded page printed for its own scheduler calls (loadStundenplanReal builds
 * scheduler_processor.php?...&ansicht=…&id=…&transid=…&pageid=…). Schulnetz mints a new transid with
 * every page; the scheduler answers only with that one, a replayed transid returns <data></data>.
 */
export const schedulerTransid = (html, pageId = '') => {
  const text = String(html || '').replace(/&amp;/gu, '&').replace(/&#38;/gu, '&')
  for (const match of text.matchAll(/ansicht=[a-z]+[^"'<>\s]*?[?&]id=[a-f0-9]{4,}&transid=([a-f0-9]{4,})[^"'<>\s]*?[?&]pageid=(\d+)/giu)) {
    if (!pageId || match[2] === String(pageId)) return match[1]
  }
  return ''
}

/**
 * id and transid for the next request, from the page that just loaded, the way a browser follows
 * it: the transid printed into the page's scheduler call or links. The URL is only a fallback for
 * bodies without links (the scheduler XML), because it carries the transid that was sent.
 */
export const extractWebIds = (url, html) => {
  const text = String(html || '').replace(/&amp;/gu, '&').replace(/&#38;/gu, '&')
  const links = [...text.matchAll(/href\s*=\s*["']([^"']+)["']/giu)].map((match) => match[1])
    .filter((href) => /(?:^|[?&])pageid=\d+/iu.test(href) && !/pageid=9999\b/iu.test(href))
    .map((href) => ({ id: /(?:^|[?&])id=([a-f0-9]{4,})/iu.exec(href)?.[1] || '', transid: /(?:^|[?&])transid=([a-f0-9]{4,})/iu.exec(href)?.[1] || '' }))
    .filter((link) => link.id && link.transid)
  if (links.length) {
    const groups = new Map()
    for (const link of links) groups.set(link.id.toLowerCase(), [...(groups.get(link.id.toLowerCase()) || []), link])
    const best = [...groups.values()].sort((a, b) => b.length - a.length)[0]
    const sample = best.at(-1)
    return { id: sample.id, transid: schedulerTransid(text) || sample.transid }
  }
  const id = /[?&]id=([a-f0-9]{4,})/iu.exec(String(url || ''))?.[1] || ''
  const transid = /[?&]transid=([a-f0-9]{4,})/iu.exec(String(url || ''))?.[1] || ''
  return id && transid ? { id, transid } : null
}

// ---------------------------------------------------------------------------------------------------------
// Agenda types hidden in schulNetz. Page 22202 ("Schülerinnen- und Schülerplan") prints one toggle link per type
// (index.php?pageid=22202&id=…&transid=…&eventtype=0_stp). A visible type's link carries mdl-button--raised; a
// hidden one does not. Its scheduler returns only visible types. A GET of the link FLIPS a stored per-user
// preference, so the general guards reject every eventtype URL and only the narrow check below lets one through.
// Kotlin mirror: HiddenTypes.kt.

/** The types a read may switch on for its scan and back off afterwards, in the order they are switched. */
export const AGENDA_TOGGLE_CODES = Object.freeze(['0_stp', '5_trm', '1_pru'])
const EVENTTYPE_CODE = /^\d_[a-z]{3}$/u
/**
 * A type a read switched on and has not yet seen off again is stored ({ code: ISO time of the switch }) before the
 * toggle is sent, and every later read switches it back off. After this long it is dropped instead: the owner may
 * have shown the type again on purpose by then.
 */
export const AGENDA_PENDING_MS = 24 * 60 * 60 * 1000

/** The stored pending types that still count at [nowMs]. Anything malformed, expired or from the future is dropped. */
export const agendaPendingKept = (stored, nowMs) => {
  const source = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  return Object.fromEntries(AGENDA_TOGGLE_CODES.filter((code) => {
    const time = Date.parse(String(source[code] || ''))
    return Number.isFinite(time) && nowMs - time < AGENDA_PENDING_MS && time <= nowMs + 60_000
  }).map((code) => [code, String(source[code])]))
}

/** The same with exactly [codes]: a code that was pending keeps its time, a new one gets [nowMs]. */
export const agendaPendingWith = (stored, codes, nowMs) => {
  const kept = agendaPendingKept(stored, nowMs)
  return Object.fromEntries(AGENDA_TOGGLE_CODES.filter((code) => codes.includes(code)).map((code) => [code, kept[code] || new Date(nowMs).toISOString()]))
}
const ANCHOR_TAG = /<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>/giu
const attributeOf = (attrs, name) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'iu').exec(attrs)
const decodeAmp = (value) => String(value || '').replace(/&amp;/giu, '&').replace(/&#0*38;/gu, '&').replace(/&#x0*26;/giu, '&')

/** Every eventtype toggle link of a page: { code, href (entities decoded), raised }. */
export const agendaToggleLinks = (html) => {
  const links = []
  for (const match of String(html || '').matchAll(ANCHOR_TAG)) {
    const href = attributeOf(match[1], 'href')
    if (!href) continue
    const decoded = decodeAmp(href[1] ?? href[2])
    const query = decoded.split('#')[0].split('?')[1] || ''
    const codes = query.split('&').filter((part) => part.split('=')[0].toLowerCase() === 'eventtype').map((part) => part.slice(part.indexOf('=') + 1))
    if (codes.length !== 1 || !EVENTTYPE_CODE.test(codes[0])) continue
    const classes = attributeOf(match[1], 'class')
    links.push({ code: codes[0], href: decoded, raised: String(classes?.[1] ?? classes?.[2] ?? '').split(/\s+/u).includes('mdl-button--raised') })
  }
  return links
}

/** 'on' (visible), 'off' (hidden) or '' (no link, or links that disagree): a toggle is only ever sent on a clear state. */
export const agendaToggleState = (html, code) => {
  const links = agendaToggleLinks(html).filter((link) => link.code === code)
  if (!links.length) return ''
  if (links.every((link) => link.raised)) return 'on'
  if (links.every((link) => !link.raised)) return 'off'
  return ''
}

/** The types a page shows as hidden, sorted. A page without toggle links says nothing (empty: treat as visible). */
export const hiddenEventTypes = (html) => [...new Set(agendaToggleLinks(html).map((link) => link.code))]
  .filter((code) => agendaToggleState(html, code) === 'off').sort()

/** True for a 22202 page (it prints its own type toggles). */
export const agendaPlanPage = (html) => agendaToggleLinks(html).some((link) => /(?:^|[?&])pageid=22202(?:&|$)/u.test(link.href))

const rootOf = (root) => { try { return new URL(`${String(root || '').replace(/\/+$/u, '')}/`) } catch { return null } }
const resolvedIn = (href, base) => { try { return new URL(href, base).toString() } catch { return '' } }

/**
 * The one check a type toggle passes (the general guards reject it). Allowed only when: https school host of [root],
 * path <root>/index.php, the query is exactly pageid, id, transid, eventtype (each once, plain values), pageid is
 * 22202, eventtype is 0_stp, 5_trm or 1_pru, id is this session's id, nothing names an action, and the very link
 * is printed in [html] (the page loaded last).
 */
export const agendaToggleAllowed = (url, { html = '', sessionId = '', root = '' } = {}) => {
  let parsed
  try { parsed = new URL(String(url || '')) } catch { return false }
  const base = rootOf(root)
  if (!base || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) return false
  if (ipLiteral(parsed.hostname) || !schoolHostAllowed(parsed.hostname) || parsed.host !== base.host) return false
  if (parsed.pathname !== `${base.pathname}index.php`) return false
  const raw = parsed.search.replace(/^\?/u, '')
  if (/action/iu.test(raw) || raw.includes('%')) return false
  const parts = raw.split('&')
  const pairs = new Map(parts.map((part) => [part.slice(0, part.indexOf('=') < 0 ? part.length : part.indexOf('=')), part.includes('=') ? part.slice(part.indexOf('=') + 1) : null]))
  if (parts.length !== 4 || pairs.size !== 4 || !['pageid', 'id', 'transid', 'eventtype'].every((name) => pairs.has(name))) return false
  if (pairs.get('pageid') !== '22202' || !AGENDA_TOGGLE_CODES.includes(pairs.get('eventtype'))) return false
  if (!/^[A-Za-z0-9]{4,64}$/u.test(pairs.get('transid') || '')) return false
  if (!sessionId || !/^[A-Za-z0-9]{4,64}$/u.test(pairs.get('id') || '') || pairs.get('id').toLowerCase() !== String(sessionId).toLowerCase()) return false
  const target = parsed.toString()
  return agendaToggleLinks(html).some((link) => link.code === pairs.get('eventtype') && resolvedIn(link.href, base) === target)
}

/** The toggle link of [code] printed in [html], resolved, or '' unless exactly one such link passes agendaToggleAllowed. */
export const agendaToggleUrl = (html, code, root, sessionId) => {
  if (!AGENDA_TOGGLE_CODES.includes(code)) return ''
  const base = rootOf(root)
  if (!base) return ''
  const targets = [...new Set(agendaToggleLinks(html).filter((link) => link.code === code).map((link) => resolvedIn(link.href, base)))]
  if (targets.length !== 1 || !targets[0]) return ''
  return agendaToggleAllowed(targets[0], { html, sessionId, root }) ? targets[0] : ''
}

/** A snapshot's hiddenTypes as a clean list (anything else is no list). */
export const cleanHiddenTypes = (value) => {
  const list = Array.isArray(value) ? value : Array.isArray(value?.hiddenTypes) ? value.hiddenTypes : []
  return [...new Set(list.filter((code) => typeof code === 'string' && EVENTTYPE_CODE.test(code)))].sort()
}

export const WEEK_ADJACENT_MS = 30 * 60 * 1000
/**
 * This week and the next are read again once their last read is this old, by a full read or by a
 * grade check. Grade checks come every 3.06–3.94 min, so every second one reads the lessons: at most
 * 2 × 3.94 ≈ 7.9 min from a change to its read, inside the same 10 minutes as a grade.
 */
export const LESSON_CHECK_MS = 4 * 60 * 1000
export const WEEK_FAR_MS = 24 * 60 * 60 * 1000
export const WEEK_CAP = 48
/** Mondays tried on each side when the page has no start or end. Not a school year. */
export const WEEK_PROBE = 4
/** Far weeks beyond that horizon loaded on one sync. */
export const WEEK_BATCH = 8

export const weekMonday = (iso) => {
  const [year, month, day] = String(iso || '').split('-').map(Number)
  if (!year || !month || !day) return ''
  const date = new Date(Date.UTC(year, month - 1, day))
  const weekday = date.getUTCDay()
  const delta = weekday === 0 ? 6 : weekday - 1
  date.setUTCDate(date.getUTCDate() - delta)
  return date.toISOString().slice(0, 10)
}

export const addDays = (iso, days) => {
  const [year, month, day] = String(iso || '').split('-').map(Number)
  if (!year || !month || !day) return ''
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return date.toISOString().slice(0, 10)
}

export const eventDate = (start) => {
  const iso = String(start || '').match(/(\d{4}-\d{2}-\d{2})/)
  if (iso) return iso[1]
  const swiss = String(start || '').match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/)
  if (!swiss) return ''
  return `${swiss[3]}-${swiss[2].padStart(2, '0')}-${swiss[1].padStart(2, '0')}`
}

export const weekMondayKey = (start) => {
  const day = eventDate(start)
  return day ? weekMonday(day) : ''
}

export const mondaysBetween = (start, end) => {
  if (!start || !end || end < start) return []
  const last = weekMonday(end)
  const out = []
  let monday = weekMonday(start)
  while (monday && monday <= last && out.length < 520) {
    out.push(monday)
    monday = addDays(monday, 7)
  }
  return out
}

export const capMondays = (mondays, today) => {
  const unique = [...new Set((mondays || []).map(weekMonday).filter(Boolean))].sort()
  if (unique.length <= WEEK_CAP) return unique
  const anchor = weekMonday(today)
  return unique
    .sort((left, right) => Math.abs(Date.parse(`${left}T00:00:00Z`) - Date.parse(`${anchor}T00:00:00Z`)) - Math.abs(Date.parse(`${right}T00:00:00Z`) - Date.parse(`${anchor}T00:00:00Z`)) || left.localeCompare(right))
    .slice(0, WEEK_CAP)
    .sort()
}

const parsedDay = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : '')

const limitDate = (html, which) => {
  const constructed = new RegExp(`scheduler\\.config\\.limit_${which}\\s*=\\s*new\\s+Date\\(\\s*(\\d{4})\\s*,\\s*(\\d{1,2})\\s*,\\s*(\\d{1,2})`, 'i').exec(html || '')
  if (constructed) {
    const month = String(Number(constructed[2]) + 1).padStart(2, '0')
    const day = String(Number(constructed[3])).padStart(2, '0')
    const iso = `${constructed[1]}-${month}-${day}`
    return parsedDay(iso) && !Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) ? iso : ''
  }
  const quoted = new RegExp(`scheduler\\.config\\.limit_${which}\\s*=\\s*["'](\\d{4}-\\d{2}-\\d{2})["']`, 'i').exec(html || '')
  return parsedDay(quoted?.[1] || '')
}

const dataDate = (html, which) => {
  const match = new RegExp(`data-${which}-date\\s*=\\s*["'](\\d{4}-\\d{2}-\\d{2})["']`, 'i').exec(html || '')
  return parsedDay(match?.[1] || '')
}

export const probeMondays = (today) => {
  const current = weekMonday(today)
  const out = []
  for (let step = -WEEK_PROBE; step <= WEEK_PROBE; step += 1) {
    const monday = addDays(current, step * 7)
    if (monday) out.push(monday)
  }
  return out
}

/** Legacy stamps count only when that week already has a lesson. An iCal coverage mark does not. */
export const confirmedLessonStamps = (events = [], weekFetched = {}, weekRead = {}) => {
  if (Object.keys(weekRead || {}).length) return { ...weekRead }
  const taught = new Set((events || []).filter(isLesson).map((event) => weekMondayKey(event.start)).filter(Boolean))
  const out = {}
  for (const [monday, stamp] of Object.entries(weekFetched || {})) {
    if (taught.has(monday)) out[monday] = stamp
  }
  return out
}

export const legacyBackfillWeeks = (previous = {}, next = {}) => {
  const read = Object.keys(next?.weekRead || {})
  if (!read.length) return new Set()
  const prior = new Set(Object.keys(previous?.weekRead || {}))
  const fetched = new Set(Object.keys(previous?.weekFetched || {}))
  return new Set(read.filter((week) => !prior.has(week) && fetched.has(week)))
}

/** A missing limit stays null. Callers then probe a few future weeks. */
export const parseWeekSpan = (html) => {
  const scriptStart = limitDate(html, 'start')
  const scriptEnd = limitDate(html, 'end')
  if (scriptStart && scriptEnd && scriptEnd >= scriptStart) return { start: scriptStart, end: scriptEnd }
  const min = dataDate(html, 'min')
  const max = dataDate(html, 'max')
  if (min && max && max >= min) return { start: min, end: max }
  return semesterSpan(html)
}

/**
 * The semester Schulnetz 5.14 offers on Stundenplan and Prüfungsplan, never stated as
 * limit_start/limit_end: the grid view from/to (to is exclusive), the wp_date/grid_date templates,
 * the "Folgesemester" guard date (exclusive) and the Wochenplan "Zeitraum" inputs.
 */
export const semesterSpan = (html) => {
  const text = String(html || '')
  const dotted = (value) => {
    const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/u.exec(value || '')
    return match ? `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}` : ''
  }
  const valid = (day) => (parsedDay(day) ? day : '')
  const grid = /createGridView\(\{[\s\S]{0,4000}?from\s*:\s*new\s+Date\(\s*["'](\d{4}-\d{2}-\d{2})["']\s*\)\s*,\s*to\s*:\s*new\s+Date\(\s*["'](\d{4}-\d{2}-\d{2})["']\s*\)/u.exec(text)
  const template = /day_date\(\s*new\s+Date\(\s*["'](\d{4}-\d{2}-\d{2})["']\s*\)\s*\)[\s\S]{0,160}?day_date\(\s*scheduler\.date\.add\(\s*new\s+Date\(\s*["'](\d{4}-\d{2}-\d{2})["']\s*\)\s*,\s*-1\s*,\s*["']day["']/u.exec(text)
  const guard = /if\s*\(\s*["'](\d{4}-\d{2}-\d{2})["']\s*<\s*max_date\s*\)/u.exec(text)
  const from = /id\s*=\s*["']zeitraum_von["'][^>]*?value\s*=\s*["'](\d{1,2}\.\d{1,2}\.\d{4})["']/u.exec(text)
  const to = /id\s*=\s*["']zeitraum_bis["'][^>]*?value\s*=\s*["'](\d{1,2}\.\d{1,2}\.\d{4})["']/u.exec(text)
  const start = valid(grid?.[1]) || valid(template?.[1]) || valid(dotted(from?.[1]))
  const end = (valid(grid?.[2]) && addDays(grid[2], -1)) || (valid(template?.[2]) && addDays(template[2], -1)) ||
    valid(dotted(to?.[1])) || (valid(guard?.[1]) && addDays(guard[1], -1)) || ''
  return start && end && end >= start ? { start, end } : null
}

export const spanOfEvents = (events) => {
  const days = (events || []).map((event) => eventDate(event.start)).filter(Boolean).sort()
  if (!days.length) return null
  return { start: days[0], end: days[days.length - 1] }
}

const stampAge = (stamp, now) => {
  const then = Date.parse(stamp || '')
  const at = Date.parse(now || '')
  if (!Number.isFinite(then) || !Number.isFinite(at)) return Number.POSITIVE_INFINITY
  return at - then
}

const weekDistance = (monday, current) => Math.round((Date.parse(`${monday}T00:00:00Z`) - Date.parse(`${current}T00:00:00Z`)) / (7 * 86400000))

// emptyWeeks: weeks read without a lesson. Up to WEEK_PROBE weeks ahead they are checked again on the
// short cadence, so a week an earlier empty answer marked free does not stay free for a day.
// unreadWeeks: weeks asked for but never confirmed as read; asked again on the short cadence.
export const planWeekFetches = ({ mondays = [], fetchedAt = {}, icalFetchedAt = '', now, today, icalAvailable = false, emptyWeeks = new Set(), unreadWeeks = new Set() } = {}) => {
  const current = weekMonday(today)
  const probing = !mondays.length
  const universe = capMondays(probing ? probeMondays(today) : mondays, today)
  const due = []
  const beyond = []
  for (const monday of universe) {
    const distance = Math.abs(weekDistance(monday, current))
    const stamp = fetchedAt?.[monday]
    const soon = distance <= 1 || unreadWeeks.has(monday) || (monday > current && distance <= WEEK_PROBE && emptyWeeks.has(monday))
    const refresh = weekDistance(monday, current) === 1 ? LESSON_CHECK_MS : soon ? WEEK_ADJACENT_MS : WEEK_FAR_MS
    const wanted = monday === current || !stamp || stampAge(stamp, now) >= refresh
    if (!wanted) continue
    if (distance <= WEEK_PROBE) due.push(monday)
    else beyond.push(monday)
  }
  // Oldest attempt first; among equals the coming weeks before past ones, nearest first.
  beyond.sort((left, right) => {
    const stamp = String(fetchedAt?.[left] || '').localeCompare(String(fetchedAt?.[right] || ''))
    if (stamp) return stamp
    const past = Number(left < current) - Number(right < current)
    if (past) return past
    return Math.abs(weekDistance(left, current)) - Math.abs(weekDistance(right, current))
  }).slice(0, WEEK_BATCH).forEach((monday) => due.push(monday))
  const first = Object.keys(fetchedAt || {}).length === 0 && !icalFetchedAt
  const icalDue = Boolean(icalAvailable && (first || stampAge(icalFetchedAt, now) >= WEEK_FAR_MS))
  return { fetch: due, fetchIcal: icalDue }
}

/**
 * The lesson weeks a grade check reads too: this week and the next, when their last read is
 * [LESSON_CHECK_MS] old. Between full reads (evenings, nights, weekends) this keeps cancellations
 * inside the grade window. Weeks outside the semester Schulnetz offers are left out.
 */
export const lessonCheckWeeks = ({ weekFetched = {}, today, now, spanStart = '', spanEnd = '' } = {}) => {
  const current = weekMonday(today)
  if (!current) return []
  return [current, addDays(current, 7)].filter((monday) => {
    if (parsedDay(spanStart) && parsedDay(spanEnd) && (addDays(monday, 6) < spanStart || monday > spanEnd)) return false
    return stampAge(weekFetched?.[monday], now) >= LESSON_CHECK_MS
  })
}

/**
 * The school year one full read asks for in a single request: 1 August to 31 July around [today], widened to the
 * semester the page prints. scheduler_processor.php takes any min_date/max_date (a year is about 1000 entries).
 */
export const schoolYearRange = (today, span = null) => {
  const day = parsedDay(today)
  if (!day) return null
  const year = Number(day.slice(0, 4))
  const first = Number(day.slice(5, 7)) >= 8 ? year : year - 1
  let start = `${first}-08-01`
  let end = `${first + 1}-07-31`
  if (span && parsedDay(span.start) && parsedDay(span.end) && span.end >= span.start) {
    if (span.start < start) start = span.start
    if (span.end > end) end = span.end
  }
  return { start, end }
}

/** One request for the weeks a grade check reads (this week and the next, or one of them). */
export const checkRange = (weeks) => {
  const list = [...(weeks || [])].filter(Boolean).sort()
  return list.length ? { start: list[0], end: addDays(list.at(-1), 7) } : null
}

/**
 * Whether a range answer may replace stored data: it must be complete (the closing </data>) and hold entries. An empty
 * `<data></data>` is also what a stale transid returns, so it proves nothing and is never used, with or without stored
 * lessons: the week-by-week read then decides.
 */
export const rangeAnswerUsable = (body) => /<\/data>/iu.test(String(body || '')) && /<event\b/iu.test(String(body || ''))

const dayBefore = (iso) => addDays(iso, -1)

/**
 * A timetable entry of type 5_trm as the appointment the app stores for a Terminliste row (parseTerminliste, Kotlin):
 * eventType "event", title in text/courseName/timetableText, the comment, no room. A day without clock ends at 00:00
 * of the day AFTER its last day in the scheduler; the stored end is the last day itself, as terminStamp writes it.
 */
export const terminFromScheduler = (event) => {
  const clock = (stamp) => (/T(\d{2}:\d{2})/u.exec(String(stamp || ''))?.[1] || '')
  const startDay = eventDate(event.start)
  const endDay = eventDate(event.end || event.start)
  const allDay = clock(event.start) === '00:00' && (!clock(event.end) || clock(event.end) === '00:00')
  const title = cleanSchulnetzText(event.text) || cleanSchulnetzText(event.courseName)
  const start = allDay ? startDay : event.start
  // An open end ("18:00" without a "bis") comes as an end equal to the start; stored like the Terminliste row, without a clock.
  const openEnd = !allDay && (!event.end || event.end === event.start)
  let end = allDay ? (endDay > startDay ? dayBefore(endDay) : startDay) : openEnd ? startDay : event.end
  if (allDay && end < startDay) end = startDay
  return {
    id: event.id, start, end, text: title, comment: event.comment || '', room: '', teachers: [], courseId: '', courseName: title,
    status: '', eventType: 'event', color: '', timetableText: title,
  }
}

/** The appointments of a good range answer: its non-exam-like 5_trm entries. */
export const terminListOf = (events) => (events || [])
  .filter((event) => event.eventType === '5_trm' && !isExamLike(event) && eventDate(event.start))
  .map(terminFromScheduler)

/**
 * Stored events with the appointments from [start] to [end] (inclusive) replaced by [termine]. Lessons and
 * appointments outside the range stay (the Terminliste reaches past July). Stored rows without any date, left by an
 * older reader, go too.
 */
export const replaceAppointments = (events, termine, start, end) => [
  ...(events || []).filter((event) => {
    if (isLesson(event)) return true
    const day = eventDate(event.start)
    return Boolean(day) && (day < start || day > end)
  }),
  ...termine,
]

const stampMs = (value) => {
  const ms = Date.parse(String(value || ''))
  return Number.isFinite(ms) ? ms : null
}

/**
 * Whose appointments win between the server's copy and a phone's (termineFetchedAt, set when a good year answer
 * replaced them): both stamps, the newer side, also when it is empty; one stamp, that side; none, today's rule
 * (the upload). Returns 'server' or 'upload'.
 */
export const termineWinner = (serverStamp, uploadStamp) => {
  const server = stampMs(serverStamp)
  const upload = stampMs(uploadStamp)
  if (server != null && upload != null) return upload > server ? 'upload' : 'server'
  if (server != null) return 'server'
  if (upload != null) return 'upload'
  return 'upload'
}

/** [upload] with the appointments (and their stamp) of the winning side of [termineWinner]. */
export const keepServerTermine = (previous, upload) => {
  if (!upload) return upload
  const winner = termineWinner(previous?.termineFetchedAt, upload.termineFetchedAt)
  if (winner === 'upload') {
    return upload.termineFetchedAt ? upload : (() => { const { termineFetchedAt, ...rest } = upload; return rest })()
  }
  return {
    ...upload,
    events: [...(upload.events || []).filter(isLesson), ...(previous?.events || []).filter((event) => !isLesson(event))],
    termineFetchedAt: previous.termineFetchedAt,
  }
}

export const eventQueryWindow = ({ spanStart = '', spanEnd = '', weekFetched = {}, icalFetchedAt = '', today, now } = {}) => {
  const nearMin = addDays(today, -7)
  const nearMax = addDays(today, 21)
  if (!parsedDay(spanStart) || !parsedDay(spanEnd) || spanEnd < spanStart) return { min: nearMin, max: nearMax, wide: false }
  const current = weekMonday(today)
  const far = mondaysBetween(spanStart, spanEnd).filter((monday) => Math.abs(weekDistance(monday, current)) > 1)
  const icalFresh = stampAge(icalFetchedAt, now) < WEEK_FAR_MS
  const missingFar = far.some((monday) => !weekFetched?.[monday])
  const staleFar = far.some((monday) => weekFetched?.[monday] && stampAge(weekFetched[monday], now) >= WEEK_FAR_MS)
  const wide = missingFar || (staleFar && !icalFresh)
  return wide ? { min: spanStart, max: spanEnd, wide: true } : { min: nearMin, max: nearMax, wide: false }
}

export const hasFetchedWeeks = (weekFetched) => Object.keys(weekFetched || {}).some((key) => weekMonday(key) === key)

export const introducedWeeks = (previous, next) => {
  const keys = Object.keys(next?.weekFetched || {}).filter((key) => weekMonday(key) === key)
  if (!keys.length) return new Set()
  const prevKeys = Object.keys(previous?.weekFetched || {}).filter((key) => weekMonday(key) === key)
  const known = new Set(prevKeys)
  if (!prevKeys.length) {
    for (const event of [...(previous?.events || []), ...(previous?.exams || [])]) {
      const monday = weekMondayKey(event?.start)
      if (monday) known.add(monday)
    }
  }
  return new Set(keys.filter((key) => !known.has(key)))
}

export const overlayLessons = (previous, incoming, refreshed) => {
  const weeks = refreshed instanceof Set ? refreshed : new Set(refreshed || [])
  if (!weeks.size) return previous || []
  const kept = (previous || []).filter((event) => {
    const monday = weekMondayKey(event.start)
    return !weeks.has(monday) || (!isLesson(event) && !isExamLike(event))
  })
  const added = (incoming || []).filter((event) => isLesson(event) && weeks.has(weekMondayKey(event.start)))
  return kept.concat(added)
}

export const overlayDated = (previous, incoming, refreshed) => {
  const weeks = refreshed instanceof Set ? refreshed : new Set(refreshed || [])
  if (!weeks.size) return previous || []
  const kept = (previous || []).filter((event) => !weeks.has(weekMondayKey(event.start)))
  const added = (incoming || []).filter((event) => weeks.has(weekMondayKey(event.start)))
  return kept.concat(added)
}

export const applyEventWindow = (previous, incoming, minDay, maxDay) => {
  if (!parsedDay(minDay) || !parsedDay(maxDay)) return previous || []
  const inside = (event) => {
    const day = eventDate(event.start)
    return Boolean(day) && day >= minDay && day <= maxDay
  }
  return (previous || []).filter((event) => !inside(event)).concat((incoming || []).filter(inside))
}

export const stampWeeks = (previous, minDay, maxDay, nowIso) => {
  const out = { ...(previous || {}) }
  if (!parsedDay(minDay) || !parsedDay(maxDay)) return out
  for (const monday of mondaysBetween(minDay, maxDay)) out[monday] = nowIso
  return out
}

export const schedulerBodyUsable = (body) => {
  const trimmed = String(body || '').trim()
  return Boolean(trimmed) && (trimmed.includes('<data') || trimmed.includes('<event'))
}

/** An empty `<data></data>` body is readable but not a timetable. It must not wipe the week. */
export const schedulerWeekLoaded = (body) => schedulerBodyUsable(body) && /<event/iu.test(body)

export const icalBodyUsable = (body) => String(body || '').includes('BEGIN:VCALENDAR')

export const findIcalUrl = (html, baseUrl) => {
  const href = /href=["']([^"']+\.ics[^"']*)["']/i.exec(html || '')?.[1]
  const call = /icalAbo\(\s*['"]([^'"]+)['"]/i.exec(html || '')?.[1]
  const raw = href || call
  if (!raw) return ''
  if (raw.startsWith('http')) return raw
  if (raw.startsWith('//')) return `https:${raw}`
  return `${String(baseUrl || '').replace(/\/+$/u, '')}/${raw.replace(/^\/+/u, '')}`
}

export const parseIcs = (text) => {
  // RFC 5545 folds a long line with a newline and one space or tab.
  const calendar = String(text || '').replace(/\r?\n[ \t]/g, '')
  if (!calendar.includes('BEGIN:VEVENT')) return []
  return calendar.split('BEGIN:VEVENT').slice(1).map((block) => {
    const body = block.split('END:VEVENT')[0]
    const icsText = (raw) => String(raw || '')
      .replace(/\\\\/g, '\u0000')
      .replace(/\\n/giu, '\n')
      .replace(/\\,/g, ',')
      .replace(/\\;/g, ';')
      .replace(/\u0000/g, '\\')
    const value = (name) => icsText(new RegExp(`^${name}(?:;[^:]*)?:(.+)$`, 'm').exec(body)?.[1]?.trim() || '')
    const summary = value('SUMMARY')
    const start = value('DTSTART')
    if (!summary || !start) return null
    const icsTime = (raw) => {
      const compact = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(?:(\d{2}))?(Z|([+-])(\d{2}):?(\d{2}))?/iu.exec(raw)
      if (!compact) {
        const day = /(\d{4})(\d{2})(\d{2})/.exec(raw)
        return day ? `${day[1]}-${day[2]}-${day[3]}` : raw
      }
      const stamp = `${compact[1]}-${compact[2]}-${compact[3]}T${compact[4]}:${compact[5]}:00`
      // A trailing Z or numeric offset is that zone's clock, not Zurich local time.
      if (!compact[7]) return stamp
      const sign = compact[8] === '-' ? -1 : 1
      const offset = /^z$/iu.test(compact[7]) ? 0 : sign * (Number(compact[9]) * 60 + Number(compact[10]))
      const utcMinutes = Number(compact[4]) * 60 + Number(compact[5]) - offset
      const local = utcMinutes - zurichTimeshift(`${compact[1]}-${compact[2]}-${compact[3]}`)
      const shifted = new Date(Date.UTC(Number(compact[1]), Number(compact[2]) - 1, Number(compact[3])))
      shifted.setUTCMinutes(local)
      const y = shifted.getUTCFullYear()
      const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
      const d = String(shifted.getUTCDate()).padStart(2, '0')
      const hh = String(shifted.getUTCHours()).padStart(2, '0')
      const mm = String(shifted.getUTCMinutes()).padStart(2, '0')
      return `${y}-${m}-${d}T${hh}:${mm}:00`
    }
    const status = /^cancelled$/iu.test(value('STATUS')) ? 'cancelled' : ''
    return {
      id: value('UID') || `ics:${start}:${summary}`,
      start: icsTime(start),
      end: icsTime(value('DTEND') || start),
      text: summary,
      comment: value('DESCRIPTION'),
      room: value('LOCATION'),
      teachers: [],
      courseId: '',
      courseName: summary,
      status,
      eventType: examLead(summary) || examMarker(value('CATEGORIES')) ? 'exam' : 'lesson',
      color: '',
      timetableText: summary,
    }
  }).filter(Boolean)
}

/** Europe/Zurich offset at noon UTC, negated the way the scheduler page sends timeshift. */
export const zurichTimeshift = (day) => {
  const date = new Date(`${day}T12:00:00Z`)
  if (Number.isNaN(date.getTime())) return -60
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date)
  const hour = Number(parts.find((part) => part.type === 'hour')?.value || '0')
  const minute = Number(parts.find((part) => part.type === 'minute')?.value || '0')
  return -((hour * 60 + minute) - 12 * 60)
}

export const schedulerFetchUrl = ({ root, pageId, ansicht, id, transid, today, min, max, extra = '' }) => {
  const shift = zurichTimeshift(today)
  const middle = extra ? `&${extra}` : ''
  return `${String(root).replace(/\/+$/u, '')}/scheduler_processor.php?view=week&curr_date=${today}&min_date=${min}&max_date=${max}&ansicht=${ansicht}${middle}&id=${id}&transid=${transid}&pageid=${pageId}&timeshift=${shift}`
}

// Private notification baselines are independent of display/fetch caches and survive process restarts.
export const prepareAgendaRead = (stored = {}, next = {}) => {
  const weeks = { ...stored }
  const beforeEvents = []
  const beforeExams = []
  const knownExams = distinctExams(Object.entries(stored).filter(([key, value]) => Number.isFinite(Date.parse(value.examWeekFetched?.[key] || ''))).flatMap(([, week]) => week.exams || []))
  const keys = new Set([...Object.keys(stored), ...Object.keys(next.weekFetched || {}), ...Object.keys(next.examWeekFetched || {}),
    ...(next.events || []).concat(next.exams || []).map((event) => weekMondayKey(eventDay(event))).filter(Boolean)])
  // A grade check that also read lesson weeks keeps fetchedAt (the full read) and stamps lessonsFetchedAt.
  const readAt = [next.fetchedAt, next.lessonsFetchedAt].map((stamp) => Date.parse(stamp || '')).filter(Number.isFinite)
  const at = readAt.length ? Math.max(...readAt) : Number.NaN
  const fresh = (stamp, old) => {
    const value = Date.parse(stamp || '')
    const prior = Date.parse(old || '')
    return !(next.readErrors || []).some((error) => /inaktivit|ip.adresse|anmeld|login|abgelaufen|microsoft|oauth/iu.test(error) ||
      !/^(Noten|Absenzen|Termine|Mitteilungen|Konto):/iu.test(error)) && Number.isFinite(at) && Number.isFinite(value) && value <= at && (!Number.isFinite(prior) || value > prior)
  }
  for (const week of keys) {
    if (weekMondayKey(week) !== week) continue
    const old = stored[week] || {}
    const events = (next.events || []).filter((event) => !isExamLike(event) && weekMondayKey(eventDay(event)) === week)
    const exams = (next.exams || []).filter((event) => weekMondayKey(eventDay(event)) === week)
    const lessonsFresh = fresh(next.weekFetched?.[week], old.weekFetched?.[week])
    const ambiguous = exams.some((event) => exams.some((other) => sameExamId(event, other) && examTimeChanged(event, other)))
    const partial = ambiguous || (!exams.length && (old.exams || []).length) || exams.some((candidate) =>
      knownExams.some((event) => sameExamId(event, candidate) && completeExamTime(event) && !completeExamTime(candidate)))
    const examsFresh = !partial && fresh(next.examWeekFetched?.[week], old.examWeekFetched?.[week])
    beforeEvents.push(...(lessonsFresh && Number.isFinite(Date.parse(old.weekFetched?.[week] || '')) ? old.events || [] : events))
    beforeExams.push(...(!examsFresh ? exams : Number.isFinite(Date.parse(old.examWeekFetched?.[week] || '')) ? old.exams || [] : exams.map((event) => {
      const known = knownExams.filter((candidate) => sameExamId(candidate, event))
      return known.length === 1 ? known[0] : event
    })))
    if (lessonsFresh || examsFresh) weeks[week] = {
      ...old, fetchedAt: next.fetchedAt,
      events: lessonsFresh ? events : old.events || [],
      exams: examsFresh ? exams : old.exams || [],
      weekFetched: lessonsFresh ? { [week]: next.weekFetched[week] } : old.weekFetched || {},
      examWeekFetched: examsFresh ? { [week]: next.examWeekFetched[week] } : old.examWeekFetched || {},
    }
  }
  for (const [week, record] of Object.entries(weeks)) {
    const elsewhere = Object.entries(weeks).filter(([key]) => key !== week).flatMap(([, value]) => value.exams || [])
    weeks[week] = { ...record, exams: (record.exams || []).filter((event) => !elsewhere.some((other) =>
      sameExamId(event, other) && eventDay(event) !== eventDay(other) &&
      Date.parse(Object.values(weeks[weekMondayKey(eventDay(other))]?.examWeekFetched || {})[0] || '') > Date.parse(Object.values(record.examWeekFetched || {})[0] || ''))) }
  }
  const distinct = (events) => [...new Map(events.map((event) => [`${event.id}|${event.start}|${event.end}`, event])).values()]
  return { before: { ...next, events: distinct(beforeEvents), exams: distinct(beforeExams) }, weeks }
}

// A scheduler id (see positionalScheduleId) names the same exam only on the same day; any other id
// follows its exam to another day. Kotlin mirror: sameExamId (AgendaBaseline.kt).
const sameExamId = (left, right) => {
  const key = (event) => cleanSchulnetzText(event.id || '').split('@')[0]
  if (!key(left) || key(left) !== key(right)) return false
  return !positionalScheduleId(left) || (Boolean(eventDay(left)) && eventDay(left) === eventDay(right))
}
const examLabel = (event) => [event.text, event.timetableText, event.courseName].map((text) => cleanSchulnetzText(text).toLowerCase()).find(Boolean) || ''
const schoolStamp = (raw) => {
  const text = cleanSchulnetzText(raw)
  if (/(?:Z|[+-]\d{2}:?\d{2})$/iu.test(text)) return Date.parse(text)
  const day = eventDayKey(text), clock = schulnetzClock(text)
  if (!day || !clock) return Number.NaN
  return Date.parse(`${day}T${clock}:00Z`) + zurichTimeshift(day) * 60_000
}
const sameExamSlot = (left, right) => Boolean(examLabel(left)) && examLabel(left) === examLabel(right) &&
  eventDay(left) === eventDay(right) && (!eventClock(left) || !eventClock(right) || eventClock(left) === eventClock(right)) &&
  (!schulnetzClock(left.end) || !schulnetzClock(right.end) || schoolStamp(left.end) === schoolStamp(right.end))
const completeExamTime = (event) => Boolean(eventDayKey(event.start)) && Boolean(eventDayKey(event.end)) &&
    Boolean(schulnetzClock(event.start)) && Boolean(schulnetzClock(event.end)) &&
    !(schulnetzClock(event.start) === '00:00' && schulnetzClock(event.end) === '00:00') &&
    Number.isFinite(schoolStamp(event.start)) && Number.isFinite(schoolStamp(event.end))
const examTimeChanged = (left, right) => completeExamTime(left) && completeExamTime(right) &&
  (schoolStamp(left.start) !== schoolStamp(right.start) || schoolStamp(left.end) !== schoolStamp(right.end))
/** [removals]: false while any Agenda type is hidden in schulNetz, [cancels]: false while exams are; new and moved exams (from the exam plan) still count. */
const diffExams = (previous, next, changes, skipWeeks, removals = true, cancels = true) => {
  const before = distinctExams(previous), consumed = new Set()
  for (const event of distinctExams(next)) {
    if (!parsedDay(eventDay(event))) continue
    const ids = before.map((candidate, index) => !consumed.has(index) && sameExamId(candidate, event) ? index : -1).filter((index) => index >= 0)
    const slots = before.map((candidate, index) => !consumed.has(index) && sameExamSlot(candidate, event) ? index : -1).filter((index) => index >= 0)
    // A stored position id (before identities) meets a scheduler identity: the same subject on the same day is
    // the same exam, also when its time changed in that very read.
    const loose = ids.length || slots.length || positionalScheduleId(event) ? [] : before.map((candidate, index) => !consumed.has(index) && positionalScheduleId(candidate) && Boolean(examLabel(candidate)) && examLabel(candidate) === examLabel(event) && eventDay(candidate) === eventDay(event) ? index : -1).filter((index) => index >= 0)
    const index = ids.length === 1 ? ids[0] : slots.length === 1 ? slots[0] : loose.length === 1 ? loose[0] : null
    const prior = index == null ? null : before[index]
    if (index != null) consumed.add(index)
    if (!prior && skipWeeks.has(weekMondayKey(eventDay(event)))) continue
    let title
    if (!prior) title = 'Neue Prüfung'
    else if (isCancelled(event) && !isCancelled(prior)) {
      if (!cancels) continue
      title = 'Prüfung fällt aus'
    } else if (examTimeChanged(prior, event)) title = 'Prüfung verschoben'
    else if (prior.room && event.room && cleanSchulnetzText(prior.room) !== cleanSchulnetzText(event.room)) title = 'Raum geändert'
    else continue
    changes.push(linkedChange(`exam:${String(event.id).split('@')[0]}:${eventKey(event)}`, 'exam', title, eventBody(event), {
      targetId: lessonTargetId(event), courseId: event.courseId || eventLabel(event), date: eventDay(event),
    }))
  }
  if (!next.length || !removals) return
  for (const [index, event] of before.entries()) {
    if (consumed.has(index) || skipWeeks.has(weekMondayKey(eventDay(event))) || !parsedDay(eventDay(event))) continue
    if (next.some((candidate) => sameExamId(event, candidate) || sameExamSlot(event, candidate))) continue
    changes.push(linkedChange(`exam:${event.id}:removed`, 'exam', 'Prüfung entfällt', eventBody(event), {
      targetId: lessonTargetId(event), courseId: event.courseId || eventLabel(event), date: eventDay(event),
    }))
  }
}

/**
 * Two all-day entries (no clock) of the same exam: the class overview can list one exam twice under
 * different ids. Same day, same label and same course name, so two different exams are never merged.
 * Kotlin mirror: sameAllDayExam (AgendaBaseline.kt).
 */
const sameAllDayExam = (left, right) => !eventClock(left) && !eventClock(right) &&
  Boolean(eventDay(left)) && eventDay(left) === eventDay(right) &&
  Boolean(examLabel(left)) && examLabel(left) === examLabel(right) &&
  cleanSchulnetzText(left.courseName).toLowerCase() === cleanSchulnetzText(right.courseName).toLowerCase()

const distinctExams = (events) => {
  const out = []
  for (const event of events) {
    const index = out.findIndex((candidate) =>
      (sameExamId(candidate, event) && schoolStamp(candidate.start) === schoolStamp(event.start) && schoolStamp(candidate.end) === schoolStamp(event.end)) ||
      (eventClock(candidate) && eventClock(event) && sameExamSlot(candidate, event)) ||
      sameAllDayExam(candidate, event))
    if (index < 0) out.push(event)
    else if (!completeExamTime(out[index]) && completeExamTime(event)) out[index] = event
  }
  return out
}

// When a school notice is still worth sending, and when a timetable week really counts as read.
// Mirrors android/core/.../schulnetz/SchoolTiming.kt; keep both in step.
const DATED_CATEGORIES = new Set(['exam', 'timetable', 'event'])
const CLOCK_RANGE = /\b(\d{1,2}):(\d{2})\s*[–-]\s*(\d{1,2}):(\d{2})\b/u
export const zurichClock = (now = new Date()) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now)
export const changeDay = (change) => eventDate(change?.date) ||
  ((change?.category === 'exam' || change?.category === 'timetable') ? eventDate(String(change?.body || '').slice(0, 12)) : '')
const clockText = (hour, minute) => `${String(hour).padStart(2, '0')}:${minute}`

/** A notice about a lesson, exam or appointment that has already ended. Grades, absences, messages and probes never are. */
export const changeIsOver = (change, now = new Date()) => {
  if (!DATED_CATEGORIES.has(change?.category) || isNotificationProbe(change?.id)) return false
  const day = changeDay(change)
  if (!day) return false
  const today = zurichToday(now)
  if (day > today) return false
  const range = String(change.body || '').match(CLOCK_RANGE)
  const start = range ? clockText(range[1], range[2]) : ''
  const end = range ? clockText(range[3], range[4]) : ''
  // 23:00–00:30 ends the next morning. Text order would call that over at 22:00.
  const crossesMidnight = Boolean(start && end && end < start)
  if (day < today) {
    if (!crossesMidnight) return true
    const next = addDays(day, 1)
    if (today > next) return true
    if (today < next) return false
    return zurichClock(now) > end
  }
  if (!end || crossesMidnight) return false
  return zurichClock(now) > end
}
/** More new appointments than this in one read is the list growing, not news. */
export const APPOINTMENT_BURST = 8
/** Last day the previous appointment list reached. Appointments after it are newly visible, not new. */
export const appointmentHorizon = (previous) => {
  const days = (previous?.events || []).filter((event) => !isLesson(event) && !isExamLike(event)).map((event) => eventDay(event)).filter(Boolean)
  return days.length ? days.sort().at(-1) : ''
}
const vacationRanges = (vacations = []) => vacations.map((v) => {
  const start = eventDate(v?.start)
  const end = eventDate(v?.end) || start
  return start && end >= start ? [start, end] : null
}).filter(Boolean)
export const weekIsHoliday = (monday, vacations = []) => {
  const ranges = vacationRanges(vacations)
  return [0, 1, 2, 3, 4].every((offset) => { const day = addDays(monday, offset); return ranges.some(([a, b]) => day >= a && day <= b) })
}
/** An empty scheduler answer proves a free week only if the scheduler returned lessons in the same read, or it is a holiday. */
export const emptyWeekCountsAsRead = (monday, schedulerProven, vacations = []) => Boolean(schedulerProven) || weekIsHoliday(monday, vacations)
export const withoutUnprovenEmptyReads = (reads = {}, events = [], vacations = []) => {
  const taught = new Set(events.filter(isLesson).map((event) => weekMondayKey(event.start)).filter(Boolean))
  return Object.fromEntries(Object.entries(reads).filter(([week]) => taught.has(week) || weekIsHoliday(week, vacations)))
}
/** Weeks looked at past the last week that had lessons, so a published timetable is followed forward. */
export const LESSON_WALK_WEEKS = 8
/**
 * School year when the page shows no range: from appointments, exams, holidays, and eight weeks past
 * the last lesson read. Four weeks back, at least four and at most forty ahead.
 */
export const fallbackSchoolSpan = (events = [], vacations = [], today = zurichToday(), exams = []) => {
  const lessonDays = events.filter(isLesson).map((event) => eventDay(event)).filter(Boolean).sort()
  const days = [
    ...events.filter((event) => !isLesson(event)).map((event) => eventDay(event)),
    ...exams.map((event) => eventDay(event)),
    ...vacationRanges(vacations).flat(),
    ...(lessonDays.length ? [addDays(lessonDays.at(-1), LESSON_WALK_WEEKS * 7)] : []),
  ].filter(Boolean).sort()
  if (!days.length) return null
  // Never narrower than the four-week probe around today.
  const start = addDays(today, -28)
  const probeEnd = addDays(today, 28)
  const high = addDays(today, 280)
  const reach = days.at(-1) < high ? days.at(-1) : high
  return { start, end: reach > probeEnd ? reach : probeEnd }
}

/** Lessons that must appear at once in an empty week before it counts as the timetable loading. */
export const LESSON_SEED_MIN = 3
/**
 * Weeks whose lessons appear for the first time, several at once. That is the timetable loading (a
 * week an older read stamped as empty, or a week further ahead), not a change, so it is read
 * silently. One or two lessons added to an empty week are still news.
 */
export const lessonSeedWeeks = (previous, next) => {
  const had = new Set((previous?.events || []).filter(isLesson).map((event) => weekMondayKey(event.start)).filter(Boolean))
  const count = new Map()
  for (const event of (next?.events || []).filter(isLesson)) {
    const week = weekMondayKey(event.start)
    if (week && !had.has(week)) count.set(week, (count.get(week) || 0) + 1)
  }
  return new Set([...count].filter(([, n]) => n >= LESSON_SEED_MIN).map(([week]) => week))
}
/** More lesson changes than this in one read is the timetable reloading, not news. */
export const TIMETABLE_BURST = 20

const lessonWeeksOf = (events = []) => new Set(events.filter(isLesson).map((event) => weekMondayKey(event.start)).filter(Boolean))

/**
 * A phone upload does not replace timetable weeks the server has read: for those weeks the server's
 * lessons and stamps stay. An older app only sees this week and would otherwise erase the rest, and
 * its rendered lessons differ in form from the scheduler's, which would read as changes.
 */
export const keepServerLessons = (previous, upload) => {
  const weeks = lessonWeeksOf(previous?.events)
  if (!weeks.size || !upload) return upload
  const events = [
    ...(upload.events || []).filter((event) => !isLesson(event) || !weeks.has(weekMondayKey(event.start))),
    ...(previous.events || []).filter((event) => isLesson(event) && weeks.has(weekMondayKey(event.start))),
  ]
  const stamps = (field) => {
    const out = { ...(upload[field] || {}) }
    for (const week of weeks) {
      if (previous?.[field]?.[week]) out[week] = previous[field][week]
      else delete out[week]
    }
    return out
  }
  return { ...upload, events, weekFetched: stamps('weekFetched'), weekRead: stamps('weekRead') }
}

/** Header a client sends when it reads absences with [ABSENCE_PARSER_VERSION] (points and open reports). */
export const ABSENCES_HEADER = 'x-kanti-absences'

/**
 * What an app before the points parser gets: the rows its own reader (`parseAbsencesByHeader`)
 * makes of the same page, with the same ids, so adopting the server copy and then reading
 * Schulnetz itself does not announce the same absences again. Points and quota are not part of it.
 */
export const legacyAbsenceView = (snapshot) => {
  if (!snapshot || !(Number(snapshot.absenceParser) >= ABSENCE_PARSER_VERSION)) return snapshot
  const absences = (snapshot.absences || []).map((row) => {
    const reason = row.pending ? '' : String(row.reason || '').split(' · ')[0]
    const subject = row.pending ? String(row.subject || '') : ''
    return {
      id: stableId('abs', row.dateFrom || '', reason, subject),
      dateFrom: row.dateFrom || '', dateTo: row.dateFrom || '',
      hourFrom: row.pending ? [row.hourFrom, row.hourTo].filter(Boolean).join(' - ') : '', hourTo: '',
      subject, reason, excused: false, acknowledged: false, status: '', excuseUntil: '',
    }
  })
  const { absenceQuota, absenceRemaining, absenceParser, ...rest } = snapshot
  return { ...rest, absences }
}

/** Header a client sends when its own notification diff handles every timetable week. */
/** Apps that want the grade version history send `X-Kanti-Grades: history`; older apps never see it. */
export const GRADES_HEADER = 'x-kanti-grades'
export const TIMETABLE_WEEKS_HEADER = 'x-kanti-timetable'
/** The school a snapshot upload was read from. Newer apps send it; the server refuses another school than the linked one. */
export const SCHOOL_HEADER = 'x-kanti-school'
/** Stored school addresses, compared only: a leading www., double and trailing slashes, index.php and letter case do not count. */
const schoolKey = (address) => String(address || '').toLowerCase().replace(/^(https?:\/\/)www\./u, '$1').replace(/(?<!:)\/{2,}/gu, '/').replace(/\/index\.php(?=\/|$)/u, '').replace(/\/+$/u, '')
export const sameSchool = (a, b) => schoolKey(a) === schoolKey(b)

/**
 * What an older app gets: this week's lessons, without the per-week "fetched" stamps of weeks with
 * lessons, so its own diff, which lacks the first-timetable rule, has nothing to announce. Other
 * weeks stay unread for it rather than looking free.
 */
export const legacySnapshotView = (snapshot, today = zurichToday()) => {
  if (!snapshot) return snapshot
  const current = weekMonday(today)
  const weeks = lessonWeeksOf(snapshot.events)
  if (!weeks.size) return snapshot
  const weekFetched = { ...(snapshot.weekFetched || {}) }
  const weekRead = { ...(snapshot.weekRead || {}) }
  for (const week of weeks) {
    delete weekFetched[week]
    if (week !== current) delete weekRead[week]
  }
  return {
    ...snapshot,
    events: (snapshot.events || []).filter((event) => !isLesson(event) || weekMondayKey(event.start) === current),
    weekFetched,
    weekRead,
  }
}

// ── Kanti+ im Browser ──────────────────────────────────────────────────────

const TAM_HOST = 'intranet.tam.ch'
const TAM_SLUG = /^[a-z0-9][a-z0-9-]{1,19}$/u
const TAM_RESERVED = new Set(['auth', 'themes', 'public', 'rest', 'js', 'css', 'img', 'images', 'default', 'logout'])

/** "https://intranet.tam.ch/bmz" for that URL, a deeper page of it or the bare school code; the app's tamSchoolRoot. */
export const tamSchoolRoot = (input) => {
  const raw = String(input ?? '').trim()
  if (!raw) return null
  let slug
  if (!raw.includes('/') && !raw.includes('.')) {
    slug = raw.toLowerCase()
  } else {
    let url
    try { url = new URL(raw.includes('://') ? raw : `https://${raw}`) } catch { return null }
    if (url.hostname.toLowerCase() !== TAM_HOST || url.protocol !== 'https:') return null
    slug = url.pathname.replace(/^\/+/u, '').split('/')[0].toLowerCase()
  }
  if (!TAM_SLUG.test(slug) || TAM_RESERVED.has(slug)) return null
  return `https://${TAM_HOST}/${slug}`
}

/** Target ids of the grades a change list announces; the app's newGradeTargetIds. */
export const newGradeTargetIds = (changes) => [...new Set((changes || [])
  .filter((change) => change?.category === 'grade' && !isNotificationProbe(change.id) && !isUnreleasedChange(change))
  .flatMap((change) => (Array.isArray(change.targetIds) && change.targetIds.length ? change.targetIds : String(change.targetId || '').split(',')))
  .map((id) => String(id).trim())
  .filter((id) => id && !id.includes(':')))]

const REVEAL_LEDGER_MAX = 2000
const ledgerIds = (list) => (Array.isArray(list) ? list : []).map((id) => String(id ?? '').trim()).filter((id) => /^[A-Za-z0-9_-]{1,64}$/u.test(id))

/**
 * Hidden-grade ledger shared by the app and the browser: ids that were hidden when they arrived and
 * ids that were revealed since. Both lists only grow (newest kept), so two devices merge without loss.
 */
export const mergeRevealLedger = (stored, incoming = {}) => {
  const keep = (before, added) => {
    const seen = new Set()
    const out = []
    for (const id of [...ledgerIds(before), ...ledgerIds(added)].reverse()) {
      if (seen.has(id)) continue
      seen.add(id)
      out.push(id)
    }
    return out.slice(0, REVEAL_LEDGER_MAX).reverse()
  }
  return {
    version: 1,
    hidden: keep(stored?.hidden, incoming.hidden),
    revealed: keep(stored?.revealed, incoming.revealed),
  }
}

/** Ids still hidden: hidden and never revealed. */
export const unrevealedGradeIds = (ledger) => {
  const revealed = new Set(ledgerIds(ledger?.revealed))
  return ledgerIds(ledger?.hidden).filter((id) => !revealed.has(id))
}

/**
 * The grades the browser receives. Every grade carries its target id. While hidden grades are on, a
 * hidden mark never leaves the server: the mark and its comment are withheld, and so is the school's
 * course average for that course, which would give the mark away.
 */
export const webGradeView = (grades, hiddenIds, guessGrades) => {
  const hidden = guessGrades ? new Set(hiddenIds || []) : new Set()
  const list = (grades || []).map((grade) => ({ ...grade, targetId: gradeTargetId(grade) }))
  const coveredCourses = new Set(list.filter((grade) => hidden.has(grade.targetId)).map(courseKeyOf))
  // The server's own website read builds a grade id from the course, date, topic and mark. A withheld row gets an id
  // without the mark (its target id, counted when two rows share it) so the id does not give the mark away.
  const seen = new Map()
  const markFreeId = (grade) => {
    const count = (seen.get(grade.targetId) || 0) + 1
    seen.set(grade.targetId, count)
    return count === 1 ? `hidden:${grade.targetId}` : `hidden:${grade.targetId}:${count}`
  }
  return list.map((grade) => {
    if (hidden.has(grade.targetId)) return { ...grade, id: markFreeId(grade), mark: null, comment: '', courseGrade: null, hidden: true }
    // A summary row (an average printed as a grade) of that course is withheld as well.
    if (coveredCourses.has(courseKeyOf(grade))) return isSummaryGrade(grade) ? { ...grade, id: markFreeId(grade), mark: null, courseGrade: null, withheld: true } : { ...grade, courseGrade: null }
    return grade
  })
}

/**
 * The grade history the browser receives. A track is hidden when the target id of the grade (as it
 * is now or as any earlier version) is still unrevealed: then every version's mark is withheld, also
 * for a removed grade. Same ids as webGradeView, so the browser never learns a hidden mark.
 */
export const webGradeHistoryView = (tracks, hiddenIds, guessGrades) => {
  const hidden = guessGrades ? new Set(hiddenIds || []) : new Set()
  return (Array.isArray(tracks) ? tracks : []).map((track) => (gradeTrackTargetIds(track).some((id) => hidden.has(id)) ? redactGradeTrack(track) : track))
}

// ---------------------------------------------------------------------------------------------
// Absence points (Absenzpunkte). Same parser and estimate as the app's AbsencePoints.kt; both run
// the cases in android/core/src/test/resources/schulnetz/absence-points-cases.json.
//
// The AKSA Absenzen page (pageid 21111) has the booked statement ("Absenzenauszug": points per row,
// quota) and the open reports (table#offeneAbsenzen: date, time, course, no points). An open report
// has no points yet, so they are estimated with the Absenzenreglement of the Alte Kantonsschule
// Aarau (from August 2026) until Schulnetz books the real entry.

export const ABSENCE_PARSER_VERSION = 2

const ABS_SWISS_DATE = /(\d{1,2})\.(\d{1,2})\.(\d{4})/u
const ABS_LEADING_DATE = /^\d{1,2}\.\d{1,2}\.\d{4}/u
const ABS_CLOCK = /([01]?\d|2[0-3]):([0-5]\d)/gu
const ABS_POINTS = /-?\d+(?:[.,]\d+)?/u

const absText = (raw) => String(raw ?? '').replace(/ /gu, ' ').replace(/\s+/gu, ' ').trim()
const absFold = (raw) => absText(raw).toLowerCase().replace(/ä/gu, 'ae').replace(/ö/gu, 'oe').replace(/ü/gu, 'ue').replace(/[^a-z0-9]+/gu, ' ').trim()
const absEntity = (raw) => String(raw).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (all, name) => {
  if (name[0] === '#') {
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
    return Number.isFinite(code) ? String.fromCodePoint(code) : all
  }
  return { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()] ?? all
})
const swissDayOf = (raw) => {
  const match = ABS_SWISS_DATE.exec(String(raw || ''))
  return match ? `${match[1].padStart(2, '0')}.${match[2].padStart(2, '0')}.${match[3]}` : ''
}
const absClock = (raw, index = 0) => {
  const match = [...String(raw || '').matchAll(ABS_CLOCK)][index]
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : ''
}
const BOOKED_LESSON = /^(\d{1,2})\.(\d{1,2})\.(\d{4}),?\s*von\s+(\d{1,2}:\d{2})\s+bis\s+(\d{1,2}:\d{2})(?:\s*,\s*(.+))?$/iu
/** One line of a booked absence's tooltip: "03.11.2026, von 08:00 bis 08:45, mat 2.1". */
const bookedLesson = (line) => {
  const match = BOOKED_LESSON.exec(absText(line))
  if (!match) return null
  const from = absClock(match[4])
  return { order: `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')} ${from.padStart(5, '0')}`, from, to: absClock(match[5]), course: absText(match[6] || '') }
}
const absPoints = (raw) => {
  const match = ABS_POINTS.exec(absText(raw).replace(/ /gu, ''))
  if (!match) return null
  const value = Number(match[0].replace(',', '.'))
  return Number.isFinite(value) ? value : null
}

/** Tables with their own rows and cells (colspan, th, text, lines split at <br>), nested tables kept apart. */
const absenceTables = (html) => {
  const tables = []
  const stack = []
  const BLOCK = /^<\/?(div|p|li|ul|ol|h\d|section)\b/iu
  // A hidden .mdl-tooltip after a value (the booked lessons behind the points) is kept apart in cell.tip, one entry per line.
  let tipDepth = 0
  for (const token of String(html || '').matchAll(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<[^>]+>|[^<]+/giu)) {
    const part = token[0]
    if (part.startsWith('<!--') || /^<(script|style)\b/iu.test(part)) continue
    const div = /^<(\/)?div\b/iu.exec(part)
    if (tipDepth > 0) {
      const tipCell = stack.at(-1)?.cell
      if (div) tipDepth += div[1] ? -1 : 1
      else if (/^<br\b/iu.test(part)) tipCell?.tip.push('')
      else if (!part.startsWith('<') && tipCell) tipCell.tip[tipCell.tip.length - 1] += absEntity(part)
      continue
    }
    if (div && !div[1] && /\bclass\s*=\s*["'][^"']*\bmdl-tooltip\b/iu.test(part)) {
      tipDepth = 1
      stack.at(-1)?.cell?.tip.push('')
      continue
    }
    const tag = /^<(\/)?(table|caption|tr|td|th|br)\b/iu.exec(part)
    const table = stack.at(-1)
    if (tag) {
      const close = Boolean(tag[1])
      const name = tag[2].toLowerCase()
      if (name === 'table') {
        if (close) stack.pop()
        else {
          const created = { id: /\sid\s*=\s*["']([^"']*)["']/iu.exec(part)?.[1] || '', caption: '', rows: [], inner: [], row: null, cell: null, inCaption: false, nested: Boolean(table) }
          if (table?.cell) table.cell.hasTable = true
          for (const outer of stack) outer.inner.push(created)
          tables.push(created)
          stack.push(created)
        }
      } else if (!table) continue
      else if (name === 'caption') table.inCaption = !close
      else if (name === 'tr') {
        table.cell = null
        table.row = close ? null : { cells: [] }
        if (table.row) table.rows.push(table.row)
      } else if (name === 'br') {
        if (table.cell) { table.cell.text += ' '; table.cell.lines.push('') }
        else if (table.inCaption) table.caption += ' '
      } else if (close) table.cell = null
      else if (table.row) {
        const span = Number(/\bcolspan\s*=\s*["']?(\d+)/iu.exec(part)?.[1] || 1)
        table.cell = { header: name === 'th', span: Math.min(20, Math.max(1, span || 1)), text: '', lines: [''], tip: [], hasTable: false }
        table.row.cells.push(table.cell)
      }
      continue
    }
    if (part.startsWith('<')) {
      if (table?.cell && BLOCK.test(part)) table.cell.text += ' '
      continue
    }
    if (!table) continue
    const value = absEntity(part)
    if (table.cell) {
      table.cell.text += value
      table.cell.lines[table.cell.lines.length - 1] += value
      // Text of a nested table also belongs to the cells that contain it (as in the app's reader).
      for (const outer of stack.slice(0, -1)) if (outer.cell) outer.cell.text += value
    } else if (table.inCaption) table.caption += value
  }
  return tables
}

const absColumns = (row) => {
  let at = 0
  return row.cells.map((cell) => {
    const column = { label: absText(cell.text), start: at, span: cell.span }
    at += cell.span
    return column
  })
}

const distinctAbsenceIds = (rows) => {
  const seen = new Map()
  return rows.map((row) => {
    const count = (seen.get(row.id) || 0) + 1
    seen.set(row.id, count)
    return count === 1 ? row : { ...row, id: `${row.id}-${count}` }
  })
}

/** The statement and open reports, or null when the page has neither table. */
export const parseAbsenceStatement = (html) => {
  if (!html) return null
  let read = false
  let quota = null
  let remaining = null
  const booked = []
  const open = []
  for (const table of absenceTables(html)) {
    if (table.nested) continue
    const headerRow = table.rows.find((row) => row.cells.some((cell) => cell.header))
    if (!headerRow) continue
    const header = absColumns(headerRow)
    const labels = header.map((column) => absFold(column.label))
    const caption = absFold(table.caption)
    const openTable = table.id === 'offeneAbsenzen' || caption.includes('offene absenzmeldungen') ||
      (labels.includes('datum') && labels.includes('zeit') && labels.includes('kurs'))
    const pointsAt = labels.findIndex((label) => label.startsWith('absenzpunkte') || label === 'punkte')
    const statementTable = !openTable && labels[0] === 'datum von' && pointsAt >= 0
    if (!openTable && !statementTable) continue
    read = true
    const body = table.rows.slice(table.rows.indexOf(headerRow) + 1)
    if (openTable) {
      const at = (name, fallback) => (labels.indexOf(name) >= 0 ? labels.indexOf(name) : fallback)
      const dateAt = at('datum', 0)
      const timeAt = at('zeit', 1)
      const courseAt = at('kurs', 2)
      for (const row of body) {
        const cells = row.cells.map((cell) => absText(cell.text))
        if (!ABS_LEADING_DATE.test(cells[dateAt] || '')) continue
        const day = swissDayOf(cells[dateAt])
        const time = cells[timeAt] || ''
        const course = cells[courseAt] || ''
        open.push({
          id: stableId('abs-open', day, time, course),
          dateFrom: day, dateTo: day, hourFrom: absClock(time, 0), hourTo: absClock(time, 1),
          subject: course, reason: '', excused: false, acknowledged: false, status: 'offen', excuseUntil: '', pending: true,
        })
      }
      continue
    }
    const headerSpan = header.reduce((sum, column) => sum + column.span, 0)
    const point = header[pointsAt]
    const reasonColumn = header.find((column) => absFold(column.label).startsWith('grund'))
    for (const row of body) {
      const cells = row.cells
      const laid = absColumns(row)
      if (!laid.length) continue
      const firstText = absText(cells[0].text)
      const day = swissDayOf(firstText)
      if (!day || cells.length < 3) continue
      const rowSpan = laid.reduce((sum, column) => sum + column.span, 0)
      const shift = rowSpan > headerSpan ? rowSpan - headerSpan : 0
      const cellAt = (column) => {
        const index = laid.findIndex((item) => column >= item.start && column < item.start + item.span)
        return index >= 0 ? cells[index] : null
      }
      const pointsCell = cellAt(point.start + shift)
      let points = pointsCell ? absPoints(pointsCell.text) : null
      if (points == null) {
        const numbers = cells.slice(2).map((cell) => absText(cell.text)).filter((text) => !ABS_SWISS_DATE.test(text)).map(absPoints).filter((value) => value != null)
        points = numbers.length ? numbers.at(-1) : null
      }
      let reason = ''
      if (reasonColumn) {
        const covered = []
        for (let column = reasonColumn.start; column < reasonColumn.start + reasonColumn.span; column += 1) {
          const cell = cellAt(column)
          if (cell && !covered.includes(cell)) covered.push(cell)
        }
        reason = covered.map((cell) => absText(cell.text)).filter(Boolean).join(' · ')
      }
      const toText = absText(cells[1]?.text || '')
      const lessons = cells.flatMap((cell) => cell.tip).map(bookedLesson).filter(Boolean).sort((a, b) => a.order.localeCompare(b.order))
      booked.push({
        id: stableId('abs', firstText, toText, reason),
        dateFrom: day,
        dateTo: swissDayOf(toText) || day,
        hourFrom: absClock(firstText) || lessons[0]?.from || '',
        hourTo: absClock(toText) || lessons.at(-1)?.to || '',
        subject: [...new Set(lessons.map((lesson) => lesson.course).filter(Boolean))].join(', '),
        reason, excused: false, acknowledged: true, status: 'gebucht', excuseUntil: '', points,
      })
    }
    // The footer (a nested table): "Kontingent:<br>Verbleibendes Kontingent:" next to "30<br>30".
    for (const cellRow of [...table.rows, ...table.inner.flatMap((inner) => inner.rows)]) {
      cellRow.cells.forEach((cell, index) => {
        if (!cell.text.includes('Kontingent') || cell.hasTable) return
        const lines = cell.lines.map(absText).filter(Boolean)
        const values = (cellRow.cells[index + 1]?.lines || []).map(absText).filter(Boolean).map(absPoints).filter((value) => value != null)
        lines.forEach((line, at) => {
          const colon = line.indexOf(':')
          const inline = colon >= 0 ? absPoints(line.slice(colon + 1)) : null
          const value = inline ?? values[at] ?? null
          const key = absFold(colon >= 0 ? line.slice(0, colon) : line)
          if (key === 'kontingent') quota = value ?? quota
          else if (key === 'verbleibendes kontingent') remaining = value ?? remaining
        })
      })
    }
  }
  if (!read) return null
  return { absences: [...distinctAbsenceIds(booked), ...distinctAbsenceIds(open)], quota, remaining, read: true }
}

/**
 * The start page (pageid 1) lists the absences still to be excused: "Abwesend von | Abwesend bis | Entschuldigen bis".
 * The Absenzen page has no deadline column, so this is the only place Schulnetz shows it. `[{dateFrom, dateTo, until}]`.
 */
export const parseStartExcuseDeadlines = (html) => {
  if (!html) return []
  const found = []
  for (const table of absenceTables(html)) {
    const headerRow = table.rows.find((row) => row.cells.some((cell) => cell.header))
    if (!headerRow) continue
    const labels = headerRow.cells.map((cell) => absFold(cell.text))
    const fromAt = labels.indexOf('abwesend von')
    const toAt = labels.indexOf('abwesend bis')
    const untilAt = labels.findIndex((label) => label.startsWith('entschuldigen bis'))
    if (fromAt < 0 || untilAt < 0) continue
    for (const row of table.rows.slice(table.rows.indexOf(headerRow) + 1)) {
      const cells = row.cells.map((cell) => absText(cell.text))
      const dateFrom = swissDayOf(cells[fromAt])
      const until = swissDayOf(cells[untilAt])
      if (!dateFrom || !until) continue
      found.push({ dateFrom, dateTo: swissDayOf(cells[toAt]) || dateFrom, until })
    }
  }
  return found
}

/** [absences] with the start page's excuse deadline on every unexcused absence of the same days that has none yet. */
export const withExcuseDeadlines = (absences, deadlines) => {
  if (!deadlines?.length) return absences
  return (absences || []).map((absence) => {
    if (absence.excused || absence.excuseUntil) return absence
    const from = swissDayOf(absence.dateFrom)
    const to = swissDayOf(absence.dateTo) || from
    const match = deadlines.find((deadline) => deadline.dateFrom === from && deadline.dateTo === to)
    return match ? { ...absence, excuseUntil: match.until } : absence
  })
}

/** The Absenzen page: `{absences, quota, remaining, read}`; `read` is false when it showed neither table. */
export const readAbsenceStatement = (html) => {
  if (!html || sessionProblem('', html)) return { absences: [], quota: null, remaining: null, read: false }
  return parseAbsenceStatement(html) || { absences: [], quota: null, remaining: null, read: false }
}

/** [next] when it read the page or brought rows; otherwise the stored absences with their quota. */
export const keepAbsenceRead = (previous, next) => {
  if (Number(next?.absenceParser) >= ABSENCE_PARSER_VERSION) return next
  if ((next?.absences || []).length && !(Number(previous?.absenceParser) >= ABSENCE_PARSER_VERSION)) return next
  return {
    ...next,
    absences: previous?.absences || [],
    absenceQuota: previous?.absenceQuota ?? null,
    absenceRemaining: previous?.absenceRemaining ?? null,
    absenceParser: Number(previous?.absenceParser) || 0,
  }
}

/** The first read with the points parser gives rows new ids: a baseline, not news. */
export const absenceSeedRead = (previous, next) =>
  !(Number(previous?.absenceParser) >= ABSENCE_PARSER_VERSION) && Number(next?.absenceParser) >= ABSENCE_PARSER_VERSION

const INSTRUMENT_WORDS = /(?<![\p{L}])(instrument\p{L}*|klavier|piano|gitarre|e-gitarre|e-bass|violine|geige|viola|bratsche|cello|violoncello|kontrabass|querflöte|blockflöte|flöte|oboe|fagott|klarinette|saxophon|saxofon|trompete|posaune|waldhorn|horn|tuba|schlagzeug|perkussion|harfe|orgel|akkordeon|gesang|sologesang|sologesangsunterricht|stimmbildung|einzelunterricht|einzellektion)(?![\p{L}])/iu
const SPECIAL_WORDS = /(projektwoche|projekttag|klassenwoche|sonderwoche|studienwoche|spezialwoche|arbeitswoche|sporttag|sportwoche|exkursion|studienreise|maturareise|klassenlager|skilager|schneesportlager|lager|schulreise|besuchstag|ausflug)/iu

const absMinutes = (clock) => {
  const match = /([01]?\d|2[0-3]):([0-5]\d)/u.exec(String(clock || ''))
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}
const absDay = (raw) => eventDate(raw) || null
const epochDay = (iso) => {
  const [year, month, day] = iso.split('-').map(Number)
  return Math.round(Date.UTC(year, month - 1, day) / 86400000)
}
const absOverlap = (aFrom, aTo, bFrom, bTo) => aFrom < bTo && bFrom < aTo
const absWords = (event) => [event.courseName, event.courseId, event.text, event.timetableText].map((value) => String(value || '')).join(' ').toLowerCase()
const compareNullable = (a, b) => (a === b ? 0 : a == null ? -1 : b == null ? 1 : a < b ? -1 : 1)

/**
 * Booked points, the estimate for open reports and the remaining quota (see AbsencePoints.kt):
 * n lessons without an attended lesson in between cost n + 1 (free periods, cancelled lessons and
 * the night are no interruption; a weekend is), an instrumental lesson alone 3, a block with an
 * announced exam 10 (at most 10 per day), special days 5 (half) or 9 (full). Without a time or a
 * timetable a report is 1 + 1. A report on a day with a booked entry is booked.
 */
export const absenceTally = (snapshot) => {
  const absences = Array.isArray(snapshot?.absences) ? snapshot.absences : []
  const pending = absences.filter((item) => item?.pending)
  const booked = absences.filter((item) => item && !item.pending && Number.isFinite(item.points))
  const quota = Number.isFinite(snapshot?.absenceQuota) ? snapshot.absenceQuota : null
  const shownRemaining = Number.isFinite(snapshot?.absenceRemaining) ? snapshot.absenceRemaining : null
  const bookedPoints = quota != null && shownRemaining != null ? Math.max(0, quota - shownRemaining) : booked.reduce((sum, item) => sum + (item.points || 0), 0)

  const slots = pending.map((absence, index) => {
    let from = absMinutes(absClock(absence.hourFrom))
    let to = absMinutes(absClock(absence.hourTo))
    if (to == null && absClock(absence.hourFrom, 1)) to = absMinutes(absClock(absence.hourFrom, 1))
    if (from != null && to != null && to <= from) { from = null; to = null }
    const lessons = from != null && to != null && to > from ? Math.max(1, Math.round((to - from + 5) / 50)) : 1
    return { index, absence, date: absDay(absence.dateFrom), from, to, lessons }
  })
  const events = Array.isArray(snapshot?.events) ? snapshot.events : []
  const examList = Array.isArray(snapshot?.exams) ? snapshot.exams : []
  const lessons = events.filter((event) => isLesson(event) && !isCancelled(event)).map((event) => {
    const date = absDay(event.start)
    const from = absMinutes(schulnetzClock(event.start))
    if (!date || from == null) return null
    const end = absMinutes(schulnetzClock(event.end))
    return { event, date, from, to: end != null && end > from ? end : from + 45 }
  }).filter(Boolean)
  const lessonWeeks = new Set(lessons.map((lesson) => weekMonday(lesson.date)))
  const exams = [...examList.filter((event) => String(event.eventType || '').toLowerCase() === 'exam' || isExamLike(event)), ...events.filter((event) => isExamLike(event))]
    .filter((event) => !isCancelled(event))
  const appointments = [...events, ...examList].filter((event) => !isLesson(event) && !isExamLike(event) && String(event.eventType || '').toLowerCase() !== 'exam')

  const lessonsAt = (slot) => (slot.date && slot.from != null && slot.to != null
    ? lessons.filter((lesson) => lesson.date === slot.date && absOverlap(lesson.from, lesson.to, slot.from, slot.to)) : [])
  const bookedCovers = (slot) => {
    if (!slot.date) return false
    return booked.some((entry) => {
      const start = absDay(entry.dateFrom)
      if (!start) return false
      const endDay = absDay(entry.dateTo)
      const end = endDay && endDay >= start ? endDay : start
      if (slot.date < start || slot.date > end) return false
      const bFrom = absMinutes(entry.hourFrom)
      const bTo = absMinutes(entry.hourTo)
      if (start === end && bFrom != null && bTo != null && bTo > bFrom && slot.from != null && slot.to != null) return absOverlap(bFrom, bTo, slot.from, slot.to)
      return true
    })
  }
  const special = (slot) => {
    if (!slot.date) return false
    if (SPECIAL_WORDS.test(String(slot.absence.subject || ''))) return true
    if (lessonsAt(slot).length || slot.from == null) return false
    return appointments.some((event) => {
      if (absDay(event.start) !== slot.date || !SPECIAL_WORDS.test(absWords(event))) return false
      const from = absMinutes(schulnetzClock(event.start))
      const to = absMinutes(schulnetzClock(event.end))
      return from == null || to == null || from === to || absOverlap(from, to, slot.from, slot.to ?? slot.from)
    })
  }
  const examAt = (slot) => {
    if (!slot.date) return false
    const course = String(slot.absence.subject || '').trim().toLowerCase()
    const courses = [...new Set([course, ...lessonsAt(slot).map((lesson) => String(lesson.event.courseName || '').trim().toLowerCase())].filter((value) => value.length >= 2))]
    return exams.some((exam) => {
      if (absDay(exam.start) !== slot.date) return false
      const from = absMinutes(schulnetzClock(exam.start))
      const to = absMinutes(schulnetzClock(exam.end))
      if (from != null && to != null && to > from) {
        return slot.from != null && slot.to != null ? absOverlap(from, to, slot.from, slot.to) : courses.some((value) => absWords(exam).includes(value))
      }
      return courses.some((value) => absWords(exam).includes(value))
    })
  }
  const instrumental = (slot) => INSTRUMENT_WORDS.test(String(slot.absence.subject || '')) || lessonsAt(slot).some((lesson) => INSTRUMENT_WORDS.test(absWords(lesson.event)))

  const estimates = {}
  let block = 0
  let estimated = 0
  const assign = (group, points, rule) => {
    const lessonCount = group.reduce((sum, slot) => sum + slot.lessons, 0)
    group.forEach((slot, at) => { estimates[slot.absence.id] = { points, lessons: lessonCount, reports: group.length, rule, block, first: at === 0 } })
    estimated += points
    block += 1
  }
  const open = slots.filter((slot) => {
    if (!bookedCovers(slot)) return true
    estimates[slot.absence.id] = { points: 0, lessons: slot.lessons, reports: 1, rule: 'booked', block: -1, first: true }
    return false
  })
  const specials = open.filter(special)
  const known = open.filter((slot) => !specials.includes(slot) && slot.date && slot.from != null && slot.to != null && lessonWeeks.has(weekMonday(slot.date)))
  const fallback = open.filter((slot) => !specials.includes(slot) && !known.includes(slot))
  const missed = slots.filter((slot) => slot.date && slot.from != null && slot.to != null)
  const attended = lessons.filter((lesson) => !missed.some((slot) => slot.date === lesson.date && absOverlap(slot.from, slot.to, lesson.from, lesson.to)))
  const inChain = (a, b) => {
    if (!a.date || !b.date || weekMonday(a.date) !== weekMonday(b.date) || a.to == null || b.from == null) return false
    const aEnd = epochDay(a.date) * 1440 + a.to
    const bStart = epochDay(b.date) * 1440 + b.from
    return !attended.some((lesson) => {
      const start = epochDay(lesson.date) * 1440 + lesson.from
      return start >= aEnd && start < bStart
    })
  }
  const ordered = [...known].sort((a, b) => compareNullable(a.date, b.date) || compareNullable(a.from, b.from) || a.index - b.index)
  const chains = []
  for (const slot of ordered) {
    const last = chains.at(-1)?.at(-1)
    if (last && inChain(last, slot)) chains.at(-1).push(slot)
    else chains.push([slot])
  }
  const byDay = new Map()
  for (const slot of specials) byDay.set(slot.date, [...(byDay.get(slot.date) || []), slot])
  const items = [...chains.map((group) => [group, 'chain']), ...[...byDay.values()].map((group) => [group, 'special']), ...fallback.map((slot) => [[slot], 'fallback'])]
  items.sort(([a], [b]) => compareNullable(a[0].date, b[0].date) || ((a[0].from ?? -1) - (b[0].from ?? -1)) || a[0].index - b[0].index)
  const examDay = new Map()
  for (const [group, kind] of items) {
    if (kind === 'special') {
      const froms = group.map((slot) => slot.from).filter((value) => value != null)
      const tos = group.map((slot) => slot.to).filter((value) => value != null)
      const from = froms.length ? Math.min(...froms) : null
      const to = tos.length ? Math.max(...tos) : null
      const fullDay = group.some((slot) => slot.from == null || slot.to == null) || (from != null && to != null && from < 12 * 60 && to > 13 * 60)
      assign(group, fullDay ? 9 : 5, 'special')
    } else if (kind === 'fallback') {
      assign(group, group.reduce((sum, slot) => sum + slot.lessons, 0) + 1, 'fallback')
    } else {
      const examSlot = group.find(examAt)
      if (examSlot) {
        const used = examDay.get(examSlot.date) || 0
        const points = Math.min(10, Math.max(0, 10 - used))
        examDay.set(examSlot.date, used + points)
        assign(group, points, 'exam')
      } else if (group.every(instrumental)) assign(group, 3 * group.length, 'instrument')
      else assign(group, group.reduce((sum, slot) => sum + slot.lessons, 0) + 1, 'lessons')
    }
  }
  const remaining = shownRemaining != null ? shownRemaining - estimated : quota != null ? quota - bookedPoints - estimated : null
  return { quota, booked: bookedPoints, estimated, remaining, total: bookedPoints + estimated, openReports: pending.length, estimates }
}

/** "3", "2,5": German number for notices. */
export const pointsText = (value) => {
  const rounded = Math.round(value * 10) / 10
  return Math.abs(rounded - Math.round(rounded)) < 1e-9 ? String(Math.round(rounded)) : String(rounded).replace('.', ',')
}

/** Notice body for a new absence; the app builds the same text (AbsencePoints.kt `absenceNoticeBody`). */
export const absenceNoticeBody = (absence, tally) => {
  const whenText = [absence.dateFrom, absence.hourFrom].filter(Boolean).join(' ')
  const left = tally?.quota != null && tally?.remaining != null ? `Kontingent noch ${pointsText(tally.remaining)} von ${pointsText(tally.quota)}` : ''
  let parts
  if (absence.pending) {
    const estimate = tally?.estimates?.[absence.id]
    parts = [absence.subject || 'Absenz', whenText, 'Absenzmeldung offen', estimate && estimate.rule !== 'booked' ? `geschätzt ${estimate.points} Punkte` : '', left]
  } else if (Number.isFinite(absence.points)) {
    parts = [absence.reason || 'Absenz', whenText, `${pointsText(absence.points)} Punkte gebucht`, left]
  } else {
    parts = [absence.subject || 'Absenz', whenText, absence.reason, absence.excused ? 'entschuldigt' : 'nicht entschuldigt']
  }
  return parts.filter(Boolean).join(' · ')
}

// ---------------------------------------------------------------------------------------------
// When the server reads Schulnetz. News should reach the phone within a few minutes on school days
// without loading Schulnetz (or the server) at night, on weekends or in holidays. Strictly read-only
// as before: every read is the same GET sequence.

/** School days, 06:00–22:00 Europe/Zurich: the configured base (FANOTES_SCHULNETZ_POLL_MS), kept within 2–5 minutes. */
export const POLL_SCHOOL_MIN_MS = 2 * 60_000
export const POLL_SCHOOL_MAX_MS = 5 * 60_000
export const POLL_SCHOOL_DEFAULT_MS = 150_000
/** Saturday and Sunday daytime. */
export const POLL_WEEKEND_MS = 15 * 60_000
/** 22:00–06:00 and school holidays. */
export const POLL_QUIET_MS = 30 * 60_000
/** Failed reads back off exponentially up to this. */
export const POLL_MAX_BACKOFF_MS = 60 * 60_000
/** Each wait varies by up to this share either way, so accounts never line up into bursts. */
export const POLL_JITTER = 0.2
/** At least this long between two accounts' reads in one round. */
export const POLL_SPACING_MS = 5_000

const zurichParts = (now) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Zurich', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((part) => [part.type, part.value]))
  return { weekday: parts.weekday, hour: Number(parts.hour), minute: Number(parts.minute) }
}

/**
 * school, weekend, night or holiday for [now] (Europe/Zurich). A holiday is a day inside one of the
 * snapshot's vacations, or a week the timetable was read for and that has no lessons.
 */
export const pollPhase = (now, snapshot = null) => {
  const { weekday, hour } = zurichParts(now)
  if (hour < 6 || hour >= 22) return 'night'
  if (weekday === 'Sat' || weekday === 'Sun') return 'weekend'
  const today = zurichToday(now)
  const vacation = (snapshot?.vacations || []).some((item) => {
    const start = eventDate(item?.start || '')
    const end = eventDate(item?.end || '') || start
    return start && today >= start && today <= end
  })
  if (vacation) return 'holiday'
  const monday = weekMonday(today)
  const lessons = (snapshot?.events || []).some((event) => isLesson(event) && weekMondayKey(event.start) === monday)
  if (snapshot?.weekRead?.[monday] && !lessons) return 'holiday'
  return 'school'
}

/**
 * Milliseconds until the account's next read. [failures] consecutive failed reads double the wait
 * (at most an hour). The last night hour never waits past 06:00, so the school day starts fresh.
 */
export const pollDelayMs = ({ now = new Date(), snapshot = null, failures = 0, baseMs = POLL_SCHOOL_DEFAULT_MS, random = Math.random } = {}) => {
  const phase = pollPhase(now, snapshot)
  const school = Math.min(POLL_SCHOOL_MAX_MS, Math.max(POLL_SCHOOL_MIN_MS, Number(baseMs) || POLL_SCHOOL_DEFAULT_MS))
  let wait = phase === 'school' ? school : phase === 'weekend' ? POLL_WEEKEND_MS : POLL_QUIET_MS
  if (failures > 0) wait = Math.min(POLL_MAX_BACKOFF_MS, wait * 2 ** Math.min(failures, 6))
  wait = Math.round(wait * (1 + (random() * 2 - 1) * POLL_JITTER))
  const { weekday, hour, minute } = zurichParts(now)
  if (failures === 0 && hour === 5 && weekday !== 'Sat' && weekday !== 'Sun') {
    const untilSix = (60 - minute) * 60_000
    wait = Math.min(wait, untilSix + Math.round(random() * 60_000))
  }
  return Math.max(30_000, wait)
}

/**
 * The grade promise: a new grade reaches the phone within 10 minutes of appearing in Schulnetz, every
 * day and every hour. Between full reads each account gets a grade check (start page and grades page,
 * GET only) at most every 3.5 min ±12.5 % (≤ 4 min), with no backoff, so even with a scheduler tick
 * (15 s), a queue of accounts, a sign-in refresh and the push there is room left in the 10 minutes.
 */
const NETWORK_ERROR_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH',
  'EPIPE', 'ECONNABORTED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT', 'ABORT_ERR',
])

const walkError = (error, visit) => {
  const seen = new Set()
  const queue = [error]
  while (queue.length) {
    const current = queue.shift()
    if (!current || typeof current !== 'object' || seen.has(current)) continue
    seen.add(current)
    visit(current)
    if (current.cause) queue.push(current.cause)
    if (Array.isArray(current.errors)) queue.push(...current.errors)
  }
}

const safeErrorToken = (value) => String(value || '').slice(0, 40).replace(/[^A-Za-z0-9_-]/g, '')

/**
 * A poll failure as a log token and a health counter. Network failures (DNS, reset, timeout,
 * HTTP 5xx) are not code bugs. The token never includes the message, so a URL, a cookie or a
 * token that the runtime put in the message stays out of the log.
 */
export const describePollError = (error) => {
  const codes = []
  let name = 'error'
  let status = 0
  let stage = ''
  walkError(error, (current) => {
    if (typeof current.code === 'string' && current.code) codes.push(current.code)
    if (typeof current.name === 'string' && current.name && name === 'error') name = current.name
    const currentStatus = Number(current.status)
    if (!status && Number.isInteger(currentStatus) && currentStatus >= 400 && currentStatus <= 599) status = currentStatus
    if (!stage && typeof current.stage === 'string' && /^[a-z0-9-]{1,24}$/iu.test(current.stage)) stage = current.stage
  })
  const networkCode = codes.find((code) => NETWORK_ERROR_CODES.has(code))
  const timeout = name === 'TimeoutError' || name === 'AbortError'
  const caused = Boolean(error?.cause || (Array.isArray(error?.errors) && error.errors.length))
  const http = status ? `http-${status}` : ''
  let kind = 'code'
  let code = safeErrorToken(networkCode || codes[0] || http || name) || 'error'
  if (networkCode || timeout || (status >= 500 && status <= 599)) kind = 'network'
  // Node's fetch rejects with TypeError and a cause. A TypeError with no cause is our own code.
  else if (name === 'TypeError' && caused) kind = 'network'
  if (timeout && !networkCode) code = name === 'AbortError' ? 'ABORT_ERR' : 'ETIMEDOUT'
  if (!networkCode && !timeout && http && status >= 500) code = http
  return { kind, code, ...(stage ? { stage } : {}) }
}

export const tagErrorStage = (stage, error) => {
  if (error && typeof error === 'object' && !error.stage) error.stage = stage
  return error
}

export const GRADE_SLA_MS = 10 * 60_000
export const GRADE_CHECK_MS = 210_000
export const GRADE_CHECK_JITTER = 0.125
/** Restart stagger. Empty account directories sort first; the cap keeps a grade check inside the promise. */
export const INITIAL_POLL_STAGGER_MS = 10_000
export const INITIAL_POLL_STAGGER_CAP_MS = 60_000
export const INITIAL_GRADE_STAGGER_CAP_MS = 30_000
export const gradeCheckDelayMs = (random = Math.random) => Math.round(GRADE_CHECK_MS * (1 + (random() * 2 - 1) * GRADE_CHECK_JITTER))

/** Nearest-rank percentile of an ascending list. An empty list has no value. */
export const latencyPercentile = (sorted, fraction) => {
  if (!sorted?.length) return null
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return sorted[index]
}

/**
 * Due-time scheduler for the poller. [tick] reads every account whose time has come, one after the
 * other with [spacingMs] between them, and plans each next read with [pollDelayMs]. New accounts
 * start staggered, so a restart is not a burst.
 */
export const createPollScheduler = ({ listAccounts, pollAccount, readSnapshot, now = () => new Date(), baseMs = POLL_SCHOOL_DEFAULT_MS, random = Math.random, spacingMs = POLL_SPACING_MS, sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)), log = () => {}, onPollError = () => {} }) => {
  const due = new Map()
  const gradeDue = new Map()
  const failures = new Map()
  const pollErrors = { network: 0, code: 0, codes: new Map() }
  const tick = async () => {
    const accounts = await listAccounts()
    const started = now().getTime()
    accounts.forEach((accountId, index) => {
      if (!due.has(accountId)) due.set(accountId, started + Math.min(index * INITIAL_POLL_STAGGER_MS, INITIAL_POLL_STAGGER_CAP_MS))
      if (!gradeDue.has(accountId)) gradeDue.set(accountId, started + Math.min(index * INITIAL_POLL_STAGGER_MS, INITIAL_GRADE_STAGGER_CAP_MS))
    })
    for (const accountId of [...due.keys()]) if (!accounts.includes(accountId)) { due.delete(accountId); gradeDue.delete(accountId); failures.delete(accountId) }
    let polled = 0
    // Only reads that reached Schulnetz are spaced apart; an identity without a link is skipped at once.
    let contacted = false
    for (const accountId of accounts) {
      if (!dueKind(accountId)) continue
      if (contacted && spacingMs > 0) await sleep(spacingMs)
      // Checked again after the pause: a read the user asked for (runNow) may have moved this account on.
      const kind = dueKind(accountId)
      if (!kind) continue
      polled += 1
      const { contacted: reached } = await run(accountId, kind === 'full')
      contacted = reached
    }
    return polled
  }

  const dueKind = (accountId) => {
    const at = now().getTime()
    if (due.get(accountId) <= at) return 'full'
    if (gradeDue.get(accountId) <= at) return 'grades'
    return ''
  }

  /** One read and the account's next times. A read that found its data fresh already (result.fresh) moves nothing. */
  const run = async (accountId, full, extra = {}) => {
    let failed = false
    let contacted = false
    let result = null
    try {
      result = await pollAccount(accountId, full ? { ...extra } : { gradesOnly: true, ...extra })
      failed = Boolean(result?.failed)
      contacted = !result?.skipped && !result?.fresh
    } catch (error) {
      failed = true
      contacted = true
      result = { failed: true }
      const described = describePollError(error)
      pollErrors[described.kind] += 1
      pollErrors.codes.set(described.code, (pollErrors.codes.get(described.code) || 0) + 1)
      const where = described.stage ? ` stage=${described.stage}` : ''
      log('warn', `Konto ${accountId.slice(0, 8)} nicht aktualisiert (${described.kind} ${described.code}${where})`)
      try { onPollError(described) } catch { /* the counter must not hide the failed read */ }
    }
    if (result?.fresh) return { result, contacted }
    // Grade checks never back off: the 10-minute promise holds through a failing read.
    gradeDue.set(accountId, now().getTime() + gradeCheckDelayMs(random))
    if (!full) return { result, contacted }
    const count = failed ? (failures.get(accountId) || 0) + 1 : 0
    failures.set(accountId, count)
    const snapshot = await readSnapshot(accountId).catch(() => null)
    due.set(accountId, now().getTime() + pollDelayMs({ now: now(), snapshot, failures: count, baseMs, random }))
    return { result, contacted }
  }

  /**
   * A full read of [accountId] now, outside the round (pull-to-refresh). It takes the place of the
   * account's next planned read: both next times start from now, so asking never adds load on top of
   * the schedule. [options] go to pollAccount (freshWithinMs: no read when the last one is that new).
   */
  const runNow = async (accountId, options = {}) => {
    const { result } = await run(accountId, true, options)
    return result
  }

  /** The next round reads [accountId] in full (after a new sign-in, so fresh data does not wait for the plan). */
  const readSoon = (accountId) => {
    const at = now().getTime()
    due.set(accountId, at)
    gradeDue.set(accountId, at)
  }

  return { tick, runNow, readSoon, due, gradeDue, failures, pollErrors }
}

/** A web sign-in that ended is tried again with the stored Microsoft cookies at most this often. */
export const SIGN_IN_RETRY_MS = 60 * 60 * 1000

/** True when a signed-out web link may try its stored cookies again ([lastRetryAt]: ISO time or empty). */
export const signInRetryDue = (lastRetryAt, nowMs) => {
  const last = Date.parse(String(lastRetryAt || ''))
  if (!Number.isFinite(last) || nowMs < last) return true
  return nowMs - last >= SIGN_IN_RETRY_MS
}

/**
 * While a web sign-in stays broken, the server asks the phone again to repair it silently (a "heal"
 * data push, FCM only: the phone reads Schulnetz with its own sign-in and hands over fresh cookies).
 * The first "reauth" push is ask number zero; the gaps after it grow and stop growing at 12 hours.
 */
export const HEAL_ASK_GAPS_MS = [60, 120, 240, 480, 720].map((minutes) => minutes * 60_000)
/** Asks go out between these Zurich hours only (never at night). */
export const HEAL_ASK_FIRST_HOUR = 7
export const HEAL_ASK_LAST_HOUR = 21

/**
 * True when the phone should be asked again. [askedAt]: ISO time of the last ask (the "reauth" push
 * or the last "heal"); empty for a link that signed out before asks were counted, which is asked at
 * once (in the day). [asks]: heal pushes sent since. A clock that went back never blocks an ask.
 */
export const healAskDue = ({ askedAt = '', asks = 0, nowMs }) => {
  const { hour } = zurichParts(new Date(nowMs))
  if (hour < HEAL_ASK_FIRST_HOUR || hour >= HEAL_ASK_LAST_HOUR) return false
  const last = Date.parse(String(askedAt || ''))
  if (!Number.isFinite(last) || nowMs < last) return true
  const index = Math.min(Math.max(0, Math.floor(Number(asks) || 0)), HEAL_ASK_GAPS_MS.length - 1)
  return nowMs - last >= HEAL_ASK_GAPS_MS[index]
}

/** A pull-to-refresh read is skipped when the server's last full read is younger than this (the school-day read gap). */
export const READ_NOW_FRESH_MS = 2 * 60_000
/** At most this many pull-to-refresh reads run at once on the server; the poller is not counted. */
export const READ_NOW_CONCURRENCY = 2
/** A pull waits this long for a free slot before it answers busy. */
export const READ_NOW_WAIT_MS = 5_000

/** Counting gate: enter(waitMs) resolves to an idempotent release function, or null when no slot freed in time. */
export const createReadGate = ({ limit = READ_NOW_CONCURRENCY } = {}) => {
  let active = 0
  const waiters = []
  const slot = () => {
    let released = false
    return () => {
      if (released) return
      released = true
      // A freed slot goes straight to the next waiter.
      const next = waiters.shift()
      if (next) { clearTimeout(next.timer); next.resolve(slot()) } else active -= 1
    }
  }
  const enter = (waitMs) => {
    if (active < limit) { active += 1; return Promise.resolve(slot()) }
    return new Promise((resolveEnter) => {
      const waiter = { resolve: resolveEnter, timer: null }
      waiter.timer = setTimeout(() => {
        waiters.splice(waiters.indexOf(waiter), 1)
        resolveEnter(null)
      }, Math.max(0, Number(waitMs) || 0))
      waiters.push(waiter)
    })
  }
  return { enter, get active() { return active }, get waiting() { return waiters.length } }
}
