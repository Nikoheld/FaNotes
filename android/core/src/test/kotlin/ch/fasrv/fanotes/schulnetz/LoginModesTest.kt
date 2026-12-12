package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * Every loginto.php?mode=N page a real schulNetz 5.14.1 shows, rebuilt with a synthetic school: the message sits in a
 * centred mdl-cell under the Login button of the form "standardformular", and the page has no page id anywhere.
 * Mirrors schulnetz-session-modes.test.mjs on the server.
 */
class LoginModesTest {
    private val base = AKSA_SCHULNETZ_BASE
    private val session = "f1a2b3c4d5e6f708"

    private fun loginPage(message: String) = """<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
        <html xmlns="http://www.w3.org/1999/xhtml"><head><title>BSP schulNetz</title><meta name="robots" content="noindex" /></head>
        <body><form method="post" name="standardformular" id="standardformular" action="index.php">
        <div class="mdl-grid"><div class="mdl-cell mdl-cell--12-col"><h3>Beispielschule</h3></div>
        <div class="mdl-cell mdl-cell--12-col"><a href="https://www.schulnetz-ag.ch/aksa/index.php" class="mdl-button mdl-js-button mdl-button--colored mdl-button--raised">Login</a></div>
        ${if (message.isEmpty()) "" else """<div class="mdl-cell mdl-cell--12-col" style="color: #ffb138; text-align: center;">$message</div>"""}
        </div></form><script>document.standardformular.user.focus();</script>
        <div>schulNetz , Version schulNetz 5.14, Copyright 2004-2026 Centerboard AG</div></body></html>"""

    private val modes = listOf(
        Triple("0", "", SessionProblem.LOGIN_WALL),
        Triple("1", "Der Zugriff wurde verweigert. Ihre Aktion wurde aufgezeichnet.", SessionProblem.FORBIDDEN),
        Triple("2", "Sie wurden abgemeldet. Bitte melden Sie sich neu an.", SessionProblem.LOGIN_WALL),
        Triple("3", "", SessionProblem.LOGIN_WALL),
        Triple("4", "schulNetz kann die vorgängig aufgerufene Seite nicht identifizieren. Sie wurden abgemeldet. Ihre Aktion wurde aufgezeichnet.", SessionProblem.LOGIN_WALL),
        Triple("5", "Inaktivitätslimit überschritten. Sie wurden abgemeldet. Bitte melden Sie sich neu an.", SessionProblem.INACTIVITY),
        Triple("6", "Sie haben keine Berechtigung zum Anzeigen dieser Seite. Ihre Aktion wurde aufgezeichnet. Bitte melden Sie sich neu an.", SessionProblem.FORBIDDEN),
        Triple("7", "Ihre IP-Adresse wurde vom System zurückgewiesen. Ihre Aktion wurde aufgezeichnet. Bitte melden Sie sich neu an.", SessionProblem.IP_REJECTED),
        Triple("8", "Ihre Browser ID wurde vom System zurückgewiesen. Ihre Aktion wurde aufgezeichnet. Bitte melden Sie sich neu an.", SessionProblem.REJECTED),
        Triple("9", "Ihr 2. Faktor wurde vom System zurückgewiesen. Ihre Aktion wurde aufgezeichnet. Bitte melden Sie sich neu an.", SessionProblem.REJECTED),
        Triple("11", "Grafisches Bestätigungsfeld falsch eingegeben. Bitte versuchen Sie es erneut.", SessionProblem.LOGIN_WALL),
        Triple("12", "Unverschlüsselter Seitenaufruf, Sie wurden abgemeldet. Bitte verwenden Sie in der URL https anstelle von http", SessionProblem.LOGIN_WALL),
        Triple("14", "Login-Timeout festgestellt. Bitte laden Sie diese Seite neu (hier klicken) und versuchen Sie es noch einmal.", SessionProblem.LOGIN_WALL),
        Triple("15", "Sie haben entweder kein Zertifikat oder haben ein ungültiges Zertifikat ausgewählt. Ein Login ist nicht möglich.", SessionProblem.REJECTED),
        Triple("17", "Login nicht erfolgreich.", SessionProblem.OAUTH_FAILED),
        Triple("20", "SchulNetz Sitzung wurde geschlossen. Bei Bedarf können Sie sich neu einloggen.", SessionProblem.LOGIN_WALL),
        Triple("99", "", SessionProblem.LOGIN_WALL),
    )

    @Test
    fun everyLoginModeMapsToItsProblemByUrlAndBySentence() {
        for ((mode, message, problem) in modes) {
            val classified = classifySchulnetzPage("$base/loginto.php?&mode=$mode&lang=de", loginPage(message))
            assertEquals(problem, classified.problem, "mode $mode")
            assertEquals(mode, classified.mode, "mode $mode")
            // The page alone, as the WebView may report it under another URL: the sentence decides.
            if (message.isNotEmpty() && mode != "17") assertEquals(problem, classifySchulnetzPage("$base/index.php", loginPage(message)).problem, "text mode $mode")
        }
        assertEquals("Schulnetz hat eine Seite verweigert.", sessionProblemText(SessionProblem.FORBIDDEN))
    }

