package ch.fasrv.fanotes.schulnetz

import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Two schools in one view: nothing mixes, nothing gets lost, and every change goes back to the school it belongs to. */
class CombinedSchoolsTest {
    private fun lesson(id: String, start: String, end: String, name: String, room: String = "A1", course: String = name) = AgendaEvent(
        id, start, end, name, "", room, listOf("Lehrperson"), course, name, "", "0_stp", "", name, marker = "",
    )

    private fun grade(course: String, title: String, mark: Double, name: String = course) =
        SchoolGrade("$course-$title", name, course, name, title, "2026-11-02", mark, 1.0, true, null, "")

    private fun school(vararg grades: SchoolGrade, events: List<AgendaEvent> = emptyList(), at: String = "2026-12-14T10:00:00Z", weeks: Set<String> = setOf("2026-12-14")) = SchulnetzSnapshot(
        fetchedAt = at, grades = grades.toList(), events = events, weekRead = weeks.associateWith { at }, weekFetched = weeks.associateWith { at },
        weekSpanStart = "2026-08-17", weekSpanEnd = "2027-02-07",
    )

    private val bms = school(grade("bmz:1", "Test 1", 5.0, "Deutsch"), events = listOf(lesson("tam-bmz-1", "2026-12-14T08:00:00", "2026-12-14T08:45:00", "Deutsch", course = "bmz:1")))
    private val tbz = school(grade("tbz:1", "Test 1", 3.5, "Deutsch"), events = listOf(lesson("tam-tbz-1", "2026-12-15T08:00:00", "2026-12-15T08:45:00", "Modul 100", course = "tbz:1")), at = "2026-12-14T09:00:00Z")

    private fun both(a: SchulnetzSnapshot = bms, b: SchulnetzSnapshot = tbz) = CombinedSchools(listOf(SchoolPart("", "BMZ", a), SchoolPart("cabcdef", "TBZ", b)))

    @Test fun oneWeekOneGradeListAndEveryEntryKnowsItsSchool() {
        val view = both()
        assertEquals(listOf("BMZ", "TBZ"), view.snapshot.events.map { it.school })
        // The same subject name at two schools stays two courses with their own averages.
        val courses = courseSummaries(view.snapshot.grades)
        assertEquals(setOf(5.0, 3.5), courses.map { it.average }.toSet())
        assertEquals(setOf("BMZ", "TBZ"), courses.map { view.labelOfCourse(it.courseId) }.toSet())
        // "Last updated" is the older of the two reads.
        assertEquals("2026-12-14T09:00:00Z", view.snapshot.fetchedAt)
        // Ids are unchanged, so notices, hidden marks and stored files keep matching.
        assertEquals(bms.grades.map(::gradeTargetId) + tbz.grades.map(::gradeTargetId), view.snapshot.grades.map(::gradeTargetId))
    }

    @Test fun schoolsThatUseTheSameCourseIdNeverShareACourse() {
        val a = school(grade("M", "Test", 5.0))
        val b = school(grade("M", "Test", 4.0))
        val view = both(a, b)
        val courses = courseSummaries(view.snapshot.grades)
        assertEquals(2, courses.size)
        val second = view.snapshot.grades.last()
        assertNotEquals("M", second.courseId)
        // Revealing the second school's grade reaches that school, under the id it has there.
        assertEquals("cabcdef" to gradeTargetId(b.grades.single()), view.ownTarget(gradeTargetId(second)))
        assertEquals("" to gradeTargetId(a.grades.single()), view.ownTarget(gradeTargetId(view.snapshot.grades.first())))
        // A notice of the second school opens the second school's course.
        val link = view.shownLink("cabcdef", NotifyLink("grade", listOf(gradeTargetId(b.grades.single())), "M"))
        assertEquals(second.courseId, link.courseId)
        assertEquals(listOf(gradeTargetId(second)), routeNotify(link, view.snapshot).highlightIds)
        assertNull(view.ownTarget("unknown"))
    }

