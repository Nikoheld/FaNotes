import {
  AlarmClock,
  BookOpen,
  CalendarDays,
  Check,
  CheckCircle2,
  Circle,
  ClipboardList,
  LoaderCircle,
  Pencil,
  Plus,
  SkipForward,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  classifyHomeworkTask,
  createHomeworkTask,
  HOMEWORK_NOTE_PATH,
  sortHomeworkTasks,
  type HomeworkBucket,
  type HomeworkDocument,
  type HomeworkKind,
  type HomeworkTask,
  patchHomeworkTask,
  removeHomeworkTask,
  type HomeworkTaskPatch,
} from '../lib/homeworkStore'
import { addMonths } from '../lib/calendarModel'
import { createManagedNoteStore, type ManagedNoteState } from '../lib/managedNoteStore'
import { ManagedNoteRestore } from './ManagedNoteRestore'
import { emptyHomework, HOMEWORK_FORMAT } from '../lib/homeworkNote'
import { sameTyped, useKeptState } from '../lib/typedText'
import { bindHandGestures } from '../../../src/lib/handGestures'
import { getUiDateLocale, localizedCopy } from '../i18n'
import { nextDayFor, quickDueDate, type QuickDue } from '../lib/calendarQol'
import { keyOf } from '../lib/shortcutGuards'

export type HomeworkBoardProps = {
  subjects: string[]
  reloadToken?: number
  onClose: () => void
  onOpenNote?: (path: string) => void | Promise<unknown>
  onDocumentPersisted?: (document: HomeworkDocument) => void
}

const HOMEWORK_COPY = {
  de: {
    aria: 'Hausaufgaben und Termine',
    title: 'Hausaufgaben & Termine',
    openNote: 'Als Notiz öffnen',
    close: 'Schließen',
    openStat: 'offen',
    overdueStat: 'überfällig',
    todayStat: 'heute',
    appointmentsStat: 'Termine',
    doneStat: 'erledigt',
    saving: 'Speichert …',
    taskLabel: 'Aufgabe / Termin',
    taskPlaceholder: 'z. B. Mathe S. 42, Nr. 3–5 oder Elternabend',
    kind: 'Typ',
    homework: 'Hausaufgabe',
    appointment: 'Termin',
    subject: 'Fach',
    subjectPlaceholder: 'Mathematik',
    date: 'Datum',
    time: 'Uhrzeit',
    priority: 'Priorität',
    normal: 'Normal',
    high: 'Wichtig',
    notes: 'Notizen',
    notesPlaceholder: 'Optional: Seite, Heft, Mitbringsel …',
    add: 'Eintrag hinzufügen',
    views: 'Darstellung',
    list: 'Liste',
    week: 'Woche',
    month: 'Monat',
    filters: 'Filter',
    filterOpen: 'Offen',
    filterHomework: 'Hausaufgaben',
    filterAppointments: 'Termine',
    filterDone: 'Erledigt',
    filterAll: 'Alle',
    previous: 'Vorheriger Zeitraum',
    next: 'Nächster Zeitraum',
    today: 'Heute',
    weekPrefix: 'Woche',
    loading: 'Hausaufgaben werden geladen …',
    emptyTitle: 'Noch keine Einträge',
    emptyBody: 'Lege deine erste Hausaufgabe oder den nächsten Termin oben an.',
    emptyFilterTitle: 'Keine passenden Einträge',
    overdue: 'Überfällig',
    upcoming: 'Demnächst',
    undated: 'Ohne Termin',
    done: 'Erledigt',
    noDate: 'Kein Termin',
    markOpen: 'Als offen markieren',
    markDone: 'Als erledigt markieren',
    deleteEntry: 'Eintrag löschen',
    collapse: 'einklappen',
    expand: 'anzeigen',
    saveError: 'Hausaufgaben konnten nicht gespeichert werden.',
    loadError: 'Hausaufgaben konnten nicht geladen werden.',
    unreadable: 'Die Hausaufgaben konnten nicht gelesen werden. Die Datei bleibt unverändert.',
    undo: 'Rückgängig',
    undoHint: 'Letzte Änderung rückgängig machen (Strg+Z)',
    edit: 'Bearbeiten',
    saveEdit: 'Speichern',
    cancel: 'Abbrechen',
    tomorrow: 'Morgen',
    nextWeek: 'Nächste Woche',
    postpone: 'Einen Tag später',
  },
  en: {
    aria: 'Homework and appointments',
    title: 'Homework & appointments',
    openNote: 'Open as note',
    close: 'Close',
    openStat: 'open',
    overdueStat: 'overdue',
    todayStat: 'today',
    appointmentsStat: 'appointments',
    doneStat: 'done',
    saving: 'Saving…',
    taskLabel: 'Task / appointment',
    taskPlaceholder: 'e.g. Maths p. 42, nos. 3–5 or parents’ evening',
    kind: 'Type',
    homework: 'Homework',
    appointment: 'Appointment',
    subject: 'Subject',
    subjectPlaceholder: 'Mathematics',
    date: 'Date',
    time: 'Time',
    priority: 'Priority',
    normal: 'Normal',
    high: 'Important',
    notes: 'Notes',
    notesPlaceholder: 'Optional: page, notebook, things to bring…',
    add: 'Add entry',
    views: 'View',
    list: 'List',
    week: 'Week',
    month: 'Month',
    filters: 'Filter',
    filterOpen: 'Open',
    filterHomework: 'Homework',
    filterAppointments: 'Appointments',
    filterDone: 'Done',
    filterAll: 'All',
    previous: 'Previous period',
    next: 'Next period',
    today: 'Today',
    weekPrefix: 'Week',
    loading: 'Loading homework…',
    emptyTitle: 'No entries yet',
    emptyBody: 'Add your first homework or next appointment above.',
    emptyFilterTitle: 'No matching entries',
    overdue: 'Overdue',
    upcoming: 'Upcoming',
    undated: 'No date',
    done: 'Done',
    noDate: 'No date',
    markOpen: 'Mark as open',
    markDone: 'Mark as done',
    deleteEntry: 'Delete entry',
    collapse: 'collapse',
    expand: 'show',
    saveError: 'Homework could not be saved.',
    loadError: 'Homework could not be loaded.',
    unreadable: 'The homework could not be read. The file was left unchanged.',
    undo: 'Undo',
    undoHint: 'Undo the last change (Ctrl+Z)',
    edit: 'Edit',
    saveEdit: 'Save',
    cancel: 'Cancel',
    tomorrow: 'Tomorrow',
    nextWeek: 'Next week',
    postpone: 'One day later',
  },
} as const

