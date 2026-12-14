package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.TamCourse
import ch.fasrv.fanotes.schulnetz.TamSetup
import ch.fasrv.fanotes.schulnetz.isExamLike
import ch.fasrv.fanotes.schulnetz.isLesson
import ch.fasrv.fanotes.schulnetz.tamReadAllowed
import ch.fasrv.fanotes.schulnetz.weekMondayKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.LocalDate

/**
 * Whole TAM reads against a fake intranet with two schools, built from invented fixtures in the shapes of the
 * site map. Every request is recorded: all must be on the read allow-list, and the number is bounded.
 */
class TamReadTest {
    private val today = LocalDate.parse("2026-11-16")
    private val now = Instant.parse("2026-11-16T06:00:00Z")

    private fun fixture(name: String): String =
        listOf("../core/src/test/resources/tam/$name", "android/core/src/test/resources/tam/$name")
            .map(::File).firstOrNull { it.isFile }?.readText() ?: error("fixture $name")

    /** One school of the fake intranet. [grades] answers per course id, null = that request fails (HTTP 500). */
    private class Fake(
        val school: String,
        val signedIn: () -> Boolean = { true },
        val courses: List<String> = listOf("1234567", "1234568"),
        val weeks: (String) -> String,
        val grades: (String) -> String? = { null },
        val absences: String = "",
        val appointments: String = "",
        val onRequest: (TamRequest) -> TamResponse? = { null },
    ) {
        val requests = mutableListOf<TamRequest>()
        val login: String get() = if (school == "bmz") "login-azure.html" else "login-oidc.html"

        fun transport(read: (String) -> String) = TamTransport { request ->
            requests += request
            onRequest(request)?.let { return@TamTransport it }
            val path = java.net.URI(request.url).path.removePrefix("/$school").removePrefix("/default")
            if (!signedIn()) return@TamTransport TamResponse(200, read(login), request.url)
            when (path) {
                "/calendar/index" -> TamResponse(200, read("setup-$school.html"), request.url)
                "/gradebook/ajax-get-periods" -> TamResponse(200, read("periods.json"), request.url)
                "/gradebook/ajax-get-courses-for-period" -> TamResponse(200, """{"status":1,"data":[${courses.joinToString(",") { """{"courseId":"$it","courseName":"Kurs $it (K1a)","courseShort":"K$it"}""" }}]}""", request.url)
                "/gradebook/ajax-list-get-grades" -> {
                    val body = grades(request.form.toMap().getValue("courseId"))
                    if (body == null) TamResponse(500, "<html>Es ist ein Fehler aufgetreten</html>", request.url) else TamResponse(200, body, request.url)
                }
                "/timetable/ajax-get-timetable" -> {
                    val start = request.form.toMap().getValue("startDate").toLong()
                    val monday = Instant.ofEpochMilli(start).atZone(ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE).toLocalDate().toString()
                    TamResponse(200, weeks(monday), request.url)
                }
                "/list/index/list/102" -> TamResponse(200, absences, request.url)
                "/index/all-appointments" -> TamResponse(200, appointments, request.url)
                else -> if (path.contains("/rest/ics/")) TamResponse(200, "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:t1\nSUMMARY:Elternabend\nDTSTART:20270201T180000\nDTEND:20270201T210000\nEND:VEVENT\nEND:VCALENDAR\n", request.url) else TamResponse(404, "", request.url)
            }
        }
    }

    private fun root(school: String) = "https://intranet.tam.ch/$school"
    private val free = """{"status":1,"data":[]}"""
    private fun grades(id: String) = fixture(if (id == "1234567") "grades-bmz.json" else "grades-empty.json")

    private fun bmz(signedIn: () -> Boolean = { true }, onRequest: (TamRequest) -> TamResponse? = { null }, grades: (String) -> String? = ::grades) =
        Fake("bmz", signedIn, weeks = { monday -> if (monday == "2026-11-16") fixture("timetable-bmz.json") else free }, grades = grades,
            absences = fixture("absences-empty.html"), appointments = fixture("appointments.html"), onRequest = onRequest)

    private fun TamClient.fullRead(fake: Fake, previous: SchulnetzSnapshot? = null, setup: TamSetup? = null, ics: String? = null, light: Boolean = false, at: Instant = now) =
        fetch(root(fake.school), previous, setup, ics, today, at, light)

    private fun assertOnlyAllowed(fake: Fake) {
        for (request in fake.requests) assertTrue("${request.method} ${request.url}", tamReadAllowed(request.method, request.url, root(fake.school)))
        assertTrue(fake.requests.filter { it.method == "POST" }.all { it.headers["X-Requested-With"] == "XMLHttpRequest" })
    }

