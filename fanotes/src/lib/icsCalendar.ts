import {
  addDays,
  addMonths,
  cleanNthWeekdays,
  createEvent,
  dateKey,
  lastInstanceStartOnOrBefore,
  nthInstanceStart,
  parseDateKey,
  parseWall,
  sanitizeCalendarDocument,
  startOfDay,
  type CalendarDocument,
  type CalendarEvent,
  type NthWeekday,
  type RecurrenceFreq,
} from './calendarModel'

const unfold = (value: string) => value.replace(/\r\n/gu, '\n').replace(/\n[ \t]/gu, '')

const icsEscape = (value: string) => value
  .replace(/\\/gu, '\\\\')
  .replace(/\n/gu, '\\n')
  .replace(/,/gu, '\\,')
  .replace(/;/gu, '\\;')

/** One pass, so a written `\\n` stays a backslash plus n instead of becoming a newline. */
const icsUnescape = (value: string) => value.replace(/\\(.)/gu, (_match, char: string) => (
  char === 'n' || char === 'N' ? '\n' : char
))

const stamp = (date: Date) => {
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T${pad(date.getHours())}${pad(date.getMinutes())}00`
}

const dateStamp = (date: Date) => {
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
}

const realCivilTime = (year: number, monthIndex: number, day: number, hour: number, minute: number, second: number) => {
  const date = new Date(0)
  date.setFullYear(year, monthIndex, day)
  date.setHours(hour, minute, second, 0)
  return date.getFullYear() === year
    && date.getMonth() === monthIndex
    && date.getDate() === day
    && date.getHours() === hour
    && date.getMinutes() === minute
    && date.getSeconds() === second
}

/** A `Z` or numeric offset is UTC, so a local daylight-saving gap does not reject it. */
const realUtcTime = (year: number, monthIndex: number, day: number, hour: number, minute: number, second: number) => {
  const date = new Date(Date.UTC(year, monthIndex, day, hour, minute, second))
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === monthIndex
    && date.getUTCDate() === day
    && date.getUTCHours() === hour
    && date.getUTCMinutes() === minute
    && date.getUTCSeconds() === second
}

/** Minutes east of UTC. `+0200` is 120. */
const icsOffsetMinutes = (zone: string) => {
  const match = /^([+-])(\d{2})(\d{2})$/u.exec(zone)
  if (!match) return null
  const hours = Number(match[2])
  const minutes = Number(match[3])
  if (hours > 23 || minutes > 59) return null
  return (match[1] === '-' ? -1 : 1) * (hours * 60 + minutes)
}

/** Common Windows (Outlook/Exchange) zone names mapped to IANA names. Keys are lower case. */
const WINDOWS_ZONES: Record<string, string> = {
  'utc': 'UTC',
  'greenwich standard time': 'Atlantic/Reykjavik',
  'gmt standard time': 'Europe/London',
  'w. europe standard time': 'Europe/Berlin',
  'central europe standard time': 'Europe/Budapest',
  'central european standard time': 'Europe/Warsaw',
  'romance standard time': 'Europe/Paris',
  'e. europe standard time': 'Europe/Chisinau',
  'fle standard time': 'Europe/Kiev',
  'gtb standard time': 'Europe/Bucharest',
  'turkey standard time': 'Europe/Istanbul',
  'russian standard time': 'Europe/Moscow',
  'eastern standard time': 'America/New_York',
  'central standard time': 'America/Chicago',
  'mountain standard time': 'America/Denver',
  'us mountain standard time': 'America/Phoenix',
  'pacific standard time': 'America/Los_Angeles',
  'alaskan standard time': 'America/Anchorage',
  'canada central standard time': 'America/Regina',
  'atlantic standard time': 'America/Halifax',
  'e. south america standard time': 'America/Sao_Paulo',
  'india standard time': 'Asia/Kolkata',
  'china standard time': 'Asia/Shanghai',
  'tokyo standard time': 'Asia/Tokyo',
  'korea standard time': 'Asia/Seoul',
  'singapore standard time': 'Asia/Singapore',
  'arabian standard time': 'Asia/Dubai',
  'israel standard time': 'Asia/Jerusalem',
  'south africa standard time': 'Africa/Johannesburg',
  'egypt standard time': 'Africa/Cairo',
  'aus eastern standard time': 'Australia/Sydney',
  'new zealand standard time': 'Pacific/Auckland',
}

const zoneCache = new Map<string, string | null>()

/** An IANA name the runtime knows, from an IANA or Windows zone name. Null when unknown. */
const resolveZone = (raw: string): string | null => {
  const name = raw.trim().replace(/^"|"$/gu, '').replace(/^\//u, '')
  if (!name) return null
  const cached = zoneCache.get(name)
  if (cached !== undefined) return cached
  let zone: string | null = WINDOWS_ZONES[name.toLowerCase()] ?? name
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
  } catch {
    zone = null
  }
  zoneCache.set(name, zone)
  return zone
}

/** Minutes east of UTC in `zone` at the given instant. */
const zoneOffsetAt = (zone: string, ms: number) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(ms))
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'))
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000)
}

/** The instant at which `zone` shows this wall time. */
const zonedWallToDate = (zone: string, wallUtcMs: number) => {
  const first = zoneOffsetAt(zone, wallUtcMs)
  let ms = wallUtcMs - first * 60_000
  const second = zoneOffsetAt(zone, ms)
  if (second !== first) ms = wallUtcMs - second * 60_000
  return new Date(ms)
}

const parseIcsDate = (raw: string, zoneName?: string | null): { date: Date; allDay: boolean } | null => {
  const value = raw.trim()
  const day = /^(\d{4})(\d{2})(\d{2})$/u.exec(value)
  if (day) {
    const year = Number(day[1])
    const month = Number(day[2])
    const dayNum = Number(day[3])
    if (!realCivilTime(year, month - 1, dayNum, 0, 0, 0)) return null
    const date = parseDateKey(`${day[1]}-${day[2]}-${day[3]}`)
    return date ? { date, allDay: true } : null
  }
  const timed = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(?:(\d{2})(?:\.\d+)?)?(Z|[+-]\d{4})?$/iu.exec(value)
  if (!timed) return null
  const year = Number(timed[1])
  const month = Number(timed[2]) - 1
  const dayOfMonth = Number(timed[3])
  const hour = Number(timed[4])
  const minute = Number(timed[5])
  const second = Number(timed[6] ?? 0)
  const zone = timed[7] ?? ''
  if (!zone) {
    const named = zoneName ? resolveZone(zoneName) : null
    if (named) {
      if (!realUtcTime(year, month, dayOfMonth, hour, minute, second)) return null
      const zoned = zonedWallToDate(named, Date.UTC(year, month, dayOfMonth, hour, minute, second))
      return Number.isNaN(zoned.getTime()) ? null : { date: zoned, allDay: false }
    }
    if (!realCivilTime(year, month, dayOfMonth, hour, minute, second)) return null
    return { date: new Date(year, month, dayOfMonth, hour, minute, second), allDay: false }
  }
  if (!realUtcTime(year, month, dayOfMonth, hour, minute, second)) return null
  const offset = /^z$/iu.test(zone) ? 0 : icsOffsetMinutes(zone)
  if (offset === null) return null
  const date = new Date(Date.UTC(year, month, dayOfMonth, hour, minute, second) - offset * 60_000)
  return Number.isNaN(date.getTime()) ? null : { date, allDay: false }
}

const DURATION_RE = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/iu

/** ICS duration. All-day week/day lengths follow the calendar, not a fixed 24 hours. */
const applyIcsDuration = (start: Date, allDay: boolean, raw: string): Date | null => {
  const match = DURATION_RE.exec(raw.trim())
  if (!match) return null
  const sign = match[1] === '-' ? -1 : 1
  const weeks = Number(match[2] ?? 0)
  const days = Number(match[3] ?? 0)
  const hours = Number(match[4] ?? 0)
  const minutes = Number(match[5] ?? 0)
  const seconds = Number(match[6] ?? 0)
  if (![weeks, days, hours, minutes, seconds].some((part) => part > 0)) return null
  if (allDay && hours === 0 && minutes === 0 && seconds === 0) return addDays(start, sign * (weeks * 7 + days))
  return new Date(start.getTime() + sign * ((((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000)
}

const WEEKDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

type Rule = {
  recurrence: RecurrenceFreq
  interval: number
  days: number[]
  monthDays: number[]
  nthWeekdays: NthWeekday[]
  count: number
  untilRaw: string
}

/**
 * Ordinal weekdays of a monthly rule: BYDAY=2MO, BYDAY=-1FR, or BYDAY=MO with BYSETPOS=2 (Outlook). A plain
 * BYDAY without an ordinal or a BYSETPOS list that is not a single value is not an nth-weekday rule.
 */
const nthWeekdaysFrom = (byDay: string, bySetPos: string | undefined): NthWeekday[] => {
  const setPos = bySetPos !== undefined && /^[+-]?\d+$/u.test(bySetPos.trim()) ? Number(bySetPos) : null
  const entries: NthWeekday[] = []
  const tokens = byDay.split(',')
  // "Last weekday of the month" (BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1) picks one date out of many: not an nth weekday.
  if (setPos !== null && tokens.length !== 1) return []
  for (const token of tokens) {
    const match = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/iu.exec(token.trim())
    if (!match) continue
    const n = match[1] !== undefined ? Number(match[1]) : setPos
    if (n === null) continue
    entries.push({ n, weekday: WEEKDAY_CODES.indexOf(match[2].toUpperCase()) })
  }
  return cleanNthWeekdays(entries)
}

const parseRule = (rule: string, start: Date): Rule => {
  const parts = new Map<string, string>()
  for (const part of rule.split(';')) {
    const index = part.indexOf('=')
    if (index > 0) parts.set(part.slice(0, index).trim().toUpperCase(), part.slice(index + 1).trim())
  }
  const freq = parts.get('FREQ')?.toLowerCase()
  const recurrence: RecurrenceFreq = freq === 'daily' || freq === 'weekly' || freq === 'monthly' || freq === 'yearly' ? freq : 'none'
  const interval = Number(parts.get('INTERVAL') ?? '1')
  const count = Number(parts.get('COUNT') ?? '0')
  let days: number[] = []
  if (recurrence === 'weekly') {
    days = [...new Set((parts.get('BYDAY') ?? '').split(',')
      .map((token) => WEEKDAY_CODES.indexOf(token.trim().replace(/^[+-]?\d*/u, '').toUpperCase()))
      .filter((day) => day >= 0))].sort((left, right) => left - right)
    if (days.length === 1 && days[0] === start.getDay()) days = []
  }
  let monthDays: number[] = []
  let nthWeekdays: NthWeekday[] = []
  if (recurrence === 'monthly') {
    nthWeekdays = nthWeekdaysFrom(parts.get('BYDAY') ?? '', parts.get('BYSETPOS'))
  }
  if (recurrence === 'monthly' && !nthWeekdays.length) {
    monthDays = [...new Set((parts.get('BYMONTHDAY') ?? '').split(',')
      .map((token) => Number(token.trim()))
      .filter((day) => Number.isInteger(day) && day >= 1 && day <= 31))].sort((left, right) => left - right)
    if (monthDays.length === 1 && monthDays[0] === start.getDate()) monthDays = []
  }
  return {
    recurrence,
    interval: Number.isInteger(interval) && interval >= 1 && interval <= 999 ? interval : 1,
    days,
    monthDays,
    nthWeekdays,
    count: Number.isInteger(count) && count >= 1 && count <= 20_000 ? count : 0,
    untilRaw: parts.get('UNTIL') ?? '',
  }
}

const earlierDateKey = (left: string | null, right: string | null) => {
  if (!left) return right
  if (!right) return left
  return left < right ? left : right
}

/**
 * Last day the series should show. A date-only UNTIL includes that whole day.
 * A date-time UNTIL includes that day only when the instance starts at or before that
 * instant. COUNT counts instances of the real series (interval, weekdays, month days).
 */
const recurrenceUntilFor = (rule: Rule, event: CalendarEvent, start: Date, zoneName: string | null): string | null => {
  if (rule.recurrence === 'none') return null
  let untilKey: string | null = null
  if (rule.untilRaw) {
    const parsed = parseIcsDate(rule.untilRaw, zoneName)
    if (parsed?.allDay) untilKey = dateKey(parsed.date)
    else if (parsed) {
      const last = lastInstanceStartOnOrBefore({ ...event, recurrenceUntil: null }, parsed.date)
      untilKey = last ? dateKey(last) : dateKey(addDays(startOfDay(start), -1))
    }
  }
  let countKey: string | null = null
  if (rule.count) {
    const last = nthInstanceStart({ ...event, recurrenceUntil: null }, rule.count)
    if (last) countKey = dateKey(last)
  }
  return earlierDateKey(untilKey, countKey)
}

/**
 * The property lines of every VEVENT. Nested components (VALARM) are skipped: their DESCRIPTION, SUMMARY and
 * TRIGGER lines describe the reminder, not the event, and Google writes "This is an event reminder" there.
 */
const splitEvents = (text: string) => {
  const blocks: string[][] = []
  let current: string[] | null = null
  let nested = 0
  for (const line of unfold(text).split('\n')) {
    if (line === 'BEGIN:VEVENT') {
      current = []
      nested = 0
      continue
    }
    if (line === 'END:VEVENT') {
      if (current) blocks.push(current)
      current = null
      continue
    }
    if (!current) continue
    if (/^BEGIN:/iu.test(line)) nested += 1
    else if (/^END:/iu.test(line)) nested = Math.max(0, nested - 1)
    else if (nested === 0) current.push(line)
  }
  return blocks
}

/** Split a content line into name, parameters and value. Colons inside quoted parameters are skipped. */
const lineParts = (line: string) => {
  let quoted = false
  let colon = -1
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '"') quoted = !quoted
    else if (char === ':' && !quoted) {
      colon = index
      break
    }
  }
  if (colon < 0) return null
  const head = line.slice(0, colon).match(/(?:[^;"]|"[^"]*")+/gu) ?? []
  const params: Record<string, string> = {}
  for (const param of head.slice(1)) {
    const eq = param.indexOf('=')
    if (eq > 0) params[param.slice(0, eq).toUpperCase()] = param.slice(eq + 1).replace(/^"|"$/gu, '')
  }
  return { name: (head[0] ?? '').toUpperCase(), params, value: line.slice(colon + 1) }
}

const property = (lines: string[], name: string) => {
  const line = lines.find((entry) => entry.startsWith(`${name}:`) || entry.startsWith(`${name};`))
  return line ? lineParts(line) : null
}

/** The unescaped text value of a property, or '' when it is absent. A colon inside a quoted parameter is skipped. */
const field = (lines: string[], name: string) => {
  const parts = property(lines, name)
  return parts ? icsUnescape(parts.value) : ''
}

const OWN_UID_SUFFIX = '@fanotes'

/** Our own export writes `<id>@fanotes`; that maps back to the original id so a re-import updates in place. */
const eventUid = (lines: string[]) => {
  const raw = field(lines, 'UID').trim()
  const own = raw.endsWith(OWN_UID_SUFFIX) ? raw.slice(0, -OWN_UID_SUFFIX.length) : raw
  return own.replace(/[^\w.-]/gu, '').slice(0, 80)
}

/** Skipped recurrence days. Several EXDATE lines and comma-separated values count. */
const exceptionDatesFrom = (lines: string[]): string[] => {
  const dates: string[] = []
  for (const line of lines) {
    if (!line.startsWith('EXDATE')) continue
    const parts = lineParts(line)
    if (!parts) continue
    const zone = parts.params.TZID ?? null
    for (const part of parts.value.split(',')) {
      const raw = part.trim()
      if (!raw) continue
      const parsed = parseIcsDate(raw, zone)
      if (parsed) dates.push(dateKey(parsed.date))
    }
  }
  return [...new Set(dates)].slice(0, 400)
}

const overrideId = (uid: string, day: string) => `${uid.slice(0, 60)}-r${day.replace(/-/gu, '')}`

type ParsedIcs = {
  events: CalendarEvent[]
  cancelledIds: string[]
  /** Instance days to skip per series UID (moved or cancelled single instances). */
  exceptions: Map<string, string[]>
}

const parseIcs = (ics: string, calendarId: string): ParsedIcs => {
  const events: CalendarEvent[] = []
  const cancelledIds: string[] = []
  const exceptions = new Map<string, string[]>()
  const addException = (uid: string, day: string) => {
    exceptions.set(uid, [...new Set([...(exceptions.get(uid) ?? []), day])])
  }
  for (const lines of splitEvents(ics)) {
    const uid = eventUid(lines)
    const cancelled = field(lines, 'STATUS').trim().toUpperCase() === 'CANCELLED'
    const startProp = property(lines, 'DTSTART')
    const zone = startProp?.params.TZID ?? null
    const recurrenceIdProp = property(lines, 'RECURRENCE-ID')
    const instance = recurrenceIdProp && uid
      ? parseIcsDate(recurrenceIdProp.value, recurrenceIdProp.params.TZID ?? zone)
      : null
    const instanceDay = instance ? dateKey(instance.date) : null
    if (cancelled) {
      if (uid && instanceDay) {
        // One cancelled instance of a series: skip that day, drop a moved copy of it, keep the series.
        addException(uid, instanceDay)
        cancelledIds.push(overrideId(uid, instanceDay))
      } else if (uid) cancelledIds.push(uid)
      continue
    }
    const summary = field(lines, 'SUMMARY').trim().slice(0, 240)
    if (!summary || !startProp) continue
    const start = parseIcsDate(startProp.value, zone)
    if (!start) continue
    const endProp = property(lines, 'DTEND')
    const end = endProp ? parseIcsDate(endProp.value, endProp.params.TZID ?? zone) : null
    const durationEnd = end ? null : applyIcsDuration(start.date, start.allDay, field(lines, 'DURATION'))
    const isOverride = Boolean(uid && instanceDay)
    const rule = parseRule(isOverride ? '' : field(lines, 'RRULE'), start.date)
    const built = createEvent({
      calendarId,
      title: summary,
      start: start.date,
      end: end?.date ?? durationEnd ?? addDays(start.date, start.allDay ? 1 : 0),
      allDay: start.allDay,
      location: field(lines, 'LOCATION'),
      notes: field(lines, 'DESCRIPTION'),
    })
    if (isOverride && uid && instanceDay) {
      // A moved or edited instance: a separate one-off event, and the series skips the original day.
      addException(uid, instanceDay)
      events.push({ ...built, id: overrideId(uid, instanceDay) })
      continue
    }
    const series: CalendarEvent = {
      ...built,
      id: uid || built.id,
      recurrence: rule.recurrence,
      recurrenceUntil: null,
      exceptionDates: rule.recurrence === 'none' ? [] : exceptionDatesFrom(lines),
      ...(rule.recurrence !== 'none' && rule.interval > 1 ? { recurrenceInterval: rule.interval } : {}),
      ...(rule.days.length ? { recurrenceDays: rule.days } : {}),
      ...(rule.monthDays.length ? { recurrenceMonthDays: rule.monthDays } : {}),
      ...(rule.nthWeekdays.length ? { recurrenceNthWeekdays: rule.nthWeekdays } : {}),
    }
    events.push({ ...series, recurrenceUntil: recurrenceUntilFor(rule, series, start.date, zone) })
  }
  for (const event of events) {
    const skipped = exceptions.get(event.id)
    if (skipped && event.recurrence !== 'none') {
      event.exceptionDates = [...new Set([...event.exceptionDates, ...skipped])].slice(0, 400)
    }
  }
  return { events: events.slice(0, 2_000), cancelledIds, exceptions }
}

/** Import VEVENT blocks. Unknown lines are ignored. `previous` is accepted for existing callers. */
export const importIcs = (ics: string, calendarId: string, previous?: CalendarDocument): CalendarEvent[] => {
  const { events } = parseIcs(ics, calendarId)
  if (previous && events.length > 2_000) return events.slice(0, 2_000)
  return events
}

export type IcsImportResult = {
  document: CalendarDocument
  added: number
  updated: number
  removed: number
}

/** Fold an ICS file into a calendar. The same UID updates in place and keeps its calendar. */
export const applyIcsImport = (document: CalendarDocument, ics: string, calendarId: string): IcsImportResult => {
  const { events, cancelledIds, exceptions } = parseIcs(ics, calendarId)
  const cancelled = new Set(cancelledIds)
  const incoming = new Map<string, CalendarEvent>()
  for (const event of events) {
    if (!cancelled.has(event.id)) incoming.set(event.id, event)
  }
  let removed = 0
  let updated = 0
  const kept: CalendarEvent[] = []
  for (const event of document.events) {
    if (cancelled.has(event.id)) {
      removed += 1
      continue
    }
    const next = incoming.get(event.id)
    if (!next) {
      const skipped = exceptions.get(event.id)
      // Overrides in a file without the series itself still skip those days in the stored series.
      kept.push(skipped && event.recurrence !== 'none'
        ? { ...event, exceptionDates: [...new Set([...event.exceptionDates, ...skipped])].slice(0, 400) }
        : event)
      continue
    }
    incoming.delete(event.id)
    updated += 1
    kept.push({
      ...next,
      calendarId: event.calendarId,
      notePath: event.notePath || next.notePath,
      exceptionDates: [...new Set([...event.exceptionDates, ...next.exceptionDates])].slice(0, 400),
    })
  }
  const addedEvents = [...incoming.values()]
  const room = Math.max(0, 2_000 - kept.length)
  const added = addedEvents.slice(0, room)
  return {
    document: sanitizeCalendarDocument({ ...document, events: [...kept, ...added] }),
    added: added.length,
    updated,
    removed,
  }
}

/** RFC 5545: UNTIL and EXDATE use the value type of DTSTART. A timed series gets date-times, or other apps ignore them. */
const dayStamp = (day: string, event: CalendarEvent, endOfDay: boolean) => {
  const compact = day.replace(/-/gu, '')
  if (event.allDay) return compact
  if (endOfDay) return `${compact}T235959`
  const start = parseWall(event.start, false)
  return `${compact}T${start ? stamp(start).slice(9) : '000000'}`
}

const ruleFor = (event: CalendarEvent) => {
  if (event.recurrence === 'none') return ''
  const freq = event.recurrence.toUpperCase()
  const until = event.recurrenceUntil ? `;UNTIL=${dayStamp(event.recurrenceUntil, event, true)}` : ''
  const interval = event.recurrenceInterval && event.recurrenceInterval > 1 ? `;INTERVAL=${event.recurrenceInterval}` : ''
  const byDay = event.recurrence === 'weekly' && event.recurrenceDays?.length
    ? `;BYDAY=${event.recurrenceDays.map((day) => WEEKDAY_CODES[day]).join(',')}`
    : ''
  const byMonthDay = event.recurrence === 'monthly' && event.recurrenceMonthDays?.length
    ? `;BYMONTHDAY=${event.recurrenceMonthDays.join(',')}`
    : ''
  const nth = event.recurrence === 'monthly' && event.recurrenceNthWeekdays?.length
    ? `;BYDAY=${event.recurrenceNthWeekdays.map((entry) => `${entry.n}${WEEKDAY_CODES[entry.weekday]}`).join(',')}`
    : ''
  return `RRULE:FREQ=${freq}${interval}${byDay}${nth || byMonthDay}${until}\n`
}

/** Export one calendar's events. Recurrence is daily, weekly, monthly or yearly. */
export const exportIcs = (document: CalendarDocument, calendarId?: string) => {
  const events = document.events.filter((event) => !calendarId || event.calendarId === calendarId)
  const body = events.map((event) => {
    const start = parseWall(event.start, event.allDay)
    const end = parseWall(event.end, event.allDay)
    if (!start || !end) return ''
    const endDate = event.allDay ? addDays(end, 1) : end
    const dtStart = event.allDay ? `DTSTART;VALUE=DATE:${dateStamp(start)}` : `DTSTART:${stamp(start)}`
    const dtEnd = event.allDay ? `DTEND;VALUE=DATE:${dateStamp(endDate)}` : `DTEND:${stamp(endDate)}`
    return [
      'BEGIN:VEVENT',
      `UID:${event.id}${OWN_UID_SUFFIX}`,
      `SUMMARY:${icsEscape(event.title)}`,
      dtStart,
      dtEnd,
      event.location ? `LOCATION:${icsEscape(event.location)}` : '',
      event.notes ? `DESCRIPTION:${icsEscape(event.notes)}` : '',
      ruleFor(event).trimEnd(),
      event.recurrence !== 'none' && event.exceptionDates.length
        ? `EXDATE${event.allDay ? ';VALUE=DATE' : ''}:${event.exceptionDates.map((day) => dayStamp(day, event, false)).join(',')}`
        : '',
      'END:VEVENT',
    ].filter(Boolean).join('\n')
  }).filter(Boolean)
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//FaNotes//Calendar//DE', ...body, 'END:VCALENDAR', ''].join('\n')
}

export const icsFileName = (name: string) => `${name.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 60) || 'kalender'}.ics`

export const dayKeyOf = dateKey
