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
  console.log('check-calendar-recurrence: ok')
} finally {
  await server.close()
}
