package ch.fasrv.fanotes.desk

import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Beta8 #4: ordinal BYDAY on monthly rules (2MO, -1FR), in parity with the desktop `check-calendar-recurrence` / `check-ics-import`. */
class CalendarNthWeekdayTest {
    private val zurich = ZoneId.of("Europe/Zurich")
    private val cal = CalendarDef("cal", "K", "#fff", true)

    private fun ics(start: String, rule: String) = "BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:nth@example.com\n" +
        "SUMMARY:Nth\nDTSTART;TZID=Europe/Zurich:$start\nDTEND;TZID=Europe/Zurich:${start.take(9)}${(start.substring(9, 11).toInt() + 1).toString().padStart(2, '0')}${start.substring(11)}\n" +
        "RRULE:$rule\nEND:VEVENT\nEND:VCALENDAR\n"

    private fun import(start: String, rule: String) = importIcs(ics(start, rule), "cal", zurich).single()

    private fun days(event: CalendarEvent, from: String, to: String): List<String> =
        generateSequence(LocalDate.parse(from)) { it.plusDays(1) }.takeWhile { it <= LocalDate.parse(to) }
            .filter { occurrencesOn(event, it) }.map { it.toString() }.toList()

    @Test
    fun nthWeekdayDayHandlesMonthEndsAndTheMinusOneOrdinal() {
        assertEquals(23, nthWeekdayDay(2026, 2, NthWeekday(-1, 1)))
        assertEquals(30, nthWeekdayDay(2026, 1, NthWeekday(-1, 5)))
        assertEquals(23, nthWeekdayDay(2026, 2, NthWeekday(5, 1)))
        assertEquals(1, nthWeekdayDay(2026, 3, NthWeekday(1, 0)))
        assertEquals(29, nthWeekdayDay(2026, 3, NthWeekday(-1, 0)))
        assertEquals(25, nthWeekdayDay(2026, 10, NthWeekday(-1, 0)))
    }

    @Test
    fun secondMondayKeepsItsDates() {
        val event = import("20260112T090000", "FREQ=MONTHLY;BYDAY=2MO")
        assertEquals(listOf(NthWeekday(2, 1)), event.recurrenceNthWeekdays)
        assertEquals(listOf("2026-01-12", "2026-02-09", "2026-03-09", "2026-04-13"), days(event, "2026-01-01", "2026-04-30"))
    }

    @Test
    fun lastFridayAndLastSundayAcrossBothDstChanges() {
        val friday = import("20260130T090000", "FREQ=MONTHLY;BYDAY=-1FR")
        assertEquals(
            listOf("2026-01-30", "2026-02-27", "2026-03-27", "2026-04-24", "2026-05-29", "2026-06-26"),
            days(friday, "2026-01-01", "2026-06-30"),
        )
        val sunday = import("20260329T100000", "FREQ=MONTHLY;BYDAY=-1SU")
        assertEquals(
            listOf("2026-03-29", "2026-04-26", "2026-05-31", "2026-06-28", "2026-07-26", "2026-08-30", "2026-09-27", "2026-10-25", "2026-11-29"),
            days(sunday, "2026-03-01", "2026-11-30"),
        )
        // The series sequence keeps the 10:00 wall clock on both switch days.
        for (day in listOf("2026-03-29", "2026-10-25")) {
            val last = calendarLastInstanceOnOrBefore(sunday, LocalDateTime.parse("${day}T23:00"))
            assertEquals(LocalDateTime.parse("${day}T10:00"), last)
        }
    }

    @Test
    fun outlookSetPosFormAndCountAndTwoOrdinals() {
        assertEquals(
            listOf("2026-01-12", "2026-02-09", "2026-03-09"),
            days(import("20260112T090000", "FREQ=MONTHLY;BYDAY=MO;BYSETPOS=2"), "2026-01-01", "2026-03-31"),
        )
        val counted = import("20260112T090000", "FREQ=MONTHLY;COUNT=3;BYDAY=2MO")
        assertEquals("2026-03-09", counted.recurrenceUntil)
        assertEquals(
            listOf("2026-01-05", "2026-01-19", "2026-02-02", "2026-02-16"),
            days(import("20260105T090000", "FREQ=MONTHLY;BYDAY=1MO,3MO"), "2026-01-01", "2026-02-28"),
        )
        assertTrue(import("20260112T090000", "FREQ=MONTHLY").recurrenceNthWeekdays.isEmpty())
        assertTrue(import("20260112T090000", "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1").recurrenceNthWeekdays.isEmpty())
    }

    @Test
    fun exportAndJsonRoundTrip() {
        val event = import("20260130T090000", "FREQ=MONTHLY;BYDAY=-1FR")
        val out = exportIcs(CalendarDocument(listOf(cal), listOf(event)))
        assertTrue("RRULE:FREQ=MONTHLY;BYDAY=-1FR" in out, out)
        assertEquals(listOf(NthWeekday(-1, 5)), importIcs(out, "cal", zurich).single().recurrenceNthWeekdays)
        val markdown = serializeCalendarMarkdown(CalendarDocument(listOf(cal), listOf(event)))
        assertEquals(listOf(NthWeekday(-1, 5)), parseCalendarMarkdown(markdown).events.single().recurrenceNthWeekdays)
    }

    @Test
    fun movingTheFirstDayOfAListSeriesDetachesInsteadOfDroppingInstances() {
        val series = CalendarEvent(
            id = "w", calendarId = "cal", title = "Mo+We", start = "2026-01-05T10:00", end = "2026-01-05T11:00",
            allDay = false, recurrence = "weekly", recurrenceDays = listOf(1, 3),
        )
        val moved = moveCalendarOccurrence(CalendarDocument(listOf(cal), listOf(series)), "w@2026-01-05", LocalDateTime.parse("2026-01-06T10:00"), newId = "copy")
        assertEquals(listOf(1, 3), moved.events.first { it.id == "w" }.recurrenceDays)
        assertEquals(listOf("2026-01-05"), moved.events.first { it.id == "w" }.exceptionDates)
        assertEquals("2026-01-06T10:00", moved.events.first { it.id == "copy" }.start)
    }
}
