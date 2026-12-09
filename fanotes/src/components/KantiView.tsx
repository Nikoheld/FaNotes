// The Kanti+ tab (left ribbon, after the calendar): today's lessons, the week's timetable, grades and exams of the
// linked Kanti+ account. It reads the app-wide school store, so it shows exactly what the calendar layer and the
// notifications know. Everything beyond the snapshot (mensa, commute, absences, free rooms) stays in Kanti+ in the browser.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ChevronLeft, ChevronRight, Eye, EyeOff, ExternalLink, GraduationCap, RefreshCw, Settings } from 'lucide-react'
import { getUiDateLocale, uiFormat, uiText } from '../i18n'
import { courseSummaries, overallAverage, type CourseSummary } from '../lib/schulnetz/grades'
import { clock, lessonsOn, mondayOf, addDays, upcomingExams, weekBounds, weekGrid, EXAM_LOOKAHEAD_DAYS, type KantiLesson } from '../lib/schulnetz/kantiView'
import { schoolStore } from '../lib/schulnetz/schoolStore'
import { zurichToday } from '../lib/schulnetz/useSchoolSync'

export type KantiSection = 'today' | 'timetable' | 'grades' | 'exams'
export type KantiFocus = { section: KantiSection, seq: number } | null

type KantiViewProps = {
  /** The privacy preference of the notifications: marks stay hidden until revealed unless the user allows them in the open. */
  showGrades: boolean
  focus?: KantiFocus
  onOpenLesson: (subject: string, when: string) => void | Promise<unknown>
  onOpenSettings: () => void
  onOpenInKanti: () => void
}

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

function LessonLine({ lesson, onOpen, exam = false }: { lesson: KantiLesson, onOpen?: (lesson: KantiLesson) => void, exam?: boolean }) {
  const label = lesson.state ? stateText(lesson.state) : ''
  const people = lesson.substitute ? lesson.substitute : lesson.teachers.join(', ')
  return (
    <li>
      <button type="button" className={`kanti-lesson${lesson.state ? ` is-${lesson.state}` : ''}${exam ? ' is-exam' : ''}`} onClick={() => onOpen?.(lesson)} disabled={!onOpen}>
        <time>{clock(lesson.start)}<small>{clock(lesson.end)}</small></time>
        <span className="kanti-lesson__main">
          <strong>{lesson.subject}</strong>
          <small>{[lesson.room, people].filter(Boolean).join(' · ')}</small>
        </span>
        {label ? <span className="cal-badge">{label}</span> : null}
      </button>
    </li>
  )
}

function Today({ today, onOpenLesson }: { today: string, onOpenLesson: (lesson: KantiLesson) => void }) {
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const lessons = useMemo(() => lessonsOn(school.snapshot, today), [school.snapshot, today])
  const exams = useMemo(() => upcomingExams(school.snapshot, today, EXAM_LOOKAHEAD_DAYS), [school.snapshot, today])
  return (
    <div className="kanti-pane">
      <section aria-label="Heute">
        <h3>{dayLabel(today)}</h3>
        {lessons.length ? <ul className="kanti-list">{lessons.map((lesson) => <LessonLine key={lesson.key} lesson={lesson} onOpen={onOpenLesson} />)}</ul> : <p className="kanti-empty">Heute kein Unterricht.</p>}
      </section>
      <section aria-label="Prüfungen in den nächsten 14 Tagen">
        <h3>Prüfungen in den nächsten 14 Tagen</h3>
        {exams.length ? <ul className="kanti-list">{exams.map((exam) => <ExamLine key={exam.key} exam={exam} />)}</ul> : <p className="kanti-empty">Keine Prüfung in den nächsten 14 Tagen.</p>}
      </section>
    </div>
  )
}

function ExamLine({ exam }: { exam: KantiLesson }) {
  const label = exam.state ? stateText(exam.state) : ''
  return (
    <li>
      <div className={`kanti-lesson is-exam${exam.state ? ` is-${exam.state}` : ''}`}>
        <time>{dateOnly(exam.start.slice(0, 10))}<small>{clock(exam.start)}</small></time>
        <span className="kanti-lesson__main">
          <strong>{exam.subject}</strong>
          <small>{[shortDay(exam.start.slice(0, 10)), exam.room, exam.teachers.join(', ')].filter(Boolean).join(' · ')}</small>
        </span>
        {label ? <span className="cal-badge">{label}</span> : null}
      </div>
    </li>
  )
}

