package ch.fasrv.fanotes.schulnetz

import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.Test
import java.time.LocalDate
import java.time.ZonedDateTime

/**
 * Agenda types hidden in schulNetz (page 22202 toggles, synthetic markup in the structure of 5.14.1). A GET of a
 * toggle link flips a stored preference: the general guards reject every eventtype URL, only the narrow check
 * accepts the three toggles of 22202, and a hidden type's kept data is never news. Server mirror:
 * fanotes-site/schulnetz-hidden-types.test.mjs.
 */
class HiddenTypesTest {
    private val base = "https://www.schulnetz-ag.ch/aksa"
    private val sessionId = "f1a2b3c4d5e6f708"
    private val labels = mapOf("0_stp" to ("Stundenplan" to "#77B0D4"), "5_trm" to ("Termine" to "#B8DAF2"), "1_pru" to ("Prüfungen" to "#f7bc19"))

    private fun toggle(code: String, visible: Boolean, transid: String, pageId: String = "22202"): String {
        val (label, color) = labels[code] ?: (code to "#cccccc")
        val href = "index.php?pageid=$pageId&amp;id=$sessionId&amp;transid=$transid&amp;eventtype=$code"
        return if (visible) {
            """<a href="$href" class="mdl-button mdl-js-button mdl-button--small mdl-button--raised" style="background-color: $color; color: black;">$label</a>"""
        } else {
            """<a href="$href" class="mdl-button mdl-js-button mdl-button--small" style="color: black;" onmouseover="this.style.backgroundColor = '$color';" onmouseout="this.style.backgroundColor = 'transparent'">$label</a>"""
        }
    }

    private fun plan(stp: Boolean = true, trm: Boolean = true, pru: Boolean = true, transid: String = "b0b0b0", extra: String = "") =
        """<html><body><a href="index.php?pageid=21311&amp;id=$sessionId&amp;transid=$transid">Noten</a>""" +
            toggle("0_stp", stp, transid) + toggle("5_trm", trm, transid) + toggle("1_pru", pru, transid) + extra + "</body></html>"

    private fun link(code: String, transid: String = "b0b0b0", pageId: String = "22202") =
        "$base/index.php?pageid=$pageId&id=$sessionId&transid=$transid&eventtype=$code"

    @Test fun hiddenTypesComeFromTheToggleLinks() {
        assertEquals(emptySet<String>(), hiddenEventTypes(plan()))
        assertEquals(setOf("0_stp"), hiddenEventTypes(plan(stp = false)))
        assertEquals(listOf("0_stp", "1_pru"), hiddenEventTypes(plan(stp = false, pru = false)).toList())
        assertEquals(AgendaToggleState.OFF, agendaToggleState(plan(trm = false), "5_trm"))
        assertEquals(AgendaToggleState.ON, agendaToggleState(plan(), "5_trm"))
        // No toggles (another page, a login wall): nothing known, every type counts as visible.
        assertEquals(emptySet<String>(), hiddenEventTypes("<html><body><a href=\"index.php?pageid=1\">Start</a></body></html>"))
        assertEquals(AgendaToggleState.UNKNOWN, agendaToggleState("<html></html>", "0_stp"))
        // Links that disagree: no clear state, never toggled.
        assertEquals(AgendaToggleState.UNKNOWN, agendaToggleState(toggle("0_stp", true, "c0") + toggle("0_stp", false, "c0"), "0_stp"))
        assertTrue(agendaPlanPage(plan()))
        assertFalse(agendaPlanPage("<html><body>Seite</body></html>"))
    }

    @Test fun theGeneralGuardsRejectEveryEventtypeUrl() {
        for (code in listOf("0_stp", "1_pru", "3_haa", "4_spl", "5_trm", "6_lrn", "7_beo")) {
            for (pageId in listOf("22202", "21374")) {
                val query = "pageid=$pageId&id=$sessionId&transid=a1b2c3&eventtype=$code"
                for (url in listOf("$base/index.php?$query", "$base/index.php?${query.replace("eventtype", "event%74ype")}", "$base/scheduler_processor.php?$query", "$base/?$query", "$base?$query")) {
                    assertFalse(webReadAllowed(url), url)
                    assertFalse(schulnetzCallAllowed("GET", url), url)
                    assertFalse(loginWebViewAllowed(url, base), url)
                    assertTrue(schulnetzActionBlocked(url), url)
                }
            }
        }
        assertTrue(webReadAllowed("$base/index.php?pageid=22202&id=$sessionId&transid=a1b2c3"))
    }

