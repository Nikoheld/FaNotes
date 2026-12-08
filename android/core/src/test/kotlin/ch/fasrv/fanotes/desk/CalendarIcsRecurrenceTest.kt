package ch.fasrv.fanotes.desk

import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * ICS parity with the desktop `icsCalendar.ts`. The expected values below are what the desktop code produced for the
 * same input (run with TZ=UTC), so the two platforms stay interchangeable.
 */
class CalendarIcsRecurrenceTest {
    private val utc = ZoneId.of("UTC")
    private val cal = CalendarDef("cal", "K", "#fff", true)

    /** Desktop `exportIcs` output for a biweekly Monday/Wednesday series and a quarterly month-day series. */
    private val desktopExport = "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//FaNotes//Calendar//DE\nBEGIN:VEVENT\nUID:w1@fanotes\n" +
        "SUMMARY:Biweekly\\, MoWe\nDTSTART:20261207T100000\nDTEND:20261207T110000\n" +
        "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270228\nEXDATE;VALUE=DATE:20261221\nEND:VEVENT\n" +
        "BEGIN:VEVENT\nUID:m1@fanotes\nSUMMARY:Month days\nDTSTART;VALUE=DATE:20261205\nDTEND;VALUE=DATE:20261206\n" +
        "RRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=5,20\nEND:VEVENT\nEND:VCALENDAR\n"

    @Test
    fun desktopExportKeepsIntervalWeekdaysAndMonthDays() {
        val events = importIcs(desktopExport, "cal", utc)
        val weekly = events.first { it.id == "w1" }
        assertEquals("weekly", weekly.recurrence)
        assertEquals(2, weekly.recurrenceInterval)
        assertEquals(listOf(1, 3), weekly.recurrenceDays)
        assertEquals("2027-02-28", weekly.recurrenceUntil)
        assertEquals(listOf("2026-12-21"), weekly.exceptionDates)
        val monthly = events.first { it.id == "m1" }
        assertEquals(3, monthly.recurrenceInterval)
        assertEquals(listOf(5, 20), monthly.recurrenceMonthDays)
    }

    @Test
    fun ourExportWritesTheDesktopRule() {
        val events = importIcs(desktopExport, "cal", utc)
        val out = exportIcs(CalendarDocument(listOf(cal), events))
        assertTrue("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270228" in out, out)
        assertTrue("RRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=5,20" in out, out)
    }

    @Test
    fun exportThenImportRoundTrips() {
        val events = importIcs(desktopExport, "cal", utc)
        val again = importIcs(exportIcs(CalendarDocument(listOf(cal), events)), "cal", utc)
        for (event in events) {
            val back = again.first { it.id == event.id }
            assertEquals(event.recurrenceInterval, back.recurrenceInterval)
            assertEquals(event.recurrenceDays, back.recurrenceDays)
            assertEquals(event.recurrenceMonthDays, back.recurrenceMonthDays)
            assertEquals(event.recurrenceUntil, back.recurrenceUntil)
        }
    }

    private val outlookIcs = listOf(
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT", "UID:series1@x", "SUMMARY:Standup", "DTSTART;TZID=Europe/Berlin:20261207T090000",
        "DTEND;TZID=Europe/Berlin:20261207T093000", "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=5",
        "EXDATE;TZID=Europe/Berlin:20261209T090000", "END:VEVENT",
        "BEGIN:VEVENT", "UID:series1@x", "RECURRENCE-ID;TZID=Europe/Berlin:20261221T090000", "SUMMARY:Standup moved",
        "DTSTART;TZID=Europe/Berlin:20261222T140000", "DTEND;TZID=Europe/Berlin:20261222T143000", "END:VEVENT",
        "BEGIN:VEVENT", "UID:series1@x", "RECURRENCE-ID;TZID=Europe/Berlin:20261223T090000", "STATUS:CANCELLED", "END:VEVENT",
        "BEGIN:VEVENT", "UID:u2", "SUMMARY:Until", "DTSTART:20261201T100000Z", "DTEND:20261201T110000Z",
        "RRULE:FREQ=DAILY;UNTIL=20261205T100000Z", "END:VEVENT",
        "BEGIN:VEVENT", "UID:u3", "SUMMARY:Outlook", "DTSTART;TZID=W. Europe Standard Time:20261201T080000", "DURATION:PT1H",
        "RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15;INTERVAL=2", "END:VEVENT",
        "END:VCALENDAR", "",
    ).joinToString("\r\n")

