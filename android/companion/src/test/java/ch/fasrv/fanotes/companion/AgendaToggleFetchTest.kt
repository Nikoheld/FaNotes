package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.AGENDA_PENDING_MS
import ch.fasrv.fanotes.schulnetz.AgendaEvent
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.WebSession
import ch.fasrv.fanotes.schulnetz.diffSnapshots
import ch.fasrv.fanotes.schulnetz.isLesson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URI
import java.time.LocalDate

/**
 * The app's own read with Agenda types hidden in schulNetz, against a synthetic school whose 22202 toggle links really
 * flip a stored per-user state and whose every page mints a new transid. The scheduler answers only with the transid
 * of the page opened last; a toggle only with the latest 22202 page's transid. Toggles reach the school only through
 * the separate toggler, never through the page loader. Server mirror: fanotes-site/schulnetz-hidden-types.test.mjs.
 */
class AgendaToggleFetchTest {
    private val root = "https://www.schulnetz-ag.ch/aksa"
    private val sessionId = "f1a2b3c4d5e6f708"
    private val today = LocalDate.parse("2026-12-07")
    private val fetchedNow = "2026-12-07T08:00:00Z"
    private val empty = "<?xml version='1.0' encoding='utf-8' ?><data></data>"

    private class Toggle(val code: String, val transid: String, val latest: String)

