package ch.fasrv.fanotes.schulnetz

import java.time.Instant
import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class WidgetClockTest {
    private fun at(clock: String, day: String = "2026-11-10") = Instant.parse("${day}T${clock}:00Z")
    private fun ms(clock: String) = at(clock).toEpochMilli()

    @Test
    fun `countdowns round down to start and up to the end`() {
        assertEquals(4, minutesUntil(ms("08:00"), ms("07:55") + 1_000))
        assertEquals(0, minutesUntil(ms("08:00"), ms("07:59") + 30_000))
        assertEquals(0, minutesUntil(ms("08:00"), ms("08:05")))
        assertEquals(1, minutesLeft(ms("08:45"), ms("08:44") + 59_000))
        assertEquals(45, minutesLeft(ms("08:45"), ms("08:00")))
    }

    @Test
    fun `the next flip is the target minus whole minutes`() {
        val now = ms("07:58") + 30_000
        assertEquals(ms("07:59"), nextMinuteFlip(ms("08:00"), now))
        assertEquals(ms("08:00"), nextMinuteFlip(ms("08:00"), ms("07:59") + 1))
        assertNull(nextMinuteFlip(ms("08:00"), ms("08:00")))
        // A target at an odd second keeps its own phase.
        assertEquals(ms("07:59") + 15_000, nextMinuteFlip(ms("08:00") + 15_000, now))
    }

    @Test
    fun `lesson phases count down, run with progress, and show the clock beyond the horizon`() {
        val start = at("08:00"); val end = at("08:45")
        assertEquals(LessonPhase.StartsIn(12), lessonPhase(start, end, at("07:48")))
        assertEquals(LessonPhase.StartsIn(0), lessonPhase(start, end, Instant.ofEpochMilli(ms("07:59") + 40_000)))
        assertEquals(LessonPhase.Later, lessonPhase(start, end, at("06:30")))
        val running = lessonPhase(start, end, at("08:15"))
        assertEquals(LessonPhase.Running(30, 33), running)
        assertEquals(LessonPhase.Later, lessonPhase(start, end, at("08:50")))
        assertEquals(LessonPhase.Later, lessonPhase(null, null, at("08:15")))
    }

    @Test
    fun `ticks follow the minute while counting and wait for the horizon otherwise`() {
        val start = at("08:00"); val end = at("08:45")
        // Counting down: the next minute, not the far boundary.
        assertEquals(at("07:49"), lessonWidgetTickAt(start, end, start, Instant.ofEpochMilli(ms("07:48") + 10_000)))
        // Running: the minute flips towards the end.
        assertEquals(at("08:16"), lessonWidgetTickAt(start, end, end, Instant.ofEpochMilli(ms("08:15") + 5_000)))
        // Far away: once, when the countdown begins (or at an earlier boundary).
        assertEquals(at("07:00"), lessonWidgetTickAt(start, end, start, at("05:00")))
        assertEquals(at("06:00"), lessonWidgetTickAt(start, end, at("06:00"), at("05:00")))
        assertNull(lessonWidgetTickAt(null, null, null, at("05:00")))
        assertTrue(isMinuteTick(at("07:49"), at("07:48")))
        assertTrue(!isMinuteTick(at("07:00"), at("05:00")))
    }

    private fun row(start: String, end: String, title: String, day: LocalDate = LocalDate.parse("2026-11-10")) =
        WidgetRow(false, day, false, "$start–$end", title, startsAt = at(start), endsAt = at(end))

    @Test
    fun `free periods fill long gaps of the same day only`() {
        val rows = listOf(row("08:00", "08:45", "A"), row("08:55", "09:40", "B"), row("10:30", "11:15", "C"),
            WidgetRow(true, LocalDate.parse("2026-11-11"), true), row("08:00", "08:45", "D", LocalDate.parse("2026-11-11")))
        val out = withFreePeriods(rows, zone = java.time.ZoneOffset.UTC)
        assertEquals(listOf("A", "B", "", "C", "", "D"), out.map { it.title })
        val free = out[2]
        assertTrue(free.free)
        assertEquals("09:40–10:30", free.clock)
        assertEquals(at("09:40"), free.startsAt)
        assertTrue(out[4].heading)
    }

    @Test
    fun `the next exam is after today, not cancelled and within the horizon`() {
        fun ev(id: String, day: String, type: String, status: String = "") =
            AgendaEvent(id, "${day}T08:00:00", "${day}T08:45:00", "Englisch", "", "B12", emptyList(), "c-$id", "Englisch", status, type, "", "")
        val today = LocalDate.parse("2026-11-10")
        val exams = listOf(ev("t", "2026-11-10", "Prüfung"), ev("x", "2026-11-12", "Prüfung", status = "cancelled"), ev("n", "2026-11-13", "Prüfung"), ev("f", "2026-12-20", "Prüfung"))
        val next = nextWidgetExam(emptyList(), exams, emptyList(), today)
        assertEquals(LocalDate.parse("2026-11-13"), next?.day)
        assertNull(nextWidgetExam(emptyList(), listOf(ev("f", "2026-12-20", "Prüfung")), emptyList(), today))
    }
}
