package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class PdfMarksWriteSpeedTest {
    @Test
    fun aLongWhitespaceRunInsideTheNoteDoesNotMakeSavingMarksQuadratic() {
        val note = "intro" + " ".repeat(200_000) + "x\ntail   \n\n"
        val started = System.nanoTime()
        val written = writePdfMarks(note, listOf(PdfTextMark("m1", 1, "quote", "highlight", null)))
        val ms = (System.nanoTime() - started) / 1_000_000
        assertTrue(ms < 2_000, "took $ms ms")
        assertTrue(written.startsWith("intro"))
        assertTrue(written.contains("tail\n") || written.contains("tail\n<!--") || written.contains("tail"))
    }

    @Test
    fun trailingWhitespaceIsStillTrimmedBeforeTheBlock() {
        val written = writePdfMarks("body \t\n\n", listOf(PdfTextMark("m1", 1, "q", "highlight", null)))
        assertTrue(written.startsWith("body\n"), written)
        assertEquals(1, written.split("body").size - 1)
    }
}
