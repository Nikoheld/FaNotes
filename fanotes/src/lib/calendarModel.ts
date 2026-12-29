import { keepTextAroundBlock, locateEmbeddedJsonComment, stringifyForComment, unknownFields } from './embeddedJsonComment'
import { isZeroedText } from './zeroedFile'

export const CALENDAR_NOTE_PATH = 'Kalender.md'
export const CALENDAR_NOTE_TITLE = 'Kalender'
export const CALENDAR_MARKER_START = '<!-- fanotes-calendar-v1'
export const CALENDAR_MARKER_END = '-->'

export const CALENDAR_COLORS = [
  '#7f6df2',
  '#3d8bfd',
  '#2f9e6b',
  '#e0ac39',
  '#e15b64',
  '#d06ad6',
  '#5aa6a6',
  '#c47b4a',
] as const

export const CALENDAR_VIEWS = ['day', 'three', 'week', 'month', 'agenda'] as const
export type CalendarViewId = (typeof CALENDAR_VIEWS)[number]
export type RecurrenceFreq = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly'

export type CalendarDef = {
  id: string
  name: string
  color: string
  visible: boolean
}

export type CalendarEvent = {
  id: string
  calendarId: string
  title: string
  /** Local wall time `YYYY-MM-DDTHH:mm`, or `YYYY-MM-DD` when all-day. */
  start: string
  /** Local wall time, or inclusive `YYYY-MM-DD` when all-day. */
  end: string
  allDay: boolean
  location: string
  notes: string
  notePath: string
  recurrence: RecurrenceFreq
  /** Inclusive last day `YYYY-MM-DD`, or null for open-ended. */
  recurrenceUntil: string | null
  /** Skipped instance days `YYYY-MM-DD`. */
  exceptionDates: string[]
  /** Repeat every n-th day/week/month/year. Absent means 1. Additive field. */
  recurrenceInterval?: number
  /** Weekly series only: weekdays (0 = Sunday .. 6 = Saturday). Absent means the start's weekday. */
  recurrenceDays?: number[]
  /** Monthly series only: days of the month (1..31). Absent means the start's day. */
  recurrenceMonthDays?: number[]
  /**
   * Monthly series only: the nth weekday of the month, e.g. `{ n: 2, weekday: 1 }` is the second Monday and
   * `{ n: -1, weekday: 5 }` the last Friday (weekday 0 = Sunday). n is 1..5 or -5..-1; a month without that
   * many such weekdays clamps to its last (or first) one. Wins over `recurrenceMonthDays`. Additive field.
   */
  recurrenceNthWeekdays?: NthWeekday[]
}

export type NthWeekday = { n: number, weekday: number }

export type CalendarDocument = {
  version: 1
  calendars: CalendarDef[]
  events: CalendarEvent[]
}

export type CalendarOccurrence = {
  event: CalendarEvent
  start: Date
  end: Date
  /** Stable id for this instance: `${eventId}@YYYY-MM-DD`. */
  key: string
}

export type LaidOutSlice = {
  key: string
  event: CalendarEvent
  start: Date
  end: Date
  column: number
  columns: number
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/u
const WALL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/u
const RECURRENCE = new Set<RecurrenceFreq>(['none', 'daily', 'weekly', 'monthly', 'yearly'])

const pad = (value: number) => String(value).padStart(2, '0')

export const dateKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

export const wallKey = (date: Date) => `${dateKey(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`

export const parseDateKey = (value: string) => {
  const match = DATE_RE.exec(value)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : date
}

export const parseWall = (value: string, allDay = false) => {
  if (allDay || DATE_RE.test(value)) {
    const date = parseDateKey(value.slice(0, 10))
    return date
  }
  const match = WALL_RE.exec(value)
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]))
  return Number.isNaN(date.getTime()) ? null : date
}

export const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate())

export const addDays = (date: Date, days: number) => {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

export const addMinutes = (date: Date, minutes: number) => new Date(date.getTime() + minutes * 60_000)

/** Minutes between two instants as the wall clock shows them: a DST switch in between does not count. */
export const wallMinutesBetween = (from: Date, to: Date) => Math.round((
  Date.UTC(to.getFullYear(), to.getMonth(), to.getDate(), to.getHours(), to.getMinutes())
  - Date.UTC(from.getFullYear(), from.getMonth(), from.getDate(), from.getHours(), from.getMinutes())
) / 60_000)

/** Adds minutes on the wall clock, so a 90 minute lesson stays 90 minutes on the clock across a DST switch. */
export const addWallMinutes = (date: Date, minutes: number) => (
  new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes() + minutes)
)

export const startOfWeek = (date: Date) => {
  const day = startOfDay(date)
  const offset = (day.getDay() + 6) % 7
  return addDays(day, -offset)
}

export const addMonths = (date: Date, months: number) => {
  const next = new Date(date)
  const day = next.getDate()
  next.setDate(1)
  next.setMonth(next.getMonth() + months)
  const last = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()
  next.setDate(Math.min(day, last))
  return next
}

export const snapMinutes = (date: Date, step = 15) => {
  const snapped = new Date(date)
  const minutes = snapped.getHours() * 60 + snapped.getMinutes()
  const next = Math.round(minutes / step) * step
  snapped.setHours(0, 0, 0, 0)
  snapped.setMinutes(next)
  return snapped
}

export const isoWeek = (date: Date) => {
  const tmp = startOfDay(date)
  tmp.setDate(tmp.getDate() + 3 - ((tmp.getDay() + 6) % 7))
  const week1 = new Date(tmp.getFullYear(), 0, 4)
  return 1 + Math.round(((tmp.getTime() - week1.getTime()) / 86_400_000 - 3 + ((week1.getDay() + 6) % 7)) / 7)
}

export const sameDay = (left: Date, right: Date) => dateKey(left) === dateKey(right)

