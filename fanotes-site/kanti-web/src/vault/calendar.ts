// The own calendar (Kalender.md): recurrence and series edits, ported from android/core desk/CalendarEdit.kt
// so the browser and the app agree on which days an event covers and what "only this one" does.
import { unchanged, withChanges, type FormSession, type SaveProblem } from './edits'
import { newId, type CalendarDocument, type CalendarEvent, type Recurrence } from './files'

const DAY_MS = 86_400_000
const MINUTE_MS = 60_000
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/u
const WALL_KEY = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/u

/** Wall-clock text as milliseconds, read as UTC so no time zone or daylight-saving shift gets in. */
export const dayMs = (day: string): number | null => {
  if (!DAY_KEY.test(day)) return null
  const ms = Date.parse(`${day}T00:00:00Z`)
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day ? null : ms
}
export const wallMs = (value: string): number | null => {
  const match = WALL_KEY.exec(value)
  if (!match) return null
  const day = dayMs(match[1])
  const hour = Number(match[2])
  const minute = Number(match[3])
  return day === null || hour > 23 || minute > 59 ? null : day + hour * 3_600_000 + minute * MINUTE_MS
}
export const dayText = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
export const wallText = (ms: number): string => new Date(ms).toISOString().slice(0, 16)

/** A short month clamps that one instance; the next month uses the original day again. */
export const monthShift = (origin: number, months: number): number => {
  const date = new Date(origin)
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1))
  const length = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  return Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(date.getUTCDate(), length))
}

/** The nth repeat, counted from the original start rather than from the previous clamped day. */
export const instanceStart = (origin: number, step: number, recurrence: string): number => {
  const day = origin - (origin % DAY_MS)
  const time = origin - day
  const moved = recurrence === 'weekly' ? day + 7 * step * DAY_MS
    : recurrence === 'monthly' ? monthShift(day, step)
      : recurrence === 'yearly' ? monthShift(day, 12 * step)
        : day + step * DAY_MS
  return moved + time
}

const isRecurring = (recurrence: string) => recurrence === 'daily' || recurrence === 'weekly' || recurrence === 'monthly' || recurrence === 'yearly'

// ── The rules of a series (Kotlin calendarSeriesFor, desktop seriesFor) ───────

/** `n` is 1..5 or -5..-1 (-1 = last); `weekday` is 0 = Sunday … 6 = Saturday. */
export interface NthWeekday { n: number; weekday: number }

const wholeNumbers = (value: unknown, min: number, max: number): number[] => (Array.isArray(value)
  ? [...new Set(value.filter((item): item is number => Number.isInteger(item) && item >= min && item <= max))].sort((a, b) => a - b)
  : [])

const nthWeekdays = (value: unknown): NthWeekday[] => {
  if (!Array.isArray(value)) return []
  const seen = new Map<string, NthWeekday>()
  for (const item of value as Array<Partial<NthWeekday> | null>) {
    const n = item?.n
    const weekday = item?.weekday
    if (typeof n !== 'number' || typeof weekday !== 'number' || !Number.isInteger(n) || !Number.isInteger(weekday) || n === 0 || n < -5 || n > 5 || weekday < 0 || weekday > 6) continue
    seen.set(`${n}:${weekday}`, { n, weekday })
  }
  return [...seen.values()].sort((a, b) => a.weekday - b.weekday || a.n - b.n)
}

/** The repeat fields the desktop and the tablet write (the file keeps them beside the ones this app names). */
const repeatRule = (event: CalendarEvent) => {
  const interval = event.extra?.recurrenceInterval
  return {
    interval: typeof interval === 'number' && Number.isInteger(interval) && interval >= 2 && interval <= 999 ? interval : 1,
    days: event.recurrence === 'weekly' ? wholeNumbers(event.extra?.recurrenceDays, 0, 6) : [],
    monthDays: event.recurrence === 'monthly' ? wholeNumbers(event.extra?.recurrenceMonthDays, 1, 31) : [],
    nth: event.recurrence === 'monthly' ? nthWeekdays(event.extra?.recurrenceNthWeekdays) : [],
  }
}

