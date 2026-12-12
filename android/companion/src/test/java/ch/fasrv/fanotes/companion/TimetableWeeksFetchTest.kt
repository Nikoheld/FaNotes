package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.SessionProblem
import ch.fasrv.fanotes.schulnetz.WebSession
import ch.fasrv.fanotes.schulnetz.WeekCoverage
import ch.fasrv.fanotes.schulnetz.diffSnapshots
import ch.fasrv.fanotes.schulnetz.eventDate
import ch.fasrv.fanotes.schulnetz.eventDay
import ch.fasrv.fanotes.schulnetz.isExamLike
import ch.fasrv.fanotes.schulnetz.isLesson
import ch.fasrv.fanotes.schulnetz.lessonWeekCoverage
import ch.fasrv.fanotes.schulnetz.parseTerminliste
import ch.fasrv.fanotes.schulnetz.upcomingLessons
import ch.fasrv.fanotes.schulnetz.upcomingTimetableUnread
import ch.fasrv.fanotes.schulnetz.weekMondayKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.net.URI
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * A whole read against a fake Schulnetz 5.14.1 built from the anonymized fixtures. Like the real
 * server, the scheduler answers only with the transid its page printed and returns a bare
 * <data></data> for any other transid.
 */
class TimetableWeeksFetchTest {
    private val root = "https://www.schulnetz-ag.ch/aksa"
    private val zone = ZoneId.of("Europe/Zurich")
    private val today = LocalDate.parse("2026-11-06")
    private val fetchedNow = "2026-11-06T17:00:00Z"
    private val sessionId = "f1a2b3c4d5e6f708"
    private val empty = "<?xml version='1.0' encoding='utf-8' ?><data></data>"
    private val holidays = setOf("2026-12-21", "2026-12-28")

    /** The shared fixtures live with the core tests; Gradle runs these tests from the module folder. */
    private fun fixture(name: String): String =
        listOf("../core/src/test/resources/schulnetz/$name", "android/core/src/test/resources/schulnetz/$name")
            .map(::File).firstOrNull { it.isFile }?.readText() ?: error("fixture $name")

    private fun query(url: String): Map<String, String> =
        URI(url).rawQuery.orEmpty().split('&').filter { it.isNotBlank() }.associate { it.substringBefore('=') to it.substringAfter('=', "") }

    private fun menu(pageId: String) = "<html><body><h1>Seite $pageId</h1>" +
        listOf("1", "21311", "21111", "21411", "21200", "22206", "22202", "22108", "21312")
            .joinToString("") { """<a href="index.php?pageid=$it&amp;id=$sessionId&amp;transid=d1e2f3">Seite $it</a>""" } +
        "</body></html>"

    /** The answer for the asked range: every week from its first Monday to [max] (exclusive) that is no holiday, plus a one-day appointment. */
    private fun lessonsRange(min: LocalDate, max: LocalDate, reusedIds: Boolean): String = buildString {
        append("<data>")
        var monday = min.with(java.time.temporal.TemporalAdjusters.previousOrSame(java.time.DayOfWeek.MONDAY))
        while (monday.isBefore(max)) {
            if (monday.toString() !in holidays) append(lessons(monday, reusedIds).removePrefix("<data>").removeSuffix("</data>"))
            monday = monday.plusWeeks(1)
        }
        if (!min.isAfter(LocalDate.parse("2026-11-20")) && max.isAfter(LocalDate.parse("2026-11-21")))
            append("""<event id="3"><start_date>2026-11-20 00:00:00</start_date><end_date>2026-11-21 00:00:00</end_date><text>Wandertag</text><event_type>5_trm</event_type><identity>trm501</identity><kommentar>Treffpunkt Bahnhof</kommentar></event>""")
        append("</data>")
    }

    /** [reusedIds]: ids 1..15 every week, the way the real scheduler numbers a week's lessons. */
    private fun lessons(monday: LocalDate, reusedIds: Boolean = false): String = buildString {
        append("<data>")
        for (day in 0L..4L) for ((slot, clock) in listOf("07:45" to "08:30", "08:35" to "09:20", "09:40" to "10:25").withIndex()) {
            val date = monday.plusDays(day)
            val id = if (reusedIds) "${day * 3 + slot + 1}" else "L$date-$slot"
            append("""<event id="$id"><start_date>$date ${clock.first}</start_date><end_date>$date ${clock.second}</end_date><text>Fach $slot</text><zimmerkuerzel>A$slot</zimmerkuerzel><event_type>0_stp</event_type></event>""")
        }
        append("</data>")
    }

