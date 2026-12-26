// Repeating events on the website: the same days as the Kanti+ app (android/core CalendarEdit.kt) and the desktop
// (fanotes/src/lib/calendarModel.ts), whose own code reads the same file here. All data is made up.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { expandOccurrences, parseCalendarMarkdown, skipOccurrence as desktopSkip } from '../../../fanotes/src/lib/calendarModel'
import { vaultDe, vaultEn } from '../src/lib/i18n-vault'
import { dayMs, detachesOneDay, occurrenceSpans, repeatParts, ruleAfterSave, saveOccurrence, shiftTo, skipOccurrence, wallText, type EventSession } from '../src/vault/calendar'
import { formSession } from '../src/vault/edits'
import { emptyCalendar, serializeCalendar, type CalendarDocument, type CalendarEvent } from '../src/vault/files'

// Where the students are: the clocks change there, and the desktop's code counts in local time.
const zone = process.env.TZ
beforeAll(() => { process.env.TZ = 'Europe/Zurich' })
afterAll(() => { process.env.TZ = zone })

const event = (patch: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'e1', calendarId: 'personal', title: 'Training', start: '2027-01-05T18:00', end: '2027-01-05T19:00', allDay: false, location: '', notes: '', notePath: '',
  recurrence: 'weekly', recurrenceUntil: null, exceptionDates: [], ...patch,
})
const doc = (...events: CalendarEvent[]): CalendarDocument => ({ ...emptyCalendar(), events })

/** `day time title` of every occurrence in [from, to), as the website shows it. */
const shown = (document: CalendarDocument, from: string, to: string) => occurrenceSpans(document, dayMs(from)!, dayMs(to)!).map((span) => `${wallText(span.start).replace('T', ' ')} ${span.event.title}`)
const days = (value: CalendarEvent, from: string, to: string) => shown(doc(value), from, to).map((line) => line.slice(0, 10))

const pad = (value: number) => String(value).padStart(2, '0')
const local = (day: string) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)))
/** The same list from the desktop app's code, over the same file. */
const read = (document: CalendarDocument) => parseCalendarMarkdown(serializeCalendar(document))
const expanded = (document: ReturnType<typeof read>, from: string, to: string) => expandOccurrences(document, local(from), local(to))
  .map(({ start, event: item }) => `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())} ${pad(start.getHours())}:${pad(start.getMinutes())} ${item.title}`)
const onDesktop = (document: CalendarDocument, from: string, to: string) => expanded(read(document), from, to)