/** What a note on the page names: the rule as the series is expanded. `unknown`: the file holds more than this page can name. */
export interface RepeatParts { kind: Exclude<Recurrence, 'none'>; interval: number; days: number[]; monthDays: number[]; nth: NthWeekday[]; unknown: boolean }

export const repeatParts = (event: CalendarEvent): RepeatParts | null => {
  if (event.recurrence === 'none') return null
  const { interval, days, monthDays, nth } = repeatRule(event)
  const unknown = Object.keys(event.extra ?? {}).some((key) => key.startsWith('recurrence') && !Object.hasOwn(REPEAT_FIELDS, key))
  // Weekdays of the month win over days of the month.
  return { kind: event.recurrence, interval, days, monthDays: nth.length ? [] : monthDays, nth, unknown }
}

/** A series whose days come from a list of weekdays or month days: its start need not be one of them. */
const hasDayList = (event: CalendarEvent): boolean => {
  const rule = repeatRule(event)
  return rule.days.length + rule.monthDays.length + rule.nth.length > 0
}

/** Whether a change of the day `day` leaves the other days alone: every later day, and each day of a series with a day list. */
export const detachesOneDay = (event: CalendarEvent, day: string): boolean => isRecurring(event.recurrence) && (event.start.slice(0, 10) !== day || hasDayList(event))

const monthLength = (first: Date) => new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()

/** Day of the month of the nth weekday of `first`'s month, clamped into the month. */
const nthWeekdayDay = (first: Date, { n, weekday }: NthWeekday): number => {
  const length = monthLength(first)
  if (n > 0) {
    let day = 1 + ((weekday - first.getUTCDay() + 7) % 7) + (n - 1) * 7
    while (day > length) day -= 7
    return day
  }
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), length)).getUTCDay()
  let day = length - ((last - weekday + 7) % 7) + (n + 1) * 7
  while (day < 1) day += 7
  return day
}

/**
 * The start sequences of an event, each as "its n-th start": a plain series is one; weekly weekdays, monthly month
 * days and nth weekdays are one each, so every interval stays right. Weeks start on Monday.
 */
const seriesFor = (event: CalendarEvent, start: number): Array<(step: number) => number> => {
  const { interval, days, monthDays, nth } = repeatRule(event)
  const day = start - (start % DAY_MS)
  const time = start - day
  if (days.length) {
    const weekStart = day - ((new Date(day).getUTCDay() + 6) % 7) * DAY_MS
    return days.map((weekday) => {
      let origin = weekStart + ((weekday + 6) % 7) * DAY_MS + time
      if (origin < start) origin += 7 * interval * DAY_MS
      return (step: number) => origin + step * 7 * interval * DAY_MS
    })
  }
  const inMonths = (dayOfMonth: (first: Date) => number) => {
    const anchor = new Date(start)
    const at = (months: number) => {
      const first = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + months, 1))
      return Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), dayOfMonth(first)) + time
    }
    const base = at(0) < start ? interval : 0
    return (step: number) => at(base + step * interval)
  }
  if (nth.length) return nth.map((entry) => inMonths((first) => nthWeekdayDay(first, entry)))
  if (monthDays.length) return monthDays.map((monthDay) => inMonths((first) => Math.min(monthDay, monthLength(first))))
  return [(step: number) => instanceStart(start, step * interval, event.recurrence)]
}

/**
 * The first repeat that can still reach into a window (Kotlin calendarFirstStep): a daily event that began years
 * ago still has today's day. Stays two short of the estimate, which covers month ends and the event's length.
 */
const firstStep = (origin: number, windowStart: number, duration: number, recurrence: string, interval: number): number => {
  const to = windowStart - (Math.floor(duration / DAY_MS) + 1) * DAY_MS
  if (!isRecurring(recurrence) || !(to > origin)) return 0
  const from = new Date(origin)
  const until = new Date(to)
  const months = (until.getUTCFullYear() - from.getUTCFullYear()) * 12 + until.getUTCMonth() - from.getUTCMonth() - (until.getUTCDate() < from.getUTCDate() ? 1 : 0)
  const days = Math.floor((to - origin) / DAY_MS)
  const estimate = recurrence === 'weekly' ? Math.floor(days / 7) : recurrence === 'monthly' ? months : recurrence === 'yearly' ? Math.floor(months / 12) : days
  return Math.max(0, Math.floor(estimate / interval) - 2)
}