    @Test fun onlyTheNarrowCheckLetsAToggleThrough() {
        val page = plan(stp = false, trm = false, pru = false, extra = toggle("3_haa", false, "b0b0b0"))
        for (code in AGENDA_TOGGLE_CODES) {
            assertTrue(agendaToggleAllowed(link(code), page, sessionId, base), code)
            assertEquals(link(code), agendaToggleUrl(page, code, base, sessionId))
            assertTrue(agendaToggleShapeAllowed(link(code)))
        }
        val refused = listOf(
            Triple(link("3_haa"), page, sessionId),
            Triple(link("0_stp", "a0a0a0"), page, sessionId),
            Triple(link("0_stp"), plan(stp = false, transid = "a0a0a0"), sessionId),
            Triple(link("0_stp"), page, "abcdef0123456789"),
            Triple(link("0_stp", pageId = "21374"), page, sessionId),
            Triple(link("0_stp") + "&action=none", page, sessionId),
            Triple(link("0_stp") + "&numRows=99", page, sessionId),
            Triple(link("0_stp") + "#x", page, sessionId),
            Triple(link("0_stp").replace("eventtype", "event%74ype"), page, sessionId),
            Triple(link("0_stp").replace("https:", "http:"), page, sessionId),
            Triple(link("0_stp").replace("www.schulnetz-ag.ch", "schulnetz.evil.tld"), page, sessionId),
            Triple(link("0_stp").replace("/aksa/index.php", "/aksa/"), page, sessionId),
            Triple(link("0_stp"), page, ""),
        )
        for ((url, html, id) in refused) assertFalse(agendaToggleAllowed(url, html, id, base), url)
        assertNull(agendaToggleUrl(page, "3_haa", base, sessionId))
        assertNull(agendaToggleUrl(page, "0_stp", base, "abcdef0123456789"))
        assertFalse(agendaToggleShapeAllowed(link("3_haa")))
        assertFalse(agendaToggleShapeAllowed(link("0_stp", pageId = "21374")))
        // The 21374 overview prints seven toggles; none of them is a toggle this code sends.
        val codes = listOf("0_stp", "1_pru", "3_haa", "4_spl", "5_trm", "6_lrn", "7_beo")
        val overview = codes.joinToString("") { toggle(it, false, "b0b0b0", "21374") }
        for (code in codes) {
            assertNull(agendaToggleUrl(overview, code, base, sessionId), code)
            assertFalse(agendaToggleAllowed(link(code, pageId = "21374"), overview, sessionId, base), code)
        }
    }

    private fun lesson(room: String = "S1", status: String = "", marker: String = "") =
        AgendaEvent("L2", "2026-12-15T10:00:00", "2026-12-15T10:45:00", "Sternkunde", "", room, emptyList(), "", "Sternkunde", status, "lesson", "", "Sternkunde", marker)
    private val exam = AgendaEvent("P1", "2026-12-17T10:00:00", "2026-12-17T10:45:00", "Sternkunde Prüfung", "", "S1", emptyList(), "", "Sternkunde", "", "exam", "", "Sternkunde Prüfung")
    private val otherExam = AgendaEvent("P2", "2026-12-18T08:00:00", "2026-12-18T08:45:00", "Zaubertrank Prüfung", "", "T3", emptyList(), "", "Zaubertrank", "", "exam", "", "Zaubertrank Prüfung")
    private val week = mapOf("2026-12-14" to "2026-12-01T08:00:00Z")
    private val snap = SchulnetzSnapshot(events = listOf(lesson()), exams = listOf(exam), weekFetched = week, examWeekFetched = week, weekRead = week)
    private val today = LocalDate.parse("2026-12-07")
    private val now = ZonedDateTime.parse("2026-12-07T09:00:00+01:00[Europe/Zurich]")
    private fun titles(previous: SchulnetzSnapshot, next: SchulnetzSnapshot) = diffSnapshots(previous, next, NotifySettings(), today, now).map { it.title }