const homeworkText = () => localizedCopy(HOMEWORK_COPY.de, HOMEWORK_COPY.en)

const bucketLabel = (bucket: HomeworkBucket) => {
  const copy = homeworkText()
  return {
    overdue: copy.overdue,
    today: copy.today,
    upcoming: copy.upcoming,
    undated: copy.undated,
    done: copy.done,
  }[bucket]
}

const isoDay = (day: Date) => {
  const month = `${day.getMonth() + 1}`.padStart(2, '0')
  const date = `${day.getDate()}`.padStart(2, '0')
  return `${day.getFullYear()}-${month}-${date}`
}

const startOfMondayWeek = (date: Date) => {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
  return start
}

const mondayWeekdayLabels = () => {
  const monday = startOfMondayWeek(new Date())
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(monday)
    day.setDate(monday.getDate() + index)
    return new Intl.DateTimeFormat(getUiDateLocale(), { weekday: 'short' })
      .format(day)
      .replace(/\.$/u, '')
  })
}

const dateFormatter = () => new Intl.DateTimeFormat(getUiDateLocale(), {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
})

const formatDue = (task: HomeworkTask) => {
  if (!task.dueDate) return homeworkText().noDate
  const label = dateFormatter().format(new Date(`${task.dueDate}T12:00:00`))
  return task.dueTime ? `${label} · ${task.dueTime}` : label
}

type HomeworkFilter = 'open' | 'homework' | 'appointment' | 'done' | 'all'
const FILTERS: readonly HomeworkFilter[] = ['open', 'homework', 'appointment', 'done', 'all']
const VIEWS: readonly ('list' | 'week' | 'month')[] = ['list', 'week', 'month']
// The last filter and view are remembered per device; a blocked store just means the defaults.
const readChoice = <T extends string>(name: string, allowed: readonly T[], fallback: T): T => {
  try {
    const value = window.localStorage.getItem(`fanotes.homework.${name}`)
    return allowed.includes(value as T) ? (value as T) : fallback
  } catch {
    return fallback
  }
}
const writeChoice = (name: string, value: string) => {
  try { window.localStorage.setItem(`fanotes.homework.${name}`, value) } catch { /* ignore */ }
}

type TaskDraft = { title: string; subject: string; dueDate: string; dueTime: string; notes: string; kind: HomeworkKind; priority: 'normal' | 'high' }
/** The task being changed, as its form was opened and as it stands. */
type TaskEditing = { id: string; opened: TaskDraft; draft: TaskDraft; /** Its id if it has to become a task of its own: the same at every try, so there is never a second one. */ ownId: string }
const isChanged = (editing: TaskEditing | null) => Boolean(editing && !sameTyped(editing.opened, editing.draft))

