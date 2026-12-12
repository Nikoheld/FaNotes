package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.SessionProblem
import ch.fasrv.fanotes.schulnetz.WebSession
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.net.URI
import java.time.LocalDate

/**
 * fetchWeb with a light loader: which pages use it, that its pages parse exactly as navigated ones, and that the
 * transid of a fetched page is the one the next request carries. Pages are the anonymized fixtures or synthetic.
 */
class LightReadFetchTest {
    private val root = "https://www.schulnetz-ag.ch/aksa"
    private val today = LocalDate.parse("2026-11-06")
    private val fetchedNow = "2026-11-06T17:00:00Z"
    private val sessionId = "f1a2b3c4d5e6f708"

    private fun fixture(name: String): String =
        listOf("../core/src/test/resources/schulnetz/$name", "android/core/src/test/resources/schulnetz/$name")
            .map(::File).firstOrNull { it.isFile }?.readText() ?: error("fixture $name")

    private fun query(url: String): Map<String, String> =
        URI(url).rawQuery.orEmpty().split('&').filter { it.isNotBlank() }.associate { it.substringBefore('=') to it.substringAfter('=', "") }

    private val empty = "<?xml version='1.0' encoding='utf-8' ?><data></data>"
    private var minted = 0x100

    /** Like schulNetz: every page prints a fresh transid into its links. */
    private fun menu(pageId: String): String {
        minted += 1
        val transid = "%06x".format(minted)
        return "<html><body><h1>Seite $pageId</h1>" +
            listOf("1", "21311", "21111", "21411", "22202", "22108", "21312")
                .joinToString("") { """<a href="index.php?pageid=$it&amp;id=$sessionId&amp;transid=$transid">Seite $it</a>""" } +
            "</body></html>"
    }

    private fun serve(url: String, fixtures: Boolean): LoadedPage {
        val q = query(url)
        val body = when {
            url.contains("scheduler_processor.php") -> empty
            fixtures && q["pageid"] == "21311" -> fixture("noten-5141.html")
            fixtures && q["pageid"] == "21111" -> fixture("absenzen-aksa-5141.html")
            fixtures && q["pageid"] == "21411" -> fixture("kontoauszug-5141.html")
            fixtures && q["pageid"] == "22202" -> fixture("stundenplan-5141.html")
            fixtures && q["pageid"] == "21312" -> fixture("pruefungsplan-5141.html")
            fixtures && q["pageid"] == "22108" -> fixture("terminliste-5141.html")
            else -> menu(q["pageid"].orEmpty())
        }
        return LoadedPage(url, url, 200, body)
    }

    private class Run(val navigated: MutableList<String> = mutableListOf(), val fetched: MutableList<String> = mutableListOf(), val all: MutableList<String> = mutableListOf())

    private fun read(run: Run, light: Boolean, fixtures: Boolean, lightAnswer: ((String) -> LoadedPage)? = null): WebBundle {
        minted = 0x100
        val client = SchulnetzClient().apply { onMainThread = { false } }
        return client.fetchWeb(
            root,
            WebSession(root, "", sessionId, "e0e0e0"),
            { url -> run.navigated += url; run.all += url; serve(url, fixtures) },
            today = today,
            fetchedNow = fetchedNow,
            lightLoader = if (light) ({ url -> run.fetched += url; run.all += url; lightAnswer?.invoke(url) ?: serve(url, fixtures) }) else null,
        )
    }

    private fun pageIds(urls: List<String>) = urls.filter { it.contains("/index.php?") }.map { query(it)["pageid"] }

    @Test fun onlyTheLightPagesFetchAndTheStartAndTheTimetableNavigate() {
        val run = Run()
        read(run, light = true, fixtures = true)
        assertEquals(listOf("21311", "21111", "21411", "22108", "21312", "21312"), pageIds(run.fetched))
        // The start page (first page of the read, sign-in) and the timetable page (rendered-DOM fallback) navigate.
        assertEquals(listOf("1", "22202"), pageIds(run.navigated))
        // The scheduler and iCal are the existing fetchDocument path, through the plain loader.
        assertTrue(run.fetched.none { it.contains("scheduler_processor.php") })
        assertTrue((run.navigated + run.fetched).none { it.contains("pageid=9999") || it.contains("xajax") })
    }

    @Test fun withoutALightLoaderEveryPageNavigatesAsBefore() {
        val run = Run()
        read(run, light = false, fixtures = true)
        assertTrue(run.fetched.isEmpty())
        assertEquals(listOf("1", "21311", "21111", "21411", "22108", "21312", "22202", "21312"), pageIds(run.navigated))
    }

    @Test fun aFetchedReadParsesExactlyLikeANavigatedOne() {
        val navigated = read(Run(), light = false, fixtures = true).snapshot
        val light = read(Run(), light = true, fixtures = true).snapshot
        assertTrue(navigated.grades.isNotEmpty())
        assertEquals(navigated, light)
    }

    @Test fun theTransidOfAFetchedPageIsTheOneTheNextRequestCarries() {
        val run = Run()
        val bundle = read(run, light = true, fixtures = false)
        val requests = run.all.filter { it.contains("/index.php?") }
        // Without fixtures 22202 prints no scheduler transid, so it is opened a second time (navigated, as before).
        assertEquals(listOf("1", "21311", "21111", "21411", "22108", "21312", "22202", "22202", "21312"), requests.map { query(it)["pageid"] })
        // Every page prints a fresh transid; each request after the first carries the one the page before printed,
        // whether that page was navigated or fetched.
        for ((index, url) in requests.withIndex().drop(1)) {
            assertEquals("page ${query(url)["pageid"]} carries the latest transid", "%06x".format(0x100 + index), query(url)["transid"])
        }
        assertEquals(SessionProblem.NONE, bundle.problem)
        assertEquals("%06x".format(0x100 + requests.size), bundle.session.transid)
    }

    @Test fun aFetchedPageThatIsASessionProblemStopsTheReadLikeANavigatedOne() {
        val login = LoadedPage("$root/index.php?pageid=21311", "$root/loginto.php?mode=2", 200, "<html><body>Sie wurden abgemeldet</body></html>")
        val run = Run()
        val bundle = read(run, light = true, fixtures = true) { login }
        assertEquals(SessionProblem.LOGIN_WALL, bundle.problem)
        assertEquals("the read stops at the first problem", listOf("21311"), pageIds(run.fetched))
        assertFalse(bundle.snapshot.readErrors.isEmpty())
    }
}
