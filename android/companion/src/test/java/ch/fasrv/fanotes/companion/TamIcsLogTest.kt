package ch.fasrv.fanotes.companion

import java.io.File
import java.io.IOException
import java.time.Instant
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
            path.endsWith("/calendar/index") -> TamResponse(200, fixture("setup-bmz.html"), request.url)
            path.endsWith("/ajax-get-timetable") -> TamResponse(200, """{"status":1,"data":[]}""", request.url)
            path.endsWith("/ajax-get-courses-for-period") -> TamResponse(200, """{"status":0,"data":[],"message":"Keine Daten verfügbar."}""", request.url)
            path.endsWith("/list/index/list/102") -> TamResponse(200, fixture("absences-empty.html"), request.url)
            else -> TamResponse(404, "", request.url)
        }
    }

    private fun traceOf(url: String, school: String = "bmz"): String {
        val lines = mutableListOf<String>()
        TamClient(intranet).fetch("https://intranet.tam.ch/$school", null, null, url, LocalDate.parse("2026-11-16"), Instant.parse("2026-11-16T06:00:00Z"), false) { lines += it }
        return lines.joinToString("\n")
    }

    @Test
    fun aFailedCalendarDownloadDoesNotLogTheCredentialInTheLink() {
        val trace = traceOf("$root/rest/ics/type/calendar/date/0/auth/kid@bmz.ch:SECRETTOKEN123/calendar.ics")
        assertTrue(trace, trace.contains("tam failed error=IOException"))
        assertFalse(trace, trace.contains("SECRETTOKEN123"))
    }

    @Test
    fun aBlockedCalendarLinkDoesNotLogTheCredentialEither() {
        // Another school's slug: the read guard refuses it and says so in the log.
        val trace = traceOf("https://intranet.tam.ch/other/rest/ics/type/calendar/date/0/auth/kid@bmz.ch:SECRETTOKEN123/calendar.ics")
        assertTrue(trace, trace.contains("tam blocked method=GET"))
        assertFalse(trace, trace.contains("SECRETTOKEN123"))
    }
}