export interface Span { key: string; event: CalendarEvent; start: number; end: number }

/** First start and (exclusive) end of an event; an all-day event ends at the start of the day after its last day. */
export const spanBounds = (event: CalendarEvent): { start: number; end: number } | null => {
  if (event.allDay || !event.start.includes('T')) {
    const start = dayMs(event.start.slice(0, 10))
    if (start === null) return null
    const inclusive = dayMs(event.end.slice(0, 10)) ?? start
    return { start, end: Math.max(inclusive, start) + DAY_MS }
  }
  const start = wallMs(event.start)
  if (start === null) return null
  const parsedEnd = wallMs(event.end)
  return { start, end: parsedEnd === null || parsedEnd <= start ? start + 30 * MINUTE_MS : parsedEnd }
}

/** Every occurrence that touches [rangeStart, rangeEnd), series expanded, skipped days left out. */
export const occurrenceSpans = (document: CalendarDocument, rangeStart: number, rangeEnd: number, onlyVisible = true): Span[] => {
  const visible = new Set(document.calendars.filter((calendar) => calendar.visible || !onlyVisible).map((calendar) => calendar.id))
  const spans: Span[] = []
  for (const event of document.events) {
    if (!visible.has(event.calendarId)) continue
    const bounds = spanBounds(event)
    if (!bounds) continue
    const duration = bounds.end - bounds.start
    if (duration <= 0) continue
    const until = event.recurrenceUntil ? dayMs(event.recurrenceUntil) : null
    const untilEnd = until === null ? null : until + DAY_MS
    const skipped = new Set(event.exceptionDates)
    const { interval } = repeatRule(event)
    const seen = new Set<string>()
    for (const at of seriesFor(event, bounds.start)) {
      let step = firstStep(at(0), rangeStart, duration, event.recurrence, interval)
      let cursor = at(step)
      for (let guard = 0; cursor < rangeEnd && guard < 500; guard += 1) {
        if (untilEnd !== null && cursor >= untilEnd) break
        const end = cursor + duration
        const day = dayText(cursor)
        if (!skipped.has(day) && !seen.has(day) && end > rangeStart) {
          seen.add(day)
          spans.push({ key: `${event.id}@${day}`, event, start: cursor, end })
        }
        if (!isRecurring(event.recurrence)) break
        step += 1
        const next = at(step)
        if (!(next > cursor)) break
        cursor = next
      }
    }
  }
  return spans.sort((a, b) => a.start - b.start || a.event.title.toLowerCase().localeCompare(b.event.title.toLowerCase(), 'de'))
}

// ── Edits ────────────────────────────────────────────────────────────────────

const clean = (value: string, max: number) => value.replace(/\s+/gu, ' ').trim().slice(0, max)
const validDay = (value: string) => dayMs(value) !== null

/**
 * The desktop's and the tablet's repeat fields. This app does not model them yet and keeps them in `extra`; which of
 * them stay with which kind of repeat is the desktop's rule (lib/calendarModel.ts sanitizeEvent).
 */
const REPEAT_FIELDS: Record<string, (recurrence: string) => boolean> = {
  recurrenceInterval: isRecurring,
  recurrenceDays: (recurrence) => recurrence === 'weekly',
  recurrenceMonthDays: (recurrence) => recurrence === 'monthly',
  recurrenceNthWeekdays: (recurrence) => recurrence === 'monthly',
}
const keptExtra = (extra: Record<string, unknown> | undefined, recurrence: string) =>
  extra && Object.fromEntries(Object.entries(extra).filter(([key]) => !Object.hasOwn(REPEAT_FIELDS, key) || REPEAT_FIELDS[key](recurrence)))

const upsert = (document: CalendarDocument, event: CalendarEvent): CalendarDocument => ({
  ...document,
  events: document.events.some((item) => item.id === event.id) ? document.events.map((item) => (item.id === event.id ? event : item)) : [...document.events, event],
})

