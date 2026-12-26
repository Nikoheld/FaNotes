// A save in the browser loses nothing another client wrote: deletion marks (`deletedTasks`), fields this app does
// not know, and text a person wrote around the marker block. The task files here are made by the desktop's own code.
import { describe, expect, it } from 'vitest'
import { loadHomeworkMarkdown, removeHomeworkTask, serializeHomeworkMarkdown, type HomeworkDocument as DesktopHomework, type HomeworkTask as DesktopTask } from '../../../fanotes/src/lib/homeworkStore'
import { createOwnActions } from '../src/vault/actions'
import { MemoryBackend } from '../src/vault/backend'
import { emptyOwn, type OwnData } from '../src/vault/own'
import { CALENDAR_NOTE_PATH, HOMEWORK_NOTE_PATH, emptyCalendar, loadCalendar, loadHomework, serializeCalendar, serializeHomework, textOf, type CalendarEvent } from '../src/vault/files'

const setup = (files: Record<string, string> = {}) => {
  const backend = new MemoryBackend(files)
  let own: OwnData = emptyOwn()
  const actions = createOwnActions(() => backend, (next) => { own = next }, () => own, { slot: '' })
  return { backend, actions, own: () => own, text: (path: string) => textOf(backend.files.get(path)?.bytes ?? null)! }
}

const task = (id: string, title = `Aufgabe ${id}`): DesktopTask => ({
  id, title, notes: '', subject: 'Mathematik', dueDate: '2026-11-12', dueTime: null, done: false, kind: 'homework', priority: 'normal',
  createdAt: '2026-11-01T08:00:00.000Z', updatedAt: '2026-11-01T08:00:00.000Z',
})
const mark = (id: string, deletedAt = '2026-11-02T09:00:00.000Z') => ({ id, deletedAt })
const desktopNote = (document: Partial<DesktopHomework> = {}) => serializeHomeworkMarkdown({ version: 1, tasks: [task('a')], deletedTasks: [mark('gone')], ...document })
const marksOnDisk = (markdown: string) => {
  const loaded = loadHomeworkMarkdown(markdown)
  if (!loaded.ok) throw new Error('the desktop cannot read the file')
  return loaded.document.deletedTasks
}

/** A note with the given text between the markers, without going through any writer. */
const rawNote = (kind: 'homework' | 'calendar', body: string, before = '', after = '\n') => `${before}<!-- fanotes-${kind}-v1\n${body}\n-->${after}`

