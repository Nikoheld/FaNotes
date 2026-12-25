// A form that was opened a while ago: the phone changes or deletes the same entry, then the form is saved. Only
// what was changed in the form may be written. All data here is made up.
import { describe, expect, it } from 'vitest'
import { createOwnActions } from '../src/vault/actions'
import { MemoryBackend } from '../src/vault/backend'
import type { EventSession } from '../src/vault/calendar'
import { VaultError } from '../src/vault/client'
import { formSession, type FormSession } from '../src/vault/edits'
import {
  CALENDAR_NOTE_PATH, GRADE_BOOK_PATH, HOMEWORK_NOTE_PATH, emptyCalendar, loadCalendar, loadHomework, parseGradeBook, serializeCalendar, serializeGradeBook, serializeHomework, textOf,
  type CalendarDocument, type CalendarEvent, type CollectiveGrade, type GradeBook, type HomeworkDocument, type HomeworkTask, type OwnGrade,
} from '../src/vault/files'
import type { CollectiveSession } from '../src/vault/gradeBook'
import { emptyOwn, type OwnData } from '../src/vault/own'
import { taskFields, type TaskSession } from '../src/vault/tasks'

const setup = (files: Record<string, string> = {}) => {
  const backend = new MemoryBackend(files)
  let own: OwnData = emptyOwn()
  const failures: string[] = []
  const actions = createOwnActions(() => backend, (next) => { own = next }, () => own, { slot: '', onFailure: (problem) => failures.push(problem instanceof VaultError ? problem.code : String(problem)) })
  return { backend, actions, failures, own: () => own, text: (path: string) => textOf(backend.files.get(path)?.bytes ?? null)! }
}
const write = (backend: MemoryBackend, path: string, text: string) => backend.put(path, new TextEncoder().encode(text))

// ── Events ───────────────────────────────────────────────────────────────────

const event = (patch: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'e1', calendarId: 'personal', title: 'Training', start: '2027-01-05T18:00', end: '2027-01-05T19:00', allDay: false, location: 'Halle 1', notes: 'alt', notePath: '',
  recurrence: 'weekly', recurrenceUntil: null, exceptionDates: [], ...patch,
})
const single = (patch: Partial<CalendarEvent> = {}) => event({ recurrence: 'none', ...patch })
const calendar = (...events: CalendarEvent[]) => serializeCalendar({ ...emptyCalendar(), events })

/** What the event form does when it opens on `stored` (its occurrence `day`), and what its "Save" hands over. */
const form = (stored: CalendarEvent | null, day = stored?.start.slice(0, 10) ?? '') => {
  const move = (value: string) => `${day}${value.slice(10)}`
  const shown: CalendarEvent = stored
    ? { ...stored, start: move(stored.start), end: move(stored.end) }
    : single({ id: 'new', title: '', location: '', notes: '', start: '2027-01-08T09:00', end: '2027-01-08T10:00' })
  const oneDay = Boolean(stored && stored.recurrence !== 'none' && stored.start.slice(0, 10) !== day)
  const session: EventSession = { ...formSession(shown, Boolean(stored)), oneDay }
  const { extra: _extra, ...fields } = shown
  return (actions: ReturnType<typeof setup>['actions'], changed: Partial<CalendarEvent> = {}) =>
    actions.saveEvent({ ...fields, ...changed }, stored ? `${stored.id}@${day}` : null, 'copy', session)
}

const phoneCalendar = (backend: MemoryBackend, change: (document: CalendarDocument) => CalendarDocument) => {
  const text = textOf(backend.files.get(CALENDAR_NOTE_PATH)!.bytes)!
  write(backend, CALENDAR_NOTE_PATH, serializeCalendar(change(loadCalendar(text)!), text))
}
const phoneEvent = (backend: MemoryBackend, patch: Partial<CalendarEvent>, id = 'e1') =>
  phoneCalendar(backend, (document) => ({ ...document, events: document.events.map((item) => (item.id === id ? { ...item, ...patch } : item)) }))
