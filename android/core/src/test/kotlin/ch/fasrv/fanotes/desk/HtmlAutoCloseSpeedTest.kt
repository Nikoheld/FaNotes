package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class HtmlAutoCloseSpeedTest {
    @Test
    fun typingASlashAfterManyOpenTagsStaysFast() {
        val before = "<i>".repeat(30_000) + "<"
        val after = "$before/"
        val started = System.nanoTime()
        val edit = assertNotNull(htmlAutoClose(before, before.length, 0, after))
        val millis = (System.nanoTime() - started) / 1_000_000
        assertEquals("$after" + "i>", edit.text)
        assertTrue(millis < 1_500, "took $millis ms")
    }
}