const normalizeBounds = (startRaw: string, endRaw: string, allDay: boolean): { start: string; end: string } | null => {
  if (allDay) {
    const start = dayMs(startRaw.slice(0, 10))
    const end = dayMs(endRaw.slice(0, 10))
    if (start === null || end === null) return null
    return { start: dayText(start), end: dayText(Math.max(start, end)) }
  }
  const start = wallMs(startRaw)
  if (start === null) return null
  const parsedEnd = wallMs(endRaw)
  const end = parsedEnd === null || parsedEnd <= start ? start + 30 * MINUTE_MS : parsedEnd
  return { start: wallText(start), end: wallText(end) }
}

/** Kotlin sanitizeCalendarEvent: null when the title, the calendar or the dates are not usable. */
export const sanitizeEvent = (event: CalendarEvent, calendarIds: Set<string>): CalendarEvent | null => {
  const title = clean(event.title, 240)
  if (!title) return null
  const calendarId = clean(event.calendarId, 80)
  if (!calendarIds.has(calendarId)) return null
  const bounds = normalizeBounds(event.start, event.end, event.allDay)
  if (!bounds) return null
  const recurrence = isRecurring(event.recurrence) ? event.recurrence : 'none'
  return {
    ...event,
    id: clean(event.id, 80) || newId(),
    calendarId,
    title,
    start: bounds.start,
    end: bounds.end,
    location: clean(event.location, 160),
    notes: event.notes.slice(0, 4000),
    notePath: clean(event.notePath, 400),
    recurrence,
    recurrenceUntil: recurrence !== 'none' && event.recurrenceUntil && validDay(event.recurrenceUntil) ? event.recurrenceUntil : null,
    exceptionDates: recurrence === 'none' ? [] : [...new Set(event.exceptionDates.filter(validDay))].slice(0, 400),
    extra: keptExtra(event.extra, recurrence),
  }
}

export const deleteEvent = (document: CalendarDocument, id: string): CalendarDocument => ({ ...document, events: document.events.filter((event) => event.id !== id) })

const advance = (value: string, allDay: boolean, recurrence: string, interval: number): string => {
  const dateOnly = allDay || !value.includes('T')
  const moment = dateOnly ? dayMs(value.slice(0, 10)) : wallMs(value)
  if (moment === null) return value
  const next = instanceStart(moment, interval, recurrence)
  return dateOnly ? dayText(next) : wallText(next)
}

/**
 * Drop one day of an event. A single event is deleted. A later repeat is recorded as an exception. The first
 * day of a daily or weekly series moves to the next repeat; a monthly or yearly series, and one with a day list,
 * keeps its start and records the first day as an exception (so a short month does not stick).
 */
export const skipOccurrence = (document: CalendarDocument, id: string, day: string): CalendarDocument => {
  const event = document.events.find((item) => item.id === id)
  if (!event) return document
  if (!isRecurring(event.recurrence)) return deleteEvent(document, id)
  const patch = (change: (item: CalendarEvent) => CalendarEvent): CalendarDocument => ({ ...document, events: document.events.map((item) => (item.id === id ? change(item) : item)) })
  if (event.start.slice(0, 10) === day) {
    if (hasDayList(event) || event.recurrence === 'monthly' || event.recurrence === 'yearly') return event.exceptionDates.includes(day) ? document : patch((item) => ({ ...item, exceptionDates: [...item.exceptionDates, day] }))
    const { interval } = repeatRule(event)
    return patch((item) => ({ ...item, start: advance(item.start, item.allDay, item.recurrence, interval), end: advance(item.end, item.allDay, item.recurrence, interval) }))
  }
  return event.exceptionDates.includes(day) ? document : patch((item) => ({ ...item, exceptionDates: [...item.exceptionDates, day] }))
}

/** The start and end of the series' event moved onto one of its later days (what the editor shows for that day). */
export const shiftTo = (event: CalendarEvent, day: string): { start: string; end: string } => {
  const first = dayMs(event.start.slice(0, 10))
  const target = dayMs(day)
  if (first === null || target === null) return { start: event.start, end: event.end }
  const delta = target - first
  const move = (value: string) => (event.allDay || !value.includes('T') ? dayText((dayMs(value.slice(0, 10)) ?? 0) + delta) : wallText((wallMs(value) ?? 0) + delta))
  return { start: move(event.start), end: move(event.end) }
}