    @Test fun aFullReadLoadsGradesWeeksAbsencesAppointmentsAndCalendar() {
        val fake = bmz()
        val read = TamClient(fake.transport(::fixture)).fullRead(fake, ics = "${root("bmz")}/rest/ics/type/calendar/date/0/auth/x@y:z/calendar.ics")
        assertEquals(TamProblem.NONE, read.problem)
        val snapshot = read.snapshot
        val setup = read.setup!!
        assertEquals("424242", setup.personId)
        assertEquals("85", setup.periodId)
        assertEquals(2, setup.courses.size)
        // Grades first, then the weeks; the page before them.
        assertEquals("/bmz/default/calendar/index", java.net.URI(fake.requests.first().url).path)
        val firstGrade = fake.requests.indexOfFirst { it.url.endsWith("ajax-list-get-grades") }
        val firstWeek = fake.requests.indexOfFirst { it.url.endsWith("ajax-get-timetable") }
        assertTrue(firstGrade in 1 until firstWeek)
        assertEquals(3, snapshot.grades.size)
        assertTrue(snapshot.gradesReadComplete)
        assertEquals(7, snapshot.events.count { it.isLesson() && weekMondayKey(it.start) == "2026-11-16" })
        assertTrue("2026-11-16" in snapshot.weekRead && "2026-11-23" in snapshot.weekRead)
        assertTrue(snapshot.exams.single().isExamLike())
        assertEquals("tam-bmz-9007", snapshot.events.first { it.text == "Probe Chor" }.id)
        assertEquals(1, snapshot.vacations.size)
        // Appointments of the day, the calendar export (the duplicate of the same day and title is left out) and the baseline stamp.
        assertTrue(snapshot.events.any { it.id.startsWith("tam-bmz-termin-") && it.text == "Sporttag" })
        assertEquals(1, snapshot.events.count { it.text == "Elternabend" })
        assertEquals(now.toString(), snapshot.termineFetchedAt)
        assertEquals("2026-08-17", snapshot.weekSpanStart)
        assertEquals("2027-02-07", snapshot.weekSpanEnd)
        // Reads only: GET and the three query POSTs, nothing else.
        assertOnlyAllowed(fake)
        assertTrue(fake.requests.none { it.url.contains("logout") || it.url.contains("login") || it.url.contains("save") })
    }

    @Test fun aLightReadWithAFreshSetupIsAtMostTenRequests() {
        val first = bmz()
        val setup = TamClient(first.transport(::fixture)).fullRead(first).setup!!
        val eightCourses = (1..8).map { "10$it" }
        val fake = Fake("bmz", weeks = { free }, courses = eightCourses, grades = { fixture("grades-empty.json") }, absences = fixture("absences-empty.html"))
        val stored = setup.copy(courses = eightCourses.map { TamCourse(it, "Kurs $it (K1a)", "K$it") }, coursesAt = now.toString(), coursesPeriod = "85", absencesAt = now.toString(), readAt = now.toString())
        val read = TamClient(fake.transport(::fixture)).fullRead(fake, setup = stored, light = true, at = now.plusSeconds(600))
        assertEquals(TamProblem.NONE, read.problem)
        // No set-up page, no course list: 8 grade requests and this week and next week.
        assertEquals(10, fake.requests.size)
        assertTrue(fake.requests.none { it.url.endsWith("calendar/index") || it.url.endsWith("for-period") || it.url.contains("list/index") || it.url.contains("appointments") })
        assertOnlyAllowed(fake)
    }

    @Test fun twoSchoolsNeverMixTheirCourses() {
        val a = bmz()
        val b = Fake("tbz", weeks = { fixture("timetable-tbz.json") }, grades = { fixture("grades-tbz.json") }, absences = fixture("absences-rows.html"), appointments = "<html></html>")
        val readA = TamClient(a.transport(::fixture)).fullRead(a)
        val readB = TamClient(b.transport(::fixture)).fullRead(b)
        assertTrue(readA.snapshot.grades.all { it.courseId.startsWith("bmz:") })
        assertTrue(readB.snapshot.grades.all { it.courseId.startsWith("tbz:") })
        assertEquals("515151", readB.setup!!.personId)
        assertEquals(6, readB.setup!!.workWeekEnd)
        // A set-up of the other school is not used.
        val mixed = TamClient(b.transport(::fixture)).fullRead(b, setup = readA.setup)
        assertEquals("515151", mixed.setup!!.personId)
        assertEquals(2, readB.snapshot.absences.size)
        assertEquals("tam-tbz-abs-234567", readB.snapshot.absences.first().id)
        assertOnlyAllowed(b)
    }

    @Test fun aSignedOutSessionAtTheStartKeepsEverythingStored() {
        val stored = SchulnetzSnapshot(fetchedAt = "2026-11-15T06:00:00Z", events = ch.fasrv.fanotes.schulnetz.parseTamTimetable(fixture("timetable-bmz.json"), "bmz").week!!.lessons)
        val fake = bmz(signedIn = { false })
        val read = TamClient(fake.transport(::fixture)).fullRead(fake, stored)
        assertEquals(TamProblem.SIGNED_OUT, read.problem)
        assertEquals(stored.events, read.snapshot.events)
        assertEquals(1, fake.requests.size)
    }

