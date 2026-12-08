package ch.fasrv.fanotes.desk

import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals

class CalendarExchangeOwnUidTest {
    @Test
    fun reimportingOurOwnExportUpdatesInPlace() {
        val event = CalendarEvent(id = "abc-123", calendarId = "cal", title = "Test", start = "2026-12-10T10:00", end = "2026-12-10T11:00")
        val document = CalendarDocument(listOf(CalendarDef("cal", "Kalender", "#fff", true)), listOf(event))
        val ics = exportIcs(document)
        val again = applyIcsImport(document, ics, "cal", ZoneId.of("UTC"))
        assertEquals(1, again.document.events.size)
        assertEquals("abc-123", again.document.events.single().id)
        assertEquals(1, again.updated)
        assertEquals(0, again.added)
    }

    @Test
    fun aCancelledCopyOfOurOwnEventRemovesIt() {
        val event = CalendarEvent(id = "abc-123", calendarId = "cal", title = "Test", start = "2026-12-10T10:00", end = "2026-12-10T11:00")
        val document = CalendarDocument(listOf(CalendarDef("cal", "Kalender", "#fff", true)), listOf(event))
        val ics = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:abc-123@fanotes\nSTATUS:CANCELLED\nEND:VEVENT\nEND:VCALENDAR\n"
        assertEquals(0, applyIcsImport(document, ics, "cal", ZoneId.of("UTC")).document.events.size)
    }
}
