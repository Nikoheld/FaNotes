package ch.fasrv.fanotes.schulnetz

import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.test.*

/** One request for the school year, appointments from the timetable, stable ids and the unreleased-grade star. Synthetic data only. */
class YearReadTest {
    private val today = LocalDate.of(2026, 12, 12)
    private val now: ZonedDateTime = today.atTime(10, 0).atZone(ZoneId.of("Europe/Zurich"))

    private fun event(
        position: Int, identity: String?, kind: String, start: String, end: String, text: String,
        room: String = "", course: String = "", note: String = "", teacher: String = "",
    ): String = "<event id='$position'><start_date>$start</start_date><end_date>$end</end_date><text>$text</text>" +
        "<event_type>$kind</event_type>" + (identity?.let { "<identity>$it</identity>" } ?: "") +
        "<zimmerkuerzel>$room</zimmerkuerzel><kurskuerzel>$course</kurskuerzel><kommentar>$note</kommentar><lehrerkuerzelname>$teacher</lehrerkuerzelname></event>"

    private fun answer(vararg events: String) = "<data>${events.joinToString("")}</data>"

    /** The same school week as main reads it (positions) and as the new read does (identities). */
    private fun lessons(stable: Boolean, room: String = "A1", moved: Boolean = false): List<AgendaEvent> {
        val day = if (moved) "2026-12-22" else "2026-12-15"
        return parseSchedulerXml(answer(
            event(0, if (stable) "11_rv_-1" else null, "0_stp", "2026-12-14 08:00:00", "2026-12-14 08:45:00", "Mathematik", "B2", "Mat-26a-1"),
            event(1, if (stable) "12_rv_-2" else null, "0_stp", "$day 09:00:00", "$day 09:45:00", "Deutsch", room, "Deu-26a-1"),
            event(2, if (stable) "13_rv_-3" else null, "0_stp", "2026-12-16 10:00:00", "2026-12-16 10:45:00", "Physik", "C3", "Phy-26a-1"),
        ))
    }

    private fun exams(stable: Boolean, clock: String = "08:00"): List<AgendaEvent> = parseSchedulerXml(answer(
        event(0, if (stable) "pru77" else null, "1_pru", "2026-12-17 $clock:00", "2026-12-17 08:45:00", "Test Chemie", "D4"),
    )).map { it.copy(eventType = "exam") }

    private fun appointment(stable: Boolean, extra: Boolean = false): List<AgendaEvent> {
        // The last one lies far ahead, as in a list of the whole school year: new appointments inside it are news.
        val list = mutableListOf(event(0, "trm1", "5_trm", "2026-12-18 00:00:00", "2026-12-19 00:00:00", "Skitag"),
            event(9, "trm9", "5_trm", "2027-06-30 00:00:00", "2027-07-01 00:00:00", "Sommerfest"))
        if (extra) list += event(1, "trm2", "5_trm", "2026-12-21 17:30:00", "2026-12-21 19:00:00", "Elternabend")
        return termineFromRange(parseSchedulerXml(answer(*list.toTypedArray()))).let {
            if (stable) it else it.map { event -> event.copy(id = "term-" + event.id) }
        }
    }

    private fun snapshot(stable: Boolean, lessons: List<AgendaEvent> = lessons(stable), exams: List<AgendaEvent> = exams(stable), appointments: List<AgendaEvent> = appointment(stable)) =
        SchulnetzSnapshot(
            fetchedAt = "2026-12-12T09:00:00Z",
            events = lessons + appointments,
            exams = exams,
            weekFetched = mapOf("2026-12-14" to "2026-12-12T09:00:00Z"),
            weekRead = mapOf("2026-12-14" to "2026-12-12T09:00:00Z"),
        )

    private fun lessonsOf(list: List<AgendaEvent>) = list.filter { it.isLesson() }

    private fun diff(previous: SchulnetzSnapshot, next: SchulnetzSnapshot) = diffSnapshots(previous, next, NotifySettings(), today, now)

    // --- ids -------------------------------------------------------------------------------------------------------

    @Test fun theIdentityNamesAnEventAndThePositionOnlyWhenThereIsNone() {
        assertEquals(listOf("11_rv_-1", "12_rv_-2", "13_rv_-3"), lessons(stable = true).map { it.id })
        assertEquals(listOf("0", "1", "2"), lessons(stable = false).map { it.id })
        assertEquals("pru77", exams(stable = true).single().id)
    }

