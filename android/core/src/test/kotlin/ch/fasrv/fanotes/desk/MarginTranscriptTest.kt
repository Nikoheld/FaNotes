package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class MarginTranscriptTest {
    @Test
    fun linesKeepPageOrderAndAWordCanBeCorrected() {
        val transcript = "${formatTranscriptLine(0.2, "Integral")}\n${formatTranscriptLine(0.8, "Wurzel")}"
        val lines = marginLinesFromTranscript(transcript)
        assertEquals("Wurzel", lines[1].text)
        assertEquals(0.8, lines[1].y ?: 0.0, 1e-9)
        assertEquals("0.2000\tTest bleibt", replaceTranscriptWord("0.2000\tTost bleibt", "Tost", "Test"))
        assertTrue(replaceTranscriptWord("0.2000\tTost bleibt", "Tost", "Test").contains("Test"))
        assertEquals("Test Tost", replaceTranscriptWord("Tost Tost", "Tost", "Test"))
    }

    @Test
    fun theCorrectionIsInsertedLiterally() {
        assertEquals("a \$1 b", replaceTranscriptWord("a Tost b", "Tost", "\$1"))
        assertEquals("a \$5 b", replaceTranscriptWord("a Tost b", "Tost", "\$5"))
        assertEquals("a \\ b", replaceTranscriptWord("a Tost b", "Tost", "\\"))
        assertEquals("a \\d \${'$'}{x} b", replaceTranscriptWord("a Tost b", "Tost", "\\d \${'$'}{x}"))
        assertEquals("0.00000\ta \$1 b\nTost", replaceTranscriptWord("a Tost b\nTost", "Tost", "\$1", 0))
    }

    @Test
    fun theCorrectionHitsOnlyTheTappedLine() {
        val transcript = "0.1000\tTost eins\n\n0.5000\tzwei Tost\n0.9000\tTost drei"
        // Lines (blank skipped): 0 = eins, 1 = zwei, 2 = drei.
        assertEquals("0.1000\tTost eins\n\n0.50000\tzwei Test\n0.9000\tTost drei", replaceTranscriptWord(transcript, "Tost", "Test", 1))
        assertEquals("0.1000\tTost eins\n\n0.5000\tzwei Tost\n0.90000\tTest drei", replaceTranscriptWord(transcript, "Tost", "Test", 2))
        // A duplicate line: the tapped copy changes, not the first.
        assertEquals("Tost\n1.00000\tTest", replaceTranscriptWord("Tost\nTost", "Tost", "Test", 1))
        // The word is not on that line: nothing changes.
        assertEquals(transcript, replaceTranscriptWord(transcript, "Tost", "Test", 5))
        assertEquals(transcript, replaceTranscriptWord(transcript, "zwei", "x", 0))
    }
}