    @Test fun aSessionThatEndsMidReadKeepsEverythingAndGivesOneVerdict() {
        val first = bmz()
        val done = TamClient(first.transport(::fixture)).fullRead(first)
        var seen = 0
        val fake = bmz(onRequest = { request ->
            if (request.url.endsWith("ajax-get-timetable") && ++seen == 2) TamResponse(200, fixture("login-azure.html"), request.url) else null
        })
        val read = TamClient(fake.transport(::fixture)).fullRead(fake, done.snapshot, done.setup, at = now.plusSeconds(3 * 3600 * 2))
        assertEquals(TamProblem.SIGNED_OUT, read.problem)
        assertEquals(done.snapshot.events, read.snapshot.events)
        assertEquals(done.snapshot.grades, read.snapshot.grades)
        assertEquals(done.snapshot.weekRead, read.snapshot.weekRead)
        // The read stopped at the verdict: no absences, no appointments after it.
        assertTrue(fake.requests.none { it.url.contains("list/index") || it.url.contains("appointments") })
    }

    @Test fun aFailedServerAnswerIsNeverASignedOutVerdict() {
        val fake = bmz(onRequest = { request -> if (request.url.endsWith("ajax-get-timetable")) TamResponse(503, "", request.url) else null })
        val read = TamClient(fake.transport(::fixture)).fullRead(fake)
        assertEquals(TamProblem.NONE, read.problem)
        assertTrue(read.snapshot.weekRead.isEmpty())
        assertTrue(read.snapshot.readErrors.any { it.contains("Stundenplan") })
        // Everything failing is a failed read.
        val down = bmz(onRequest = { request -> TamResponse(500, "", request.url) })
        assertEquals(TamProblem.FAILED, TamClient(down.transport(::fixture)).fullRead(down).problem)
    }

    @Test fun aCourseThatFailsKeepsItsStoredGrades() {
        val first = bmz()
        val done = TamClient(first.transport(::fixture)).fullRead(first)
        assertEquals(3, done.snapshot.grades.size)
        val fake = bmz(grades = { id -> if (id == "1234567") null else fixture("grades-empty.json") })
        val read = TamClient(fake.transport(::fixture)).fullRead(fake, done.snapshot, done.setup, at = now.plusSeconds(60))
        assertEquals(done.snapshot.grades, read.snapshot.grades)
        // One course answered, so the read counts; none answered does not.
        assertTrue(read.snapshot.gradesReadComplete)
        val none = bmz(grades = { null })
        val failed = TamClient(none.transport(::fixture)).fullRead(none, done.snapshot, done.setup, at = now.plusSeconds(60))
        assertFalse(failed.snapshot.gradesReadComplete)
        assertEquals(done.snapshot.grades, failed.snapshot.grades)
    }

    @Test fun aNewSemesterDropsTheOldOnesGradesAndSaysSo() {
        val first = bmz()
        val done = TamClient(first.transport(::fixture)).fullRead(first)
        val old = done.setup!!.copy(periodId = "84")
        val fake = bmz(grades = { fixture("grades-empty.json") })
        val read = TamClient(fake.transport(::fixture)).fullRead(fake, done.snapshot.copy(gradeHistory = emptyList()), old, at = now.plusSeconds(3 * 24 * 3600))
        assertTrue(read.periodChanged)
        assertTrue(read.snapshot.grades.isEmpty())
        assertEquals("85", read.setup!!.periodId)
    }

    @Test fun aSetupPageOfAnotherSchoolMeansTheSessionIsGone() {
        // A set-up page that names another school means this school's session is gone.
        val wrong = Fake("bmz", weeks = { free }, onRequest = { request -> if (request.url.endsWith("calendar/index")) TamResponse(200, fixture("setup-tbz.html"), request.url) else null })
        val read = TamClient(wrong.transport(::fixture)).fullRead(wrong)
        assertEquals(TamProblem.SIGNED_OUT, read.problem)
        assertNull(read.setup)
    }

    @Test fun theTraceHoldsShapesAndCountsOnly() {
        val fake = bmz()
        val lines = mutableListOf<String>()
        TamClient(fake.transport(::fixture)).fetch(root("bmz"), null, null, "${root("bmz")}/rest/ics/type/calendar/date/0/auth/kid@bmz.ch:SECRETTOKEN123/calendar.ics", today, now, false) { lines += it }
        val trace = lines.joinToString("\n")
        for (secret in listOf("SECRETTOKEN123", "424242", "Mathematik", "Muster", "Beispielthema", "1234567", "kid@")) assertFalse("$secret in $trace", trace.contains(secret))
        assertTrue(trace, trace.contains("tam grades courses=2"))
    }
}
