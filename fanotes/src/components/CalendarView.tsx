import {
  BookOpen,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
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
import { getUiLanguage, getUiSourceLanguage } from '../i18n'
import { dueReminders, formatMoreReminders, formatReminder } from '../lib/calendarReminders'
import { applyIcsImport, exportIcs } from '../lib/icsCalendar'
import { initialScrollTop, popHistory, pushHistory, readStoredView, storeView, withStartChange } from '../lib/calendarQol'
import {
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
  moveOccurrence,
  type OccurrenceScope,
  occurrenceOnDay,
  parseDateKey,
  parseWall,
  resizeOccurrence,
  sameDay,
  rebaseEditedEvent,
  saveOccurrenceEdit,
  searchOccurrences,
  serializeCalendarMarkdown,
  shiftCursor,
  skipOccurrence,
  sliceOnDay,
  snapMinutes,
  startOfDay,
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
import { schoolStore } from '../lib/schulnetz/schoolStore'
import { windowIsInactive } from '../lib/windowFocus'
import { keyOf } from '../lib/shortcutGuards'

export type CalendarViewProps = {
  reloadToken?: number
  onClose: () => void
  onOpenNote?: (path: string) => void | Promise<unknown>
  onOpenDaily?: (date: Date) => void | Promise<unknown>
  /** A Kanti+ lesson was clicked: open (or create) the note of that day in the subject's folder. `when` is `YYYY-MM-DDTHH:mm`. */
  onOpenLesson?: (subject: string, when: string, courseId?: string) => void | Promise<unknown>
  /** An exam's card opens its revision note (subject folder) instead of a lesson note. */
  onOpenExam?: (exam: { subject: string, when: string, courseId: string, room: string }) => void | Promise<unknown>
  /** Shows this day in the day view (a Kanti+ notification asked for it). */
  focusDay?: { day: string, seq: number } | null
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
    deleteOne: 'Nur diesen löschen',
    deleteSeries: 'Serie löschen',
    scopeLabel: 'Änderung gilt für',
    scopeOne: 'Nur dieser Termin',
    scopeSeries: 'Ganze Serie',
    movedOne: 'Nur dieser Termin geändert.',
    changedOutside: 'Kalender.md wurde außerhalb geändert und neu geladen. Bitte die Änderung noch einmal ausführen.',
    location: 'Ort',
    notes: 'Notizen',
    note: 'Notizpfad',
    openNote: 'Notiz öffnen',
    daily: 'Tagesnotiz',
    repeat: 'Wiederholen',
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
    unreadable: 'Kalender.md konnte nicht gelesen werden. Die Datei bleibt unverändert.',
    openFile: 'Als Notiz öffnen',
    importEmpty: 'Keine Termine in dieser Kalenderdatei.',
    importFailed: 'Die Kalenderdatei konnte nicht gelesen werden.',
    repeats: { none: 'Nie', daily: 'Täglich', weekly: 'Wöchentlich', monthly: 'Monatlich', yearly: 'Jährlich' } as Record<RecurrenceFreq, string>,
    weekdays: ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'],
  },
  en: {
    aria: 'Calendar',
    title: 'Calendar',
    close: 'Close',
    today: 'Today',
    previous: 'Previous range',
    next: 'Next range',
    search: 'Search events',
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
    deleteOne: 'Delete this one',
    deleteSeries: 'Delete series',
    scopeLabel: 'Change applies to',
    scopeOne: 'This event only',
    scopeSeries: 'Whole series',
    movedOne: 'Changed this event only.',
    changedOutside: 'Kalender.md was changed elsewhere and reloaded. Please repeat the change.',
    location: 'Location',
    notes: 'Notes',
    note: 'Note path',
    openNote: 'Open note',
    daily: 'Daily note',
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
    unreadable: 'Kalender.md could not be read. The file was left unchanged.',
    openFile: 'Open as note',
    importEmpty: 'No events in that calendar file.',
    importFailed: 'That calendar file could not be read.',
    repeats: { none: 'Never', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' } as Record<RecurrenceFreq, string>,
    weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  },
}

type Copy = (typeof COPY)['de']
type EditorState = { key: string | null, event: CalendarEvent, /** The event as the dialog opened it: what the user changed is the difference to this. */ opened?: CalendarEvent, recurring?: boolean, scope?: OccurrenceScope }

const text = (): Copy => (getUiLanguage() === 'en' ? COPY.en : COPY.de)

const locale = () => getUiLanguage()

const timeLabel = (date: Date) => new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(date)

const dayLabel = (date: Date, style: 'short' | 'long' = 'short') => (
  new Intl.DateTimeFormat(locale(), { weekday: style === 'long' ? 'long' : 'short', day: 'numeric', month: style === 'long' ? 'long' : 'short' }).format(date)
)

const monthLabel = (date: Date) => new Intl.DateTimeFormat(locale(), { month: 'long', year: 'numeric' }).format(date)

const minutesFromPointer = (column: HTMLElement, clientY: number) => {
  const rect = column.getBoundingClientRect()
  const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height))
  const minutes = Math.round((ratio * 24 * 60) / SNAP) * SNAP
  return Math.min(24 * 60 - SNAP, Math.max(0, minutes))
}

