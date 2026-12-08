package ch.fasrv.fanotes.desk

import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class NoteOutlineFoldIndexTest {
    /** The fold range as the first version computed it: one full parse and line split per question. */
    private fun oracle(markdown: String, line: Int): HeadingFold? {
        val text = markdown.replace("\r\n", "\n").replace('\r', '\n')
        val headings = parseNoteOutline(text)
        val current = headings.find { it.line == line } ?: return null
        val lineStart = revealLineStart(text, current.line)
        val lineEnd = lineStart + text.substring(lineStart).substringBefore('\n').length
        val bodyStart = if (lineEnd < text.length && text[lineEnd] == '\n') lineEnd + 1 else lineEnd
        val next = headings.firstOrNull { it.line > current.line && it.level <= current.level }
        var end = if (next == null) text.length else revealLineStart(text, next.line)
        if (end > bodyStart && text[end - 1] == '\n') end -= 1
        if (bodyStart >= end) return null
        return HeadingFold(bodyStart, end)
    }

    private fun randomNote(random: Random): String = buildString {
        repeat(random.nextInt(1, 40)) {
            when (random.nextInt(5)) {
                0 -> append("#".repeat(random.nextInt(1, 5))).append(" Titel ").append(it)
                1 -> append("```")
                2 -> append("")
                else -> append("Text ").append(it)
            }
            if (random.nextInt(10) > 0 || it < 39) append('\n')
        }
    }

    @Test
    fun theIndexedRangesEqualTheFullParseOnRandomNotes() {
        val random = Random(7)
        repeat(300) {
            val note = randomNote(random)
            val lines = note.split('\n').size
            for (line in 1..lines + 1) assertEquals(oracle(note, line), headingFoldRange(note, line), "line $line of\n$note")
        }
    }

    @Test
    fun foldingManyHeadingsOfALongNoteStaysFast() {
        val note = buildString { repeat(1500) { append("## Abschnitt $it\n").append("Zeile mit etwas Text.\n".repeat(12)) } }
        val folded = (0 until 1500).map { it * 13 + 1 }.toSet()
        val started = System.nanoTime()
        val visible = markdownWithFolds(note, folded)
        val offset = sourceOffsetForVisible(note, folded, visible.length / 2)
        val millis = (System.nanoTime() - started) / 1_000_000
        assertTrue(visible.length < note.length / 5)
        assertTrue(offset in 0..note.length)
        assertTrue(millis < 2_000, "took $millis ms")
    }
}
