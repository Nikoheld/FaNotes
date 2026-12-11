package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.schulnetz.AgendaEvent
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlannerLogicTest {
    private val day = LocalDate.parse("2026-12-15")

    private fun lesson(slot: String, end: String, name: String, status: String = "", comment: String = "", sub: String = "", d: LocalDate = day): AgendaEntry {
        val event = AgendaEvent("l-$d-$slot", "${d}T$slot:00", "${d}T$end:00", name, comment, "201", listOf("R. Weber"), "c-$name", name, status, "0_stp", "", name, substitute = sub)
        return AgendaEntry("school:${event.id}", name, AgendaKind.Lesson, d, slot, end, school = event)
    }

    private fun task(id: String, d: LocalDate = day, done: Boolean = false): AgendaEntry =
        AgendaEntry("task:$id", id, AgendaKind.Task, d, task = HomeworkTask(id, id, dueDate = d.toString(), done = done))

    private val tuesday = listOf(
        lesson("07:45", "08:30", "Deutsch"), lesson("08:35", "09:20", "Englisch"), lesson("09:50", "10:35", "Mathematik"),
        lesson("10:40", "11:25", "Physik", comment = "Vertretung", sub = "S. Huber"), lesson("11:30", "12:15", "Französisch", status = "entfällt", comment = "Lektion fällt aus"),
        lesson("13:20", "14:05", "Biologie"), lesson("14:10", "14:55", "Sport"),
    )

    @Test fun slotsAreTheUnionOfAllDaysAndLunchIsTheBigGap() {
        val wednesday = listOf(lesson("07:45", "08:30", "Deutsch", d = day.plusDays(1)), lesson("15:00", "15:45", "Musik", d = day.plusDays(1)))
        val slots = weekSlots(listOf(tuesday, wednesday))
        assertEquals(listOf("07:45", "08:35", "09:50", "10:40", "11:30", "13:20", "14:10", "15:00"), slots.map { it.start })
        assertEquals("08:30", slots.first().end)
        // 12:15 to 13:20 is the only break of 45 minutes or more.
        assertEquals(setOf(4), lunchGaps(slots))
    }

    @Test fun markersOfTheWeekStrip() {
        val marks = dayMarks(tuesday)
        assertTrue(marks.substitution); assertTrue(marks.cancelled); assertFalse(marks.exam)
        assertEquals(7, marks.entries)
        val exam = AgendaEntry("exam", "Chemie", AgendaKind.Exam, day, "08:35", "09:20")
        assertTrue(dayMarks(listOf(lesson("07:45", "08:30", "Deutsch"), exam)).exam)
        assertEquals(DayMarks(0, false, false, false), dayMarks(emptyList()))
    }

    @Test fun focusIsTheRunningOrTheNextHeldLesson() {
        // 09:38: between English and Mathematics, so Mathematics (lesson 3) starts in 12 minutes.
        assertEquals(LessonFocus(tuesday[2].key, 3, false, 12), lessonFocus(tuesday, 9 * 60 + 38))
        // Inside Mathematics.
        assertEquals(LessonFocus(tuesday[2].key, 3, true, 40), lessonFocus(tuesday, 9 * 60 + 55))
        // 11:27: French is cancelled, so Biology is next.
        assertEquals(tuesday[5].key, lessonFocus(tuesday, 11 * 60 + 27)?.key)
        assertNull(lessonFocus(tuesday, 15 * 60))
    }

    @Test fun weekCountsAndSchoolDaysLeft() {
        val thursday = listOf(lesson("07:45", "08:30", "Deutsch", d = day.plusDays(2)))
        val exam = AgendaEntry("exam", "Chemie", AgendaKind.Exam, day.plusDays(3), "08:35", "09:20")
        val agenda = mapOf(day.minusDays(1) to listOf(lesson("07:45", "08:30", "Deutsch", d = day.minusDays(1))), day to tuesday + task("a") + task("b", done = true),
            day.plusDays(2) to thursday, day.plusDays(3) to listOf(exam), day.plusDays(5) to listOf(lesson("08:00", "08:45", "Sport", d = day.plusDays(5))))
        val c = weekCounts(agenda, day)
        assertEquals(1 + 7 + 1 + 1, c.lessons)
        assertEquals(1, c.cancelled); assertEquals(1, c.substitutions); assertEquals(1, c.exams); assertEquals(1, c.tasks)
        // After Tuesday: Thursday has lessons; Friday only an exam; Saturday is not a school day.
        assertEquals(1, c.schoolDaysLeft)
        assertEquals(2, deadlineCount(agenda))
    }

    @Test fun nowLineSitsBetweenSlotsOrInsideOne() {
        val slots = weekSlots(listOf(tuesday))
        assertEquals(WeekNow(null, 2), weekNow(slots, 9 * 60 + 38))
        assertEquals(WeekNow(2, null), weekNow(slots, 10 * 60))
        assertEquals(WeekNow(null, null), weekNow(slots, 7 * 60))
        assertEquals(WeekNow(null, null), weekNow(slots, 16 * 60))
    }

    @Test fun tilesShrinkButNeverBelowAReadableWidth() {
        val slots = weekSlots(listOf(tuesday + lesson("15:00", "15:45", "Musik")))
        val g = weekGeometry(320f - 24f, slots)
        assertEquals(setOf(4), g.lunch)
        assertTrue("tile ${g.tile}", g.tile in 26f..38f)
        assertEquals(18f, weekGeometry(40f, slots).tile, 0f)
    }

    @Test fun lunchBreakNeedsHalfAnHourAroundNoon() {
        assertTrue(lunchBreak(12 * 60 + 15, 13 * 60 + 20))
        assertFalse(lunchBreak(9 * 60 + 20, 9 * 60 + 50))
        assertFalse(lunchBreak(12 * 60 + 45, 13 * 60 + 40))
    }

    @Test fun upcomingVacationStartsAfterTheShownWeek() {
        val monday = LocalDate.parse("2026-12-14")
        val v = ch.fasrv.fanotes.schulnetz.SchoolVacation("v", "Weihnachtsferien", "2026-12-19", "2027-01-03")
        assertEquals(v, upcomingVacation(listOf(v), monday))
        assertNull(upcomingVacation(listOf(v), monday.minusWeeks(3)))
        assertNull(upcomingVacation(listOf(v), monday.plusWeeks(1)))
    }
}
