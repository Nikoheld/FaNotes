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

/** Minutes a lesson without a usable end lasts (one Kanti period). */
export const LESSON_FALLBACK_MINUTES = 45
/** The week axis is never narrower than 07:00-15:00, like Kanti+ in the browser (kanti-web WeekGrid). */
const AXIS_LOW = 7 * 60
const AXIS_HIGH = 15 * 60

/** Minutes since midnight of a `YYYY-MM-DDTHH:mm` wall time. */
export const minutesOf = (wallTime: string) => Number(wallTime.slice(11, 13)) * 60 + Number(wallTime.slice(14, 16))

/** A lesson on the week's time axis: start and end in minutes since midnight, the lane it takes when lessons overlap. */
export type KantiPlaced = { lesson: KantiLesson, start: number, end: number, lane: number, lanes: number }

/** Start and end in minutes; an end that is missing, not after the start or on another day gives one period (or midnight). */
const spanOf = (lesson: KantiLesson) => {
  const start = minutesOf(lesson.start)
  const sameDay = lesson.end.slice(0, 10) === lesson.start.slice(0, 10)
  const end = sameDay ? minutesOf(lesson.end) : lesson.end > lesson.start ? 24 * 60 : start
  return { start, end: end > start ? end : Math.min(24 * 60, start + LESSON_FALLBACK_MINUTES) }
}

/**
 * Lessons of one day that overlap share the column side by side: each takes the first lane no running lesson holds, and
 * every lesson of an overlapping group gets the group's lane count. The same rule as `lanesOf` in kanti-web's WeekGrid.
 */
export const lanesOf = (lessons: readonly KantiLesson[]): KantiPlaced[] => {
  const sorted = lessons.map((lesson) => ({ lesson, ...spanOf(lesson), lane: 0, lanes: 1 })).sort((left, right) => left.start - right.start || byStart(left.lesson, right.lesson))
  const placed: KantiPlaced[] = []
  let group: KantiPlaced[] = []
  let groupEnd = -1
  const close = () => { const count = Math.max(...group.map((item) => item.lane)) + 1; for (const item of group) item.lanes = count }
  for (const item of sorted) {
    if (group.length && item.start >= groupEnd) { close(); group = [] }
    const used = new Set(group.filter((other) => other.end > item.start).map((other) => other.lane))
    while (used.has(item.lane)) item.lane += 1
    group.push(item)
    placed.push(item)
    groupEnd = Math.max(groupEnd, item.end)
  }
  if (group.length) close()
  return placed
}

/** Mon-Fri of the week starting at `monday` on one time axis (`low`-`high`, whole hours): `placed[day]` the lessons of each day. */
export type KantiWeek = { days: string[], low: number, high: number, placed: Record<string, KantiPlaced[]>, count: number }

/**
 * The week timetable: each lesson sits at its own start and is as tall as it lasts, so a free period shows as a gap only
 * on the day it is free. The axis covers the week in whole hours, at least 07:00-15:00.
 */
export const weekTimeline = (snapshot: SchoolSnapshot | null, monday: string): KantiWeek => {
  const days = [0, 1, 2, 3, 4].map((offset) => addDays(monday, offset))
  const placed: Record<string, KantiPlaced[]> = {}
  let low = AXIS_LOW
  let high = AXIS_HIGH
  let count = 0
  for (const day of days) {
    placed[day] = lanesOf(lessonsOn(snapshot, day))
    for (const item of placed[day]) {
      low = Math.min(low, Math.floor(item.start / 60) * 60)
      high = Math.max(high, Math.ceil(item.end / 60) * 60)
      count += 1
    }
  }
  return { days, low, high, placed, count }
}

export const clock = (wallTime: string) => wallTime.slice(11, 16)

/** The part of a homework task (Hausaufgaben.md) a lesson needs; `lesson` is the Kanti+ contract P2 link. */
export type LessonTask = { id: string, title: string, subject: string, dueDate: string | null, done: boolean, lesson?: { subject: string, start: string, key?: string } }

const foldSubject = (name: string) => String(name ?? '').trim().normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ')

/**
 * Open tasks of each lesson, by lesson key. A task's `lesson` link counts while that lesson is still in the snapshot
 * (same `key`, else same start and subject). A link to a lesson that is gone, and a task without a link, fall back to
 * the subject plus due-day rule: the first lesson of the task's subject on its due day.
 */
export const tasksByLesson = (tasks: readonly LessonTask[], lessons: readonly KantiLesson[]): Map<string, LessonTask[]> => {
  const out = new Map<string, LessonTask[]>()
  const add = (lesson: KantiLesson, task: LessonTask) => { out.set(lesson.key, [...(out.get(lesson.key) ?? []), task]) }
  const ordered = [...lessons].sort(byStart)
  for (const task of tasks) {
    if (task.done) continue
    const link = task.lesson
    const linked = link ? ordered.find((lesson) => (link.key && lesson.key === link.key) || (lesson.start === link.start.slice(0, 16) && foldSubject(lesson.subject) === foldSubject(link.subject))) : undefined
    if (linked) { add(linked, task); continue }
    const subject = foldSubject(task.subject)
    const fallback = subject && task.dueDate ? ordered.find((lesson) => lesson.start.slice(0, 10) === task.dueDate && foldSubject(lesson.subject) === subject) : undefined
    if (fallback) add(fallback, task)
  }
  return out
}