const newId = () => {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
  return `cal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

const cleanText = (value: unknown, max: number) => (
  typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, max) : ''
)

const cleanColor = (value: unknown, fallback: string) => (
  typeof value === 'string' && /^#[\da-f]{6}$/iu.test(value) ? value.toLowerCase() : fallback
)

export const defaultCalendars = (): CalendarDef[] => [
  { id: 'personal', name: 'Persönlich', color: CALENDAR_COLORS[0], visible: true },
  { id: 'school', name: 'Schule', color: CALENDAR_COLORS[1], visible: true },
  { id: 'work', name: 'Arbeit', color: CALENDAR_COLORS[2], visible: true },
]

export const emptyCalendarDocument = (): CalendarDocument => ({
  version: 1,
  calendars: defaultCalendars(),
  events: [],
})

export type CalendarMarkdownLoad =
  | { ok: true, document: CalendarDocument }
  | { ok: false }

/** A missing note is safe to create. Any other read failure must not be saved back. */
export const isMissingNoteError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return /nicht gefunden|ENOENT|no such file/iu.test(message)
}

/**
 * No marker means a fresh calendar. A marker that does not close or does not
 * parse, or a file of zeros after a power cut, is left untouched: treating it as empty would overwrite the file.
 */
export const loadCalendarMarkdown = (markdown: string): CalendarMarkdownLoad => {
  if (typeof markdown === 'string' && isZeroedText(markdown)) return { ok: false }
  if (typeof markdown !== 'string' || !markdown.includes(CALENDAR_MARKER_START)) {
    return { ok: true, document: emptyCalendarDocument() }
  }
  const block = locateEmbeddedJsonComment(markdown, CALENDAR_MARKER_START)
  if (!block) return { ok: false }
  try {
    return {
      ok: true,
      document: sanitizeCalendarDocument(JSON.parse(markdown.slice(block.jsonStart, block.jsonEnd))),
    }
  } catch {
    return { ok: false }
  }
}

/**
 * A blank rename is not a deletion. Restore the last committed name so the
 * next save does not drop the calendar and every event that belongs to it.
 * A calendar that is absent from `next` stays removed.
 */
export const healCalendarNames = (next: CalendarDocument, previous: CalendarDocument): CalendarDocument => {
  const previousNames = new Map(previous.calendars.map((calendar) => [calendar.id, calendar.name]))
  return {
    ...next,
    calendars: next.calendars.map((calendar) => {
      const name = calendar.name.trim()
      if (name) return name === calendar.name ? calendar : { ...calendar, name }
      const restored = previousNames.get(calendar.id)?.trim() ?? ''
      return restored ? { ...calendar, name: restored } : calendar
    }),
  }
}

export const CALENDAR_FIELDS: ReadonlySet<string> = new Set(['id', 'name', 'color', 'visible'])
export const EVENT_FIELDS: ReadonlySet<string> = new Set([
  'id', 'calendarId', 'title', 'start', 'end', 'allDay', 'location', 'notes', 'notePath', 'recurrence', 'recurrenceUntil',
  'exceptionDates', 'recurrenceInterval', 'recurrenceDays', 'recurrenceMonthDays', 'recurrenceNthWeekdays',
])

const sanitizeCalendar = (raw: unknown, index: number): CalendarDef | null => {
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Partial<CalendarDef>
  const name = cleanText(candidate.name, 80)
  if (!name) return null
  const id = cleanText(candidate.id, 80) || `calendar-${index + 1}`
  return {
    ...unknownFields(raw, CALENDAR_FIELDS),
    id,
    name,
    color: cleanColor(candidate.color, CALENDAR_COLORS[index % CALENDAR_COLORS.length]),
    visible: candidate.visible !== false,
  }
}

const sanitizeEvent = (raw: unknown, calendarIds: Set<string>): CalendarEvent | null => {
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Partial<CalendarEvent>
  const title = cleanText(candidate.title, 240)
  if (!title) return null
  const allDay = Boolean(candidate.allDay)
  const start = typeof candidate.start === 'string' ? candidate.start : ''
  const end = typeof candidate.end === 'string' ? candidate.end : ''
  const startDate = parseWall(start, allDay)
  const endDate = parseWall(end, allDay)
  if (!startDate || !endDate) return null
  const calendarId = cleanText(candidate.calendarId, 80)
  if (!calendarIds.has(calendarId)) return null
  let normalizedEnd = endDate
  if (allDay) {
    if (dateKey(endDate) < dateKey(startDate)) normalizedEnd = startDate
  } else if (endDate.getTime() <= startDate.getTime()) {
    normalizedEnd = addMinutes(startDate, 30)
  }
  const recurrence = RECURRENCE.has(candidate.recurrence as RecurrenceFreq)
    ? candidate.recurrence as RecurrenceFreq
    : 'none'
  const until = typeof candidate.recurrenceUntil === 'string' && DATE_RE.test(candidate.recurrenceUntil)
    ? candidate.recurrenceUntil
    : null
  const exceptionDates = Array.isArray(candidate.exceptionDates)
    ? [...new Set(candidate.exceptionDates.filter((entry): entry is string => typeof entry === 'string' && DATE_RE.test(entry)))].slice(0, 400)
    : []
  const intList = (value: unknown, min: number, max: number) => (
    Array.isArray(value)
      ? [...new Set(value.filter((entry): entry is number => Number.isInteger(entry) && entry >= min && entry <= max))].sort((a, b) => a - b)
      : []
  )
  const interval = Number.isInteger(candidate.recurrenceInterval) && (candidate.recurrenceInterval as number) >= 2 && (candidate.recurrenceInterval as number) <= 999
    ? candidate.recurrenceInterval as number
    : 0
  const days = recurrence === 'weekly' ? intList(candidate.recurrenceDays, 0, 6) : []
  const monthDays = recurrence === 'monthly' ? intList(candidate.recurrenceMonthDays, 1, 31) : []
  const nthWeekdays = recurrence === 'monthly' ? cleanNthWeekdays(candidate.recurrenceNthWeekdays) : []
  return {
    ...unknownFields(raw, EVENT_FIELDS),
    id: cleanText(candidate.id, 80) || newId(),
    calendarId,
    title,
    ...(recurrence !== 'none' && interval ? { recurrenceInterval: interval } : {}),
    ...(days.length ? { recurrenceDays: days } : {}),
    ...(monthDays.length ? { recurrenceMonthDays: monthDays } : {}),
    ...(nthWeekdays.length ? { recurrenceNthWeekdays: nthWeekdays } : {}),
    start: allDay ? dateKey(startDate) : wallKey(startDate),
    end: allDay ? dateKey(normalizedEnd) : wallKey(normalizedEnd),
    allDay,
    location: cleanText(candidate.location, 160),
    notes: typeof candidate.notes === 'string' ? candidate.notes.slice(0, 4_000) : '',
    notePath: cleanText(candidate.notePath, 400),
    recurrence,
    recurrenceUntil: recurrence === 'none' ? null : until,
    exceptionDates: recurrence === 'none' ? [] : exceptionDates,
  }
}

export const sanitizeCalendarDocument = (raw: unknown): CalendarDocument => {
  const source = raw && typeof raw === 'object' ? raw as Partial<CalendarDocument> : {}
  const calendars = (Array.isArray(source.calendars) ? source.calendars : [])
    .map(sanitizeCalendar)
    .filter((calendar): calendar is CalendarDef => Boolean(calendar))
    .slice(0, 24)
  const unique = new Map<string, CalendarDef>()
  for (const calendar of calendars) unique.set(calendar.id, calendar)
  const list = unique.size ? [...unique.values()] : defaultCalendars()
  const ids = new Set(list.map((calendar) => calendar.id))
  const events = (Array.isArray(source.events) ? source.events : [])
    .map((event) => sanitizeEvent(event, ids))
    .filter((event): event is CalendarEvent => Boolean(event))
    .slice(0, 2_000)
  return { version: 1, calendars: list, events }
}

export const parseCalendarMarkdown = (markdown: string): CalendarDocument => {
  const loaded = loadCalendarMarkdown(markdown)
  return loaded.ok ? loaded.document : emptyCalendarDocument()
}

/** `previous`: the file as it stands; what the user wrote around the calendar in it stays. */
export const serializeCalendarMarkdown = (document: CalendarDocument, previous?: string | null): string => {
  const payload = sanitizeCalendarDocument(document)
  const text = [
    `# ${CALENDAR_NOTE_TITLE}`,
    '',
    'Diese Notiz wird von der **Kalender-Ansicht** in FaNotes verwaltet.',
    'Termine bleiben lokal in deinem Vault. Ziehe sie im Kalender — nicht in dieser Datei.',
    '',
    CALENDAR_MARKER_START,
    stringifyForComment(payload),
    CALENDAR_MARKER_END,
    '',
  ].join('\n')
  return keepTextAroundBlock(previous, text, CALENDAR_MARKER_START)
}