    private fun exam(min: LocalDate, max: LocalDate): String = if (min.isAfter(LocalDate.parse("2026-11-18")) || !max.isAfter(LocalDate.parse("2026-11-18"))) empty else
        """<data><event id="P1"><start_date>2026-11-18 10:15</start_date><end_date>2026-11-18 11:00</end_date><text>Biologie</text><zimmerkuerzel>B04</zimmerkuerzel><event_type>1_pru</event_type></event></data>"""

    private class Recorder(val requests: MutableList<String> = mutableListOf(), val traces: MutableList<String> = mutableListOf())

    private fun read(
        recorder: Recorder,
        schedulerWorks: Boolean = true,
        previous: SchulnetzSnapshot? = null,
        at: String = fetchedNow,
        reusedIds: Boolean = false,
        answersWeek: LocalDate? = null,
        gradesPage: Boolean = false,
        range: String = "good",
    ): SchulnetzSnapshot {
        val loader: (String) -> LoadedPage = loader@{ url ->
            recorder.requests += url
            val q = query(url)
            val isYear = url.contains("scheduler_processor.php") && java.time.temporal.ChronoUnit.DAYS.between(LocalDate.parse(q.getValue("min_date")), LocalDate.parse(q.getValue("max_date"))) > 7
            // The year request of the lesson plan, damaged in one of the ways the real answer can be.
            if (isYear && q["pageid"] == "22202" && range != "good") {
                return@loader when (range) {
                    "http" -> LoadedPage(url, url, 500, "")
                    "cut" -> LoadedPage(url, url, 200, lessonsRange(LocalDate.parse(q.getValue("min_date")), LocalDate.parse(q.getValue("max_date")), false).removeSuffix("</data>").take(3000))
                    else -> LoadedPage(url, url, 200, "<?xml version='1.0' encoding='utf-8' ?><data></data>")
                }
            }
            val body = when {
                url.contains("scheduler_processor.php") -> {
                    val min = LocalDate.parse(q.getValue("min_date"))
                    val max = LocalDate.parse(q.getValue("max_date"))
                    when {
                        !schedulerWorks -> empty
                        // answersWeek: a scheduler that ignores the requested range.
                        q["pageid"] == "22202" && q["transid"] == "a1b2c3" -> if (answersWeek != null) lessons(answersWeek, reusedIds) else lessonsRange(min, max, reusedIds)
                        q["pageid"] == "21312" && q["transid"] == "b2c3d4" -> exam(min, max)
                        else -> empty
                    }
                }
                q["pageid"] == "21311" && gradesPage -> fixture("noten-5141.html")
                q["pageid"] == "22202" -> fixture("stundenplan-5141.html")
                q["pageid"] == "21312" -> fixture("pruefungsplan-5141.html")
                q["pageid"] == "22108" -> fixture("terminliste.html")
                else -> menu(q["pageid"].orEmpty())
            }
            LoadedPage(url, url, 200, body)
        }
        val client = SchulnetzClient().apply { onMainThread = { false } }
        val bundle = client.fetchWeb(
            root,
            WebSession(root, "", sessionId, "e0e0e0"),
            loader,
            trace = { recorder.traces += it },
            previous = previous,
            today = today,
            fetchedNow = at,
        )
        return bundle.snapshot
    }