    // --- the first read after the change -----------------------------------------------------------------------------

    @Test fun theFirstReadWithStableIdsAnnouncesNothing() {
        assertEquals(emptyList(), diff(snapshot(stable = false), snapshot(stable = true)).map { it.title })
    }

    @Test fun aRealChangeInTheSameReadIsStillAnnouncedOnceEach() {
        val before = snapshot(stable = false)
        val after = snapshot(stable = true, lessons = lessons(true, room = "A9"), exams = exams(true, clock = "09:00"), appointments = appointment(true, extra = true))
        val titles = diff(before, after).map { it.title }.sorted()
        assertEquals(listOf("Neuer Termin", "Prüfung verschoben", "Raum geändert"), titles)
    }

    @Test fun aMoveOfAStableLessonToAnotherWeekIsOneChange() {
        val before = snapshot(stable = true)
        val after = snapshot(stable = true, lessons = lessons(true, moved = true))
        val changes = diff(before, after)
        assertEquals(1, changes.size, changes.toString())
        assertEquals("Zeit geändert", changes.single().title)
    }

    @Test fun aPastAppointmentOfAGoodRangeAnswerIsNotNewButAnUpcomingOneIs() {
        val old = termineFromRange(parseSchedulerXml(answer(
            event(0, "trm1", "5_trm", "2026-12-18 00:00:00", "2026-12-19 00:00:00", "Skitag"),
            event(9, "trm99", "5_trm", "2027-06-30 00:00:00", "2027-07-01 00:00:00", "Sommerfest"),
        ))).map { it.copy(id = "term-" + it.id) }
        val year = parseSchedulerXml(answer(
            *(1..12).map { event(it, "trm${100 + it}", "5_trm", "2026-09-${10 + it} 00:00:00", "2026-09-${11 + it} 00:00:00", "Vergangen $it") }.toTypedArray(),
            event(0, "trm1", "5_trm", "2026-12-18 00:00:00", "2026-12-19 00:00:00", "Skitag"),
            event(9, "trm99", "5_trm", "2027-06-30 00:00:00", "2027-07-01 00:00:00", "Sommerfest"),
            event(20, "trm9", "5_trm", "2026-12-21 17:30:00", "2026-12-21 19:00:00", "Elternabend"),
        ))
        val before = SchulnetzSnapshot(fetchedAt = "x", events = old)
        val after = SchulnetzSnapshot(fetchedAt = "y", events = termineFromRange(year))
        val changes = diff(before, after)
        assertEquals(listOf("Neuer Termin"), changes.map { it.title })
        assertTrue(changes.single().body.contains("Elternabend"))
    }

    @Test fun theFirstReadWithTheYearListAnnouncesNoNewAppointmentAtAll() {
        val old = termineFromRange(parseSchedulerXml(answer(event(0, "trm1", "5_trm", "2026-12-18 00:00:00", "2026-12-19 00:00:00", "Skitag")))).map { it.copy(id = "term-" + it.id) }
        val year = parseSchedulerXml(answer(
            event(0, "trm1", "5_trm", "2026-12-18 00:00:00", "2026-12-19 00:00:00", "Skitag"),
            event(21, "trmfrn_7", "5_trm", "2026-12-21 17:30:00", "2026-12-21 19:00:00", "Elternabend"),
        ))
        val before = SchulnetzSnapshot(fetchedAt = "x", events = old)
        assertEquals(emptyList(), diff(before, SchulnetzSnapshot(fetchedAt = "y", events = termineFromRange(year), termineFetchedAt = "2026-12-12T09:00:00Z")).map { it.title })
        // From the next read on, a really new one is announced again.
        val second = SchulnetzSnapshot(fetchedAt = "y", events = termineFromRange(year), termineFetchedAt = "2026-12-12T09:00:00Z")
        val more = termineFromRange(year) + termineFromRange(parseSchedulerXml(answer(event(30, "trm77", "5_trm", "2026-12-19 17:30:00", "2026-12-19 19:00:00", "Neuer Anlass"))))
        assertEquals(listOf("Neuer Termin"), diff(second, second.copy(events = more, termineFetchedAt = "2026-12-12T10:00:00Z")).map { it.title })
    }

