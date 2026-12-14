package ch.fasrv.fanotes.schulnetz

import java.time.Instant
import java.time.LocalDate
import java.time.ZonedDateTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TamTimetableTest {
    private fun fixture(name: String): String =
        requireNotNull(javaClass.classLoader.getResource("tam/$name")) { name }.readText()

    @Test fun aWeekBecomesLessonsMarksExamsEventsAndHolidays() {
        val read = parseTamTimetable(fixture("timetable-bmz.json"), "bmz")
        assertEquals(TamWeekKind.OK, read.kind)
        val week = read.week!!
        // 9001, 9002, 9003, 9004, 9005, 9006, 9009 are lessons; 9007 and 9008 are events; 9010 is a holiday.
        assertEquals(7, week.lessons.size)
        val math = week.lessons.first { it.id == "tam-bmz-9001" }
        assertEquals("2026-11-16T07:50:00", math.start)
        assertEquals("Mathematik", math.text)
        assertEquals("MAT", math.courseName)
        assertEquals("bmz:1234567", math.courseId)
        assertEquals(listOf("Max Muster"), math.teachers)
        assertEquals("", math.marker)
        assertTrue(math.isLesson())
        // Cancelled, room change (without the "none" part), teacher change, moved, added.
        val cancelled = week.lessons.first { it.id == "tam-bmz-9002" }
        assertEquals("cancelled", cancelled.marker)
        assertEquals("entfällt", cancelled.status)
        assertTrue(cancelled.isCancelled())
        assertEquals("Kursausfall", cancelled.comment)
        val room = week.lessons.first { it.id == "tam-bmz-9003" }
        assertEquals("changed", room.marker)
        assertEquals("B234", room.room)
        assertEquals("Raumänderung · Zimmerwechsel", room.comment)
        val teacher = week.lessons.first { it.id == "tam-bmz-9004" }
        assertEquals("changed", teacher.marker)
        assertEquals(listOf("Vera Ersatz"), teacher.teachers)
        assertEquals("Vera Ersatz", teacher.substitute)
        assertEquals("Vertretung", teacher.comment)
        val moved = week.lessons.first { it.id == "tam-bmz-9006" }
        assertEquals("moved", moved.marker)
        // A blank message is not appended; another school is named in the comment.
        assertEquals("Andere Schule: tbz", moved.comment)
        assertEquals("added", week.lessons.first { it.id == "tam-bmz-9009" }.marker)
        // The exam lesson is a lesson and an exam.
        val exam = week.exams.single()
        assertEquals("tam-bmz-exam-9005", exam.id)
        assertTrue(exam.isExamLike())
        // A reservation and a block are appointments, not lessons.
        assertEquals(listOf("tam-bmz-9007", "tam-bmz-9008"), week.events.map { it.id })
        assertTrue(week.events.none { it.isLesson() && !it.isExamLike() && it.eventType != "event" })
        assertEquals("Probe Chor", week.events[0].text)
        assertEquals("Aula", week.events[0].comment)
        assertEquals("event", week.events[1].eventType)
        // The holiday day carries the message as its name.
        assertEquals(listOf(TamHoliday("2026-11-21", "Beispielferien")), week.holidays)
    }

    @Test fun anotherSchoolsHolidayWithoutAMessageIsCalledFerien() {
        val week = parseTamTimetable(fixture("timetable-tbz.json"), "tbz").week!!
        assertEquals(listOf(TamHoliday("2026-11-23", "Ferien"), TamHoliday("2026-11-24", "Ferien")), week.holidays)
        assertEquals("tbz:7654321", week.lessons.single().courseId)
        assertEquals("AB-123", week.lessons.single().room)
    }

    @Test fun answersThatAreNotAWeek() {
        assertEquals(TamWeekKind.NOT_OFFERED, parseTamTimetable(fixture("timetable-notoffered.json"), "bmz").kind)
        assertEquals(TamWeekKind.INVALID, parseTamTimetable("""{"status":0,"message":"Sonst etwas"}""", "bmz").kind)
        assertEquals(TamWeekKind.INVALID, parseTamTimetable("<html>x</html>", "bmz").kind)
        assertEquals(TamWeekKind.INVALID, parseTamTimetable("""{"message":"x"}""", "bmz").kind)
        val free = parseTamTimetable("""{"status":1,"data":[]}""", "bmz")
        assertEquals(TamWeekKind.OK, free.kind)
        assertEquals(0, free.week!!.lessons.size)
    }

    @Test fun aRowWithoutATypeIdFallsBackToItsText() {
        val json = """{"status":1,"data":[{"id":5,"lessonDate":"2026-11-16","lessonStart":"07:50:00","lessonEnd":"08:35:00","title":"MAT","courseName":"MAT","timetableEntryTypeShort":"cancel","timetableEntryTypeLong":"canceled lesson"}]}"""
        assertEquals("cancelled", parseTamTimetable(json, "bmz").week!!.lessons.single().marker)
    }

    @Test fun theRequestForAWeekIsDstSafe() {
        val winter = tamTimetableForm("1", LocalDate.parse("2026-11-16")).toMap()
        assertEquals("1", winter["studentId[]"])
        assertEquals("classIds", winter["sort"])
        assertEquals("0", winter["holidaysOnly"])
        assertEquals(1794783600000L, winter.getValue("startDate").toLong())
        // The last day is Sunday at 00:00 (bmz) or Saturday (tbz).
        assertEquals(6 * 24 * 3600 * 1000L, winter.getValue("endDate").toLong() - winter.getValue("startDate").toLong())
        val tbz = tamTimetableForm("1", LocalDate.parse("2026-11-16"), 6).toMap()
        assertEquals(5 * 24 * 3600 * 1000L, tbz.getValue("endDate").toLong() - tbz.getValue("startDate").toLong())
        // The weeks around a clock change: every end and start is local midnight, and the last day starts exactly 6 days later
        // on the wall (the change happens on the Sunday after 00:00, so it falls inside the week but not before the last day starts).
        for (monday in listOf("2026-10-19", "2026-10-26", "2027-03-22", "2027-03-29")) {
            val form = tamTimetableForm("1", LocalDate.parse(monday)).toMap()
            val start = Instant.ofEpochMilli(form.getValue("startDate").toLong()).atZone(SCHOOL_ZONE)
            val end = Instant.ofEpochMilli(form.getValue("endDate").toLong()).atZone(SCHOOL_ZONE)
            assertEquals(LocalDate.parse(monday), start.toLocalDate())
            assertEquals(LocalDate.parse(monday).plusDays(6), end.toLocalDate())
            assertEquals(0, start.hour + start.minute)
            assertEquals(0, end.hour + end.minute)
        }
        // A last day after the change (a week starting on the Sunday of the change) is an hour longer than 6 x 24 h.
        val sunday = tamTimetableForm("1", LocalDate.parse("2026-10-25"), 7).toMap()
        assertEquals(6 * 24 * 3600 * 1000L + 3600 * 1000L, sunday.getValue("endDate").toLong() - sunday.getValue("startDate").toLong())
    }

    private val period = TamPeriod("85", "2026/27 HS", "2026-08-17", "2027-02-07")
    private val setup = TamSetup("bmz", "1", listOf(period), "85")
    private val today = LocalDate.parse("2026-11-18")
    private val now = Instant.parse("2026-11-18T10:00:00Z")
    private fun stamp(monday: String, minutesAgo: Long) = monday to now.minusSeconds(minutesAgo * 60).toString()

    @Test fun aLightReadAsksForThisWeekAndForNextWeekWhenItIsOld() {
        assertEquals(listOf("2026-11-16", "2026-11-23"), tamWeeks(setup, emptyMap(), today, now, light = true).map { it.toString() })
        assertEquals(listOf("2026-11-16"), tamWeeks(setup, mapOf(stamp("2026-11-23", 30)), today, now, light = true).map { it.toString() })
        assertEquals(listOf("2026-11-16", "2026-11-23"), tamWeeks(setup, mapOf(stamp("2026-11-23", 61)), today, now, light = true).map { it.toString() })
    }

    @Test fun aFullReadFollowsTheAgeRules() {
        val stamps = mapOf(
            stamp("2026-11-16", 10), stamp("2026-11-23", 10),
            stamp("2026-11-30", 10), stamp("2026-12-07", 7 * 60),
        )
        val weeks = tamWeeks(setup, stamps, today, now, light = false).map { it.toString() }
        // This and next week always, even when just read; +2 is fresh (under 6 h), +3 and +4 are due; later weeks never read.
        assertEquals(listOf("2026-11-16", "2026-11-23"), weeks.take(2))
        assertFalse("2026-11-30" in weeks)
        assertTrue("2026-12-07" in weeks && "2026-12-14" in weeks && "2026-12-21" in weeks)
        assertEquals(10, weeks.size)
        assertEquals(weeks.sorted(), weeks)
    }

    @Test fun weeksWithRecentStampsAreLeftAloneAndTheNumberIsCapped() {
        val monday = LocalDate.parse("2026-11-16")
        val recent = (-14..12).associate { stamp(monday.plusWeeks(it.toLong()).toString(), if (it in 0..4) 60 else 600) }
        val weeks = tamWeeks(setup, recent, today, now, light = false).map { it.toString() }
        // Weeks +2..+4 were read an hour ago (under 6 h), later weeks 10 h ago (under 24 h): only this and next week.
        assertEquals(listOf("2026-11-16", "2026-11-23"), weeks)
        val none = tamWeeks(setup, emptyMap(), today, now, light = false)
        assertEquals(10, none.size)
        // Future first and nearest first; the older weeks of the period come after them.
        assertEquals(monday, none.first())
        assertEquals(none.sorted(), none.take(none.count { !it.isBefore(monday) }))
    }

    @Test fun olderWeeksOfThePeriodAreReadOnlyWhenNeverRead() {
        val monday = LocalDate.parse("2026-11-16")
        val all = generateSequence(monday) { it.plusWeeks(1) }.takeWhile { !it.isAfter(LocalDate.parse("2027-02-01")) }.associate { stamp(it.toString(), 10) }
        val past = (1..14).associate { stamp(monday.minusWeeks(it.toLong()).toString(), 100000) }
        assertEquals(listOf(monday, monday.plusWeeks(1)), tamWeeks(setup, all + past, today, now, light = false))
        // One old week was never read.
        val hole = past - monday.minusWeeks(3).toString()
        assertEquals(listOf(monday, monday.plusWeeks(1), monday.minusWeeks(3)), tamWeeks(setup, all + hole, today, now, light = false))
    }

    @Test fun neverAsksBeyondThePeriodEnd() {
        val lastWeek = LocalDate.parse("2027-02-01")
        val late = LocalDate.parse("2027-02-03")
        val stampedNone = tamWeeks(setup, emptyMap(), late, Instant.parse("2027-02-03T10:00:00Z"), light = false)
        assertTrue(stampedNone.all { !it.isAfter(lastWeek) })
        assertEquals(lastWeek, stampedNone.first())
        // Next week would be the next semester: a light read does not ask.
        assertEquals(listOf(lastWeek), tamWeeks(setup, emptyMap(), late, Instant.parse("2027-02-03T10:00:00Z"), light = true))
        // After the end nothing is asked at all.
        assertTrue(tamWeeks(setup, emptyMap(), LocalDate.parse("2027-02-10"), Instant.parse("2027-02-10T10:00:00Z"), light = true).isEmpty())
    }

    @Test fun holidaysOfNeighbouringDaysFormOneRangeAcrossWeeks() {
        val days = listOf("2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-28", "2026-12-29")
        val first = mergeTamHolidays(emptyList(), setOf("2026-12-21"), days.take(5).map { TamHoliday(it, "Weihnachten") }, "bmz")
        assertEquals(listOf(SchoolVacation("tam-bmz-holiday-2026-12-21", "Weihnachten", "2026-12-21", "2026-12-25")), first)
        // The next week joins over the weekend; the range is one vacation.
        val second = mergeTamHolidays(first, setOf("2026-12-28"), days.drop(5).map { TamHoliday(it, "Weihnachten") }, "bmz")
        assertEquals(listOf(SchoolVacation("tam-bmz-holiday-2026-12-21", "Weihnachten", "2026-12-21", "2026-12-29")), second)
        // A different name or a one-day holiday stays apart.
        val third = mergeTamHolidays(second, setOf("2027-01-04"), listOf(TamHoliday("2027-01-05", "Berchtold")), "bmz")
        assertEquals(2, third.size)
        assertEquals("2027-01-05", third[1].end)
        assertEquals("tam-bmz-holiday-2027-01-05", third[1].id)
        // Reading a week again where the holiday is gone removes its days only.
        val fourth = mergeTamHolidays(second, setOf("2026-12-28"), emptyList(), "bmz")
        assertEquals(listOf(SchoolVacation("tam-bmz-holiday-2026-12-21", "Weihnachten", "2026-12-21", "2026-12-25")), fourth)
        // Vacations of another source stay untouched.
        val other = SchoolVacation("x", "Fremd", "2026-01-01", "2026-01-02")
        assertTrue(other in mergeTamHolidays(listOf(other), setOf("2026-12-21"), emptyList(), "bmz"))
    }

    @Test fun theNextCheckFollowsTheRhythm() {
        fun minutes(text: String, lessons: Boolean = false, holiday: Boolean = false, mode: BackgroundMode = BackgroundMode.NORMAL) =
            tamNextCheckMs(ZonedDateTime.parse("$text[Europe/Zurich]"), lessons, holiday, mode) / 60_000
        // Monday at school: every 20 min until 18:00; then every 3 h; the night waits for 07:00.
        assertEquals(20, minutes("2026-11-16T09:00:00+01:00"))
        assertEquals(20, minutes("2026-11-16T17:50:00+01:00"))
        assertEquals(180, minutes("2026-11-16T18:30:00+01:00"))
        assertEquals(11 * 60, minutes("2026-11-16T20:00:00+01:00"))
        assertEquals(8 * 60, minutes("2026-11-16T23:00:00+01:00"))
        assertEquals(4 * 60, minutes("2026-11-17T03:00:00+01:00"))
        assertEquals(9 * 60 + 30, minutes("2026-11-20T21:30:00+01:00"))
        // Saturday: every 3 h, every 20 min only with lessons. Sunday and holidays: every 3 h.
        assertEquals(180, minutes("2026-11-21T10:00:00+01:00"))
        assertEquals(20, minutes("2026-11-21T10:00:00+01:00", lessons = true))
        assertEquals(180, minutes("2026-11-22T10:00:00+01:00", lessons = true))
        assertEquals(180, minutes("2026-11-16T09:00:00+01:00", holiday = true))
        // Battery saver.
        assertEquals(60, minutes("2026-11-16T09:00:00+01:00", mode = BackgroundMode.SAVER))
        assertEquals(360, minutes("2026-11-16T09:00:00+01:00", holiday = true, mode = BackgroundMode.SAVER))
        // Across the change to winter time the morning is still 07:00 local: 10 hours on the wall, 11 on the clock.
        assertEquals(11 * 60, minutes("2026-10-24T21:00:00+02:00"))
    }
}