export const createCalendar = (document: CalendarDocument, name: string): CalendarDocument => {
  const clean = cleanText(name, 80)
  if (!clean) return document
  const calendar: CalendarDef = {
    id: newId(),
    name: clean,
    color: CALENDAR_COLORS[document.calendars.length % CALENDAR_COLORS.length],
    visible: true,
  }
  return sanitizeCalendarDocument({ ...document, calendars: [...document.calendars, calendar] })
}

export const createEvent = (input: {
  calendarId: string
  title: string
  start: Date
  end: Date
  allDay?: boolean
  location?: string
  notes?: string
  notePath?: string
  recurrence?: RecurrenceFreq
}): CalendarEvent => {
  const allDay = Boolean(input.allDay)
  const start = input.start
  const end = input.end.getTime() <= start.getTime() ? addMinutes(start, allDay ? 24 * 60 : 30) : input.end
  return sanitizeEvent({
    id: newId(),
    calendarId: input.calendarId,
    title: input.title || 'Neuer Termin',
    start: allDay ? dateKey(start) : wallKey(start),
    end: allDay ? dateKey(startOfDay(addDays(end, -1))) : wallKey(end),
    allDay,
    location: input.location ?? '',
    notes: input.notes ?? '',
    notePath: input.notePath ?? '',
    recurrence: input.recurrence ?? 'none',
    recurrenceUntil: null,
    exceptionDates: [],
  }, new Set([input.calendarId])) ?? {
    id: newId(),
    calendarId: input.calendarId,
    title: 'Neuer Termin',
    start: wallKey(start),
    end: wallKey(addMinutes(start, 30)),
    allDay: false,
    location: '',
    notes: '',
    notePath: '',
    recurrence: 'none',
    recurrenceUntil: null,
    exceptionDates: [],
  }
}

const nextInstanceStart = (cursor: Date, frequency: RecurrenceFreq, interval = 1) => {
  if (frequency === 'daily') return addDays(cursor, interval)
  if (frequency === 'weekly') return addDays(cursor, 7 * interval)
  if (frequency === 'monthly') return addMonths(cursor, interval)
  if (frequency === 'yearly') return addMonths(cursor, 12 * interval)
  return addDays(cursor, 1)
}

/** A series whose first instance is not simply the start (weekday or month-day lists). */
const hasDayList = (event: CalendarEvent) => Boolean(
  event.recurrenceDays?.length || event.recurrenceMonthDays?.length || event.recurrenceNthWeekdays?.length,
)

/**
 * The nth repeat, counted from the original start. A short month clamps that
 * one instance, then the next month returns to the original day.
 */
const instanceStart = (origin: Date, step: number, frequency: RecurrenceFreq) => {
  if (frequency === 'weekly') return addDays(origin, step * 7)
  if (frequency === 'monthly') return addMonths(origin, step)
  if (frequency === 'yearly') return addMonths(origin, step * 12)
  return addDays(origin, step)
}

/**
 * The first series step worth visiting for a range: a series that began long ago must not use up the loop guard
 * on instances before the range. One step of margin is kept (month lengths, DST), so the result is never too late.
 */
const firstStepFor = (origin: Date, frequency: RecurrenceFreq, rangeStart: Date, duration: number, interval = 1) => {
  if (frequency === 'none') return 0
  const reference = new Date(rangeStart.getTime() - duration)
  if (reference.getTime() <= origin.getTime()) return 0
  let estimate: number
  if (frequency === 'monthly' || frequency === 'yearly') {
    const months = (reference.getFullYear() - origin.getFullYear()) * 12 + reference.getMonth() - origin.getMonth()
    estimate = frequency === 'yearly' ? Math.floor(months / 12) : months
  } else {
    const days = Math.floor((reference.getTime() - origin.getTime()) / 86_400_000)
    estimate = frequency === 'weekly' ? Math.floor(days / 7) : days
  }
  return Math.max(0, Math.floor(estimate / interval) - 1)
}

type Series = { origin: Date, at: (step: number) => Date }