    @Test fun anEditedGradeBookGoesBackToItsSchools() {
        val view = both(school(grade("M", "Test", 5.0)), school(grade("M", "Test", 4.0)))
        val stored = mapOf(
            "" to GradeBook(own = listOf(OwnGrade("own-a", "old-course", "Alt", 5.0, 1.0, "2026-05-01")), archivedCourseIds = listOf("M")),
            "cabcdef" to GradeBook(own = listOf(OwnGrade("own-b", "M", "Eigene", 4.5, 1.0, "2026-11-01"))),
        )
        val shown = view.book(stored)
        assertEquals(listOf("own-a", "own-b"), shown.own.map { it.id })
        // Unchanged in, unchanged out: also the grade of a course that is no longer listed.
        assertEquals(stored, view.splitBook(shown, stored))
        val secondCourse = view.snapshot.grades.last().courseId
        val next = shown.copy(
            own = shown.own.filterNot { it.id == "own-a" } + OwnGrade("own-c", secondCourse, "Neu", 6.0, 1.0, "2026-12-01"),
            adjustments = listOf(GradeAdjustment(gradeTargetId(view.snapshot.grades.last()), mark = 5.5)),
        )
        val split = view.splitBook(next, stored)
        assertEquals(emptyList(), split.getValue("").own)
        assertEquals(listOf("M"), split.getValue("").archivedCourseIds)
        assertEquals(listOf("M", "M"), split.getValue("cabcdef").own.map { it.courseId })
        assertEquals(gradeTargetId(grade("M", "Test", 4.0)), split.getValue("cabcdef").adjustments.single().targetId)
    }

    @Test fun hidingALessonIsStoredInTheSchoolOfThatLesson() {
        val view = both()
        val stored = mapOf("" to hideSeries(bms.events.single(), emptyList()))
        val next = hideOnce(view.snapshot.events.last(), view.hidden(stored))
        val split = view.splitHidden(next, stored)
        assertEquals(stored.getValue(""), split.getValue(""))
        assertEquals(listOf("tam-tbz-1"), split.getValue("cabcdef").map { it.eventId })
        // Showing a lesson again removes the rule wherever it is stored.
        assertTrue(view.splitHidden(emptyList(), split).values.all { it.isEmpty() })
        val planned = planAbsence(view.snapshot.events.last(), emptyList(), now = 1L)
        assertEquals(1, view.splitPlanned(planned, emptyMap()).getValue("cabcdef").size)
        val guess = HypotheticalGrade("g", "tbz:1", "Was wenn", 5.0, 1.0)
        assertEquals(listOf(guess), view.splitGuesses(listOf(guess), emptyMap()).getValue("cabcdef"))
    }

    @Test fun lessonsWithTheSameNumberStayTwoLessons() {
        val a = school(events = listOf(lesson("77", "2026-12-14T08:00:00", "2026-12-14T08:45:00", "Deutsch")))
        val b = school(events = listOf(lesson("77", "2026-12-15T08:00:00", "2026-12-15T08:45:00", "Modul 100")))
        val view = both(a, b)
        assertEquals(2, view.snapshot.events.map { it.id }.distinct().size)
        val split = view.splitHidden(hideOnce(view.snapshot.events.last(), emptyList()), emptyMap())
        assertEquals(listOf("77"), split.getValue("cabcdef").map { it.eventId })
        assertTrue(split.getValue("").isEmpty())
        // The stored rule hides the second school's lesson only.
        assertEquals(listOf(view.snapshot.events.last().id), view.hidden(split).map { it.eventId })
    }