    @Test fun aHiddenTypeBeforeOrNowIsNoNews() {
        // The controls: with nothing hidden each change is news.
        assertEquals(listOf("Lektion fällt aus"), titles(snap, snap.copy(events = listOf(lesson(status = "cancelled", marker = "cancelled")))))
        assertEquals(listOf("Raum geändert"), titles(snap, snap.copy(events = listOf(lesson(room = "S9")))))
        assertTrue("Prüfung entfällt" in titles(snap.copy(exams = listOf(exam, otherExam)), snap.copy(exams = listOf(otherExam))))
        for (side in listOf("previous", "next", "both")) {
            fun hide(code: String) = (if (side != "next") listOf(code) else emptyList()) to (if (side != "previous") listOf(code) else emptyList())
            val (stpBefore, stpNow) = hide("0_stp")
            assertEquals(emptyList<String>(), titles(snap.copy(hiddenTypes = stpBefore), snap.copy(hiddenTypes = stpNow, events = listOf(lesson(status = "cancelled", marker = "cancelled")))), side)
            assertEquals(emptyList<String>(), titles(snap.copy(hiddenTypes = stpBefore), snap.copy(hiddenTypes = stpNow, events = emptyList())), side)
            assertEquals(emptyList<String>(), titles(snap.copy(hiddenTypes = stpBefore), snap.copy(hiddenTypes = stpNow, events = listOf(lesson(room = "S9")))), side)
            val (pruBefore, pruNow) = hide("1_pru")
            assertEquals(emptyList<String>(), titles(snap.copy(exams = listOf(exam, otherExam), hiddenTypes = pruBefore), snap.copy(exams = listOf(otherExam), hiddenTypes = pruNow)), side)
            assertEquals(emptyList<String>(), titles(snap.copy(hiddenTypes = pruBefore), snap.copy(exams = listOf(exam.copy(status = "cancelled")), hiddenTypes = pruNow)), side)
            // A moved exam (from the exam plan) is still news while exams are hidden.
            assertEquals(listOf("Prüfung verschoben"), titles(snap.copy(hiddenTypes = pruBefore), snap.copy(exams = listOf(exam.copy(start = "2026-12-17T13:00:00", end = "2026-12-17T13:45:00")), hiddenTypes = pruNow)), side)
            val (trmBefore, trmNow) = hide("5_trm")
            // An exam that is only missing proves nothing while any type is hidden; one the plan marks as cancelled does.
            for ((before, now) in listOf(stpBefore to stpNow, trmBefore to trmNow)) {
                assertEquals(emptyList<String>(), titles(snap.copy(exams = listOf(exam, otherExam), hiddenTypes = before), snap.copy(exams = listOf(otherExam), hiddenTypes = now)), side)
                assertEquals(listOf("Prüfung fällt aus"), titles(snap.copy(hiddenTypes = before), snap.copy(exams = listOf(exam.copy(status = "cancelled")), hiddenTypes = now)), side)
            }
            assertEquals(listOf("Raum geändert"), titles(snap.copy(hiddenTypes = trmBefore), snap.copy(events = listOf(lesson(room = "S9")), hiddenTypes = trmNow)), side)
        }
    }

    @Test fun hiddenTypesSurviveTheStoredSnapshotAndPickTheHint() {
        val stored = parseNormalizedSnapshot(SchulnetzSnapshot(hiddenTypes = listOf("1_pru", "0_stp")).toNormalizedJson())!!
        assertEquals(listOf("0_stp", "1_pru"), stored.hiddenTypes)
        assertEquals(emptyList<String>(), parseNormalizedSnapshot("""{"revision":1,"hiddenTypes":["x","<b>"]}""")!!.hiddenTypes)
        assertEquals(emptyList<String>(), parseNormalizedSnapshot("""{"revision":1}""")!!.hiddenTypes)
        // The planner hint: display order timetable, Termine, exams; one sentence per hidden type.
        assertEquals(listOf("0_stp", "5_trm", "1_pru"), hiddenTypeNotices(listOf("1_pru", "5_trm", "0_stp")))
        assertEquals(listOf("1_pru"), hiddenTypeNotices(listOf("1_pru", "3_haa")))
        assertEquals(emptyList<String>(), hiddenTypeNotices(emptyList()))
        // A blocked read keeps what the last read of 22202 said.
        val prior = SchulnetzSnapshot(hiddenTypes = listOf("0_stp"))
        assertEquals(listOf("0_stp"), keepStoredRead(prior, SchulnetzSnapshot(), blocked = true, timetableFailed = false).hiddenTypes)
        assertEquals(emptyList<String>(), keepStoredRead(prior, SchulnetzSnapshot(), blocked = false, timetableFailed = false).hiddenTypes)
    }

    @Test fun pendingTypesKeepTheirTimeExpireAndDropJunk() {
        val now = 1_800_000_000_000L
        val stored = "0_stp:${now - 1000},5_trm:${now - AGENDA_PENDING_MS},1_pru:${now + 3_600_000},3_haa:$now,x:1,0_stp"
        assertEquals(mapOf("0_stp" to now - 1000), agendaPendingKept(stored, now))
        assertEquals("0_stp:${now - 1000},1_pru:$now", agendaPendingText(stored, listOf("1_pru", "0_stp", "3_haa"), now))
        assertEquals("", agendaPendingText(stored, emptyList(), now))
        assertEquals(emptyMap(), agendaPendingKept("", now))
    }

    @Test fun onlyAnExamThatIsListedNowhereAnyMoreHasVanished() {
        fun exam(id: String, start: String, text: String) = AgendaEvent(id, start, start.take(11) + "10:45:00", text, "", "", emptyList(), "", text, "", "exam", "", text, "")
        val weeks = setOf("2026-12-14")
        val fed = exam("3", "2026-12-17T10:00:00", "Prüfung Besenflug")
        assertEquals(listOf(fed), vanishedExams(listOf(fed), emptyList(), weeks))
        assertEquals(emptyList(), vanishedExams(listOf(fed), listOf(fed.copy(id = "7")), weeks), "another position, the same exam")
        assertEquals(emptyList(), vanishedExams(listOf(fed), emptyList(), setOf("2026-12-07")), "a week that was not replaced")
        val own = exam("uid-1", "2026-12-17T10:00:00", "Prüfung Besenflug")
        assertEquals(emptyList(), vanishedExams(listOf(own), listOf(own.copy(start = "2026-12-18T13:00:00", end = "2026-12-18T13:45:00")), weeks), "moved, not gone")
    }
}
