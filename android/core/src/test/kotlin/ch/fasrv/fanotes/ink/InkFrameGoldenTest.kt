package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.desk.PageFrame
import ch.fasrv.fanotes.desk.noteTextFieldOrigin
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.parseJson
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** One reading of `golden.json` (the fixture the web and desktop tests load too). */
object InkFrameGolden {
    val cases: List<JsonValue.Obj> by lazy {
        val stream = InkFrameGolden::class.java.classLoader!!.getResourceAsStream("ink-frames/golden.json")!!
        val root = parseJson(stream.bufferedReader().readText()) as JsonValue.Obj
        root.array("cases")!!.items.map { it as JsonValue.Obj }
    }

    fun numbers(value: JsonValue?): List<Double> = (value as JsonValue.Arr).items.map { (it as JsonValue.Num).value }

    /** The pages of a case as PdfRenderer would report them: sizes with the page's own /Rotate applied. */
    fun renderedPages(case: JsonValue.Obj): List<PdfRenderedPage> = case.array("pages")!!.items.map { item ->
        val (width, height, turn) = numbers(item)
        if (turn.toInt() % 180 != 0) PdfRenderedPage(height, width, turn.toInt()) else PdfRenderedPage(width, height, turn.toInt())
    }

    fun inkDocument(case: JsonValue.Obj): InkDocument = parseInkDocument(
        (case.obj("ink")!!.deepCopyWith("strokes", jsonArray(strokeOf(case)))),
        "golden", "blank", "",
    )

    private fun strokeOf(case: JsonValue.Obj): JsonValue {
        val points = case.obj("expect")!!.array("points")!!.items.map { point ->
            val obj = point as JsonValue.Obj
            ch.fasrv.fanotes.json.jsonObject("x" to obj["x"], "y" to obj["y"])
        }
        return ch.fasrv.fanotes.json.jsonObject("points" to JsonValue.Arr(points.toMutableList()))
    }

    private fun JsonValue.Obj.deepCopyWith(key: String, value: JsonValue): JsonValue.Obj {
        val copy = JsonValue.Obj(LinkedHashMap(fields))
        copy.put(key, value)
        return copy
    }
}

/**
 * Every client must show PDF ink and text boxes where the fixture says. This is the Android reading: the frame from
 * the payload, the page sizes in that frame, the old tablet frame only for notes it wrote, and the desktop layout.
 */
class InkFrameGoldenTest {
    private fun payloadOf(case: JsonValue.Obj): JsonValue.Obj {
        val payload = JsonValue.Obj()
        case.double("pdfFrame")?.let { payload.put("pdfFrame", ch.fasrv.fanotes.json.jsonNumber(it)) }
        if (case.bool("holdsContent") == true) {
            payload.put("ink", parseJson("""{"strokes":[{"points":[{"x":0.5,"y":0.5}]}]}"""))
        }
        return payload
    }

    @Test
    fun pdfCasesPlaceEveryPointOnItsPage() {
        val cases = InkFrameGolden.cases.filter { it.string("kind") == "pdf" }
        assertTrue(cases.size >= 8)
        for (case in cases) {
            val id = case.string("id")
            val expect = case.obj("expect")!!
            val pages = InkFrameGolden.renderedPages(case)
            val frame = resolvePdfInkFrame(payloadOf(case))
            assertEquals(expect.string("frame"), if (frame == PdfInkFrame.LEGACY) "legacy" else "page", "frame of $id")
            val document = InkFrameGolden.inkDocument(case)
            val legacyTablet = isLegacyTabletPdfInk(document, pages.map { it.renderedAspect() })
            assertEquals(expect.string("layout"), if (legacyTablet) "legacy-tablet" else "desktop", "layout of $id")
            val boxes = if (legacyTablet) {
                legacyTabletPdfInkPages(document.sourceHeight, pages.map { it.renderedAspect() })
            } else {
                pdfNoteInkPages(document, pdfFrameAspects(pages, frame))
            }
            val expected = expect.array("boxes")!!.items.map { it as JsonValue.Obj }
            assertEquals(expected.size, boxes.size, "pages of $id")
            expected.forEachIndexed { index, box ->
                assertEquals(box.double("left")!!, boxes[index].left, 1e-6, "left $id/$index")
                assertEquals(box.double("top")!!, boxes[index].top, 1e-6, "top $id/$index")
                assertEquals(box.double("width")!!, boxes[index].width, 1e-6, "width $id/$index")
                assertEquals(box.double("height")!!, boxes[index].height, 1e-6, "height $id/$index")
            }
            for (point in expect.array("points")!!.items.map { it as JsonValue.Obj }) {
                val px = point.double("x")!! * document.sourceWidth
                val py = point.double("y")!! * document.sourceHeight
                val page = boxes.indexOfLast { it.top <= py + 1e-9 }
                assertEquals(point.double("page")!!.toInt(), page, "page of a point in $id")
                assertEquals(point.double("u")!!, (px - boxes[page].left) / boxes[page].width, 1e-9, "u in $id")
                assertEquals(point.double("v")!!, (py - boxes[page].top) / boxes[page].height, 1e-9, "v in $id")
            }
        }
    }

    @Test
    fun textBoxCasesSitWhereTheDesktopPutsThem() {
        val cases = InkFrameGolden.cases.filter { it.string("kind") == "textbox" }
        assertTrue(cases.size >= 3)
        for (case in cases) {
            val ink = case.obj("ink")!!
            val width = ink.double("sourceWidth")!!
            val height = ink.double("sourceHeight")!!
            val frames = case.array("frames")!!.items.map { item ->
                val obj = item as JsonValue.Obj
                PageFrame(obj.double("page")!!.toInt(), obj.double("top")!!, obj.double("height")!!, obj.double("width")!!, obj.double("left")!!)
            }
            val field = parseNoteTextFields(JsonValue.Arr(mutableListOf(case.obj("field")!!))).single()
            val (x, y) = noteTextFieldOrigin(field, frames, width, height)
            val expect = case.obj("expect")!!
            assertEquals(expect.double("xPx")!!, x * width, 1e-6, "x of ${case.string("id")}")
            assertEquals(expect.double("yPx")!!, y * height, 1e-6, "y of ${case.string("id")}")
        }
    }
}