/**
 * The day lists of a series whose day was moved while its rule was changed (desktop shiftedRule): without this the
 * moved day is none of the listed ones and disappears.
 */
const movedLists = (event: CalendarEvent, from: string, to: string): CalendarEvent => {
  const first = dayMs(from.slice(0, 10))
  const second = dayMs(to.slice(0, 10))
  if (first === null || second === null || first === second) return event
  const { days, monthDays, nth } = repeatRule(event)
  const shift = Math.round((second - first) / DAY_MS)
  const turned = (weekday: number) => (((weekday + shift) % 7) + 7) % 7
  const extra = { ...event.extra }
  if (days.length) extra.recurrenceDays = [...new Set(days.map(turned))].sort((a, b) => a - b)
  if (monthDays.length) {
    const by = new Date(second).getUTCDate() - new Date(first).getUTCDate()
    extra.recurrenceMonthDays = [...new Set(monthDays.map((day) => Math.min(31, Math.max(1, day + by))))].sort((a, b) => a - b)
  }
  if (nth.length === 1) {
    // One rule follows the date: second Monday moved to the third Thursday is "3rd Thursday".
    const date = new Date(second)
    const length = monthLength(date)
    const n = nth[0].n > 0 ? Math.ceil(date.getUTCDate() / 7) : -Math.ceil((length - date.getUTCDate() + 1) / 7)
    extra.recurrenceNthWeekdays = [{ n, weekday: date.getUTCDay() }]
  } else if (nth.length) {
    extra.recurrenceNthWeekdays = nthWeekdays(nth.map((entry) => ({ n: entry.n, weekday: turned(entry.weekday) })))
  }
  return { ...event, extra }
}

/** An open event form. `oneDay`: it was opened on a later day of a series and said it changes only that day. */
export interface EventSession extends FormSession<CalendarEvent> { oneDay: boolean }

const EVENT_GROUPS = [['calendarId'], ['title'], ['location'], ['notes'], ['start', 'end', 'allDay'], ['recurrence', 'recurrenceUntil']] as const
const repeatFields = (extra: Record<string, unknown> | undefined, wanted: boolean) => Object.fromEntries(Object.entries(extra ?? {}).filter(([key]) => Object.hasOwn(REPEAT_FIELDS, key) === wanted))

/**
 * The person's changes on the event as the file holds it now. The repeat rule is one thing: when the form changed it,
 * the fields it does not show come from the event the form was opened with (sanitizeEvent drops those that do not fit
 * the chosen kind of repeat); otherwise the file's rule stays as a whole. Skipped days are always the file's.
 */
const changedEvent = (current: CalendarEvent, next: CalendarEvent, session?: EventSession): CalendarEvent => {
  const result = withChanges<CalendarEvent>(current, next, EVENT_GROUPS, session)
  if (!session?.touched.has('recurrence')) return result
  return { ...result, extra: { ...repeatFields(current.extra, false), ...repeatFields(session.form.extra, true) } }
}

/**
 * Writes an editor save. `key` is `eventId@YYYY-MM-DD` (a series' occurrence) or null for a new event.
 * Editing a later repeat detaches it as its own event and the series skips that day; editing the series'
 * first day (or a single event) edits the event itself. A repeat rule changed on a later repeat counts from that
 * day on: the series ends the day before and a second one begins. Only what the form changed is written (`session`).
 * A blank or unusable edit changes nothing. When the event was deleted elsewhere, or its calendar was,
 * nothing is written and the reason is returned.
 */