    private inner class School(vararg hidden: String) {
        val agenda = linkedMapOf("0_stp" to true, "5_trm" to true, "1_pru" to true).also { map -> hidden.forEach { map[it] = false } }
        val pages = mutableListOf<String>()
        val toggles = mutableListOf<Toggle>()
        val calls = mutableListOf<String>()
        val loaderCalls = mutableListOf<String>()
        val traces = mutableListOf<String>()
        var counter = 0xa000
        var lastPage = ""
        var lastTransid = ""
        var stale = 0
        /** The toggle is answered, but nothing flips (once per element: true refuses, false lets it flip). */
        val refuse = ArrayDeque<Boolean>()
        /** The next toggles answer HTTP 500 without flipping. */
        var failToggles = 0
        var failAfterToggles = Int.MAX_VALUE
        /** The first toggle gets no answer and takes effect only after the next 22202 page was rendered. */
        var lateToggle = false
        private var pendingFlip: String? = null
        /** An outside change when the n-th lesson week is asked for (another reader). */
        var onLessonWeek: (Int) -> Unit = {}
        var lessonWeeksAsked = 0

        private fun query(url: String) = URI(url).rawQuery.orEmpty().split('&').filter { it.isNotBlank() }.associate { it.substringBefore('=') to it.substringAfter('=', "") }

        private fun toggleLink(code: String, visible: Boolean, transid: String): String {
            val href = "index.php?pageid=22202&amp;id=$sessionId&amp;transid=$transid&amp;eventtype=$code"
            return if (visible) """<a href="$href" class="mdl-button mdl-js-button mdl-button--small mdl-button--raised" style="color: black;">$code</a>"""
            else """<a href="$href" class="mdl-button mdl-js-button mdl-button--small" style="color: black;" onmouseover="this.style.backgroundColor = '#77B0D4';" onmouseout="this.style.backgroundColor = 'transparent'">$code</a>"""
        }

        private fun page(pageId: String): String {
            counter += 1
            val transid = counter.toString(16)
            lastPage = pageId
            lastTransid = transid
            pages += pageId
            val menu = listOf("1", "21311", "21111", "21411", "21312", "22202")
                .joinToString("") { """<a href="index.php?pageid=$it&amp;id=$sessionId&amp;transid=$transid">Seite $it</a>""" }
            val plan = if (pageId != "22202") "" else agenda.entries.joinToString("") { toggleLink(it.key, it.value, transid) } +
                toggleLink("3_haa", false, transid) +
                """<div class="dhx_cal_container"></div><script>loadStundenplanReal('scheduler_processor.php?view=week&ansicht=schueleransicht&id=$sessionId&transid=$transid&pageid=22202');
                createGridView({ from: new Date("2026-11-30"), to: new Date("2027-01-04") })</script>"""
            val exams = if (pageId != "21312") "" else
                """<script>loadStundenplanReal('scheduler_processor.php?view=week&ansicht=klassenuebersicht&id=$sessionId&transid=$transid&pageid=21312')</script>"""
            return "<html><body><h1>Seite $pageId</h1>$menu$plan$exams</body></html>"
        }

        /** Exams only the timetable feed lists (type and title per week), and the exam plan's own ones. */
        val feedExams = mutableMapOf<LocalDate, Pair<String, String>>()
        val planExams = mutableMapOf<LocalDate, String>()

        private fun exam(id: String, day: LocalDate, from: String, to: String, title: String, type: String) =
            """<event id="$id"><start_date>$day $from</start_date><end_date>$day $to</end_date><text>$title</text><event_type>$type</event_type></event>"""

        private fun examWeek(monday: LocalDate): String =
            planExams[monday]?.let { "<?xml version='1.0' encoding='utf-8' ?><data>" + exam("P1", monday.plusDays(4), "08:15", "09:00", it, "1_pru") + "</data>" } ?: empty

        private fun week(monday: LocalDate): String = buildString {
            append("<?xml version='1.0' encoding='utf-8' ?><data>")
            if (agenda.getValue("0_stp")) {
                append("""<event id="L1"><start_date>$monday 08:15</start_date><end_date>$monday 09:00</end_date><text>Zaubertrank</text><zimmerkuerzel>T3</zimmerkuerzel><event_type>0_stp</event_type></event>""")
                append("""<event id="L2"><start_date>${monday.plusDays(1)} 10:00</start_date><end_date>${monday.plusDays(1)} 10:45</end_date><text>Sternkunde</text><zimmerkuerzel>S1</zimmerkuerzel><event_type>0_stp</event_type></event>""")
            }
            feedExams[monday]?.let { (type, title) -> if (agenda.getValue(type)) append(exam("F9", monday.plusDays(3), "10:00", "10:45", title, type)) }
            if (agenda.getValue("5_trm") && !noTermine) append("""<event id="T1"><start_date>${monday.plusDays(2)} 14:00</start_date><end_date>${monday.plusDays(2)} 16:00</end_date><text>Waldlauf</text><event_type>5_trm</event_type></event>""")
            append("</data>")
        }

        /** The app is killed at this call: nothing after it happens, not even a finally block's requests. */
        var rangeAsks = 0
        /** The school lists no appointment although the type is visible (an answer that is empty for a reason of its own). */
        var noTermine = false
        /** The range request gets a complete answer (the weeks put together); [beforeRange] runs just before it is built (another reader). */
        var rangeAnswers = false
        var beforeRange: () -> Unit = {}
        var killedAt: (String) -> Boolean = { false }
        var killed = false
        /** Pages that no longer load (a lost session answers loginto mode 5). */
        var sessionLost: (String) -> Boolean = { false }

        val loader: (String) -> LoadedPage = loader@{ url ->
            if (killed || killedAt(url)) { killed = true; throw IllegalStateException("killed") }
            calls += url
            loaderCalls += url
            val q = query(url)
            if (sessionLost(url)) return@loader LoadedPage(url, "$root/loginto.php?&mode=5&lang=de", 200, "<html><body>Inaktivitätslimit überschritten. Sie wurden abgemeldet.</body></html>")
            val body = when {
                url.contains("scheduler_processor.php") -> {
                    val monday = LocalDate.parse(q.getValue("min_date"))
                    // A range request is answered with a cut-off body: the read falls back to one request per week, which is what these tests watch.
                    if (java.time.temporal.ChronoUnit.DAYS.between(monday, LocalDate.parse(q.getValue("max_date"))) > 7) {
                        if (q["pageid"] == "22202") rangeAsks += 1
                        if (rangeAnswers && q["pageid"] == "22202" && q["pageid"] == lastPage && q["transid"] == lastTransid) {
                            val max = LocalDate.parse(q.getValue("max_date"))
                            beforeRange()
                            val answer = buildString {
                                append("<?xml version='1.0' encoding='utf-8' ?><data>")
                                var day = monday.with(java.time.temporal.TemporalAdjusters.previousOrSame(java.time.DayOfWeek.MONDAY))
                                while (day.isBefore(max)) { append(week(day).substringAfter("<data>").substringBeforeLast("</data>")); day = day.plusWeeks(1) }
                                append("</data>")
                            }
                            return@loader LoadedPage(url, url, 200, answer)
                        }
                        return@loader LoadedPage(url, url, 200, "<?xml version='1.0' encoding='utf-8' ?><data>")
                    }
                    if (q["pageid"] == "22202") onLessonWeek(++lessonWeeksAsked)
                    val fresh = q["pageid"] == lastPage && q["transid"] == lastTransid
                    if (fresh && q["pageid"] == "22202") week(monday) else if (fresh && q["pageid"] == "21312") examWeek(monday) else empty
                }
                else -> page(q["pageid"].orEmpty())
            }
            if (q["pageid"] == "22202" && !url.contains("scheduler_processor.php")) {
                pendingFlip?.let { agenda[it] = !agenda.getValue(it) }
                pendingFlip = null
            }
            LoadedPage(url, url, 200, body)
        }

        val toggler: (String) -> LoadedPage = toggler@{ url ->
            if (killed) throw IllegalStateException("killed")
            calls += url
            storedAtToggle += pending.codes()
            val q = query(url)
            val code = q.getValue("eventtype")
            toggles += Toggle(code, q["transid"].orEmpty(), if (lastPage == "22202") lastTransid else "")
            if (lastPage != "22202" || q["transid"] != lastTransid) {
                stale += 1
                return@toggler LoadedPage(url, "$root/loginto.php?mode=4&lang=de", 200, "<html><body>Sie wurden abgemeldet.</body></html>")
            }
            if (lateToggle) {
                lateToggle = false
                pendingFlip = code
                return@toggler LoadedPage(url, url, 0, "", "timeout")
            }
            if (toggles.size > failAfterToggles && failToggles > 0) {
                failToggles -= 1
                return@toggler LoadedPage(url, url, 500, "Internal Server Error")
            }
            if (refuse.removeFirstOrNull() != true) agenda[code] = !agenda.getValue(code)
            LoadedPage(url, url, 200, page("22202"))
        }

        val prefs = ConnectionIsolationTest.MemoryPrefs()
        var clock = 1_800_000_000_000L
        /** The store the app uses, on an in-memory preferences file. */
        val pending = AgendaPendingStore(SlotPrefs(prefs, PRIMARY_SLOT)) { clock }
        /** What was on disk when each toggle was sent. */
        val storedAtToggle = mutableListOf<Set<String>>()

        fun read(previous: SchulnetzSnapshot? = null, toggles: Boolean = true): WebBundle {
            val client = SchulnetzClient().apply { onMainThread = { false } }
            return client.fetchWeb(root, WebSession(root, "", sessionId, "e0e0e0"), loader, trace = { traces += it }, previous = previous,
                today = today, fetchedNow = fetchedNow, toggler = if (toggles) toggler else null,
                restoreAgenda = pending.codes(), agendaPending = { if (killed) false else pending.store(it) })
        }

        fun lessonCalls() = calls.filter { it.contains("scheduler_processor.php") && query(it)["pageid"] == "22202" && java.time.temporal.ChronoUnit.DAYS.between(LocalDate.parse(query(it)["min_date"]), LocalDate.parse(query(it)["max_date"])) <= 7 }
        fun loaderSawEventtype() = loaderCalls.any { it.contains("eventtype", ignoreCase = true) }
    }

