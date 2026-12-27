// Turns Kanti+ lessons and exams into read-only calendar events, and finds the note folder of a subject.
import type { CalendarEvent } from '../calendarModel'
import { isLessonEvent, subjectOf } from './diff'
import type { SchoolEvent, SchoolSnapshot } from './types'

/** Not 'school': that is the user's own calendar "Schule". Only in memory, never written to Kalender.md. */
export const SCHOOL_CALENDAR_ID = 'school-timetable'
export const SCHOOL_EVENT_PREFIX = 'school:'
export const SCHOOL_COLOR = '#3b82a0'
export const SCHOOL_EXAM_COLOR = '#d9534f'

export type SchoolCalendarKind = 'lesson' | 'exam' | 'event'

export type SchoolCalendarInfo = {
  kind: SchoolCalendarKind
  subject: string
  teachers: string[]
  room: string
  /** 'cancelled' | 'substituted' | 'moved' | 'added' | 'changed' | '' */
  state: string
  substitute: string
  /** Schulnetz course id ('' on events cached before it was kept). */
  courseId: string
}

const wall = (value: string) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u.test(value) ? value.slice(0, 16) : '')

const stateOf = (event: SchoolEvent) => {
  if (event.marker === 'cancelled' || event.status === 'cancelled') return 'cancelled'
  if (event.substitute) return 'substituted'
  return event.marker === 'moved' || event.marker === 'added' || event.marker === 'changed' ? event.marker : ''
}

export const isSchoolEvent = (event: Pick<CalendarEvent, 'id'>) => event.id.startsWith(SCHOOL_EVENT_PREFIX)

/** The school details of a read-only event. They travel in `notes` as JSON, which is never written to Kalender.md. */
export const schoolInfo = (event: Pick<CalendarEvent, 'id' | 'title' | 'location' | 'notes'>): SchoolCalendarInfo | null => {
  if (!isSchoolEvent(event)) return null
  try {
    const meta = JSON.parse(event.notes) as Partial<SchoolCalendarInfo>
    return {
      kind: meta.kind === 'exam' || meta.kind === 'event' ? meta.kind : 'lesson',
      subject: event.title,
      teachers: Array.isArray(meta.teachers) ? meta.teachers.map(String) : [],
      room: event.location,
      state: typeof meta.state === 'string' ? meta.state : '',
      substitute: typeof meta.substitute === 'string' ? meta.substitute : '',
      courseId: typeof meta.courseId === 'string' ? meta.courseId : '',
    }
  } catch { return null }
}

/** Read-only events for the calendar, one per lesson, exam or school event. They are never written to Kalender.md. */
export const schoolCalendarEvents = (snapshot: SchoolSnapshot | null): CalendarEvent[] => {
  if (!snapshot) return []
  const events: CalendarEvent[] = []
  const add = (source: SchoolEvent, exam: boolean) => {
    const start = wall(source.start)
    let end = wall(source.end)
    if (!start) return
    if (!end || end <= start) end = `${start.slice(0, 11)}${String(Math.min(23, Number(start.slice(11, 13)) + 1)).padStart(2, '0')}:${start.slice(14, 16)}`
    const subject = subjectOf(source) || source.text
    const allDayLike = start.slice(11) === '00:00' && end.slice(11) === '00:00'
    events.push({
      id: `${SCHOOL_EVENT_PREFIX}${source.id}|${source.start}`,
      calendarId: SCHOOL_CALENDAR_ID,
      title: subject,
      start: allDayLike ? start.slice(0, 10) : start,
      end: allDayLike ? end.slice(0, 10) : end,
      allDay: allDayLike,
      location: source.room ?? '',
      notes: JSON.stringify({ kind: exam ? 'exam' : isLessonEvent(source) ? 'lesson' : 'event', state: stateOf(source), teachers: source.teachers ?? [], substitute: source.substitute ?? '', courseId: source.courseId ?? '' }),
      notePath: '',
      recurrence: 'none',
      recurrenceUntil: null,
      exceptionDates: [],
    })
  }
  const seen = new Set<string>()
  for (const exam of snapshot.exams ?? []) { seen.add(`${exam.id}|${exam.start}`); add(exam, true) }
  for (const event of snapshot.events ?? []) { if (!seen.has(`${event.id}|${event.start}`)) add(event, false) }
  return events
}

const fold = (value: string) => value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/gu, '').replace(/[^a-z0-9]+/gu, ' ').trim()

/**
 * The vault folder of a subject: a top-level folder whose name equals, starts with or contains the subject name
 * ("Mathematik" for "Mathematik Grundlagenfach"), else null. `folders` are top-level folder names.
 */
export const subjectFolder = (subject: string, folders: string[]): string | null => {
  const wanted = fold(subject)
  if (!wanted) return null
  const named = folders.map((folder) => ({ folder, key: fold(folder) })).filter((item) => item.key)
  const exact = named.find((item) => item.key === wanted)
  if (exact) return exact.folder
  const words = wanted.split(' ')
  const prefix = named.find((item) => (item.key.length >= 3 && wanted.startsWith(item.key)) || (wanted.length >= 3 && item.key.startsWith(wanted)))
  if (prefix) return prefix.folder
  // First word match ("Mathematik Schwerpunkt" ~ "Mathe"): a shared leading stem of at least four letters.
  const stem = named.find((item) => item.key.length >= 4 && words[0].length >= 4 && (words[0].startsWith(item.key.slice(0, 4)) && item.key.startsWith(words[0].slice(0, 4))))
  return stem ? stem.folder : null
}

/** The note a lesson opens: `<folder>/<YYYY-MM-DD> <Subject>.md`. The folder is the subject folder or the subject itself. */
export const lessonNotePath = (subject: string, when: string, folders: string[]): { folder: string, path: string, existingFolder: boolean } => {
  const matched = subjectFolder(subject, folders)
  const safe = subject.replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 60) || 'Unterricht'
  const folder = matched ?? safe
  return { folder, path: `${folder}/${when.slice(0, 10)} ${safe}.md`, existingFolder: matched !== null }
}