    @Test fun aTimedAppointmentWithoutAnEndTimeStoresTheDayOnlyAsItsEnd() {
        val open = termineFromRange(parseSchedulerXml(answer(event(0, "trm5", "5_trm", "2026-12-18 18:00:00", "2026-12-18 18:00:00", "Konzert")))).single()
        assertEquals("2026-12-18T18:00:00", open.start.replace(" ", "T"))
        assertEquals("2026-12-18", open.end)
        val timed = termineFromRange(parseSchedulerXml(answer(event(0, "trm6", "5_trm", "2026-12-18 18:00:00", "2026-12-18 19:30:00", "Konzert")))).single()
        assertEquals("19:30", schulnetzClock(timed.end))
    }

    @Test fun storedAppointmentsWithoutAnyDateAreDroppedByTheReplacement() {
        val undated = appointment(false).first().copy(id = "term-3", start = "", end = "")
        val lesson = lessonsOf(appointment(false)).firstOrNull()
        val range = schoolYearRange(today, null)
        val out = replaceAppointments(listOfNotNull(undated, lesson), emptyList(), range)
        assertTrue(out.none { it.id == "term-3" })
        assertEquals(listOfNotNull(lesson).size, out.size)
    }

    @Test fun anAllDayAppointmentShowsOnEveryDayUpToItsLastDay() {
        val trip = termineFromRange(parseSchedulerXml(answer(event(0, "trm8", "5_trm", "2026-12-14 00:00:00", "2026-12-17 00:00:00", "Skilager")))).single()
        assertEquals("2026-12-16", trip.end)
        val days = eventsByLocalDay(listOf(trip)).keys.map { it.toString() }
        assertEquals(listOf("2026-12-14", "2026-12-15", "2026-12-16"), days)
        assertEquals(1, eventsOn(listOf(trip), LocalDate.of(2026, 12, 16)).size)
        assertEquals(0, eventsOn(listOf(trip), LocalDate.of(2026, 12, 17)).size)
        val timed = termineFromRange(parseSchedulerXml(answer(event(0, "trm9", "5_trm", "2026-12-14 17:30:00", "2026-12-15 08:00:00", "Nachtlauf")))).single()
        assertEquals(listOf("2026-12-14"), eventsByLocalDay(listOf(timed)).keys.map { it.toString() })
    }

    @Test fun aMultiDayAppointmentIsOneWidgetRowPerDayAndNeverALesson() {
        val zone = ZoneId.of("Europe/Zurich")
        val trip = termineFromRange(parseSchedulerXml(answer(event(0, "trm8", "5_trm", "2026-12-14 00:00:00", "2026-12-17 00:00:00", "Skilager")))).single()
        val lesson = lessons(true).first()
        fun rowsAt(day: String) = widgetRowsOf(listOf(trip), java.time.Instant.parse("${day}T06:00:00Z"), zone).filter { !it.heading && it.day == LocalDate.parse(day) }
        assertEquals(listOf("Skilager"), rowsAt("2026-12-14").map { it.title })
        assertEquals(listOf("Skilager"), rowsAt("2026-12-15").map { it.title })
        assertEquals(listOf("Skilager"), rowsAt("2026-12-16").map { it.title })
        assertEquals(emptyList(), rowsAt("2026-12-17"))
        assertEquals(emptyList(), upcomingLessons(listOf(trip).filter { it.isLesson() }, java.time.Instant.parse("2026-12-14T06:00:00Z"), zone))
        assertTrue(trip.isFeedAppointment() && !trip.isLesson() && !trip.isExamLike() && lesson.isLesson())
    }

    // --- range ---------------------------------------------------------------------------------------------------------

    @Test fun theSchoolYearRunsFromAugustToJulyAndIsWidenedToTheSemesterSpan() {
        assertEquals(WeekSpan(LocalDate.of(2026, 8, 1), LocalDate.of(2027, 7, 31)), schoolYearRange(today, null))
        assertEquals(WeekSpan(LocalDate.of(2025, 8, 1), LocalDate.of(2026, 7, 31)), schoolYearRange(LocalDate.of(2026, 3, 1), null))
        assertEquals(WeekSpan(LocalDate.of(2026, 7, 20), LocalDate.of(2027, 8, 15)),
            schoolYearRange(today, WeekSpan(LocalDate.of(2026, 7, 20), LocalDate.of(2027, 8, 15))))
        assertEquals(WeekSpan(LocalDate.of(2026, 8, 1), LocalDate.of(2027, 7, 31)),
            schoolYearRange(today, WeekSpan(LocalDate.of(2026, 9, 1), LocalDate.of(2027, 1, 31))))
    }