const events = (text: string) => loadCalendar(text)!.events
const PHONE = { notes: 'vom Handy', location: 'Halle 3' }

describe('an open event form', () => {
  const open = (stored: CalendarEvent, day?: string) => {
    const vault = setup({ [CALENDAR_NOTE_PATH]: calendar(stored) })
    return { ...vault, save: form(stored, day), events: () => events(vault.text(CALENDAR_NOTE_PATH)) }
  }

  it.each([['a single event', single()], ['the whole series', event()]])('writes only the changed title of %s', async (_name, stored) => {
    const page = open(stored)
    const skipped = stored.recurrence === 'none' ? [] : ['2027-01-12']
    phoneEvent(page.backend, { ...PHONE, exceptionDates: skipped })
    expect(await page.save(page.actions, { title: 'Training neu' })).toBe(true)
    expect(page.events()).toMatchObject([{ id: 'e1', title: 'Training neu', ...PHONE, exceptionDates: skipped, recurrence: stored.recurrence }])
  })

  it('detaches one day as the event the file holds now plus the changes of the form', async () => {
    const page = open(event(), '2027-01-19')
    phoneEvent(page.backend, { ...PHONE, start: '2027-01-05T17:30', end: '2027-01-05T18:30', exceptionDates: ['2027-01-12'] })
    expect(await page.save(page.actions, { title: 'Nur heute' })).toBe(true)
    expect(page.events()).toMatchObject([
      { id: 'e1', title: 'Training', ...PHONE, exceptionDates: ['2027-01-12', '2027-01-19'] },
      { id: 'copy', title: 'Nur heute', ...PHONE, start: '2027-01-19T17:30', end: '2027-01-19T18:30', recurrence: 'none', exceptionDates: [] },
    ])
  })

  it('takes start, end and all-day together', async () => {
    const page = open(single())
    phoneEvent(page.backend, { start: '2027-01-06T08:00', end: '2027-01-06T09:00' })
    expect(await page.save(page.actions, { end: '2027-01-05T20:00' })).toBe(true)
    expect(page.events()).toMatchObject([{ start: '2027-01-05T18:00', end: '2027-01-05T20:00', allDay: false }])
  })

  const RULE = { recurrenceInterval: 2, recurrenceDays: [2] }
  const PHONE_RULE = { recurrenceUntil: '2027-06-01', extra: { recurrenceInterval: 3, recurrenceDays: [4], reminder: 10 } }
  it('keeps the file\'s repeat rule as a whole when the form did not change it', async () => {
    const page = open(event({ extra: RULE }))
    phoneEvent(page.backend, PHONE_RULE)
    expect(await page.save(page.actions, { title: 'Neu' })).toBe(true)
    expect(page.events()[0]).toMatchObject({ title: 'Neu', recurrence: 'weekly', recurrenceUntil: '2027-06-01', extra: PHONE_RULE.extra })
  })

  it('takes the form\'s repeat rule as a whole when the form changed it', async () => {
    const page = open(event({ extra: RULE }))
    phoneEvent(page.backend, PHONE_RULE)
    expect(await page.save(page.actions, { recurrenceUntil: '2027-03-01' })).toBe(true)
    // The end date of the form, the weekdays it was opened with; the phone's other field stays.
    expect(page.events()[0]).toMatchObject({ recurrence: 'weekly', recurrenceUntil: '2027-03-01', extra: { ...RULE, reminder: 10 } })
  })

  it('drops the repeat details that do not fit the newly chosen kind', async () => {
    const page = open(event({ extra: RULE }))
    phoneEvent(page.backend, PHONE_RULE)
    expect(await page.save(page.actions, { recurrence: 'monthly' })).toBe(true)
    expect(page.events()[0]).toMatchObject({ recurrence: 'monthly', recurrenceUntil: null })
    expect(page.events()[0].extra).toEqual({ recurrenceInterval: 2, reminder: 10 })
  })

  it.each([['a single event', single()], ['the whole series', event()]])('says that %s was deleted elsewhere, and adds it back on the next save', async (_name, stored) => {
    const page = open(stored)
    phoneCalendar(page.backend, (document) => ({ ...document, events: [] }))
    const before = page.backend.writes
    expect(await page.save(page.actions, { title: 'Neu' })).toBe(false)
    expect([page.failures, page.backend.writes, page.own().calendar.events]).toEqual([['gone'], before, []])
    expect(await page.save(page.actions, { title: 'Neu' })).toBe(true)
    expect(page.events()).toMatchObject([{ id: 'e1', title: 'Neu', notes: 'alt', location: 'Halle 1', recurrence: stored.recurrence }])
  })

  it('says that the one day was deleted elsewhere, and adds that day back on the next save', async () => {
    const page = open(event(), '2027-01-19')
    phoneEvent(page.backend, { ...PHONE, exceptionDates: ['2027-01-19'] })
    expect(await page.save(page.actions, { title: 'Nur heute' })).toBe(false)
    expect(page.failures).toEqual(['gone'])
    expect(page.events()).toHaveLength(1)
    expect(await page.save(page.actions, { title: 'Nur heute' })).toBe(true)
    expect(page.events()).toMatchObject([{ id: 'e1', exceptionDates: ['2027-01-19'] }, { id: 'copy', title: 'Nur heute', ...PHONE, start: '2027-01-19T18:00', recurrence: 'none' }])
  })

  it('adds back only the day when the whole series was deleted while one day was edited', async () => {
    const page = open(event(), '2027-01-19')
    phoneCalendar(page.backend, (document) => ({ ...document, events: [] }))
    expect(await page.save(page.actions, { title: 'Nur heute' })).toBe(false)
    expect(await page.save(page.actions, { title: 'Nur heute' })).toBe(true)
    expect(page.events()).toMatchObject([{ id: 'copy', title: 'Nur heute', start: '2027-01-19T18:00', recurrence: 'none' }])
    expect(page.events()).toHaveLength(1)
  })

  it('changes the single event a series was turned into elsewhere, and leaves it on its new day', async () => {
    const page = open(event(), '2027-01-19')
    phoneEvent(page.backend, { recurrence: 'none', start: '2027-02-02T10:00', end: '2027-02-02T11:00' })
    expect(await page.save(page.actions, { title: 'Neu' })).toBe(true)
    expect(page.events()).toMatchObject([{ id: 'e1', title: 'Neu', recurrence: 'none', start: '2027-02-02T10:00' }])
    expect(page.events()).toHaveLength(1)
  })

  it('changes the series a single event was turned into elsewhere, and keeps that rule', async () => {
    const page = open(single())
    phoneEvent(page.backend, { recurrence: 'daily', start: '2027-01-02T18:00', end: '2027-01-02T19:00' })
    expect(await page.save(page.actions, { title: 'Neu' })).toBe(true)
    expect(page.events()).toMatchObject([{ id: 'e1', title: 'Neu', recurrence: 'daily', start: '2027-01-02T18:00' }])
    expect(page.events()).toHaveLength(1)
  })

  it('says when the chosen calendar was deleted, and saves with another one', async () => {
    const page = open(single())
    phoneCalendar(page.backend, (document) => ({ ...document, calendars: document.calendars.filter((item) => item.id !== 'work') }))
    const before = page.backend.writes
    expect(await page.save(page.actions, { calendarId: 'work', title: 'Neu' })).toBe(false)
    expect([page.failures, page.backend.writes]).toEqual([['calendar'], before])
    expect(await page.save(page.actions, { calendarId: 'school', title: 'Neu' })).toBe(true)
    expect(page.events()).toMatchObject([{ calendarId: 'school', title: 'Neu' }])
  })

  it('leaves the event in the calendar it was moved to when the form did not choose one', async () => {
    const page = open(single({ calendarId: 'work' }))
    phoneCalendar(page.backend, (document) => ({ ...document, calendars: document.calendars.filter((item) => item.id !== 'work'), events: document.events.map((item) => ({ ...item, calendarId: 'school' })) }))
    expect(await page.save(page.actions, { title: 'Neu' })).toBe(true)
    expect(page.events()).toMatchObject([{ calendarId: 'school', title: 'Neu' }])
  })

  it('writes nothing when nothing was changed, also not a detached day', async () => {
    for (const day of ['2027-01-05', '2027-01-19']) {
      const page = open(event(), day)
      expect(await page.save(page.actions)).toBe(true)
      expect(page.backend.writes).toBe(0)
    }
  })

  it('changes the same detached day when the first answer was lost, also a value taken back since', async () => {
    const page = open(event(), '2027-01-19')
    expect(await page.save(page.actions, { title: 'Erst' })).toBe(true)
    phoneEvent(page.backend, { notes: 'danach vom Handy' }, 'copy')
    expect(await page.save(page.actions, { title: 'Training' })).toBe(true)
    expect(page.events()).toMatchObject([{ id: 'e1' }, { id: 'copy', title: 'Training', notes: 'danach vom Handy' }])
    expect(page.events()).toHaveLength(2)
  })

  it('changes the same new event when the first answer was lost, and does not call it deleted', async () => {
    const vault = setup()
    const save = form(null)
    expect(await save(vault.actions, { title: 'Neu' })).toBe(true)
    phoneEvent(vault.backend, { notes: 'danach vom Handy' }, 'new')
    expect(await save(vault.actions, { title: 'Neu' })).toBe(true)
    expect(events(vault.text(CALENDAR_NOTE_PATH))).toMatchObject([{ id: 'new', title: 'Neu', notes: 'danach vom Handy' }])
    phoneCalendar(vault.backend, (document) => ({ ...document, events: [] }))
    expect(await save(vault.actions, { title: 'Neu' })).toBe(true)
    expect(events(vault.text(CALENDAR_NOTE_PATH))).toHaveLength(1)
  })
})

