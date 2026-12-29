import {
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Copy,
  Download,
  GraduationCap,
  LoaderCircle,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { bindHandGestures } from '../../../src/lib/handGestures'
import { getUiDateLocale, getUiSourceLanguage, localizedCopy, uiText, uiWeekdays } from '../i18n'
import { dueReminders, formatMoreReminders, formatReminder } from '../lib/calendarReminders'
import { applyIcsImport, exportIcs } from '../lib/icsCalendar'
import { ManagedClashError, createManagedNoteStore, type ManagedNoteFormat, type ManagedNoteState } from '../lib/managedNoteStore'
import { mergeCalendarDocuments } from '../lib/sync/managedMerge'
import { ManagedNoteRestore } from './ManagedNoteRestore'
import { calendarForNewEvent, initialScrollTop, newEventStart, readLastCalendar, readStoredView, storeLastCalendar, storeView, withStartChange } from '../lib/calendarQol'
import {
  CALENDAR_MARKER_START,
  CALENDAR_NOTE_PATH,
  CALENDAR_NOTE_TITLE,
  CALENDAR_VIEWS,
  addDays,
  addMinutes,
  addWallMinutes,
  calendarById,
  createCalendar,
  createEvent,
  dateKey,
  deleteEvent,
  duplicateEvent,
  emptyCalendarDocument,
  expandOccurrences,
  healCalendarNames,
  isMissingNoteError,
  isoWeek,
  layoutDayColumns,
  loadCalendarMarkdown,
  minutesSinceMidnight,
  nextSearchMatch,
  moveOccurrence,
  type OccurrenceScope,
  occurrenceOnDay,
  parseDateKey,
  parseWall,
  resizeOccurrence,
  ruleChangeNeedsSeries,
  sameDay,
  rebaseEditedEvent,
  saveOccurrenceEdit,
  searchOccurrences,
  serializeCalendarMarkdown,
  shiftCursor,
  skipOccurrence,
  sliceOnDay,
  startOfDay,
  upsertEvent,
  viewRange,
  wallMinutesBetween,
  wallKey,
  type CalendarDocument,
  type CalendarEvent,
  type CalendarOccurrence,
  type CalendarViewId,
  type RecurrenceFreq,
} from '../lib/calendarModel'
import { isSchoolEvent, SCHOOL_CALENDAR_ID, SCHOOL_COLOR, SCHOOL_EXAM_COLOR, schoolCalendarEvents, schoolInfo } from '../lib/schulnetz/calendar'
import { eventToEditTask, eventWithoutTask, homeworkEventId, homeworkTaskId, taskPatchOfEvent } from '../lib/homeworkCalendar'
import { HOMEWORK_FORMAT, writeHomeworkToCalendar } from '../lib/homeworkNote'
import { HOMEWORK_NOTE_PATH, loadHomeworkMarkdown, patchHomeworkTask, removeHomeworkTask, type HomeworkDocument } from '../lib/homeworkStore'
import { sameTyped, typedTextScope, useKeptState } from '../lib/typedText'
import { useModalFocus } from '../lib/useModalFocus'
import { schoolStore } from '../lib/schulnetz/schoolStore'
import { windowIsInactive } from '../lib/windowFocus'
import { keyOf } from '../lib/shortcutGuards'

export type CalendarViewProps = {
  reloadToken?: number
  onClose: () => void
  onOpenNote?: (path: string) => void | Promise<unknown>
  /** A Kanti+ lesson was clicked: open (or create) the note of that day in the subject's folder. `when` is `YYYY-MM-DDTHH:mm`. */
  onOpenLesson?: (subject: string, when: string, courseId?: string) => void | Promise<unknown>
  /** An exam's card opens its revision note (subject folder) instead of a lesson note. */
  onOpenExam?: (exam: { subject: string, when: string, courseId: string, room: string }) => void | Promise<unknown>
  /** Shows this day in the day view (a Kanti+ notification asked for it). */
  focusDay?: { day: string, seq: number } | null
  /** A due task was changed here: the list published to an API channel follows. */
  onTasksPersisted?: (document: HomeworkDocument) => void
}

const HOUR_PX = 48
const SNAP = 15
const COPY = {
  de: {
    aria: 'Kalender',
    title: 'Kalender',
    close: 'Schließen',
    today: 'Heute',
    previous: 'Vorheriger Zeitraum',
    next: 'Nächster Zeitraum',
    search: 'Termine suchen',
    searchHint: 'Termine suchen (/). Enter: nächster Treffer, Umschalt+Enter: vorheriger',
    noMatchHere: 'Keine Treffer in diesem Zeitraum.',
    noMatch: 'Keine Treffer.',
    nextMatch: 'Zum nächsten Treffer',
    newEvent: 'Neuer Termin',
    calendars: 'Kalender',
    school: 'Stundenplan (Kanti+)',
    refreshSchool: 'Stundenplan jetzt aktualisieren',
    lesson: 'Unterricht',
    exam: 'Prüfung',
    schoolEvent: 'Schultermin',
    cancelled: 'Entfällt',
    substituted: 'Vertretung',
    moved: 'Verschoben',
    added: 'Zusätzlich',
    changed: 'Geändert',
    openLessonNote: 'Notiz zur Stunde',
    openExamNote: 'Lernnotiz zur Prüfung',
    teacher: 'Lehrperson',
    room: 'Zimmer',
    newCalendar: 'Neuer Kalender',
    addCalendar: 'Kalender hinzufügen',
    hide: 'Ausblenden',
    show: 'Einblenden',
    rename: 'Umbenennen',
    removeCalendar: 'Kalender entfernen',
    allDay: 'Ganztägig',
    week: 'KW',
    views: { day: 'Tag', three: '3 Tage', week: 'Woche', month: 'Monat', agenda: 'Agenda' } as Record<CalendarViewId, string>,
    empty: 'Keine Termine in diesem Zeitraum.',
    emptyHint: 'Doppelklick in den Kalender oder:',
    more: 'weitere',
    untitled: 'Neuer Termin',
    save: 'Speichern',
    cancel: 'Abbrechen',
    duplicate: 'Duplizieren',
    taskDone: 'Erledigt',
    taskReopen: 'Wieder öffnen',
    taskDoneHint: 'Als erledigt markieren',
    taskReopenHint: 'Als offen markieren',
    deleteEvent: 'Löschen',
    deleteOne: 'Nur diesen löschen',
    deleteSeries: 'Serie löschen',
    scopeLabel: 'Änderung gilt für',
    scopeOne: 'Nur dieser Termin',
    scopeSeries: 'Ganze Serie',
    movedOne: 'Nur dieser Termin geändert.',
    ruleNeedsSeries: 'Die Wiederholung gehört zur ganzen Serie. Für diesen Termin allein lässt sie sich nicht ändern.',
    ruleToSeries: 'Ganze Serie ändern',
    ruleBack: 'Zurück',
    changedOutside: 'Der Kalender wurde anderswo geändert und neu geladen. Bitte die Änderung noch einmal ausführen.',
    location: 'Ort',
    notes: 'Notizen',
    note: 'Notizpfad',
    openNote: 'Notiz öffnen',
    repeat: 'Wiederholung',
    until: 'Bis',
    start: 'Beginn',
    end: 'Ende',
    calendar: 'Kalender',
    saving: 'Speichert …',
    saved: 'Gespeichert',
    undo: 'Rückgängig',
    undoHint: 'Letzte Änderung rückgängig machen (Strg+Z)',
    exportIcs: 'Als .ics exportieren',
    importIcs: '.ics importieren',
    doubleClickHint: 'Doppelklick: neuer ganztägiger Termin',
    saveFailed: 'Die Änderung konnte nicht gespeichert werden.',
    taskGone: 'Die Aufgabe wurde inzwischen gelöscht. Deine Änderung steht jetzt als Termin im Kalender.',
    unreadable: 'Der Kalender konnte nicht gelesen werden. Die Datei bleibt unverändert.',
    openFile: 'Als Notiz öffnen',
    importEmpty: 'Keine Termine in dieser Kalenderdatei.',
    importFailed: 'Die Kalenderdatei konnte nicht gelesen werden.',
    repeats: { none: 'Nie', daily: 'Täglich', weekly: 'Wöchentlich', monthly: 'Monatlich', yearly: 'Jährlich' } as Record<RecurrenceFreq, string>,
  },
  en: {
    aria: 'Calendar',
    title: 'Calendar',
    close: 'Close',
    today: 'Today',
    previous: 'Previous range',
    next: 'Next range',
    search: 'Search events',
    searchHint: 'Search events (/). Enter: next match, Shift+Enter: previous',
    noMatchHere: 'No matches in this range.',
    noMatch: 'No matches.',
    nextMatch: 'Go to the next match',
    newEvent: 'New event',
    calendars: 'Calendars',
    school: 'Timetable (Kanti+)',
    refreshSchool: 'Update timetable now',
    lesson: 'Lesson',
    exam: 'Exam',
    schoolEvent: 'School event',
    cancelled: 'Cancelled',
    substituted: 'Substitute',
    moved: 'Moved',
    added: 'Extra',
    changed: 'Changed',
    openLessonNote: 'Note for this lesson',
    openExamNote: 'Revision note for this exam',
    teacher: 'Teacher',
    room: 'Room',
    newCalendar: 'New calendar',
    addCalendar: 'Add calendar',
    hide: 'Hide',
    show: 'Show',
    rename: 'Rename',
    removeCalendar: 'Remove calendar',
    allDay: 'All day',
    week: 'W',
    views: { day: 'Day', three: '3 days', week: 'Week', month: 'Month', agenda: 'Agenda' } as Record<CalendarViewId, string>,
    empty: 'No events in this range.',
    emptyHint: 'Double-click the calendar or:',
    more: 'more',
    untitled: 'New event',
    save: 'Save',
    cancel: 'Cancel',
    duplicate: 'Duplicate',
    taskDone: 'Done',
    taskReopen: 'Reopen',
    taskDoneHint: 'Mark as done',
    taskReopenHint: 'Mark as open',
    deleteEvent: 'Delete',
    deleteOne: 'Delete this one',
    deleteSeries: 'Delete series',
    scopeLabel: 'Change applies to',
    scopeOne: 'This event only',
    scopeSeries: 'Whole series',
    movedOne: 'Changed this event only.',
    ruleNeedsSeries: 'The repeat rule belongs to the whole series. It cannot be changed for this event only.',
    ruleToSeries: 'Change the whole series',
    ruleBack: 'Back',
    changedOutside: 'The calendar was changed elsewhere and reloaded. Please repeat the change.',
    location: 'Location',
    notes: 'Notes',
    note: 'Note path',
    openNote: 'Open note',
    repeat: 'Repeat',
    until: 'Until',
    start: 'Start',
    end: 'End',
    calendar: 'Calendar',
    saving: 'Saving …',
    saved: 'Saved',
    undo: 'Undo',
    undoHint: 'Undo the last change (Ctrl+Z)',
    exportIcs: 'Export as .ics',
    importIcs: 'Import .ics',
    doubleClickHint: 'Double-click: new all-day event',
    saveFailed: 'The change could not be saved.',
    taskGone: 'The task has been deleted in the meantime. Your change is now an event in the calendar.',
    unreadable: 'The calendar could not be read. The file was left unchanged.',
    openFile: 'Open as note',
    importEmpty: 'No events in that calendar file.',
    importFailed: 'That calendar file could not be read.',
    repeats: { none: 'Never', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' } as Record<RecurrenceFreq, string>,
  },
}

type Copy = (typeof COPY)['de']
type EditorState = { key: string | null, /** The due task this event stands for: the change goes into the task. */ task?: boolean, /** Whether that task is done; missing when it is not in the list. */ done?: boolean, event: CalendarEvent, /** The event as the dialog opened it: what the user changed is the difference to this. */ opened?: CalendarEvent, recurring?: boolean, scope?: OccurrenceScope, /** Save was pressed with a changed repeat rule for one event only: the choice is shown. */ askRule?: boolean, /** The id of the event it may have to become (one day of a series, a task deleted meanwhile): the same at every try, so there is never a second one. */ ownId?: string, /** Its last save did not work. */ failed?: boolean }

const text = (): Copy => localizedCopy(COPY.de, COPY.en)

/** The calendars every new vault starts with show their name in the UI language; a renamed calendar keeps its own name. */
const shownCalendarName = (calendar: { id: string; name: string }) => (
  (calendar.id === 'personal' && calendar.name === 'Persönlich') ? uiText('Persönlich', 'Personal')
    : (calendar.id === 'school' && calendar.name === 'Schule') ? uiText('Schule', 'School')
      : (calendar.id === 'work' && calendar.name === 'Arbeit') ? uiText('Arbeit', 'Work')
        : calendar.name
)
/** Short weekday names in the order of the calendar, Monday first. */
const mondayFirstWeekdays = () => { const [sunday, ...rest] = uiWeekdays(); return [...rest, sunday] }

const timeLabel = (date: Date) => new Intl.DateTimeFormat(getUiDateLocale(), { hour: '2-digit', minute: '2-digit' }).format(date)

const dayLabel = (date: Date, style: 'short' | 'long' = 'short') => (
  new Intl.DateTimeFormat(getUiDateLocale(), { weekday: style === 'long' ? 'long' : 'short', day: 'numeric', month: style === 'long' ? 'long' : 'short' }).format(date)
)

const monthLabel = (date: Date) => new Intl.DateTimeFormat(getUiDateLocale(), { month: 'long', year: 'numeric' }).format(date)

const minutesFromPointer = (column: HTMLElement, clientY: number, last = 24 * 60 - SNAP) => {
  const rect = column.getBoundingClientRect()
  const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height))
  const minutes = Math.round((ratio * 24 * 60) / SNAP) * SNAP
  return Math.min(last, Math.max(0, minutes))
}

