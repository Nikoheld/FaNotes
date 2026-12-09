package ch.fasrv.fanotes.companion

import org.junit.Test
import org.junit.Assert.assertEquals

class TamLinkResultTest {
    private val root = "https://intranet.tam.ch/bmz"
    private val link = "$root/rest/ics/type/calendar/date/0/auth/x@y:z/calendar.ics"

    @Test
    fun aStorageFailureIsNotReportedAsAnInvalidLink() {
        assertEquals(TamLinkResult.STORAGE_FAILED, storeTamCalendarLink(link, root) { false })
        assertEquals(TamLinkResult.SAVED, storeTamCalendarLink(" $link ", root) { it == link })
        assertEquals(TamLinkResult.INVALID, storeTamCalendarLink("https://example.com/rest/ics/x", root) { error("not stored") })
        assertEquals(TamLinkResult.STORAGE_FAILED, storeTamCalendarLink("", root) { false })
        assertEquals(TamLinkResult.SAVED, storeTamCalendarLink("", root) { it == null })
    }
}