describe('deletion marks in Hausaufgaben.md', () => {
  it('survive a tick, an edit and an add', async () => {
    const { actions, text } = setup({ [HOMEWORK_NOTE_PATH]: desktopNote() })
    expect(await actions.setTaskDone('a', true)).toBe(true)
    expect(marksOnDisk(text(HOMEWORK_NOTE_PATH))).toEqual([mark('gone')])
    await actions.saveTask({ title: 'Geändert' }, 'a')
    expect(marksOnDisk(text(HOMEWORK_NOTE_PATH))).toEqual([mark('gone')])
    await actions.saveTask({ title: 'Neu' })
    expect(marksOnDisk(text(HOMEWORK_NOTE_PATH))).toEqual([mark('gone')])
    await actions.addSchoolHomework({ id: 'h1', courseId: 'm', courseName: 'Mathematik', title: 'Blatt', description: '', dueDate: '2026-11-20', assignedDate: '' } as never)
    expect(marksOnDisk(text(HOMEWORK_NOTE_PATH))).toEqual([mark('gone')])
  })

  it('deleting a task writes a mark with the current time, and the next save keeps it', async () => {
    const { actions, text } = setup({ [HOMEWORK_NOTE_PATH]: desktopNote({ tasks: [task('a'), task('b')] }) })
    const before = Date.now()
    await actions.deleteTask('a')
    const marks = marksOnDisk(text(HOMEWORK_NOTE_PATH))!
    expect(marks.map((entry) => entry.id)).toEqual(['gone', 'a'])
    expect(marks[1].deletedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u)
    expect(Date.parse(marks[1].deletedAt)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(marks[1].deletedAt)).toBeLessThanOrEqual(Date.now())
    await actions.setTaskDone('b', true)
    expect(marksOnDisk(text(HOMEWORK_NOTE_PATH))!.map((entry) => entry.id)).toEqual(['gone', 'a'])
    expect(loadHomework(text(HOMEWORK_NOTE_PATH))!.tasks.map((entry) => entry.id)).toEqual(['b'])
  })

  it('a task saved again under a marked id keeps the mark, as on the desktop and the tablet', async () => {
    const { actions, text } = setup({ [HOMEWORK_NOTE_PATH]: desktopNote() })
    await actions.saveTask({ title: 'Wieder da' }, 'gone')
    expect(loadHomework(text(HOMEWORK_NOTE_PATH))!.tasks.map((entry) => entry.id)).toEqual(['a', 'gone'])
    expect(marksOnDisk(text(HOMEWORK_NOTE_PATH))).toEqual([mark('gone')])
  })

  it('deleting a task that is no longer in the file writes nothing and shows the fresh list', async () => {
    const { actions, backend, own } = setup({ [HOMEWORK_NOTE_PATH]: desktopNote() })
    expect(await actions.deleteTask('nobody')).toBe(true)
    expect(backend.writes).toBe(0)
    expect(own().tasks.map((entry) => entry.id)).toEqual(['a'])
    const missing = setup()
    await missing.actions.deleteTask('nobody')
    expect(missing.backend.files.size).toBe(0)
  })

  it('marks written by the desktop\'s own delete round-trip through the browser', () => {
    const start: DesktopHomework = { version: 1, tasks: [task('a'), task('b')], publishedIds: ['a', 'b'] }
    const desktop = serializeHomeworkMarkdown(removeHomeworkTask(start, 'b')!)
    const saved = serializeHomework(loadHomework(desktop)!, desktop)
    expect(marksOnDisk(saved)).toEqual(marksOnDisk(desktop))
    expect(saved).toContain(`],"publishedIds":["a","b"],"deletedTasks":[{"id":"b","deletedAt":"${marksOnDisk(desktop)![0].deletedAt}"}]\n}\n-->`)
    expect(serializeHomework(loadHomework(saved)!, saved)).toBe(saved)
  })

  it('cleans marks exactly as the desktop does', () => {
    const long = 'x'.repeat(100)
    const entries = [
      null, 7, 'a', [], {}, { id: 'no-time' }, { id: '  ', deletedAt: '2026-11-02T09:00:00Z' }, { id: 'bad-time', deletedAt: 'gestern' },
      { id: 5, deletedAt: '2026-11-02T09:00:00Z' }, { id: 'n', deletedAt: 5 },
      { id: ' twice ', deletedAt: '2026-11-02T09:00:00Z', note: 'dropped' }, { id: 'other', deletedAt: '2026-11-02' },
      { id: 'twice', deletedAt: '2026-11-05T09:00:00Z' }, { id: 'twice', deletedAt: '2026-11-03T09:00:00Z' }, { id: long, deletedAt: '2026-11-02T09:00:00+01:00' },
    ]
    const many = Array.from({ length: 520 }, (_, index) => ({ id: `m${index}`, deletedAt: '2026-11-02T09:00:00Z' }))
    for (const deletedTasks of [entries, many, [...many, ...entries], 'kaputt', { id: 'a' }, [], [null]]) {
      const raw = rawNote('homework', JSON.stringify({ version: 1, tasks: [], deletedTasks }))
      const web = loadHomework(raw)!
      expect(web).not.toBeNull()
      expect(web.deletedTasks).toEqual(marksOnDisk(raw))
      expect(marksOnDisk(serializeHomework(web, raw))).toEqual(marksOnDisk(raw))
    }
  })

  it('a file without marks is written byte for byte as before', () => {
    const before = '# Hausaufgaben\n\nDiese Notiz wird von der **Hausaufgaben-Ansicht** in FaNotes verwaltet.\nTrage Aufgaben und Termine dort ein – sie bleiben in deinem lokalen Vault.\n\n<!-- fanotes-homework-v1\n{\n  "version": 1,\n  "tasks": [\n{"id":"a","title":"Aufgabe a","notes":"","subject":"","dueDate":null,"dueTime":null,"done":false,"kind":"homework","priority":"normal","createdAt":"","updatedAt":""}\n  ],"publishedIds":["a"]\n}\n-->\n'
    expect(serializeHomework(loadHomework(before)!, before)).toBe(before)
    expect(serializeHomework(loadHomework(before)!)).toBe(before)
  })
})