    @Test fun anAnswerWithoutItsClosingTagIsNotComplete() {
        assertTrue(rangeAnswerComplete("<data><event/></data>\n"))
        assertFalse(rangeAnswerComplete("<data><event><text>x</text></event>"))
        assertFalse(rangeAnswerComplete(""))
    }

    // --- appointments -------------------------------------------------------------------------------------------------

    @Test fun anAllDayAppointmentEndsOnItsLastDayWithoutAClock() {
        val parsed = parseSchedulerXml(answer(
            event(0, "trm1", "5_trm", "2026-12-18 00:00:00", "2026-12-19 00:00:00", "Skitag", note = "Bus um 7"),
            event(1, "trm2", "5_trm", "2026-12-21 00:00:00", "2026-12-24 00:00:00", "Projektwoche"),
            event(2, "trm3", "5_trm", "2026-12-22 17:30:00", "2026-12-22 19:00:00", "Elternabend"),
            event(3, "pru9", "1_pru", "2026-12-23 08:00:00", "2026-12-23 08:45:00", "Test Bio"),
            event(4, "trm4", "5_trm", "2026-12-23 08:00:00", "2026-12-23 09:00:00", "Test Chemie"),
        ))
        val termine = termineFromRange(parsed).associateBy { it.text }
        assertEquals(setOf("Skitag", "Projektwoche", "Elternabend"), termine.keys)
        with(termine.getValue("Skitag")) { assertEquals("2026-12-18", start); assertEquals("2026-12-18", end); assertEquals("Bus um 7", comment) }
        with(termine.getValue("Projektwoche")) { assertEquals("2026-12-21", start); assertEquals("2026-12-23", end) }
        with(termine.getValue("Elternabend")) { assertEquals("2026-12-22T17:30:00", start); assertEquals("2026-12-22T19:00:00", end) }
        for (event in termine.values) {
            assertEquals("event", event.eventType); assertEquals("", event.room); assertEquals(event.text, event.courseName)
            assertEquals(event.text, event.timetableText); assertFalse(event.isLesson()); assertFalse(event.isExamLike())
        }
    }

    @Test fun theLastDayOfAnAllDayAppointmentMatchesWhatTheTerminlisteGave() {
        val html = """<table id="tblTerminliste"><tr><th>Wv</th><th>Datum von</th><th>Wb</th><th>Datum bis</th><th>von</th><th>bis</th><th>Ort</th><th>Beschreibung</th><th>Bemerkung</th></tr>
            <tr><td></td><td>Mo, 21.12.2026</td><td></td><td>Mi, 23.12.2026</td><td></td><td></td><td></td><td>Projektwoche</td><td></td></tr></table>"""
        val old = parseTerminliste(html).single()
        val new = termineFromRange(parseSchedulerXml(answer(event(2, "trm2", "5_trm", "2026-12-21 00:00:00", "2026-12-24 00:00:00", "Projektwoche")))).single()
        assertEquals(old.start, new.start)
        assertEquals(old.end, new.end)
    }

    @Test fun aRangeReplacesAppointmentsInsideItAndKeepsLessonsExamsAndThoseOutside() {
        val range = WeekSpan(LocalDate.of(2026, 8, 1), LocalDate.of(2027, 7, 31))
        val old = listOf(
            appointment(false).first().copy(id = "term-in"),
            appointment(false).first().copy(id = "term-before", start = "2026-07-30", end = "2026-07-30"),
            appointment(false).first().copy(id = "term-after", start = "2027-08-02", end = "2027-08-02"),
        ) + lessons(true) + exams(true)
        val out = replaceAppointments(old, appointment(true, extra = true), range)
        assertEquals(setOf("term-before", "term-after", "trm1", "trm2", "trm9"), out.filter { !it.isLesson() && !it.isExamLike() }.map { it.id }.toSet())
        assertEquals(3, out.count { it.isLesson() })
        assertEquals(1, out.count { it.isExamLike() })
        assertEquals(emptyList(), replaceAppointments(old, emptyList(), range).filter { it.id == "term-in" })
    }

    // --- snapshots ------------------------------------------------------------------------------------------------