    @Test fun everyWeekOfTheSemesterLoadsWithThePagesOwnTransid() {
        val recorder = Recorder()
        val snapshot = read(recorder)
        val scheduler = recorder.requests.filter { it.contains("scheduler_processor.php") }
        val lessonCalls = scheduler.filter { query(it)["pageid"] == "22202" }
        val examCalls = scheduler.filter { query(it)["pageid"] == "21312" }
        // One request for the school year (and one exam plan request), not one per week.
        assertEquals(1, lessonCalls.size)
        assertEquals(1, examCalls.size)
        assertEquals("2026-08-01", query(lessonCalls.single())["min_date"])
        assertEquals("2027-08-01", query(lessonCalls.single())["max_date"])
        assertTrue(lessonCalls.isNotEmpty())
        assertTrue("timetable weeks use the transid 22202 printed", lessonCalls.all { query(it)["transid"] == "a1b2c3" })
        assertTrue("exam weeks use the transid 21312 printed", examCalls.all { query(it)["transid"] == "b2c3d4" })
        assertTrue(recorder.traces.any { it.startsWith("scheduler transid page=22202 source=page-scheduler") })
        assertTrue(recorder.traces.any { it.startsWith("semester span=2026-08-10..2027-01-29") })
        // Read-only: no form saves, no eSchool, no logout.
        assertTrue(recorder.requests.none { it.contains("xajax") || it.contains("23118") || it.contains("pageid=9999") })

        val taught = snapshot.events.filter { it.isLesson() }.mapNotNull { weekMondayKey(it.start) }.toSet()
        for (week in listOf("2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07", "2027-01-25")) assertTrue(week, week in taught)
        // Holidays answered empty with a proven transid: read and free, not unread.
        assertTrue("2026-12-21" in snapshot.weekRead)
        assertTrue("2026-12-21" !in taught)
        assertTrue(snapshot.exams.any { it.start.startsWith("2026-11-18") && it.isExamLike() })
        // The Terminliste is not read: its paging is saved as a table preference and sticky. The appointments are the 5_trm entries.
        assertTrue(recorder.requests.none { it.contains("numRows") || it.contains("sRow") || it.contains("pageid=22108") })
        val wandertag = snapshot.events.single { !it.isLesson() && !it.isExamLike() }
        assertEquals("trm501", wandertag.id)
        assertEquals("2026-11-20", wandertag.start)
        assertEquals("2026-11-20", wandertag.end)
        assertEquals("Treffpunkt Bahnhof", wandertag.comment)
        assertEquals("2026-11-06T17:00:00Z", snapshot.termineFetchedAt)
        // Pages in order: no Agenda, the timetable last and right before its weeks (no second visit), then the exam
        // plan again for the transid its weeks need.
        val pages = recorder.requests.filter { it.contains("/index.php?") }.map { query(it)["pageid"] }
        assertEquals(listOf("1", "21311", "21111", "21411", "21312", "22202", "21312"), pages)
        val planAt = recorder.requests.indexOfFirst { it.contains("/index.php?") && query(it)["pageid"] == "22202" }
        assertTrue(recorder.requests[planAt + 1].contains("scheduler_processor.php"))

        // Planner: next weeks have lessons, not "Keine Termine".
        val nextWeek = LocalDate.parse("2026-11-16")
        // Lessons without rooms: appointment and room labels need Android string resources, which JVM tests lack.
        val lessonsOnly = snapshot.copy(events = snapshot.events.filter { it.isLesson() }.map { it.copy(room = "") })
        val agenda = agendaForDays(listOf(nextWeek), lessonsOnly, emptyCalendar(), emptyList(), emptyList(), zone)
        assertTrue(agenda.getValue(nextWeek).any { it.kind == AgendaKind.Lesson })
        assertEquals(WeekCoverage.LOADED, lessonWeekCoverage(snapshot, nextWeek, today))
        // Widget on Friday evening: Monday's first lesson, not "Keine anstehende Lektion".
        val next = upcomingLessons(snapshot.events, Instant.parse(fetchedNow), zone, 4)
        assertTrue(next.isNotEmpty())
        assertTrue(next.first().start.startsWith("2026-11-09"))
        assertFalse(upcomingTimetableUnread(snapshot, today))
    }

    /** The login page schulNetz shows for loginto.php?&mode=6 (structure of the real page, synthetic school). */
    private val forbiddenPage = """<html><body><form method="post" name="standardformular" id="standardformular" action="index.php">
        <div class="mdl-cell mdl-cell--12-col"><a href="https://www.schulnetz-ag.ch/aksa/index.php" class="mdl-button">Login</a></div>
        <div class="mdl-cell mdl-cell--12-col" style="color: #ffb138; text-align: center;">Sie haben keine Berechtigung zum Anzeigen dieser Seite. Ihre Aktion wurde aufgezeichnet. Bitte melden Sie sich neu an.</div>
        </form></body></html>"""

