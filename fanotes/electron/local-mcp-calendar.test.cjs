'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { sanitizeCalendarDocument, expandOccurrences } = require('./local-mcp-vault.cjs')

const doc = (event) => sanitizeCalendarDocument({
  calendars: [{ id: 'personal', name: 'P' }],
  events: [{ id: 'e', calendarId: 'personal', title: 'T', end: undefined, allDay: false, location: '', notes: '', notePath: '', recurrenceUntil: null, exceptionDates: [], ...event }],
})
const days = (list) => list.map((item) => `${item.start.getFullYear()}-${String(item.start.getMonth() + 1).padStart(2, '0')}-${String(item.start.getDate()).padStart(2, '0')}`)

test('a daily series older than the loop guard still lists its occurrences', () => {
  const d = doc({ recurrence: 'daily', start: '2025-01-01T09:00', end: '2025-01-01T10:00' })
  const found = expandOccurrences(d, new Date(2026, 11, 8), new Date(2027, 11, 8))
  assert.equal(found.length, 365)
  assert.equal(days(found)[0], '2026-12-08')
})

test('recurrence interval is kept and applied', () => {
  const d = doc({ recurrence: 'weekly', recurrenceInterval: 2, start: '2026-12-07T09:00', end: '2026-12-07T10:00' })
  assert.equal(d.events[0].recurrenceInterval, 2)
  assert.deepEqual(days(expandOccurrences(d, new Date(2026, 11, 7), new Date(2027, 0, 5))), ['2026-12-07', '2026-12-21', '2027-01-04'])
})

test('weekday lists expand to every listed weekday', () => {
  const d = doc({ recurrence: 'weekly', recurrenceDays: [3, 1], start: '2026-12-07T09:00', end: '2026-12-07T10:00' })
  assert.deepEqual(d.events[0].recurrenceDays, [1, 3])
  assert.deepEqual(days(expandOccurrences(d, new Date(2026, 11, 7), new Date(2026, 11, 22))), ['2026-12-07', '2026-12-09', '2026-12-14', '2026-12-16', '2026-12-21'])
})

test('month-day lists expand to every listed day, interval skips months', () => {
  const d = doc({ recurrence: 'monthly', recurrenceMonthDays: [1, 15], recurrenceInterval: 2, start: '2026-12-01T09:00', end: '2026-12-01T10:00' })
  assert.deepEqual(days(expandOccurrences(d, new Date(2026, 11, 1), new Date(2027, 3, 1))), ['2026-12-01', '2026-12-15', '2027-02-01', '2027-02-15'])
})

test('lists are dropped for the wrong frequency and invalid values are ignored', () => {
  const d = doc({ recurrence: 'daily', recurrenceDays: [1], recurrenceMonthDays: [3], recurrenceInterval: 1, start: '2026-12-07T09:00', end: '2026-12-07T10:00' })
  assert.equal(d.events[0].recurrenceDays, undefined)
  assert.equal(d.events[0].recurrenceMonthDays, undefined)
  assert.equal(d.events[0].recurrenceInterval, undefined)
})
