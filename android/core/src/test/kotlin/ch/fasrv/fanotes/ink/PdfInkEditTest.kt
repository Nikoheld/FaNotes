package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.parseJson
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Writing on a PDF note from the phone: a point drawn at page-local (u, v) is stored where every reader (this one,
 * the desktop and the web, through the shared golden fixture) places it at (u, v) again, and nothing that already
 * holds ink or a frame is resized.
 */
class PdfInkEditTest {
    private fun payloadOf(case: JsonValue.Obj): JsonValue.Obj {
        val payload = JsonValue.Obj()
        case.double("pdfFrame")?.let { payload.put("pdfFrame", jsonNumber(it)) }
        if (case.bool("holdsContent") == true) payload.put("ink", parseJson("""{"strokes":[{"points":[{"x":0.5,"y":0.5}]}]}"""))
        return payload
    }

    private fun a4(count: Int) = List(count) { PdfRenderedPage(595.0, 842.0) }

    @Test
    fun everyGoldenPointDrawnOnItsPageIsStoredWhereTheFixtureSaysItIsRead() {
        val cases = InkFrameGolden.cases.filter { it.string("kind") == "pdf" }
        assertTrue(cases.size >= 10)
        for (case in cases) {
            val id = case.string("id")
            val document = InkFrameGolden.inkDocument(case)
            val pages = InkFrameGolden.renderedPages(case)
            val setup = preparePdfInkEdit(document, payloadOf(case), pages)
            val expect = case.obj("expect")!!
            // The sheet of a note with ink never changes.
            assertEquals(document.sourceWidth, setup.document.sourceWidth, "width of $id")
            assertEquals(document.sourceHeight, setup.document.sourceHeight, "height of $id")
            assertEquals(expect.string("layout") == "legacy-tablet", setup.legacyTablet, "layout of $id")
            val boxes = expect.array("boxes")!!.items.map { it as JsonValue.Obj }
            assertEquals(boxes.size, setup.pages.size, "pages of $id")
            boxes.forEachIndexed { index, box ->
                assertEquals(box.double("left")!!, setup.pages[index].left, 1e-6, "left $id/$index")
                assertEquals(box.double("top")!!, setup.pages[index].top, 1e-6, "top $id/$index")
                assertEquals(box.double("width")!!, setup.pages[index].width, 1e-6, "width $id/$index")
                assertEquals(box.double("height")!!, setup.pages[index].height, 1e-6, "height $id/$index")
            }
            for (point in expect.array("points")!!.items.map { it as JsonValue.Obj }) {
                val page = setup.pages[point.double("page")!!.toInt()]
                val (px, py) = page.sheetPoint(point.double("u")!!, point.double("v")!!)
                assertEquals(point.double("x")!!, px / setup.document.sourceWidth, 1e-9, "x in $id")
                assertEquals(point.double("y")!!, py / setup.document.sourceHeight, 1e-9, "y in $id")
            }
            // What the editor records reads back to the same boxes in every reader that prefers ink.pdfLayout.
            if (!setup.legacyTablet) {
                val reread = pdfNoteInkPages(setup.document, pdfFrameAspects(pages, setup.frame))
                assertEquals(setup.pages, reread, "re-read of $id")
            } else {
                assertNull(setup.document.pdfLayoutPin(), "a tablet-frame note must stay recognisable: $id")
            }
        }
    }