    @Test fun theNewFieldsSurviveTheJsonAndAbsentStaysApartFromEmpty() {
        val full = SchulnetzSnapshot(termineFetchedAt = "2026-12-12T09:00:00Z", unreleasedGrades = listOf(UnreleasedGrade("Mat-26a-1", "Mathematik", "Test 3", "2026-12-01")))
        assertEquals(full.unreleasedGrades, parseNormalizedSnapshot(full.toNormalizedJson())?.unreleasedGrades)
        assertEquals("2026-12-12T09:00:00Z", parseNormalizedSnapshot(full.toNormalizedJson())?.termineFetchedAt)
        val empty = SchulnetzSnapshot(unreleasedGrades = emptyList())
        assertTrue(empty.toNormalizedJson().contains("\"unreleasedGrades\":[]"))
        assertEquals(emptyList(), parseNormalizedSnapshot(empty.toNormalizedJson())?.unreleasedGrades)
        val absent = SchulnetzSnapshot()
        assertFalse(absent.toNormalizedJson().contains("unreleasedGrades"))
        assertNull(parseNormalizedSnapshot(absent.toNormalizedJson())?.unreleasedGrades)
        assertEquals("", parseNormalizedSnapshot(absent.toNormalizedJson())?.termineFetchedAt)
    }

    @Test fun theNewerAppointmentListWinsAlsoWhenEmptyAndOneSidedStampsWin() {
        val skiing = appointment(true)
        val phoneOld = SchulnetzSnapshot(events = lessons(false) + skiing.map { it.copy(id = "term-" + it.id) })
        val serverNew = SchulnetzSnapshot(events = lessons(true), termineFetchedAt = "2026-12-12T09:00:00Z")
        // Only the server says when: its (empty) list wins.
        assertEquals(0, adoptServerSnapshot(phoneOld, serverNew).events.count { !it.isLesson() })
        assertEquals("2026-12-12T09:00:00Z", adoptServerSnapshot(phoneOld, serverNew).termineFetchedAt)
        // Only the phone says when: the server copy of an older app does not take the appointments away.
        val phoneNew = SchulnetzSnapshot(events = lessons(true) + skiing, termineFetchedAt = "2026-12-12T09:00:00Z")
        val serverOld = SchulnetzSnapshot(events = lessons(false) + skiing.map { it.copy(id = "term-" + it.id) })
        assertEquals(listOf("trm1", "trm9"), adoptServerSnapshot(phoneNew, serverOld).events.filter { !it.isLesson() }.map { it.id })
        // Both say: the newer one wins.
        val olderServer = serverOld.copy(termineFetchedAt = "2026-12-11T09:00:00Z")
        assertEquals(listOf("trm1", "trm9"), adoptServerSnapshot(phoneNew, olderServer).events.filter { !it.isLesson() }.map { it.id })
        val newerServer = SchulnetzSnapshot(events = lessons(true), termineFetchedAt = "2026-12-13T09:00:00Z")
        assertEquals(0, adoptServerSnapshot(phoneNew, newerServer).events.count { !it.isLesson() })
        // Neither says: today's rule, the server's list unless it is empty.
        val neither = SchulnetzSnapshot(events = lessons(false))
        assertEquals(2, adoptServerSnapshot(phoneOld.copy(termineFetchedAt = ""), neither).events.count { !it.isLesson() })
    }

    @Test fun unreleasedGradesTravelWithTheGradesThatAreAdopted() {
        val mark = SchoolGrade("g", "Mathematik", "Mat-26a-1", "Mathematik", "Test 1", "2026-11-01", 5.0, 1.0, true, 5.0, "")
        val star = listOf(UnreleasedGrade("Mat-26a-1", "Mathematik"))
        val phone = SchulnetzSnapshot(grades = listOf(mark), unreleasedGrades = emptyList(), gradeParser = GRADE_PARSER_VERSION)
        val server = SchulnetzSnapshot(grades = listOf(mark), unreleasedGrades = star, gradeParser = GRADE_PARSER_VERSION, gradesReadComplete = true)
        assertEquals(star, adoptServerSnapshot(phone, server).unreleasedGrades)
        // An older server has no list: the phone keeps its own.
        assertEquals(emptyList(), adoptServerSnapshot(phone, server.copy(unreleasedGrades = null)).unreleasedGrades)
        // The server's grades are not trusted: the phone's stay with their stars.
        assertEquals(emptyList(), adoptServerSnapshot(phone, server.copy(gradesReadComplete = false)).unreleasedGrades)
    }

