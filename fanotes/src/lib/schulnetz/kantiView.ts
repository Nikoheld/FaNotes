// The data the Kanti+ tab shows, derived from the snapshot. Pure functions on `YYYY-MM-DD` days and
// `YYYY-MM-DDTHH:mm` wall times (the school's zone), so they behave the same in every time zone.
import { isLessonEvent, subjectOf } from './diff'
import type { SchoolEvent, SchoolSnapshot } from './types'

export const EXAM_LOOKAHEAD_DAYS = 14

export type KantiLesson = {
  key: string
  subject: string
  /** Schulnetz course id (may be ''): with the subject it finds the subject's note folder. */
  courseId: string
  start: string
  end: string
  room: string
  teachers: string[]
  substitute: string
  /** 'cancelled' | 'substituted' | 'moved' | 'added' | 'changed' | '' (the calendar's labels). */
  state: string
}

const wall = (value: string) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u.test(value) ? value.slice(0, 16) : '')

export const addDays = (day: string, days: number) => {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10)
}

/** Monday of the week that holds `day`. */
export const mondayOf = (day: string) => {
  const [year, month, date] = day.split('-').map(Number)
  return addDays(day, -((new Date(Date.UTC(year, month - 1, date)).getUTCDay() + 6) % 7))
}

/** Same state words as the calendar's school events. */
export const stateOf = (event: SchoolEvent) => {
  if (event.marker === 'cancelled' || event.status === 'cancelled') return 'cancelled'
  if (event.substitute) return 'substituted'
  return event.marker === 'moved' || event.marker === 'added' || event.marker === 'changed' ? event.marker : ''
}

export const toLesson = (event: SchoolEvent): KantiLesson | null => {
  const start = wall(event.start)
  if (!start) return null
  return {
    key: `${event.id}|${event.start}`,
    subject: subjectOf(event) || event.text,
    courseId: event.courseId ?? '',
    start,
    end: wall(event.end) || start,
    room: event.room ?? '',
    teachers: event.teachers ?? [],
    substitute: event.substitute ?? '',
    state: stateOf(event),
  }
}

const byStart = (left: KantiLesson, right: KantiLesson) => left.start.localeCompare(right.start) || left.subject.localeCompare(right.subject)

/** Lessons (not exams or school events) of one day, in order. */
export const lessonsOn = (snapshot: SchoolSnapshot | null, day: string): KantiLesson[] => (
  (snapshot?.events ?? [])
    .filter((event) => isLessonEvent(event) && event.start.slice(0, 10) === day)
    .map(toLesson).filter((lesson): lesson is KantiLesson => lesson !== null)
    .sort(byStart)
)

/** Exams from `from` on (all of them, or only those within `days`), in order. */
export const upcomingExams = (snapshot: SchoolSnapshot | null, from: string, days?: number): KantiLesson[] => {
  const last = days === undefined ? null : addDays(from, days)
  return (snapshot?.exams ?? [])
    .filter((event) => { const day = event.start.slice(0, 10); return day >= from && (last === null || day <= last) })
    .map(toLesson).filter((lesson): lesson is KantiLesson => lesson !== null)
    .sort(byStart)
}

/** Monday of the first and of the last week the snapshot has lessons for; the week arrows stay inside. */
export const weekBounds = (snapshot: SchoolSnapshot | null, fallback: string): { first: string, last: string } => {
  const days = (snapshot?.events ?? []).filter(isLessonEvent).map((event) => event.start.slice(0, 10)).filter((day) => /^\d{4}-\d{2}-\d{2}$/u.test(day)).sort()
  const first = mondayOf(days[0] ?? fallback)
  const last = mondayOf(days[days.length - 1] ?? fallback)
  const home = mondayOf(fallback)
  return { first: first < home ? first : home, last: last > home ? last : home }
}

export type KantiWeek = { days: string[], times: string[], cells: Record<string, KantiLesson[]> }

/** Mon-Fri of the week starting at `monday`: the distinct start times become the rows, `cells["<day>|<HH:mm>"]` the lessons. */
export const weekGrid = (snapshot: SchoolSnapshot | null, monday: string): KantiWeek => {
  const days = [0, 1, 2, 3, 4].map((offset) => addDays(monday, offset))
  const cells: Record<string, KantiLesson[]> = {}
  const times = new Set<string>()
  for (const day of days) {
    for (const lesson of lessonsOn(snapshot, day)) {
      const time = lesson.start.slice(11, 16)
      times.add(time)
      ;(cells[`${day}|${time}`] ||= []).push(lesson)
    }
  }
  return { days, times: [...times].sort(), cells }
}

export const clock = (wallTime: string) => wallTime.slice(11, 16)
