// Calendar model + ICS interop regressions found in the legacy-lib review. Run with TZ=Europe/Zurich.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const model = await server.ssrLoadModule('/src/lib/calendarModel.ts')
  const ics = await server.ssrLoadModule('/src/lib/icsCalendar.ts')
  const { emptyCalendarDocument, expandOccurrences, wallKey, skipOccurrence } = model
  const doc = emptyCalendarDocument()
  const calendarId = doc.calendars[0].id
  const wrap = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flat(), 'END:VCALENDAR'].join('\r\n')

  // A VALARM inside an event has its own DESCRIPTION (Google writes "This is an event reminder"); it is not the notes.
  const alarm = wrap([
    'BEGIN:VEVENT', 'DTSTART:20261103T100000Z', 'DTEND:20261103T110000Z', 'UID:alarm1@x', 'SUMMARY:Dentist',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:This is an event reminder', 'TRIGGER:-PT10M', 'END:VALARM', 'END:VEVENT',
  ])
  const alarmEvent = ics.applyIcsImport(doc, alarm, calendarId).document.events[0]
  assert.equal(alarmEvent.notes, '', 'a VALARM description must not become the event notes')
  const alarmFirst = wrap([
    'BEGIN:VEVENT', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'SUMMARY:Alarm title', 'TRIGGER:-PT5M', 'END:VALARM',
    'DTSTART:20261103T100000Z', 'DTEND:20261103T110000Z', 'UID:alarm2@x', 'SUMMARY:Real title', 'DESCRIPTION:Real notes', 'END:VEVENT',
  ])
  const alarmFirstEvent = ics.applyIcsImport(doc, alarmFirst, calendarId).document.events[0]
  assert.equal(alarmFirstEvent.title, 'Real title')
  assert.equal(alarmFirstEvent.notes, 'Real notes')

  // A quoted parameter may contain a colon (ALTREP/URL); the value starts after the first unquoted colon.
  const altrep = wrap([
    'BEGIN:VEVENT', 'DTSTART:20261103T100000Z', 'DTEND:20261103T110000Z', 'UID:alt@x', 'SUMMARY:Lab',
    'LOCATION;ALTREP="https://example.org/room":Room 4', 'END:VEVENT',
  ])
  assert.equal(ics.applyIcsImport(doc, altrep, calendarId).document.events[0].location, 'Room 4', 'a colon inside a quoted parameter is not the value separator')

  // Export: a timed series must skip days with a date-time EXDATE and end with a date-time UNTIL (RFC 5545 value types
  // follow DTSTART); Google and Outlook ignore a DATE EXDATE on a timed series, so skipped days come back.
  const weekly = wrap([
    'BEGIN:VEVENT', 'DTSTART;TZID=Europe/Zurich:20261103T100000', 'DTEND;TZID=Europe/Zurich:20261103T110000',
    'RRULE:FREQ=WEEKLY;UNTIL=20261201T235959', 'EXDATE;TZID=Europe/Zurich:20261110T100000', 'UID:wk@x', 'SUMMARY:Standup', 'END:VEVENT',
  ])
  const weeklyDoc = ics.applyIcsImport(doc, weekly, calendarId).document
  const out = ics.exportIcs(weeklyDoc)
  assert.match(out, /EXDATE:20261110T100000/u, 'timed series: EXDATE carries the start time')
  assert.match(out, /UNTIL=20261201T235959/u, 'timed series: UNTIL is a date-time')
  const back = ics.applyIcsImport(emptyCalendarDocument(), out, calendarId).document
  const shown = (document) => expandOccurrences(document, new Date(2026, 9, 1), new Date(2026, 11, 31)).map((item) => wallKey(item.start))
  assert.deepEqual(shown(back), shown(weeklyDoc), 'export then import keeps the same instances')
  assert.deepEqual(shown(back), ['2026-11-03T10:00', '2026-11-17T10:00', '2026-11-24T10:00', '2026-12-01T10:00'])
  // All-day series keep date values.
  const allDay = wrap([
    'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20261103', 'DTEND;VALUE=DATE:20261104', 'RRULE:FREQ=DAILY;UNTIL=20261107', 'EXDATE;VALUE=DATE:20261105', 'UID:ad@x', 'SUMMARY:Camp', 'END:VEVENT',
  ])
  const allDayOut = ics.exportIcs(ics.applyIcsImport(doc, allDay, calendarId).document)
  assert.match(allDayOut, /EXDATE;VALUE=DATE:20261105/u)
  assert.match(allDayOut, /UNTIL=20261107(?!T)/u)

  // Skipping the only remaining instance of a series removes the series instead of leaving an invisible event.
  const twice = ics.applyIcsImport(doc, wrap([
    'BEGIN:VEVENT', 'DTSTART:20261103T100000Z', 'DTEND:20261103T110000Z', 'RRULE:FREQ=WEEKLY;COUNT=2', 'UID:two@x', 'SUMMARY:Pair', 'END:VEVENT',
  ]), calendarId).document
  const pairId = twice.events[0].id
  const first = skipOccurrence(twice, `${pairId}@2026-11-03`)
  assert.equal(first.events[0].start.slice(0, 10), '2026-11-10')
  assert.equal(first.events.length, 1)
  const last = skipOccurrence(first, `${pairId}@2026-11-10`)
  assert.equal(last.events.length, 0, 'skipping the last instance deletes the series')
  console.log('calendar ics regression checks passed')
} finally {
  await server.close()
}
