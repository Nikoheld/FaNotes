package ch.fasrv.fanotes.companion

import java.io.File
import java.io.IOException
import java.time.LocalDate
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The TAM calendar export link carries the user's credential in its path (`/auth/<user>:<token>/`); the diagnostic log must never hold it. */
class TamIcsLogTest {
    private val root = "https://intranet.tam.ch/bmz"

    private fun fixture(name: String): String =
        listOf("../core/src/test/resources/tam/$name", "android/core/src/test/resources/tam/$name")
            .map(::File).firstOrNull { it.isFile }?.readText() ?: error("fixture $name")

    /** A signed-in intranet whose calendar export fails with a network error. */
    private val intranet = TamTransport { request ->
        val path = java.net.URI(request.url).path
        when {
            path.contains("/rest/ics/") -> throw IOException("offline")
            path == "/bmz/timetable/classbook" -> TamResponse(200, "<html><script>var csrfToken='9f8e7d6c5b4a39281706f5e4d3c2b1a0';</script></html>", request.url)
            path.startsWith("/bmz/list/get-person-detail-list/list/30") -> TamResponse(200, fixture("signed-in.html"), request.url)
            path == "/bmz/timetable/ajax-get-timetable" -> TamResponse(200, """{"status":1,"data":[]}""", request.url)
            else -> TamResponse(404, "", request.url)
        }
    }

    private fun traceOf(url: String): String {
        val lines = mutableListOf<String>()
        TamClient(intranet).fetch(root, null, null, url, LocalDate.parse("2026-11-16"), "2026-11-16T06:00:00Z", trace = { lines += it })
        return lines.joinToString("\n")
    }

    @Test
    fun aFailedCalendarDownloadDoesNotLogTheCredentialInTheLink() {
        val trace = traceOf("$root/rest/ics/type/calendar/date/0/auth/kid@bmz.ch:SECRETTOKEN123/calendar.ics")
        assertTrue(trace, trace.contains("tam failed path=/bmz/rest/ics/"))
        assertFalse(trace, trace.contains("SECRETTOKEN123"))
    }

    @Test
    fun aBlockedCalendarLinkDoesNotLogTheCredentialEither() {
        // Another school's slug: the read guard refuses it and says so in the log.
        val trace = traceOf("https://intranet.tam.ch/other/rest/ics/type/calendar/date/0/auth/kid@bmz.ch:SECRETTOKEN123/calendar.ics")
        assertTrue(trace, trace.contains("tam blocked method=GET path=/other/rest/ics/"))
        assertFalse(trace, trace.contains("SECRETTOKEN123"))
    }
}
