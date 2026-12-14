package ch.fasrv.fanotes.schulnetz

import java.time.Instant
import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** TAM intranet parsing against invented fixtures in the shapes of the site map (core/src/test/resources/tam). */
class TamIntranetTest {
    private fun fixture(name: String): String =
        requireNotNull(javaClass.classLoader.getResource("tam/$name")) { name }.readText()

    private val root = "https://intranet.tam.ch/bmz"

    @Test fun anyIntranetSchoolAddressBecomesItsRoot() {
        assertEquals(root, tamSchoolRoot("https://intranet.tam.ch/bmz"))
        assertEquals(root, tamSchoolRoot("intranet.tam.ch/bmz/timetable/classbook"))
        assertEquals(root, tamSchoolRoot("  BMZ "))
        for (bad in listOf("https://evil.example/bmz", "http://intranet.tam.ch/bmz", "https://intranet.tam.ch/", "https://intranet.tam.ch/auth/azure", "", "b", "../x")) {
            assertNull(tamSchoolRoot(bad), bad)
        }
        assertEquals("TAM BMZ", defaultConnectionLabel(SchoolProvider.TAM, root))
    }

    @Test fun signedInNeedsTheIdentityBlock() {
        val page = fixture("signed-in.html")
        // csrfToken and loginpassword are on both pages and say nothing.
        assertTrue(page.contains("loginpassword") && page.contains("csrfToken"))
        assertTrue(tamSignedIn("https://intranet.tam.ch/bmz/", page, root))
        assertFalse(tamSignedIn("https://intranet.tam.ch/bmz", fixture("login-azure.html"), root))
        assertFalse(tamSignedIn("https://intranet.tam.ch/bmz", fixture("login-oidc.html"), root))
        // Single quotes, spaces, and the call are all that is needed; the call alone is not enough.
        assertTrue(tamSignedIn("https://intranet.tam.ch/bmz/x", "<div id = 'identity'>getAllPersonalInfos('1')</div>", root))
        assertFalse(tamSignedIn("https://intranet.tam.ch/bmz/x", "<div id=\"identity\">no call</div>", root))
        assertFalse(tamSignedIn("https://intranet.tam.ch/bmz/x", "getAllPersonalInfos('1')", root))
        // The first path segment is exactly the school: not a longer name, not another school, not http, not another host.
        assertFalse(tamSignedIn("https://intranet.tam.ch/bmzx/", page, root))
        assertFalse(tamSignedIn("https://intranet.tam.ch/tbz/", page, root))
        assertFalse(tamSignedIn("http://intranet.tam.ch/bmz/", page, root))
        assertFalse(tamSignedIn("https://login.microsoftonline.com/bmz/", page, root))
    }

    @Test fun theLoginPageIsRecognisedAndASignedInPageIsNot() {
        assertTrue(tamLoginPage(fixture("login-azure.html")))
        assertTrue(tamLoginPage(fixture("login-oidc.html")))
        assertTrue(tamLoginPage("<input type=\"text\" name=\"loginuser\">"))
        // The hidden timeout form of a signed-in page has a hidden loginuser and an identity block.
        assertFalse(tamLoginPage(fixture("signed-in.html")))
        assertFalse(tamLoginPage("<html>kein Formular</html>"))
    }

    @Test fun thePersonIdIsFoundInTheDocumentedOrder() {
        assertEquals("424242", tamPersonId(fixture("signed-in.html")))
        assertEquals("1", tamPersonId("""a getAllPersonalInfos('1', 32, 0) var userId="2";"""))
        assertEquals("2", tamPersonId("""var userId="2"; intranet.timetable.administration.personData={"personId":3,"x":1}"""))
        assertEquals("3", tamPersonId("""intranet.timetable.administration.personData={"personId":3,"x":1}; personData=[{"PersonID":"4"}]"""))
        assertEquals("4", tamPersonId("""var personData=[{"PersonID":"4","Vorname":"x"}],jsonFields={}"""))
        assertNull(tamPersonId(fixture("login-azure.html")))
    }