// Wall-clock minutes: on a day the clocks change, 90 minutes after midnight is still 01:30 on the clock.
const atMinutes = (day: Date, minutes: number) => addWallMinutes(startOfDay(day), minutes)

const CALENDAR_FORMAT: ManagedNoteFormat<CalendarDocument> = {
  path: CALENDAR_NOTE_PATH,
  title: CALENDAR_NOTE_TITLE,
  marker: CALENDAR_MARKER_START,
  empty: emptyCalendarDocument,
  load: loadCalendarMarkdown,
  serialize: serializeCalendarMarkdown,
  merge: mergeCalendarDocuments,
}

export function CalendarView({ reloadToken = 0, onClose, onOpenNote, onOpenLesson, onOpenExam, focusDay = null, onTasksPersisted }: CalendarViewProps) {
  const copy = text()
  const shownDocument = useRef<CalendarDocument | null>(null)
  const [document, setDocument] = useState<CalendarDocument>(emptyCalendarDocument)
  const [{ saving, undoCount, damaged, error: failure }, setNoteState] = useState<ManagedNoteState<CalendarDocument>>(() => ({ document: emptyCalendarDocument(), saving: false, undoCount: 0, damaged: false, error: null }))
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<string | null>(null)
  const [store] = useState(() => createManagedNoteStore(CALENDAR_FORMAT, (next) => {
    setNoteState(next)
    setNotice(null)
    // Only a new list: a calendar name being typed stays while a save runs.
    if (shownDocument.current !== next.document) setDocument(shownDocument.current = next.document)
  }))
  // Due tasks are shown here, too. They are changed in the task list; their events are made from it.
  const [{ undoCount: taskUndoCount }, setTaskState] = useState<{ undoCount: number }>({ undoCount: 0 })
  const [taskStore] = useState(() => createManagedNoteStore(HOMEWORK_FORMAT, setTaskState))
  /** The notes folder this page belongs to. */
  const [folder] = useState(typedTextScope)
  /** Where each undo step was made, newest last. */
  const undoOrder = useRef<Array<'event' | 'task'>>([])
  const tasksPersisted = useRef(onTasksPersisted)
  tasksPersisted.current = onTasksPersisted
  const error = damaged ? copy.unreadable : notice ?? (failure instanceof ManagedClashError ? copy.changedOutside : failure instanceof Error ? failure.message : failure ? copy.unreadable : null)
  const [view, setView] = useState<CalendarViewId>(() => readStoredView(typeof localStorage === 'undefined' ? null : localStorage))
  const viewRef = useRef(view)
  viewRef.current = view
  const calRef = useRef<HTMLElement>(null)
  const [cursor, setCursor] = useState(() => startOfDay(new Date()))
  const cursorRef = useRef(cursor)
  cursorRef.current = cursor
  /** The day that was today when the calendar was opened or "Heute" was pressed: left open over night it still means today. */
  const todayShown = useRef(cursor)
  const searchRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  // Kept while another page is open. A click beside the dialog or Escape closes it only while nothing was changed.
  const [editor, setEditor] = useKeptState<EditorState | null>('calendar.editor', null)
  // Not saved, and another dialog was open by then: shown as soon as that one is closed.
  const [unsaved, setUnsaved] = useKeptState<EditorState[]>('calendar.unsaved', [])
  useEffect(() => {
    if (editor || !unsaved.length) return
    setEditor(unsaved[0])
    setUnsaved((list) => list.slice(1))
  }, [editor, setEditor, setUnsaved, unsaved])
  // Left open with nothing changed: nothing to come back to.
  useEffect(() => { setEditor((current) => (current?.opened && sameTyped(current.opened, current.event) ? null : current)) }, [setEditor])
  const [calendarName, setCalendarName] = useState('')
  const [now, setNow] = useState(() => new Date())
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const [schoolVisible, setSchoolVisible] = useState(() => { try { return localStorage.getItem('fanotes.calendar.school') !== 'off' } catch { return true } })
  const [schoolCard, setSchoolCard] = useState<CalendarOccurrence | null>(null)
  /** The calendar as last read or written, and as of the latest change asked for (the next change is made from it). */
  const committedDocument = useRef({ get current() { return store.committed() } }).current
  const pendingDocument = useRef({ get current() { return store.pending() } }).current
  const scrollerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    kind: 'create' | 'move' | 'resize'
    pointerId: number
    key?: string
    day: Date
    origin: number
    /** Move: minutes between the event's top edge and where the pointer took hold of it. */
    grab?: number
    start: Date
    end: Date
    moved: boolean
    /** A finger picks an event up after a short hold; before that it scrolls the day. */
    touch?: boolean
    armed?: boolean
    armTimer?: number
  } | null>(null)
  const suppressClick = useRef(false)
  /** After a drag or resize of a repeating event: a way to apply the same change to the whole series instead. */
  const [seriesOffer, setSeriesOffer] = useState<{ result: CalendarDocument, redo: () => Promise<boolean> } | null>(null)
  const offerTimer = useRef(0)
  const [draftSpan, setDraftSpan] = useState<{ day: Date, start: Date, end: Date } | null>(null)
  const [dismissedReminders, setDismissedReminders] = useState<string[]>([])
  const reminders = useMemo(() => dueReminders(document, now).filter((item) => !dismissedReminders.includes(item.key)), [dismissedReminders, document, now])

  const persist = useCallback(async (next: CalendarDocument) => {
    setNotice(null)
    const saved = await store.edit(healCalendarNames(next, store.committed()))
    if (saved) undoOrder.current.push('event')
    return saved
  }, [store])

  /** After the task list was written: its events in the calendar as well. True when both are saved. */
  const showTasks = useCallback(async (saved: boolean) => {
    if (saved) {
      const list = taskStore.committed()
      tasksPersisted.current?.(list)
      // Usually done with the save already; this one says when it failed.
      saved = await writeHomeworkToCalendar(list).then(() => true, () => false)
      await store.open().catch(() => undefined)
    }
    if (!saved) setNotice(text().saveFailed)
    return saved
  }, [store, taskStore])

  /** Changes the task an event stands for (`edited` null: deletes it), and ticks it or takes that back (`done`). True when nothing of it is left to save. */
  const changeTask = useCallback(async (opened: CalendarEvent, edited: CalendarEvent | null, ownId?: string, done?: boolean): Promise<boolean> => {
    setNotice(null)
    const id = homeworkTaskId(opened.id) ?? ''
    // Read failed or the list is damaged: nothing is known about the task, so nothing is written.
    let damagedList = false
    try { await taskStore.open(); damagedList = !loadHomeworkMarkdown(await window.fanotes.readFile(HOMEWORK_NOTE_PATH)).ok } catch (reason) { damagedList = !isMissingNoteError(reason) }
    if (damagedList) { setNotice(text().saveFailed); return false }
    const list = taskStore.pending()
    const next = edited ? patchHomeworkTask(list, id, { ...taskPatchOfEvent(opened, edited), ...(done === undefined ? {} : { done }) }) : removeHomeworkTask(list, id)
    if (next) {
      const saved = await taskStore.edit(next)
      if (saved) undoOrder.current.push('task')
      return showTasks(saved)
    }
    // The task was deleted elsewhere. A change made here stays, as an event of its own; a tick alone is none.
    if (edited && sameTyped(opened, edited)) edited = null
    const others = deleteEvent(store.pending(), opened.id)
    if (!await persist(edited ? upsertEvent(others, eventWithoutTask(opened, edited, ownId)) : others)) return false
    if (edited) setNotice(text().taskGone)
    return true
  }, [persist, showTasks, store, taskStore])

  useEffect(() => {
    let cancelled = false
    void store.open()
      .catch(() => { if (!cancelled) setNotice(text().unreadable) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [reloadToken, store])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => { storeView(typeof localStorage === 'undefined' ? null : localStorage, view) }, [view])

  // Open the time grid where the day is happening (an hour above "now"), and only once the grid exists.
  const scrollToNow = useCallback((smooth = false) => {
    const node = scrollerRef.current
    if (!node || viewRef.current === 'month' || viewRef.current === 'agenda') return
    const days = viewRange(viewRef.current, cursorRef.current).days
    node.scrollTo({ top: initialScrollTop(days, new Date(), HOUR_PX), behavior: smooth ? 'smooth' : 'auto' })
  }, [])
  useEffect(() => { scrollToNow() }, [view, loading, scrollToNow])
  useEffect(() => {
    if (!focusDay) return
    const target = parseDateKey(focusDay.day)
    if (!target) return
    setCursor(startOfDay(target))
    setView('day')
  }, [focusDay])
  const goToday = useCallback(() => {
    todayShown.current = startOfDay(new Date())
    setCursor(todayShown.current)
    window.requestAnimationFrame(() => scrollToNow(true))
  }, [scrollToNow])
  const undoable = undoCount + taskUndoCount
  const undo = useCallback(() => {
    const [events, tasks] = [undoCount > 0, taskUndoCount > 0]
    let from = undoOrder.current.pop()
    while (from && !(from === 'task' ? tasks : events)) from = undoOrder.current.pop()
    if ((from ?? (events ? 'event' : 'task')) === 'task') void taskStore.undo().then(showTasks)
    else void store.undo()
  }, [showTasks, store, taskStore, taskUndoCount, undoCount])

  const range = useMemo(() => viewRange(view, cursor), [cursor, view])
  // The Kanti+ schedule is a read-only layer next to the own calendars; it is never part of `document` and never saved.
  const schoolEvents = useMemo(() => (school.linked ? schoolCalendarEvents(school.snapshot) : []), [school.linked, school.snapshot])
  const viewDocument = useMemo<CalendarDocument>(() => (schoolEvents.length || school.linked
    ? { ...document, calendars: [...document.calendars, { id: SCHOOL_CALENDAR_ID, name: copy.school, color: SCHOOL_COLOR, visible: schoolVisible }], events: [...document.events, ...schoolEvents] }
    : document), [copy.school, document, school.linked, schoolEvents, schoolVisible])
  const occurrences = useMemo(() => (
    searchOccurrences(expandOccurrences(viewDocument, range.start, range.end), query, viewDocument.calendars)
  ), [query, range.end, range.start, viewDocument])
  /** Goes to the nearest match outside the days that are shown, in the same view, and brings its hour into sight. */
  const goToMatch = (forward: boolean) => {
    const match = nextSearchMatch(viewDocument, query, range, forward)
    if (!match) return
    setCursor(startOfDay(match.start))
    if (!match.event.allDay) window.requestAnimationFrame(() => scrollerRef.current?.scrollTo({ top: Math.max(0, (minutesSinceMidnight(match.start) - 60) / 60 * HOUR_PX) }))
  }
  // Asked only while nothing with the typed text is on the shown days.
  const searchingElsewhere = Boolean(query.trim()) && occurrences.length === 0
  const matchElsewhere = useMemo(() => searchingElsewhere && Boolean(nextSearchMatch(viewDocument, query, range, true)), [query, range, searchingElsewhere, viewDocument])
  const miniRange = useMemo(() => viewRange('month', cursor), [cursor])
  const miniOccurrences = useMemo(() => (
    searchOccurrences(expandOccurrences(viewDocument, miniRange.start, miniRange.end), query, viewDocument.calendars)
  ), [miniRange, query, viewDocument])
  const openComposer = useCallback((start: Date, end: Date, allDay = false) => {
    if (damaged) {
      setNotice(copy.unreadable)
      return
    }
    const calendarId = calendarForNewEvent(document.calendars, readLastCalendar(typeof localStorage === 'undefined' ? null : localStorage, folder))
    if (!calendarId) return
    const event = createEvent({ calendarId, title: copy.untitled, start, end, allDay })
    setEditor({ key: null, event, opened: event })
  }, [copy.unreadable, copy.untitled, damaged, document.calendars, folder, setEditor])

  /** The button, the key N and an empty view: the new event is on the day that is shown, not always today. */
  const composeOnShownDay = useCallback(() => {
    const start = newEventStart(sameDay(cursorRef.current, todayShown.current) ? new Date() : cursorRef.current)
    openComposer(start, addMinutes(start, 60))
  }, [openComposer])

  /** The dialog shows the task as the list has it now, not the copy in the calendar. */
  const openTask = async (key: string, event: CalendarEvent) => {
    await taskStore.open().catch(() => undefined)
    const task = taskStore.pending().tasks.find((entry) => homeworkEventId(entry.id) === event.id)
    const shown = task ? eventToEditTask(event, task) : event
    setEditor((current) => current ?? { key, task: true, done: task?.done, event: shown, opened: shown, ownId: crypto.randomUUID() })
  }

  const openOccurrence = (occurrence: CalendarOccurrence) => {
    if (isSchoolEvent(occurrence.event)) { setSchoolCard(occurrence); return }
    const event = occurrence.event.allDay
      ? { ...occurrence.event, start: dateKey(occurrence.start), end: dateKey(addDays(startOfDay(occurrence.end), -1)) }
      : { ...occurrence.event, start: wallKey(occurrence.start), end: wallKey(occurrence.end) }
    if (homeworkTaskId(event.id)) { void openTask(occurrence.key, event); return }
    setEditor({ key: occurrence.key, event, opened: event, ownId: crypto.randomUUID(), recurring: occurrence.event.recurrence !== 'none', scope: 'one' })
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      // The event editor or any other dialog owns the keyboard: n would discard the typed draft, 1-5 and the
      // arrows would change the view behind it, Ctrl+Z would swap the document under it.
      if (editor || window.document.querySelector('[aria-modal="true"], dialog[open]')) return
      const key = keyOf(event).toLowerCase()
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === 'z') {
        if (!undoable) return
        event.preventDefault()
        undo()
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (key === '/') { event.preventDefault(); searchRef.current?.focus(); return }
      if (key === 't') { event.preventDefault(); goToday() }
      else if (key === 'n') { event.preventDefault(); composeOnShownDay() }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); setCursor((current) => shiftCursor(view, current, -1)) }
      else if (event.key === 'ArrowRight') { event.preventDefault(); setCursor((current) => shiftCursor(view, current, 1)) }
      else if (key === '1') setView('day')
      else if (key === '2') setView('three')
      else if (key === '3') setView('week')
      else if (key === '4') setView('month')
      else if (key === '5') setView('agenda')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [composeOnShownDay, editor, goToday, undo, undoable, view])

  /** The day and height a pointer means. Beyond the hours in sight it is their nearest edge: what is dragged stays in sight, and lands where it is drawn. */
  const columnAt = (clientX: number, clientY: number) => {
    const scroller = scrollerRef.current
    const columns = [...(scroller?.querySelectorAll<HTMLElement>('.cal-day-col') ?? [])]
    const column = columns.find((node) => clientX < node.getBoundingClientRect().right) ?? columns.at(-1)
    const day = parseDateKey(column?.dataset.day ?? '')
    if (!scroller || !column || !day) return null
    const top = scroller.getBoundingClientRect().top + scroller.clientTop
    return { column, day, y: Math.min(top + scroller.clientHeight, Math.max(top, clientY)) }
  }

  useEffect(() => {
    // The click that ends a drag opens nothing. It often goes to nobody (the event is drawn anew), so the next press starts afresh.
    const press = () => { suppressClick.current = false }
    const move = (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      if (drag.touch && !drag.armed) return
      const hit = columnAt(event.clientX, event.clientY)
      if (!hit) return
      const { column, day, y } = hit
      const minutes = minutesFromPointer(column, y)
      if (drag.kind === 'create') {
        if (Math.abs(minutes - drag.origin) >= SNAP) drag.moved = true
        const startMin = Math.min(drag.origin, minutes)
        const endMin = Math.max(drag.origin + SNAP, Math.min(24 * 60, minutes + SNAP))
        drag.day = day
        drag.start = atMinutes(day, startMin)
        drag.end = atMinutes(day, endMin)
        setDraftSpan({ day, start: drag.start, end: drag.end })
        return
      }
      if (drag.kind === 'move') {
        if (Math.abs(minutes - drag.origin) < SNAP && sameDay(day, drag.day)) return
        drag.moved = true
        const duration = wallMinutesBetween(drag.start, drag.end)
        drag.day = day
        drag.start = atMinutes(day, Math.min(24 * 60 - SNAP, Math.max(0, minutes - (drag.grab ?? 0))))
        drag.end = addWallMinutes(drag.start, duration)
        setDraftSpan({ day, start: drag.start, end: drag.end })
        return
      }
      // An end may be midnight, a start may not.
      const from = sameDay(drag.start, drag.day) ? minutesSinceMidnight(drag.start) : 0
      const end = atMinutes(drag.day, Math.max(from + SNAP, minutesFromPointer(column, y, 24 * 60)))
      if (end.getTime() !== drag.end.getTime()) drag.moved = true
      drag.end = end
      setDraftSpan({ day: drag.day, start: drag.start, end: drag.end })
    }
    const up = (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      window.clearTimeout(drag.armTimer)
      dragRef.current = null
      setDraftSpan(null)
      if (drag.touch && !drag.armed && drag.kind !== 'create') return
      if (drag.moved) suppressClick.current = true
      if (drag.kind === 'create') {
        const end = drag.end.getTime() <= drag.start.getTime() ? addMinutes(drag.start, 30) : drag.end
        openComposer(drag.start, end)
        return
      }
      if (!drag.moved || !drag.key) return
      const base = pendingDocument.current
      const dragged = base.events.find((item) => item.id === drag.key?.split('@')[0])
      if (dragged && homeworkTaskId(dragged.id)) {
        void changeTask(dragged, { ...dragged, allDay: false, start: wallKey(drag.start), end: wallKey(drag.end) })
        return
      }
      const recurring = base.events.find((item) => item.id === drag.key?.split('@')[0])?.recurrence !== 'none'
      // Default: only this occurrence. Holding Alt on release (or the "whole series" button that follows) moves the series.
      const scope: OccurrenceScope = event.altKey ? 'series' : 'one'
      const apply = (value: OccurrenceScope, from: CalendarDocument) => (
        drag.kind === 'move' ? moveOccurrence(from, drag.key!, drag.start, value) : resizeOccurrence(from, drag.key!, drag.end, value)
      )
      void persist(apply(scope, base))
      if (recurring && scope === 'one' && pendingDocument.current !== base) {
        const result = pendingDocument.current
        const offer = { result, redo: () => persist(apply('series', base)) }
        setSeriesOffer(offer)
        window.clearTimeout(offerTimer.current)
        offerTimer.current = window.setTimeout(() => setSeriesOffer((current) => current === offer ? null : current), 9000)
      }
    }
    const cancel = (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      window.clearTimeout(drag.armTimer)
      dragRef.current = null
      setDraftSpan(null)
    }
    // Once an event is picked up by a finger the day must not scroll under it.
    const holdScroll = (event: TouchEvent) => {
      if (dragRef.current?.touch && dragRef.current.armed && event.cancelable) event.preventDefault()
    }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('touchmove', holdScroll, { passive: false })
    return () => {
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('touchmove', holdScroll)
    }
  }, [changeTask, document, openComposer, persist])

  useEffect(() => {
    const root = calRef.current
    if (!root) return undefined
    return bindHandGestures(root, {
      onSwipe: (direction) => {
        if (direction === 'left') setCursor((current) => shiftCursor(viewRef.current, current, 1))
        if (direction === 'right') setCursor((current) => shiftCursor(viewRef.current, current, -1))
        dragRef.current = null
        setDraftSpan(null)
      },
    })
  }, [])

  const onGridPointerDown = (day: Date, event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('.cal-event, .cal-resize')) return
    const startMin = minutesFromPointer(event.currentTarget, event.clientY)
    const start = atMinutes(day, startMin)
    dragRef.current = { kind: 'create', pointerId: event.pointerId, day, origin: startMin, start, end: addMinutes(start, 30), moved: false }
    setDraftSpan({ day, start, end: addMinutes(start, 30) })
  }

  const armTouch = (event: React.PointerEvent) => {
    const drag = dragRef.current
    if (!drag || event.pointerType !== 'touch') return
    drag.touch = true
    drag.armTimer = window.setTimeout(() => { drag.armed = true }, 300)
  }

  const onEventPointerDown = (occurrence: CalendarOccurrence, day: Date, event: React.PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    if (event.button !== 0 || isSchoolEvent(occurrence.event)) return
    // Taking hold in the middle of an event keeps that spot under the pointer instead of snapping the top edge to it.
    const column = event.currentTarget.closest<HTMLElement>('.cal-day-col')
    const topMinutes = sameDay(occurrence.start, day) ? minutesSinceMidnight(occurrence.start) : 0
    const held = column ? minutesFromPointer(column, event.clientY) : topMinutes
    dragRef.current = {
      kind: 'move',
      pointerId: event.pointerId,
      key: occurrence.key,
      day,
      origin: held,
      grab: sameDay(occurrence.start, day) ? held - topMinutes : 0,
      start: occurrence.start,
      end: occurrence.end,
      moved: false,
    }
    armTouch(event)
  }

  const onResizePointerDown = (occurrence: CalendarOccurrence, day: Date, event: React.PointerEvent<HTMLSpanElement>) => {
    event.stopPropagation()
    if (event.button !== 0) return
    const slice = sliceOnDay(occurrence, day) ?? occurrence
    dragRef.current = {
      kind: 'resize',
      pointerId: event.pointerId,
      key: occurrence.key,
      day,
      origin: minutesSinceMidnight(slice.end),
      start: occurrence.start,
      end: occurrence.end,
      moved: false,
    }
    armTouch(event)
  }

  /** Closes the dialog at once; when the save fails it is back with everything that was typed. */
  const closeWhile = (saving: Promise<boolean>) => {
    const typed = editor
    setEditor(null)
    void saving.catch(() => { setNotice(text().saveFailed); return false }).then((saved) => { if (!saved && typed) setUnsaved((list) => [...list, { ...typed, failed: true }]) })
  }

  const saveEditor = (scope: OccurrenceScope = editor?.scope ?? 'one') => {
    if (!editor) return
    if (editor.key && editor.opened && editor.recurring && ruleChangeNeedsSeries(editor.opened, editor.event, scope)) {
      setEditor({ ...editor, askRule: true })
      return
    }
    if (editor.task && editor.opened) {
      if (sameTyped(editor.opened, editor.event)) setEditor(null)
      else closeWhile(changeTask(editor.opened, editor.event, editor.ownId))
      return
    }
    // Only the fields the user changed go over the event as it is now: it may have been synced meanwhile.
    const latest = editor.key ? pendingDocument.current.events.find((event) => event.id === editor.event.id) : undefined
    const edited = editor.opened ? rebaseEditedEvent(editor.opened, editor.event, latest, editor.recurring) : editor.event
    const title = edited.title.trim() || copy.untitled
    const isNew = !editor.key
    closeWhile(persist(saveOccurrenceEdit(pendingDocument.current, editor.key, { ...edited, title }, scope, editor.ownId)).then((saved) => {
      if (saved && isNew) storeLastCalendar(typeof localStorage === 'undefined' ? null : localStorage, folder, edited.calendarId)
      return saved
    }))
  }

  /** Ticks the open task, or takes that back. What was typed is saved with it, as one step. */
  const toggleTask = () => {
    if (editor?.task && editor.opened) closeWhile(changeTask(editor.opened, editor.event, editor.ownId, !editor.done))
  }

  const patchEditor = (patch: Partial<CalendarEvent>) => {
    setEditor((current) => current ? { ...current, askRule: false, event: { ...current.event, ...patch } } : current)
  }

  const heading = view === 'month'
    ? monthLabel(cursor)
    : view === 'day'
      ? dayLabel(cursor, 'long')
      : `${dayLabel(range.days[0])} – ${dayLabel(range.days[range.days.length - 1])}`

  return (
    <section ref={calRef} className="cal" data-hand-gesture-root="" aria-label={copy.aria}>
      <aside className="cal-side">
        <div className="cal-side-head">
          <strong>{copy.title}</strong>
          <button type="button" className="cal-icon" aria-label={copy.close} onClick={onClose}><X size={16} /></button>
        </div>
        <div className="cal-mini" aria-label={monthLabel(cursor)}>
          <div className="cal-mini-nav">
            <button type="button" className="cal-icon" aria-label={copy.previous} onClick={() => setCursor((current) => shiftCursor('month', current, -1))}><ChevronLeft size={14} /></button>
            <span>{monthLabel(cursor)}</span>
            <button type="button" className="cal-icon" aria-label={copy.next} onClick={() => setCursor((current) => shiftCursor('month', current, 1))}><ChevronRight size={14} /></button>
          </div>
          <div className="cal-mini-week">{mondayFirstWeekdays().map((day) => <span key={day}>{day.replace(/\.$/u, '')}</span>)}</div>
          <div className="cal-mini-grid">
            {miniRange.days.map((day) => {
              const marked = miniOccurrences.some((item) => occurrenceOnDay(item, day))
              return (
                <button
                  key={dateKey(day)}
                  type="button"
                  className={`${day.getMonth() === cursor.getMonth() ? '' : 'is-out'} ${sameDay(day, cursor) ? 'is-selected' : ''} ${sameDay(day, now) ? 'is-today' : ''}`}
                  onClick={() => setCursor(startOfDay(day))}
                >
                  {day.getDate()}
                  {marked && <i />}
                </button>
              )
            })}
          </div>
        </div>
        <div className="cal-list">
          <span className="cal-kicker">{copy.calendars}</span>
          {document.calendars.map((calendar) => (
            <label key={calendar.id} className="cal-row">
              <input
                type="checkbox"
                checked={calendar.visible}
                aria-label={calendar.visible ? copy.hide : copy.show}
                onChange={() => void persist({
                  ...pendingDocument.current,
                  calendars: pendingDocument.current.calendars.map((item) => item.id === calendar.id ? { ...item, visible: !item.visible } : item),
                })}
              />
              <i style={{ background: calendar.color }} />
              <input
                aria-label={copy.rename}
                value={shownCalendarName(calendar)}
                onChange={(event) => setDocument({
                  ...pendingDocument.current,
                  calendars: pendingDocument.current.calendars.map((item) => item.id === calendar.id ? { ...item, name: event.target.value } : item),
                })}
                onBlur={(event) => {
                  if (windowIsInactive()) return
                  const name = event.target.value.trim()
                  // Leaving an untouched field must not store the default name in another language.
                  if (calendar.name === committedDocument.current.calendars.find((item) => item.id === calendar.id)?.name) return
                  if (!name) {
                    const restored = committedDocument.current.calendars.find((item) => item.id === calendar.id)?.name ?? ''
                    if (!restored) return
                    setDocument({
                      ...pendingDocument.current,
                      calendars: pendingDocument.current.calendars.map((item) => item.id === calendar.id ? { ...item, name: restored } : item),
                    })
                    return
                  }
                  void persist({
                    ...pendingDocument.current,
                    calendars: pendingDocument.current.calendars.map((item) => item.id === calendar.id ? { ...item, name } : item),
                  })
                }}
              />
              {document.calendars.length > 1 && (
                <button
                  type="button"
                  className="cal-icon"
                  aria-label={copy.removeCalendar}
                  onClick={() => void persist({
                    ...pendingDocument.current,
                    calendars: pendingDocument.current.calendars.filter((item) => item.id !== calendar.id),
                    events: pendingDocument.current.events.filter((item) => item.calendarId !== calendar.id),
                  })}
                >
                  <Trash2 size={12} />
                </button>
              )}
            </label>
          ))}
          {school.linked && (
            <label className="cal-row cal-row-school">
              <input type="checkbox" checked={schoolVisible} aria-label={schoolVisible ? copy.hide : copy.show} onChange={() => { const next = !schoolVisible; setSchoolVisible(next); try { localStorage.setItem('fanotes.calendar.school', next ? 'on' : 'off') } catch { /* private mode */ } }} />
              <i style={{ background: SCHOOL_COLOR }} />
              <span>{copy.school}</span>
              <button type="button" className="cal-icon" aria-label={copy.refreshSchool} title={copy.refreshSchool} onClick={(event) => { event.preventDefault(); window.dispatchEvent(new Event('fanotes:school-refresh')) }}><RefreshCw size={12} /></button>
            </label>
          )}
          <form onSubmit={(event) => { event.preventDefault(); if (!calendarName.trim()) return; void persist(createCalendar(pendingDocument.current, calendarName)); setCalendarName('') }}>
            <input value={calendarName} onChange={(event) => setCalendarName(event.target.value)} placeholder={copy.newCalendar} aria-label={copy.newCalendar} />
            <button type="submit" className="cal-icon" aria-label={copy.addCalendar}><Plus size={14} /></button>
          </form>
        </div>
        <button type="button" className="cal-file" onClick={() => onOpenNote?.(CALENDAR_NOTE_PATH)}>{copy.openFile}</button>
      </aside>
      <div className="cal-main">
        <header className="cal-toolbar">
          <button type="button" className="cal-today" onClick={goToday}>{copy.today}</button>
          <button type="button" className="cal-icon" aria-label={copy.previous} onClick={() => setCursor((current) => shiftCursor(view, current, -1))}><ChevronLeft size={16} /></button>
          <button type="button" className="cal-icon" aria-label={copy.next} onClick={() => setCursor((current) => shiftCursor(view, current, 1))}><ChevronRight size={16} /></button>
          <h2>{heading}{view === 'week' && <small>{copy.week} {isoWeek(range.days[0])}</small>}</h2>
          <label className="cal-search">
            <Search size={14} />
            <input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setQuery(''); event.currentTarget.blur() } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); goToMatch(!event.shiftKey) } }} placeholder={copy.search} aria-label={copy.search} title={copy.searchHint} />
          </label>
          <div className="cal-views" role="tablist" aria-label={copy.title}>
            {CALENDAR_VIEWS.map((id) => (
              <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? 'is-active' : ''} onClick={() => setView(id)}>{copy.views[id]}</button>
            ))}
          </div>
          <div className="cal-actions">
          <button type="button" className="cal-primary" aria-label={copy.newEvent} title={copy.newEvent} onClick={composeOnShownDay}><Plus size={14} /><span>{copy.newEvent}</span></button>
          <button type="button" className="cal-icon" aria-label={copy.exportIcs} title={copy.exportIcs} onClick={() => {
            const ics = exportIcs(document)
            const blob = new Blob([ics], { type: 'text/calendar' })
            const url = URL.createObjectURL(blob)
            const link = window.document.createElement('a')
            link.href = url
            link.download = 'fanotes.ics'
            link.click()
            URL.revokeObjectURL(url)
          }}><Download size={14} /></button>
          <label className="cal-icon" title={copy.importIcs}><Upload size={14} /><span className="cal-sr">{copy.importIcs}</span><input type="file" accept=".ics,text/calendar" hidden onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (!file) return
            const calendarId = document.calendars[0]?.id
            if (!calendarId) return
            void file.text().then((text) => {
              const result = applyIcsImport(pendingDocument.current, text, calendarId)
              if (result.added === 0 && result.updated === 0 && result.removed === 0) {
                setNotice(copy.importEmpty)
                return
              }
              void persist(result.document)
            }).catch(() => setNotice(copy.importFailed))
          }} /></label>
          </div>
        </header>
        {reminders[0] && <p className="cal-error" role="status">{formatReminder(reminders[0], getUiSourceLanguage())} {formatMoreReminders(reminders.length - 1, getUiSourceLanguage())} <button type="button" onClick={() => setDismissedReminders((current) => [...current, reminders[0].key])}>{copy.close}</button></p>}
        {error && <p className="cal-error" role="alert">{error}</p>}
        {damaged && <ManagedNoteRestore format={CALENDAR_FORMAT} count={(saved) => saved.events.length} onRestore={store.restore} />}
        {seriesOffer && pendingDocument.current === seriesOffer.result && (
          <p className="cal-error" role="status">{copy.movedOne} <button type="button" className="cal-series-offer" onClick={() => { const offer = seriesOffer; setSeriesOffer(null); void offer.redo() }}>{copy.scopeSeries}</button></p>
        )}
        {loading ? (
          <div className="cal-loading"><LoaderCircle className="spin" size={18} /></div>
        ) : view === 'month' ? (
          <MonthGrid copy={copy} cursor={cursor} days={range.days} now={now} occurrences={occurrences} calendars={viewDocument.calendars} onOpen={openOccurrence} onSelectDay={(day) => { setCursor(day); setView('day') }} onCreate={(day) => openComposer(day, addDays(day, 1), true)} />
        ) : view === 'agenda' ? (
          <Agenda copy={copy} days={range.days} occurrences={occurrences} calendars={viewDocument.calendars} onOpen={openOccurrence} />
        ) : (
          <div className="cal-grid">
            <div className="cal-dayheads" style={{ gridTemplateColumns: `64px repeat(${range.days.length}, minmax(0, 1fr))` }}>
              <span />
              {range.days.map((day) => (
                <button key={dateKey(day)} type="button" className={sameDay(day, now) ? 'is-today' : ''} onClick={() => setCursor(day)}>
                  <small>{uiWeekdays()[day.getDay()]}</small>
                  <b>{day.getDate()}</b>
                </button>
              ))}
            </div>
            <div className="cal-allday" style={{ gridTemplateColumns: `64px repeat(${range.days.length}, minmax(0, 1fr))` }}>
              <span>{copy.allDay}</span>
              {range.days.map((day) => (
                <div key={dateKey(day)}>
                  {occurrences.filter((item) => item.event.allDay && occurrenceOnDay(item, day)).map((item) => {
                    const calendar = calendarById(viewDocument, item.event.calendarId)
                    return (
                      <button key={item.key} type="button" data-i18n-ignore="" className={`cal-chip${schoolClasses(item.event)}`} style={chipStyle(eventColor(item.event, calendar?.color))} onClick={() => openOccurrence(item)}>{item.event.title}</button>
                    )
                  })}
                  <button type="button" className="cal-allday-add" aria-label={copy.newEvent} onClick={() => openComposer(day, addDays(day, 1), true)}><Plus size={12} /></button>
                </div>
              ))}
            </div>
            <div className="cal-scroll" ref={scrollerRef} tabIndex={0} role="region" aria-label="Kalenderansicht">
              <div className="cal-hours" style={{ gridTemplateColumns: `64px repeat(${range.days.length}, minmax(0, 1fr))` }}>
                <div className="cal-hour-labels">
                  {Array.from({ length: 24 }, (_, hour) => <span key={hour} style={{ top: hour * HOUR_PX }}>{padTime(hour)}</span>)}
                </div>
                {range.days.map((day) => {
                  const slices = layoutDayColumns(occurrences
                    .filter((item) => !item.event.allDay && occurrenceOnDay(item, day))
                    .map((item) => sliceOnDay(item, day))
                    .filter((item): item is CalendarOccurrence => Boolean(item)))
                  const showNow = sameDay(day, now)
                  return (
                    <div
                      key={dateKey(day)}
                      className="cal-day-col"
                      data-day={dateKey(day)}
                      onPointerDown={(event) => onGridPointerDown(day, event)}
                    >
                      {Array.from({ length: 24 }, (_, hour) => <div key={hour} className="cal-hour-line" style={{ top: hour * HOUR_PX }} />)}
                      {showNow && <div className="cal-now" style={{ top: (minutesSinceMidnight(now) / 60) * HOUR_PX }} />}
                      {draftSpan && sameDay(draftSpan.day, day) && (
                        <div className="cal-draft" style={blockStyle(draftSpan.start, draftSpan.end)} />
                      )}
                      {slices.map((slice) => {
                        const calendar = calendarById(viewDocument, slice.event.calendarId)
                        return (
                          <button
                            key={slice.key}
                            type="button"
                            className={`cal-event${slice.end.getTime() - slice.start.getTime() < 30 * 60_000 ? ' is-short' : ''}${schoolClasses(slice.event)}`}
                          data-i18n-ignore-attrs="title"
                            title={`${slice.event.title}\n${timeLabel(slice.start)} – ${timeLabel(slice.end)}${slice.event.location ? `\n${slice.event.location}` : ''}`}
                            style={{ ...blockStyle(slice.start, slice.end), background: tint(eventColor(slice.event, calendar?.color) ?? '#7f6df2' /* theme-ok */), borderColor: eventColor(slice.event, calendar?.color), left: `calc(${(slice.column / slice.columns) * 100}% + 2px)`, width: `calc(${100 / slice.columns}% - 4px)` }}
                            onPointerDown={(event) => onEventPointerDown(slice, day, event)}
                            onClick={(event) => { if (event.detail > 0 && suppressClick.current) { suppressClick.current = false; return } openOccurrence(slice) }}
                          >
                            <b data-i18n-ignore="">{slice.event.title}</b>
                            {isSchoolEvent(slice.event)
                              ? <small className="cal-school-line"><span data-i18n-ignore="">{slice.event.location}</span><SchoolBadge copy={copy} event={slice.event} /></small>
                              : <small>{timeLabel(slice.start)} – {timeLabel(slice.end)}</small>}
                            {!isSchoolEvent(slice.event) && !homeworkTaskId(slice.event.id) && <span className="cal-resize" onPointerDown={(event) => onResizePointerDown(slice, day, event)} />}
                          </button>
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        )}
        {!loading && searchingElsewhere && <p className="cal-empty">{matchElsewhere ? copy.noMatchHere : copy.noMatch}{matchElsewhere && <button type="button" className="cal-empty-action" onClick={() => goToMatch(true)}>{copy.nextMatch}</button>}</p>}
        {!loading && !searchingElsewhere && occurrences.length === 0 && view !== 'month' && <p className="cal-empty">{copy.empty} {view !== 'agenda' && copy.emptyHint} <button type="button" className="cal-empty-action" onClick={composeOnShownDay}>{copy.newEvent}</button></p>}
        <p className="cal-status">{saving ? copy.saving : copy.saved}{undoable > 0 && <button type="button" className="cal-undo" title={copy.undoHint} onClick={undo}><Undo2 size={12} />{copy.undo}</button>}</p>
      </div>
      {schoolCard && <SchoolCard copy={copy} occurrence={schoolCard} onClose={() => setSchoolCard(null)} onOpenLesson={onOpenLesson} onOpenExam={onOpenExam} />}
      {editor && (
        <Editor
          copy={copy}
          state={editor}
          problem={editor.failed ? error ?? copy.saveFailed : null}
          calendars={document.calendars}
          onScope={(scope) => setEditor((current) => current ? { ...current, scope, askRule: false } : current)}
          onRule={(change) => { if (change) saveEditor('series'); else setEditor((current) => current ? { ...current, askRule: false } : current) }}
          onChange={patchEditor}
          onClose={() => setEditor(null)}
          onSave={saveEditor}
          onToggleTask={toggleTask}
          onDuplicate={() => { if (editor.key) { void persist(duplicateEvent(pendingDocument.current, editor.event.id)); setEditor(null) } }}
          onDeleteOne={() => { if (editor.task) { closeWhile(changeTask(editor.opened ?? editor.event, null)); return } if (editor.key) void persist(skipOccurrence(pendingDocument.current, editor.key)); else setEditor(null); setEditor(null) }}
          onDeleteSeries={() => { void persist(deleteEvent(pendingDocument.current, editor.event.id)); setEditor(null) }}
          onOpenNote={editor.event.notePath ? () => onOpenNote?.(editor.event.notePath) : undefined}
        />
      )}
    </section>
  )
}

const padTime = (hour: number) => `${String(hour).padStart(2, '0')}:00`

const blockStyle = (start: Date, end: Date): React.CSSProperties => {
  const top = (minutesSinceMidnight(start) / 60) * HOUR_PX
  const height = Math.max(18, ((end.getTime() - start.getTime()) / 3_600_000) * HOUR_PX)
  return { top, height }
}

const inkOn = (hex: string) => {
  const raw = hex.replace('#', '')
  const value = raw.length === 3 ? raw.split('').map((part) => `${part}${part}`).join('') : raw.slice(0, 6)
  const num = Number.parseInt(value, 16)
  if (!Number.isFinite(num) || value.length < 6) return '#ffffff'
  const channels = [16, 8, 0].map((shift) => {
    const channel = ((num >> shift) & 255) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
  return luminance > 0.42 ? '#191919' : '#ffffff'
}

const chipStyle = (hex?: string): CSSProperties => {
  const background = hex && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex) ? hex : '#2a6f97'
  return { background, color: inkOn(background) }
}

const tint = (hex: string) => {
  const value = hex.replace('#', '')
  const num = Number.parseInt(value, 16)
  const r = (num >> 16) & 255
  const g = (num >> 8) & 255
  const b = num & 255
  return `rgba(${r}, ${g}, ${b}, .22)`
}

/** Extra classes for a Kanti+ event: `is-school`, its kind and its state (cancelled, substituted, ...). */
const schoolClasses = (event: CalendarEvent) => {
  const info = schoolInfo(event)
  return info ? ` is-school is-${info.kind}${info.state ? ` is-${info.state}` : ''}` : ''
}
const eventColor = (event: CalendarEvent, calendarColor?: string) => (schoolInfo(event)?.kind === 'exam' ? SCHOOL_EXAM_COLOR : calendarColor)
const stateLabel = (copy: Copy, state: string) => (
  state === 'cancelled' ? copy.cancelled : state === 'substituted' ? copy.substituted : state === 'moved' ? copy.moved : state === 'added' ? copy.added : state === 'changed' ? copy.changed : ''
)

function MonthGrid({
  copy, cursor, days, now, occurrences, calendars, onOpen, onSelectDay, onCreate,
}: {
  copy: Copy
  cursor: Date
  days: Date[]
  now: Date
  occurrences: CalendarOccurrence[]
  calendars: CalendarDocument['calendars']
  onOpen: (occurrence: CalendarOccurrence) => void
  onSelectDay: (day: Date) => void
  onCreate: (day: Date) => void
}) {
  return (
    <div className="cal-month">
      <div className="cal-month-week">{mondayFirstWeekdays().map((day) => <span key={day}>{day}</span>)}</div>
      <div className="cal-month-grid">
        {days.map((day) => {
          const items = occurrences.filter((item) => occurrenceOnDay(item, day))
          return (
            <div key={dateKey(day)} className={`cal-month-cell ${day.getMonth() === cursor.getMonth() ? '' : 'is-out'} ${sameDay(day, now) ? 'is-today' : ''}`} title={copy.doubleClickHint} onDoubleClick={(event) => { if (!(event.target as HTMLElement).closest('button')) onCreate(startOfDay(day)) }}>
              <button type="button" onClick={() => onSelectDay(startOfDay(day))}>{day.getDate()}</button>
              {items.slice(0, 3).map((item) => {
                const calendar = calendarById({ version: 1, calendars, events: [] }, item.event.calendarId)
                return <button key={item.key} type="button" data-i18n-ignore="" className={`cal-chip${schoolClasses(item.event)}`} style={chipStyle(eventColor(item.event, calendar?.color))} onClick={() => onOpen(item)}>{item.event.allDay ? item.event.title : `${timeLabel(item.start)} ${item.event.title}`}</button>
              })}
              {items.length > 3 && <button type="button" className="cal-more" onClick={() => onSelectDay(startOfDay(day))}>+{items.length - 3} {copy.more}</button>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Agenda({
  copy, days, occurrences, calendars, onOpen,
}: {
  copy: Copy
  days: Date[]
  occurrences: CalendarOccurrence[]
  calendars: CalendarDocument['calendars']
  onOpen: (occurrence: CalendarOccurrence) => void
}) {
  // Under the day it starts; what began earlier and still runs is under the first day.
  const groups = days
    .map((day, index) => ({ day, items: occurrences.filter((item) => occurrenceOnDay(item, day) && (index === 0 || dateKey(item.start) === dateKey(day))) }))
    .filter((group) => group.items.length)
  if (!groups.length) return null
  return (
    <div className="cal-agenda">
      {groups.map((group) => (
        <section key={dateKey(group.day)}>
          <header>
            <b>{dayLabel(group.day, 'long')}</b>
          </header>
          {group.items.map((item) => {
            const calendar = calendarById({ version: 1, calendars, events: [] }, item.event.calendarId)
            return (
              <button key={item.key} type="button" className={`cal-agenda-item${schoolClasses(item.event)}`} onClick={() => onOpen(item)}>
                <i style={{ background: eventColor(item.event, calendar?.color) }} />
                <span>{item.event.allDay ? copy.allDay : `${timeLabel(item.start)} – ${timeLabel(item.end)}`}</span>
                <strong data-i18n-ignore="">{item.event.title}</strong>
                {isSchoolEvent(item.event) && <SchoolBadge copy={copy} event={item.event} />}
                {item.event.location && <em data-i18n-ignore=""><MapPin size={12} />{item.event.location}</em>}
              </button>
            )
          })}
        </section>
      ))}
    </div>
  )
}

function Editor({
  copy, state, problem, calendars, onChange, onClose, onSave, onToggleTask, onDuplicate, onDeleteOne, onDeleteSeries, onOpenNote, onScope, onRule,
}: {
  copy: Copy
  state: EditorState
  /** Why the last save did not work. */
  problem: string | null
  calendars: CalendarDocument['calendars']
  onChange: (patch: Partial<CalendarEvent>) => void
  onClose: () => void
  onSave: () => void
  onToggleTask: () => void
  onDuplicate: () => void
  onDeleteOne: () => void
  onDeleteSeries: () => void
  onOpenNote?: () => void
  onScope: (scope: OccurrenceScope) => void
  /** The answer to `askRule`: change the whole series, or go on editing. */
  onRule: (change: boolean) => void
}) {
  const event = state.event
  const formRef = useRef<HTMLFormElement>(null)
  const changed = Boolean(state.opened) && !sameTyped(state.opened, event)
  const closeUntouched = () => { if (!changed) onClose() }
  useModalFocus(formRef)
  const escape = useRef(closeUntouched)
  escape.current = closeUntouched
  // Before the app's own Escape, which closes the calendar: a click on a label leaves the focus outside the form.
  useEffect(() => {
    const onKey = (key: KeyboardEvent) => {
      if (key.key !== 'Escape') return
      key.preventDefault()
      key.stopImmediatePropagation()
      escape.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  const startDate = event.start.slice(0, 10)
  const endDate = event.end.slice(0, 10)
  const startTime = event.allDay ? '09:00' : event.start.slice(11, 16)
  const endTime = event.allDay ? '10:00' : event.end.slice(11, 16)
  const setWhen = (allDay: boolean, startDay: string, endDay: string, from: string, to: string) => {
    if (allDay) {
      const start = parseDateKey(startDay) ?? new Date()
      const end = parseDateKey(endDay) ?? start
      onChange({ allDay: true, start: dateKey(start), end: dateKey(end < start ? start : end) })
      return
    }
    const start = parseWall(`${startDay}T${from}`) ?? new Date()
    const end = parseWall(`${endDay}T${to}`) ?? addMinutes(start, 30)
    onChange({
      allDay: false,
      start: wallKey(start),
      end: wallKey(end.getTime() <= start.getTime() ? addMinutes(start, 30) : end),
    })
  }
  // Moving the start (date or time) carries the end along, so a 90 minute lesson stays 90 minutes.
  const moveStart = (day: string, time: string) => {
    if (!parseDateKey(day) || (!event.allDay && !/^\d{2}:\d{2}$/.test(time))) return
    const moved = withStartChange(event, event.allDay ? day : `${day}T${time}`)
    onChange({ start: moved.start, end: moved.end })
  }
  return (
    <div className="cal-editor-backdrop" onPointerDown={closeUntouched}>
      <form
        ref={formRef}
        className="cal-editor"
        role="dialog"
        aria-modal="true"
        aria-label={copy.newEvent}
        onPointerDown={(event) => event.stopPropagation()}
        onSubmit={(event) => { event.preventDefault(); onSave() }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onSave() }
        }}
      >
        <input className="cal-editor-title" value={event.title} onChange={(input) => onChange({ title: input.target.value })} aria-label={copy.newEvent} autoFocus onFocus={(input) => input.currentTarget.select()} />
        {!state.task && <label>{copy.calendar}
          <select value={event.calendarId} onChange={(input) => onChange({ calendarId: input.target.value })}>
            {calendars.map((calendar) => <option key={calendar.id} value={calendar.id} data-i18n-ignore="">{shownCalendarName(calendar)}</option>)}
          </select>
        </label>}
        <label className="cal-check"><input type="checkbox" checked={event.allDay} onChange={(input) => setWhen(input.target.checked, startDate, endDate, startTime, endTime)} />{copy.allDay}</label>
        <div className="cal-when">
          <label>{copy.start}<input type="date" value={startDate} onChange={(input) => moveStart(input.target.value, startTime)} /></label>
          {!event.allDay && <input aria-label={copy.start} type="time" value={startTime} onChange={(input) => moveStart(startDate, input.target.value)} />}
          {!state.task && <><label>{copy.end}<input type="date" value={endDate} onChange={(input) => setWhen(event.allDay, startDate, input.target.value, startTime, endTime)} /></label>
          {!event.allDay && <input aria-label={copy.end} type="time" value={endTime} onChange={(input) => setWhen(false, startDate, endDate, startTime, input.target.value)} />}</>}
        </div>
        {!state.task && <><label>{copy.repeat}
          <select value={event.recurrence} onChange={(input) => onChange({ recurrence: input.target.value as RecurrenceFreq })}>
            {(Object.keys(copy.repeats) as RecurrenceFreq[]).map((id) => <option key={id} value={id}>{copy.repeats[id]}</option>)}
          </select>
        </label>
        {event.recurrence !== 'none' && (
          <label>{copy.until}<input type="date" value={event.recurrenceUntil ?? ''} onChange={(input) => onChange({ recurrenceUntil: input.target.value || null })} /></label>
        )}
        <label>{copy.location}<input value={event.location} onChange={(input) => onChange({ location: input.target.value })} /></label></>}
        <label>{copy.notes}<textarea value={event.notes} onChange={(input) => onChange({ notes: input.target.value })} rows={3} /></label>
        {!state.task && <label>{copy.note}<input value={event.notePath} onChange={(input) => onChange({ notePath: input.target.value })} placeholder="Schule/Mathe.md" /></label>}
        {state.key && state.recurring && (
          <fieldset className="cal-scope">
            <legend>{copy.scopeLabel}</legend>
            {(['one', 'series'] as const).map((value) => (
              <label key={value}>
                <input type="radio" name="cal-scope" checked={(state.scope ?? 'one') === value} onChange={() => onScope(value)} />
                {value === 'one' ? copy.scopeOne : copy.scopeSeries}
              </label>
            ))}
          </fieldset>
        )}
        {state.askRule && (
          <div className="cal-rule-choice" role="alert">
            <p>{copy.ruleNeedsSeries}</p>
            <button type="button" autoFocus onClick={() => onRule(false)}>{copy.ruleBack}</button>
            <button type="button" onClick={() => onRule(true)}>{copy.ruleToSeries}</button>
          </div>
        )}
        {problem && <p className="cal-error" role="alert">{problem}</p>}
        <div className="cal-editor-actions">
          {state.done !== undefined && <button type="button" title={state.done ? copy.taskReopenHint : copy.taskDoneHint} onClick={onToggleTask}>{state.done ? <Circle size={13} /> : <CheckCircle2 size={13} />}{state.done ? copy.taskReopen : copy.taskDone}</button>}
          {/* Copies the saved event: what was typed goes first, by saving or cancelling. */}
          {state.key && <button type="button" disabled={changed} onClick={onDuplicate}><Copy size={13} />{copy.duplicate}</button>}
          {onOpenNote && <button type="button" onClick={onOpenNote}><CalendarDays size={13} />{copy.openNote}</button>}
          {state.key && <button type="button" className="is-danger" onClick={onDeleteOne}><Trash2 size={13} />{state.recurring ? copy.deleteOne : copy.deleteEvent}</button>}
          {state.key && event.recurrence !== 'none' && <button type="button" className="is-danger" onClick={onDeleteSeries}>{copy.deleteSeries}</button>}
          <div className="cal-editor-main">
            <button type="button" onClick={onClose}>{copy.cancel}</button>
            <button type="submit" className="cal-primary">{copy.save}</button>
          </div>
        </div>
      </form>
    </div>
  )
}

/** The small label of a Kanti+ event: exam, or its state (cancelled, substitute, moved). Nothing for a plain lesson. */
function SchoolBadge({ copy, event }: { copy: Copy, event: CalendarEvent }) {
  const info = schoolInfo(event)
  if (!info) return null
  const label = info.state ? stateLabel(copy, info.state) : info.kind === 'exam' ? copy.exam : ''
  return label ? <span className="cal-badge">{label}</span> : null
}

/** What a Kanti+ lesson, exam or school event shows when clicked. Read-only; lessons link to the subject's note. */
function SchoolCard({ copy, occurrence, onClose, onOpenLesson, onOpenExam }: { copy: Copy, occurrence: CalendarOccurrence, onClose: () => void, onOpenLesson?: (subject: string, when: string, courseId?: string) => void | Promise<unknown>, onOpenExam?: CalendarViewProps['onOpenExam'] }) {
  const info = schoolInfo(occurrence.event)
  if (!info) return null
  const label = info.state ? stateLabel(copy, info.state) : ''
  const kind = info.kind === 'exam' ? copy.exam : info.kind === 'lesson' ? copy.lesson : copy.schoolEvent
  const color = info.kind === 'exam' ? SCHOOL_EXAM_COLOR : SCHOOL_COLOR
  return (
    <div className="cal-editor-backdrop" onPointerDown={onClose}>
      <div className="cal-editor cal-school-card" role="dialog" aria-modal="true" data-i18n-ignore-attrs="aria-label" aria-label={info.subject} onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() } }}>
        <header>
          <i style={{ background: color }} />
          <strong data-i18n-ignore="">{info.subject}</strong>
          <span className="cal-badge">{kind}</span>
          {label && <span className="cal-badge is-state">{label}</span>}
          <button type="button" className="cal-icon" aria-label={copy.close} onClick={onClose}><X size={16} /></button>
        </header>
        <p>{dayLabel(occurrence.start, 'long')} · {timeLabel(occurrence.start)} – {timeLabel(occurrence.end)}</p>
        {info.room && <p><MapPin size={13} /> {copy.room}: <span data-i18n-ignore="">{info.room}</span></p>}
        {(info.teachers.length > 0 || info.substitute) && (
          <p><GraduationCap size={13} /> {copy.teacher}: <span data-i18n-ignore="">{info.substitute ? `${info.substitute} (${copy.substituted})` : info.teachers.join(', ')}</span></p>
        )}
        {info.kind === 'exam' && onOpenExam ? (
          <button type="button" className="cal-primary" autoFocus onClick={() => { onClose(); void onOpenExam({ subject: info.subject, when: wallKey(occurrence.start), courseId: info.courseId, room: info.room }) }}><BookOpen size={14} />{copy.openExamNote}</button>
        ) : info.kind !== 'event' && onOpenLesson && (
          <button type="button" className="cal-primary" autoFocus onClick={() => { onClose(); void onOpenLesson(info.subject, wallKey(occurrence.start), info.courseId) }}><BookOpen size={14} />{copy.openLessonNote}</button>
        )}
      </div>
    </div>
  )
}
