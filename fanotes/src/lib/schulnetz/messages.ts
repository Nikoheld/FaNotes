// Notification texts. German is the source; the catalog has en, fr and it (uiText falls back to English).
import { getUiDateLocale, uiFormat, uiText } from '../../i18n'
import type { SchoolAlert, SchoolAlertKind, SchoolNotifyPrefs } from './types'

export type SchoolNotification = {
  title: string
  body: string
  /** Where a click goes: 'grades' opens the grade list, 'calendar:YYYY-MM-DD' the calendar on that day, 'kanti:<section>' the Kanti+ tab. */
  target: string
  tag: string
}

/** More than this many alerts of one kind become one summary notification. */
export const GROUP_AFTER = 3

const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? '')

const prefOf = (kind: SchoolAlertKind): 'grades' | 'timetable' | 'exams' => (
  kind.startsWith('grade') ? 'grades' : kind.startsWith('lesson') ? 'timetable' : 'exams'
)

export const allowedAlerts = (alerts: SchoolAlert[], prefs: SchoolNotifyPrefs) => (
  prefs.master ? alerts.filter((alert) => prefs[prefOf(alert.kind)]) : []
)

/** The notification's date format follows the UI language (fr and it used to get English weekdays); English keeps day/month order. */
const noticeLocale = getUiDateLocale

const whenLabel = (when: string) => {
  if (!when) return ''
  const [datePart, time = ''] = when.split('T')
  const [year, month, day] = datePart.split('-').map(Number)
  if (!year || !month || !day) return ''
  const label = new Intl.DateTimeFormat(noticeLocale(), { weekday: 'short', day: 'numeric', month: 'numeric' }).format(new Date(year, month - 1, day))
  return time ? `${label}, ${time}` : label
}

const dayTarget = (when: string) => (when ? `calendar:${when.slice(0, 10)}` : 'calendar')

const single = (alert: SchoolAlert, prefs: SchoolNotifyPrefs): SchoolNotification => {
  const subject = alert.subject || uiText('Unterricht', 'class')
  const when = whenLabel(alert.when)
  switch (alert.kind) {
    case 'grade-new':
    case 'grade-changed': {
      const shown = prefs.showGrade && alert.mark !== null ? String(alert.mark) : ''
      const isNew = alert.kind === 'grade-new'
      const body = shown
        ? fill(isNew ? uiText('Neue Note in {fach}: {note}', 'New grade in {fach}: {note}') : uiText('Note in {fach} geändert: {note}', 'Grade in {fach} changed: {note}'), { fach: subject, note: shown })
        : fill(isNew ? uiText('Neue Note in {fach}', 'New grade in {fach}') : uiText('Note in {fach} geändert', 'Grade in {fach} changed'), { fach: subject })
      return { title: uiText('Neue Note', 'New grade'), body, target: 'grades', tag: `grade:${alert.key}` }
    }
    case 'lesson-cancelled':
      return { title: uiText('Stunde fällt aus', 'Lesson cancelled'), body: fill(uiText('{fach} am {wann} fällt aus', '{fach} on {wann} is cancelled'), { fach: subject, wann: when }), target: dayTarget(alert.when), tag: `lesson:${alert.key}` }
    case 'lesson-room':
      return { title: uiText('Zimmerwechsel', 'Room change'), body: fill(uiText('{fach} am {wann}: neu in {zimmer}', '{fach} on {wann}: now in {zimmer}'), { fach: subject, wann: when, zimmer: alert.detail }), target: dayTarget(alert.when), tag: `lesson:${alert.key}` }
    case 'lesson-substitute':
      return { title: uiText('Vertretung', 'Substitute teacher'), body: fill(uiText('{fach} am {wann}: Vertretung {person}', '{fach} on {wann}: substitute {person}'), { fach: subject, wann: when, person: alert.detail }), target: dayTarget(alert.when), tag: `lesson:${alert.key}` }
    case 'lesson-moved':
      return { title: uiText('Stunde verschoben', 'Lesson moved'), body: fill(uiText('{fach} am {wann} wurde verschoben', '{fach} on {wann} was moved'), { fach: subject, wann: when }), target: dayTarget(alert.when), tag: `lesson:${alert.key}` }
    case 'exam-new':
      return { title: uiText('Neue Prüfung', 'New exam'), body: fill(uiText('{fach}: Prüfung am {wann}', '{fach}: exam on {wann}'), { fach: subject, wann: when }), target: dayTarget(alert.when), tag: `exam:${alert.key}` }
    case 'exam-changed':
      return { title: uiText('Prüfung geändert', 'Exam changed'), body: fill(uiText('{fach}: Prüfung jetzt am {wann}', '{fach}: exam now on {wann}'), { fach: subject, wann: when }), target: dayTarget(alert.when), tag: `exam:${alert.key}` }
    default:
      return { title: uiText('Prüfung abgesagt', 'Exam cancelled'), body: fill(uiText('{fach}: Prüfung am {wann} entfällt', '{fach}: exam on {wann} is cancelled'), { fach: subject, wann: when }), target: dayTarget(alert.when), tag: `exam:${alert.key}` }
  }
}