    private fun stored(monday: String, room: String = "S0") = AgendaEvent("L2", "${LocalDate.parse(monday).plusDays(1)}T10:00:00", "${LocalDate.parse(monday).plusDays(1)}T10:45:00",
        "Sternkunde", "", room, emptyList(), "", "Sternkunde", "", "lesson", "", "Sternkunde", "")

    private val storedWeeks = listOf("2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28")
    private val previous = SchulnetzSnapshot(
        fetchedAt = "2026-12-01T08:00:00Z",
        events = storedWeeks.map { stored(it) },
        weekFetched = storedWeeks.associateWith { "2026-12-01T08:00:00Z" },
        weekRead = storedWeeks.associateWith { "2026-12-01T08:00:00Z" },
    )

    @Test fun aHiddenTimetableIsSwitchedOnForTheScanAndBackOff() {
        val school = School("0_stp")
        val bundle = school.read(previous)
        assertEquals(listOf("0_stp", "0_stp"), school.toggles.map { it.code })
        assertFalse("the owner setting is as it was", school.agenda.getValue("0_stp"))
        assertEquals(0, school.stale)
        school.toggles.forEach { assertEquals(it.latest, it.transid) }
        // The lesson weeks between the two toggles used the transid of the ON page the first toggle answered with.
        val on = school.calls.indexOfFirst { it.contains("eventtype") }
        val off = school.calls.indexOfLast { it.contains("eventtype") }
        val between = school.calls.subList(on, off).filter { it.contains("scheduler_processor.php") && it.contains("pageid=22202") }
        assertTrue(between.isNotEmpty())
        assertEquals("the year request and the weeks of the fallback", school.lessonCalls().size + school.rangeAsks, between.size)
        assertEquals(1, between.map { URI(it).rawQuery.split('&').first { p -> p.startsWith("transid=") } }.toSet().size)
        assertTrue(bundle.snapshot.events.any { it.id == "L1" && it.isLesson() })
        assertEquals(emptyList<String>(), bundle.snapshot.hiddenTypes)
        assertEquals(emptySet<String>(), bundle.agendaUnrestored)
        assertTrue(school.traces.any { it.startsWith("agenda-toggle 0_stp on ok") })
        assertTrue(school.traces.any { it.startsWith("agenda-toggle 0_stp off ok") })
        assertFalse("no toggle through the page loader", school.loaderSawEventtype())
        assertTrue("traces are tokens only", school.traces.none { it.contains(sessionId) || it.contains("eventtype=") })
    }