    // --- the star on the grades page -------------------------------------------------------------------------------

    private fun gradesPage(course: String = "Mat-26a-1", courseCells: String = "<td>5.0</td>", exams: String = "<tr><td>01.11.2026</td><td>Test 1</td><td>5.0</td><td>1</td></tr>", legend: Boolean = true): String =
        "<html><body><main><table><tr><th>Kurs</th><th>Durchschnitt</th></tr>" +
            "<tr><td><b>$course</b> Mathematik</td>$courseCells</tr><tr><td colspan='2'><table>$exams</table></td></tr></table>" +
            (if (legend) "<ul><li>Die Markierung * bedeutet, dass nicht freigegebene Noten existieren.</li></ul>" else "") +
            "</main></body></html>"

    @Test fun theLegendAndTooltipsAndScriptsAreNoStar() {
        val page = gradesPage(
            courseCells = "<td>5.0<div class=\"mdl-tooltip\">Details *</div><script>var a = '*';</script></td>",
            exams = "<tr><td>01.11.2026</td><td>Test 1</td><td>5.0<span class=\"mdl-tooltip\">Gewicht *</span></td><td>1</td></tr>",
        )
        assertEquals(emptyList(), parseUnreleasedGrades(page))
        assertEquals(1, parseGradesPage(page).size)
    }

    @Test fun aStarAtTheAverageOrTheCourseIsAtCourseLevel() {
        val atAverage = parseUnreleasedGrades(gradesPage(courseCells = "<td>5.0 *</td>"))
        assertEquals(listOf(UnreleasedGrade("Mat-26a-1", "Mathematik", "", "")), atAverage)
        val ownCell = parseUnreleasedGrades(gradesPage(courseCells = "<td>5.0</td><td>*</td>"))
        assertEquals(atAverage, ownCell)
        // The course name and ids stay as they were without the star.
        val grades = parseGradesPage(gradesPage(courseCells = "<td>5.0 *</td>"))
        assertEquals(parseGradesPage(gradesPage()).map { it.id }, grades.map { it.id })
        assertEquals(parseGradesPage(gradesPage()).map { it.courseGrade }, grades.map { it.courseGrade })
    }

    @Test fun aStarAtAnExamNamesItAndBeatsTheCourseLevel() {
        val page = gradesPage(
            courseCells = "<td>5.0 *</td>",
            exams = "<tr><td>01.11.2026</td><td>Test 1</td><td>5.0</td><td>1</td></tr><tr><td>20.11.2026</td><td>Test 2</td><td>*</td><td>1</td></tr>",
        )
        assertEquals(listOf(UnreleasedGrade("Mat-26a-1", "Mathematik", "Test 2", "2026-11-20")), parseUnreleasedGrades(page))
        // The marked row stays a row without a mark; the marks, weights and ids of the others do not move.
        val grades = parseGradesPage(page)
        assertEquals(listOf(5.0, null), grades.map { it.mark })
        assertEquals(listOf(1.0, 1.0), grades.map { it.weight })
        assertEquals(parseGradesPage(page.replace("<td>*</td>", "<td></td>")).map { it.id }, grades.map { it.id })
    }

    @Test fun twoStarredExamsAreTwoEntriesAndAStarOnAMarkKeepsTheMark() {
        val page = gradesPage(exams = "<tr><td>01.11.2026</td><td>Test 1</td><td>5.0 *</td><td>1</td></tr><tr><td>20.11.2026</td><td>Test 2 *</td><td></td><td>2</td></tr>")
        assertEquals(setOf("Test 1", "Test 2"), parseUnreleasedGrades(page).map { it.title }.toSet())
        val grades = parseGradesPage(page)
        assertEquals(5.0, grades[0].mark)
        assertEquals("Test 2", grades[1].title)
        assertEquals(2.0, grades[1].weight)
    }

    @Test fun aCourseWithoutAnyMarkYetCanCarryTheStar() {
        val page = "<html><body><main><table><tr><td><b>Phy-26a-1</b> Physik</td><td>--</td><td>*</td></tr></table></main></body></html>"
        assertEquals(listOf(UnreleasedGrade("Phy-26a-1", "Physik")), parseUnreleasedGrades(page))
    }

