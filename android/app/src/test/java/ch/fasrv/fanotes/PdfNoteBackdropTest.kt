package ch.fasrv.fanotes

import ch.fasrv.fanotes.desk.noteTextFieldOrigin
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.ink.preparePdfNoteInk
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The tablet's PDF backdrop (page slices and page frames) against the shared fixture
 * android/core/src/test/resources/ink-frames/golden.json: the same page boxes the desktop, Kanti+ and the web use.
 */
class PdfNoteBackdropTest {
    private val cases: List<JsonValue.Obj> by lazy {
        val root = parseJson(File("../core/src/test/resources/ink-frames/golden.json").readText()) as JsonValue.Obj
        root.array("cases")!!.items.map { it as JsonValue.Obj }
    }

    private fun numbers(value: JsonValue): List<Double> = (value as JsonValue.Arr).items.map { (it as JsonValue.Num).value }

    private fun rendered(case: JsonValue.Obj) = case.array("pages")!!.items.map { item ->
        val (width, height, turn) = numbers(item)
        if (turn.toInt() % 180 != 0) PdfRenderedPage(height, width, turn.toInt()) else PdfRenderedPage(width, height, turn.toInt())
    }

    private fun payload(case: JsonValue.Obj): JsonValue.Obj {
        val payload = JsonValue.Obj()
        case.double("pdfFrame")?.let { payload.put("pdfFrame", jsonNumber(it)) }
        if (case.bool("holdsContent") == true) payload.put("ink", parseJson("""{"strokes":[{"points":[{"x":0.5,"y":0.5}]}]}"""))
        return payload
    }

    private fun document(case: JsonValue.Obj): InkDocument {
        val ink = case.obj("ink")!!
        val points = case.obj("expect")!!.array("points")!!.items.map { item ->
            val point = item as JsonValue.Obj
            InkStroke(listOf(StrokePoint(point.double("x")!!, point.double("y")!!, 0.0, 0.5, 0.0, 0.0, "pen")), 3.5, true, "#202333")
        }
        return parseInkDocument(ink, "golden", "blank", "").copy(strokes = points)
    }

    @Test
    fun everyPdfPageSitsWhereTheDesktopShowsIt() {
        val pdfCases = cases.filter { it.string("kind") == "pdf" }
        assertTrue(pdfCases.size >= 8)
        for (case in pdfCases) {
            val id = case.string("id")
            val setup = preparePdfNoteInk(document(case), payload(case), rendered(case), sidePagesExist = false, now = "2026-12-01T00:00:00Z")
            // Slices hold Float sheet px: a 60-page sheet is ~1/256 px coarse, far below a screen pixel.
            val frames = pdfPageFrames(placePdfSlices(emptyList(), setup.pages))
            val expect = case.obj("expect")!!
            assertEquals("pages of $id", rendered(case).size, frames.size)
            if (expect.string("layout") == "legacy-tablet") {
                // The old tablet frame is moved once into the desktop frame: each point keeps its page spot.
                assertTrue("moved $id", setup.moved)
            } else {
                assertTrue("not moved $id", !setup.moved)
                expect.array("boxes")!!.items.forEachIndexed { index, item ->
                    val box = item as JsonValue.Obj
                    assertEquals("left $id/$index", box.double("left")!!, frames[index].left, 0.01)
                    assertEquals("top $id/$index", box.double("top")!!, frames[index].top, 0.01)
                    assertEquals("width $id/$index", box.double("width")!!, frames[index].width, 0.01)
                    assertEquals("height $id/$index", box.double("height")!!, frames[index].height, 0.01)
                }
            }
            val ink = setup.document
            expect.array("points")!!.items.forEachIndexed { index, item ->
                val point = item as JsonValue.Obj
                val at = ink.strokes[index].points[0]
                val frame = frames[point.double("page")!!.toInt()]
                assertEquals("u in $id", point.double("u")!!, (at.x * ink.sourceWidth - frame.left) / frame.width, 1e-4)
                assertEquals("v in $id", point.double("v")!!, (at.y * ink.sourceHeight - frame.top) / frame.height, 1e-4)
            }
        }
    }

    @Test
    fun aTextBoxOnAPdfPageFollowsTheCentredColumn() {
        val case = cases.first { it.string("id") == "textbox-pdf-page" }
        val pdf = cases.first { it.string("id") == "pdf-1-page" }
        val setup = preparePdfNoteInk(document(pdf), payload(pdf), rendered(pdf), false, "now")
        val frames = pdfPageFrames(placePdfSlices(emptyList(), setup.pages))
        val field = parseNoteTextFields(JsonValue.Arr(mutableListOf(case.obj("field")!!))).single()
        val (x, y) = noteTextFieldOrigin(field, frames, setup.document.sourceWidth, setup.document.sourceHeight)
        assertEquals(case.obj("expect")!!.double("xPx")!!, x * setup.document.sourceWidth, 1e-3)
        assertEquals(case.obj("expect")!!.double("yPx")!!, y * setup.document.sourceHeight, 1e-3)
    }
}