describe('the days of a repeating event', () => {
  it.each<[string, Partial<CalendarEvent>, string, string, string[]]>([
    ['every second week', { extra: { recurrenceInterval: 2 } }, '2027-01-01', '2027-02-10', ['01-05', '01-19', '02-02']],
    ['several weekdays; the start day is none of them', { extra: { recurrenceDays: [1, 4] } }, '2027-01-01', '2027-01-20', ['01-07', '01-11', '01-14', '01-18']],
    ['every second week on Monday and Sunday, weeks from Monday', { start: '2027-01-04T18:00', end: '2027-01-04T19:00', extra: { recurrenceInterval: 2, recurrenceDays: [0, 1] } }, '2027-01-01', '2027-01-31', ['01-04', '01-10', '01-18', '01-24']],
    ['the last Friday of a month', { start: '2027-01-29T18:00', end: '2027-01-29T19:00', recurrence: 'monthly', extra: { recurrenceNthWeekdays: [{ n: -1, weekday: 5 }] } }, '2027-01-01', '2027-05-01', ['01-29', '02-26', '03-26', '04-30']],
    ['the second Monday, from the middle of a month', { start: '2027-01-20T18:00', end: '2027-01-20T19:00', recurrence: 'monthly', extra: { recurrenceNthWeekdays: [{ n: 2, weekday: 1 }] } }, '2027-01-01', '2027-04-01', ['02-08', '03-08']],
    ['the 15th and 31st, clamped in a short month', { start: '2027-01-01T18:00', end: '2027-01-01T19:00', recurrence: 'monthly', extra: { recurrenceMonthDays: [15, 31] } }, '2027-01-01', '2027-05-01', ['01-15', '01-31', '02-15', '02-28', '03-15', '03-31', '04-15', '04-30']],
    ['every third day', { recurrence: 'daily', extra: { recurrenceInterval: 3 } }, '2027-01-01', '2027-01-15', ['01-05', '01-08', '01-11', '01-14']],
    ['every second month from a 31st', { start: '2027-01-31T18:00', end: '2027-01-31T19:00', recurrence: 'monthly', extra: { recurrenceInterval: 2 } }, '2027-01-01', '2027-06-01', ['01-31', '03-31', '05-31']],
    ['an end date and skipped days', { recurrenceUntil: '2027-01-18', exceptionDates: ['2027-01-11'], extra: { recurrenceDays: [1, 4] } }, '2027-01-01', '2027-02-01', ['01-07', '01-14', '01-18']],
    ['a daily event that began years ago', { start: '2024-01-01T18:00', end: '2024-01-01T19:00', recurrence: 'daily' }, '2027-01-04', '2027-01-07', ['01-04', '01-05', '01-06']],
  ])('%s', (_name, patch, from, to, expected) => {
    expect(days(event(patch), from, to).map((day) => day.slice(5))).toEqual(expected)
    expect(shown(doc(event(patch)), from, to)).toEqual(onDesktop(doc(event(patch)), from, to))
  })

  it('keeps its clock time when the clocks change', () => {
    const night = event({ start: '2027-03-21T02:30', end: '2027-03-21T03:30', extra: { recurrenceDays: [0] } })
    expect(shown(doc(night), '2027-03-21', '2027-04-05')).toEqual(['2027-03-21 02:30 Training', '2027-03-28 02:30 Training', '2027-04-04 02:30 Training'])
    const autumn = event({ start: '2027-10-24T18:00', end: '2027-10-24T19:00', extra: { recurrenceInterval: 2 } })
    expect(shown(doc(autumn), '2027-10-24', '2027-11-22')).toEqual(['2027-10-24 18:00 Training', '2027-11-07 18:00 Training', '2027-11-21 18:00 Training'])
  })

  // Many rules at once, against the desktop's code: every kind, interval, list, end date and skipped day.
  const random = (seed: number) => () => { seed = (seed * 48_271) % 2_147_483_647; return seed / 2_147_483_647 }
  const made = (count: number) => {
    const next = random(7)
    const pick = <T,>(values: readonly T[]) => values[Math.floor(next() * values.length)]
    const some = <T,>(values: readonly T[]) => [...new Set([pick(values), ...(next() < 0.5 ? [pick(values), pick(values)] : [])])]
    const day = () => `${pick(['2025', '2026', '2027'])}-${pad(1 + Math.floor(next() * 12))}-${pad(pick([1, 2, 7, 13, 15, 20, 26, 28]))}`
    return Array.from({ length: count }, (_value, index) => {
      const recurrence = pick(['daily', 'weekly', 'monthly', 'yearly'] as const)
      const start = next() < 0.1 ? pick(['2026-01-31', '2026-08-31', '2024-02-29']) : day()
      const time = `${pad(6 + Math.floor(next() * 15))}:${pick(['00', '15', '30'])}`
      const allDay = next() < 0.2
      const extra: Record<string, unknown> = {}
      if (next() < 0.6) extra.recurrenceInterval = pick([2, 3, 5])
      if (recurrence === 'weekly' && next() < 0.6) extra.recurrenceDays = some([0, 1, 2, 3, 4, 5, 6])
      if (recurrence === 'monthly' && next() < 0.4) extra.recurrenceMonthDays = some([1, 10, 28, 29, 30, 31])
      else if (recurrence === 'monthly' && next() < 0.6) extra.recurrenceNthWeekdays = some([{ n: 1, weekday: 1 }, { n: 2, weekday: 0 }, { n: 5, weekday: 4 }, { n: -1, weekday: 5 }, { n: -2, weekday: 6 }])
      return event({
        id: `r${index}`, title: `r${index}`, recurrence, allDay, extra,
        start: allDay ? start : `${start}T${time}`, end: allDay ? start : `${start}T${pad(Number(time.slice(0, 2)) + 1)}${time.slice(2)}`,
        recurrenceUntil: next() < 0.3 ? `2027-${pad(1 + Math.floor(next() * 12))}-15` : null,
        exceptionDates: next() < 0.3 ? [day(), start] : [],
      })
    })
  }
  const lines = (value: string[], allDay: boolean) => (allDay ? value.map((line) => line.replace(/ \d\d:\d\d /u, ' ')) : value)

  it('matches the desktop for 600 made-up rules', () => {
    for (const item of made(600)) {
      for (const [from, to] of [['2026-01-01', '2026-04-01'], ['2027-03-01', '2027-05-01'], ['2029-10-01', '2030-01-01']]) {
        expect(lines(shown(doc(item), from, to), item.allDay), `${JSON.stringify(item)} from ${from}`).toEqual(lines(onDesktop(doc(item), from, to), item.allDay))
      }
    }
  })

  it('skips a day, the first one too, like the desktop', () => {
    for (const item of made(400)) {
      const day = days(item, '2024-01-01', '2028-01-01')[0]
      if (!day) continue
      for (const skipped of new Set([item.start.slice(0, 10), day])) {
        const web = skipOccurrence(doc(item), item.id, skipped)
        const desktop = desktopSkip(read(doc(item)), `${item.id}@${skipped}`)
        // (Under 500 days: both stop a window after 500 repeats.)
        expect(lines(shown(web, '2026-01-01', '2027-01-01'), item.allDay), `${JSON.stringify(item)} without ${skipped}`)
          .toEqual(lines(expanded(desktop, '2026-01-01', '2027-01-01'), item.allDay))
      }
    }
  })
})