/** Valid, de-duplicated nth-weekday entries (n 1..5 or -5..-1, weekday 0..6), in a stable order. */
export const cleanNthWeekdays = (value: unknown): NthWeekday[] => {
  if (!Array.isArray(value)) return []
  const seen = new Map<string, NthWeekday>()
  for (const entry of value) {
    const item = entry as Partial<NthWeekday> | null
    if (!item || !Number.isInteger(item.n) || !Number.isInteger(item.weekday)) continue
    const n = item.n as number
    const weekday = item.weekday as number
    if (n === 0 || n < -5 || n > 5 || weekday < 0 || weekday > 6) continue
    seen.set(`${n}:${weekday}`, { n, weekday })
  }
  return [...seen.values()].sort((a, b) => a.weekday - b.weekday || a.n - b.n)
}

/** Day of the month of the nth weekday (n > 0 from the start, n < 0 from the end), clamped into the month. */
export const nthWeekdayDay = (year: number, month: number, entry: NthWeekday): number => {
  const length = new Date(year, month + 1, 0).getDate()
  if (entry.n > 0) {
    let day = 1 + ((entry.weekday - new Date(year, month, 1).getDay() + 7) % 7) + (entry.n - 1) * 7
    while (day > length) day -= 7
    return day
  }
  let day = length - ((new Date(year, month, length).getDay() - entry.weekday + 7) % 7) + (entry.n + 1) * 7
  while (day < 1) day += 7
  return day
}

const nthWeekdayAt = (anchor: Date, entry: NthWeekday, months: number) => {
  const first = new Date(anchor.getFullYear(), anchor.getMonth() + months, 1, anchor.getHours(), anchor.getMinutes())
  first.setDate(nthWeekdayDay(first.getFullYear(), first.getMonth(), entry))
  return first
}

const monthDayAt = (anchor: Date, monthDay: number, months: number) => {
  const first = new Date(anchor.getFullYear(), anchor.getMonth() + months, 1, anchor.getHours(), anchor.getMinutes())
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  first.setDate(Math.min(monthDay, last))
  return first
}

/**
 * The start sequences of one event. A plain series is one sequence; weekly weekdays and monthly month days
 * are one sequence each, so every interval stays correct. Weeks start on Monday.
 */
const seriesFor = (event: CalendarEvent, start: Date): Series[] => {
  const interval = event.recurrenceInterval && event.recurrenceInterval > 1 ? event.recurrenceInterval : 1
  if (event.recurrence === 'weekly' && event.recurrenceDays?.length) {
    const weekStart = startOfWeek(start)
    return event.recurrenceDays.map((weekday) => {
      let origin = addDays(weekStart, (weekday + 6) % 7)
      origin.setHours(start.getHours(), start.getMinutes(), 0, 0)
      if (origin.getTime() < start.getTime()) origin = addDays(origin, 7 * interval)
      const fixed = origin
      return { origin: fixed, at: (step: number) => addDays(fixed, step * 7 * interval) }
    })
  }
  if (event.recurrence === 'monthly' && event.recurrenceNthWeekdays?.length) {
    return event.recurrenceNthWeekdays.map((entry) => {
      let months = 0
      let origin = nthWeekdayAt(start, entry, 0)
      if (origin.getTime() < start.getTime()) {
        months = interval
        origin = nthWeekdayAt(start, entry, months)
      }
      const baseMonths = months
      return { origin, at: (step: number) => nthWeekdayAt(start, entry, baseMonths + step * interval) }
    })
  }
  if (event.recurrence === 'monthly' && event.recurrenceMonthDays?.length) {
    return event.recurrenceMonthDays.map((monthDay) => {
      let months = 0
      let origin = monthDayAt(start, monthDay, 0)
      if (origin.getTime() < start.getTime()) {
        months = interval
        origin = monthDayAt(start, monthDay, months)
      }
      const baseMonths = months
      return { origin, at: (step: number) => monthDayAt(start, monthDay, baseMonths + step * interval) }
    })
  }
  return [{ origin: start, at: (step: number) => instanceStart(start, step * interval, event.recurrence) }]
}

/** The last instance start at or before `limit`, or null when the series has none by then. */
export const lastInstanceStartOnOrBefore = (event: CalendarEvent, limit: Date): Date | null => {
  const bounds = eventBounds(event)
  if (!bounds) return null
  let best: Date | null = null
  for (const series of seriesFor(event, bounds.start)) {
    if (series.origin.getTime() > limit.getTime()) continue
    let low = 0
    let high = 200_000
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (series.at(middle).getTime() <= limit.getTime()) low = middle
      else high = middle - 1
    }
    const found = series.at(low)
    if (!best || found.getTime() > best.getTime()) best = found
  }
  return best
}

/** The start of the nth instance (1-based) of a series, ignoring skipped days. Used to turn COUNT into an end date. */
export const nthInstanceStart = (event: CalendarEvent, count: number): Date | null => {
  const bounds = eventBounds(event)
  if (!bounds || !Number.isInteger(count) || count < 1) return null
  const starts: number[] = []
  for (const series of seriesFor(event, bounds.start)) {
    for (let step = 0; step < count; step += 1) starts.push(series.at(step).getTime())
  }
  starts.sort((left, right) => left - right)
  const unique = [...new Set(starts)]
  return unique[count - 1] === undefined ? null : new Date(unique[count - 1])
}

const eventBounds = (event: CalendarEvent) => {
  const start = parseWall(event.start, event.allDay)
  if (!start) return null
  if (event.allDay) {
    const inclusive = parseWall(event.end, true) ?? start
    const end = addDays(startOfDay(inclusive), 1)
    return { start: startOfDay(start), end }
  }
  const end = parseWall(event.end, false)
  if (!end || end.getTime() <= start.getTime()) return { start, end: addMinutes(start, 30) }
  return { start, end }
}

