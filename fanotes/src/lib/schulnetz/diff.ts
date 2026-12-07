// Compares the last known Kanti+ state with a new snapshot and says what is worth a notification.
// Pure and synchronous. Two rules keep it quiet: the first run (no previous state) never alerts, and
// lessons only alert inside the next two weeks and only when they were already known.
import type { SchoolAlert, SchoolEvent, SchoolGrade, SchoolSnapshot, SchoolState } from './types'

/** Lessons further away than this do not alert; the timetable of far weeks changes without anyone caring. */
export const LESSON_ALERT_DAYS = 14

const clean = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const day = (wall: string) => wall.slice(0, 10)
const minute = (wall: string) => wall.slice(0, 16)

/** Subject label of an event: the course name, else the timetable text. */
export const subjectOf = (event: SchoolEvent) => clean(event.courseName) || clean(event.timetableText) || clean(event.text)

const gradeSubject = (grade: SchoolGrade) => clean(grade.subject) || clean(grade.course)

/** The mark and weight as one short signature (hashed). A withheld grade has no value, so it only has its presence. */
const gradeSig = (grade: SchoolGrade) => (grade.hidden || grade.withheld || grade.mark === null || grade.mark === undefined
  ? 'hidden'
  : fnv(`${grade.mark}|${grade.weight}`))

/** A short non-reversible tag (FNV-1a), so the stored state tells "changed" without holding the mark itself. */
function fnv(text: string) {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0
  return `h${hash.toString(36)}`
}

export const isLessonEvent = (event: SchoolEvent) => {
  const kind = clean(event.eventType).toLowerCase()
  if (/exam|pr[uü]fung|klausur|test/u.test(kind) || /^(pr[uü]fung|klausur|test|exam)\b/iu.test(clean(event.text)) || /^pr[uü]fung\b/iu.test(clean(event.timetableText))) return false
  if (!kind || kind === '0_stp') return true
  return kind.includes('lesson') || kind.includes('unterricht') || kind.includes('timetable') || kind === 'period' || kind === 'stunde'
}

export const lessonKey = (event: SchoolEvent) => `${event.id}|${event.start}`

const isCancelled = (event: SchoolEvent) => event.marker === 'cancelled' || event.status === 'cancelled'

export const buildSchoolState = (snapshot: SchoolSnapshot): SchoolState => {
  const state: SchoolState = { version: 1, grades: {}, lessons: {}, exams: {} }
  for (const grade of snapshot.grades || []) {
    if (grade?.id) state.grades[grade.id] = { subject: gradeSubject(grade), sig: gradeSig(grade) }
  }
  for (const event of snapshot.events || []) {
    if (!event?.id || !isLessonEvent(event)) continue
    state.lessons[lessonKey(event)] = {
      subject: subjectOf(event),
      start: minute(event.start),
      marker: isCancelled(event) ? 'cancelled' : clean(event.marker),
      room: clean(event.room),
      substitute: clean(event.substitute),
    }
  }
  for (const exam of snapshot.exams || []) {
    if (!exam?.id) continue
    state.exams[exam.id] = { subject: subjectOf(exam), start: minute(exam.start), room: clean(exam.room), cancelled: isCancelled(exam) }
  }
  return state
}

const addDays = (isoDay: string, days: number) => {
  const [year, month, date] = isoDay.split('-').map(Number)
  const result = new Date(Date.UTC(year, month - 1, date + days))
  return result.toISOString().slice(0, 10)
}

/**
 * `previous` null means the first sync: nothing alerts. `today` is `YYYY-MM-DD` in the school's zone.
 * Returns the alerts and the state to store (always the new one, so a missed notification is never repeated).
 */
export const diffSchool = (previous: SchoolState | null, snapshot: SchoolSnapshot, today: string): { alerts: SchoolAlert[], next: SchoolState } => {
  const next = buildSchoolState(snapshot)
  if (!previous || previous.version !== 1) return { alerts: [], next }
  const alerts: SchoolAlert[] = []
  const horizon = addDays(today, LESSON_ALERT_DAYS)

  const gradeById = new Map((snapshot.grades || []).map((grade) => [grade.id, grade]))
  for (const [id, now] of Object.entries(next.grades)) {
    const before = previous.grades[id]
    const grade = gradeById.get(id)
    const mark = grade && now.sig !== 'hidden' && typeof grade.mark === 'number' ? grade.mark : null
    if (!before) alerts.push({ kind: 'grade-new', key: id, subject: now.subject, when: '', detail: '', mark })
    else if (before.sig !== now.sig && before.sig !== 'hidden') alerts.push({ kind: 'grade-changed', key: id, subject: now.subject, when: '', detail: '', mark })
  }

  for (const event of snapshot.events || []) {
    if (!event?.id || !isLessonEvent(event)) continue
    const key = lessonKey(event)
    const before = previous.lessons[key]
    const date = day(event.start)
    if (!before || date < today || date > horizon) continue
    const now = next.lessons[key]
    const subject = now.subject
    if (now.marker === 'cancelled' && before.marker !== 'cancelled') alerts.push({ kind: 'lesson-cancelled', key, subject, when: now.start, detail: '', mark: null })
    else if (now.marker !== 'cancelled') {
      if (now.substitute && now.substitute !== before.substitute) alerts.push({ kind: 'lesson-substitute', key, subject, when: now.start, detail: now.substitute, mark: null })
      if (now.room && before.room && now.room !== before.room) alerts.push({ kind: 'lesson-room', key, subject, when: now.start, detail: now.room, mark: null })
      if (now.marker === 'moved' && before.marker !== 'moved') alerts.push({ kind: 'lesson-moved', key, subject, when: now.start, detail: '', mark: null })
    }
  }

  for (const [id, now] of Object.entries(next.exams)) {
    const before = previous.exams[id]
    if (day(now.start) < today) continue
    if (!before) { if (!now.cancelled) alerts.push({ kind: 'exam-new', key: id, subject: now.subject, when: now.start, detail: '', mark: null }); continue }
    if (now.cancelled && !before.cancelled) alerts.push({ kind: 'exam-cancelled', key: id, subject: now.subject, when: now.start, detail: '', mark: null })
    else if (!now.cancelled && (now.start !== before.start || (now.room && before.room && now.room !== before.room))) {
      alerts.push({ kind: 'exam-changed', key: id, subject: now.subject, when: now.start, detail: now.room !== before.room ? now.room : '', mark: null })
    }
  }
  return { alerts, next }
}
