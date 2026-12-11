// The notes FaNotes makes for school items, and the Kanti+ (web) links they carry. Path convention shared with Kanti+
// (audit P3): `<subject folder>/<YYYY-MM-DD> <Subject>` for a lesson, `<subject folder>/Prüfung <YYYY-MM-DD> <Subject>`
// for an exam's revision note.
import { uiFormat, uiText } from '../../i18n'
import { mondayOf } from './kantiView'

export const KANTI_WEB_ORIGIN = 'https://schulnetz.fasrv.ch'

export type KantiWebSection = 'today' | 'timetable' | 'grades' | 'exams'

/** The Kanti+ web page of a section (kanti-web src/lib/route.ts paths); the timetable opens the week of `day`. */
export const kantiWebUrl = (section: KantiWebSection, day = '') => {
  if (section === 'timetable') return `${KANTI_WEB_ORIGIN}/stundenplan${/^\d{4}-\d{2}-\d{2}$/u.test(day) ? `?woche=${mondayOf(day)}` : ''}`
  if (section === 'grades') return `${KANTI_WEB_ORIGIN}/noten`
  if (section === 'exams') return `${KANTI_WEB_ORIGIN}/termine`
  return `${KANTI_WEB_ORIGIN}/`
}

const safeName = (subject: string) => subject.replace(/[\\/:*?"<>|\u0000-\u001f[\]#]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 60) || 'Unterricht'

export const lessonNoteTitle = (subject: string, when: string) => `${when.slice(0, 10)} ${safeName(subject)}`
export const examNoteTitle = (subject: string, when: string) => `Prüfung ${when.slice(0, 10)} ${safeName(subject)}`

const LESSON_NOTE = /^(\d{4}-\d{2}-\d{2}) .+\.[^.]+$/u

/** The lesson notes of a folder before `day`, newest first (file names, not paths), at most `limit`. */
export const earlierLessonNotes = (fileNames: readonly string[], day: string, limit = 8) => fileNames
  .map((name) => ({ name, day: LESSON_NOTE.exec(name)?.[1] ?? '' }))
  .filter((item) => item.day && item.day < day)
  .sort((left, right) => right.day.localeCompare(left.day) || left.name.localeCompare(right.name))
  .slice(0, limit)
  .map((item) => item.name)

const stem = (fileName: string) => fileName.replace(/\.[^.]+$/u, '')

/** First content of a new lesson note: the title and a way back to the lesson in Kanti+. */
export const lessonNoteMarkdown = (subject: string, when: string) => {
  const label = uiFormat('Stunde in {p1}', 'Lesson in {p1}', { p1: 'Kanti+' })
  return `# ${lessonNoteTitle(subject, when)}\n\n[${label}](${kantiWebUrl('timetable', when.slice(0, 10))})\n\n`
}

/** First content of an exam's revision note: when and where, a checklist, and links to the latest lesson notes. */
export const examNoteMarkdown = (input: { subject: string, when: string, room: string, lessonNotes: readonly string[] }) => {
  const day = input.when.slice(0, 10)
  const time = input.when.slice(11, 16)
  const facts = [time ? `${day}, ${time}` : day, input.room ? `${uiText('Zimmer', 'Room')} ${input.room}` : ''].filter(Boolean).join(' · ')
  const links = input.lessonNotes.length
    ? input.lessonNotes.map((name) => `- [[${stem(name)}]]`).join('\n')
    : `- ${uiText('Noch keine Notizen zu den Stunden in diesem Ordner.', 'No lesson notes in this folder yet.')}`
  const examLabel = uiFormat('Prüfung in {p1}', 'Exam in {p1}', { p1: 'Kanti+' })
  return [
    `# ${examNoteTitle(input.subject, input.when)}`,
    '',
    `${facts} · [${examLabel}](${kantiWebUrl('exams')})`,
    '',
    `## ${uiText('Stoff', 'Topics')}`,
    '',
    '- [ ] ',
    '',
    `## ${uiText('Notizen der letzten Stunden', 'Notes from recent lessons')}`,
    '',
    links,
    '',
  ].join('\n')
}