export const expandOccurrences = (
  document: CalendarDocument,
  rangeStart: Date,
  rangeEnd: Date,
): CalendarOccurrence[] => {
  const visible = new Set(document.calendars.filter((calendar) => calendar.visible).map((calendar) => calendar.id))
  const occurrences: CalendarOccurrence[] = []
  for (const event of document.events) {
    if (!visible.has(event.calendarId)) continue
    const bounds = eventBounds(event)
    if (!bounds) continue
    const duration = bounds.end.getTime() - bounds.start.getTime()
    if (duration <= 0) continue
    const until = event.recurrenceUntil ? parseDateKey(event.recurrenceUntil) : null
    const untilEnd = until ? addDays(startOfDay(until), 1) : null
    const skipped = new Set(event.exceptionDates)
    // All-day events span whole calendar days (a 23 or 25 hour day must not push the end into the next day).
    const spanDays = event.allDay ? Math.max(1, Math.round(duration / 86_400_000)) : 0
    const interval = event.recurrenceInterval && event.recurrenceInterval > 1 ? event.recurrenceInterval : 1
    const seen = new Set<string>()
    for (const series of seriesFor(event, bounds.start)) {
      let step = firstStepFor(series.origin, event.recurrence, rangeStart, duration, interval)
      let cursor = series.at(step)
      let guard = 0
      while (cursor < rangeEnd && guard < 500) {
        if (untilEnd && cursor >= untilEnd) break
        const end = event.allDay ? addDays(cursor, spanDays) : new Date(cursor.getTime() + duration)
        const key = `${event.id}@${dateKey(cursor)}`
        if (!skipped.has(dateKey(cursor)) && !seen.has(key) && end > rangeStart && cursor < rangeEnd) {
          seen.add(key)
          occurrences.push({ event, start: new Date(cursor), end, key })
        }
        if (event.recurrence === 'none') break
        step += 1
        const next = series.at(step)
        if (next.getTime() <= cursor.getTime()) break
        cursor = next
        guard += 1
      }
    }
  }
  return occurrences.sort((left, right) => left.start.getTime() - right.start.getTime() || left.event.title.localeCompare(right.event.title, 'de'))
}

export const occurrenceOnDay = (occurrence: CalendarOccurrence, day: Date) => {
  const start = startOfDay(day)
  const end = addDays(start, 1)
  return occurrence.end > start && occurrence.start < end
}

export const sliceOnDay = (occurrence: CalendarOccurrence, day: Date) => {
  const dayStart = startOfDay(day)
  const dayEnd = addDays(dayStart, 1)
  const start = occurrence.start < dayStart ? dayStart : occurrence.start
  const end = occurrence.end > dayEnd ? dayEnd : occurrence.end
  if (end.getTime() <= start.getTime()) return null
  return { ...occurrence, start, end }
}

export const layoutDayColumns = (items: Array<{ key: string, event: CalendarEvent, start: Date, end: Date }>): LaidOutSlice[] => {
  const sorted = [...items].sort((left, right) => left.start.getTime() - right.start.getTime() || right.end.getTime() - left.end.getTime())
  const laid: LaidOutSlice[] = []
  let cluster: typeof sorted = []
  let clusterEnd = 0
  const flush = () => {
    const columnEnds: number[] = []
    const assigned = cluster.map((item) => {
      const start = item.start.getTime()
      let column = columnEnds.findIndex((end) => end <= start)
      if (column < 0) {
        column = columnEnds.length
        columnEnds.push(item.end.getTime())
      } else columnEnds[column] = item.end.getTime()
      return { ...item, column }
    })
    const columns = Math.max(1, columnEnds.length)
    for (const item of assigned) laid.push({ ...item, columns })
    cluster = []
    clusterEnd = 0
  }
  for (const item of sorted) {
    if (cluster.length && item.start.getTime() >= clusterEnd) flush()
    cluster.push(item)
    clusterEnd = Math.max(clusterEnd, item.end.getTime())
  }
  if (cluster.length) flush()
  return laid
}

const replaceEvent = (document: CalendarDocument, event: CalendarEvent): CalendarDocument => (
  sanitizeCalendarDocument({
    ...document,
    events: document.events.map((item) => item.id === event.id ? event : item),
  })
)

export const upsertEvent = (document: CalendarDocument, event: CalendarEvent): CalendarDocument => {
  const exists = document.events.some((item) => item.id === event.id)
  return sanitizeCalendarDocument({
    ...document,
    events: exists ? document.events.map((item) => item.id === event.id ? event : item) : [...document.events, event],
  })
}

export const deleteEvent = (document: CalendarDocument, eventId: string): CalendarDocument => (
  sanitizeCalendarDocument({ ...document, events: document.events.filter((event) => event.id !== eventId) })
)

export const duplicateEvent = (document: CalendarDocument, eventId: string): CalendarDocument => {
  const event = document.events.find((item) => item.id === eventId)
  if (!event) return document
  const bounds = eventBounds(event)
  if (!bounds) return document
  const start = addDays(bounds.start, 1)
  const end = addDays(bounds.end, 1)
  const copy = createEvent({
    calendarId: event.calendarId,
    title: event.title,
    start,
    end,
    allDay: event.allDay,
    location: event.location,
    notes: event.notes,
    notePath: event.notePath,
    recurrence: event.recurrence,
  })
  return upsertEvent(document, {
    ...copy,
    recurrenceUntil: event.recurrenceUntil,
    ...(event.recurrenceInterval ? { recurrenceInterval: event.recurrenceInterval } : {}),
    ...(event.recurrenceDays ? { recurrenceDays: event.recurrenceDays } : {}),
    ...(event.recurrenceMonthDays ? { recurrenceMonthDays: event.recurrenceMonthDays } : {}),
    ...(event.recurrenceNthWeekdays ? { recurrenceNthWeekdays: event.recurrenceNthWeekdays } : {}),
  })
}

const findOccurrence = (document: CalendarDocument, key: string, around: Date) => {
  const [eventId, day] = key.split('@')
  const event = document.events.find((item) => item.id === eventId)
  if (!event || !day) return null
  const rangeStart = addDays(parseDateKey(day) ?? around, -1)
  const rangeEnd = addDays(rangeStart, 3)
  return expandOccurrences({ ...document, calendars: document.calendars.map((calendar) => ({ ...calendar, visible: true })) }, rangeStart, rangeEnd)
    .find((occurrence) => occurrence.key === key) ?? null
}

/** Which part of a repeating event an edit, move or resize changes. */
export type OccurrenceScope = 'one' | 'series'

const DAY_MS_MODEL = 86_400_000

/**
 * The weekday, month-day and nth-weekday lists of a series after one occurrence moved from `from` to `to` (local
 * dates). The master start moves by the same days, so each list entry moves with it: without this a weekly
 * Mon+Wed series dragged Wed -> Thu would start on Tuesday, lose its first Monday and stay on Mon+Wed.
 */