export function HomeworkBoard({ subjects, reloadToken = 0, onClose, onOpenNote, onDocumentPersisted }: HomeworkBoardProps) {
  const [state, setState] = useState<ManagedNoteState<HomeworkDocument>>({ document: emptyHomework(), saving: false, undoCount: 0, damaged: false, error: null })
  const { document, saving, undoCount } = state
  const [loading, setLoading] = useState(true)
  const [store] = useState(() => createManagedNoteStore(HOMEWORK_FORMAT, setState))
  const errorOf = (value: unknown) => (value instanceof Error ? value.message : homeworkText().saveError)
  const error = state.damaged ? homeworkText().unreadable : state.error ? errorOf(state.error) : null
  const [filter, setFilterState] = useState<HomeworkFilter>(() => readChoice('filter', FILTERS, 'open'))
  const setFilter = (next: HomeworkFilter) => { setFilterState(next); writeChoice('filter', next) }
  const titleRef = useRef<HTMLInputElement>(null)
  const editTitleRef = useRef<HTMLInputElement>(null)
  // What is being typed stays when the page is closed (Escape, another page or note) and opened again.
  const [editing, setEditing] = useKeptState<TaskEditing | null>('homework.editing', null)
  const editingRef = useRef(editing)
  editingRef.current = editing
  useEffect(() => { setEditing((current) => (isChanged(current) ? current : null)) }, [setEditing])
  const [title, setTitle] = useKeptState('homework.title', '')
  const [subject, setSubject] = useKeptState('homework.subject', '')
  const [dueDate, setDueDate] = useKeptState('homework.dueDate', '')
  const [dueTime, setDueTime] = useKeptState('homework.dueTime', '')
  const [kind, setKind] = useKeptState<HomeworkKind>('homework.kind', 'homework')
  const [priority, setPriority] = useKeptState<'normal' | 'high'>('homework.priority', 'normal')
  const [notes, setNotes] = useKeptState('homework.notes', '')
  // The task a save was asked for: tried again unchanged it has the same id, so a save that arrived without an answer
  // makes no second one. With anything changed it may be another task: both stay.
  const [tried, setTried] = useKeptState<{ id: string; typed: string } | null>('homework.tried', null)
  // A subject or date alone is no begun task: yesterday's date must not wait in the form.
  useEffect(() => {
    if (title.trim() || notes.trim()) return
    setSubject(''); setDueDate(''); setDueTime(''); setKind('homework'); setPriority('normal')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page is opened
  }, [])
  const [showDone, setShowDone] = useState(false)
  const [plannerView, setPlannerViewState] = useState<'list' | 'week' | 'month'>(() => readChoice('view', VIEWS, 'list'))
  const setPlannerView = (next: 'list' | 'week' | 'month') => { setPlannerViewState(next); writeChoice('view', next) }
  const plannerViewRef = useRef(plannerView)
  plannerViewRef.current = plannerView
  const boardRef = useRef<HTMLElement>(null)
  const shiftCalendarRef = useRef<(delta: number) => void>(() => {})
  const [calendarCursor, setCalendarCursor] = useState(() => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), now.getDate())
  })
  const persistedRef = useRef(onDocumentPersisted)
  persistedRef.current = onDocumentPersisted

  // The file is read at the start and again whenever it changed; a change from elsewhere shows up in the open page.
  useEffect(() => {
    let cancelled = false
    void store.open()
      .catch((loadError: unknown) => { if (!cancelled) setState((current) => ({ ...current, error: loadError })) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [reloadToken, store])

  // The day the buckets are sorted by. A board left open overnight (or through sleep) moves on at midnight.
  const [dayKey, setDayKey] = useState(() => isoDay(new Date()))
  useEffect(() => {
    const sync = () => setDayKey(isoDay(new Date()))
    const now = new Date()
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
    // Capped: a timer that long may fire late or be throttled, so visibility and focus re-check as well.
    const timer = window.setTimeout(sync, Math.min(Math.max(nextMidnight - now.getTime() + 500, 1000), 2 ** 31 - 1))
    const onVisible = () => { if (!globalThis.document.hidden) sync() }
    globalThis.document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', sync)
    return () => {
      window.clearTimeout(timer)
      globalThis.document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', sync)
    }
  }, [dayKey])

  const tasks = useMemo(() => sortHomeworkTasks(document.tasks), [document.tasks])

  const visibleTasks = useMemo(() => tasks.filter((task) => {
    if (filter === 'all') return true
    if (filter === 'open') return !task.done
    if (filter === 'done') return task.done
    if (filter === 'homework') return !task.done && task.kind === 'homework'
    return !task.done && task.kind === 'appointment'
  }), [filter, tasks])

  const buckets = useMemo(() => {
    const groups: Record<HomeworkBucket, HomeworkTask[]> = {
      overdue: [],
      today: [],
      upcoming: [],
      undated: [],
      done: [],
    }
    for (const task of visibleTasks) {
      groups[classifyHomeworkTask(task)].push(task)
    }
    return groups
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dayKey: the buckets depend on today's date
  }, [visibleTasks, dayKey])

  const stats = useMemo(() => {
    const open = tasks.filter((task) => !task.done)
    const overdue = open.filter((task) => classifyHomeworkTask(task) === 'overdue').length
    const today = open.filter((task) => classifyHomeworkTask(task) === 'today').length
    const appointments = open.filter((task) => task.kind === 'appointment').length
    return { open: open.length, overdue, today, appointments, done: tasks.length - open.length }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dayKey: overdue/today depend on today's date
  }, [tasks, dayKey])

  const subjectOptions = useMemo(() => {
    const set = new Set<string>(subjects.filter(Boolean))
    for (const task of tasks) if (task.subject) set.add(task.subject)
    return [...set].sort((left, right) => left.localeCompare(right, getUiDateLocale()))
  }, [subjects, tasks])

  const persist = useCallback(async (saving: Promise<boolean>) => {
    const saved = await saving
    if (saved) persistedRef.current?.(store.committed())
    return saved
  }, [store])

  const undo = useCallback(() => {
    if (!isChanged(editingRef.current)) setEditing(null)
    void persist(store.undo())
  }, [persist, setEditing, store])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || keyOf(event).toLowerCase() !== 'z') return
      if ((event.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (!undoCount) return
      event.preventDefault()
      undo()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, undoCount])

  const adding = useRef(false)
  const addTask = async () => {
    const nextTitle = title.trim()
    if (!nextTitle || adding.current) return
    const typed = JSON.stringify([nextTitle, notes, subject, dueDate, dueTime, kind, priority])
    const id = tried?.typed === typed ? tried.id : crypto.randomUUID()
    setTried({ id, typed })
    const task = createHomeworkTask({
      id,
      title: nextTitle,
      notes,
      subject,
      dueDate: dueDate || null,
      dueTime: dueTime || null,
      kind,
      priority,
    })
    const current = store.pending()
    adding.current = true
    const added = await persist(store.edit({ ...current, tasks: [task, ...current.tasks.filter((entry) => entry.id !== id)] })).finally(() => { adding.current = false })
    if (!added) return
    setTried(null)
    // What was typed on while it was saved is the next task.
    setTitle((now) => (now === title ? '' : now))
    setNotes((now) => (now === notes ? '' : now))
    setDueTime('')
    setPriority('normal')
    titleRef.current?.focus()
  }

  const updateTask = async (id: string, patch: HomeworkTaskPatch) => {
    const next = patchHomeworkTask(store.pending(), id, patch)
    if (next) await persist(store.edit(next))
  }

  /** With a deletion mark: another device's file must not bring the task back. */
  const removeTask = async (id: string) => {
    const next = removeHomeworkTask(store.pending(), id)
    if (next) await persist(store.edit(next))
  }

  /** The form of one task is open at a time: opening another one saves the first, like its button. */
  const startEdit = async (task: HomeworkTask) => {
    if (editingRef.current?.id === task.id || !await saveEdit()) return
    const values = { title: task.title, subject: task.subject, dueDate: task.dueDate ?? '', dueTime: task.dueTime ?? '', notes: task.notes, kind: task.kind, priority: task.priority }
    setEditing({ id: task.id, opened: values, draft: values, ownId: crypto.randomUUID() })
  }

  /** A task in the week or month: opens its form in the list below and brings it into sight. The same for the form that could not be saved and is still open. */
  const openPlanned = async (task: HomeworkTask) => {
    await startEdit(task)
    window.requestAnimationFrame(() => { editTitleRef.current?.scrollIntoView({ block: 'center' }); editTitleRef.current?.focus() })
  }

  /** True when nothing typed is left behind: it is saved, or there was nothing to save. Otherwise the form stays as it is. */
  const runningEdit = useRef<Promise<boolean> | null>(null)
  const saveEdit = () => {
    runningEdit.current ??= writeEdit().finally(() => { runningEdit.current = null })
    return runningEdit.current
  }
  const writeEdit = async (): Promise<boolean> => {
    const current = editingRef.current
    if (!current || !isChanged(current)) { setEditing(null); return true }
    const { id, opened, draft, ownId } = current
    const nextTitle = draft.title.trim()
    if (!nextTitle) { editTitleRef.current?.focus(); return false }
    // Only what was changed in the form: another device may have changed the rest of the task meanwhile.
    const patch: HomeworkTaskPatch = {}
    if (nextTitle !== opened.title) patch.title = nextTitle
    if (draft.subject.trim() !== opened.subject) patch.subject = draft.subject.trim()
    if (draft.dueDate !== opened.dueDate) patch.dueDate = draft.dueDate || null
    if (draft.dueTime !== opened.dueTime || !draft.dueDate) patch.dueTime = draft.dueDate ? (draft.dueTime || null) : null
    if (draft.notes !== opened.notes) patch.notes = draft.notes
    if (draft.kind !== opened.kind) patch.kind = draft.kind
    if (draft.priority !== opened.priority) patch.priority = draft.priority
    const before = store.pending()
    // Deleted meanwhile (another device): what was typed becomes a task of its own.
    const next = patchHomeworkTask(before, id, patch)
      ?? { ...before, tasks: [createHomeworkTask({ ...draft, id: ownId, title: nextTitle, dueDate: draft.dueDate || null, dueTime: draft.dueDate ? draft.dueTime || null : null }), ...before.tasks.filter((entry) => entry.id !== ownId)] }
    if (!await persist(store.edit(next))) return false
    // Typed on while it was saved: that is not saved yet.
    setEditing((now) => (now && now.id === id && !sameTyped(now.draft, draft) ? { ...now, opened: draft } : now?.id === id ? null : now))
    return sameTyped(editingRef.current?.draft, draft)
  }

  const changeDraft = (patch: Partial<TaskDraft>) => setEditing((now) => now && { ...now, draft: { ...now.draft, ...patch } })

  const renderEdit = ({ draft }: TaskEditing) => (
    <form
      className="homework-card-body homework-edit"
      onSubmit={(event) => { event.preventDefault(); void saveEdit() }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!isChanged(editingRef.current)) setEditing(null) } }}
    >
      <input ref={editTitleRef} className="homework-edit-title" aria-label={homeworkText().taskLabel} value={draft.title} maxLength={240} autoFocus onFocus={(event) => event.currentTarget.select()} onChange={(event) => changeDraft({ title: event.target.value })} />
      <div className="homework-edit-row">
        <input aria-label={homeworkText().subject} list="homework-subjects" placeholder={homeworkText().subject} value={draft.subject} maxLength={80} onChange={(event) => changeDraft({ subject: event.target.value })} />
        <input type="date" aria-label={homeworkText().date} value={draft.dueDate} onChange={(event) => changeDraft({ dueDate: event.target.value })} />
        <input type="time" aria-label={homeworkText().time} value={draft.dueTime} onChange={(event) => changeDraft({ dueTime: event.target.value })} />
        <select aria-label={homeworkText().kind} value={draft.kind} onChange={(event) => changeDraft({ kind: event.target.value as HomeworkKind })}>
          <option value="homework">{homeworkText().homework}</option>
          <option value="appointment">{homeworkText().appointment}</option>
        </select>
        <select aria-label={homeworkText().priority} value={draft.priority} onChange={(event) => changeDraft({ priority: event.target.value as 'normal' | 'high' })}>
          <option value="normal">{homeworkText().normal}</option>
          <option value="high">{homeworkText().high}</option>
        </select>
        <button type="submit" className="homework-primary" disabled={!draft.title.trim()}>{homeworkText().saveEdit}</button>
        <button type="button" className="homework-secondary" onClick={() => setEditing(null)}>{homeworkText().cancel}</button>
      </div>
      <textarea aria-label={homeworkText().notes} placeholder={homeworkText().notes} value={draft.notes} rows={2} onChange={(event) => changeDraft({ notes: event.target.value })} onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void saveEdit() } }} />
      {error && <p className="homework-edit-error" role="alert">{error}</p>}
    </form>
  )

  const renderTask = (task: HomeworkTask) => {
    const bucket = classifyHomeworkTask(task)
    return (
      <article
        key={task.id}
        className={`homework-card ${task.done ? 'is-done' : ''} ${bucket === 'overdue' ? 'is-overdue' : ''} ${task.priority === 'high' ? 'is-high' : ''} ${task.kind === 'appointment' ? 'is-appointment' : ''}`}
      >
        <button
          type="button"
          className="homework-check"
          aria-label={task.done ? homeworkText().markOpen : homeworkText().markDone}
          aria-pressed={task.done}
          onClick={() => void updateTask(task.id, { done: !task.done })}
        >
          {task.done ? <CheckCircle2 size={18} /> : <Circle size={18} />}
        </button>
        {editing?.id === task.id ? renderEdit(editing) : (
        <div className="homework-card-body" onDoubleClick={() => void startEdit(task)}>
          <header>
            <strong>{task.title}</strong>
            <span className="homework-kind">{task.kind === 'appointment' ? homeworkText().appointment : homeworkText().homework}</span>
          </header>
          <div className="homework-meta">
            {task.subject && <span><BookOpen size={12} />{task.subject}</span>}
            <span className={bucket === 'overdue' ? 'is-overdue' : ''}>
              {task.kind === 'appointment' ? <AlarmClock size={12} /> : <CalendarDays size={12} />}
              {formatDue(task)}
            </span>
            {task.priority === 'high' && <span className="homework-priority">{homeworkText().high}</span>}
          </div>
          {task.notes && <p>{task.notes}</p>}
        </div>
        )}
        <div className="homework-actions">
          {!task.done && (
            <button type="button" className="homework-delete homework-quick" aria-label={homeworkText().postpone} title={homeworkText().postpone} onClick={() => void updateTask(task.id, { dueDate: nextDayFor(task.dueDate) })}>
              <SkipForward size={14} />
            </button>
          )}
          <button type="button" className="homework-delete homework-quick" aria-label={homeworkText().edit} title={homeworkText().edit} onClick={() => void startEdit(task)}>
            <Pencil size={14} />
          </button>
          <button
            type="button"
            className="homework-delete"
            aria-label={homeworkText().deleteEntry}
            title={homeworkText().deleteEntry}
            onClick={() => void removeTask(task.id)}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </article>
    )
  }

  const openBuckets: HomeworkBucket[] = ['overdue', 'today', 'upcoming', 'undated']

  const shiftCalendar = (delta: number) => {
    setCalendarCursor((current) => {
      const next = new Date(current)
      if (plannerView === 'week') next.setDate(next.getDate() + delta * 7)
      else return addMonths(current, delta)
      return next
    })
  }
  shiftCalendarRef.current = shiftCalendar

  useEffect(() => {
    const root = boardRef.current
    if (!root) return undefined
    return bindHandGestures(root, {
      onSwipe: (direction) => {
        if (plannerViewRef.current === 'list') return
        if (direction === 'left') shiftCalendarRef.current(1)
        if (direction === 'right') shiftCalendarRef.current(-1)
      },
    })
  }, [])

  const calendarDays = useMemo(() => {
    if (plannerView === 'week') {
      const start = startOfMondayWeek(calendarCursor)
      return Array.from({ length: 7 }, (_, index) => {
        const day = new Date(start)
        day.setDate(start.getDate() + index)
        return day
      })
    }
    const first = startOfMondayWeek(new Date(calendarCursor.getFullYear(), calendarCursor.getMonth(), 1))
    return Array.from({ length: 42 }, (_, index) => {
      const day = new Date(first)
      day.setDate(first.getDate() + index)
      return day
    })
  }, [calendarCursor, plannerView])

  const tasksByDate = useMemo(() => {
    const map = new Map<string, HomeworkTask[]>()
    for (const task of visibleTasks) {
      if (!task.dueDate) continue
      const list = map.get(task.dueDate) ?? []
      list.push(task)
      map.set(task.dueDate, list)
    }
    return map
  }, [visibleTasks])


  const todayIso = dayKey
  const calendarLabel = plannerView === 'week'
    ? `${homeworkText().weekPrefix} ${calendarDays[0] ? dateFormatter().format(calendarDays[0]) : ''} – ${calendarDays[6] ? dateFormatter().format(calendarDays[6]) : ''}`
    : new Intl.DateTimeFormat(getUiDateLocale(), { month: 'long', year: 'numeric' }).format(calendarCursor)
  const copy = homeworkText()

  return (
    <section ref={boardRef} className="homework-board" data-hand-gesture-root="" aria-label={copy.aria} lang={getUiDateLocale()} data-i18n-ignore>
      <style>{homeworkStyles}</style>
      <header className="page-head">
        <h1>{copy.title}</h1>
        <span className="page-head__spacer" />
        {onOpenNote && (
          <button type="button" className="secondary-button" onClick={() => void onOpenNote(HOMEWORK_NOTE_PATH)}>
            {copy.openNote}
          </button>
        )}
        <button type="button" className="icon-button homework-close" title={copy.close} aria-label={copy.close} onClick={onClose}><X size={16} /></button>
      </header>
      <div className="homework-shell">
        <div className="homework-stats" aria-live="polite">
          <span className="homework-stat"><strong>{stats.open}</strong> {copy.openStat}</span>
          <span className={`homework-stat${stats.overdue > 0 ? ' is-warn' : ''}`}><strong>{stats.overdue}</strong> {copy.overdueStat}</span>
          <span className="homework-stat"><strong>{stats.today}</strong> {copy.todayStat}</span>
          <span className="homework-stat"><strong>{stats.appointments}</strong> {copy.appointmentsStat}</span>
          <span className="homework-stat"><strong>{stats.done}</strong> {copy.doneStat}</span>
          {undoCount > 0 && <button type="button" className="homework-stat homework-undo" title={copy.undoHint} onClick={undo}><Undo2 size={12} /> {copy.undo}</button>}
          {saving && <span className="homework-stat is-saving"><LoaderCircle className="spin" size={12} /> {copy.saving}</span>}
        </div>

        <form
          className="homework-composer"
          onSubmit={(event) => {
            event.preventDefault()
            void addTask()
          }}
        >
          <div className="homework-composer-row">
            <label className="homework-field is-grow">
              <span>{copy.taskLabel}</span>
              <input
                ref={titleRef}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={copy.taskPlaceholder}
                maxLength={240}
                required
              />
            </label>
            <label className="homework-field">
              <span>{copy.kind}</span>
              <select value={kind} onChange={(event) => setKind(event.target.value as HomeworkKind)}>
                <option value="homework">{copy.homework}</option>
                <option value="appointment">{copy.appointment}</option>
              </select>
            </label>
          </div>
          <div className="homework-composer-row">
            <label className="homework-field">
              <span>{copy.subject}</span>
              <input
                list="homework-subjects"
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                placeholder={copy.subjectPlaceholder}
                maxLength={80}
              />
              <datalist id="homework-subjects">
                {subjectOptions.map((entry) => <option key={entry} value={entry} />)}
              </datalist>
            </label>
            <label className="homework-field">
              <span>{copy.date}</span>
              <input type="date" lang={getUiDateLocale()} value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
              <span className="homework-chips">
                {([['today', copy.today], ['tomorrow', copy.tomorrow], ['nextWeek', copy.nextWeek]] as [QuickDue, string][]).map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={dueDate === quickDueDate(id)} onClick={() => setDueDate(quickDueDate(id))}>{label}</button>
                ))}
              </span>
            </label>
            <label className="homework-field">
              <span>{copy.time}</span>
              <input type="time" lang={getUiDateLocale()} value={dueTime} onChange={(event) => setDueTime(event.target.value)} />
            </label>
            <label className="homework-field">
              <span>{copy.priority}</span>
              <select value={priority} onChange={(event) => setPriority(event.target.value as 'normal' | 'high')}>
                <option value="normal">{copy.normal}</option>
                <option value="high">{copy.high}</option>
              </select>
            </label>
          </div>
          <label className="homework-field">
            <span>{copy.notes}</span>
            <textarea
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void addTask() } }}
              placeholder={copy.notesPlaceholder}
              rows={2}
              maxLength={4000}
            />
          </label>
          <div className="homework-composer-actions">
            <button type="submit" className="homework-primary" disabled={!title.trim() || saving}>
              <Plus size={15} /> {copy.add}
            </button>
          </div>
        </form>

        <div className="homework-views" role="tablist" aria-label={copy.views}>
          {([
            ['list', copy.list],
            ['week', copy.week],
            ['month', copy.month],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={plannerView === id}
              className={plannerView === id ? 'is-active' : ''}
              onClick={() => setPlannerView(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="homework-filters" role="tablist" aria-label={copy.filters}>
          {([
            ['open', copy.filterOpen],
            ['homework', copy.filterHomework],
            ['appointment', copy.filterAppointments],
            ['done', copy.filterDone],
            ['all', copy.filterAll],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filter === id}
              className={filter === id ? 'is-active' : ''}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {error && <div className="homework-error" role="alert">{error}{state.damaged && <ManagedNoteRestore format={HOMEWORK_FORMAT} count={(saved) => saved.tasks.length} onRestore={store.restore} />}</div>}

        {plannerView !== 'list' && (
          <div className={`homework-calendar is-${plannerView}`}>
            <div className="homework-calendar-nav">
              <button type="button" onClick={() => shiftCalendar(-1)} aria-label={copy.previous}>‹</button>
              <strong>{calendarLabel}</strong>
              <button type="button" onClick={() => shiftCalendar(1)} aria-label={copy.next}>›</button>
              <button type="button" className="homework-secondary" onClick={() => setCalendarCursor(new Date())}>{copy.today}</button>
            </div>
            <div className="homework-calendar-weekdays">
              {mondayWeekdayLabels().map((label) => <span key={label}>{label}</span>)}
            </div>
            <div className={`homework-calendar-grid is-${plannerView}`}>
              {calendarDays.map((day) => {
                const key = isoDay(day)
                const items = tasksByDate.get(key) ?? []
                const outside = plannerView === 'month' && day.getMonth() !== calendarCursor.getMonth()
                return (
                  <button
                    key={key}
                    type="button"
                    className={`homework-day ${key === todayIso ? 'is-today' : ''} ${outside ? 'is-outside' : ''}`}
                    onClick={() => { setDueDate(key); titleRef.current?.focus() }}
                  >
                    <span>{day.getDate()}</span>
                    <ul>
                      {items.slice(0, plannerView === 'week' ? 8 : 3).map((task) => (
                        <li key={task.id} className={`${task.kind === 'appointment' ? 'is-appointment' : ''} ${task.priority === 'high' ? 'is-high' : ''} ${task.done ? 'is-done' : ''}`} title={copy.edit} onClick={(event) => { event.stopPropagation(); void openPlanned(task) }}>
                          {task.dueTime ? `${task.dueTime} · ` : ''}{task.title}
                        </li>
                      ))}
                    </ul>
                    {items.length > (plannerView === 'week' ? 8 : 3) && <em>+{items.length - (plannerView === 'week' ? 8 : 3)}</em>}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* Its task is not in the list below (deleted elsewhere, or another filter): what was typed stays in reach. */}
        {!loading && editing && isChanged(editing) && !visibleTasks.some((task) => task.id === editing.id) && <div className="homework-card homework-card--typed"><span />{renderEdit(editing)}</div>}

        {loading ? (
          <div className="homework-empty"><LoaderCircle className="spin" size={22} /> {copy.loading}</div>
        ) : visibleTasks.length === 0 ? (
          <div className="homework-empty">
            <ClipboardList size={28} />
            <strong>{tasks.length ? copy.emptyFilterTitle : copy.emptyTitle}</strong>
            {!tasks.length && <p>{copy.emptyBody}</p>}
          </div>
        ) : (
          <div className="homework-lists">
            {openBuckets.map((bucket) => {
              if (filter === 'done') return null
              const items = buckets[bucket]
              if (!items.length) return null
              return (
                <section key={bucket} className="homework-bucket" aria-label={bucketLabel(bucket)}>
                  <h2>{bucketLabel(bucket)} <em>{items.length}</em></h2>
                  <div className="homework-cards">{items.map(renderTask)}</div>
                </section>
              )
            })}
            {(filter === 'done' || filter === 'all' || showDone) && buckets.done.length > 0 && (
              <section className="homework-bucket is-done" aria-label={copy.done}>
                <h2>
                  {copy.done} <em>{buckets.done.length}</em>
                  {filter !== 'done' && (
                    <button type="button" className="homework-linkish" onClick={() => setShowDone((value) => !value)}>
                      {showDone || filter === 'all' ? copy.collapse : copy.expand}
                    </button>
                  )}
                </h2>
                {(filter === 'done' || showDone || filter === 'all') && (
                  <div className="homework-cards">{buckets.done.map(renderTask)}</div>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

const homeworkStyles = `
.homework-board{--page-inset:max(24px,calc((100% - 1080px)/2));position:absolute;inset:0;overflow:auto;background:var(--bg)}
.homework-shell{width:min(1080px,calc(100% - 48px));margin:0 auto;padding:16px 0 56px;animation:homework-enter .34s cubic-bezier(.22,1,.36,1) both}
@keyframes homework-enter{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.homework-secondary,.homework-primary,.homework-check,.homework-delete,.homework-filters>button,.homework-views>button,.homework-linkish{border:1px solid var(--border);background:color-mix(in srgb,var(--panel-strong) 88%,transparent);color:var(--text-soft);cursor:pointer}
.homework-secondary{height:34px;padding:0 12px;border-radius:var(--radius-sm);font-size: 12px;font-weight:650}
.homework-secondary:hover{color:var(--text);border-color:var(--border-strong);background:var(--panel-hover)}
.homework-stats{display:flex;flex-wrap:wrap;gap:7px;margin-bottom:14px}
.homework-stat{display:inline-flex;align-items:center;gap:6px;min-height:26px;padding:0 10px;border:1px solid var(--border);border-radius:var(--radius-pill);color:var(--text-muted);background:color-mix(in srgb,var(--panel) 70%,transparent);font-size: 12px}
.homework-stat strong{color:var(--text);font-weight:700}
.homework-stat.is-warn{color:var(--warning);border-color:color-mix(in srgb,var(--warning) 35%,var(--border))}
.homework-stat.is-saving{color:var(--accent-readable)}
.homework-composer{display:grid;gap:10px;margin-bottom:16px;padding:14px;border:1px solid var(--border-strong);border-radius:var(--radius-panel);background:color-mix(in srgb,var(--panel-strong) 92%,transparent);box-shadow:0 16px 40px rgba(0,0,0,.16)}
.homework-composer-row{display:grid;grid-template-columns:minmax(0,1.5fr) repeat(3,minmax(136px,.7fr));gap:8px}
.homework-field{display:flex;min-width:0;flex-direction:column;gap:4px;color:var(--text-muted);font-size: 12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.homework-field.is-grow{grid-column:1/-1}
.homework-composer-row .homework-field.is-grow{grid-column:1/-2}
.homework-field input,.homework-field select,.homework-field textarea{width:100%;min-height:34px;padding:7px 9px;border:1px solid var(--border);border-radius:var(--radius-sm);outline:none;color:var(--text);background:var(--bg-elevated);font:650 12px/1.35 var(--ui-font);text-transform:none;letter-spacing:0}
.homework-field textarea{min-height:58px;resize:vertical;font-weight:500}
.homework-field input:focus,.homework-field select:focus,.homework-field textarea:focus{border-color:color-mix(in srgb,var(--accent) 55%,var(--border));box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 14%,transparent)}
.homework-composer-actions{display:flex;justify-content:flex-end}
.homework-primary{display:inline-flex;align-items:center;gap:7px;min-height:34px;padding:0 13px;border-radius:var(--radius-sm);border-color:var(--accent);color:var(--on-accent);background:var(--accent);font-size: 12px;font-weight:500}
.homework-primary:hover:not(:disabled){filter:none;background:color-mix(in srgb,var(--accent) 88%,black)}
.homework-primary:disabled{opacity:.55;cursor:not-allowed}
.homework-views,.homework-filters{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}
.homework-views>button,.homework-filters>button{min-height:28px;padding:0 11px;border-radius:var(--radius-pill);font-size: 12px;font-weight:700}
.homework-views>button.is-active,.homework-filters>button.is-active{color:var(--text);border-color:color-mix(in srgb,var(--accent) 45%,var(--border));background:color-mix(in srgb,var(--accent) 16%,transparent)}
.homework-calendar{margin:4px 0 18px;padding:12px;border:1px solid var(--border);border-radius:var(--radius-panel);background:color-mix(in srgb,var(--panel-strong) 82%,transparent)}
.homework-calendar-nav{display:flex;align-items:center;gap:10px;margin-bottom:10px}
.homework-calendar-nav strong{flex:1;text-align:center;font-size:13px}
.homework-calendar-nav>button:not(.homework-secondary){width:32px;height:32px;border-radius:var(--radius-sm);border:1px solid var(--border);background:var(--panel);color:var(--text);cursor:pointer}
.homework-calendar-weekdays{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;margin-bottom:6px;color:var(--text-muted);font-size: 12px;font-weight:720;text-transform:uppercase;letter-spacing:.06em;text-align:center}
.homework-calendar-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px}
.homework-day{min-height:86px;display:flex;flex-direction:column;align-items:stretch;gap:4px;padding:7px;border:1px solid var(--border);border-radius:var(--radius-card);background:color-mix(in srgb,var(--bg) 80%,transparent);color:inherit;text-align:left;cursor:pointer;transition:transform var(--dur-2) cubic-bezier(.22,1,.36,1),border-color var(--dur-2) ease,background var(--dur-2) ease,box-shadow var(--dur-2) ease}
.homework-day:hover{transform:translateY(-1px);border-color:var(--border-strong);box-shadow:0 8px 18px rgba(0,0,0,.12)}
.homework-calendar.is-week .homework-day{min-height:150px}
.homework-day.is-today{border-color:color-mix(in srgb,var(--accent) 55%,var(--border))}
.homework-day.is-outside{opacity:.45}
.homework-day>span{font-size: 12px;font-weight:720}
.homework-day ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:3px}
.homework-day li{overflow:hidden;padding:2px 5px;border-radius:var(--radius-sm);background:color-mix(in srgb,var(--accent) 14%,transparent);font-size: 12px;text-overflow:ellipsis;white-space:nowrap}
.homework-day li:hover{background:color-mix(in srgb,var(--accent) 28%,transparent)}
.homework-day li.is-appointment{background:color-mix(in srgb,var(--accent) 18%,transparent)}
.homework-day li.is-high{background:color-mix(in srgb,var(--warning) 22%,transparent)}
.homework-day li.is-done{opacity:.55;text-decoration:line-through}
.homework-day em{color:var(--text-muted);font-size: 12px}
.homework-error{margin-bottom:12px;padding:9px 11px;border:1px solid color-mix(in srgb,var(--danger) 35%,var(--border));border-radius:var(--radius-card);color:var(--danger);background:color-mix(in srgb,var(--danger) 8%,transparent);font-size: 12px}
.homework-empty{display:grid;place-items:center;gap:8px;min-height:180px;padding:28px;border:1px dashed var(--border);border-radius:var(--radius-panel);color:var(--text-muted);text-align:center}
.homework-empty strong{color:var(--text);font-size:14px}
.homework-empty p{max-width:360px;margin:0;font-size:12px;line-height:1.55}
.homework-bucket{margin-bottom:16px}
.homework-bucket h2{display:flex;align-items:center;gap:8px;margin:0 0 8px;color:var(--text-soft);font-size: 12px;font-weight:750;letter-spacing:.04em;text-transform:uppercase}
.homework-bucket h2 em{min-width:18px;height:18px;display:inline-grid;place-items:center;border-radius:var(--radius-pill);color:var(--text-muted);background:color-mix(in srgb,var(--text) 8%,transparent);font-style:normal;font-size: 12px}
.homework-linkish{margin-left:auto;border:0;background:transparent;color:var(--accent-readable);font-size: 12px;font-weight:700;text-transform:none;letter-spacing:0;cursor:pointer}
.homework-cards{display:grid;gap:8px}
.homework-card{display:grid;grid-template-columns:34px minmax(0,1fr) auto;gap:4px;align-items:start;padding:10px;border:1px solid var(--border);border-radius:var(--radius-panel);background:color-mix(in srgb,var(--panel-strong) 90%,transparent)}
.homework-card.is-overdue{border-color:color-mix(in srgb,var(--danger) 40%,var(--border));background:color-mix(in srgb,var(--danger) 6%,var(--panel-strong))}
.homework-card.is-high{box-shadow:inset 3px 0 0 var(--warning)}
.homework-card.is-appointment{box-shadow:inset 3px 0 0 var(--accent)}
.homework-card.is-done{opacity:.72}
.homework-card.is-done strong{text-decoration:line-through;color:var(--text-muted)}
.homework-check,.homework-delete{width:34px;height:34px;display:grid;place-items:center;border-radius:var(--radius-sm);background:transparent}
.homework-check{color:var(--accent-readable)}
.homework-delete{color:var(--text-muted)}
.homework-delete:hover{color:var(--danger);background:color-mix(in srgb,var(--danger) 10%,transparent)}
.homework-card-body{min-width:0;padding-top:4px}
.homework-actions{display:flex;align-items:center}
.homework-quick{opacity:0;transition:opacity var(--dur-1)}
.homework-card:hover .homework-quick,.homework-card:focus-within .homework-quick{opacity:1}
@media(hover:none){.homework-quick{opacity:1}}
.homework-card--typed{margin-bottom:16px}
.homework-card-body .homework-edit-error{color:var(--danger)}
.homework-edit{display:grid;gap:6px}
.homework-edit input,.homework-edit select,.homework-edit textarea{min-width:0;padding:5px 8px;border:1px solid var(--border);border-radius:var(--radius-md);background:var(--bg);color:var(--text);font:inherit;font-size:12px}
.homework-edit-title{font-size:13px!important;font-weight:700}
.homework-edit-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.homework-edit-row input[list]{flex:1 1 120px}
.homework-edit-row button{height:28px;padding:0 10px;border-radius:var(--radius-md);font-size:12px}
.homework-undo{display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:var(--text);font:inherit;font-size:12px}
.homework-quick:hover{color:var(--accent-readable);background:color-mix(in srgb,var(--accent) 12%,transparent)}
.homework-undo:hover{border-color:var(--border-strong)}
.homework-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;white-space:nowrap}
.homework-chips button{height:22px;padding:0 8px;border:1px solid var(--border);border-radius:var(--radius-pill);background:transparent;color:var(--text-muted);font-size:12px;cursor:pointer}
.homework-chips button[aria-pressed="true"]{border-color:var(--accent);color:var(--accent-readable);background:color-mix(in srgb,var(--accent) 12%,transparent)}
.homework-card-body header{display:flex;align-items:center;gap:8px;margin-bottom:5px}
.homework-card-body strong{min-width:0;flex:1;color:var(--text);font-size:13px;font-weight:700;line-height:1.3}
.homework-kind{flex:0 0 auto;padding:2px 7px;border-radius:var(--radius-pill);color:var(--text-muted);background:color-mix(in srgb,var(--text) 7%,transparent);font-size: 12px;font-weight:800;letter-spacing:.05em;text-transform:uppercase}
.homework-meta{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:4px;color:var(--text-muted);font-size: 12px}
.homework-meta span{display:inline-flex;align-items:center;gap:4px}
.homework-meta .is-overdue{color:var(--danger);font-weight:700}
.homework-priority{color:var(--warning);font-weight:800}
.homework-card-body p{margin:0;color:var(--text-soft);font-size: 12px;line-height:1.5;white-space:pre-wrap}
@media(max-width:760px){
  .homework-board{--page-inset:12px}
  .homework-shell{width:calc(100% - 24px);padding-top:18px}
  .homework-composer-row{grid-template-columns:1fr 1fr}
}
@media(prefers-reduced-motion:reduce){
  .homework-shell{animation:none}
  .homework-day{transition:none}
}
`

export default HomeworkBoard