// ── Tasks ────────────────────────────────────────────────────────────────────

const task = (patch: Partial<HomeworkTask> = {}): HomeworkTask => ({
  id: 't1', title: 'Blatt 3', notes: '', subject: 'Mathematik', dueDate: '2027-01-12', dueTime: '10:00', done: false, kind: 'homework', priority: 'normal',
  createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z', ...patch,
})
const homework = (document: Partial<HomeworkDocument> = {}) => serializeHomework({ tasks: [task()], publishedIds: [], ...document })
const taskForm = (stored: HomeworkTask | null) => {
  const shown = { title: stored?.title ?? '', notes: stored?.notes ?? '', subject: stored?.subject ?? '', dueDate: stored?.dueDate ?? '', dueTime: stored?.dueTime ?? '', kind: stored?.kind ?? 'homework', priority: stored?.priority ?? 'normal' }
  const session: TaskSession = { ...formSession(taskFields(shown), Boolean(stored)), entry: stored }
  return (actions: ReturnType<typeof setup>['actions'], changed: Partial<typeof shown>) => actions.saveTask({ ...shown, ...changed }, stored?.id ?? 'new', session)
}
const tasks = (text: string) => loadHomework(text)!.tasks
const phoneTasks = (backend: MemoryBackend, change: (document: HomeworkDocument) => HomeworkDocument) => {
  const text = textOf(backend.files.get(HOMEWORK_NOTE_PATH)!.bytes)!
  write(backend, HOMEWORK_NOTE_PATH, serializeHomework(change(loadHomework(text)!), text))
}
const phoneTask = (backend: MemoryBackend, patch: Partial<HomeworkTask>, id = 't1') =>
  phoneTasks(backend, (document) => ({ ...document, tasks: document.tasks.map((item) => (item.id === id ? { ...item, ...patch } : item)) }))

