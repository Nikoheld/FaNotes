// The Kanti+ tab (left ribbon, after the calendar): today's lessons, the week's timetable, grades and exams of the
// linked Kanti+ account. It reads the app-wide school store, so it shows exactly what the calendar layer and the
// notifications know. Everything beyond the snapshot (mensa, commute, absences, free rooms) stays in Kanti+ in the browser.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { AlertTriangle, ChevronLeft, ChevronRight, Eye, EyeOff, ExternalLink, FolderTree, GraduationCap, RefreshCw, Settings, WifiOff } from 'lucide-react'
import { getUiDateLocale, uiFormat, uiText } from '../i18n'
import { courseSummaries, overallAverage, type CourseSummary } from '../lib/schulnetz/grades'
import { clock, lessonsOn, mondayOf, addDays, tasksByLesson, upcomingExams, weekBounds, weekTimeline, EXAM_LOOKAHEAD_DAYS, type KantiLesson, type LessonTask } from '../lib/schulnetz/kantiView'
import { HOMEWORK_NOTE_PATH, loadHomeworkMarkdown } from '../lib/homeworkStore'
import { schoolStore } from '../lib/schulnetz/schoolStore'
import { zurichToday } from '../lib/schulnetz/useSchoolSync'
import { kantiWebUrl } from '../lib/schulnetz/schoolNotes'
import { parseSubjectsDoc, resolveSubjectFolder, snapshotSubjects, userEntryFor, type SchoolSubjectsDoc } from '../lib/schulnetz/subjects'
import type { SchoolSyncInfo } from '../lib/schulnetz/types'

export type KantiSection = 'today' | 'timetable' | 'grades' | 'exams'
export type KantiFocus = { section: KantiSection, seq: number } | null

type KantiViewProps = {
  /** The privacy preference of the notifications: marks stay hidden until revealed unless the user allows them in the open. */
  showGrades: boolean
  focus?: KantiFocus
  onOpenLesson: (subject: string, when: string, courseId: string) => void | Promise<unknown>
  /** Opens or creates the exam's revision note in the subject folder. */
  onOpenExam: (exam: KantiLesson) => void | Promise<unknown>
  onOpenSettings: () => void
  /** Opens a Kanti+ web page (the section's own route). */
  onOpenInKanti: (url: string) => void
  /** All vault folder paths, and the top-level ones (the folder guess picks among those). */
  folders: string[]
  topLevelFolders: string[]
}

/** How old (ms) the server's last read of Schulnetz may be before the tab calls the data stale. */
const STALE_MS = 12 * 60 * 60_000

const SECTIONS: Array<{ id: KantiSection, label: string }> = [
  { id: 'today', label: 'Heute' },
  { id: 'timetable', label: 'Stundenplan' },
  { id: 'grades', label: 'Noten' },
  { id: 'exams', label: 'Prüfungen' },
]

const stateText = (state: string) => (
  state === 'cancelled' ? uiText('Entfällt', 'Cancelled')
    : state === 'substituted' ? uiText('Vertretung', 'Substitute')
      : state === 'moved' ? uiText('Verschoben', 'Moved')
        : state === 'added' ? uiText('Zusätzlich', 'Extra')
          : state === 'changed' ? uiText('Geändert', 'Changed') : ''
)