export function saveOccurrence(document: CalendarDocument, key: string | null, next: CalendarEvent, detachedId: string | undefined, session: EventSession | undefined): CalendarDocument | SaveProblem
export function saveOccurrence(document: CalendarDocument, key: string | null, next: CalendarEvent, detachedId?: string): CalendarDocument
export function saveOccurrence(document: CalendarDocument, key: string | null, next: CalendarEvent, detachedId: string = newId(), session?: EventSession): CalendarDocument | SaveProblem {
  const ids = new Set(document.calendars.map((calendar) => calendar.id))
  const find = (id: string) => document.events.find((event) => event.id === id)
  const eventId = key ? key.split('@')[0] : ''
  const day = key && key.includes('@') ? key.slice(key.indexOf('@') + 1) : ''
  const master = key ? find(eventId) : undefined
  const mayAdd = !session?.existing || session.addBack
  const write = (into: CalendarDocument, event: CalendarEvent, before?: CalendarEvent): CalendarDocument | SaveProblem => {
    if (!ids.has(clean(event.calendarId, 80))) return session ? 'calendar' : document
    if (session && before && unchanged(before, event)) return into
    const cleaned = sanitizeEvent(event, ids)
    return cleaned ? upsert(into, cleaned) : document
  }
  const change = (current: CalendarEvent) => write(document, changedEvent(current, next, session), current)
  // As the form shows it: a new event, or one that comes back.
  const whole: CalendarEvent = { ...next, extra: session ? session.form.extra : master?.extra }
  const oneDay = DAY_KEY.test(day) && (session ? session.oneDay : Boolean(master && isRecurring(master.recurrence) && master.start.slice(0, 10) !== day))
  if (oneDay) {
    const ruleChanged = session && (session.touched.has('recurrence') || next.recurrence !== session.form.recurrence || (next.recurrenceUntil ?? null) !== (session.form.recurrenceUntil ?? null))
    if (ruleChanged) return fromThisDay(session)
    // A change of one day never changes a repeat rule.
    const changeDay = (current: CalendarEvent) => write(document, { ...changedEvent(current, next, session), recurrence: current.recurrence, recurrenceUntil: current.recurrenceUntil, extra: current.extra }, current)
    const copy = find(detachedId.slice(0, 80))
    // The day was detached by an earlier save of this form whose answer was lost.
    if (copy) return changeDay(copy)
    // The series became a single event elsewhere: that is the entry now.
    if (master && !isRecurring(master.recurrence)) return changeDay(master)
    if ((!master || master.exceptionDates.includes(day)) && !mayAdd) return 'gone'
    const single = { id: detachedId.slice(0, 80) || newId(), recurrence: 'none' as const, recurrenceUntil: null, exceptionDates: [] }
    // The day keeps the times the form showed, also when the series was moved meanwhile (desktop and tablet).
    const detached = master ? { ...changedEvent({ ...master, ...shiftTo(master, day) }, next, session), start: next.start, end: next.end, allDay: next.allDay, ...single } : { ...whole, ...single }
    // Nothing was changed: the day stays part of its series.
    if (session && !session.touched.size && master && !master.exceptionDates.includes(day)) return document
    const skipped: CalendarDocument = { ...document, events: document.events.map((item) => (item.id !== master?.id || item.exceptionDates.includes(day) ? item : { ...item, exceptionDates: [...item.exceptionDates, day] })) }
    return write(skipped, detached)
  }
  /** "This and following": the rule was changed on the day `day` of a series. */
  function fromThisDay(opened: EventSession): CalendarDocument | SaveProblem {
    // What was changed, before anything is written: it decides between moving the end and a second series.
    withChanges<CalendarEvent>(opened.form, next, EVENT_GROUPS, opened)
    // A series this form began already: what was worked out for it then stays, moved along with a moved day.
    const again = (existing: CalendarEvent) => {
      const changed = changedEvent(existing, next, opened)
      return write(document, changed.recurrence === existing.recurrence ? movedLists({ ...changed, extra: existing.extra }, existing.start, changed.start) : changed, existing)
    }
    const copyId = detachedId.slice(0, 80) || newId()
    const copy = find(copyId)
    // An earlier save of this form began the second series already and its answer was lost.
    if (copy) return again(copy)
    // The series became a single event elsewhere: that is the entry now.
    if (master && !isRecurring(master.recurrence)) return change(master)
    // The series itself already begins with this form's day and rule (it was replaced by an earlier save).
    if (master && master.start === next.start && master.recurrence === next.recurrence && (master.recurrenceUntil ?? null) === (next.recurrenceUntil ?? null)) return again(master)
    const deleted = !master || master.exceptionDates.includes(day)
    if (deleted && !mayAdd) return 'gone'
    if (!master) return write(document, { ...whole, id: copyId, exceptionDates: [] })
    const dayStart = dayMs(day) ?? 0
    const endBefore = dayText(dayStart - DAY_MS)
    const onlyUntil = opened.touched.size === 1 && next.recurrence === master.recurrence
    // Only the end date: the series itself gets it.
    if (onlyUntil) return write(document, changedEvent(master, next, opened), master)
    const shown: CalendarEvent = { ...master, ...shiftTo(master, day) }
    let following = changedEvent(shown, next, opened)
    // A monthly series on a shortened day keeps its own day of the month.
    const dayOfMonth = Number(master.start.slice(8, 10))
    if (following.recurrence === 'monthly' && master.recurrence === 'monthly' && !hasDayList(following) && following.start.slice(0, 10) === day && dayOfMonth > Number(day.slice(8, 10))) {
      following = { ...following, extra: { ...following.extra, recurrenceMonthDays: [dayOfMonth] } }
    }
    if (following.recurrence === master.recurrence) following = movedLists(following, shown.start, following.start)
    const exceptionDates = master.exceptionDates.filter((skipped) => skipped > day)
    // A series that ends sooner already (changed elsewhere) is not made longer.
    const earlier: CalendarEvent = { ...master, recurrenceUntil: master.recurrenceUntil && master.recurrenceUntil < endBefore ? master.recurrenceUntil : endBefore }
    // No day of the series comes before: it is replaced, not split.
    const firstOfSeries = dayMs(master.start.slice(0, 10)) ?? dayStart
    if (!occurrenceSpans({ calendars: document.calendars, events: [earlier] }, firstOfSeries, dayStart, false).length) return write(document, { ...following, id: master.id, exceptionDates }, master)
    const shortened = upsert(document, earlier)
    return write(shortened, { ...following, id: copyId, exceptionDates })
  }
  const current = master ?? find(next.id)
  if (current) return change(current)
  return mayAdd ? write(document, whole) : 'gone'
}