    @Test
    fun tzidAndRecurrenceIdMatchTheDesktopImport() {
        val events = importIcs(outlookIcs, "cal", utc)
        assertEquals(listOf("series1x", "series1x-r20261221", "u2", "u3"), events.map { it.id })
        val series = events[0]
        assertEquals("2026-12-07T08:00", series.start)
        assertEquals("2026-12-07T08:30", series.end)
        assertEquals("2027-01-04", series.recurrenceUntil)
        assertEquals(listOf("2026-12-09", "2026-12-21", "2026-12-23"), series.exceptionDates)
        assertEquals(2, series.recurrenceInterval)
        assertEquals(listOf(1, 3), series.recurrenceDays)
        val moved = events[1]
        assertEquals("none", moved.recurrence)
        assertEquals("Standup moved", moved.title)
        assertEquals("2026-12-22T13:00", moved.start)
        assertEquals("2026-12-05", events[2].recurrenceUntil)
        val outlook = events[3]
        assertEquals("2026-12-01T07:00", outlook.start)
        assertEquals("2026-12-01T08:00", outlook.end)
        assertEquals(2, outlook.recurrenceInterval)
        assertEquals(listOf(1, 15), outlook.recurrenceMonthDays)
    }

    @Test
    fun aCancelledInstanceWithoutTheSeriesStillSkipsTheDay() {
        val stored = CalendarEvent(
            id = "series1x", calendarId = "cal", title = "S", start = "2026-12-07T08:00", end = "2026-12-07T09:00",
            recurrence = "weekly",
        )
        val ics = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:series1@x\nRECURRENCE-ID:20261214T080000Z\nSTATUS:CANCELLED\nEND:VEVENT\nEND:VCALENDAR\n"
        val result = applyIcsImport(CalendarDocument(listOf(cal), listOf(stored)), ics, "cal", utc)
        assertEquals(listOf("2026-12-14"), result.document.events.single().exceptionDates)
    }

    @Test
    fun expansionHonoursIntervalWeekdaysAndMonthDays() {
        val events = importIcs(desktopExport, "cal", utc)
        val doc = CalendarDocument(listOf(cal), events)
        val from = ZonedDateTime.of(2026, 12, 1, 0, 0, 0, 0, utc)
        val days = calendarOccurrences(doc, from, from.plusMonths(2))
            .filter { it.eventId == "w1" }.map { it.start.toLocalDate().toString() }
        // Mondays and Wednesdays of every second week from 7 Dec; 21 Dec is an exception.
        assertEquals(listOf("2026-12-07", "2026-12-09", "2026-12-23", "2027-01-04", "2027-01-06", "2027-01-18", "2027-01-20"), days)
        val monthly = calendarOccurrences(doc, from, from.plusMonths(8))
            .filter { it.eventId == "m1" }.map { it.start.toLocalDate().toString() }
        assertEquals(listOf("2026-12-05", "2026-12-20", "2027-03-05", "2027-03-20", "2027-06-05", "2027-06-20"), monthly)
    }

    @Test
    fun theEditorGridUsesTheSameExpansion() {
        val doc = CalendarDocument(listOf(cal), importIcs(desktopExport, "cal", utc))
        val busy = (1..31).map { LocalDate.of(2027, 1, it) }.filter { day ->
            timedDayLayout(doc, day).isNotEmpty()
        }.map { it.toString() }
        assertEquals(listOf("2027-01-04", "2027-01-06", "2027-01-18", "2027-01-20"), busy)
    }

    @Test
    fun seriesHelpersMatchTheDesktop() {
        val event = importIcs(desktopExport, "cal", utc).first { it.id == "w1" }.copy(recurrenceUntil = null)
        assertEquals(LocalDateTime.of(2027, 1, 6, 10, 0), calendarLastInstanceOnOrBefore(event, LocalDateTime.of(2027, 1, 7, 0, 0)))
        assertEquals(LocalDateTime.of(2026, 12, 21, 10, 0), calendarNthInstance(event, 3))
    }

    @Test
    fun detachingOneInstanceDropsTheRecurrenceFields() {
        val doc = CalendarDocument(listOf(cal), importIcs(desktopExport, "cal", utc))
        val master = doc.events.first { it.id == "w1" }
        val edited = master.copy(title = "Moved", start = "2026-12-23T12:00", end = "2026-12-23T13:00")
        val saved = saveCalendarOccurrence(doc, "w1@2026-12-23", edited, newId = "det")
        val detached = saved.events.first { it.id == "det" }
        assertEquals("none", detached.recurrence)
        assertEquals(0, detached.recurrenceInterval)
        assertEquals(emptyList(), detached.recurrenceDays)
        assertTrue("2026-12-23" in saved.events.first { it.id == "w1" }.exceptionDates)
    }
}
