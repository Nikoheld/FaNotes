package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotSame
import kotlin.test.assertSame
import kotlin.test.assertTrue

class SyntaxCacheTest {
    private fun note(blocks: Int) = buildString {
        repeat(blocks) { index ->
            append("# Titel $index\n\nEin **fetter** Satz mit `code` und [Link](https://x.y).\n<!-- Kommentar $index -->\n\n")
            append("```kotlin\nval x = 1 // **kein** Stil\n```\n\n")
        }
    }

    @Test
    fun theTablesAreBuiltOncePerTextVersion() {
        val text = note(50)
        val first = textTables(text)
        assertSame(first, textTables(text))
        assertSame(first, textTables(String(text.toCharArray())))
        assertNotSame(first, textTables(text + "x"))
    }

    @Test
    fun caretMovesGiveTheSameMarksAsAFreshBuild() {
        val text = note(5)
        val at = text.indexOf("fetter")
        val warm = sourceSyntaxMarks(text, at, at)
        assertEquals(warm, sourceSyntaxMarks(text, at, at))
        // Another text in between must not leak into the next answer.
        sourceSyntaxMarks("# x", 0, 0)
        assertEquals(warm, sourceSyntaxMarks(text, at, at))
        assertTrue(warm.any { it.style == SourceSyntax.STRONG })
        val inFence = text.indexOf("kein")
        assertTrue(sourceSyntaxMarks(text, inFence, inFence).none { it.style == SourceSyntax.STRONG })
        val comment = text.indexOf("Kommentar")
        assertTrue(sourceSyntaxMarks(text, comment, comment).any { it.style == SourceSyntax.COMMENT })
    }

    @Test
    fun syntaxMotionKeepsItsAnswersAcrossRepeatedWalks() {
        val text = note(5)
        var pos = 0
        val stops = ArrayList<Int>()
        repeat(40) {
            pos = moveByMarkdownSyntax(text, pos, true)
            stops += pos
        }
        var again = 0
        val second = ArrayList<Int>()
        repeat(40) {
            again = moveByMarkdownSyntax(text, again, true)
            second += again
        }
        assertEquals(stops, second)
        assertTrue(stops.last() > 0)
    }

    @Test
    fun aLargeNoteDoesNotRescanOnEveryCaretMove() {
        val text = note(1_500)
        sourceSyntaxMarks(text, 0, 0)
        val started = System.nanoTime()
        var moves = 0
        for (step in 0 until 300) {
            val caret = (step * 997) % text.length
            sourceSyntaxMarks(text, caret, caret)
            moves += 1
        }
        val millis = (System.nanoTime() - started) / 1_000_000
        println("syntax marks: $moves caret moves on ${text.length} chars took $millis ms")
        assertTrue(millis < 3_000, "took $millis ms")
    }
}