    @Test fun aForbiddenPageStopsTheReadOnceAndIsLeftOutWhenAsked() {
        val requests = mutableListOf<String>()
        val loader: (String) -> LoadedPage = { url ->
            requests += url
            val pageId = query(url)["pageid"].orEmpty()
            if (pageId == "21411") LoadedPage(url, "$root/loginto.php?&mode=6&lang=de", 200, forbiddenPage) else LoadedPage(url, url, 200, menu(pageId))
        }
        val client = SchulnetzClient().apply { onMainThread = { false } }
        val bundle = client.fetchWeb(root, WebSession(root, "", sessionId, "e0e0e0"), loader, today = today, fetchedNow = fetchedNow)
        assertEquals(SessionProblem.FORBIDDEN, bundle.problem)
        assertEquals("21411", bundle.forbiddenPage)
        assertEquals(setOf("1", "21311", "21111"), bundle.pagesRead)
        assertEquals(1, requests.count { it.contains("pageid=21411") })
        assertTrue("nothing after the refused page", requests.none { it.contains("pageid=22108") || it.contains("pageid=22202") })
        // The next read leaves the page out and reads the rest.
        requests.clear()
        val next = client.fetchWeb(root, WebSession(root, "", sessionId, "e0e0e0"), loader, today = today, fetchedNow = fetchedNow, skipPages = setOf("21411"))
        assertEquals(SessionProblem.NONE, next.problem)
        assertTrue(requests.none { it.contains("pageid=21411") })
        assertTrue(requests.any { it.contains("pageid=22202") })
    }

    @Test fun theSchoolYearAnswerReplacesStoredAppointmentsInsideItAndKeepsTheOthers() {
        val shown = parseTerminliste(fixture("terminliste.html"))
        fun stored(id: String, start: String, title: String) = shown.first().copy(id = id, start = start, end = start, text = title, courseName = title, timetableText = title, room = "Aula")
        val previous = SchulnetzSnapshot(fetchedAt = "2026-11-05T12:00:00Z", events = listOf(
            stored("term-old-1", "2026-11-20", "Wandertag"),
            stored("term-old-2", "2026-12-01", "Gestrichen"),
            stored("term-before", "2026-07-20", "Davor"),
            stored("term-after", "2027-08-20", "Danach"),
        ))
        val recorder = Recorder()
        val snapshot = read(recorder, previous = previous)
        assertTrue(recorder.requests.none { it.contains("pageid=22108") })
        val appointments = snapshot.events.filter { !it.isLesson() && !it.isExamLike() }.map { it.id }.toSet()
        assertEquals(setOf("trm501", "term-before", "term-after"), appointments)
        // An answer that could not be used leaves every stored appointment as it was.
        val broken = read(Recorder(), schedulerWorks = false, previous = previous)
        assertEquals(previous.events.map { it.id }.toSet(), broken.events.filter { !it.isLesson() }.map { it.id }.toSet())
        assertEquals("", broken.termineFetchedAt)
    }

    @Test fun aYearAnswerThatCannotBeUsedFallsBackToTheWeeksAndWipesNothing() {
        val stored = SchulnetzSnapshot(fetchedAt = "2026-11-05T12:00:00Z", termineFetchedAt = "2026-11-05T12:00:00Z",
            events = read(Recorder()).events.filter { !it.isLesson() })
        for (kind in listOf("cut", "http", "nolessons")) {
            val recorder = Recorder()
            val snapshot = read(recorder, previous = stored, range = kind)
            val lessonCalls = recorder.requests.filter { it.contains("scheduler_processor.php") && query(it)["pageid"] == "22202" }
            assertTrue(kind, lessonCalls.count { java.time.temporal.ChronoUnit.DAYS.between(LocalDate.parse(query(it).getValue("min_date")), LocalDate.parse(query(it).getValue("max_date"))) > 7 } == 1)
            assertTrue("$kind: the weeks are asked one by one", lessonCalls.size > 5)
            val taught = snapshot.events.filter { it.isLesson() }.mapNotNull { weekMondayKey(it.start) }.toSet()
            assertTrue(kind, "2026-11-16" in taught && "2026-12-07" in taught)
            // No year answer: the stored appointments stay and their stamp is not renewed.
            assertEquals(kind, stored.events.map { it.id }.toSet(), snapshot.events.filter { !it.isLesson() }.map { it.id }.toSet())
            assertEquals(kind, "2026-11-05T12:00:00Z", snapshot.termineFetchedAt)
            assertTrue(kind, snapshot.exams.any { it.start.startsWith("2026-11-18") })
        }
    }

