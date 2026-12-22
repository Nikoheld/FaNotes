package ch.fasrv.fanotes

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ConversionHistoryTest {
    private fun step(before: String, block: String) = ConversionStep(before, ch.fasrv.fanotes.recognition.appendMarkdownBlock(before, block), block, "", "")

    @Test
    fun takesOutOnlyTheBlock() {
        val step = step("Eins  \n\n\n", "Neu\nZwei Zeilen")
        assertEquals("the very text from before, spaces too", "Eins  \n\n\n", step.without(step.after))
        assertEquals("Eins\n\nDrei\n", step("Eins\n", "Neu").without("Eins\n\nNeu\n\nDrei\n"))
        assertEquals("Eins\n\nDrei\n", step("Eins\n", "Neu").without("Eins\n\nNeu\nDrei\n"))
        assertEquals("moved down by text in front", "Null\n\nEins\n", step("Eins\n", "Neu").without("Null\n\nEins\n\nNeu\n"))
        assertEquals("Eins\n\nNeu\n", step("Eins\n", "Neu").again("Eins\n"))
    }

    @Test
    fun leavesTextItCannotTell() {
        val step = step("Eins\n", "Neu")
        assertNull("changed", step.without("Eins\n\nNeues\n"))
        assertNull("inside a line", step.without("Eins\n\nganz Neu\n"))
        assertNull("twice, and neither where it was", step.without("Neu\n\nEins und mehr\n\nNeu\n"))
    }

    @Test
    fun neverTakesOutTheUsersOwnLine() {
        val step = step("Hallo\n\nEins\n", "Hallo")
        assertNull(step.without("Hallo\n\nEins\n\nHallo Welt\n"))
        assertEquals("Hallo\n\nEins\n\nmehr\n", step.without("Hallo\n\nEins\n\nHallo\n\nmehr\n"))
    }

    @Test
    fun aTextOfAnUnfinishedReplacementGivesWayOnlyWhenItsPlaceIsClear() {
        val found = ConversionPlacement("# A\n\nHallo\n\nEins\n", "Hallo Welt", "Hallo")
        assertEquals("# A\n\nHallo Welt\n\nEins\n", found.after)
        assertEquals(5, found.at)
        assertEquals("two lines like it: neither is touched", "Hallo\n\nEins\n\nHallo\n\nNeu\n", ConversionPlacement("Hallo\n\nEins\n\nHallo\n", "Neu", "Hallo").after)
        assertEquals(listOf(true, false, true), listOf(
            ConversionPlacement("Eins\n", "Hallo", null).unique,
            ConversionPlacement("Hallo\n\nEins\n", "Hallo", null).unique,
            ConversionPlacement("Eins\n\nHallo\n", "Hallo", "Hallo").unique,
        ))
    }
}