    @Test fun allThreeHiddenSwitchInOrderAndBack() {
        val school = School("0_stp", "5_trm", "1_pru")
        val bundle = school.read(previous)
        assertEquals(listOf("0_stp", "5_trm", "1_pru", "0_stp", "5_trm", "1_pru"), school.toggles.map { it.code })
        school.toggles.forEach { assertEquals(it.latest, it.transid) }
        assertEquals(mapOf("0_stp" to false, "5_trm" to false, "1_pru" to false), school.agenda.toMap())
        assertTrue("3_haa is never toggled", school.calls.none { it.contains("3_haa") })
        assertEquals(emptyList<String>(), bundle.snapshot.hiddenTypes)
    }

    @Test fun aVisiblePlanIsReadWithNoToggle() {
        val school = School()
        school.read(previous)
        assertTrue(school.toggles.isEmpty())
        assertTrue(school.lessonCalls().isNotEmpty())
    }

    @Test fun aToggleThatDoesNotSwitchOnKeepsTheLessonsAndSaysSo() {
        val school = School("0_stp")
        school.refuse += true
        val bundle = school.read(previous)
        assertEquals("one attempt, nothing switched back that never switched on", 1, school.toggles.size)
        assertFalse(school.agenda.getValue("0_stp"))
        assertEquals("no lesson week is asked for", emptyList<String>(), school.lessonCalls())
        assertEquals(previous.events, bundle.snapshot.events.filter { it.isLesson() })
        assertEquals(previous.weekRead, bundle.snapshot.weekRead)
        assertEquals(previous.weekFetched, bundle.snapshot.weekFetched)
        assertEquals(listOf("0_stp"), bundle.snapshot.hiddenTypes)
        assertTrue(school.traces.any { it.startsWith("agenda-toggle 0_stp on failed fallback") })
        assertTrue(school.traces.any { it.startsWith("hidden types=0_stp lessons kept") })
    }