    @Test fun anAjaxAnswerIsJsonOrASignedOutSessionOrAFailure() {
        assertEquals(TamAnswer.OK, tamAjaxAnswer(200, """{"status":1,"data":[]}"""))
        // The login page and any other non-JSON answer with status 200 mean signed out.
        assertEquals(TamAnswer.SIGNED_OUT, tamAjaxAnswer(200, fixture("login-azure.html")))
        // A maintenance page or a network's own login page says nothing about the TAM sign-in.
        assertEquals(TamAnswer.FAILED, tamAjaxAnswer(200, "<html>Wartungsarbeiten</html>"))
        // A server error, an empty body, an error page: failed, never signed out.
        assertEquals(TamAnswer.FAILED, tamAjaxAnswer(500, fixture("login-azure.html")))
        assertEquals(TamAnswer.FAILED, tamAjaxAnswer(503, ""))
        assertEquals(TamAnswer.FAILED, tamAjaxAnswer(200, "  "))
        assertEquals(TamAnswer.FAILED, tamAjaxAnswer(200, "<html><h1>Es ist ein Fehler aufgetreten</h1></html>"))
        assertEquals(TamAnswer.FAILED, tamAjaxAnswer(200, "{broken"))
        assertEquals(TamAnswer.OK, tamPageAnswer(200, "https://intranet.tam.ch/bmz/default/calendar/index", fixture("signed-in.html"), root))
        assertEquals(TamAnswer.SIGNED_OUT, tamPageAnswer(200, "https://intranet.tam.ch/bmz/default/calendar/index", fixture("login-azure.html"), root))
        assertEquals(TamAnswer.FAILED, tamPageAnswer(500, "https://intranet.tam.ch/bmz/x", "", root))
    }

    @Test fun onlyTheListedReadsAreAllowed() {
        for (path in listOf("", "/", "/calendar/index", "/list/index/list/102", "/index/all-appointments", "/gradebook/ajax-get-periods", "/default/calendar/index", "/default/list/index/list/102", "/rest/ics/type/calendar/date/0/auth/a@b:c/calendar.ics")) {
            assertTrue(tamReadAllowed("GET", "$root$path", root), "GET $path")
        }
        assertTrue(tamReadAllowed("GET", "$root/calendar/index?x=1", root))
        for (path in listOf("/timetable/ajax-get-timetable", "/gradebook/ajax-get-courses-for-period", "/gradebook/ajax-list-get-grades")) {
            assertTrue(tamReadAllowed("POST", "$root$path", root), "POST $path")
            assertFalse(tamReadAllowed("GET", "$root$path", root), "GET $path")
        }
        for ((method, url) in listOf(
            "POST" to root, "POST" to "$root/", "POST" to "https://intranet.tam.ch/auth/azure", "POST" to "$root/index/timeout",
            "GET" to "$root/logout", "GET" to "$root/gradebook", "GET" to "$root/default/index/index",
            "GET" to "$root/list/index/list/112", "GET" to "$root/timetable/classbook", "GET" to "$root/cloudfs",
            "GET" to "$root/enrollment/index/enroll/enrollment/1", "POST" to "$root/index/update-person-news",
            "POST" to "$root/timetable/ajax-save-lesson-exam-data", "POST" to "$root/timetable/ajax-get-resources",
            "POST" to "$root/list/ajax-get-list-data", "GET" to "$root/list/getlist/list/412/id/5",
            "GET" to "https://intranet.tam.ch/tbz/calendar/index", "GET" to "http://intranet.tam.ch/bmz/calendar/index",
            "GET" to "https://intranet.tam.ch:8443/bmz/calendar/index", "GET" to "https://evil.example/bmz/calendar/index",
            "GET" to "https://intranet.tam.ch/bmzx/calendar/index", "PUT" to "$root/calendar/index", "DELETE" to "$root/calendar/index",
            "GET" to "$root/rest/ics/x/evil.txt",
        )) assertFalse(tamReadAllowed(method, url, root), "$method $url")
    }