function Timetable({ today, onOpenLesson }: { today: string, onOpenLesson: (lesson: KantiLesson) => void }) {
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const bounds = useMemo(() => weekBounds(school.snapshot, today), [school.snapshot, today])
  const [monday, setMonday] = useState(() => mondayOf(today))
  const shown = monday < bounds.first ? bounds.first : monday > bounds.last ? bounds.last : monday
  const grid = useMemo(() => weekGrid(school.snapshot, shown), [school.snapshot, shown])
  const heading = `${dateOnly(shown)} – ${dateOnly(addDays(shown, 4))}`
  return (
    <div className="kanti-pane kanti-pane--week">
      <div className="kanti-weekbar">
        <button type="button" className="cal-today" onClick={() => setMonday(mondayOf(today))}>Heute</button>
        <button type="button" className="cal-icon" aria-label="Vorherige Woche" disabled={shown <= bounds.first} onClick={() => setMonday(addDays(shown, -7))}><ChevronLeft size={16} /></button>
        <button type="button" className="cal-icon" aria-label="Nächste Woche" disabled={shown >= bounds.last} onClick={() => setMonday(addDays(shown, 7))}><ChevronRight size={16} /></button>
        <h3 data-testid="kanti-week">{heading}</h3>
      </div>
      {grid.times.length === 0 ? <p className="kanti-empty">In dieser Woche gibt es keinen Unterricht.</p> : (
        <div className="kanti-week" style={{ gridTemplateColumns: '48px repeat(5, minmax(0, 1fr))' }}>
          <span />
          {grid.days.map((day) => <b key={day} className={day === today ? 'is-today' : ''}>{shortDay(day)} <small>{dateOnly(day)}</small></b>)}
          {grid.times.map((time) => (
            <div className="kanti-week__row" key={time}>
              <span className="kanti-week__time">{time}</span>
              {grid.days.map((day) => (
                <div key={day} className={`kanti-week__cell${day === today ? ' is-today' : ''}`}>
                  {(grid.cells[`${day}|${time}`] ?? []).map((lesson) => {
                    const label = lesson.state ? stateText(lesson.state) : ''
                    return (
                      <button key={lesson.key} type="button" className={`kanti-slot${lesson.state ? ` is-${lesson.state}` : ''}`} title={[lesson.subject, label, lesson.room].filter(Boolean).join(' · ')} onClick={() => onOpenLesson(lesson)}>
                        <strong>{lesson.subject}</strong>
                        <small>{[lesson.room, lesson.substitute || lesson.teachers[0]].filter(Boolean).join(' · ')}</small>
                        {label ? <span className="cal-badge">{label}</span> : null}
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Grades({ revealed, onToggle }: { revealed: boolean, onToggle: () => void }) {
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const courses = useMemo<CourseSummary[]>(() => courseSummaries(school.snapshot?.grades ?? []), [school.snapshot])
  const overall = useMemo(() => overallAverage(courses), [courses])
  const value = (mark: number | null, digits?: boolean) => (mark == null ? '–' : revealed ? (digits ? mark.toFixed(2) : round2(mark)) : '•••')
  if (!courses.length) return <div className="kanti-pane"><p className="kanti-empty">Noten erscheinen, sobald Kanti+ erreichbar ist. Sie werden nie auf diesem Gerät gespeichert.</p></div>
  return (
    <div className="kanti-pane">
      <div className="kanti-gradebar">
        <span>Gesamtschnitt <strong data-testid="kanti-overall">{value(overall, true)}</strong></span>
        <button type="button" className="cal-today" aria-pressed={revealed} onClick={onToggle}>{revealed ? <EyeOff size={13} /> : <Eye size={13} />} {revealed ? 'Noten verbergen' : 'Noten anzeigen'}</button>
      </div>
      {courses.map((course) => (
        <section key={course.key} className="kanti-course" aria-label={course.label}>
          <header>
            <h3>{course.label}</h3>
            <span title={course.sport ? uiText('Sport zählt nicht zum Gesamtschnitt.', 'Sport does not count toward the overall average.') : undefined}>
              <strong data-testid={`kanti-avg-${course.key}`}>{value(course.average, true)}</strong>
              {course.zeugnis != null && course.zeugnis !== course.average ? <small> ({value(course.zeugnis)})</small> : null}
            </span>
          </header>
          <ul className="kanti-grades">
            {course.marks.map((entry) => (
              <li key={entry.grade.id} className={entry.hidden ? 'is-hidden' : entry.counted ? '' : 'is-pending'}>
                <span className="kanti-grades__title">{entry.grade.title || '–'}{entry.weight !== 1 ? <small> · {uiFormat('Gewicht {p1}', 'Weight {p1}', { p1: round2(entry.weight) })}</small> : null}</span>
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

function Exams({ today }: { today: string }) {
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const exams = useMemo(() => upcomingExams(school.snapshot, today), [school.snapshot, today])
  return (
    <div className="kanti-pane">
      {exams.length ? <ul className="kanti-list">{exams.map((exam) => <ExamLine key={exam.key} exam={exam} />)}</ul> : <p className="kanti-empty">Keine bevorstehenden Prüfungen.</p>}
    </div>
  )
}

export function KantiView({ showGrades, focus = null, onOpenLesson, onOpenSettings, onOpenInKanti }: KantiViewProps) {
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const [section, setSection] = useState<KantiSection>('today')
  const [revealed, setRevealed] = useState(showGrades)
  const [today, setToday] = useState(() => zurichToday())
  useEffect(() => { if (focus) setSection(focus.section) }, [focus])
  useEffect(() => { const timer = window.setInterval(() => setToday(zurichToday()), 60_000); return () => window.clearInterval(timer) }, [])
  const open = (lesson: KantiLesson) => { void onOpenLesson(lesson.subject, lesson.start) }
  const fetched = school.snapshot?.fetchedAt ? new Date(school.snapshot.fetchedAt) : null
  const updated = fetched && !Number.isNaN(fetched.getTime()) ? new Intl.DateTimeFormat(getUiDateLocale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(fetched) : '–'
  return (
    <section className="kanti-view" aria-label="Kanti+" data-hand-gesture-root="">
      <header className="kanti-head">
        <GraduationCap size={16} aria-hidden="true" />
        <strong>Kanti+</strong>
        <div className="cal-views" role="tablist" aria-label="Kanti+">
          {SECTIONS.map((item) => (
            <button key={item.id} type="button" role="tab" aria-selected={section === item.id} className={section === item.id ? 'is-active' : ''} onClick={() => setSection(item.id)}>{item.label}</button>
          ))}
        </div>
        <span className="kanti-spacer" />
        <button type="button" className="cal-icon" aria-label="Kanti+ Benachrichtigungen einstellen" title="Kanti+ Benachrichtigungen einstellen" onClick={onOpenSettings}><Settings size={14} /></button>
      </header>
      <div className="kanti-body" role="tabpanel">
        {section === 'today' && <Today today={today} onOpenLesson={open} />}
        {section === 'timetable' && <Timetable today={today} onOpenLesson={open} />}
        {section === 'grades' && <Grades revealed={revealed} onToggle={() => setRevealed((value) => !value)} />}
        {section === 'exams' && <Exams today={today} />}
      </div>
      <footer className="kanti-foot">
        <span data-testid="kanti-updated">{uiFormat('Aktualisiert {p1}', 'Updated {p1}', { p1: updated })}</span>
        <button type="button" className="cal-icon" aria-label="Kanti+ jetzt aktualisieren" title="Kanti+ jetzt aktualisieren" onClick={() => window.dispatchEvent(new Event('fanotes:school-refresh'))}><RefreshCw size={13} /></button>
        <span className="kanti-spacer" />
        <small>Mensa, Heimweg, Absenzen und freie Räume</small>
        <button type="button" className="cal-today" onClick={onOpenInKanti}><ExternalLink size={13} /> In Kanti+ öffnen</button>
      </footer>
    </section>
  )
}