    @Test fun withoutATogglerHiddenLessonsAreKeptAndNoEventtypeIsSent() {
        val school = School("0_stp")
        val bundle = school.read(previous, toggles = false)
        assertTrue(school.calls.none { it.contains("eventtype") })
        assertEquals(emptyList<String>(), school.lessonCalls())
        assertEquals(previous.events, bundle.snapshot.events.filter { it.isLesson() })
        assertEquals(previous.weekRead, bundle.snapshot.weekRead)
        assertEquals(listOf("0_stp"), bundle.snapshot.hiddenTypes)
    }

    @Test fun aRestoreThatFailsIsRetriedOnceAndNeverAThirdTime() {
        val once = School("0_stp").apply { failAfterToggles = 1; failToggles = 1 }
        val ok = once.read(previous)
        assertEquals(3, once.toggles.size)
        assertFalse(once.agenda.getValue("0_stp"))
        assertEquals("the retry took its link from a fresh 22202 page", 0, once.stale)
        assertTrue(once.traces.any { it.startsWith("agenda-toggle 0_stp off retry") })
        assertEquals(emptySet<String>(), ok.agendaUnrestored)

        val twice = School("0_stp").apply { failAfterToggles = 1; failToggles = 5 }
        val failed = twice.read(previous)
        assertEquals("one switch-on, one restore, one retry", 3, twice.toggles.size)
        assertEquals(0, twice.stale)
        assertTrue(twice.traces.any { it.startsWith("agenda-toggle 0_stp off failed") })
        assertEquals(setOf("0_stp"), failed.agendaUnrestored)
        assertEquals("the data was read while it was on", emptyList<String>(), failed.snapshot.hiddenTypes)
    }

    @Test fun aSwitchOnThatTakesEffectLateIsStillSwitchedBack() {
        val school = School("0_stp").apply { lateToggle = true }
        val bundle = school.read(previous)
        assertEquals(listOf("0_stp"), bundle.snapshot.hiddenTypes)
        assertEquals("the unanswered switch-on and one switch back", 2, school.toggles.size)
        assertFalse(school.agenda.getValue("0_stp"))
        assertEquals(0, school.stale)
        assertEquals("an unanswered toggle could still take effect: the next read looks once more", setOf("0_stp"), school.pending.codes())
        school.read(previous)
        assertEquals(emptySet<String>(), school.pending.codes())
        assertFalse(school.agenda.getValue("0_stp"))
    }

    @Test fun anotherReaderHidingTheTimetableMidReadLeavesTheLessons() {
        // The server switched 0_stp on for its own scan and switches it off after this read's first week.
        val school = School().apply { onLessonWeek = { if (it == 2) agenda["0_stp"] = false } }
        val bundle = school.read(previous)
        assertTrue(school.toggles.isEmpty())
        assertEquals(2, school.pages.count { it == "22202" })
        assertEquals(previous.events, bundle.snapshot.events.filter { it.isLesson() })
        assertEquals(previous.weekRead, bundle.snapshot.weekRead)
        assertEquals(listOf("0_stp"), bundle.snapshot.hiddenTypes)
    }

    @Test fun everyTypeIsOnDiskBeforeItsToggleAndGoneAfterItWasSeenOff() {
        val school = School("0_stp", "1_pru")
        school.read(previous)
        assertEquals(listOf(setOf("0_stp"), setOf("0_stp", "1_pru"), setOf("0_stp", "1_pru"), setOf("1_pru")), school.storedAtToggle)
        assertEquals(emptySet<String>(), school.pending.codes())
        assertFalse(school.prefs.contains(CompanionGraph.AGENDA_PENDING_PREF))
    }

    @Test fun nothingIsSwitchedOnWhenItCannotBeStoredFirst() {
        val school = School("0_stp").apply { prefs.failCommits = true }
        val bundle = school.read(previous)
        assertTrue(school.toggles.isEmpty())
        assertEquals(previous.events, bundle.snapshot.events.filter { it.isLesson() })
        assertEquals(listOf("0_stp"), bundle.snapshot.hiddenTypes)
    }