    @Test fun theSignInPageBlocksActionsButNotTheLogin() {
        for (path in listOf(
            "/bmz/logout", "/bmz/index/timeout", "/bmz/enrollment/index/enroll/enrollment/3", "/bmz/index/update-person-news",
            "/bmz/timetable/ajax-set-event-exam", "/bmz/timetable/ajax-save-lesson-exam-data", "/bmz/timetable/ajax-create-timetable-event",
            "/bmz/timetable/ajax-update-x", "/bmz/timetable/ajax-destroy-timetable-event", "/bmz/absence/confirm-lesson",
            "/bmz/absence/confirm-multiple-lesson", "/bmz/gradebook/ajax-admin-update-grades", "/bmz/list/ajax-save-has-gradebook",
            "/bmz/list/ajax-remove-committee-role", "/tbz/cloudfs", "/bmz/login/get-all-users", "/bmz/timetable/ajax-get-resources",
            "/bmz/list/getlist/list/412/id/5", "/bmz/gradebook/ajax-deactivate-x",
        )) assertTrue(tamActionBlocked("https://intranet.tam.ch$path"), path)
        // The login itself (also captcha and SMS pages) is not blocked, and neither are the reads.
        for (path in listOf("/bmz", "/bmz/", "/auth/azure?code=1", "/auth/oidc?school=tbz", "/bmz/default/login/key", "/bmz/default/login/sms", "/bmz/default/calendar/index", "/bmz/gradebook/ajax-list-get-grades")) {
            assertFalse(tamActionBlocked("https://intranet.tam.ch$path"), path)
        }
        // Other hosts are not this rule's business.
        assertFalse(tamActionBlocked("https://login.microsoftonline.com/logout"))
        assertTrue(tamLoginWebViewAllowed("https://login.microsoftonline.com/common/oauth2/v2.0/authorize"))
        assertFalse(tamLoginWebViewAllowed("http://intranet.tam.ch/bmz"))
    }

    @Test fun theSetupPageGivesPersonPeriodsAndWorkWeek() {
        val bmz = parseTamSetupPage(fixture("setup-bmz.html"))
        assertNotNull(bmz)
        assertEquals("bmz", bmz.school)
        assertEquals("424242", bmz.personId)
        assertEquals("85", bmz.periodId)
        assertEquals(7, bmz.workWeekEnd)
        assertEquals(3, bmz.periods.size)
        assertEquals(TamPeriod("85", "2026/27 HS", "2026-08-17", "2027-02-07"), bmz.periods[1])
        val tbz = parseTamSetupPage(fixture("setup-tbz.html"))
        assertNotNull(tbz)
        assertEquals(6, tbz.workWeekEnd)
        assertEquals("515151", tbz.personId)
        assertEquals("2027-02-14", tbz.periods.first { it.id == "85" }.end)
        // No set-up on a login page; the periods answer names the current one.
        assertNull(parseTamSetupPage(fixture("login-azure.html")))
        assertEquals("85", parseTamCurrentPeriod(fixture("periods.json")))
    }