// ── A change on a later day of a series ──────────────────────────────────────

/** What the event form does when it opens on `day` of `stored` and then saves `changed`. */
const save = (document: CalendarDocument, day: string, changed: Partial<CalendarEvent>, stored = document.events[0]) => {
  const opened: CalendarEvent = { ...stored, ...shiftTo(stored, day) }
  const session: EventSession = { ...formSession(opened, true), oneDay: detachesOneDay(stored, day) }
  const { extra: _extra, ...fields } = opened
  const run = (into: CalendarDocument) => {
    const result = saveOccurrence(into, `${stored.id}@${day}`, { ...fields, ...changed }, 'copy', session)
    if (typeof result === 'string') throw new Error(result)
    return result
  }
  const first = run(document)
  // The answer of the first save was lost and the person saves again: nothing is written twice.
  expect(run(first).events).toEqual(first.events)
  return first
}
const weekly = event({ exceptionDates: ['2027-01-12', '2027-02-02'] })

describe('a repeat rule changed on a later day of a series (this and following)', () => {
  it('leaves the earlier days and repeats the new way from that day', () => {
    const result = save(doc(weekly), '2027-01-19', { recurrence: 'daily', recurrenceUntil: '2027-01-22' })
    expect(shown(result, '2027-01-01', '2027-03-01').map((line) => line.slice(0, 10))).toEqual(['2027-01-05', '2027-01-19', '2027-01-20', '2027-01-21', '2027-01-22'])
    expect(result.events).toMatchObject([{ id: 'e1', recurrence: 'weekly', recurrenceUntil: '2027-01-18' }, { id: 'copy', recurrence: 'daily', start: '2027-01-19T18:00' }])
    expect(shown(result, '2027-01-01', '2027-03-01')).toEqual(onDesktop(result, '2027-01-01', '2027-03-01'))
  })

  it('keeps the times the form showed for one day, also when the series was moved meanwhile', () => {
    const moved = doc({ ...weekly, start: '2027-01-05T20:00', end: '2027-01-05T21:00', notes: 'newer' })
    const result = save(moved, '2027-01-19', { title: 'Nur heute' }, weekly)
    expect(result.events[1]).toMatchObject({ title: 'Nur heute', notes: 'newer', start: '2027-01-19T18:00', end: '2027-01-19T19:00' })
  })

  it('writes the form\'s repeat rule as a whole, also when only the end date was changed', () => {
    const opened = event({ extra: { recurrenceDays: [2] } })
    const result = save(doc(event({ extra: { recurrenceDays: [2, 4], recurrenceInterval: 2, reminder: 5 } })), '2027-01-19', { recurrenceUntil: '2027-01-26' }, opened)
    expect(result.events).toHaveLength(1)
    expect(result.events[0]).toMatchObject({ recurrenceUntil: '2027-01-26' })
    expect(result.events[0].extra).toEqual({ recurrenceDays: [2], reminder: 5 })
  })

  it('only moves the end of the series when nothing but the end date changed', () => {
    const result = save(doc(weekly), '2027-01-19', { recurrenceUntil: '2027-01-26' })
    expect(result.events).toHaveLength(1)
    expect(days(result.events[0], '2027-01-01', '2027-03-01')).toEqual(['2027-01-05', '2027-01-19', '2027-01-26'])
  })

  it('takes the other changes for that day and the following ones, with the same weekdays, rhythm and skipped days', () => {
    const series = event({ extra: { recurrenceInterval: 2, recurrenceDays: [1, 4] }, exceptionDates: ['2027-02-04'] })
    const before = shown(doc(series), '2027-01-01', '2027-03-01')
    const result = save(doc(series), '2027-01-21', { title: 'Neu', recurrenceUntil: '2027-02-15' })
    expect(shown(result, '2027-01-01', '2027-03-01')).toEqual(before.filter((line) => line < '2027-02-16').map((line) => (line < '2027-01-21' ? line : line.replace('Training', 'Neu'))))
    expect(result.events[1]).toMatchObject({ exceptionDates: ['2027-02-04'], extra: { recurrenceInterval: 2, recurrenceDays: [1, 4] } })
  })

  it('does not make a series longer that was ended sooner elsewhere', () => {
    const ended = doc({ ...weekly, recurrenceUntil: '2027-01-05' })
    const result = save(ended, '2027-01-26', { recurrence: 'daily' }, weekly)
    expect(result.events[0].recurrenceUntil).toBe('2027-01-05')
  })

  it('ends the series when "never" is chosen: that day stays as a single event', () => {
    const result = save(doc(weekly), '2027-01-19', { recurrence: 'none' })
    expect(shown(result, '2027-01-01', '2027-03-01').map((line) => line.slice(0, 10))).toEqual(['2027-01-05', '2027-01-19'])
    expect(result.events).toMatchObject([{ id: 'e1' }, { id: 'copy', recurrence: 'none', recurrenceUntil: null, exceptionDates: [] }])
  })

  it('replaces the series itself when no day comes before', () => {
    const series = event({ extra: { recurrenceDays: [1, 4], reminder: 5 } })
    const result = save(doc(series), '2027-01-07', { recurrence: 'daily', recurrenceUntil: '2027-01-09' })
    expect(result.events).toMatchObject([{ id: 'e1', recurrence: 'daily', start: '2027-01-07T18:00', extra: { reminder: 5 } }])
    expect(result.events).toHaveLength(1)
    expect(result.events[0].extra).toEqual({ reminder: 5 })
  })

  it('moves the weekdays along when the day was moved', () => {
    const series = event({ start: '2027-01-07T18:00', end: '2027-01-07T19:00', extra: { recurrenceDays: [4] } })
    const result = save(doc(series), '2027-01-21', { start: '2027-01-22T18:00', end: '2027-01-22T19:00', recurrenceUntil: '2027-02-05' })
    expect(shown(result, '2027-01-01', '2027-03-01').map((line) => line.slice(0, 10))).toEqual(['2027-01-07', '2027-01-14', '2027-01-22', '2027-01-29', '2027-02-05'])
  })

  it('keeps the 31st of a monthly series that is split on a clamped day', () => {
    const series = event({ start: '2027-01-31T18:00', end: '2027-01-31T19:00', recurrence: 'monthly' })
    const result = save(doc(series), '2027-04-30', { title: 'Neu', recurrenceUntil: '2027-07-31' })
    expect(shown(result, '2027-01-01', '2028-01-01')).toEqual([
      '2027-01-31 18:00 Training', '2027-02-28 18:00 Training', '2027-03-31 18:00 Training', '2027-04-30 18:00 Neu', '2027-05-31 18:00 Neu', '2027-06-30 18:00 Neu', '2027-07-31 18:00 Neu',
    ])
  })

  it('still changes only that day when the rule was left alone', () => {
    const result = save(doc(weekly), '2027-01-19', { title: 'Nur heute' })
    expect(result.events).toMatchObject([{ id: 'e1', recurrenceUntil: null, exceptionDates: ['2027-01-12', '2027-02-02', '2027-01-19'] }, { id: 'copy', recurrence: 'none', title: 'Nur heute' }])
  })

  it('changes one day of a series with weekdays also on its first day', () => {
    const series = event({ start: '2027-01-04T18:00', end: '2027-01-04T19:00', extra: { recurrenceDays: [1, 4] } })
    const result = save(doc(series), '2027-01-04', { title: 'Nur heute' })
    expect(shown(result, '2027-01-01', '2027-01-12').map((line) => line.slice(17))).toEqual(['Nur heute', 'Training', 'Training'])
  })
})