// Wall-clock minutes: on a day the clocks change, 90 minutes after midnight is still 01:30 on the clock.
const atMinutes = (day: Date, minutes: number) => addWallMinutes(startOfDay(day), minutes)

export function CalendarView({ reloadToken = 0, onClose, onOpenNote, onOpenDaily, onOpenLesson, onOpenExam, focusDay = null }: CalendarViewProps) {
  const copy = text()
  const [document, setDocument] = useState<CalendarDocument>(emptyCalendarDocument)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<CalendarViewId>(() => readStoredView(typeof localStorage === 'undefined' ? null : localStorage))
  const viewRef = useRef(view)
  viewRef.current = view
  const calRef = useRef<HTMLElement>(null)
  const [cursor, setCursor] = useState(() => startOfDay(new Date()))
  const cursorRef = useRef(cursor)
  cursorRef.current = cursor
  const searchRef = useRef<HTMLInputElement>(null)
  /** Documents before each change, newest last: Ctrl+Z walks back through them. */
  const historyRef = useRef<CalendarDocument[]>([])
  const lastRequested = useRef<CalendarDocument | null>(null)
  const [undoCount, setUndoCount] = useState(0)
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [calendarName, setCalendarName] = useState('')
  const [now, setNow] = useState(() => new Date())
  const school = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const [schoolVisible, setSchoolVisible] = useState(() => { try { return localStorage.getItem('fanotes.calendar.school') !== 'off' } catch { return true } })
  const [schoolCard, setSchoolCard] = useState<CalendarOccurrence | null>(null)
  const persistQueue = useRef(Promise.resolve())
  const persistGeneration = useRef(0)
  const committedDocument = useRef<CalendarDocument>(emptyCalendarDocument())
  // The calendar as of the latest change asked for. `document` only changes once a save finished, and a second quick
  // change built from it would drop the first (a superseded save is never written).
  const pendingDocument = useRef<CalendarDocument>(committedDocument.current)
  /** Kalender.md as this view last read or wrote it (null: the note does not exist). A different file on disk came from elsewhere. */
  const diskMarkdown = useRef<string | null | undefined>(undefined)
  /** Bumped by every reload from disk; a save queued before it belongs to the old document and is dropped. */
  const loadEpoch = useRef(0)
  const busyWrites = useRef(0)
  /** False until a read succeeds or the note is simply missing. A failed read must not be saved back. */
  const canWriteCalendar = useRef(false)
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
  const [seriesOffer, setSeriesOffer] = useState<{ result: CalendarDocument, redo: () => Promise<void> } | null>(null)
  const offerTimer = useRef(0)
  const [draftSpan, setDraftSpan] = useState<{ day: Date, start: Date, end: Date } | null>(null)
  const [dismissedReminders, setDismissedReminders] = useState<string[]>([])
  const reminders = useMemo(() => dueReminders(document, now).filter((item) => !dismissedReminders.includes(item.key)), [dismissedReminders, document, now])

  /** Takes Kalender.md as it is on disk (null: missing) as the calendar. History belongs to the old content and goes. */
  const reloadFromDisk = useCallback(async (markdown: string | null, notice?: string) => {
    loadEpoch.current += 1
    diskMarkdown.current = markdown
    let loaded: CalendarDocument
    if (markdown === null) {
      loaded = emptyCalendarDocument()
    } else {
      const parsed = loadCalendarMarkdown(markdown)
      if (!parsed.ok) {
        canWriteCalendar.current = false
        setError(copy.unreadable)
        return
      }
      loaded = parsed.document
    }
    canWriteCalendar.current = true
    historyRef.current = []
    setUndoCount(0)
    lastRequested.current = loaded
    committedDocument.current = loaded
    pendingDocument.current = loaded
    setDocument(loaded)
    setError(notice ?? null)
  }, [copy.unreadable])

  const persist = useCallback(async (next: CalendarDocument, asUndo = false) => {
    if (!canWriteCalendar.current) {
      setError(copy.unreadable)
      return
    }
    const healed = healCalendarNames(next, committedDocument.current)
    const epoch = loadEpoch.current
    if (!asUndo) {
      const before = lastRequested.current ?? committedDocument.current
      if (before !== healed) historyRef.current = pushHistory(historyRef.current, before)
      setUndoCount(historyRef.current.length)
    }
    lastRequested.current = healed
    pendingDocument.current = healed
    const generation = ++persistGeneration.current
    const run = async () => {
      if (generation !== persistGeneration.current || epoch !== loadEpoch.current) return
      setSaving(true)
      setError(null)
      busyWrites.current += 1
      try {
        // Sync, an add-on or another program may have changed Kalender.md since it was read: never write a
        // snapshot over that. The newer file is loaded instead and the undo history of the old one is dropped.
        let onDisk: string | null
        try {
          onDisk = await window.fanotes.readFile(CALENDAR_NOTE_PATH)
        } catch (readError) {
          if (!isMissingNoteError(readError)) throw readError
          onDisk = null
        }
        if (diskMarkdown.current !== undefined && onDisk !== diskMarkdown.current) {
          await reloadFromDisk(onDisk, copy.changedOutside)
          return
        }
        const markdown = serializeCalendarMarkdown(healed)
        try {
          await window.fanotes.writeFile(CALENDAR_NOTE_PATH, markdown)
        } catch (writeError) {
          const message = writeError instanceof Error ? writeError.message : ''
          if (!/nicht gefunden|ENOENT|no such file/iu.test(message)) throw writeError
          const created = await window.fanotes.createNote('', CALENDAR_NOTE_TITLE)
          await window.fanotes.writeFile(created.relativePath === CALENDAR_NOTE_PATH ? CALENDAR_NOTE_PATH : created.relativePath, markdown)
        }
        // The app may store the text normalised (line endings, BOM): remember the file as a read returns it.
        diskMarkdown.current = await window.fanotes.readFile(CALENDAR_NOTE_PATH).catch(() => markdown)
        if (generation === persistGeneration.current) {
          committedDocument.current = healed
          setDocument(healed)
        }
      } catch (persistError) {
        if (generation === persistGeneration.current) {
          pendingDocument.current = committedDocument.current
          setError(persistError instanceof Error ? persistError.message : 'Kalender konnte nicht gespeichert werden.')
        }
      } finally {
        busyWrites.current -= 1
        if (generation === persistGeneration.current) setSaving(false)
      }
    }
    persistQueue.current = persistQueue.current.then(run, run)
    await persistQueue.current
  }, [copy.changedOutside, copy.unreadable, reloadFromDisk])

  const loadedOnce = useRef(false)
  useEffect(() => {
    let cancelled = false
    const first = !loadedOnce.current
    if (first) {
      setLoading(true)
      canWriteCalendar.current = false
    }
    void (async () => {
      try {
        let onDisk: string | null
        try {
          onDisk = await window.fanotes.readFile(CALENDAR_NOTE_PATH)
        } catch (error) {
          if (!isMissingNoteError(error)) throw error
          onDisk = null
        }
        if (cancelled) return
        // Our own save also shows up as a change (and a running one is not finished yet): only a different file reloads.
        if (!first && (busyWrites.current > 0 || onDisk === diskMarkdown.current)) return
        loadedOnce.current = true
        await reloadFromDisk(onDisk)
      } catch {
        if (!cancelled && first) setError(text().unreadable)
      } finally {
        if (!cancelled && first) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [reloadToken, reloadFromDisk])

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
    setCursor(startOfDay(new Date()))
    window.requestAnimationFrame(() => scrollToNow(true))
  }, [scrollToNow])
  const undo = useCallback(() => {
    const { snapshot, rest } = popHistory(historyRef.current)
    if (!snapshot) return
    historyRef.current = rest
    setUndoCount(rest.length)
    setEditor(null)
    void persist(snapshot, true)
  }, [persist])

  const range = useMemo(() => viewRange(view, cursor), [cursor, view])
  // The Kanti+ schedule is a read-only layer next to the own calendars; it is never part of `document` and never saved.
  const schoolEvents = useMemo(() => (school.linked ? schoolCalendarEvents(school.snapshot) : []), [school.linked, school.snapshot])
  const viewDocument = useMemo<CalendarDocument>(() => (schoolEvents.length || school.linked
    ? { ...document, calendars: [...document.calendars, { id: SCHOOL_CALENDAR_ID, name: copy.school, color: SCHOOL_COLOR, visible: schoolVisible }], events: [...document.events, ...schoolEvents] }
    : document), [copy.school, document, school.linked, schoolEvents, schoolVisible])
  const occurrences = useMemo(() => (
    searchOccurrences(expandOccurrences(viewDocument, range.start, addDays(range.end, view === 'agenda' ? 14 : 0)), query, viewDocument.calendars)
  ), [query, range.end, range.start, view, viewDocument])
  const openComposer = useCallback((start: Date, end: Date, allDay = false) => {
    if (!canWriteCalendar.current) {
      setError(copy.unreadable)
      return
    }
    const calendarId = document.calendars.find((calendar) => calendar.visible)?.id ?? document.calendars[0]?.id
    if (!calendarId) return
    const event = createEvent({ calendarId, title: copy.untitled, start, end, allDay })
    setEditor({ key: null, event, opened: event })
  }, [copy.unreadable, copy.untitled, document.calendars])

  const openOccurrence = (occurrence: CalendarOccurrence) => {
    if (isSchoolEvent(occurrence.event)) { setSchoolCard(occurrence); return }
    const event = occurrence.event.allDay
      ? { ...occurrence.event, start: dateKey(occurrence.start), end: dateKey(addDays(startOfDay(occurrence.end), -1)) }
      : { ...occurrence.event, start: wallKey(occurrence.start), end: wallKey(occurrence.end) }
    setEditor({ key: occurrence.key, event, opened: event, recurring: occurrence.event.recurrence !== 'none', scope: 'one' })
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (event.key === 'Escape' && editor) {
        event.stopPropagation()
        setEditor(null)
        return
      }
      // The event editor or any other dialog owns the keyboard: n would discard the typed draft, 1-5 and the
      // arrows would change the view behind it, Ctrl+Z would swap the document under it.
      if (editor || window.document.querySelector('[aria-modal="true"], dialog[open]')) return
      const key = keyOf(event).toLowerCase()
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === 'z') {
        if (!historyRef.current.length) return
        event.preventDefault()
        undo()
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (key === '/') { event.preventDefault(); searchRef.current?.focus(); return }
      if (key === 't') { event.preventDefault(); goToday() }
      else if (key === 'n') { event.preventDefault(); const start = snapMinutes(new Date()); openComposer(start, addMinutes(start, 60)) }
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
  }, [editor, goToday, openComposer, undo, view])

  const columnAt = (clientX: number, clientY: number) => {
    const nodes = window.document.elementsFromPoint(clientX, clientY)
    const column = nodes.find((node) => node instanceof HTMLElement && node.classList.contains('cal-day-col'))
    if (!(column instanceof HTMLElement)) return null
    const day = parseDateKey(column.dataset.day ?? '')
    return day ? { column, day } : null
  }

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      if (drag.touch && !drag.armed) return
      const hit = columnAt(event.clientX, event.clientY)
      const column = hit?.column ?? null
      const day = hit?.day ?? drag.day
      if (!column) return
      const minutes = minutesFromPointer(column, event.clientY)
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
      const endMin = Math.max(minutesSinceMidnight(drag.start) + SNAP, minutes)
      if (endMin !== minutesSinceMidnight(drag.end)) drag.moved = true
      drag.end = atMinutes(drag.day, endMin)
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
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('touchmove', holdScroll, { passive: false })
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('touchmove', holdScroll)
    }
  }, [document, openComposer, persist])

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
    if ((event.target as HTMLElement).closest('.cal-event, .cal-resize')) return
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
    if (isSchoolEvent(occurrence.event)) return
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

  const saveEditor = () => {
    if (!editor) return
    // Only the fields the user changed go over the event as it is now: it may have been synced meanwhile.
    const latest = editor.key ? pendingDocument.current.events.find((event) => event.id === editor.event.id) : undefined
    const edited = editor.opened ? rebaseEditedEvent(editor.opened, editor.event, latest, editor.recurring) : editor.event
    const title = edited.title.trim() || copy.untitled
    void persist(saveOccurrenceEdit(pendingDocument.current, editor.key, { ...edited, title }, editor.scope ?? 'one'))
    setEditor(null)
  }

  const patchEditor = (patch: Partial<CalendarEvent>) => {
    setEditor((current) => current ? { ...current, event: { ...current.event, ...patch } } : current)
  }

  const heading = view === 'month'
    ? monthLabel(cursor)
    : view === 'day'
      ? dayLabel(cursor, 'long')
      : `${dayLabel(range.days[0])} – ${dayLabel(range.days[range.days.length - 1])}`

  const miniDays = useMemo(() => viewRange('month', cursor).days, [cursor])

  return (
    <section ref={calRef} className="cal" data-hand-gesture-root="" aria-label={copy.aria}>
      <aside className="cal-side">
        <div className="cal-side-head">
          <strong>{copy.title}</strong>
          <button type="button" className="cal-icon" aria-label={copy.close} onClick={onClose}><X size={16} /></button>
        </div>
        <div className="cal-mini" aria-label={monthLabel(cursor)}>
          <div className="cal-mini-nav">
            <button type="button" aria-label={copy.previous} onClick={() => setCursor((current) => shiftCursor('month', current, -1))}><ChevronLeft size={14} /></button>
            <span>{monthLabel(cursor)}</span>
            <button type="button" aria-label={copy.next} onClick={() => setCursor((current) => shiftCursor('month', current, 1))}><ChevronRight size={14} /></button>
          </div>
          <div className="cal-mini-week">{copy.weekdays.map((day) => <span key={day}>{day}</span>)}</div>
          <div className="cal-mini-grid">
            {miniDays.map((day) => {
              const count = occurrences.filter((item) => occurrenceOnDay(item, day)).length
              return (
                <button
                  key={dateKey(day)}
                  type="button"
                  className={`${day.getMonth() === cursor.getMonth() ? '' : 'is-out'} ${sameDay(day, cursor) ? 'is-selected' : ''} ${sameDay(day, now) ? 'is-today' : ''}`}
                  onClick={() => setCursor(startOfDay(day))}
                >
                  {day.getDate()}
                  {count > 0 && <i />}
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
                value={calendar.name}
                onChange={(event) => setDocument({
                  ...pendingDocument.current,
                  calendars: pendingDocument.current.calendars.map((item) => item.id === calendar.id ? { ...item, name: event.target.value } : item),
                })}
                onBlur={(event) => {
                  if (windowIsInactive()) return
                  const name = event.target.value.trim()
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
            <input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setQuery(''); event.currentTarget.blur() } }} placeholder={copy.search} aria-label={copy.search} title="/" />
          </label>
          <div className="cal-views" role="tablist" aria-label={copy.title}>
            {CALENDAR_VIEWS.map((id) => (
              <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? 'is-active' : ''} onClick={() => setView(id)}>{copy.views[id]}</button>
            ))}
          </div>
          <button type="button" className="cal-primary" onClick={() => { const start = snapMinutes(new Date()); openComposer(start, addMinutes(start, 60)) }}><Plus size={14} />{copy.newEvent}</button>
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
                setError(copy.importEmpty)
                return
              }
              void persist(result.document)
            }).catch(() => setError(copy.importFailed))
          }} /></label>
        </header>
        {reminders[0] && <p className="cal-error" role="status">{formatReminder(reminders[0], getUiSourceLanguage())} {formatMoreReminders(reminders.length - 1, getUiSourceLanguage())} <button type="button" onClick={() => setDismissedReminders((current) => [...current, reminders[0].key])}>{copy.close}</button></p>}
        {error && <p className="cal-error" role="alert">{error}</p>}
        {seriesOffer && pendingDocument.current === seriesOffer.result && (
          <p className="cal-error" role="status">{copy.movedOne} <button type="button" className="cal-series-offer" onClick={() => { const offer = seriesOffer; setSeriesOffer(null); void offer.redo() }}>{copy.scopeSeries}</button></p>
        )}
        {loading ? (
          <div className="cal-loading"><LoaderCircle className="spin" size={18} /></div>
        ) : view === 'month' ? (
          <MonthGrid copy={copy} cursor={cursor} days={range.days} now={now} occurrences={occurrences} calendars={viewDocument.calendars} onOpen={openOccurrence} onSelectDay={(day) => { setCursor(day); setView('day') }} onCreate={(day) => openComposer(day, addDays(day, 1), true)} />
        ) : view === 'agenda' ? (
          <Agenda copy={copy} days={range.days} occurrences={occurrences} calendars={viewDocument.calendars} onOpen={openOccurrence} onDaily={onOpenDaily} />
        ) : (
          <div className="cal-grid">
            <div className="cal-dayheads" style={{ gridTemplateColumns: `56px repeat(${range.days.length}, minmax(0, 1fr))` }}>
              <span />
              {range.days.map((day) => (
                <button key={dateKey(day)} type="button" className={sameDay(day, now) ? 'is-today' : ''} onClick={() => { setCursor(day); void onOpenDaily?.(day) }}>
                  <small>{copy.weekdays[(day.getDay() + 6) % 7]}</small>
                  <b>{day.getDate()}</b>
                </button>
              ))}
            </div>
            <div className="cal-allday" style={{ gridTemplateColumns: `56px repeat(${range.days.length}, minmax(0, 1fr))` }}>
              <span>{copy.allDay}</span>
              {range.days.map((day) => (
                <div key={dateKey(day)}>
                  {occurrences.filter((item) => item.event.allDay && occurrenceOnDay(item, day)).map((item) => {
                    const calendar = calendarById(viewDocument, item.event.calendarId)
                    return (
                      <button key={item.key} type="button" className={`cal-chip${schoolClasses(item.event)}`} style={chipStyle(eventColor(item.event, calendar?.color))} onClick={() => openOccurrence(item)}>{item.event.title}</button>
                    )
                  })}
                  <button type="button" className="cal-allday-add" aria-label={copy.newEvent} onClick={() => openComposer(day, addDays(day, 1), true)}><Plus size={12} /></button>
                </div>
              ))}
            </div>
            <div className="cal-scroll" ref={scrollerRef} tabIndex={0} role="region" aria-label="Kalenderansicht">
              <div className="cal-hours" style={{ gridTemplateColumns: `56px repeat(${range.days.length}, minmax(0, 1fr))` }}>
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
                            className={`cal-event${schoolClasses(slice.event)}`}
                            title={`${slice.event.title}\n${timeLabel(slice.start)} – ${timeLabel(slice.end)}${slice.event.location ? `\n${slice.event.location}` : ''}`}
                            style={{ ...blockStyle(slice.start, slice.end), background: tint(eventColor(slice.event, calendar?.color) ?? '#7f6df2' /* theme-ok */), borderColor: eventColor(slice.event, calendar?.color), left: `calc(${(slice.column / slice.columns) * 100}% + 2px)`, width: `calc(${100 / slice.columns}% - 4px)` }}
                            onPointerDown={(event) => onEventPointerDown(slice, day, event)}
                            onClick={() => { if (suppressClick.current) { suppressClick.current = false; return } openOccurrence(slice) }}
                          >
                            <b>{slice.event.title}</b>
                            {isSchoolEvent(slice.event)
                              ? <small className="cal-school-line">{slice.event.location}<SchoolBadge copy={copy} event={slice.event} /></small>
                              : <small>{timeLabel(slice.start)} – {timeLabel(slice.end)}</small>}
                            {!isSchoolEvent(slice.event) && <span className="cal-resize" onPointerDown={(event) => onResizePointerDown(slice, day, event)} />}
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
        {!loading && occurrences.length === 0 && view !== 'month' && <p className="cal-empty">{copy.empty} {view !== 'agenda' && copy.emptyHint} <button type="button" className="cal-empty-action" onClick={() => { const start = snapMinutes(new Date()); openComposer(start, addMinutes(start, 60)) }}>{copy.newEvent}</button></p>}
        <p className="cal-status">{saving ? copy.saving : copy.saved}{undoCount > 0 && <button type="button" className="cal-undo" title={copy.undoHint} onClick={undo}><Undo2 size={12} />{copy.undo}</button>}</p>
      </div>
      {schoolCard && <SchoolCard copy={copy} occurrence={schoolCard} onClose={() => setSchoolCard(null)} onOpenLesson={onOpenLesson} onOpenExam={onOpenExam} />}
      {editor && (
        <Editor
          copy={copy}
          state={editor}
          calendars={document.calendars}
          onScope={(scope) => setEditor((current) => current ? { ...current, scope } : current)}
          onChange={patchEditor}
          onClose={() => setEditor(null)}
          onSave={saveEditor}
          onDuplicate={() => { if (editor.key) { void persist(duplicateEvent(pendingDocument.current, editor.event.id)); setEditor(null) } }}
          onDeleteOne={() => { if (editor.key) void persist(skipOccurrence(pendingDocument.current, editor.key)); else setEditor(null); setEditor(null) }}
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
      <div className="cal-month-week">{copy.weekdays.map((day) => <span key={day}>{day}</span>)}</div>
      <div className="cal-month-grid">
        {days.map((day) => {
          const items = occurrences.filter((item) => occurrenceOnDay(item, day))
          return (
            <div key={dateKey(day)} className={`cal-month-cell ${day.getMonth() === cursor.getMonth() ? '' : 'is-out'} ${sameDay(day, now) ? 'is-today' : ''}`} title={copy.doubleClickHint} onDoubleClick={(event) => { if (!(event.target as HTMLElement).closest('button')) onCreate(startOfDay(day)) }}>
              <button type="button" onClick={() => onSelectDay(startOfDay(day))}>{day.getDate()}</button>
              {items.slice(0, 3).map((item) => {
                const calendar = calendarById({ version: 1, calendars, events: [] }, item.event.calendarId)
                return <button key={item.key} type="button" className={`cal-chip${schoolClasses(item.event)}`} style={chipStyle(eventColor(item.event, calendar?.color))} onClick={() => onOpen(item)}>{item.event.allDay ? item.event.title : `${timeLabel(item.start)} ${item.event.title}`}</button>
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
  copy, days, occurrences, calendars, onOpen, onDaily,
}: {
  copy: Copy
  days: Date[]
  occurrences: CalendarOccurrence[]
  calendars: CalendarDocument['calendars']
  onOpen: (occurrence: CalendarOccurrence) => void
  onDaily?: (date: Date) => void | Promise<unknown>
}) {
  const groups = days
    .map((day) => ({ day, items: occurrences.filter((item) => occurrenceOnDay(item, day) && dateKey(item.start) === dateKey(day)) }))
    .filter((group) => group.items.length)
  if (!groups.length) return null
  return (
    <div className="cal-agenda">
      {groups.map((group) => (
        <section key={dateKey(group.day)}>
          <header>
            <b>{dayLabel(group.day, 'long')}</b>
            <button type="button" onClick={() => void onDaily?.(group.day)}>{copy.daily}</button>
          </header>
          {group.items.map((item) => {
            const calendar = calendarById({ version: 1, calendars, events: [] }, item.event.calendarId)
            return (
              <button key={item.key} type="button" className={`cal-agenda-item${schoolClasses(item.event)}`} onClick={() => onOpen(item)}>
                <i style={{ background: eventColor(item.event, calendar?.color) }} />
                <span>{item.event.allDay ? copy.allDay : `${timeLabel(item.start)} – ${timeLabel(item.end)}`}</span>
                <strong>{item.event.title}</strong>
                {isSchoolEvent(item.event) && <SchoolBadge copy={copy} event={item.event} />}
                {item.event.location && <em><MapPin size={12} />{item.event.location}</em>}
              </button>
            )
          })}
        </section>
      ))}
    </div>
  )
}

function Editor({
  copy, state, calendars, onChange, onClose, onSave, onDuplicate, onDeleteOne, onDeleteSeries, onOpenNote, onScope,
}: {
  copy: Copy
  state: EditorState
  calendars: CalendarDocument['calendars']
  onChange: (patch: Partial<CalendarEvent>) => void
  onClose: () => void
  onSave: () => void
  onDuplicate: () => void
  onDeleteOne: () => void
  onDeleteSeries: () => void
  onOpenNote?: () => void
  onScope: (scope: OccurrenceScope) => void
}) {
  const event = state.event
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
    <div className="cal-editor-backdrop" onPointerDown={onClose}>
      <form
        className="cal-editor"
        onPointerDown={(event) => event.stopPropagation()}
        onSubmit={(event) => { event.preventDefault(); onSave() }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() }
          else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onSave() }
        }}
      >
        <input className="cal-editor-title" value={event.title} onChange={(input) => onChange({ title: input.target.value })} aria-label={copy.newEvent} autoFocus onFocus={(input) => input.currentTarget.select()} />
        <label>{copy.calendar}
          <select value={event.calendarId} onChange={(input) => onChange({ calendarId: input.target.value })}>
            {calendars.map((calendar) => <option key={calendar.id} value={calendar.id}>{calendar.name}</option>)}
          </select>
        </label>
        <label className="cal-check"><input type="checkbox" checked={event.allDay} onChange={(input) => setWhen(input.target.checked, startDate, endDate, startTime, endTime)} />{copy.allDay}</label>
        <div className="cal-when">
          <label>{copy.start}<input type="date" value={startDate} onChange={(input) => moveStart(input.target.value, startTime)} /></label>
          {!event.allDay && <input aria-label={copy.start} type="time" value={startTime} onChange={(input) => moveStart(startDate, input.target.value)} />}
          <label>{copy.end}<input type="date" value={endDate} onChange={(input) => setWhen(event.allDay, startDate, input.target.value, startTime, endTime)} /></label>
          {!event.allDay && <input aria-label={copy.end} type="time" value={endTime} onChange={(input) => setWhen(false, startDate, endDate, startTime, input.target.value)} />}
        </div>
        <label>{copy.repeat}
          <select value={event.recurrence} onChange={(input) => onChange({ recurrence: input.target.value as RecurrenceFreq })}>
            {(Object.keys(copy.repeats) as RecurrenceFreq[]).map((id) => <option key={id} value={id}>{copy.repeats[id]}</option>)}
          </select>
        </label>
        {event.recurrence !== 'none' && (
          <label>{copy.until}<input type="date" value={event.recurrenceUntil ?? ''} onChange={(input) => onChange({ recurrenceUntil: input.target.value || null })} /></label>
        )}
        <label>{copy.location}<input value={event.location} onChange={(input) => onChange({ location: input.target.value })} /></label>
        <label>{copy.notes}<textarea value={event.notes} onChange={(input) => onChange({ notes: input.target.value })} rows={3} /></label>
        <label>{copy.note}<input value={event.notePath} onChange={(input) => onChange({ notePath: input.target.value })} placeholder="Schule/Mathe.md" /></label>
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
        <div className="cal-editor-actions">
          {state.key && <button type="button" onClick={onDuplicate}><Copy size={13} />{copy.duplicate}</button>}
          {onOpenNote && <button type="button" onClick={onOpenNote}><CalendarDays size={13} />{copy.openNote}</button>}
          {state.key && <button type="button" className="is-danger" onClick={onDeleteOne}><Trash2 size={13} />{copy.deleteOne}</button>}
          {state.key && event.recurrence !== 'none' && <button type="button" className="is-danger" onClick={onDeleteSeries}>{copy.deleteSeries}</button>}
          <span />
          <button type="button" onClick={onClose}>{copy.cancel}</button>
          <button type="submit" className="cal-primary">{copy.save}</button>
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
      <div className="cal-editor cal-school-card" role="dialog" aria-modal="true" aria-label={info.subject} onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() } }}>
        <header>
          <i style={{ background: color }} />
          <strong>{info.subject}</strong>
          <span className="cal-badge">{kind}</span>
          {label && <span className="cal-badge is-state">{label}</span>}
          <button type="button" className="cal-icon" aria-label={copy.close} onClick={onClose}><X size={16} /></button>
        </header>
        <p>{dayLabel(occurrence.start, 'long')} · {timeLabel(occurrence.start)} – {timeLabel(occurrence.end)}</p>
        {info.room && <p><MapPin size={13} /> {copy.room}: {info.room}</p>}
        {(info.teachers.length > 0 || info.substitute) && (
          <p><GraduationCap size={13} /> {copy.teacher}: {info.substitute ? `${info.substitute} (${copy.substituted})` : info.teachers.join(', ')}</p>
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