    @Test fun aBareEmptyAnswerNeverMarksAWeekAsChecked() {
        val recorder = Recorder()
        // Every scheduler call returns the empty <data></data> a stale transid causes.
        val snapshot = read(recorder, schedulerWorks = false)
        val nextWeek = LocalDate.parse("2026-11-16")
        assertTrue("attempted", "2026-11-16" in snapshot.weekFetched)
        assertTrue("not read", "2026-11-16" !in snapshot.weekRead)
        // The planner says "not loaded" instead of a free week, and the widget knows it is unread.
        assertEquals(WeekCoverage.UNREAD, lessonWeekCoverage(snapshot, nextWeek, today))
        assertTrue(upcomingTimetableUnread(snapshot, today))
        // This week still shows the lessons the page itself drew.
        assertTrue(snapshot.events.any { it.isLesson() && it.start.startsWith("2026-11-02") })
        // 40 minutes later the unread weeks are asked again instead of waiting a day, and fill in.
        val again = Recorder()
        val later = read(again, schedulerWorks = true, previous = snapshot, at = "2026-11-06T17:40:00Z")
        assertTrue(again.requests.any { it.contains("scheduler_processor.php") })
        assertTrue(later.events.any { it.isLesson() && it.start.startsWith("2026-11-23") })
        assertTrue("2026-11-23" in later.weekRead)
    }

    private fun perWeek(snapshot: SchulnetzSnapshot): Map<String, Int> =
        snapshot.events.filter { it.isLesson() }.groupingBy { weekMondayKey(it.start).orEmpty() }.eachCount()

    @Test fun lessonsStayThroughLaterSyncsWhenSchulnetzReusesLessonIds() {
        val first = read(Recorder(), reusedIds = true, gradesPage = true)
        val loaded = perWeek(first)
        // Every week read keeps all 15 lessons, though every week uses the ids 1..15 and the
        // Terminliste is merged in. Before, only the first week's lessons kept their ids.
        for (week in listOf("2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-12-07")) assertEquals(week, 15, loaded[week])
        assertTrue(first.events.any { !it.isLesson() })

        // A later sync whose scheduler only returns the stale-transid <data></data>: nothing is lost,
        // and this week's lessons are not replaced by what the page itself drew.
        val stale = read(Recorder(), schedulerWorks = false, previous = first, at = "2026-11-06T17:40:00Z", reusedIds = true)
        assertEquals(loaded, perWeek(stale))

        // A scheduler that answers every request with this week's lessons empties no other week.
        val confused = read(Recorder(), previous = stale, at = "2026-11-07T18:00:00Z", reusedIds = true, answersWeek = LocalDate.parse("2026-11-02"))
        assertEquals(loaded, perWeek(confused))

        // The widget and planner still see next week.
        val next = upcomingLessons(confused.events, Instant.parse("2026-11-07T18:00:00Z"), zone, 4)
        assertTrue(next.isNotEmpty() && next.first().start.startsWith("2026-11-09"))
        assertFalse(upcomingTimetableUnread(confused, today))
    }

    @Test fun everyGradeRowIsReadAndNothingIsEverSentToSchulnetz() {
        val recorder = Recorder()
        val snapshot = read(recorder, gradesPage = true)
        assertEquals(8, snapshot.grades.size)
        assertEquals(3, snapshot.grades.count { it.mark == null })
        assertEquals(4.25, snapshot.grades.single { it.title == "Geometrie" }.mark)
        // Read-only: the page's confirm link and mail form are never used, nor any action, save or logout.
        assertTrue(recorder.requests.none { it.contains("action=") || it.contains("xajax") || it.contains("pageid=9999") || it.contains("23118") })
    }
}