    @Test fun anAppKilledAfterSwitchingOnSwitchesOffOnceWithTheNextRead() {
        val school = School("1_pru").apply { killedAt = { it.contains("scheduler_processor.php") } }
        school.read(previous)
        assertEquals(listOf("1_pru"), school.toggles.map { it.code })
        assertTrue("left switched on", school.agenda.getValue("1_pru"))
        assertEquals(setOf("1_pru"), school.pending.codes())
        school.killedAt = { false }
        school.killed = false
        val bundle = school.read(previous)
        assertEquals(listOf("1_pru", "1_pru"), school.toggles.map { it.code })
        assertFalse(school.agenda.getValue("1_pru"))
        assertEquals(emptySet<String>(), school.pending.codes())
        assertEquals(emptyList<String>(), bundle.snapshot.hiddenTypes)
        // The read after it is a normal one: on for its scan and off again.
        school.read(previous)
        assertEquals(4, school.toggles.size)
        assertFalse(school.agenda.getValue("1_pru"))
        assertEquals(0, school.stale)
    }

    @Test fun aTypeLeftOnByTwoLostSessionsIsSwitchedOffByALaterRead() {
        val school = School("0_stp")
        school.sessionLost = { school.toggles.isNotEmpty() }
        assertEquals(setOf("0_stp"), school.read(previous).agendaUnrestored)
        // The retry after the silent sign-in loses its session too.
        assertEquals(setOf("0_stp"), school.read(previous).agendaUnrestored)
        assertEquals(1, school.toggles.size)
        assertEquals(setOf("0_stp"), school.pending.codes())
        school.sessionLost = { false }
        school.clock += 5 * 3_600_000L
        val bundle = school.read(previous)
        assertEquals(listOf("0_stp", "0_stp"), school.toggles.map { it.code })
        assertFalse(school.agenda.getValue("0_stp"))
        assertTrue(school.lessonCalls().isNotEmpty())
        assertEquals(emptySet<String>(), bundle.agendaUnrestored)
        assertEquals(emptySet<String>(), school.pending.codes())
    }

    @Test fun anExpiredEntryIsNeverSwitchedOffAndOneAlreadyOffIsClearedWithoutAToggle() {
        val expired = School()
        expired.pending.store(setOf("1_pru"))
        expired.clock += AGENDA_PENDING_MS
        expired.read(previous)
        assertTrue(expired.toggles.isEmpty())
        assertTrue(expired.agenda.getValue("1_pru"))

        val off = School("1_pru")
        off.pending.store(setOf("1_pru"))
        off.read(previous, toggles = false)
        assertTrue(off.toggles.isEmpty())
        assertEquals(emptySet<String>(), off.pending.codes())
    }

    private fun planVisits(school: School) = school.pages.count { it == "22202" }

    @Test fun anExamOnlyTheTimetableListsStaysWhenAnotherReaderHidesItsType() {
        val monday = LocalDate.parse("2026-12-14")
        for ((type, title) in listOf("1_pru" to "Prüfung Besenflug", "5_trm" to "Prüfung Waldkunde")) {
            fun school() = School().apply { feedExams[monday] = type to title; planExams[monday] = "Prüfung Zaubertrank" }
            val first = school()
            val stored = first.read(previous).snapshot
            assertEquals("nothing went missing: no extra request", 1, planVisits(first))
            assertEquals(setOf(title, "Prüfung Zaubertrank"), stored.exams.map { it.text }.toSet())
            val due = stored.copy(weekFetched = previous.weekFetched, weekRead = previous.weekRead)
            val same = school()
            val unchanged = same.read(due).snapshot
            assertEquals("nothing went missing: no extra request", 1, planVisits(same))
            // The server switched the type on for its scan and off again right before this read's third week.
            val raced = school()
            raced.onLessonWeek = { raced.agenda[type] = false }
            val read = raced.read(due).snapshot
            assertEquals("the plan page and one plain look", 2, planVisits(raced))
            assertTrue(raced.toggles.isEmpty())
            assertEquals(listOf(type), read.hiddenTypes)
            assertEquals(stored.exams.toSet(), read.exams.toSet())
            assertTrue(diffSnapshots(due, read, today = today).none { it.title.startsWith("Prüfung") })
            assertTrue("visible again: nothing new", diffSnapshots(read, unchanged, today = today).none { it.title.startsWith("Prüfung") })
        }
    }