    private fun tablePage(courseRow: String, exams: String = "<tr><td>01.11.2026</td><td>Test 1</td><td>5</td><td>1</td></tr>") =
        "<html><body><table><tr><th>Kurs</th><th>Durchschnitt</th><th></th></tr>" +
            "<tr><td><b>Mat 2.3 (abc)</b><br>Mathematik</td>$courseRow</tr>" +
            "<tr><td colspan='3'><table>$exams</table></td></tr>" +
            "<tr><td><b>Deu 1.1 (xyz)</b><br>Deutsch</td><td>4.5</td><td><div id='m' style='display: none;'>Pflichtfeld *</div><script>var a = '*';</script></td></tr>" +
            "<tr><td colspan='3'><table><tr><td>02.11.2026</td><td>Aufsatz</td><td>4.5</td><td>1</td></tr></table></td></tr></table>" +
            "<ul><li>Die Markierung * bedeutet, dass nicht freigegebene Noten existieren.</li></ul></body></html>"

    @Test fun theKursDurchschnittLayoutIsScannedToo() {
        // No star: hidden form text, scripts and the legend are no star.
        assertEquals(emptyList(), parseUnreleasedGrades(tablePage("<td>5.0</td><td></td>")))
        assertEquals(listOf(UnreleasedGrade("Mat 2.3 (abc)", "Mat 2.3 (abc) Mathematik")), parseUnreleasedGrades(tablePage("<td>5.0 *</td><td></td>")))
        val exam = parseUnreleasedGrades(tablePage("<td>5.0</td><td></td>", "<tr><td>01.11.2026</td><td>Test 1</td><td>5</td><td>1</td></tr><tr><td>15.11.2026</td><td>Test 2</td><td>*</td><td>1</td></tr>"))
        assertEquals(listOf(UnreleasedGrade("Mat 2.3 (abc)", "Mat 2.3 (abc) Mathematik", "Test 2", "2026-11-15")), exam)
        val clean = parseSchulnetzCourseTable(tablePage("<td>5.0</td><td></td>"))
        val starred = parseSchulnetzCourseTable(tablePage("<td>5.0 *</td><td></td>"))
        assertEquals(clean.map { it.id to it.courseGrade }, starred.map { it.id to it.courseGrade })
        assertEquals(clean.map { it.course }, starred.map { it.course })
    }

    @Test fun theStarsAreReplacedOnlyWhenTheGradesWereRead() {
        val before = SchulnetzSnapshot(unreleasedGrades = listOf(UnreleasedGrade("Mat-26a-1", "Mathematik")))
        val next = SchulnetzSnapshot(unreleasedGrades = emptyList())
        assertEquals(emptyList(), keepStoredRead(before, next, blocked = false, timetableFailed = false, gradesComplete = true).unreleasedGrades)
        assertEquals(before.unreleasedGrades, keepStoredRead(before, next, blocked = false, timetableFailed = false, gradesComplete = false).unreleasedGrades)
        assertEquals(before.unreleasedGrades, keepStoredRead(before, next, blocked = true, timetableFailed = false, okPages = 0).unreleasedGrades)
        assertNull(keepStoredRead(null, SchulnetzSnapshot(), blocked = false, timetableFailed = false).unreleasedGrades)
    }

    // --- the notice -----------------------------------------------------------------------------------------------

    private fun mark(course: String, n: Int) = SchoolGrade("$course-$n", "Mathematik", course, "Mathematik", "Test $n", "2026-11-0$n", 5.0, 1.0, true, 5.0, "")
    private fun withStars(vararg stars: UnreleasedGrade, marks: Int = 2) =
        SchulnetzSnapshot(grades = (1..marks).map { mark("Mat-26a-1", it) }, unreleasedGrades = stars.toList())
    private val course = UnreleasedGrade("Mat-26a-1", "Mathematik")
    private fun exam(n: Int) = UnreleasedGrade("Mat-26a-1", "Mathematik", "Test $n", "2026-11-2$n")

    @Test fun aNewStarIsOneNoticeWithTheAgreedIdAndNotAMark() {
        val changes = diff(withStars(), withStars(exam(3)))
        val change = changes.single()
        assertEquals("unreleased:Mat-26a-1:2026-11-23:Test 3:2", change.id)
        assertEquals("grade", change.category)
        assertEquals("Note eingetragen", change.title)
        assertEquals("Mathematik · Test 3: noch nicht freigegeben", change.body)
        assertEquals("Mat-26a-1", change.courseId)
        assertTrue(isUnreleasedChange(change))
        assertEquals("grade-new", notifyAlertKind(change))
        assertEquals("unreleased:Mat-26a-1:::2", diff(withStars(), withStars(course)).single().id)
    }

