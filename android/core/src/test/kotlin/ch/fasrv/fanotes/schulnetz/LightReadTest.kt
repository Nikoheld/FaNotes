package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The decisions of the light read (a fetch instead of a navigation). All URLs and pages are synthetic. */
class LightReadTest {
    private val root = "https://www.schulnetz-ag.ch/aksa"
    private val ids = "id=a1b2c3d4e5f60718&transid=0f1e2d"
    private val grades = "$root/index.php?pageid=21311&$ids"
    private val document = "$root/index.php?pageid=1&$ids"
    private val page = """<html><body><h1>Noten</h1><a href="index.php?pageid=21311&amp;$ids">Noten</a></body></html>"""

    @Test
    fun onlyPlainReadPagesAreFetched() {
        assertTrue(lightReadUrlAllowed(grades))
        // The start page and the bare landing may run the sign-in chain: always a navigation.
        assertFalse(lightReadUrlAllowed("$root/index.php?pageid=1&$ids"))
        assertFalse(lightReadUrlAllowed("$root/"))
        assertFalse(lightReadUrlAllowed("$root/loginto.php?mode=5"))
        assertFalse(lightReadUrlAllowed("$root/index.php?pageid=9999&$ids"))
        assertFalse(lightReadUrlAllowed("$root/index.php?pageid=21311&action=global_logout"))
        assertFalse(lightReadUrlAllowed("https://evil.example/aksa/index.php?pageid=21311&$ids"))
        assertFalse(lightReadUrlAllowed("http://www.schulnetz-ag.ch/aksa/index.php?pageid=21311&$ids"))
        assertFalse(lightReadUrlAllowed("$root/scheduler_processor.php?pageid=22202&ansicht=schueleransicht"))
    }

    @Test
    fun theLabelsThatNeedTheRenderedPageOrTheToggleNeverFetch() {
        for (label in listOf("start", "stundenplan", "stundenplan-wochen", "stundenplan-typen", "scheduler", "ical")) {
            assertFalse(label in LIGHT_READ_LABELS, label)
        }
        assertEquals(setOf("noten", "absenzen", "konto", "termine", "pruefungen", "pruefungen-wochen"), LIGHT_READ_LABELS)
    }

    @Test
    fun aFetchNeedsAnOpenSchoolDocumentOfTheSameHostAndAUsablePreviousPage() {
        assertTrue(lightReadMayFetch(grades, document, true))
        assertFalse(lightReadMayFetch(grades, document, false))
        assertFalse(lightReadMayFetch(grades, "", true))
        assertFalse(lightReadMayFetch(grades, "about:blank", true))
        assertFalse(lightReadMayFetch(grades, "https://login.microsoftonline.com/common/oauth2/authorize", true))
        assertFalse(lightReadMayFetch(grades, "https://www.schulnetz-zh.ch/aksa/index.php?pageid=1&$ids", true))
    }

    @Test
    fun aSchoolPageIsUsable() {
        assertNull(lightFetchRejection(grades, grades, 200, null, page))
    }

    @Test
    fun anythingElseIsRejectedSoTheCallerNavigatesOnce() {
        // redirect:'manual' answers a redirect with an opaque response: status 0, no body.
        assertEquals("redirect", lightFetchRejection(grades, grades, 0, null, ""))
        assertEquals("error", lightFetchRejection(grades, grades, 200, "Failed to fetch", page))
        assertEquals("status", lightFetchRejection(grades, grades, 503, null, page))
        assertEquals("blank", lightFetchRejection(grades, grades, 200, null, "  \n"))
        // A followed redirect (should not happen with manual, guarded anyway): login, logout, another host.
        assertEquals("guard", lightFetchRejection(grades, "$root/loginto.php?mode=5", 200, null, page))
        assertEquals("guard", lightFetchRejection(grades, "$root/index.php?pageid=9999&$ids", 200, null, page))
        assertEquals("guard", lightFetchRejection(grades, "$root/index.php?pageid=21111&$ids", 200, null, page))
        assertEquals("host", lightFetchRejection(grades, "https://login.microsoftonline.com/common/oauth2/authorize?pageid=21311", 200, null, page))
        assertEquals("host", lightFetchRejection(grades, "https://evil.example/aksa/index.php?pageid=21311&$ids", 200, null, page))
        // A 200 answer that is a sign-in or inactivity page.
        assertEquals("problem", lightFetchRejection(grades, grades, 200, null, "<html><body>Inaktivitätslimit überschritten</body></html>"))
        assertEquals("problem", lightFetchRejection(grades, grades, 200, null, """<html><script>var c={"pgid":"ConvergedSignIn"};</script></html>"""))
    }

    @Test
    fun theNextFetchRunsOnlyAfterAUsableSchoolPage() {
        assertTrue(usableSchoolPage(document, page, null))
        assertFalse(usableSchoolPage(document, "", "timeout"))
        assertFalse(usableSchoolPage(document, page, "timeout"))
        assertFalse(usableSchoolPage("https://login.microsoftonline.com/x", page, null))
        assertFalse(usableSchoolPage("$root/loginto.php?mode=5", page, null))
    }
}