const event = (patch: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'e1', calendarId: 'personal', title: 'Training', start: '2026-11-02T18:00', end: '2026-11-02T19:00', allDay: false, location: '', notes: '', notePath: '',
  recurrence: 'weekly', recurrenceUntil: null, exceptionDates: [], ...patch,
})
const REPEAT = '"recurrenceInterval":2,"recurrenceDays":[1,3]'
const calendarBody = (eventTail = `,${REPEAT},"reminder":{"minutes":[10],"text":"a>b"}`, calendarTail = ',"source":"ics"', rootTail = ',"settings":{"week":1}') =>
  `{"version":1,"calendars":[{"id":"personal","name":"Persönlich","color":"#7f6df2","visible":true${calendarTail}},{"id":"school","name":"Schule","color":"#3d8bfd","visible":true}],"events":[{"id":"e1","calendarId":"personal","title":"Training","start":"2026-11-02T18:00","end":"2026-11-02T19:00","allDay":false,"location":"","notes":"","notePath":"","recurrence":"weekly","recurrenceUntil":null,"exceptionDates":[]${eventTail}}]${rootTail}}`
const stored = (markdown: string) => {
  const match = /<!-- fanotes-calendar-v1\n([\s\S]*)\n-->/u.exec(markdown)!
  return JSON.parse(match[1]) as { events: Array<Record<string, unknown>>; calendars: Array<Record<string, unknown>>; settings?: unknown }
}
const UNKNOWN = { recurrenceInterval: 2, recurrenceDays: [1, 3], reminder: { minutes: [10], text: 'a>b' } }

