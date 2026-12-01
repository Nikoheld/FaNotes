package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A synthetic PDF whose pages report their sizes as PdfRenderer does: with their own /Rotate applied. */
private class TurnedSource(override val aspects: List<Float>, override val turns: List<Int>) : PdfPageSource {
    override val id = "turned"
    override suspend fun render(index: Int, widthPx: Int, words: List<String>, mark: Int): PdfPageRender {
        val height = (widthPx * aspects[index]).toInt().coerceAtLeast(1)
        val bitmap = Bitmap.createBitmap(widthPx, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        // A dark mark in the top-left corner of the page as PdfRenderer draws it.
        canvas.drawRect(0f, 0f, widthPx * 0.1f, height * 0.1f, Paint().apply { color = Color.BLACK })
        return PdfPageRender(bitmap)
    }
}

/** Kanti+ shows a PDF note's pages in the frame its ink was written in (desktop `pdfFrame`), and the ink on them. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PdfReaderFrameTest {
    private val turnedA4 = TurnedSource(listOf(595f / 842f, 842f / 595f), listOf(90, 0))
    private val ink = parseInkDocument(parseJson("""{"sourceWidth":1114,"sourceHeight":1800,"strokes":[{"points":[{"x":0.5,"y":0.2}]}]}""") as JsonValue.Obj, "t", "blank", "")

    @Test
    fun theLegacyFrameShowsTheTurnedPageWithoutItsRotate() {
        val layout = pdfReaderLayout(turnedA4, ink, parseJson("""{"pdfFrame":1}""") as JsonValue.Obj)
        assertEquals(842f / 595f, layout.aspects[0], 1e-5f)
        assertEquals(270, layout.turns[0])
        assertEquals(0, layout.turns[1])
        // Without a marker a note with ink is legacy, as on the desktop.
        assertEquals(270, pdfReaderLayout(turnedA4, ink, parseJson("""{"ink":{"strokes":[{"points":[{"x":0,"y":0}]}]}}""") as JsonValue.Obj).turns[0])
    }

    @Test
    fun thePageFrameShowsItAsItPrints() {
        val layout = pdfReaderLayout(turnedA4, ink, parseJson("""{"pdfFrame":2}""") as JsonValue.Obj)
        assertEquals(595f / 842f, layout.aspects[0], 1e-5f)
        assertEquals(listOf(0, 0), layout.turns)
        assertNull(pdfReaderLayout(turnedA4, null, null).inkPages)
    }

    @Test
    fun aTurnedRenderHasTheFrameShapeAndTurnsTheContent() = runBlocking {
        val rendered = turnedA4.renderTurned(0, 400, emptyList(), 0, 270)
        // Shown with FillBounds in a 400 px slot: a pixel of rounding either way does not move anything.
        assertTrue(kotlin.math.abs(rendered.bitmap.width - 400) <= 1)
        assertTrue(kotlin.math.abs(rendered.bitmap.height - 400 * 842f / 595f) <= 2f)
        // The top-left corner of the drawn page is the bottom-left corner after a 270 degree turn.
        assertEquals(Color.BLACK, rendered.bitmap.getPixel(2, rendered.bitmap.height - 3))
        assertEquals(Color.WHITE, rendered.bitmap.getPixel(2, 2))
    }

    @Test
    fun everyFixtureCasePlacesTheInkWhereTheDesktopShowsIt() {
        val root = parseJson(File("../core/src/test/resources/ink-frames/golden.json").readText()) as JsonValue.Obj
        val cases = root.array("cases")!!.items.map { it as JsonValue.Obj }.filter { it.string("kind") == "pdf" }
        assertTrue(cases.size >= 8)
        for (case in cases) {
            val pages = case.array("pages")!!.items.map { item -> (item as JsonValue.Arr).items.map { (it as JsonValue.Num).value } }
            val source = TurnedSource(
                pages.map { (w, h, turn) -> (if (turn.toInt() % 180 != 0) w / h else h / w).toFloat() },
                pages.map { it[2].toInt() },
            )
            val payload = JsonValue.Obj()
            case.double("pdfFrame")?.let { payload.put("pdfFrame", jsonNumber(it)) }
            if (case.bool("holdsContent") == true) payload.put("ink", parseJson("""{"strokes":[{"points":[{"x":0.5,"y":0.5}]}]}"""))
            val strokes = case.obj("expect")!!.array("points")!!.items.map { item ->
                val point = item as JsonValue.Obj
                InkStroke(listOf(StrokePoint(point.double("x")!!, point.double("y")!!, 0.0, 0.5, 0.0, 0.0, "pen")), 3.5, true, "#202333")
            }
            val document = parseInkDocument(case.obj("ink")!!, "golden", "blank", "").copy(strokes = strokes)
            val boxes = pdfReaderLayout(source, document, payload).inkPages!!
            val expected = case.obj("expect")!!.array("boxes")!!.items.map { it as JsonValue.Obj }
            expected.forEachIndexed { index, box ->
                // Float page sizes: a little slack.
                assertEquals("left ${case.string("id")}/$index", box.double("left")!!, boxes[index].left, 0.05)
                assertEquals("top ${case.string("id")}/$index", box.double("top")!!, boxes[index].top, 0.05)
                assertEquals("width ${case.string("id")}/$index", box.double("width")!!, boxes[index].width, 0.05)
                assertEquals("height ${case.string("id")}/$index", box.double("height")!!, boxes[index].height, 0.05)
            }
        }
    }
}