    @Test fun anExamThatIsReallyGoneIsRemovedAfterOneLook() {
        val monday = LocalDate.parse("2026-12-14")
        val full = School().apply { feedExams[monday] = "1_pru" to "Prüfung Besenflug"; planExams[monday] = "Prüfung Zaubertrank" }
        val stored = full.read(previous).snapshot.copy(weekFetched = previous.weekFetched, weekRead = previous.weekRead)
        val gone = School().apply { planExams[monday] = "Prüfung Zaubertrank" }
        val read = gone.read(stored).snapshot
        assertEquals(2, planVisits(gone))
        assertEquals(listOf("Prüfung Zaubertrank"), read.exams.map { it.text })
        assertEquals(emptyList<String>(), read.hiddenTypes)
    }

    private fun appointment(id: String, start: String, title: String) = AgendaEvent(id, start, start, title, "", "", emptyList(), "", title, "", "event", "", title, "")

    @Test fun theTermineTypeHiddenWhileTheYearIsReadKeepsTheStoredAppointmentsAndTheirStamp() {
        val before = previous.copy(events = previous.events + appointment("trm1", "2026-12-18", "Skitag"), termineFetchedAt = "2026-12-01T08:00:00Z")
        // Control: the type stays visible, so the answer replaces the appointments and is stamped.
        val visible = School().apply { rangeAnswers = true }
        val replaced = visible.read(before).snapshot
        assertEquals(fetchedNow, replaced.termineFetchedAt)
        assertEquals(listOf("T1"), replaced.events.filter { !it.isLesson() }.map { it.id }.distinct())
        // The server hides the Termine just before the answer is built: it lists none, the stored ones stay.
        val raced = School().apply { rangeAnswers = true }
        raced.beforeRange = { raced.agenda["5_trm"] = false }
        val kept = raced.read(before).snapshot
        assertEquals(listOf("trm1"), kept.events.filter { !it.isLesson() }.map { it.id })
        assertEquals("2026-12-01T08:00:00Z", kept.termineFetchedAt)
        assertTrue(raced.toggles.isEmpty())
    }

    @Test fun anAnswerWithoutAnyTermineWhileSomeAreStoredInTheRangeChangesNothing() {
        val before = previous.copy(events = previous.events + appointment("trm1", "2026-12-18", "Skitag"), termineFetchedAt = "2026-12-01T08:00:00Z")
        // The answer has lessons and no Termine at all, though the type is visible.
        val school = School().apply { rangeAnswers = true; noTermine = true }
        val read = school.read(before).snapshot
        assertEquals(listOf("trm1"), read.events.filter { !it.isLesson() }.map { it.id })
        assertEquals("2026-12-01T08:00:00Z", read.termineFetchedAt)
        // With nothing stored in the range an empty answer is a real "none" and is stamped.
        val none = School().apply { rangeAnswers = true; noTermine = true }
        val bare = none.read(previous).snapshot
        assertEquals(fetchedNow, bare.termineFetchedAt)
    }

    @Test fun theAppointmentsNeverCostAFurtherPage() {
        fun visits(stored: List<AgendaEvent>): Int {
            val school = School().apply { rangeAnswers = true }
            val read = school.read(previous.copy(events = previous.events + stored)).snapshot
            assertEquals(listOf("T1"), read.events.filter { !it.isLesson() }.map { it.id }.distinct())
            return planVisits(school)
        }
        val nothingStored = visits(emptyList())
        assertEquals(nothingStored, visits(listOf(appointment("T1", "2026-12-16", "Waldlauf"))))
        assertEquals(nothingStored, visits(listOf(appointment("trm1", "2026-12-18", "Skitag"))))
    }
}
