// ICS import with real-world feeds: Google, Outlook/Exchange (Windows zone names), Apple and a school feed.
// Moved/cancelled instances, INTERVAL/COUNT/BYDAY/BYMONTHDAY, TZID, our own UID round trip. Run with TZ=Europe/Zurich.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const model = await server.ssrLoadModule('/src/lib/calendarModel.ts')
  const ics = await server.ssrLoadModule('/src/lib/icsCalendar.ts')
  const { dateKey, emptyCalendarDocument, expandOccurrences, createEvent, wallKey } = model
  const doc = emptyCalendarDocument()
  const calendarId = doc.calendars[0].id
  const wrap = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flat(), 'END:VCALENDAR'].join('\r\n')
  const shown = (document, from, to) => expandOccurrences(document, new Date(...from), new Date(...to))
    .map((item) => `${item.key.split('@')[1]} ${wallKey(item.start).slice(11)}`)
  const importInto = (document, text) => ics.applyIcsImport(document, text, calendarId)

  // N1-T1 / N1-T2: Google weekly series, one instance cancelled, one moved.
  const google = wrap(
    [
      'BEGIN:VEVENT', 'DTSTART;TZID=Europe/Zurich:20261103T100000', 'DTEND;TZID=Europe/Zurich:20261103T110000',
      'RRULE:FREQ=WEEKLY;COUNT=5;BYDAY=TU', 'DTSTAMP:20261101T000000Z', 'UID:abc123@google.com', 'SUMMARY:Standup',
      'STATUS:CONFIRMED', 'END:VEVENT',
    ],
    [
      'BEGIN:VEVENT', 'DTSTART;TZID=Europe/Zurich:20261111T140000', 'DTEND;TZID=Europe/Zurich:20261111T150000',
      'RECURRENCE-ID;TZID=Europe/Zurich:20261110T100000', 'UID:abc123@google.com', 'SUMMARY:Standup (moved)', 'STATUS:CONFIRMED', 'END:VEVENT',
    ],
    [
      'BEGIN:VEVENT', 'DTSTART;TZID=Europe/Zurich:20261117T100000', 'DTEND;TZID=Europe/Zurich:20261117T110000',
      'RECURRENCE-ID;TZID=Europe/Zurich:20261117T100000', 'UID:abc123@google.com', 'SUMMARY:Standup', 'STATUS:CANCELLED', 'END:VEVENT',
    ],
  )
  const googleDoc = importInto(doc, google).document
  assert.deepEqual(shown(googleDoc, [2026, 10, 1], [2026, 11, 31]), ['2026-11-03 10:00', '2026-11-11 14:00', '2026-11-24 10:00', '2026-12-01 10:00'], 'cancelled + moved instances keep the series (T1, T2)')
  assert.equal(googleDoc.events.length, 2, 'series + one moved copy')
  const again = importInto(googleDoc, google)
  assert.equal(again.document.events.length, 2, 're-import does not duplicate')
  assert.deepEqual(shown(again.document, [2026, 10, 1], [2026, 11, 31]), shown(googleDoc, [2026, 10, 1], [2026, 11, 31]))
  // Only the series + a cancel of the moved copy later on.
  const cancelMoved = wrap(['BEGIN:VEVENT', 'DTSTART;TZID=Europe/Zurich:20261111T140000', 'RECURRENCE-ID;TZID=Europe/Zurich:20261110T100000', 'UID:abc123@google.com', 'SUMMARY:x', 'STATUS:CANCELLED', 'END:VEVENT'])
  const afterCancel = importInto(googleDoc, cancelMoved).document
  assert.deepEqual(shown(afterCancel, [2026, 10, 1], [2026, 11, 31]), ['2026-11-03 10:00', '2026-11-24 10:00', '2026-12-01 10:00'], 'cancelling a moved instance removes the copy, keeps the series')

  // N1-T3: biweekly, COUNT, BYDAY lists, BYMONTHDAY.
  const one = (rule, start = 'DTSTART:20261103T080000') => ics.importIcs(wrap(['BEGIN:VEVENT', 'UID:r1', 'SUMMARY:R', start, 'DTEND:' + start.split(':')[1].replace('T08', 'T09'), rule, 'END:VEVENT']), calendarId)[0]
  const days = (event, from, to) => shown({ ...doc, events: [event] }, from, to).map((entry) => entry.split(' ')[0])
  const biweekly = one('RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3')
  assert.deepEqual(days(biweekly, [2026, 10, 1], [2027, 1, 1]), ['2026-11-03', '2026-11-17', '2026-12-01'], 'INTERVAL and COUNT (T3)')
  const mwf = one('RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=5', 'DTSTART:20261104T080000')
  assert.deepEqual(days(mwf, [2026, 10, 1], [2026, 11, 20]), ['2026-11-04', '2026-11-06', '2026-11-09', '2026-11-11', '2026-11-13'], 'BYDAY list starting mid-week')
  const biMonWed = one('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20261201', 'DTSTART:20261104T080000')
  assert.deepEqual(days(biMonWed, [2026, 10, 1], [2026, 11, 31]), ['2026-11-04', '2026-11-16', '2026-11-18', '2026-11-30'], 'interval 2 with weekdays')
  assert.equal(biMonWed.recurrenceUntil, '2026-12-01', 'a date UNTIL is inclusive')
  const monthDays = one('RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15;COUNT=4', 'DTSTART:20261101T080000')
  assert.deepEqual(days(monthDays, [2026, 10, 1], [2027, 2, 1]), ['2026-11-01', '2026-11-15', '2026-12-01', '2026-12-15'], 'BYMONTHDAY')
  assert.deepEqual(days(one('RRULE:FREQ=DAILY;INTERVAL=3;COUNT=3'), [2026, 10, 1], [2026, 11, 31]), ['2026-11-03', '2026-11-06', '2026-11-09'])

  // N1-T4: Outlook / Exchange with Windows zone names; UTC and Z; EXDATE with TZID.
  const outlook = wrap(
    ['BEGIN:VEVENT', 'UID:040000008200E00074C5B7101A82E008', 'SUMMARY:Sync', 'DTSTART;TZID=Eastern Standard Time:20261116T090000', 'DTEND;TZID=Eastern Standard Time:20261116T100000',
      'RRULE:FREQ=WEEKLY;BYDAY=MO', 'EXDATE;TZID=Eastern Standard Time:20261123T090000', 'END:VEVENT'],
    ['BEGIN:VEVENT', 'UID:o2', 'SUMMARY:Berlin', 'DTSTART;TZID="W. Europe Standard Time":20260701T100000', 'DTEND;TZID="W. Europe Standard Time":20260701T110000', 'END:VEVENT'],
    ['BEGIN:VEVENT', 'UID:o3', 'SUMMARY:Utc', 'DTSTART;TZID=UTC:20261116T090000', 'DTEND;TZID=UTC:20261116T100000', 'END:VEVENT'],
  )
  const outlookEvents = ics.importIcs(outlook, calendarId)
  assert.equal(outlookEvents[0].start, '2026-11-16T15:00', 'Eastern 09:00 is 15:00 in Zurich in November (T4)')
  assert.deepEqual(outlookEvents[0].exceptionDates, ['2026-11-23'], 'EXDATE with TZID')
  assert.equal(outlookEvents[1].start, '2026-07-01T10:00', 'W. Europe equals Zurich')
  assert.equal(outlookEvents[2].start, '2026-11-16T10:00', 'TZID=UTC')
  const usSummer = ics.importIcs(wrap(['BEGIN:VEVENT', 'UID:o4', 'SUMMARY:La', 'DTSTART;TZID=Pacific Standard Time:20260715T090000', 'DTEND;TZID=Pacific Standard Time:20260715T100000', 'END:VEVENT']), calendarId)[0]
  assert.equal(usSummer.start, '2026-07-15T18:00', 'daylight saving applies in the named zone')
  const unknownZone = ics.importIcs(wrap(['BEGIN:VEVENT', 'UID:o5', 'SUMMARY:?', 'DTSTART;TZID=Custom Zone:20261116T090000', 'DTEND;TZID=Custom Zone:20261116T100000', 'END:VEVENT']), calendarId)[0]
  assert.equal(unknownZone.start, '2026-11-16T09:00', 'an unknown zone stays floating')

  // Apple: all-day, X-WR-TIMEZONE, ordinary weekly with TZID.
  const apple = wrap(
    ['BEGIN:VEVENT', 'UID:APPLE-1', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20261224', 'DTEND;VALUE=DATE:20261227', 'END:VEVENT'],
    ['BEGIN:VEVENT', 'UID:APPLE-2', 'SUMMARY:Choir', 'DTSTART;TZID=Europe/Zurich:20261105T190000', 'DTEND;TZID=Europe/Zurich:20261105T203000', 'RRULE:FREQ=WEEKLY;UNTIL=20261119T180000Z', 'END:VEVENT'],
  )
  const appleEvents = ics.importIcs(apple, calendarId)
  assert.equal(appleEvents[0].allDay, true)
  assert.equal(appleEvents[0].end, '2026-12-26')
  assert.deepEqual(days(appleEvents[1], [2026, 10, 1], [2026, 11, 31]), ['2026-11-05', '2026-11-12', '2026-11-19'])

  // School feed (schulnetz style): floating times, German text, weekly lessons with INTERVAL.
  const school = wrap(
    ['BEGIN:VEVENT', 'UID:schulnetz-77-1', 'SUMMARY:Mathematik\\, Klasse 3a', 'LOCATION:Raum 204', 'DTSTART:20261102T081500', 'DTEND:20261102T090000', 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;COUNT=4', 'END:VEVENT'],
  )
  const schoolEvent = ics.importIcs(school, calendarId)[0]
  assert.equal(schoolEvent.title, 'Mathematik, Klasse 3a')
  assert.deepEqual(days(schoolEvent, [2026, 10, 1], [2027, 0, 31]), ['2026-11-02', '2026-11-16', '2026-11-30', '2026-12-14'])

  // N1-T5: our own export round-trips with the same ids; user events survive; no duplicates.
  const own = createEvent({ calendarId, title: 'Mine', start: new Date(2026, 10, 5, 9, 0), end: new Date(2026, 10, 5, 10, 0), recurrence: 'weekly' })
  const ownRecurring = { ...own, recurrenceInterval: 2, recurrenceDays: [1, 3], exceptionDates: ['2026-11-18'] }
  const user = createEvent({ calendarId, title: 'User only', start: new Date(2026, 10, 6, 9, 0), end: new Date(2026, 10, 6, 10, 0) })
  const base = { ...doc, events: [ownRecurring, user] }
  const exported = ics.exportIcs(base)
  const imported = importInto(base, exported)
  assert.equal(imported.document.events.length, 2, 'export then import does not duplicate (T5)')
  assert.equal(imported.updated, 2)
  const reread = ics.importIcs(exported, calendarId).find((event) => event.title === 'Mine')
  assert.equal(reread.id, ownRecurring.id)
  assert.equal(reread.recurrenceInterval, 2)
  assert.deepEqual(reread.recurrenceDays, [1, 3])
  assert.deepEqual(shown({ ...doc, events: [reread] }, [2026, 10, 1], [2026, 11, 31]), shown({ ...doc, events: [ownRecurring] }, [2026, 10, 1], [2026, 11, 31]), 'same instances after a round trip')
  const withUser = importInto({ ...base, events: [...base.events] }, google)
  assert.ok(withUser.document.events.some((event) => event.id === user.id), 'user-created events survive an import')

  // Stored events without the new fields behave as before.
  assert.deepEqual(days(createEvent({ calendarId, title: 'Old', start: new Date(2026, 10, 3, 8), end: new Date(2026, 10, 3, 9), recurrence: 'weekly' }), [2026, 10, 1], [2026, 10, 20]), ['2026-11-03', '2026-11-10', '2026-11-17'])
  const sane = model.sanitizeCalendarDocument({ ...doc, events: [{ ...ownRecurring, recurrenceInterval: 'x', recurrenceDays: [9, 'a', 3] }] })
  assert.equal(sane.events[0].recurrenceInterval, undefined)
  assert.deepEqual(sane.events[0].recurrenceDays, [3])

  // Beta8 #4: ordinal BYDAY on monthly rules (Google / Outlook "second Monday", "last Friday") keeps its dates.
  {
    const monthly = (start, rule, tz = 'Europe/Zurich') => wrap([
      'BEGIN:VEVENT', `DTSTART;TZID=${tz}:${start}`, `DTEND;TZID=${tz}:${start.slice(0, 9)}${String(Number(start.slice(9, 11)) + 1).padStart(2, '0')}${start.slice(11)}`,
      `RRULE:${rule}`, 'UID:nth@example.com', 'SUMMARY:Nth', 'END:VEVENT',
    ])
    const run = (text, from, to) => shown(importInto(doc, text).document, from, to)
    assert.deepEqual(run(monthly('20260112T090000', 'FREQ=MONTHLY;BYDAY=2MO'), [2026, 0, 1], [2026, 4, 1]),
      ['2026-01-12 09:00', '2026-02-09 09:00', '2026-03-09 09:00', '2026-04-13 09:00'], 'second Monday')
    assert.deepEqual(run(monthly('20260130T090000', 'FREQ=MONTHLY;BYDAY=-1FR'), [2026, 0, 1], [2026, 5, 30]),
      ['2026-01-30 09:00', '2026-02-27 09:00', '2026-03-27 09:00', '2026-04-24 09:00', '2026-05-29 09:00', '2026-06-26 09:00'], 'last Friday')
    assert.deepEqual(run(monthly('20260329T100000', 'FREQ=MONTHLY;BYDAY=-1SU'), [2026, 2, 1], [2026, 10, 30]),
      ['2026-03-29 10:00', '2026-04-26 10:00', '2026-05-31 10:00', '2026-06-28 10:00', '2026-07-26 10:00', '2026-08-30 10:00',
        '2026-09-27 10:00', '2026-10-25 10:00', '2026-11-29 10:00'], 'last Sunday across both DST changes')
    assert.deepEqual(run(monthly('20260112T090000', 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=2'), [2026, 0, 1], [2026, 3, 1]),
      ['2026-01-12 09:00', '2026-02-09 09:00', '2026-03-09 09:00'], 'Outlook BYSETPOS form')
    assert.deepEqual(run(monthly('20260112T090000', 'FREQ=MONTHLY;COUNT=3;BYDAY=2MO'), [2026, 0, 1], [2026, 11, 1]),
      ['2026-01-12 09:00', '2026-02-09 09:00', '2026-03-09 09:00'], 'COUNT counts nth-weekday instances')
    assert.deepEqual(run(monthly('20260105T090000', 'FREQ=MONTHLY;BYDAY=1MO,3MO'), [2026, 0, 1], [2026, 2, 1]),
      ['2026-01-05 09:00', '2026-01-19 09:00', '2026-02-02 09:00', '2026-02-16 09:00'], 'two ordinals of one weekday')
    const imported = importInto(doc, monthly('20260112T090000', 'FREQ=MONTHLY;BYDAY=2MO')).document.events[0]
    assert.deepEqual(imported.recurrenceNthWeekdays, [{ n: 2, weekday: 1 }])
    assert.match(ics.exportIcs({ ...doc, events: [imported] }), /RRULE:FREQ=MONTHLY;BYDAY=2MO/u, 'export round trip')
    const again = importInto(doc, ics.exportIcs({ ...doc, events: [imported] })).document.events[0]
    assert.deepEqual(again.recurrenceNthWeekdays, [{ n: 2, weekday: 1 }])
    const last = importInto(doc, monthly('20260130T090000', 'FREQ=MONTHLY;BYDAY=-1FR')).document.events[0]
    assert.match(ics.exportIcs({ ...doc, events: [last] }), /BYDAY=-1FR/u)
    // A plain weekly BYDAY and a monthly rule without ordinal stay as before.
    assert.equal(importInto(doc, monthly('20260112T090000', 'FREQ=MONTHLY')).document.events[0].recurrenceNthWeekdays, undefined)
  }
  console.log('check-ics-import: ok')
} finally {
  await server.close()
}
