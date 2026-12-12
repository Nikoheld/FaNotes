package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.schulnetz.AgendaEvent
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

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

    private fun d(n: Long) = day.plusDays(n)

    /** A regular week: every day uses the same periods, 07:45 to 15:45 with lunch 12:15 to 13:20 (the demo week's times). */
    private val periods = listOf("07:45" to "08:30", "08:35" to "09:20", "09:50" to "10:35", "10:40" to "11:25", "11:30" to "12:15", "13:20" to "14:05", "14:10" to "14:55", "15:00" to "15:45")
    private fun regularDay(n: Long, slots: List<Int>) = slots.map { lesson(periods[it].first, periods[it].second, "L$it", d = d(n)) }
    private val regularWeek = listOf(regularDay(-1, listOf(0, 1, 2, 3, 4, 5, 6)), tuesday, regularDay(1, listOf(0, 1, 2, 3, 5, 6, 7)), regularDay(2, listOf(0, 1, 2, 3, 4, 5, 6)), regularDay(3, listOf(0, 1, 2, 3, 4, 5)))

    /** Left and right edge of each tile of [dayTiles], in order. */
    private fun WeekGeometry.edges(dayTiles: List<AgendaEntry>) = weekLanes(dayTiles).map { p -> span(p.start, p.end).let { (l, w) -> l to l + w } }

    @Test fun regularWeekHasNoEmptyColumnsAndTilesAsWideAsTheOldGrid() {
        val axis = weekAxis(regularWeek.map { weekTileEntries(it) })
        assertEquals(7 * 60 + 45, axis.start); assertEquals(15 * 60 + 45, axis.end)
        // Only lesson time takes room: eight busy periods, the short breaks between them are idle and take none.
        assertEquals(8 * 45, axis.busyMinutes)
        val width = 412f - 32f - 24f
        val g = weekGeometry(width, axis)
        // The old grid: a column per start, 3 dp before each and the lunch divider: 34.6 dp at this width.
        val old = (width - 44f - 8 * 3f - (8f + 3f)) / 8
        assertTrue("tile ${g.tile} < $old", g.tile >= old - 0.01f)
        // The axis fills the track exactly.
        assertEquals(width - g.label, g.x(axis.end!!), 0.01f)
        regularWeek.forEach { dayLessons ->
            val edges = g.edges(dayLessons)
            edges.forEach { (l, r) -> assertEquals(g.tile, r - l, 0.01f) }
            // Two periods in a row leave only the plain gap (or the lunch divider) between their tiles: no holes.
            dayLessons.zip(edges).zipWithNext().filter { (a, b) -> periods.indexOfFirst { it.first == b.first.start } - periods.indexOfFirst { it.first == a.first.start } == 1 }.forEach { (a, b) ->
                val hole = b.second.first - a.second.second
                assertTrue("hole $hole", abs(hole - g.gap) < 0.01f || abs(hole - (g.gap + g.lunchWidth)) < 0.01f)
            }
        }
        // Wednesday has no lesson at 11:30: that free period is exactly one tile wide (plus its gaps and the lunch divider after it).
        val wed = g.edges(regularWeek[2])
        assertEquals(g.tile + 2 * g.gap + g.lunchWidth, wed[4].first - wed[3].second, 0.01f)
        // The same period sits at the same x on every day.
        assertEquals(g.edges(regularWeek[0])[5].first, g.edges(regularWeek[2])[4].first, 0.01f)
    }

    @Test fun lunchIsCompressedToTheDivider() {
        val axis = weekAxis(regularWeek.map { weekTileEntries(it) })
        assertEquals(listOf(AxisPiece(12 * 60 + 15, 13 * 60 + 20, busy = false, lunch = true)), axis.pieces.filter { it.lunch })
        val g = weekGeometry(356f, axis)
        // 65 minutes of lunch take the divider's width, much less than a lesson; a 30-minute break takes no room at all.
        assertEquals(g.lunchWidth, g.x(13 * 60 + 20) - g.x(12 * 60 + 15), 0.01f)
        assertTrue(g.lunchWidth < g.tile / 2)
        assertEquals(g.x(9 * 60 + 20), g.x(9 * 60 + 50), 0.01f)
        assertEquals(1, g.dividers.size)
    }

    @Test fun oddStartsOnOneDayAddNoHolesOnTheStandardDays() {
        // Standard periods on four days; on Wednesday a class with odd times (08:15, 09:00, 10:00, 10:45 and 12:15).
        val standard = listOf("07:45" to "08:30", "08:35" to "09:20", "09:35" to "10:20", "10:25" to "11:10", "11:15" to "12:00", "12:00" to "12:45", "13:50" to "14:35", "14:40" to "15:25")
        fun std(n: Long, slots: List<Int>) = slots.map { lesson(standard[it].first, standard[it].second, "S$it", d = d(n)) }
        val odd = listOf("08:15" to "09:00", "09:00" to "09:45", "10:00" to "10:45", "10:45" to "11:30", "12:15" to "13:00").map { (s, e) -> lesson(s, e, "spm", d = d(1)) }
        val stdDays = listOf(std(-1, listOf(0, 1, 2, 3, 4, 5, 6, 7)), std(0, listOf(0, 1, 2, 3, 4, 6, 7)), std(2, listOf(0, 1, 2, 3, 4)), std(3, listOf(0, 1, 2, 3, 4, 5, 6)))
        val width = 356f
        val with = weekGeometry(width, weekAxis((stdDays + listOf(odd)).map { weekTileEntries(it) }))
        val without = weekGeometry(width, weekAxis(stdDays.map { weekTileEntries(it) }))
        // The header keeps the standard periods; the odd starts are used on one day only.
        assertEquals(standard.map { clockMinutes(it.first)!! }.distinct(), with.axis.labels)
        stdDays.forEach { dayLessons ->
            val edges = with.edges(dayLessons)
            // A 45-minute lesson keeps most of its width (the old grid opened five empty columns instead).
            edges.forEach { (l, r) -> assertTrue("tile ${r - l}", r - l >= 0.85f * without.tile) }
            // Between two periods in a row there is only their real break (at most 15 minutes, plus the divider at lunch):
            // never an empty column a lesson would fit in.
            dayLessons.zip(edges).zipWithNext().filter { (a, b) -> standard.indexOfFirst { it.first == b.first.start } - standard.indexOfFirst { it.first == a.first.start } == 1 }.forEach { (a, b) ->
                val hole = b.second.first - a.second.second
                val lunch = if (a.first.end < "13:00" && b.first.start > "13:00") with.lunchWidth else 0f
                assertTrue("hole $hole", hole <= with.gap + lunch + 15 * with.perMinute + 0.01f)
                assertTrue("hole $hole", hole < with.tile + lunch)
            }
        }
        // The odd lessons sit at their real times: 08:15 is two thirds into the first period.
        val first = with.edges(stdDays[0])[0]
        val spm = with.edges(odd)[0]
        assertEquals(first.first + 30 * with.perMinute, spm.first, 0.01f)
    }

    @Test fun doubleLessonSpansTwoPeriods() {
        val double = listOf(lesson("07:45", "09:20", "Chemie Praktikum", d = d(1)), lesson("09:50", "10:35", "Mathematik", d = d(1)))
        val g = weekGeometry(356f, weekAxis(listOf(weekTileEntries(tuesday), weekTileEntries(double))))
        val singles = g.edges(tuesday)
        val wide = g.edges(double)[0]
        assertEquals(singles[0].first, wide.first, 0.01f)
        assertEquals(singles[1].second, wide.second, 0.01f)
        assertTrue(wide.second - wide.first > 2 * g.tile)
    }

    @Test fun overlappingLessonsShareTheRowInLanes() {
        val a = lesson("07:45", "08:30", "Latein"); val b = lesson("07:45", "08:30", "Griechisch"); val c = lesson("08:35", "09:20", "Deutsch")
        val placed = weekLanes(listOf(c, b, a)).associateBy { it.entry.title }
        assertEquals(setOf(0, 1), setOf(placed.getValue("Latein").lane, placed.getValue("Griechisch").lane))
        assertEquals(2, placed.getValue("Latein").lanes)
        assertEquals(0 to 1, placed.getValue("Deutsch").let { it.lane to it.lanes })
        // A chain: the third starts when the first ends, so it reuses lane 0; the group needs two lanes.
        val chain = weekLanes(listOf(lesson("08:00", "09:00", "A"), lesson("08:30", "09:30", "B"), lesson("09:00", "10:00", "C")))
        assertEquals(listOf(0, 1, 0), chain.map { it.lane })
        assertEquals(listOf(2, 2, 2), chain.map { it.lanes })
        // No overlap: every tile has the whole row.
        assertTrue(weekLanes(tuesday).all { it.lanes == 1 && it.lane == 0 })
    }

    @Test fun examsThatReplaceALessonAreTiles() {
        val replacing = AgendaEntry("exam-a", "Chemie", AgendaKind.Exam, day, "15:00", "15:45")
        val inside = AgendaEntry("exam-b", "Englisch", AgendaKind.Exam, day, "08:35", "09:20")
        val tiles = weekTileEntries(tuesday + replacing + inside + task("t"))
        assertTrue(replacing in tiles)
        assertFalse(inside in tiles)
        assertEquals(tuesday.size + 1, tiles.size)
        assertEquals(15 * 60 + 45, weekAxis(listOf(tiles)).end)
    }

    @Test fun headerLabelsTheStandardPeriodsAndDropsOverlaps() {
        // A single day: every start is labelled.
        assertEquals(tuesday.map { clockMinutes(it.start)!! }, axisLabels(listOf(tuesday)))
        val axis = weekAxis(listOf(tuesday, listOf(lesson("07:45", "08:30", "D", d = d(1)), lesson("08:00", "08:45", "X", d = d(1)), lesson("08:35", "09:20", "E", d = d(1)), lesson("09:50", "10:35", "M", d = d(1)))))
        // 07:45, 08:35 and 09:50 are used on both days; 08:00 and Tuesday's later starts on one only.
        assertEquals(listOf(7 * 60 + 45, 8 * 60 + 35, 9 * 60 + 50), axis.labels)
        val g = weekGeometry(356f, axis)
        val labels = g.headerLabels(textWidth = 30f)
        assertEquals(axis.labels, labels.map { it.first })
        // Two starts 15 minutes apart would overlap: the second is dropped.
        val crowded = weekGeometry(356f, WeekAxis(axis.pieces, listOf(7 * 60 + 45, 8 * 60, 8 * 60 + 35))).headerLabels(textWidth = 30f)
        assertEquals(listOf(7 * 60 + 45, 8 * 60 + 35), crowded.map { it.first })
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

    @Test fun deadlinesCountOpenTasksAndExams() {
        val exam = AgendaEntry("exam", "Chemie", AgendaKind.Exam, day.plusDays(3), "08:35", "09:20")
        val agenda = mapOf(day to tuesday + task("a") + task("b", done = true), day.plusDays(3) to listOf(exam))
        assertEquals(2, deadlineCount(agenda))
    }

    @Test fun nowLineSitsBetweenLessonsOrTheLessonRuns() {
        val axis = weekAxis(listOf(weekTileEntries(tuesday)))
        // 09:38: in the break before Mathematics, the line stands there; it shares x with the break's ends (the break takes no room).
        assertEquals(WeekNow(emptySet(), 9 * 60 + 38), weekNow(axis, tuesday, 9 * 60 + 38))
        assertEquals(WeekNow(setOf(tuesday[2].key), null), weekNow(axis, tuesday, 10 * 60))
        assertEquals(WeekNow(emptySet(), null), weekNow(axis, tuesday, 7 * 60))
        assertEquals(WeekNow(emptySet(), null), weekNow(axis, tuesday, 16 * 60))
        val g = weekGeometry(356f, axis)
        val (mathLeft, _) = g.span(9 * 60 + 50, 10 * 60 + 35)
        assertEquals(mathLeft - g.gap / 2, g.x(9 * 60 + 38), 0.01f)
        // On a day without a lesson at the time, the line stands at its place on the week's axis.
        val wednesday = listOf(lesson("07:45", "08:30", "Deutsch", d = d(1)))
        assertEquals(WeekNow(emptySet(), 10 * 60), weekNow(weekAxis(listOf(tuesday, wednesday)), wednesday, 10 * 60))
    }

    @Test fun tilesShrinkButNeverBelowAReadableWidth() {
        val axis = weekAxis(listOf(weekTileEntries(tuesday + lesson("15:00", "15:45", "Musik"))))
        val g = weekGeometry(320f - 24f, axis)
        assertEquals(1, g.dividers.size)
        assertTrue("tile ${g.tile}", g.tile in 26f..38f)
        assertEquals(18f, weekGeometry(40f, axis).tile, 0.01f)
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

    private fun exam(slot: String, end: String, name: String): AgendaEntry {
        val event = AgendaEvent("x-$slot", "${day}T$slot:00", "${day}T$end:00", name, "", "201", emptyList(), "c-$name", name, "", "exam", "", name)
        return AgendaEntry("school:${event.id}", name, AgendaKind.Exam, day, slot, end, school = event)
    }

    @Test fun anExamInALessonsPlaceIsNotFreeTime() {
        // The exam took the place of Mathematik, 09:50 to 10:35.
        val withExam = tuesday.map { if (it.start == "09:50") exam("09:50", "10:35", "Mathematik Prüfung") else it }
        // Same breaks as without the exam: 09:20 to 09:50 and lunch. Nothing from the exam to Physik at 10:40.
        assertEquals(freeBefore(tuesday).values.toList(), freeBefore(withExam).values.toList())
        assertEquals(listOf(9 * 60 + 20 to 9 * 60 + 50, 12 * 60 + 15 to 13 * 60 + 20), freeBefore(withExam).values.toList())
        assertNull(freeBefore(withExam)[tuesday[3].key])
        // First and double-lesson exams too.
        val double = listOf(exam("07:45", "09:20", "Deutsch Prüfung")) + tuesday.drop(2)
        assertEquals(9 * 60 + 20 to 9 * 60 + 50, freeBefore(double)[tuesday[2].key])
        // An appointment or a task between two lessons does not end the free period.
        val meeting = AgendaEntry("local:1", "Termin", AgendaKind.Event, day, "12:30", "13:00")
        assertEquals(freeBefore(tuesday), freeBefore(tuesday + meeting + task("a")))
    }

    @Test fun theExamIsTheRunningOrNextEntryAndCountsForLunch() {
        val withExam = tuesday.map { if (it.start == "09:50") exam("09:50", "10:35", "Mathematik Prüfung") else it }
        assertEquals(LessonFocus("school:x-09:50", 3, false, 12), lessonFocus(withExam, 9 * 60 + 38))
        assertEquals(LessonFocus("school:x-09:50", 3, true, 40), lessonFocus(withExam, 9 * 60 + 55))
        // The exam before lunch: the break starts when the exam ends, not when the lesson before it did.
        val beforeLunch = tuesday.map { if (it.start == "11:30") exam("11:30", "12:15", "Französisch Prüfung") else it }
        assertEquals("12:15–13:20", lunchBreakOf(beforeLunch)?.range)
        // The day on Heute: the exam keeps its place in the band, and an exam at the end is when school ends.
        val last = tuesday.map { if (it.start == "14:10") exam("14:10", "14:55", "Sport Prüfung") else it }
        val band = dayBandModel(weekTileEntries(last), -1, null)
        assertEquals(7, band.segments.size); assertEquals("14:55", band.end)
    }
}
