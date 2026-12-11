package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.AgendaEvent
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** "Today" on the school screens is the Zurich date, not the device's and not frozen at first composition. */
class SchoolTodayTest {
    private fun exam(day: String) = AgendaEvent("ex-$day", "${day}T08:00:00", "${day}T08:45:00", "Prüfung Test", "", "", emptyList(), "c-x", "Test", "", "exam", "", "Test")

    @Test fun `a past exam is not the next exam`() {
        val today = LocalDate.parse("2026-12-15")
        val snapshot = SchulnetzSnapshot(exams = listOf(exam("2026-12-14"), exam("2026-12-18")))
        assertEquals(LocalDate.parse("2026-12-18"), nextExam(snapshot, today)?.second)
        // The day after the only exam: nothing is next any more.
        assertNull(nextExam(SchulnetzSnapshot(exams = listOf(exam("2026-12-14"))), today))
        assertNotNull(nextExam(SchulnetzSnapshot(exams = listOf(exam("2026-12-15"))), today))
    }

    @Test fun `the school date follows Zurich whatever the device zone is`() {
        // 23:30 UTC on 14 Dec is already 00:30 on 15 Dec in Zurich; in Los Angeles it is still 14 Dec.
        val instant = Instant.parse("2026-12-14T23:30:00Z")
        assertEquals(LocalDate.parse("2026-12-15"), schoolToday(instant))
        assertEquals(LocalDate.parse("2026-12-14"), instant.atZone(ZoneId.of("America/Los_Angeles")).toLocalDate())
        val before = Instant.parse("2026-12-14T22:30:00Z")
        assertEquals(LocalDate.parse("2026-12-14"), schoolToday(before))
        val summer = Instant.parse("2026-07-14T22:30:00Z")
        assertEquals(LocalDate.parse("2026-07-15"), schoolToday(summer))
    }
}
