package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Schulnetz session ids never reach a log, whatever the key in front of them is called. Invented ids only. */
class RedactionSessionIdTest {
    private val id = "a1b2c3d4e5f60718"
    private val trans = "9f8e7d6c5b4a3210"

    @Test
    fun prefixedIdKeysAreRedacted() {
        val line = "discarded previous session previousId=$id newId=$trans source=page caller=boot"
        val out = redactSchulnetzSecrets(line)
        assertFalse(id in out, out)
        assertFalse(trans in out, out)
        assertEquals("discarded previous session previousId=[redacted] newId=[redacted] source=page caller=boot", out)
        assertEquals("sessionId=[redacted] userid=[redacted]", redactSchulnetzSecrets("sessionId=$id userid=$trans"))
    }

    @Test
    fun urlIdsStayRedactedAndPageNumbersStayReadable() {
        val out = redactSchulnetzSecrets("https://www.schulnetz-ag.ch/aksa/index.php?pageid=22202&id=$id&transid=$trans")
        assertEquals("https://www.schulnetz-ag.ch/aksa/index.php?pageid=22202&id=[redacted]&transid=[redacted]", out)
        assertEquals("pageid=21311 symbolId=grade", redactSchulnetzSecrets("pageid=21311 symbolId=grade"))
    }

    @Test
    fun theDiagnosticLogNeverKeepsAnId() {
        val out = redactDiagnostic("visible login finished caller=activity previousId=$id newId=$trans")
        assertFalse(id in out || trans in out, out)
        assertTrue(out.startsWith("visible login finished"), out)
    }
}