    @Test fun theSetupIsDueWhenMissingOldOrOutsideThePeriod() {
        val now = Instant.parse("2026-11-16T10:00:00Z")
        val today = LocalDate.parse("2026-11-16")
        val page = parseTamSetupPage(fixture("setup-bmz.html"))!!
        val setup = TamSetup("bmz", page.personId, page.periods, page.periodId, page.workWeekEnd, readAt = "2026-11-16T06:00:00Z")
        assertFalse(tamSetupDue(setup, "bmz", now, today))
        assertTrue(tamSetupDue(null, "bmz", now, today))
        assertTrue(tamSetupDue(setup, "tbz", now, today))
        assertTrue(tamSetupDue(setup.copy(readAt = "2026-11-15T09:00:00Z"), "bmz", now, today))
        assertTrue(tamSetupDue(setup.copy(readAt = ""), "bmz", now, today))
        assertTrue(tamSetupDue(setup, "bmz", now, LocalDate.parse("2027-02-08")))
        assertTrue(tamSetupDue(setup, "bmz", now, LocalDate.parse("2026-08-16")))
        assertTrue(tamSetupDue(setup.copy(periodId = "999"), "bmz", now, today))
        // The stored form survives a round trip.
        val full = setup.copy(courses = listOf(TamCourse("1", "Mathematik (A)", "MAT")), coursesAt = "x", coursesPeriod = "85", absencesAt = "y", appointmentsAt = "z", vacationsAt = "v")
        assertEquals(full, parseTamSetup(full.toJson()))
        assertNull(parseTamSetup("{}"))
        assertNull(parseTamSetup(null))
    }

    @Test fun absencesComeFromList102() {
        val rows = parseTamAbsences(fixture("absences-rows.html"), "tbz")
        assertNotNull(rows)
        assertEquals(2, rows.size)
        assertEquals("tam-tbz-abs-234567", rows[0].id)
        assertEquals("2026-11-16", rows[0].dateFrom)
        assertEquals("07:50", rows[0].hourFrom)
        assertEquals("", rows[0].hourTo)
        assertEquals("krank · Grippe {schwer}", rows[0].reason)
        assertNull(rows[0].points)
        assertFalse(rows[0].acknowledged)
        assertEquals("07:40", rows[1].hourFrom)
        assertEquals("08:25", rows[1].hourTo)
        assertTrue(rows[1].excused)
        // A signed-in page with status fail is an empty, read list; a page without the grid is no answer.
        assertEquals(0, parseTamAbsences(fixture("absences-empty.html"), "bmz")?.size)
        assertNull(parseTamAbsences(fixture("signed-in.html"), "bmz"))
    }

    @Test fun anAbsenceTakesItsEndAndSubjectFromTheLessonOfThatStart() {
        val lesson = AgendaEvent("tam-tbz-1", "2026-11-16T07:50:00", "2026-11-16T08:35:00", "Mathematik", "", "", emptyList(), "tbz:1", "MAT", "", "0_stp", "", "MAT")
        val row = parseTamAbsences(fixture("absences-rows.html"), "tbz", listOf(lesson))!!.first()
        assertEquals("08:35", row.hourTo)
        assertEquals("Mathematik", row.subject)
        // Another code at that start: the end time is taken, the subject stays the code.
        val other = parseTamAbsences(fixture("absences-rows.html"), "tbz", listOf(lesson.copy(courseName = "DEU", text = "Deutsch")))!!.first()
        assertEquals("08:35", other.hourTo)
        assertEquals("MAT", other.subject)
    }

    @Test fun schoolAppointmentsAreReadInThreeFormats() {
        val events = parseTamAppointments(fixture("appointments.html"), "bmz")!!
        assertEquals(4, events.size)
        val evening = events[0]
        assertEquals("Elternabend", evening.text)
        assertEquals("2027-02-01T18:00:00", evening.start)
        assertEquals("2027-02-01T21:00:00", evening.end)
        assertEquals("Bitte anmelden", evening.comment)
        assertEquals("Schulhaus Beispiel", evening.room)
        assertEquals("event", evening.eventType)
        assertTrue(evening.id.startsWith("tam-bmz-termin-"))
        assertFalse(evening.isLesson() && evening.isExamLike())
        // An all-day appointment starts and ends on its day; a range ends on its last day.
        assertEquals("2027-03-03", events[1].start)
        assertEquals("2027-03-03", events[1].end)
        assertEquals("2027-03-22", events[2].start)
        assertEquals("2027-03-23", events[2].end)
        assertEquals("2027-02-12T10:00:00", events[3].start)
        assertEquals(4, events.map { it.id }.toSet().size)
    }
}