const utcNoon = (day: string) => new Date(`${day}T12:00:00Z`)
const dayLabel = (day: string, long = true) => new Intl.DateTimeFormat(getUiDateLocale(), { weekday: long ? 'long' : 'short', day: 'numeric', month: long ? 'long' : 'short', timeZone: 'UTC' }).format(utcNoon(day))
const shortDay = (day: string) => new Intl.DateTimeFormat(getUiDateLocale(), { weekday: 'short', timeZone: 'UTC' }).format(utcNoon(day))
const dateOnly = (day: string) => new Intl.DateTimeFormat(getUiDateLocale(), { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(utcNoon(day))
const round2 = (value: number) => String(Math.round(value * 100) / 100)

function LessonLine({ lesson, onOpen, exam = false, tasks = [] }: { lesson: KantiLesson, onOpen?: (lesson: KantiLesson) => void, exam?: boolean, tasks?: LessonTask[] }) {
  const label = lesson.state ? stateText(lesson.state) : ''
  const people = lesson.substitute ? lesson.substitute : lesson.teachers.join(', ')
  return (
    <li>
      <button type="button" className={`kanti-lesson${lesson.state ? ` is-${lesson.state}` : ''}${exam ? ' is-exam' : ''}`} onClick={() => onOpen?.(lesson)} disabled={!onOpen}>
        <time>{clock(lesson.start)}<small>{clock(lesson.end)}</small></time>
        <span className="kanti-lesson__main">
          <strong data-i18n-ignore="">{lesson.subject}</strong>
          <small data-i18n-ignore="">{[lesson.room, people].filter(Boolean).join(' · ')}</small>
        </span>
        {label ? <span className="cal-badge">{label}</span> : null}
        {tasks.length ? <span className="cal-badge" data-testid="kanti-lesson-tasks" data-i18n-ignore-attrs="title" title={tasks.map((task) => task.title).join('\n')}>{uiFormat('Aufgaben: {p1}', 'Tasks: {p1}', { p1: tasks.length })}</span> : null}
      </button>
    </li>
  )
}

/** Open tasks of Hausaufgaben.md (read once per mount; an unreadable file shows none and is never written here). */
function useHomeworkTasks(): LessonTask[] {
  const [tasks, setTasks] = useState<LessonTask[]>([])
  useEffect(() => {
    let live = true
    const api = typeof window === 'undefined' ? undefined : window.fanotes
    if (!api?.readFile) return undefined
    api.readFile(HOMEWORK_NOTE_PATH).then((text) => {
      const loaded = loadHomeworkMarkdown(text)
      if (live && loaded.ok) setTasks(loaded.document.tasks)
    }).catch(() => undefined)
    return () => { live = false }
  }, [])
  return tasks
}

function Today({ today, onOpenLesson, onOpenExam }: { today: string, onOpenLesson: (lesson: KantiLesson) => void, onOpenExam: (exam: KantiLesson) => void }) {
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const lessons = useMemo(() => lessonsOn(school.snapshot, today), [school.snapshot, today])
  const exams = useMemo(() => upcomingExams(school.snapshot, today, EXAM_LOOKAHEAD_DAYS), [school.snapshot, today])
  const homework = useHomeworkTasks()
  const tasks = useMemo(() => tasksByLesson(homework, lessons), [homework, lessons])
  return (
    <div className="kanti-pane">
      <section aria-label="Heute">
        <h3>{dayLabel(today)}</h3>
        {lessons.length ? <ul className="kanti-list">{lessons.map((lesson) => <LessonLine key={lesson.key} lesson={lesson} onOpen={onOpenLesson} tasks={tasks.get(lesson.key)} />)}</ul> : <p className="kanti-empty">Heute kein Unterricht.</p>}
      </section>
      <section aria-label="Prüfungen in den nächsten 14 Tagen">
        <h3>Prüfungen in den nächsten 14 Tagen</h3>
        {exams.length ? <ul className="kanti-list">{exams.map((exam) => <ExamLine key={exam.key} exam={exam} onOpen={onOpenExam} />)}</ul> : <p className="kanti-empty">Keine Prüfung in den nächsten 14 Tagen.</p>}
      </section>
    </div>
  )
}

function ExamLine({ exam, onOpen }: { exam: KantiLesson, onOpen?: (exam: KantiLesson) => void }) {
  const label = exam.state ? stateText(exam.state) : ''
  return (
    <li>
      <button type="button" className={`kanti-lesson is-exam${exam.state ? ` is-${exam.state}` : ''}`} onClick={() => onOpen?.(exam)} disabled={!onOpen} title={onOpen ? uiText('Lernnotiz zur Prüfung öffnen', 'Open the revision note for this exam') : undefined}>
        <time>{dateOnly(exam.start.slice(0, 10))}<small>{clock(exam.start)}</small></time>
        <span className="kanti-lesson__main">
          <strong data-i18n-ignore="">{exam.subject}</strong>
          <small data-i18n-ignore="">{[shortDay(exam.start.slice(0, 10)), exam.room, exam.teachers.join(', ')].filter(Boolean).join(' · ')}</small>
        </span>
        {label ? <span className="cal-badge">{label}</span> : null}
      </button>
    </li>
  )
}

/** The week's scale: fit the school day into the pane, but never so small that a 45 minute block loses its text. */
const MIN_PX_PER_MINUTE = 0.9
const MAX_PX_PER_MINUTE = 1.6
/** Bottom padding of the week pane (`.kanti-pane`), kept free below the grid. */
const PANE_BOTTOM = 24
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

function Timetable({ today, onOpenLesson }: { today: string, onOpenLesson: (lesson: KantiLesson) => void }) {
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const bounds = useMemo(() => weekBounds(school.snapshot, today), [school.snapshot, today])
  const [monday, setMonday] = useState(() => mondayOf(today))
  const shown = monday < bounds.first ? bounds.first : monday > bounds.last ? bounds.last : monday
  const week = useMemo(() => weekTimeline(school.snapshot, shown), [school.snapshot, shown])
  const heading = `${dateOnly(shown)} – ${dateOnly(addDays(shown, 4))}`
  const span = week.high - week.low
  const hours = useMemo(() => Array.from({ length: span / 60 + 1 }, (_, hour) => week.low + hour * 60), [span, week.low])
  const top = (minutes: number) => `${((minutes - week.low) / span) * 100}%`
  // One continuous scale for the whole week: as many px per minute as make the axis fill the pane, within the bounds above.
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const [perMinute, setPerMinute] = useState(1)
  const hasLessons = week.count > 0
  useLayoutEffect(() => {
    const body = bodyRef.current
    const scroller = body?.closest('.kanti-body')
    if (!body || !(scroller instanceof HTMLElement)) return undefined
    const fit = () => {
      const offset = body.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
      const room = scroller.clientHeight - offset - PANE_BOTTOM
      setPerMinute(Math.min(MAX_PX_PER_MINUTE, Math.max(MIN_PX_PER_MINUTE, room / span)))
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [span, hasLessons])
  return (
    <div className="kanti-pane kanti-pane--week">
      <div className="kanti-weekbar">
        <button type="button" className="cal-today" onClick={() => setMonday(mondayOf(today))}>Heute</button>
        <button type="button" className="cal-icon" aria-label="Vorherige Woche" disabled={shown <= bounds.first} onClick={() => setMonday(addDays(shown, -7))}><ChevronLeft size={16} /></button>
        <button type="button" className="cal-icon" aria-label="Nächste Woche" disabled={shown >= bounds.last} onClick={() => setMonday(addDays(shown, 7))}><ChevronRight size={16} /></button>
        <h3 data-testid="kanti-week">{heading}</h3>
      </div>
      {!hasLessons ? <p className="kanti-empty">In dieser Woche gibt es keinen Unterricht.</p> : (
        <div className="kanti-week">
          <div className="kanti-week__head">
            <span />
            {week.days.map((day) => <b key={day} className={day === today ? 'is-today' : ''}>{shortDay(day)} <small>{dateOnly(day)}</small></b>)}
          </div>
          <div className="kanti-week__body" ref={bodyRef} data-low={week.low} data-high={week.high} style={{ height: Math.round(span * perMinute) }}>
            <div className="kanti-week__axis" aria-hidden="true">
              {hours.map((minutes) => <span key={minutes} style={{ top: top(minutes) }}>{hhmm(minutes)}</span>)}
            </div>
            {week.days.map((day) => (
              <div key={day} className={`kanti-week__day${day === today ? ' is-today' : ''}`} data-day={day}>
                {hours.map((minutes) => <i key={minutes} className="kanti-week__hour" style={{ top: top(minutes) }} />)}
                {week.placed[day].map(({ lesson, start, end, lane, lanes }) => {
                  const label = lesson.state ? stateText(lesson.state) : ''
                  return (
                    <button
                      key={lesson.key}
                      type="button"
                      data-key={lesson.key}
                      className={`kanti-slot${lesson.state ? ` is-${lesson.state}` : ''}`}
                      style={{ top: top(start), height: `calc(${((end - start) / span) * 100}% - 2px)`, left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)` }}
                      title={[lesson.subject, `${hhmm(start)}–${hhmm(end)}`, label, lesson.room].filter(Boolean).join(' · ')}
                      onClick={() => onOpenLesson(lesson)}
                    >
                      <span className="kanti-slot__title"><strong data-i18n-ignore="">{lesson.subject}</strong>{label ? <span className="cal-badge">{label}</span> : null}</span>
                      <small data-i18n-ignore="">{[hhmm(start), lesson.room, lesson.substitute || lesson.teachers[0]].filter(Boolean).join(' · ')}</small>
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function Grades({ revealed, onToggle, status }: { revealed: boolean, onToggle: () => void, status: SchoolSyncInfo['status'] }) {
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const courses = useMemo<CourseSummary[]>(() => courseSummaries(school.snapshot?.grades ?? []), [school.snapshot])
  const overall = useMemo(() => overallAverage(courses), [courses])
  const value = (mark: number | null, digits?: boolean) => (mark == null ? '–' : revealed ? (digits ? mark.toFixed(2) : round2(mark)) : '•••')
  if (!courses.length) {
    // Grades live in memory only: before the first answer (or offline) there are none yet; after it, none exist.
    const text = status === 'ok' ? 'Noch keine Noten in Kanti+.' : status === 'loading' ? 'Noten werden geladen …' : 'Noten erscheinen, sobald Kanti+ erreichbar ist. Sie werden nie auf diesem Gerät gespeichert.'
    return <div className="kanti-pane"><p className="kanti-empty" data-testid="kanti-grades-empty">{text}</p></div>
  }
  return (
    <div className="kanti-pane">
      <div className="kanti-gradebar">
        <span>Gesamtschnitt <strong data-testid="kanti-overall">{value(overall, true)}</strong></span>
        <button type="button" className="cal-today" aria-pressed={revealed} onClick={onToggle}>{revealed ? <EyeOff size={13} /> : <Eye size={13} />} {revealed ? 'Noten verbergen' : 'Noten anzeigen'}</button>
      </div>
      {courses.map((course) => (
        <section key={course.key} className="kanti-course" data-i18n-ignore-attrs="aria-label" aria-label={course.label}>
          <header>
            <h3 data-i18n-ignore="">{course.label}</h3>
            <span title={course.sport ? uiText('Sport zählt nicht zum Gesamtschnitt.', 'Sport does not count toward the overall average.') : undefined}>
              <strong data-testid={`kanti-avg-${course.key}`}>{value(course.average, true)}</strong>
              {course.zeugnis != null && course.zeugnis !== course.average ? <small> ({value(course.zeugnis)})</small> : null}
            </span>
          </header>
          <ul className="kanti-grades">
            {course.marks.map((entry) => (
              <li key={entry.grade.id} className={entry.hidden ? 'is-hidden' : entry.counted ? '' : 'is-pending'}>
                <span className="kanti-grades__title"><span data-i18n-ignore="">{entry.grade.title || '–'}</span>{entry.weight !== 1 ? <small> · {uiFormat('Gewicht {p1}', 'Weight {p1}', { p1: round2(entry.weight) })}</small> : null}</span>
                <time>{entry.grade.date ? dateOnly(entry.grade.date.slice(0, 10)) : ''}</time>
                <b>{entry.hidden ? uiText('verdeckt', 'hidden') : value(entry.mark)}</b>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function Exams({ today, onOpenExam }: { today: string, onOpenExam: (exam: KantiLesson) => void }) {
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const exams = useMemo(() => upcomingExams(school.snapshot, today), [school.snapshot, today])
  return (
    <div className="kanti-pane">
      {exams.length ? <ul className="kanti-list">{exams.map((exam) => <ExamLine key={exam.key} exam={exam} onOpen={onOpenExam} />)}</ul> : <p className="kanti-empty">Keine bevorstehenden Prüfungen.</p>}
    </div>
  )
}

/** Fächer: which note folder each school subject uses (`.fanotes/schulnetz/subjects.json`, shared with Kanti+). */
function Subjects({ folders, topLevelFolders }: { folders: string[], topLevelFolders: string[] }) {
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const subjects = useMemo(() => snapshotSubjects(school.snapshot), [school.snapshot])
  const [doc, setDoc] = useState<SchoolSubjectsDoc | null>(null)
  const [failed, setFailed] = useState<'read' | 'write' | null>(null)
  const api = typeof window === 'undefined' ? undefined : window.fanotes
  useEffect(() => {
    let live = true
    if (!api?.readSchoolSubjects) { setDoc(parseSubjectsDoc(null)); return undefined }
    api.readSchoolSubjects().then((raw) => { if (live) setDoc(parseSubjectsDoc(raw)) }).catch(() => { if (live) { setDoc(parseSubjectsDoc(null)); setFailed('read') } })
    return () => { live = false }
  }, [api])
  const sortedFolders = useMemo(() => [...folders].sort((left, right) => left.localeCompare(right, 'de', { sensitivity: 'base' })), [folders])
  const choose = async (subject: (typeof subjects)[number], folder: string | null) => {
    if (!doc || !api?.writeSchoolSubjects) return
    const [key, entry] = userEntryFor(subject, folder, doc)
    const next = { ...doc, subjects: { ...doc.subjects, [key]: entry } }
    setDoc(next)
    try { setDoc(parseSubjectsDoc(await api.writeSchoolSubjects({ [key]: entry }))); setFailed(null) } catch { setFailed('write') }
  }
  if (!subjects.length) return <div className="kanti-pane"><p className="kanti-empty">Sobald Kanti+ den Stundenplan geladen hat, erscheinen hier die Fächer.</p></div>
  return (
    <div className="kanti-pane">
      <p className="kanti-hint">Notizen zu Stunden und Prüfungen landen im Ordner des Fachs. Kanti+ nutzt dieselbe Zuordnung.</p>
      {failed ? <p className="kanti-banner is-error" role="alert"><AlertTriangle size={14} aria-hidden="true" />{failed === 'read' ? 'Die Fächerzuordnung konnte nicht gelesen werden.' : 'Die Fächerzuordnung konnte nicht gespeichert werden.'}</p> : null}
      <ul className="kanti-subjects">
        {subjects.map((subject) => {
          const entry = doc?.subjects[subject.key]
          const mapped = entry?.source === 'user' && entry.folder && folders.includes(entry.folder) ? entry.folder : ''
          const auto = doc ? resolveSubjectFolder(subject.name, subject.codes[0] ?? '', { ...doc, subjects: Object.fromEntries(Object.entries(doc.subjects).filter(([key]) => key !== subject.key || entry?.source !== 'user')) }, folders, topLevelFolders) : null
          const autoLabel = auto ? (auto.existing ? uiFormat('Automatisch ({p1})', 'Automatic ({p1})', { p1: auto.folder }) : uiFormat('Automatisch (neuer Ordner {p1})', 'Automatic (new folder {p1})', { p1: auto.folder })) : uiText('Automatisch', 'Automatic')
          return (
            <li key={subject.key}>
              <label>
                <span data-i18n-ignore="">{subject.name}{subject.codes.length ? <small> · {subject.codes.join(', ')}</small> : null}</span>
                <select value={mapped} disabled={!doc || !api?.writeSchoolSubjects} data-i18n-ignore-attrs="aria-label" aria-label={uiFormat('Ordner für {p1}', 'Folder for {p1}', { p1: subject.name })} onChange={(event) => { void choose(subject, event.target.value || null) }}>
                  <option value="" data-i18n-ignore="">{autoLabel}</option>
                  {sortedFolders.map((folder) => <option key={folder} value={folder} data-i18n-ignore="">{folder}</option>)}
                </select>
              </label>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The slim status line above the content: only when something is off (offline, sign-in expired, server trouble, stale). */
function StatusBanner({ info, onReauth }: { info: SchoolSyncInfo | undefined, onReauth: () => void }) {
  if (!info) return null
  const serverAt = info.serverAt ? new Date(info.serverAt) : null
  const age = serverAt && !Number.isNaN(serverAt.getTime()) ? Date.now() - serverAt.getTime() : 0
  const at = serverAt && !Number.isNaN(serverAt.getTime()) ? new Intl.DateTimeFormat(getUiDateLocale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(serverAt) : ''
  if (info.status === 'reauth') {
    return (
      <p className="kanti-banner is-error" role="alert" data-testid="kanti-status">
        <AlertTriangle size={14} aria-hidden="true" />
        <span>Die Kanti+-Anmeldung ist abgelaufen. Melde dich in Kanti+ neu an, damit Noten und Stundenplan aktuell bleiben.</span>
        <button type="button" className="cal-today" onClick={onReauth}>In Kanti+ anmelden</button>
      </p>
    )
  }
  if (info.status === 'offline') {
    return <p className="kanti-banner" role="status" data-testid="kanti-status"><WifiOff size={14} aria-hidden="true" /><span>{at ? uiFormat('Offline. Gezeigt wird der Stand von {p1}.', 'Offline. Showing the data from {p1}.', { p1: at }) : 'Offline. Gezeigt wird der zuletzt geladene Stand.'}</span></p>
  }
  if (info.status === 'ok' && (info.serverError || age > STALE_MS)) {
    return <p className="kanti-banner" role="status" data-testid="kanti-status"><AlertTriangle size={14} aria-hidden="true" /><span>{at ? uiFormat('Kanti+ konnte Schulnetz zuletzt nicht lesen (Stand {p1}). Die Daten sind womöglich veraltet.', 'Kanti+ could not read Schulnetz lately (data from {p1}). It may be out of date.', { p1: at }) : 'Kanti+ kann Schulnetz gerade nicht lesen. Die Daten sind womöglich veraltet.'}</span></p>
  }
  return null
}

const TAB_ORDER: KantiSection[] = ['today', 'timetable', 'grades', 'exams']

export function KantiView({ showGrades, focus = null, onOpenLesson, onOpenExam, onOpenSettings, onOpenInKanti, folders, topLevelFolders }: KantiViewProps) {
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const [section, setSection] = useState<KantiSection | 'subjects'>('today')
  const [revealed, setRevealed] = useState(showGrades)
  const [today, setToday] = useState(() => zurichToday())
  useEffect(() => { if (focus) setSection(focus.section) }, [focus])
  useEffect(() => { const timer = window.setInterval(() => setToday(zurichToday()), 60_000); return () => window.clearInterval(timer) }, [])
  const open = (lesson: KantiLesson) => { void onOpenLesson(lesson.subject, lesson.start, lesson.courseId) }
  const openExam = (exam: KantiLesson) => { void onOpenExam(exam) }
  const fetched = school.snapshot?.fetchedAt ? new Date(school.snapshot.fetchedAt) : null
  const updated = fetched && !Number.isNaN(fetched.getTime()) ? new Intl.DateTimeFormat(getUiDateLocale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(fetched) : '–'
  const status = school.info?.status ?? (school.snapshot ? 'ok' : 'loading')
  const webSection = section === 'subjects' ? 'today' : section
  // Left/Right (and Home/End) move between the sections, as in any tab list.
  const onTabKey = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const at = TAB_ORDER.indexOf(section as KantiSection)
    const next = event.key === 'ArrowRight' ? (at + 1) % TAB_ORDER.length : event.key === 'ArrowLeft' ? (at - 1 + TAB_ORDER.length) % TAB_ORDER.length : event.key === 'Home' ? 0 : event.key === 'End' ? TAB_ORDER.length - 1 : -1
    if (next < 0) return
    event.preventDefault()
    setSection(TAB_ORDER[next])
    const target = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]
    target?.focus()
  }, [section])
  return (
    <section className="kanti-view" aria-label="Kanti+" data-hand-gesture-root="">
      <header className="kanti-head">
        <GraduationCap size={16} aria-hidden="true" />
        <strong>Kanti+</strong>
        <div className="cal-views" role="tablist" aria-label="Kanti+" onKeyDown={onTabKey}>
          {SECTIONS.map((item) => (
            <button key={item.id} type="button" role="tab" aria-selected={section === item.id} tabIndex={section === item.id || (section === 'subjects' && item.id === 'today') ? 0 : -1} className={section === item.id ? 'is-active' : ''} onClick={() => setSection(item.id)}>{item.label}</button>
          ))}
        </div>
        <span className="kanti-spacer" />
        <button type="button" className={`cal-icon${section === 'subjects' ? ' is-active' : ''}`} aria-pressed={section === 'subjects'} aria-label="Fächer und Ordner" title="Fächer und Ordner" onClick={() => setSection((current) => (current === 'subjects' ? 'today' : 'subjects'))}><FolderTree size={14} /></button>
        <button type="button" className="cal-icon" aria-label="Kanti+ Benachrichtigungen einstellen" title="Kanti+ Benachrichtigungen einstellen" onClick={onOpenSettings}><Settings size={14} /></button>
      </header>
      <StatusBanner info={school.info} onReauth={() => onOpenInKanti(kantiWebUrl('today'))} />
      <div className="kanti-body" role="tabpanel">
        {section === 'today' && <Today today={today} onOpenLesson={open} onOpenExam={openExam} />}
        {section === 'timetable' && <Timetable today={today} onOpenLesson={open} />}
        {section === 'grades' && <Grades revealed={revealed} status={status} onToggle={() => setRevealed((value) => !value)} />}
        {section === 'exams' && <Exams today={today} onOpenExam={openExam} />}
        {section === 'subjects' && <Subjects folders={folders} topLevelFolders={topLevelFolders} />}
      </div>
      <footer className="kanti-foot">
        <span data-testid="kanti-updated" title="Wann Kanti+ zuletzt Schulnetz gelesen hat">{status === 'loading' ? uiFormat('Aktualisiert {p1} · wird geladen …', 'Updated {p1} · loading …', { p1: updated }) : uiFormat('Aktualisiert {p1}', 'Updated {p1}', { p1: updated })}</span>
        <button type="button" className="cal-icon" aria-label="Kanti+ jetzt aktualisieren" title="Kanti+ jetzt aktualisieren" onClick={() => window.dispatchEvent(new Event('fanotes:school-refresh'))}><RefreshCw size={13} /></button>
        <span className="kanti-spacer" />
        <small>Mensa, Heimweg, Absenzen und freie Räume</small>
        <button type="button" className="cal-today" onClick={() => onOpenInKanti(kantiWebUrl(webSection, today))}><ExternalLink size={13} /> In Kanti+ öffnen</button>
      </footer>
    </section>
  )
}