describe('unknown fields', () => {
  it('of events, calendars and the document root survive every calendar change', async () => {
    const { actions, text } = setup({ [CALENDAR_NOTE_PATH]: rawNote('calendar', calendarBody()) })
    const kept = () => {
      const root = stored(text(CALENDAR_NOTE_PATH))
      expect(root.settings).toEqual({ week: 1 })
      expect(root.calendars[0].source).toBe('ics')
      expect(root.events.find((item) => item.id === 'e1')).toMatchObject(UNKNOWN)
    }
    await actions.saveEvent(event({ id: 'e2', title: 'Anderes', recurrence: 'none' }), null)
    kept()
    await actions.deleteEvent('e2')
    kept()
    await actions.addExam({ id: 'x1', title: 'Prüfung', start: '2026-11-20T08:00', end: '2026-11-20T09:00', room: '', comment: '' })
    kept()
    // The form hands over an event without the fields it does not show.
    await actions.saveEvent(event({ title: 'Training neu' }), 'e1@2026-11-02')
    kept()
    await actions.skipOccurrence('e1', '2026-11-16')
    kept()
    expect(text(CALENDAR_NOTE_PATH).split('-->')).toHaveLength(2)
  })

  it('a detached day keeps the unknown fields but no repeat fields', async () => {
    const { actions, text } = setup({ [CALENDAR_NOTE_PATH]: rawNote('calendar', calendarBody()) })
    await actions.saveEvent(event({ title: 'Nur heute', start: '2026-11-16T18:00', end: '2026-11-16T19:00' }), 'e1@2026-11-16')
    const [master, detached] = stored(text(CALENDAR_NOTE_PATH)).events
    expect(master).toMatchObject({ ...UNKNOWN, exceptionDates: ['2026-11-16'] })
    expect(detached).toMatchObject({ title: 'Nur heute', recurrence: 'none', reminder: UNKNOWN.reminder })
    expect(detached).not.toHaveProperty('recurrenceInterval')
    expect(detached).not.toHaveProperty('recurrenceDays')
  })

  it('a new kind of repeat drops the lists that no longer apply, as the desktop does', async () => {
    const save = async (recurrence: CalendarEvent['recurrence']) => {
      const { actions, text } = setup({ [CALENDAR_NOTE_PATH]: rawNote('calendar', calendarBody(`,${REPEAT},"recurrenceMonthDays":[2],"recurrenceNthWeekdays":[{"n":1,"weekday":1}]`)) })
      await actions.saveEvent(event({ recurrence }), 'e1@2026-11-02')
      return Object.keys(stored(text(CALENDAR_NOTE_PATH)).events[0]).filter((key) => key.startsWith('recurrence') && key !== 'recurrenceUntil').sort()
    }
    expect(await save('none')).toEqual(['recurrence'])
    expect(await save('daily')).toEqual(['recurrence', 'recurrenceInterval'])
    expect(await save('weekly')).toEqual(['recurrence', 'recurrenceDays', 'recurrenceInterval'])
    expect(await save('monthly')).toEqual(['recurrence', 'recurrenceInterval', 'recurrenceMonthDays', 'recurrenceNthWeekdays'])
  })

  it('deleting the first day of such a series does what the desktop does', async () => {
    // A day list keeps its start and skips the day; every second week moves on by two weeks.
    for (const [tail, expected] of [
      [',"recurrenceDays":[1,3]', { start: '2026-11-02T18:00', exceptionDates: ['2026-11-02'] }],
      [',"recurrenceInterval":2', { start: '2026-11-16T18:00', exceptionDates: [] }],
    ] as const) {
      const { actions, text } = setup({ [CALENDAR_NOTE_PATH]: rawNote('calendar', calendarBody(tail)) })
      await actions.skipOccurrence('e1', '2026-11-02')
      expect(stored(text(CALENDAR_NOTE_PATH)).events[0]).toMatchObject(expected)
    }
  })

  it('of the homework file\'s root survive a save', async () => {
    const note = rawNote('homework', '{"version":1,"tasks":[],"view":{"sort":"due"}}')
    const { actions, text } = setup({ [HOMEWORK_NOTE_PATH]: note })
    await actions.saveTask({ title: 'Neu' })
    expect(text(HOMEWORK_NOTE_PATH)).toContain('],"view":{"sort":"due"}\n}')
  })

  it('a calendar without them is written byte for byte as before', () => {
    const before = '# Kalender\n\nDiese Notiz wird von der **Kalender-Ansicht** in FaNotes verwaltet.\nTermine bleiben lokal in deinem Vault. Ziehe sie im Kalender — nicht in dieser Datei.\n\n<!-- fanotes-calendar-v1\n{\n  "version": 1,\n  "calendars": [\n{"id":"personal","name":"Persönlich","color":"#7f6df2","visible":true}\n  ],\n  "events": [\n{"id":"e1","calendarId":"personal","title":"Training","start":"2026-11-02T18:00","end":"2026-11-02T19:00","allDay":false,"location":"","notes":"","notePath":"","recurrence":"weekly","recurrenceUntil":null,"exceptionDates":[]}\n  ]\n}\n-->\n'
    expect(serializeCalendar(loadCalendar(before)!, before)).toBe(before)
    expect(serializeCalendar(loadCalendar(before)!)).toBe(before)
  })
})

