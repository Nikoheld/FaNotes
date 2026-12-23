package ch.fasrv.fanotes

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.PageFrame
import ch.fasrv.fanotes.desk.PdfPageSlice
import ch.fasrv.fanotes.desk.pdfPageSlices
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The text boxes of a note are in its PDF, where they stand on the sheet and drawn as on screen. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = android.app.Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NotePdfTextBoxTest {
    private fun box(id: String, x: Double, y: Double, text: String, page: Int = 1, aspect: Double? = null) =
        NoteTextField(id = id, page = page, x = x, y = y, width = 0.5, text = text, fontSize = 16, aspect = aspect)

    /** Dark pixels of a strip of the sheet printed at half size. */
    private fun dark(boxes: List<SheetTextBox>, from: Double, to: Double): (Int, Int) -> Int {
        val bitmap = Bitmap.createBitmap(500, 700, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        drawSheetTextBoxes(canvas, boxes, 0.5f, from, to)
        return { top, bottom -> (top until bottom).sumOf { y -> (0 until 500).count { x -> Color.luminance(bitmap.getPixel(x, y)) < 0.5f } } }
    }

    @Test
    fun boxesArePrintedWhereTheyStand() {
        val boxes = layoutSheetTextBoxes(
            listOf(box("a", 0.1, 0.5, "Ein Kasten"), box("b", 0.1, 0.1, "  ")),
            emptyList(), 1000.0, 1400.0, 0,
        )
        assertEquals("an empty box is not printed", listOf("a"), boxes.map { it.field.id })
        assertEquals(100f, boxes[0].left, 0.01f)
        assertEquals(700f, boxes[0].top, 0.01f)
        val count = dark(boxes, 0.0, 1400.0)
        assertEquals(0, count(0, 349))
        assertTrue(count(350, 375) > 20)
        assertEquals("on another page of the PDF it is not drawn", 0, dark(boxes, 0.0, 600.0)(0, 700))
    }

    @Test
    fun aBoxIsPlacedFromTheSheetItWasWrittenOn() {
        val placed = layoutSheetTextBoxes(listOf(box("a", 0.1, 0.5, "Kasten", aspect = 1.0)), emptyList(), 1000.0, 4000.0, 0).single()
        assertEquals(500f, placed.top, 0.5f)
    }

    @Test
    fun onAPdfPageTheBoxFollowsItsPage() {
        val frames = listOf(PageFrame(1, 0.0, 1000.0, 1000.0), PageFrame(2, 1020.0, 1000.0, 800.0, 100.0))
        val placed = layoutSheetTextBoxes(listOf(box("a", 0.5, 0.25, "Kasten", page = 2)), frames, 1000.0, 2020.0, 0).single()
        assertEquals(500f, placed.left, 0.01f)
        assertEquals(1270f, placed.top, 0.1f)
        assertEquals(400f, placed.layout.width, 0.1f)
    }

    @Test
    fun aTableIsDrawnAsATable() {
        val table = "| Kraft | Weg |\n| --- | --- |\n| 12 | 3 |"
        val box = layoutSheetTextBoxes(listOf(box("a", 0.0, 0.0, table)), emptyList(), 1000.0, 1400.0, 0).single()
        dark(listOf(box), 0.0, 1400.0)
        val shown = box.layout.text.text as android.text.Spanned
        assertEquals(1, shown.getSpans(0, shown.length, TableBlockSpan::class.java).size)
        assertEquals(NoteTextBoxPainter.Cell(0, 0, 0), box.layout.cellAt(20f, 20f))
    }

    @Test
    fun aBoxHasItsPaperUnderItsWordsAsOnScreen() {
        val boxes = layoutSheetTextBoxes(listOf(box("a", 0.1, 0.5, "Ein Kasten")), emptyList(), 1000.0, 1400.0, 0)
        val bitmap = Bitmap.createBitmap(1000, 1400, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.BLACK)
        drawSheetTextBoxes(canvas, boxes, 1f, 0.0, 1400.0)
        assertEquals("the paper lets a little through, as on screen", 224, Color.red(bitmap.getPixel(590, 720)))
        assertEquals("beside the box", Color.BLACK, bitmap.getPixel(620, 720))
    }

    @Test
    fun aPageOfThePdfEndsBetweenTheLinesOfABox() {
        val slices = pdfPageSlices(1000.0, 4000.0)
        val lines = (1..90).joinToString("\n") { "Zeile $it" }
        val boxes = layoutSheetTextBoxes(listOf(box("a", 0.0, 0.0, lines), box("b", 0.5, 0.0021, lines)), emptyList(), 1000.0, 4000.0, 0)
        /** Pages that begin in the letters of a line of this box. */
        fun cutLines(pages: List<PdfPageSlice>, box: SheetTextBox) = pages.drop(1).count { page ->
            val text = box.layout.text
            (0 until text.lineCount - 1).any {
                val top = box.top + box.layout.padY + text.getLineTop(it)
                page.sourceTop > top + 0.6 && page.sourceTop < top + text.getLineBottom(it) - text.getLineTop(it) - text.spacingAdd - 0.6
            }
        }
        assertTrue("the plain pages cut a line", boxes.any { cutLines(slices, it) > 0 })
        for (box in boxes) assertEquals(0, cutLines(slicesBetweenLines(slices, listOf(box)), box))
        val pages = slicesBetweenLines(slices, boxes)
        assertEquals("nothing is left out", 4000.0, pages.sumOf { it.sourceHeight }, 0.01)
        pages.zipWithNext().forEach { (one, next) -> assertEquals(one.sourceTop + one.sourceHeight, next.sourceTop, 0.001) }
        assertTrue("no page is taller than the paper", pages.all { it.sourceHeight <= slices[0].sourceHeight + 0.001 })
        assertEquals("without a box nothing changes", slices, slicesBetweenLines(slices, emptyList()))
    }
}