const summary = (kind: SchoolAlertKind, count: number, first: SchoolAlert): SchoolNotification => {
  const values = { n: String(count) }
  const target = kind.startsWith('grade') ? 'grades' : dayTarget(first.when)
  if (kind.startsWith('grade')) return { title: uiText('Neue Noten', 'New grades'), body: fill(uiText('{n} neue oder geänderte Noten', '{n} new or changed grades'), values), target, tag: 'grades' }
  if (kind.startsWith('lesson')) return { title: uiText('Stundenplan geändert', 'Timetable changed'), body: fill(uiText('{n} Änderungen im Stundenplan', '{n} timetable changes'), values), target, tag: 'timetable' }
  return { title: uiText('Prüfungen geändert', 'Exams changed'), body: fill(uiText('{n} neue oder geänderte Prüfungen', '{n} new or changed exams'), values), target, tag: 'exams' }
}

/** One notification per alert, but a burst of the same family (more than GROUP_AFTER) becomes one summary. */
export const notificationsFor = (alerts: SchoolAlert[], prefs: SchoolNotifyPrefs): SchoolNotification[] => {
  const shown = allowedAlerts(alerts, prefs)
  const families = new Map<'grades' | 'timetable' | 'exams', SchoolAlert[]>()
  for (const alert of shown) families.set(prefOf(alert.kind), [...(families.get(prefOf(alert.kind)) ?? []), alert])
  const result: SchoolNotification[] = []
  for (const list of families.values()) {
    if (list.length > GROUP_AFTER) result.push(summary(list[0].kind, list.length, list[0]))
    else for (const alert of list) result.push(single(alert, prefs))
  }
  return result
}

/**
 * One notification for everything a catch-up found (the desktop was closed for hours; the phone already showed each
 * change). Counts per family, never a grade value; a single new grade names its subject. A click opens the Kanti+ tab,
 * on Noten when there are new grades. Null when nothing is allowed.
 */
export const catchUpNotification = (alerts: SchoolAlert[], prefs: SchoolNotifyPrefs, sinceMs: number): SchoolNotification | null => {
  const shown = allowedAlerts(alerts, prefs)
  if (!shown.length) return null
  const of = (family: 'grades' | 'timetable' | 'exams') => shown.filter((alert) => prefOf(alert.kind) === family)
  const grades = of('grades')
  const timetable = of('timetable').length
  const exams = of('exams').length
  const parts = [
    grades.length === 1
      ? (grades[0].subject ? fill(uiText('Neue Note in {fach}', 'New grade in {fach}'), { fach: grades[0].subject }) : uiText('1 neue Note', '1 new grade'))
      : grades.length ? uiFormat('{p1} neue Noten', '{p1} new grades', { p1: grades.length }) : '',
    timetable === 1 ? uiText('1 Stundenplanänderung', '1 timetable change') : timetable ? uiFormat('{p1} Stundenplanänderungen', '{p1} timetable changes', { p1: timetable }) : '',
    exams === 1 ? uiText('1 Prüfung', '1 exam') : exams ? uiFormat('{p1} Prüfungen', '{p1} exams', { p1: exams }) : '',
  ].filter(Boolean)
  const since = new Date(sinceMs)
  const label = Number.isNaN(since.getTime()) || sinceMs <= 0 ? '' : new Intl.DateTimeFormat(noticeLocale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(since)
  return {
    title: label ? uiFormat('{p1}: Neues seit {p2}', '{p1}: new since {p2}', { p1: 'Kanti+', p2: label }) : uiFormat('{p1}: Neues', '{p1}: new', { p1: 'Kanti+' }),
    body: parts.join(', '),
    target: grades.length ? 'kanti:grades' : 'kanti:today',
    tag: 'catch-up',
  }
}
