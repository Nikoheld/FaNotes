package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.CourseSummary
import ch.fasrv.fanotes.schulnetz.SchoolAbsence
import ch.fasrv.fanotes.schulnetz.SchoolVacation
import ch.fasrv.fanotes.schulnetz.WeightedMark
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SchoolRedesignLogicTest {
    private fun m(h: Int, min: Int = 0) = h * 60 + min

    @Test fun lunchBreakIsTheGapAroundNoon() {
        // 11:30-12:15, then 13:20: the gap starts after 12:00, so it is the longest gap in the window (65 min).
        val day = listOf(m(7, 45) to m(8, 30), m(9, 50) to m(10, 35), m(11, 30) to m(12, 15), m(13, 20) to m(14, 5))
        val gap = lunchBreak(day)!!
        assertEquals("12:15–13:20", gap.range)
        assertEquals(65, gap.minutes)
    }

    @Test fun lunchBreakPrefersTheGapThatHoldsNoonToOne() {
        // A short gap at 11:25 and a long one at 12:00 to 13:30: the second holds 12:00-13:00.
        val day = listOf(m(10, 40) to m(11, 25), m(11, 45) to m(12, 0), m(13, 30) to m(14, 15))
        assertEquals("12:00–13:30", lunchBreak(day)!!.range)
    }

    @Test fun lunchBreakFallsBackToTheLongestGapBetweenElevenAndTwo() {
        val day = listOf(m(10, 0) to m(11, 0), m(11, 20) to m(12, 0), m(12, 50) to m(13, 10), m(13, 40) to m(14, 30))
        // gaps: 11:00-11:20 (20), 12:00-12:50 (50, holds no full noon hour), 13:10-13:40 (30)
        assertEquals("12:00–12:50", lunchBreak(day)!!.range)
    }

    @Test fun noBreakWhenTheDayHasNoGapInTheWindow() {
        assertNull(lunchBreak(emptyList()))
        assertNull(lunchBreak(listOf(m(8, 0) to m(9, 0))))
        // Lessons through lunch, only a 5 minute pause.
        assertNull(lunchBreak(listOf(m(11, 0) to m(12, 0), m(12, 5) to m(13, 0), m(13, 5) to m(14, 0))))
        // The only gap is in the morning.
        assertNull(lunchBreak(listOf(m(8, 0) to m(9, 0), m(9, 50) to m(10, 35))))
    }

    @Test fun overlappingLessonsDoNotCreateAGap() {
        val day = listOf(m(11, 0) to m(12, 30), m(12, 0) to m(12, 20), m(13, 30) to m(14, 15))
        assertEquals("12:30–13:30", lunchBreak(day)!!.range)
    }

    @Test fun semesterFollowsTheSwissSchoolYear() {
        assertEquals(1, absenceSemester(LocalDate.parse("2026-12-15")))
        assertEquals(1, absenceSemester(LocalDate.parse("2027-01-20")))
        assertEquals(2, absenceSemester(LocalDate.parse("2027-02-01")))
        assertEquals(1, absenceSemester(LocalDate.parse("2026-08-20")))
    }

    @Test fun pointCellsSplitTheQuota() {
        assertEquals(PointCells(6, 3, 3), pointCells(12.0, 6.0, 3))
        assertEquals(PointCells(12, 0, 0), pointCells(12.0, 14.0, 3))
        assertEquals(PointCells(10, 2, 0), pointCells(12.0, 10.0, 5))
        assertNull(pointCells(null, 3.0, 1))
    }

    @Test fun lessonsInSpanCountsFortyFiveMinuteLessonsWithBreaks() {
        assertEquals(1, lessonsInSpan("08:35", "09:20"))
        assertEquals(2, lessonsInSpan("07:45", "09:20"))
        assertEquals(3, lessonsInSpan("07:45", "10:10"))
        assertEquals(0, lessonsInSpan("", ""))
    }

    private fun absence(id: String, until: String, day: String = "2026-12-11", from: String = "10:40", excused: Boolean = false, points: Double? = null) =
        SchoolAbsence(id, day, day, from, "11:25", "Geschichte", "", excused, false, "", excuseUntil = until, points = points, pending = points == null)

    @Test fun excuseGroupsSortByDeadlineAndSkipBookedOnes() {
        val groups = excuseGroups(listOf(
            absence("a", "2026-12-18", from = "11:30"), absence("b", "2026-12-18", from = "10:40"),
            absence("c", "2026-12-16"), absence("d", "2026-12-18", points = 2.0), absence("e", "", excused = false),
        ))
        assertEquals(listOf(LocalDate.parse("2026-12-16"), LocalDate.parse("2026-12-18")), groups.map { it.deadline })
        assertEquals(listOf("b", "a"), groups[1].absences.map { it.id })
    }

    @Test fun vacationNextWeekFindsTheHolidayOfTheComingMonday() {
        val vacations = listOf(SchoolVacation("v", "Weihnachtsferien", "2026-12-19", "2027-01-03"))
        val note = vacationNextWeek(vacations, LocalDate.parse("2026-12-15"))!!
        assertEquals("Weihnachtsferien", note.name)
        assertEquals(LocalDate.parse("2027-01-03"), note.end)
        assertNull(vacationNextWeek(vacations, LocalDate.parse("2026-12-01")))
        assertNull(vacationNextWeek(vacations, LocalDate.parse("2027-01-05")))
    }

    private fun course(vararg marks: Pair<Double, Double>): CourseSummary {
        val list = marks.map { (mark, weight) -> WeightedMark(mark, weight, date = "2026-12-01") }
        val avg = list.sumOf { it.mark * it.weight } / list.sumOf { it.weight }
        return CourseSummary("c-Ma", "Mathematik", avg, ch.fasrv.fanotes.schulnetz.roundToHalf(avg), -1.0, true, 1.0, list)
    }

    @Test fun outlookNeedsAHighEnoughNextMark() {
        // 4, 3, 3.75 (x2), 3.5 (x0.5): average 3.61; a 4.5 brings the rounded average back to 4 (>= 3.75).
        val outlook = outlookFor(course(4.0 to 1.0, 3.0 to 1.0, 3.75 to 2.0, 3.5 to 0.5))
        assertTrue(outlook.achievable)
        assertEquals(4.5, outlook.needed!!, 0.0)
        assertTrue(outlook.after!! >= 3.75)
    }

    @Test fun outlookSaysWhenEvenASixIsNotEnough() {
        val outlook = outlookFor(course(1.0 to 5.0, 2.0 to 5.0))
        assertEquals(false, outlook.achievable)
        assertNull(outlook.needed)
    }

    @Test fun lastMarkDateIsTheLatestReadableDate() {
        val c = CourseSummary("c", "X", 4.0, 4.0, 0.0, true, 1.0, listOf(WeightedMark(4.0, 1.0, date = "2026-11-04"), WeightedMark(5.0, 1.0, date = "2026-11-26"), WeightedMark(5.0, 1.0, date = "")))
        assertEquals(LocalDate.parse("2026-11-26"), lastMarkDate(c))
        assertNull(lastMarkDate(CourseSummary("c", "X", null, null, 0.0, true, 1.0, emptyList())))
    }
}