describe('an open task form', () => {
  const open = () => {
    const vault = setup({ [HOMEWORK_NOTE_PATH]: homework() })
    return { ...vault, save: taskForm(task()), tasks: () => tasks(vault.text(HOMEWORK_NOTE_PATH)) }
  }

  it('writes only the changed fields', async () => {
    const page = open()
    phoneTask(page.backend, { notes: 'vom Handy', done: true, dueDate: '2027-01-19', priority: 'high' })
    expect(await page.save(page.actions, { title: 'Blatt 4' })).toBe(true)
    expect(page.tasks()).toMatchObject([{ title: 'Blatt 4', notes: 'vom Handy', done: true, dueDate: '2027-01-19', dueTime: '10:00', priority: 'high' }])
  })

  it('takes the date and the time together', async () => {
    const page = open()
    phoneTask(page.backend, { dueDate: '2027-01-19' })
    expect(await page.save(page.actions, { dueTime: '14:00' })).toBe(true)
    expect(page.tasks()).toMatchObject([{ dueDate: '2027-01-12', dueTime: '14:00' }])
  })

  it('says that the task was deleted elsewhere, and adds it back so that the deletion does not remove it again', async () => {
    const page = open()
    // The other device's clock is ahead.
    const deletedAt = new Date(Date.now() + 3_600_000).toISOString()
    phoneTasks(page.backend, (document) => ({ ...document, tasks: [], deletedTasks: [{ id: 't1', deletedAt }] }))
    const before = page.backend.writes
    expect(await page.save(page.actions, { title: 'Blatt 4' })).toBe(false)
    expect([page.failures, page.backend.writes, page.own().tasks]).toEqual([['gone'], before, []])
    expect(await page.save(page.actions, { title: 'Blatt 4' })).toBe(true)
    expect(page.tasks()).toMatchObject([{ id: 't1', title: 'Blatt 4', subject: 'Mathematik', done: false, createdAt: '2026-12-01T08:00:00.000Z' }])
    expect(Date.parse(page.tasks()[0].updatedAt)).toBeGreaterThan(Date.parse(deletedAt))
  })

  it('writes nothing when nothing was changed', async () => {
    const page = open()
    phoneTask(page.backend, { notes: 'vom Handy' })
    expect(await page.save(page.actions, {})).toBe(true)
    expect(page.backend.writes).toBe(0)
    expect(page.own().tasks[0].notes).toBe('vom Handy')
  })

  it('changes the same new task when the first answer was lost, and does not call it deleted', async () => {
    const vault = setup()
    const save = taskForm(null)
    expect(await save(vault.actions, { title: 'Neu' })).toBe(true)
    phoneTask(vault.backend, { notes: 'danach vom Handy' }, 'new')
    expect(await save(vault.actions, { title: 'Neu' })).toBe(true)
    expect(tasks(vault.text(HOMEWORK_NOTE_PATH))).toMatchObject([{ id: 'new', title: 'Neu', notes: 'danach vom Handy' }])
    expect(tasks(vault.text(HOMEWORK_NOTE_PATH))).toHaveLength(1)
  })
})

