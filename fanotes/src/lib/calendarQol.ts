// Night QoL round "calendar & tasks": small pure helpers behind the calendar and homework views.
import { addDays, addWallMinutes, dateKey, parseDateKey, parseWall, snapMinutes, wallKey, wallMinutesBetween, type CalendarDef, type CalendarEvent, type CalendarViewId } from './calendarModel'

const HISTORY_LIMIT = 30

/** Undo history of whole documents (newest last). Documents are immutable, so snapshots are cheap references. */
export const pushHistory = <T>(history: readonly T[], snapshot: T, limit = HISTORY_LIMIT): T[] => {
  if (history[history.length - 1] === snapshot) return [...history]
  const next = [...history, snapshot]
  return next.length > limit ? next.slice(next.length - limit) : next
}

export const popHistory = <T>(history: readonly T[]): { snapshot: T | null, rest: T[] } => (
  history.length ? { snapshot: history[history.length - 1], rest: history.slice(0, -1) } : { snapshot: null, rest: [] }
)

const DAY_MS = 86_400_000

/** Move the start of an event and keep its length: the end follows (timed: same duration, all-day: same day count). */
export const withStartChange = (event: CalendarEvent, nextStart: string): CalendarEvent => {
  if (event.allDay) {
    const from = parseDateKey(event.start)
    const to = parseDateKey(event.end)
    const next = parseDateKey(nextStart.slice(0, 10))
    if (!from || !to || !next) return event
    const span = Math.max(0, Math.round((to.getTime() - from.getTime()) / DAY_MS))
    return { ...event, start: dateKey(next), end: dateKey(addDays(next, span)) }
  }
  const from = parseWall(event.start)
  const to = parseWall(event.end)
  const next = parseWall(nextStart)
  if (!from || !to || !next) return event
  // Wall-clock length: a lesson over a DST switch keeps its 90 minutes on the clock.
  const length = Math.max(15, wallMinutesBetween(from, to))
  return { ...event, start: wallKey(next), end: wallKey(addWallMinutes(next, length)) }
}

export const HOUR_HEIGHT = 48

/** Where the time grid opens: an hour above "now" when today is shown, otherwise the school day start at 07:00. */
export const initialScrollTop = (days: readonly Date[], now: Date, hourPx = HOUR_HEIGHT): number => {
  const today = dateKey(now)
  if (!days.some((day) => dateKey(day) === today)) return 7 * hourPx
  const minutes = now.getHours() * 60 + now.getMinutes()
  return Math.max(0, ((minutes - 60) / 60) * hourPx)
}

/** Where a new event starts: on the day that is shown, at the time it is now. */
export const newEventStart = (shown: Date, now = new Date()): Date => {
  const start = snapMinutes(now)
  if (dateKey(shown) === dateKey(now)) return start
  const next = new Date(shown.getFullYear(), shown.getMonth(), shown.getDate(), start.getHours(), start.getMinutes())
  // Rounded up to midnight: still the evening of that day.
  return dateKey(start) === dateKey(now) ? next : new Date(shown.getFullYear(), shown.getMonth(), shown.getDate(), 23, 45)
}

const VIEW_KEY = 'fanotes.calendar.view'
const VIEWS: readonly CalendarViewId[] = ['day', 'three', 'week', 'month', 'agenda']
type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>

export const readStoredView = (store: KeyValueStore | null | undefined, fallback: CalendarViewId = 'week'): CalendarViewId => {
  try {
    const value = store?.getItem(VIEW_KEY)
    return VIEWS.includes(value as CalendarViewId) ? (value as CalendarViewId) : fallback
  } catch {
    return fallback
  }
}

export const storeView = (store: KeyValueStore | null | undefined, view: CalendarViewId) => {
  try { store?.setItem(VIEW_KEY, view) } catch { /* a blocked store only forgets the view */ }
}

const lastCalendarKey = (folder: string) => `fanotes.calendar.last:${folder}`

/** The calendar the last new event of this notes folder was saved in. Remembered on this device only. */
export const readLastCalendar = (store: KeyValueStore | null | undefined, folder: string): string | null => {
  try { return store?.getItem(lastCalendarKey(folder)) ?? null } catch { return null }
}

export const storeLastCalendar = (store: KeyValueStore | null | undefined, folder: string, calendarId: string) => {
  try { store?.setItem(lastCalendarKey(folder), calendarId) } catch { /* a blocked store only forgets the calendar */ }
}

/** Where a new event goes: the calendar used last while it is there and shown, otherwise the first one shown. */
export const calendarForNewEvent = (calendars: ReadonlyArray<Pick<CalendarDef, 'id' | 'visible'>>, last: string | null): string | undefined => (
  (calendars.find((calendar) => calendar.visible && calendar.id === last) ?? calendars.find((calendar) => calendar.visible) ?? calendars[0])?.id
)

/** Date for the quick chips of the homework composer and the "move" button. Always a local `YYYY-MM-DD`. */
export type QuickDue = 'today' | 'tomorrow' | 'nextWeek'
export const quickDueDate = (kind: QuickDue, now = new Date()): string => {
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (kind === 'today') return dateKey(base)
  if (kind === 'tomorrow') return dateKey(addDays(base, 1))
  // next Monday (a Monday today jumps a full week)
  const toMonday = ((8 - base.getDay()) % 7) || 7
  return dateKey(addDays(base, toMonday))
}

/** A task is "movable to tomorrow" when it is open and not already due after today. */
export const nextDayFor = (dueDate: string | null, now = new Date()): string => {
  const today = quickDueDate('today', now)
  const base = dueDate && dueDate > today ? dueDate : today
  const parsed = parseDateKey(base) ?? new Date(now)
  return dateKey(addDays(parsed, 1))
}
