// Recurring events: a series that began long before the visible range still shows its instances (C1), and an
// all-day instance ends on the right calendar day across a daylight-saving change (C5). Run with TZ=Europe/Zurich.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { createEvent, dateKey, emptyCalendarDocument, expandOccurrences } = await server.ssrLoadModule('/src/lib/calendarModel.ts')
  const document = (events) => ({ ...emptyCalendarDocument(), events })
  const calendarId = emptyCalendarDocument().calendars[0].id
  const make = (input) => createEvent({ calendarId, title: 'Serie', ...input })
  const keys = (occurrences) => occurrences.map((occurrence) => dateKey(occurrence.start))

  // C1: a daily series from three years ago, a week in the range.
  for (const recurrence of ['daily', 'weekly', 'monthly', 'yearly']) {
    const old = make({ start: new Date(2023, 0, 5, 9, 0), end: new Date(2023, 0, 5, 10, 0), recurrence })
    const occurrences = expandOccurrences(document([old]), new Date(2026, 10, 23), new Date(2026, 10, 30))
    const expected = { daily: ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'], weekly: ['2026-11-26'], monthly: [], yearly: [] }[recurrence]
    assert.deepEqual(keys(occurrences), expected, `${recurrence}: a series from 2023 shows its instances`)
  }
  const monthly = make({ start: new Date(2023, 0, 31, 9, 0), end: new Date(2023, 0, 31, 10, 0), recurrence: 'monthly' })
  assert.deepEqual(keys(expandOccurrences(document([monthly]), new Date(2026, 1, 1), new Date(2026, 2, 1))), ['2026-02-28'], 'month-end clamping is unchanged')
  const yearly = make({ start: new Date(2020, 10, 25, 9, 0), end: new Date(2020, 10, 25, 10, 0), recurrence: 'yearly' })
  assert.deepEqual(keys(expandOccurrences(document([yearly]), new Date(2026, 10, 23), new Date(2026, 10, 30))), ['2026-11-25'])
  const spanning = make({ start: new Date(2023, 0, 5, 22, 0), end: new Date(2023, 0, 6, 2, 0), recurrence: 'daily' })
  const overnight = expandOccurrences(document([spanning]), new Date(2026, 10, 24, 0, 30), new Date(2026, 10, 24, 1, 0))
  assert.deepEqual(keys(overnight), ['2026-11-23'], 'an instance that began the evening before and still runs is shown')
  const bounded = { ...make({ start: new Date(2023, 0, 5, 9, 0), end: new Date(2023, 0, 5, 10, 0), recurrence: 'daily' }), recurrenceUntil: '2026-11-24' }
  assert.deepEqual(keys(expandOccurrences(document([bounded]), new Date(2026, 10, 23), new Date(2026, 10, 30))), ['2026-11-23', '2026-11-24'], 'the end date still applies')

  // C5: all-day instances end at the start of the next calendar day, also on the daylight-saving switch.
  const allDay = make({ start: new Date(2026, 2, 27), end: new Date(2026, 2, 28), allDay: true, recurrence: 'daily' })
  const days = expandOccurrences(document([allDay]), new Date(2026, 2, 28), new Date(2026, 2, 31))
  for (const occurrence of days) {
    assert.equal(occurrence.end.getHours(), 0, `${dateKey(occurrence.start)} ends at midnight`)
    assert.equal(dateKey(occurrence.end), dateKey(new Date(occurrence.start.getFullYear(), occurrence.start.getMonth(), occurrence.start.getDate() + 1)))
  }
  assert.equal(days.length, 3)
  // Timed series keep their wall-clock start across the daylight-saving switch (2027-03-28), also an event at 00:00,
  // and the 15-minute reminder of a 00:00 event fires on the evening before and once the day has begun.
  const wall = (date) => `${dateKey(date)} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  for (const [hour, label] of [[9, '09:00'], [0, '00:00'], [1, '01:00']]) {
    const series = make({ start: new Date(2027, 2, 20, hour, 0), end: new Date(2027, 2, 20, hour, 30), recurrence: 'daily' })
    const shown = expandOccurrences(document([series]), new Date(2027, 2, 26), new Date(2027, 2, 31))
    assert.equal(shown.length, 5, `${label}: five instances around the switch`)
    for (const occurrence of shown) assert.equal(wall(occurrence.start).slice(11), label, `${label} stays on the wall clock on ${dateKey(occurrence.start)}`)
  }
  const { dueReminders } = await server.ssrLoadModule('/src/lib/calendarReminders.ts')
  const midnight = make({ start: new Date(2027, 2, 28, 0, 0), end: new Date(2027, 2, 28, 1, 0), recurrence: 'none' })
  assert.equal(dueReminders(document([midnight]), new Date(2027, 2, 27, 23, 50)).length, 1, 'a 00:00 event is announced at 23:50 the evening before')
  assert.equal(dueReminders(document([midnight]), new Date(2027, 2, 28, 0, 0)).length, 1, 'and at 00:00')
  assert.equal(dueReminders(document([midnight]), new Date(2027, 2, 28, 0, 5)).length, 0, 'but not once it has started')

  // Beta8 #5: a series-scope move onto another weekday moves the weekday list with the start. Before the fix the
  // master start shifted but recurrenceDays stayed, so the first occurrence vanished and nothing moved.
  const { moveOccurrence, saveOccurrenceEdit, nthWeekdayDay, wallKey } = await server.ssrLoadModule('/src/lib/calendarModel.ts')
  const stamps = (document, from, to) => expandOccurrences(document, from, to).map((item) => `${dateKey(item.start)} ${wallKey(item.start).slice(11)}`)
  const weekly = (start, extra = {}) => ({ ...make({ start, end: new Date(start.getTime() + 3_600_000), recurrence: 'weekly' }), ...extra })
  {
    const event = weekly(new Date(2026, 0, 5, 10, 0), { recurrenceDays: [1, 3] })
    const before = stamps(document([event]), new Date(2026, 0, 1), new Date(2026, 0, 23))
    assert.deepEqual(before, ['2026-01-05 10:00', '2026-01-07 10:00', '2026-01-12 10:00', '2026-01-14 10:00', '2026-01-19 10:00', '2026-01-21 10:00'])
    const moved = moveOccurrence(document([event]), `${event.id}@2026-01-07`, new Date(2026, 0, 8, 10, 0), 'series')
    assert.deepEqual(moved.events[0].recurrenceDays, [2, 4])
    assert.deepEqual(stamps(moved, new Date(2026, 0, 1), new Date(2026, 0, 23)),
      ['2026-01-06 10:00', '2026-01-08 10:00', '2026-01-13 10:00', '2026-01-15 10:00', '2026-01-20 10:00', '2026-01-22 10:00'])
    // Moving back a whole week keeps the weekdays; moving Monday onto Sunday wraps the list across the week edge.
    const week = moveOccurrence(document([event]), `${event.id}@2026-01-07`, new Date(2026, 0, 14, 10, 0), 'series')
    assert.deepEqual(week.events[0].recurrenceDays, [1, 3])
    const sunday = moveOccurrence(document([event]), `${event.id}@2026-01-05`, new Date(2026, 0, 4, 10, 0), 'series')
    assert.deepEqual(sunday.events[0].recurrenceDays, [0, 2])
    assert.deepEqual(stamps(sunday, new Date(2026, 0, 1), new Date(2026, 0, 12)), ['2026-01-04 10:00', '2026-01-06 10:00', '2026-01-11 10:00'])
    // The popover path (saveOccurrenceEdit, series scope) rotates the same way, unless the rule itself was edited.
    const edited = saveOccurrenceEdit(document([event]), `${event.id}@2026-01-07`, { ...event, start: '2026-01-08T10:00', end: '2026-01-08T11:00' }, 'series')
    assert.deepEqual(edited.events[0].recurrenceDays, [2, 4])
    const ruled = saveOccurrenceEdit(document([event]), `${event.id}@2026-01-07`, { ...event, start: '2026-01-08T10:00', end: '2026-01-08T11:00', recurrenceDays: [4] }, 'series')
    assert.deepEqual(ruled.events[0].recurrenceDays, [4], 'an explicitly edited weekday list is kept')
  }
  // The same move over the daylight-saving changes (2026-03-29 and 2026-10-25) keeps 10:00 wall time.
  {
    const spring = weekly(new Date(2026, 2, 23, 10, 0), { recurrenceDays: [1, 3] })
    const moved = moveOccurrence(document([spring]), `${spring.id}@2026-03-25`, new Date(2026, 2, 26, 10, 0), 'series')
    assert.deepEqual(stamps(moved, new Date(2026, 2, 23), new Date(2026, 3, 4)),
      ['2026-03-24 10:00', '2026-03-26 10:00', '2026-03-31 10:00', '2026-04-02 10:00'])
    const autumn = weekly(new Date(2026, 9, 19, 10, 0), { recurrenceDays: [1, 3] })
    const back = moveOccurrence(document([autumn]), `${autumn.id}@2026-10-21`, new Date(2026, 9, 22, 10, 0), 'series')
    assert.deepEqual(stamps(back, new Date(2026, 9, 19), new Date(2026, 10, 1)),
      ['2026-10-20 10:00', '2026-10-22 10:00', '2026-10-27 10:00', '2026-10-29 10:00'])
  }
  // Monthly month-day lists shift by the day-of-month delta, clamped to 1..31 and to short months.
  {
    const monthly = { ...make({ start: new Date(2026, 0, 15, 10, 0), end: new Date(2026, 0, 15, 11, 0), recurrence: 'monthly' }), recurrenceMonthDays: [15, 31] }
    const moved = moveOccurrence(document([monthly]), `${monthly.id}@2026-01-15`, new Date(2026, 0, 16, 10, 0), 'series')
    assert.deepEqual(moved.events[0].recurrenceMonthDays, [16, 31])
    assert.deepEqual(stamps(moved, new Date(2026, 0, 1), new Date(2026, 2, 1)),
      ['2026-01-16 10:00', '2026-01-31 10:00', '2026-02-16 10:00', '2026-02-28 10:00'])
  }

  // Beta8 #4 (model side): nth weekdays of the month, with the -1 ordinal, month ends and the DST months.
  assert.equal(nthWeekdayDay(2026, 1, { n: -1, weekday: 1 }), 23, 'last Monday of February 2026')
  assert.equal(nthWeekdayDay(2026, 0, { n: -1, weekday: 5 }), 30, 'last Friday of January 2026')
  assert.equal(nthWeekdayDay(2026, 1, { n: 5, weekday: 1 }), 23, 'a missing fifth Monday clamps to the last one')
  assert.equal(nthWeekdayDay(2026, 2, { n: 1, weekday: 0 }), 1, 'first Sunday of March 2026 is the 1st')
  const nthSeries = (start, entries) => ({ ...make({ start, end: new Date(start.getTime() + 3_600_000), recurrence: 'monthly' }), recurrenceNthWeekdays: entries })
  {
    const last = nthSeries(new Date(2026, 2, 29, 10, 0), [{ n: -1, weekday: 0 }])
    assert.deepEqual(stamps(document([last]), new Date(2026, 2, 1), new Date(2026, 11, 1)), [
      '2026-03-29 10:00', '2026-04-26 10:00', '2026-05-31 10:00', '2026-06-28 10:00', '2026-07-26 10:00',
      '2026-08-30 10:00', '2026-09-27 10:00', '2026-10-25 10:00', '2026-11-29 10:00',
    ], 'last Sunday: the March and October switch days keep the wall clock')
    const second = nthSeries(new Date(2026, 0, 12, 9, 0), [{ n: 2, weekday: 1 }])
    assert.deepEqual(stamps(document([second]), new Date(2026, 0, 1), new Date(2026, 4, 1)),
      ['2026-01-12 09:00', '2026-02-09 09:00', '2026-03-09 09:00', '2026-04-13 09:00'])
    const lastFriday = nthSeries(new Date(2026, 0, 30, 9, 0), [{ n: -1, weekday: 5 }])
    assert.deepEqual(stamps(document([lastFriday]), new Date(2026, 0, 1), new Date(2026, 5, 30)),
      ['2026-01-30 09:00', '2026-02-27 09:00', '2026-03-27 09:00', '2026-04-24 09:00', '2026-05-29 09:00', '2026-06-26 09:00'])
    const everyOther = { ...second, recurrenceInterval: 2 }
    assert.deepEqual(stamps(document([everyOther]), new Date(2026, 0, 1), new Date(2026, 5, 1)), ['2026-01-12 09:00', '2026-03-09 09:00', '2026-05-11 09:00'])
    // A series move rewrites the single rule from the drop date: second Monday dragged to the second Tuesday.
    const moved = moveOccurrence(document([second]), `${second.id}@2026-02-09`, new Date(2026, 1, 10, 9, 0), 'series')
    assert.deepEqual(moved.events[0].recurrenceNthWeekdays, [{ n: 2, weekday: 2 }])
    assert.deepEqual(stamps(moved, new Date(2026, 0, 1), new Date(2026, 3, 1)), ['2026-01-13 09:00', '2026-02-10 09:00', '2026-03-10 09:00'])
  }
  console.log('check-calendar-recurrence: ok')
} finally {
  await server.close()
}