const shiftedRule = (master: CalendarEvent, from: Date, to: Date): Partial<CalendarEvent> => {
  const dayShift = Math.round((Date.UTC(to.getFullYear(), to.getMonth(), to.getDate())
    - Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) / DAY_MS_MODEL)
  const result: Partial<CalendarEvent> = {}
  if (master.recurrence === 'weekly' && master.recurrenceDays?.length) {
    result.recurrenceDays = [...new Set(master.recurrenceDays.map((day) => (((day + dayShift) % 7) + 7) % 7))].sort((a, b) => a - b)
  }
  if (master.recurrence === 'monthly' && master.recurrenceMonthDays?.length) {
    const monthShift = to.getDate() - from.getDate()
    result.recurrenceMonthDays = [...new Set(master.recurrenceMonthDays.map((day) => Math.min(31, Math.max(1, day + monthShift))))]
      .sort((a, b) => a - b)
  }
  if (master.recurrence === 'monthly' && master.recurrenceNthWeekdays?.length) {
    if (master.recurrenceNthWeekdays.length === 1) {
      // One rule follows the date it was dropped on: second Monday dragged to the third Thursday is "3rd Thursday".
      const [entry] = master.recurrenceNthWeekdays
      const length = new Date(to.getFullYear(), to.getMonth() + 1, 0).getDate()
      const n = entry.n > 0 ? Math.ceil(to.getDate() / 7) : -Math.ceil((length - to.getDate() + 1) / 7)
      result.recurrenceNthWeekdays = [{ n, weekday: to.getDay() }]
    } else {
      result.recurrenceNthWeekdays = cleanNthWeekdays(master.recurrenceNthWeekdays.map((entry) => ({
        n: entry.n, weekday: (((entry.weekday + dayShift) % 7) + 7) % 7,
      })))
    }
  }
  return result
}

/**
 * Applies a new span of one occurrence to the whole series: the master start moves by the same amount
 * (wall clock for timed events, days for all-day ones) and keeps the new length. Exceptions stay.
 * `nextStart` and `nextEnd` use the master's own format (all-day: inclusive date keys).
 */
const seriesSpan = (
  master: CalendarEvent,
  occurrence: CalendarOccurrence,
  nextStart: string,
  nextEnd: string,
  rotateRule = true,
) => {
  const masterStart = parseWall(master.start, master.allDay)
  if (!masterStart) return null
  if (master.allDay) {
    const from = parseDateKey(dateKey(occurrence.start))
    const to = parseDateKey(nextStart.slice(0, 10))
    const last = parseDateKey(nextEnd.slice(0, 10))
    if (!from || !to || !last) return null
    const shift = Math.round((to.getTime() - from.getTime()) / DAY_MS_MODEL)
    const span = Math.max(0, Math.round((last.getTime() - to.getTime()) / DAY_MS_MODEL))
    const start = addDays(startOfDay(masterStart), shift)
    return {
      start: dateKey(start),
      end: dateKey(addDays(start, span)),
      ...(rotateRule ? shiftedRule(master, from, to) : {}),
    }
  }
  const from = occurrence.start
  const to = parseWall(nextStart)
  const end = parseWall(nextEnd)
  if (!to || !end) return null
  const start = addWallMinutes(masterStart, wallMinutesBetween(from, to))
  return {
    start: wallKey(start),
    end: wallKey(addWallMinutes(start, Math.max(0, wallMinutesBetween(to, end)))),
    ...(rotateRule ? shiftedRule(master, startOfDay(from), startOfDay(to)) : {}),
  }
}

export const moveOccurrence = (document: CalendarDocument, key: string, nextStart: Date, scope: OccurrenceScope = 'one'): CalendarDocument => {
  const occurrence = findOccurrence(document, key, nextStart)
  if (!occurrence) return document
  const delta = nextStart.getTime() - occurrence.start.getTime()
  if (!delta) return document
  const instanceDay = key.split('@')[1]
  const nextEnd = occurrence.event.allDay
    ? new Date(occurrence.end.getTime() + delta)
    : addWallMinutes(nextStart, wallMinutesBetween(occurrence.start, occurrence.end))
  if (scope === 'series' && occurrence.event.recurrence !== 'none') {
    const span = seriesSpan(
      occurrence.event, occurrence,
      occurrence.event.allDay ? dateKey(nextStart) : wallKey(nextStart),
      occurrence.event.allDay ? dateKey(addDays(startOfDay(nextEnd), -1)) : wallKey(nextEnd),
    )
    return span ? replaceEvent(document, { ...occurrence.event, ...span }) : document
  }
  // The first day of a series detaches like every later one; only a single event is rewritten in place.
  if (occurrence.event.recurrence === 'none') {
    return replaceEvent(document, {
      ...occurrence.event,
      start: occurrence.event.allDay ? dateKey(nextStart) : wallKey(nextStart),
      end: occurrence.event.allDay ? dateKey(addDays(startOfDay(nextEnd), -1)) : wallKey(nextEnd),
    })
  }
  const detached = createEvent({
    calendarId: occurrence.event.calendarId,
    title: occurrence.event.title,
    start: nextStart,
    end: nextEnd,
    allDay: occurrence.event.allDay,
    location: occurrence.event.location,
    notes: occurrence.event.notes,
    notePath: occurrence.event.notePath,
  })
  return upsertEvent(replaceEvent(document, {
    ...occurrence.event,
    exceptionDates: [...occurrence.event.exceptionDates, instanceDay],
  }), detached)
}

export const resizeOccurrence = (document: CalendarDocument, key: string, nextEnd: Date, scope: OccurrenceScope = 'one'): CalendarDocument => {
  const occurrence = findOccurrence(document, key, nextEnd)
  if (!occurrence) return document
  if (nextEnd.getTime() <= occurrence.start.getTime()) return document
  const instanceDay = key.split('@')[1]
  if (scope === 'series' && occurrence.event.recurrence !== 'none') {
    const span = seriesSpan(
      occurrence.event, occurrence,
      occurrence.event.allDay ? dateKey(occurrence.start) : wallKey(occurrence.start),
      occurrence.event.allDay ? dateKey(addDays(startOfDay(nextEnd), -1)) : wallKey(nextEnd),
    )
    return span ? replaceEvent(document, { ...occurrence.event, ...span }) : document
  }
  if (occurrence.event.recurrence === 'none') {
    return replaceEvent(document, {
      ...occurrence.event,
      end: occurrence.event.allDay ? dateKey(addDays(startOfDay(nextEnd), -1)) : wallKey(nextEnd),
    })
  }
  const detached = createEvent({
    calendarId: occurrence.event.calendarId,
    title: occurrence.event.title,
    start: occurrence.start,
    end: nextEnd,
    allDay: occurrence.event.allDay,
    location: occurrence.event.location,
    notes: occurrence.event.notes,
    notePath: occurrence.event.notePath,
  })
  return upsertEvent(replaceEvent(document, {
    ...occurrence.event,
    exceptionDates: [...occurrence.event.exceptionDates, instanceDay],
  }), detached)
}