    @Test fun absencePointsCountOnlyTheSchoolWithAQuota() {
        fun report(id: String, day: String) = SchoolAbsence(id, day, day, "08:00", "08:45", "", "", false, false, "offen", pending = true)
        val a = bms.copy(absenceQuota = 60.0, absenceRemaining = 50.0, absences = listOf(report("a", "2026-12-14")))
        val view = both(a, tbz.copy(absences = listOf(report("b", "2026-12-15"))))
        assertEquals(2, view.snapshot.absences.size)
        assertEquals(absenceTally(a), view.absenceTally())
        val planned = planAbsence(view.snapshot.events.last(), emptyList(), now = 1L)
        val provisional = view.provisionalTally(planned, LocalDate.parse("2026-12-14"))
        assertEquals(0, provisional.plannedPoints)
        assertEquals(1, provisional.items.size)
    }

    @Test fun coursesAreGroupedBySchoolInListOrder() {
        val view = both()
        val groups = view.bySchool(courseSummaries(view.snapshot.grades)) { it.courseId }
        assertEquals(listOf("BMZ" to 5.0, "TBZ" to 3.5), groups.map { it.label to overallAverage(it.items) })
    }

    @Test fun aWeekOnlyOneSchoolHasReadIsNotComplete() {
        val today = LocalDate.parse("2026-12-14")
        val ahead = LocalDate.parse("2026-12-21")
        val a = bms.copy(weekRead = bms.weekRead + ("2026-12-21" to "2026-12-14T10:00:00Z"))
        assertEquals(WeekCoverage.UNREAD, lessonWeekCoverage(both(a).snapshot, ahead, today))
        assertEquals(WeekCoverage.LOADED, lessonWeekCoverage(both(a).snapshot, today, today))
        val b = tbz.copy(weekRead = tbz.weekRead + ("2026-12-21" to "2026-12-14T10:00:00Z"))
        assertEquals(WeekCoverage.LOADED, lessonWeekCoverage(both(a, b).snapshot, ahead, today))
        // A week after one school's semester is not missing there.
        assertEquals(WeekCoverage.LOADED, lessonWeekCoverage(both(a, tbz.copy(weekSpanEnd = "2026-12-20")).snapshot, ahead, today))
    }

    @Test fun holidaysOfOneSchoolAloneNameIt() {
        val shared = SchoolVacation("a", "Weihnachtsferien", "2026-12-21", "2027-01-03")
        val alone = SchoolVacation("b", "Weiterbildung", "2026-12-18", "2026-12-18")
        val view = both(bms.copy(vacations = listOf(shared, alone)), tbz.copy(vacations = listOf(shared.copy(id = "c"))))
        assertEquals(listOf("Weiterbildung (BMZ)", "Weihnachtsferien"), view.snapshot.vacations.map { it.name })
    }

    @Test fun aLessonBothSchoolsListIsShownOnce() {
        val same = bms.events.single().copy(id = "tam-tbz-9", courseId = "tbz:9")
        val view = both(bms, tbz.copy(events = tbz.events + same))
        assertEquals(2, view.snapshot.events.size)
    }

    @Test fun theViewIsNeverPartOfAStoredSnapshot() {
        val json = both().snapshot.toNormalizedJson()
        assertFalse(json.contains("partialWeeks") || json.contains("\"school\""))
    }

    @Test fun theSecondSchoolTurnsTheCommonViewOn() {
        val (one, first) = ConnectionRegistry().add(SchoolProvider.TAM, "", "https://intranet.tam.ch/bmz", "aaaaaa", "")
        assertFalse(one.showsAll)
        val second = SchoolConnection("bbbbbb", SchoolProvider.TAM, "TAM TBZ", "https://intranet.tam.ch/tbz", "cbbbbbb")
        val two = one.listed(second)
        assertTrue(two.showsAll)
        // The first connection stays the one settings and commute belong to.
        assertEquals(first.id, two.active?.id)
        assertEquals(two, parseConnectionRegistry(two.toJson()))
        assertFalse(two.activate(second.id).showsAll)
        assertTrue(two.activate(second.id).showAll().showsAll)
        assertFalse(two.remove(first.id).showsAll)
        // An install that already had two connections keeps showing one until the user asks.
        assertFalse(ConnectionRegistry(two.connections, first.id).showsAll)
        assertFalse(one.toJson().contains("together"))
    }
}