/**
 * The series a save of the form would write the changed rule into (this one, or the second one it begins), worked out
 * by the save itself. Writes nothing and leaves the form's session as it is.
 */
export const ruleAfterSave = (event: CalendarEvent, day: string, next: CalendarEvent, session: EventSession): CalendarEvent => {
  const readable = (value: string) => (next.allDay ? dayMs(value) : wallMs(value)) !== null
  // A field that still keeps the form from saving counts as not changed.
  const filled = { ...next, title: next.title.trim() ? next.title : session.form.title, start: readable(next.start) ? next.start : session.form.start, end: readable(next.end) ? next.end : session.form.end }
  const calendars = [{ id: filled.calendarId, name: '', color: '', visible: true }]
  const result = saveOccurrence({ calendars, events: [event] }, `${event.id}@${day}`, filled, 'preview', { ...session, touched: new Set(session.touched), addBack: false })
  if (typeof result === 'string') return event
  return result.events.find((item) => item.id === 'preview') ?? result.events.find((item) => item.id === event.id) ?? event
}

/** Where a new event goes, as on the desktop: the calendar used last while it is shown, otherwise the first one shown. */
export const calendarForNewEvent = (calendars: ReadonlyArray<{ id: string; visible: boolean }>, last: string): string | undefined => (
  (calendars.find((calendar) => calendar.visible && calendar.id === last) ?? calendars.find((calendar) => calendar.visible) ?? calendars[0])?.id
)

/** Copies a school exam into the "Schule" calendar (Kotlin importExam); it is not added twice. */
export const addExam = (document: CalendarDocument, exam: { id: string; title: string; start: string; end: string; room: string; comment: string }): CalendarDocument => {
  const id = `schulnetz-${exam.id}`
  if (document.events.some((event) => event.id === id)) return document
  const calendars = document.calendars.some((calendar) => calendar.id === 'school') ? document.calendars : [...document.calendars, { id: 'school', name: 'Schule', color: '#3d8bfd', visible: true }]
  const allDay = !exam.start.includes('T')
  const event: CalendarEvent = { id, calendarId: 'school', title: exam.title, start: exam.start, end: exam.end || exam.start, allDay, location: exam.room, notes: exam.comment, notePath: '', recurrence: 'none', recurrenceUntil: null, exceptionDates: [] }
  return { ...document, calendars, events: [...document.events, event] }
}