export const skipOccurrence = (document: CalendarDocument, key: string): CalendarDocument => {
  const [eventId, day] = key.split('@')
  const event = document.events.find((item) => item.id === eventId)
  if (!event || !day) return document
  if (event.recurrence === 'none') return deleteEvent(document, event.id)
  const masterDay = dateKey(parseWall(event.start, event.allDay) ?? new Date())
  if (masterDay === day) {
    // Moving a monthly or yearly series onto the clamped next day would
    // forget the original day, so that first day is skipped instead.
    if (event.recurrence === 'monthly' || event.recurrence === 'yearly' || hasDayList(event)) {
      if (event.exceptionDates.includes(day)) return document
      return replaceEvent(document, {
        ...event,
        exceptionDates: [...event.exceptionDates, day],
      })
    }
    const bounds = eventBounds(event)
    if (!bounds) return deleteEvent(document, event.id)
    const next = nextInstanceStart(bounds.start, event.recurrence, event.recurrenceInterval ?? 1)
    // Skipping the last instance of a series that already ends leaves nothing to show: delete it.
    if (event.recurrenceUntil && dateKey(next) > event.recurrenceUntil) return deleteEvent(document, event.id)
    const duration = bounds.end.getTime() - bounds.start.getTime()
    const nextEnd = new Date(next.getTime() + duration)
    return replaceEvent(document, {
      ...event,
      start: event.allDay ? dateKey(next) : wallKey(next),
      end: event.allDay ? dateKey(addDays(startOfDay(nextEnd), -1)) : wallKey(nextEnd),
    })
  }
  return replaceEvent(document, { ...event, exceptionDates: [...event.exceptionDates, day] })
}

export const viewRange = (view: CalendarViewId, cursor: Date) => {
  const day = startOfDay(cursor)
  if (view === 'day') return { start: day, end: addDays(day, 1), days: [day] }
  if (view === 'three') {
    return { start: day, end: addDays(day, 3), days: [day, addDays(day, 1), addDays(day, 2)] }
  }
  if (view === 'week') {
    const start = startOfWeek(day)
    return { start, end: addDays(start, 7), days: Array.from({ length: 7 }, (_, index) => addDays(start, index)) }
  }
  if (view === 'month') {
    const first = new Date(day.getFullYear(), day.getMonth(), 1)
    const start = startOfWeek(first)
    const days = Array.from({ length: 42 }, (_, index) => addDays(start, index))
    return { start, end: addDays(start, 42), days }
  }
  const start = addDays(day, -1)
  const days = Array.from({ length: 21 }, (_, index) => addDays(start, index))
  return { start, end: addDays(start, 21), days }
}

export const shiftCursor = (view: CalendarViewId, cursor: Date, delta: number) => {
  if (view === 'month') return addMonths(cursor, delta)
  if (view === 'week') return addDays(cursor, delta * 7)
  if (view === 'three') return addDays(cursor, delta * 3)
  if (view === 'agenda') return addDays(cursor, delta * 7)
  return addDays(cursor, delta)
}

/** Which events have `query` in their title, place, notes, note or calendar. */
const eventMatcher = (query: string, calendars: CalendarDef[]) => {
  const needle = query.trim().toLocaleLowerCase('de')
  const names = new Map(calendars.map((calendar) => [calendar.id, calendar.name.toLocaleLowerCase('de')]))
  return (event: CalendarEvent) => [event.title, event.location, event.notes, event.notePath, names.get(event.calendarId) ?? '']
    .join('\n').toLocaleLowerCase('de').includes(needle)
}

export const searchOccurrences = (occurrences: CalendarOccurrence[], query: string, calendars: CalendarDef[]) => {
  if (!query.trim()) return occurrences
  const matches = eventMatcher(query, calendars)
  return occurrences.filter((occurrence) => matches(occurrence.event))
}

/** The first instance of `event` that starts at or after `limit` (forward), or the last one that is over by `limit`. */
const nearestInstance = (event: CalendarEvent, limit: Date, forward: boolean): CalendarOccurrence | null => {
  const bounds = eventBounds(event)
  if (!bounds) return null
  const duration = bounds.end.getTime() - bounds.start.getTime()
  if (duration <= 0) return null
  const until = event.recurrenceUntil ? parseDateKey(event.recurrenceUntil) : null
  const untilEnd = until ? addDays(until, 1) : null
  const spanDays = Math.max(1, Math.round(duration / 86_400_000))
  const endOf = (start: Date) => (event.allDay ? addDays(start, spanDays) : new Date(start.getTime() + duration))
  const skipped = new Set(event.exceptionDates)
  const interval = event.recurrenceInterval && event.recurrenceInterval > 1 ? event.recurrenceInterval : 1
  // A series that ended long ago: backwards from its end, not from the shown days.
  const from = !forward && untilEnd && untilEnd < limit ? untilEnd : limit
  let best: Date | null = null
  for (const series of seriesFor(event, bounds.start)) {
    // The step is an estimate a little too early: forwards it is walked up from there, backwards from a few steps later.
    const near = firstStepFor(series.origin, event.recurrence, from, 0, interval)
    const last = event.recurrence === 'none' ? 0 : forward ? near + 500 : near + 3
    for (let step = forward ? near : last; forward ? step <= last : step >= 0; step += forward ? 1 : -1) {
      const start = series.at(step)
      if (forward ? (untilEnd && start >= untilEnd) || (best && start >= best) : best && start <= best) break
      if (skipped.has(dateKey(start)) || (untilEnd && start >= untilEnd)) continue
      if (forward ? start < limit : endOf(start) > limit) continue
      best = start
      break
    }
  }
  return best && { event, start: best, end: endOf(best), key: `${event.id}@${dateKey(best)}` }
}