    @Test
    fun theSentenceInsideARealPageIsNoLoginWall() {
        val page = """<html><body><a href="index.php?pageid=21311&amp;id=$session&amp;transid=a1b2c3">Noten</a><p>Sie wurden abgemeldet vom Kurs.</p></body></html>"""
        assertEquals(SessionProblem.NONE, classifySchulnetzPage("$base/index.php?pageid=1&id=$session&transid=a1b2c3", page).problem)
    }

    @Test
    fun theGuardNeverSendsTablePreferencesExportsOrUnreadPages() {
        fun url(query: String) = "$base/index.php?$query&id=$session&transid=a1b2c3"
        for (page in listOf("1", "21311", "21111", "21411", "22202", "22108", "21312")) assertTrue(webReadAllowed(url("pageid=$page")), page)
        for (page in listOf("21200", "22206", "1000", "1001", "1012", "22250", "99998", "9999", "23118")) assertFalse(webReadAllowed(url("pageid=$page")), page)
        for (query in listOf(
            "pageid=22108&numRows=1000000&sRow=0&tblName=tblTerminliste",
            "pageid=22108&sRow=25&tblName=tblTerminliste",
            "pageid=22108&%73Row=25",
            "pageid=22108&sRow=0&sort=2,down&tblName=tblTerminliste",
            "pageid=22108&ff3=Beispiel&sRow=0&tblName=tblTerminliste",
            "pageid=22108&tblName=tblTerminliste&tblTerminliste_active=show",
            "pageid=22108&tblName=tblTerminliste&vc=1",
            "pageid=22202&eventtype=0_stp",
            "pageid=21311&output=pdf",
            "pageid=21311&pageid=1",
        )) assertFalse(webReadAllowed(url(query)), query)
    }

    @Test
    fun linksAreFollowedOnlyWhenTheyArePlainReads() {
        val page = """
            <a href="index.php?pageid=22108&amp;id=$session&amp;transid=a1b2c3">Terminliste</a>
            <a href="index.php?pageid=22108&amp;action=addbookmark&amp;id=$session&amp;transid=a1b2c3">Diese Seite hinzufügen</a>
            <a href="index.php?pageid=22108&amp;sRow=25&amp;tblName=tblTerminliste&amp;id=$session&amp;transid=a1b2c3">25</a>
        """.trimIndent()
        assertEquals("$base/index.php?pageid=22108&id=$session&transid=a1b2c3", linkedPageUrl(page, "22108", base, session))
    }

    @Test
    fun refusedPagesAreKeptForADayAndNothingMalformedSurvives() {
        val now = 1_800_000_000_000L
        val stored = "21411:${now - 1000},21111:${now - FORBIDDEN_PAGE_MS},../x:${now},1:later,22202:${now + 3_600_000}"
        assertEquals(mapOf("21411" to now - 1000), forbiddenPagesKept(stored, now))
        assertEquals("21411:${now - 1000}", forbiddenPagesText(forbiddenPagesKept(stored, now)))
        assertEquals(emptyMap(), forbiddenPagesKept("", now))
        // The start and grades pages pause for an hour only.
        assertEquals(mapOf("21411" to now - GRADE_PAGE_PAUSE_MS), forbiddenPagesKept("1:${now - GRADE_PAGE_PAUSE_MS},21311:${now - GRADE_PAGE_PAUSE_MS},21411:${now - GRADE_PAGE_PAUSE_MS}", now))
    }

    @Test
    fun oneRefusalNeverLeavesOutTheStartOrGradesPage() {
        val now = 1_800_000_000_000L
        for (page in listOf("1", "21311")) {
            val first = pageRefused("", "", page, now)
            assertEquals(PageRefusal(emptyMap(), mapOf(page to 1), 0), first)
            // Refused again on the fresh session: an hour, then one more try; refused again, another hour.
            val counts = pageRefusalsText(first.counts)
            val second = pageRefused(forbiddenPagesText(first.forbidden), counts, page, now + 1000)
            assertEquals(PageRefusal(mapOf(page to now + 1000), mapOf(page to 2), GRADE_PAGE_PAUSE_MS), second)
            val paused = forbiddenPagesText(second.forbidden)
            assertEquals(setOf(page), forbiddenPagesKept(paused, now + 1000 + GRADE_PAGE_PAUSE_MS - 1).keys)
            val later = now + 1000 + GRADE_PAGE_PAUSE_MS
            assertEquals(emptyMap(), forbiddenPagesKept(paused, later))
            assertEquals(GRADE_PAGE_PAUSE_MS, pageRefused(paused, pageRefusalsText(second.counts), page, later).pauseMs)
            // A successful read clears the count, so the next refusal is a first one again.
            assertEquals(emptyMap(), pageRefusalsKept(counts, setOf(page)))
            assertEquals(mapOf(page to 1), pageRefusalsKept(counts, setOf("21111")))
        }
        // Every other page is left out for a day at once; a page without an id is never stored.
        assertEquals(PageRefusal(mapOf("21411" to now), mapOf("1" to 1), FORBIDDEN_PAGE_MS), pageRefused("", "1:1", "21411", now))
        assertEquals(PageRefusal(emptyMap(), emptyMap(), 0), pageRefused("", "1:-3,21411:2,x", "scheduler", now))
    }
}