// ── What the form says about a series ────────────────────────────────────────

describe('the repeat rule in words', () => {
  const words = (patch: Partial<CalendarEvent>) => {
    const parts = repeatParts(event(patch))!
    return [vaultDe.repeats(parts), vaultEn.repeats(parts)]
  }
  const monthly = (extra: Record<string, unknown>) => ({ recurrence: 'monthly' as const, extra })

  it.each<[Partial<CalendarEvent>, string, string]>([
    [{}, 'jede Woche', 'every week'],
    [{ recurrence: 'daily' }, 'jeden Tag', 'every day'],
    [{ recurrence: 'yearly' }, 'jedes Jahr', 'every year'],
    [{ extra: { recurrenceInterval: 2 } }, 'alle 2 Wochen', 'every 2 weeks'],
    [{ recurrence: 'daily', extra: { recurrenceInterval: 3 } }, 'alle 3 Tage', 'every 3 days'],
    [{ extra: { recurrenceDays: [4, 1] } }, 'jede Woche am Mo und Do', 'every week on Mon and Thu'],
    [{ extra: { recurrenceInterval: 2, recurrenceDays: [0, 2, 5] } }, 'alle 2 Wochen am Di, Fr und So', 'every 2 weeks on Tue, Fri and Sun'],
    [monthly({ recurrenceMonthDays: [31] }), 'am 31. jedes Monats', 'on the 31st of every month'],
    [monthly({ recurrenceMonthDays: [1, 2, 13] }), 'am 1., 2. und 13. jedes Monats', 'on the 1st, 2nd and 13th of every month'],
    [monthly({ recurrenceInterval: 2, recurrenceMonthDays: [3] }), 'alle 2 Monate am 3. des Monats', 'every 2 months on the 3rd'],
    [monthly({ recurrenceNthWeekdays: [{ n: -1, weekday: 5 }] }), 'am letzten Freitag des Monats', 'on the last Friday of the month'],
    // Weekdays of the month win over days of the month, as the days themselves do.
    [monthly({ recurrenceNthWeekdays: [{ n: 2, weekday: 1 }, { n: -2, weekday: 0 }], recurrenceMonthDays: [3] }), 'am vorletzten Sonntag und zweiten Montag des Monats', 'on the second to last Sunday and second Monday of the month'],
    [monthly({ recurrenceInterval: 3, recurrenceNthWeekdays: [{ n: 1, weekday: 3 }] }), 'alle 3 Monate am ersten Mittwoch', 'every 3 months on the first Wednesday'],
    // A field this page does not know: no guess.
    [{ extra: { recurrenceInterval: 2, recurrenceSetPosition: 1 } }, 'nach einer eigenen Regel', 'by its own rule'],
    // What the readers ignore is not named either.
    [{ extra: { recurrenceInterval: 1, recurrenceMonthDays: [3], reminder: 5 } }, 'jede Woche', 'every week'],
  ])('%j', (patch, de, en) => {
    expect(words(patch)).toEqual([`Wiederholt sich ${de}.`, `Repeats ${en}.`])
  })

  it('has nothing to say about a single event', () => expect(repeatParts(event({ recurrence: 'none' }))).toBeNull())

  /** The words of the form's note for a change of kind or end on `day`, beside what the save then writes. */
  const compare = (stored: CalendarEvent, day: string, changed: Partial<CalendarEvent>) => {
    const opened: CalendarEvent = { ...stored, ...shiftTo(stored, day) }
    const session: EventSession = { ...formSession(opened, true), oneDay: detachesOneDay(stored, day) }
    const { extra: _extra, ...fields } = opened
    const foretold = repeatParts(ruleAfterSave(stored, day, { ...fields, ...changed, title: '' }, session))
    expect(session.touched.size, 'a look is not a save').toBe(0)
    const written = save(doc(stored), day, changed, stored).events
    expect(foretold).toEqual(repeatParts(written.find((item) => item.id === 'copy') ?? written[0]))
    return foretold && vaultDe.repeats(foretold)
  }

  it('foretells what a save writes when the kind of repeat or the day is changed', () => {
    const days = event({ extra: { recurrenceInterval: 2, recurrenceDays: [2] } })
    expect(compare(days, '2027-01-05', { recurrence: 'monthly' })).toBe('Wiederholt sich alle 2 Monate.')
    expect(compare(days, '2027-01-19', { recurrence: 'daily' })).toBe('Wiederholt sich alle 2 Tage.')
    // Moved to Friday together with a new end: the weekday moves along.
    expect(compare(days, '2027-01-19', { start: '2027-01-22T18:00', end: '2027-01-22T19:00', recurrenceUntil: '2027-03-01' })).toBe('Wiederholt sich alle 2 Wochen am Fr.')
    // A monthly series split on a shortened day keeps its 31st.
    const last = event({ start: '2027-01-31T18:00', end: '2027-01-31T19:00', recurrence: 'monthly' })
    expect(compare(last, '2027-04-30', { recurrenceUntil: '2027-07-31', location: 'Halle 2' })).toBe('Wiederholt sich am 31. jedes Monats.')
    // Only the end date: the series itself stays as it is.
    expect(compare(last, '2027-04-30', { recurrenceUntil: '2027-07-31' })).toBe('Wiederholt sich jeden Monat.')
  })
})