    @Test
    fun aStrokeDrawnOnARotatedLegacyPageLandsOnThatPageInTheDesktopFrame() {
        val case = InkFrameGolden.cases.first { it.string("id") == "pdf-rotated-frame-1" }
        val pages = InkFrameGolden.renderedPages(case)
        val setup = preparePdfInkEdit(InkFrameGolden.inkDocument(case), payloadOf(case), pages)
        assertEquals(PdfInkFrame.LEGACY, setup.frame)
        // The turned page is shown without its /Rotate: the bitmap is turned back, the box is portrait.
        assertEquals(270, setup.turns[0])
        assertTrue(setup.pages[0].height > setup.pages[0].width)
        val session = InkSession(setup.document).apply { fixedSheet = true }
        val (x, y) = setup.pages[0].sheetPoint(0.2, 0.7)
        session.beginStroke()
        session.addSample(StrokePoint(x / setup.document.sourceWidth, y / setup.document.sourceHeight, 1.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(), "2026-12-01T08:00:00.000Z")
        val stored = session.document.strokes.last()
        val desktop = desktopPdfInkPages(session.document.sourceWidth, session.document.sourceHeight, pdfFrameAspects(pages, PdfInkFrame.LEGACY), session.document.pdfLayoutPin())
        val (u, v) = desktop[0].localPoint(stored.x(0) * session.document.sourceWidth, stored.y(0) * session.document.sourceHeight)
        assertEquals(0.2, u, 1e-9)
        assertEquals(0.7, v, 1e-9)
        assertEquals(session.document.sourceWidth, setup.document.sourceWidth)
    }

    @Test
    fun aBlankNoteGetsTheCanonicalSheetAndTheDesktopLayout() {
        val document = newInkDocument("Skript", "dots", "2026-12-01T08:00:00.000Z").copy(sourceWidth = 640.0, sourceHeight = 900.0)
        val setup = preparePdfInkEdit(document, JsonValue.Obj(), a4(3))
        assertEquals(ANDROID_PDF_SHEET_WIDTH, setup.document.sourceWidth)
        val expected = 18.0 + 3 * 820.0 * (842.0 / 595.0) + 16.0 * 2 + 36.0
        assertEquals(expected, setup.document.sourceHeight, 1e-9)
        assertEquals("blank", setup.document.paperStyle)
        val layout = setup.document.extras.obj(PDF_INK_LAYOUT_KEY)!!
        assertEquals(820.0, layout.double("column"))
        assertEquals(18.0, layout.double("top"))
        assertEquals(16.0, layout.double("gap"))
        assertEquals(1.0, layout.double("border"))
        assertEquals(147.0 + 1.0, setup.pages[0].left, 1e-9)
        assertEquals(PdfInkFrame.PAGE, setup.frame)
    }

    @Test
    fun aNoteWithALayoutOrInkKeepsItsSheet() {
        val pinned = newInkDocument("Skript", "blank", "").copy(
            sourceWidth = 1200.0, sourceHeight = 5000.0,
            extras = parseJson("""{"pdfLayout":{"column":640,"top":18,"gap":16,"border":1}}""") as JsonValue.Obj,
        )
        val kept = preparePdfInkEdit(pinned, JsonValue.Obj(), a4(2))
        assertEquals(1200.0, kept.document.sourceWidth)
        assertEquals(5000.0, kept.document.sourceHeight)
        assertEquals(640.0 - 2, kept.pages[0].width, 1e-9)

        // Ink and write room below the pages: the column is only a guess, so it is not recorded.
        val stroke = InkStroke(listOf(StrokePoint(0.5, 0.5, 0.0, 0.5, 0.0, 0.0, "pen")), 3.0, false, "#202333")
        val guessed = newInkDocument("Skript", "blank", "").copy(sourceWidth = 1114.0, sourceHeight = 9999.0, strokes = listOf(stroke))
        val setup = preparePdfInkEdit(guessed, JsonValue.Obj(), a4(2))
        assertSameSize(guessed, setup.document)
        assertNull(setup.document.pdfLayoutPin())

        // Ink on an exact desktop sheet: the column the height gives back is recorded, the boxes stay.
        val exact = guessed.copy(sourceHeight = desktopPdfSheetHeight(List(2) { 842.0 / 595.0 }, 700.0))
        val solved = preparePdfInkEdit(exact, JsonValue.Obj(), a4(2))
        assertSameSize(exact, solved.document)
        assertEquals(700.0, solved.document.pdfLayoutPin()?.column)
        assertEquals(desktopPdfInkPages(exact.sourceWidth, exact.sourceHeight, List(2) { 842.0 / 595.0 }), solved.pages)
    }

    private fun assertSameSize(expected: InkDocument, actual: InkDocument) {
        assertEquals(expected.sourceWidth, actual.sourceWidth)
        assertEquals(expected.sourceHeight, actual.sourceHeight)
    }

    @Test
    fun theFrameMarkerIsRecordedAsTheDesktopDecides() {
        val turned = listOf(PdfRenderedPage(842.0, 595.0, 90), PdfRenderedPage(595.0, 842.0))
        assertEquals(2, preparePdfInkEdit(newInkDocument("", "blank", ""), JsonValue.Obj(), turned).markerToRecord)
        assertEquals(1, preparePdfInkEdit(newInkDocument("", "blank", ""), JsonValue.Obj(), turned, sidePagesExist = true).markerToRecord)
        assertNull(preparePdfInkEdit(newInkDocument("", "blank", ""), JsonValue.Obj(), a4(2)).markerToRecord)
    }

    @Test
    fun sixtyPagesTakeInkOnTheLastPageToo() {
        val case = InkFrameGolden.cases.first { it.string("id") == "pdf-60-pages" }
        val setup = preparePdfInkEdit(InkFrameGolden.inkDocument(case), payloadOf(case), InkFrameGolden.renderedPages(case))
        assertEquals(60, setup.pages.size)
        val last = setup.pages[59]
        val (x, y) = last.sheetPoint(0.5, 0.5)
        assertEquals(59, pdfInkPageAt(setup.pages, x, y))
        assertEquals(-1, pdfInkPageAt(setup.pages, x, last.top + last.height + 8))
        assertEquals(-1, pdfInkPageAt(setup.pages, last.left - 4, y))
        assertEquals(0, pdfInkPageAt(setup.pages, setup.pages[0].left + 1, setup.pages[0].top + 1))
        val desktop = desktopPdfInkPages(setup.document.sourceWidth, setup.document.sourceHeight, InkFrameGolden.renderedPages(case).map { it.renderedAspect() })
        val (u, v) = desktop[59].localPoint(x, y)
        assertEquals(0.5, u, 1e-9)
        assertEquals(0.5, v, 1e-9)
    }

    @Test
    fun aStrokeIsClippedToThePageItStartedOn() {
        val page = PdfInkPage(0, 100.0, 200.0, 300.0, 50.0)
        val clip = PdfPageStrokeClip(page)
        assertTrue(clip.add(100.0, 200.0).let { it.start && it.append })
        assertTrue(clip.add(150.0, 250.0).append)
        val out = clip.add(350.0, 250.0)
        assertTrue(out.end)
        assertFalse(out.append)
        assertEquals(250.0, out.edge!!.first, 1e-9)
        assertEquals(250.0, out.edge!!.second, 1e-9)
        val still = clip.add(400.0, 300.0)
        assertFalse(still.append || still.start || still.end)
        val back = clip.add(200.0, 140.0)
        assertTrue(back.start && back.append)
        assertEquals(250.0, back.edge!!.first, 1e-9)
        assertEquals(180.0, back.edge!!.second, 1e-9)
        // A gesture that starts beside the page draws nothing until it reaches the page.
        val beside = PdfPageStrokeClip(page)
        val first = beside.add(10.0, 10.0)
        assertFalse(first.start || first.append)
        val reached = beside.add(60.0, 110.0)
        assertTrue(reached.start)
        assertEquals(55.0, assertNotNull(reached.edge).first, 1e-9)
        assertEquals(100.0, reached.edge!!.second, 1e-9)
    }
}