/**
 * The nearest event with `query` outside the days that are shown: `forward` the first one after them, else the last one
 * before them. Nothing on that side: the nearest one on the other side. Asked with every letter, so it goes from event to
 * event and never through the days in between.
 */
export const nextSearchMatch = (document: CalendarDocument, query: string, shown: { start: Date, end: Date }, forward: boolean): CalendarOccurrence | null => {
  if (!query.trim()) return null
  const visible = new Set(document.calendars.filter((calendar) => calendar.visible).map((calendar) => calendar.id))
  const matches = eventMatcher(query, document.calendars)
  const events = document.events.filter((event) => visible.has(event.calendarId) && matches(event))
  const nearest = (ahead: boolean) => {
    let best: CalendarOccurrence | null = null
    // Day keys sort like days: what is over, on the other side or farther away than the best one so far needs no calculation.
    const edge = dateKey(ahead ? shown.end : shown.start)
    let bestKey = ''
    for (const event of events) {
      const first = event.start.slice(0, 10)
      const last = event.recurrence === 'none' ? first : event.recurrenceUntil ?? '9999-12-31'
      if (ahead ? last < edge || (bestKey && first > bestKey) : first > edge || last < bestKey) continue
      const found = nearestInstance(event, ahead ? shown.end : shown.start, ahead)
      if (!found || (best && (ahead ? found.start >= best.start : found.start <= best.start))) continue
      best = found
      bestKey = dateKey(found.start)
    }
    return best
  }
  return nearest(forward) ?? nearest(!forward)
}

export const minutesSinceMidnight = (date: Date) => date.getHours() * 60 + date.getMinutes()

export const calendarById = (document: CalendarDocument, id: string) => (
  document.calendars.find((calendar) => calendar.id === id) ?? document.calendars[0]
)

const recurrenceRuleKey = (event: CalendarEvent) => JSON.stringify([
  event.recurrence, event.recurrenceInterval ?? null, event.recurrenceDays ?? null, event.recurrenceMonthDays ?? null,
  event.recurrenceNthWeekdays ?? null, event.recurrenceUntil ?? null,
])

/**
 * The repeat rule was changed for one event of a series. A single event has no rule of its own, so the editor asks before it
 * saves: the whole series, or back. (`saveOccurrenceEdit` would drop the rule, or on the first day change every event.)
 */
export const ruleChangeNeedsSeries = (opened: CalendarEvent, edited: CalendarEvent, scope: OccurrenceScope): boolean => (
  scope === 'one' && opened.recurrence !== 'none' && recurrenceRuleKey(opened) !== recurrenceRuleKey(edited)
)

/** Writes a popover edit. A later repeat instance becomes its own event; the series skips that day. */
export const saveOccurrenceEdit = (
  document: CalendarDocument,
  key: string | null,
  next: CalendarEvent,
  scope: OccurrenceScope = 'one',
  /** The id of the event made from one day of a series. */
  ownId: string = newId(),
): CalendarDocument => {
  if (!key) return upsertEvent(document, next)
  const [eventId, day] = key.split('@')
  const master = document.events.find((event) => event.id === eventId)
  if (!master || !day) return upsertEvent(document, next)
  const masterStart = parseWall(master.start, master.allDay)
  const masterDay = masterStart ? dateKey(masterStart) : day
  // The first day of a series detaches like every later one. Changing the repeat rule itself is the one way to
  // edit the series, so that (and only that) is written to the master.
  const ruleChanged = recurrenceRuleKey(master) !== recurrenceRuleKey(next)
  if (scope === 'series' && master.recurrence !== 'none') {
    const occurrence = findOccurrence(document, key, parseDateKey(day) ?? new Date())
    const span = occurrence ? seriesSpan(master, occurrence, next.start, next.end, !ruleChanged) : null
    if (!span) return document
    return upsertEvent(document, { ...next, ...span, id: master.id, exceptionDates: master.exceptionDates })
  }
  if (master.recurrence === 'none' || (masterDay === day && !hasDayList(master) && ruleChanged)) {
    return upsertEvent(document, { ...next, id: master.id, exceptionDates: master.recurrence === 'none' ? [] : next.exceptionDates })
  }
  const skipped = replaceEvent(document, {
    ...master,
    exceptionDates: [...master.exceptionDates, day],
  })
  const detached = sanitizeEvent({
    ...next,
    id: ownId,
    recurrence: 'none',
    recurrenceUntil: null,
    exceptionDates: [],
  }, new Set(skipped.calendars.map((calendar) => calendar.id)))
  return detached ? upsertEvent(skipped, detached) : skipped
}

const sameValue = (left: unknown, right: unknown) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
const TIME_FIELDS = ['start', 'end', 'allDay'] as const
/** One thing, like the times: a rule put together from two sides would be one nobody set. */
const RULE_FIELDS = ['recurrence', 'recurrenceUntil', 'recurrenceInterval', 'recurrenceDays', 'recurrenceMonthDays', 'recurrenceNthWeekdays'] as const

/**
 * The editor holds a copy of the event from when it was opened. Another device may have changed the event since (the
 * calendar reloaded behind the open dialog). Only what the user changed in the dialog is written over the current
 * event; every other field keeps the newer synced value. A repeating occurrence's times stay the editor's: they are
 * the occurrence's, not the series' stored ones.
 */
export const rebaseEditedEvent = (
  opened: CalendarEvent,
  edited: CalendarEvent,
  current: CalendarEvent | undefined,
  recurring = false,
): CalendarEvent => {
  if (!current || current.id !== edited.id) return edited
  const result: Record<string, unknown> = { ...edited }
  const timeUnchanged = TIME_FIELDS.every((field) => sameValue(edited[field], opened[field]))
  const ruleUnchanged = RULE_FIELDS.every((field) => sameValue(edited[field], opened[field]))
  for (const key of new Set([...Object.keys(edited), ...Object.keys(current)])) {
    if ((TIME_FIELDS as readonly string[]).includes(key)) continue
    const field = key as keyof CalendarEvent
    if ((RULE_FIELDS as readonly string[]).includes(key) ? ruleUnchanged : sameValue(edited[field], opened[field])) {
      if (field in current) result[key] = current[field]
      else delete result[key]
    }
  }
  if (timeUnchanged && !recurring) for (const field of TIME_FIELDS) result[field] = current[field]
  return result as unknown as CalendarEvent
}