    @Test fun aPreviousSnapshotWithoutTheListIsABaselineAndAnEmptyOneIsNone() {
        assertEquals(emptyList(), diff(withStars().copy(unreleasedGrades = null), withStars(course)))
        assertEquals(1, diff(withStars().copy(unreleasedGrades = emptyList()), withStars(course)).size)
        assertEquals(emptyList(), diff(withStars(course), withStars(course)))
        assertEquals(emptyList(), diff(withStars(course), withStars(course).copy(unreleasedGrades = null)))
    }

    @Test fun aFlappingStarRepeatsTheSameIdAndAReleaseMakesTheNextStarNew() {
        val first = diff(withStars(), withStars(course)).single().id
        val again = diff(withStars(), withStars(course)).single().id
        assertEquals(first, again)
        // Released: one more mark. A new star after it has another n.
        val next = diff(withStars(marks = 2), withStars(course, marks = 3)).single { isUnreleasedChange(it) }.id
        assertNotEquals(first, next)
        assertTrue(next.endsWith(":3"))
    }

    @Test fun aStarThatMovesBetweenCourseAndExamIsNotNews() {
        assertEquals(emptyList(), diff(withStars(course), withStars(exam(3))))
        assertEquals(emptyList(), diff(withStars(exam(3)), withStars(course)))
        assertEquals(emptyList(), diff(withStars(exam(3)), withStars(exam(3))))
    }

    @Test fun aSecondStarredExamIsNews() {
        val changes = diff(withStars(exam(3)), withStars(exam(3), exam(4)))
        assertEquals(listOf("unreleased:Mat-26a-1:2026-11-24:Test 4:2"), changes.map { it.id })
    }

    @Test fun theGradesSwitchOffSilencesIt() {
        val off = NotifySettings(grades = false, gradeNew = false, gradeChanged = false)
        assertEquals(emptyList(), diffSnapshots(withStars(), withStars(course), off, today, now))
    }

    @Test fun theNoticeIsNotAMarkForRevealGroupingOrHistory() {
        val change = diff(withStars(), withStars(course)).single()
        val snapshot = withStars(course)
        assertEquals(change, redactGradeChange(change, snapshot))
        assertEquals(change, prepareGradeNotifications(listOf(change), true, snapshot).single())
        assertEquals(emptyList(), newGradeTargetIds(listOf(change)))
        assertNull(hiddenGradePortraitUrl(true, change.copy(targetIds = listOf("a")), 5.0, today))
        assertEquals(change, historyForDisplay(listOf(change), true, setOf("a"), snapshot).single())
        val grouped = groupGradeChanges(listOf(change, SchulnetzChange("grade:a", "grade", "Neue Note", "x", targetId = "a"), SchulnetzChange("grade:b", "grade", "Neue Note", "y", targetId = "b")))
        assertTrue(grouped.any { it.id == change.id })
        assertEquals("2 neue Noten", grouped.first().title)
        // A mark that is released afterwards still gives the normal notice.
        val released = withStars().copy(grades = snapshot.grades + mark("Mat-26a-1", 3))
        assertEquals(listOf("Neue Note"), diff(snapshot, released).map { it.title })
        // The settlement keeps the notice apart from the grade ledger, also before the ledger exists.
        assertEquals(listOf(change), settleGradeNotifications(listOf(change), snapshot.grades, null).changes)
        assertEquals(listOf(change), settleGradeNotifications(listOf(change), snapshot.grades, emptySet()).changes)
    }

    @Test fun theLinkOpensTheCourseInNoten() {
        val change = diff(withStars(), withStars(course)).single()
        val link = notifyLinkOf(change)
        assertEquals("unreleased", link.kind)
        val route = routeNotify(link, withStars(course))
        assertEquals("Noten", route.tab)
        assertEquals("Mat-26a-1", route.courseId)
        assertTrue(route.highlightIds.isEmpty())
        assertEquals("unreleased", parseNotifyLink(notifyPayload(change))?.kind)
        // Another app's push of the same notice is the same id: one notice.
        assertEquals(change.id, changeFromPayload(notifyPayload(change))?.id)
    }
}