describe('text outside the marker block', () => {
  const before = '---\ntags: [schule]\n---\n# Mein Plan\n\nEigener Text mit --> Pfeil.\n\n'
  const after = '\n\n## Darunter\n\n<!-- eigener Kommentar -->\nEnde ohne Zeilenumbruch'

  it('stays when a task or an event is saved, and only the block changes', async () => {
    const { actions, text } = setup({
      [HOMEWORK_NOTE_PATH]: rawNote('homework', '{"version":1,"tasks":[{"id":"a","title":"Pfeil --> hier"}]}', before, after),
      [CALENDAR_NOTE_PATH]: rawNote('calendar', calendarBody('', '', ''), before, after),
    })
    await actions.setTaskDone('a', true)
    await actions.saveEvent(event({ id: 'e2', recurrence: 'none' }), null)
    for (const path of [HOMEWORK_NOTE_PATH, CALENDAR_NOTE_PATH]) {
      const saved = text(path)
      expect(saved.startsWith(`${before}<!-- fanotes-`)).toBe(true)
      expect(saved.endsWith(`\n}\n-->${after}`)).toBe(true)
      expect(saved).not.toContain('Diese Notiz wird von der')
    }
    expect(loadHomework(text(HOMEWORK_NOTE_PATH))!.tasks[0]).toMatchObject({ title: 'Pfeil --> hier', done: true })
    expect(loadCalendar(text(CALENDAR_NOTE_PATH))!.events).toHaveLength(2)
  })

  it('a bare "-->" inside a string of the old block is not taken as its end', () => {
    const old = rawNote('homework', '{"version":1,"tasks":[{"id":"a","title":"1 --> 2"}]}', 'Davor\n', '\nDanach\n')
    const saved = serializeHomework(loadHomework(old)!, old)
    expect(saved.startsWith('Davor\n<!-- fanotes-homework-v1\n{\n')).toBe(true)
    expect(saved.endsWith('\n}\n-->\nDanach\n')).toBe(true)
    expect(saved.split('Danach')).toHaveLength(2)
    expect(saved.split('-->')).toHaveLength(2)
  })

  it('a file with text but no marker block keeps the text and gets the block at the end', async () => {
    for (const [written, joined] of [['Meine Liste:\n- Heft kaufen', '\n\n'], ['# Kalender\n', '\n'], ['Notiz\n\n', '']]) {
      const { actions, text } = setup({ [HOMEWORK_NOTE_PATH]: written, [CALENDAR_NOTE_PATH]: written })
      await actions.saveTask({ title: 'Neu' })
      await actions.saveEvent(event({ recurrence: 'none' }), null)
      expect(text(HOMEWORK_NOTE_PATH).startsWith(`${written}${joined}<!-- fanotes-homework-v1\n`)).toBe(true)
      expect(text(CALENDAR_NOTE_PATH).startsWith(`${written}${joined}<!-- fanotes-calendar-v1\n`)).toBe(true)
      expect(loadHomework(text(HOMEWORK_NOTE_PATH))!.tasks).toHaveLength(1)
      expect(loadCalendar(text(CALENDAR_NOTE_PATH))!.events).toHaveLength(1)
    }
  })

  it('a new or blank file gets the fixed heading', async () => {
    for (const files of [{}, { [HOMEWORK_NOTE_PATH]: ' \n\n', [CALENDAR_NOTE_PATH]: '' }] as Array<Record<string, string>>) {
      const { actions, text } = setup(files)
      await actions.saveTask({ title: 'Neu' })
      await actions.saveEvent(event({ recurrence: 'none' }), null)
      expect(text(HOMEWORK_NOTE_PATH).startsWith('# Hausaufgaben\n\nDiese Notiz')).toBe(true)
      expect(text(CALENDAR_NOTE_PATH).startsWith('# Kalender\n\nDiese Notiz')).toBe(true)
    }
    expect(serializeCalendar(emptyCalendar(), null)).toBe(serializeCalendar(emptyCalendar()))
  })
})