// ── Marks ────────────────────────────────────────────────────────────────────

const mark: OwnGrade = { id: 'o1', courseId: 'ALPHA', title: 'Aufsatz', mark: 4.5, weight: 1, date: '2026-12-01' }
const part = (id: string, value: number) => ({ id, title: `Teil ${id}`, mark: value, weight: 1 })
const group: CollectiveGrade = { id: 'c1', courseId: 'ALPHA', title: 'Vokabeln', date: '2026-12-01', weight: 1, parts: [part('a', 4), part('b', 5), part('c', 6)] }
const book = (patch: Partial<GradeBook> = {}) => serializeGradeBook({ own: [mark], collective: [group], adjustments: [{ targetId: 'g1', mark: 4, weight: null, excluded: false }], archivedCourseIds: [], ...patch })

describe('an open grade form', () => {
  const open = () => {
    const vault = setup({ [GRADE_BOOK_PATH]: book() })
    const read = () => parseGradeBook(vault.text(GRADE_BOOK_PATH))
    const phone = (change: (current: GradeBook) => GradeBook) => write(vault.backend, GRADE_BOOK_PATH, serializeGradeBook(change(read())))
    return { ...vault, read, phone }
  }

  it('writes only the changed fields of an own mark', async () => {
    const page = open()
    const session = formSession(mark, true)
    page.phone((current) => ({ ...current, own: [{ ...mark, title: 'vom Handy', weight: 2 }] }))
    expect(await page.actions.saveOwnGrade({ ...mark, mark: 5 }, session)).toBe(true)
    expect(page.read().own).toEqual([{ ...mark, title: 'vom Handy', weight: 2, mark: 5 }])
  })

  it('says that an own or collective mark was deleted elsewhere, and adds it back on the next save', async () => {
    const page = open()
    const own: FormSession<OwnGrade> = formSession(mark, true)
    const collective: CollectiveSession = formSession(group, true)
    page.phone((current) => ({ ...current, own: [], collective: [] }))
    const before = page.backend.writes
    expect(await page.actions.saveOwnGrade({ ...mark, mark: 5 }, own)).toBe(false)
    expect(await page.actions.saveCollective({ ...group, title: 'Neu' }, collective)).toBe(false)
    expect([page.failures, page.backend.writes]).toEqual([['gone', 'gone'], before])
    expect(await page.actions.saveOwnGrade({ ...mark, mark: 5 }, own)).toBe(true)
    expect(await page.actions.saveCollective({ ...group, title: 'Neu' }, collective)).toBe(true)
    expect(page.read().own).toEqual([{ ...mark, mark: 5 }])
    expect(page.read().collective).toEqual([{ ...group, title: 'Neu' }])
  })

  it('merges the partial tests one by one', async () => {
    const page = open()
    const session = formSession(group, true)
    // Elsewhere: b gets another mark, c is removed, d is added.
    page.phone((current) => ({ ...current, collective: [{ ...group, parts: [part('a', 4), part('b', 5.5), part('d', 3)] }] }))
    // In the form: a is changed, e is added.
    expect(await page.actions.saveCollective({ ...group, parts: [part('a', 4.5), part('b', 5), part('c', 6), part('e', 2)] }, session)).toBe(true)
    expect(page.read().collective[0].parts).toEqual([part('a', 4.5), part('b', 5.5), part('d', 3), part('e', 2)])
    // Saved again after a lost answer, with the new partial test taken out again.
    expect(await page.actions.saveCollective({ ...group, parts: [part('a', 4.5), part('b', 5), part('c', 6)] }, session)).toBe(true)
    expect(page.read().collective[0].parts).toEqual([part('a', 4.5), part('b', 5.5), part('d', 3)])
  })

  it('says when a partial test that was changed here was removed elsewhere', async () => {
    const page = open()
    const session = formSession(group, true)
    page.phone((current) => ({ ...current, collective: [{ ...group, parts: [part('a', 4), part('c', 6)] }] }))
    const next = { ...group, parts: [part('a', 4), part('b', 3), part('c', 6)] }
    expect(await page.actions.saveCollective(next, session)).toBe(false)
    expect(page.failures).toEqual(['gone'])
    expect(await page.actions.saveCollective(next, session)).toBe(true)
    expect(page.read().collective[0].parts).toEqual([part('a', 4), part('c', 6), part('b', 3)])
  })

  it('writes only the changed fields of an adjusted school mark', async () => {
    const page = open()
    const opened = { targetId: 'g1', mark: 4, weight: null, excluded: false }
    const session = formSession(opened, true)
    page.phone((current) => ({ ...current, adjustments: [{ ...opened, weight: 2 }] }))
    expect(await page.actions.saveAdjustment({ ...opened, excluded: true }, session)).toBe(true)
    expect(page.read().adjustments).toEqual([{ targetId: 'g1', mark: 4, weight: 2, excluded: true }])
  })

  it('keeps a school mark restored elsewhere except for what the form changed', async () => {
    const page = open()
    const opened = { targetId: 'g1', mark: 4, weight: null, excluded: false }
    const session = formSession(opened, true)
    page.phone((current) => ({ ...current, adjustments: [] }))
    expect(await page.actions.saveAdjustment(opened, session)).toBe(true)
    expect(page.read().adjustments).toEqual([])
    expect(await page.actions.saveAdjustment({ ...opened, excluded: true }, session)).toBe(true)
    expect(page.read().adjustments).toEqual([{ targetId: 'g1', mark: null, weight: null, excluded: true }])
  })
})
