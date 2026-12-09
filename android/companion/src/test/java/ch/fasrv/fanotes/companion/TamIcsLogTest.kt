package ch.fasrv.fanotes.companion

import java.io.IOException
import java.time.LocalDate
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The TAM calendar export link carries the user's credential in its path (`/auth/<user>:<token>/`); the diagnostic log must never hold it. */
class TamIcsLogTest {
    private val root = "https://intranet.tam.ch/bmz"
    private val link = "$root/rest/ics/type/calendar/date/0/auth/kid@bmz.ch:SECRETTOKEN123/calendar.ics"

    private fun traceOf(transport: TamTransport, url: String): String {
        val lines = mutableListOf<String>()
        TamClient(transport).fetch(root, null, null, url, LocalDate.parse("2026-11-16"), "2026-11-16T06:00:00Z", trace = { lines += it })
        return lines.joinToString("\n")
    }

    @Test
    fun aFailedCalendarDownloadDoesNotLogTheCredentialInTheLink() {
        val trace = traceOf({ request ->
            if (request.url.contains("/rest/ics/")) throw IOException("offline")
            TamResponse(404, "", request.url)
        }, link)
        assertTrue(trace, trace.contains("tam failed"))
        assertFalse(trace, trace.contains("SECRETTOKEN123"))
    }

    @Test
    fun aBlockedCalendarLinkDoesNotLogTheCredentialEither() {
        // Another school's slug: the read guard refuses it and says so in the log.
        val trace = traceOf({ request -> TamResponse(404, "", request.url) }, "https://intranet.tam.ch/other/rest/ics/type/calendar/date/0/auth/kid@bmz.ch:SECRETTOKEN123/calendar.ics")
        assertTrue(trace, trace.contains("tam blocked"))
        assertFalse(trace, trace.contains("SECRETTOKEN123"))
    }
}
