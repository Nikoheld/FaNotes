package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun payload(json: String) = parseJson(json) as JsonValue.Obj
private fun dot(x: Double, y: Double) = InkStroke(listOf(StrokePoint(x, y, 0.0, 0.5, 0.0, 0.0, "pen")), 3.5, true, "#202333")
private fun doc(width: Double, height: Double, vararg strokes: InkStroke) = InkDocument("PDF", "blank", width, height, strokes.toList(), "", "")

class PdfInkFrameTest {
    private val a4 = PdfRenderedPage(595.0, 842.0)
    private val letter = PdfRenderedPage(612.0, 792.0)
    /** PdfRenderer reports a page turned by 90 degrees with its sides swapped. */
    private val turned = PdfRenderedPage(842.0, 595.0, 90)

    @Test
    fun theFrameIsDecidedAsOnTheDesktop() {
        assertEquals(PdfInkFrame.LEGACY, resolvePdfInkFrame(payload("""{"pdfFrame":1}""")))
        assertEquals(PdfInkFrame.PAGE, resolvePdfInkFrame(payload("""{"pdfFrame":2,"ink":{"strokes":[{"points":[{"x":0,"y":0}]}]}}""")))
        assertEquals(PdfInkFrame.PAGE, resolvePdfInkFrame(payload("""{"ink":null}""")))
        assertEquals(PdfInkFrame.LEGACY, resolvePdfInkFrame(payload("""{"ink":{"strokes":[{"points":[{"x":0,"y":0}]}]}}""")))
        assertEquals(PdfInkFrame.LEGACY, resolvePdfInkFrame(payload("""{"textFields":[{"id":"a","text":"hi"}]}""")))
        assertEquals(PdfInkFrame.PAGE, resolvePdfInkFrame(payload("""{"textFields":[{"id":"a","text":"  "}]}""")))
        assertEquals(PdfInkFrame.LEGACY, resolvePdfInkFrame(payload("""{"annotations":[{"kind":"stamp"}]}""")))
        assertEquals(PdfInkFrame.PAGE, resolvePdfInkFrame(payload("""{"annotations":[{"kind":"terms","list":[]}]}""")))
        assertEquals(PdfInkFrame.LEGACY, resolvePdfInkFrame(payload("""{}"""), sidePagesExist = true))
        assertEquals(PdfInkFrame.PAGE, resolvePdfInkFrame(null))
    }

    @Test
    fun theMarkerIsRecordedOnlyForTurnedPdfsWithoutOne() {
        assertNull(pdfFrameMarkerToRecord(payload("""{"ink":null}"""), pdfHasOwnTurn = false))
        assertNull(pdfFrameMarkerToRecord(payload("""{"pdfFrame":2}"""), pdfHasOwnTurn = true))
        assertEquals(2, pdfFrameMarkerToRecord(payload("""{"ink":null}"""), pdfHasOwnTurn = true))
        assertEquals(1, pdfFrameMarkerToRecord(payload("""{"ink":{"strokes":[{"famdPts":"abc"}]}}"""), pdfHasOwnTurn = true))
    }

    @Test
    fun theLegacyFrameShowsATurnedPageWithoutItsRotate() {
        assertEquals(listOf(842.0 / 595.0, 842.0 / 595.0), pdfFrameAspects(listOf(turned, a4), PdfInkFrame.LEGACY))
        assertEquals(listOf(595.0 / 842.0, 842.0 / 595.0), pdfFrameAspects(listOf(turned, a4), PdfInkFrame.PAGE))
        assertEquals(270, pdfFrameBitmapTurn(turned, PdfInkFrame.LEGACY))
        assertEquals(0, pdfFrameBitmapTurn(turned, PdfInkFrame.PAGE))
        assertEquals(0, pdfFrameBitmapTurn(a4, PdfInkFrame.LEGACY))
        assertEquals(180, pdfFrameBitmapTurn(PdfRenderedPage(595.0, 842.0, 180), PdfInkFrame.LEGACY))
    }

    @Test
    fun aBlankPdfNoteGetsTheDesktopSheet() {
        val aspects = listOf(842.0 / 595.0, 792.0 / 612.0)
        val (width, height) = canonicalPdfInkSheet(aspects)
        assertEquals(ANDROID_PDF_SHEET_WIDTH, width)
        assertEquals(18.0 + 820.0 * (842.0 / 595.0 + 792.0 / 612.0) + 16.0 + 36.0, height, 1e-9)
        // Every reader guesses the same column back, and the column is centred.
        assertEquals(DESKTOP_PDF_COLUMN_DEFAULT, desktopPdfColumnWidth(width, height, aspects), 1e-9)
        assertEquals((1114.0 - 820.0) / 2 + 1, desktopPdfInkPages(width, height, aspects)[0].left, 1e-9)
    }

    @Test
    fun aPinnedLayoutWinsOverTheGuess() {
        val aspects = listOf(1.4, 1.4)
        val pin = readPdfInkLayoutPin(parseJson("""{"column":700,"top":18,"gap":16,"border":1}"""))
        assertNotNull(pin)
        // Write room below the pages: the guess falls back to 820, the pin keeps 700.
        val height = 18.0 + 700 * 2.8 + 16 + 36 + 432
        assertEquals(DESKTOP_PDF_COLUMN_DEFAULT, desktopPdfColumnWidth(1200.0, height, aspects), 1e-9)
        val pages = desktopPdfInkPages(1200.0, height, aspects, pin)
        assertEquals(251.0, pages[0].left, 1e-9)
        assertEquals(698.0, pages[0].width, 1e-9)
        assertEquals(18.0 + 700 * 1.4 + 16 + 1, pages[1].top, 1e-9)
        assertNull(readPdfInkLayoutPin(parseJson("""{"column":"wide"}""")))
        assertNull(readPdfInkLayoutPin(parseJson("""{"column":800,"gap":-4}""")))
        assertNull(readPdfInkLayoutPin(parseJson("""{"column":5}""")))
    }

    @Test
    fun theOldTabletSheetIsRecognisedAndNothingElse() {
        val pages = listOf(a4, a4, letter)
        val rendered = pages.map { it.renderedAspect() }
        val stack = pdfStackHeight(layoutPdfStack(900.0, rendered))
        assertTrue(isLegacyTabletPdfInk(doc(900.0, stack, dot(0.5, 0.5)), rendered))
        // Its sheet as a Float, the way the old settle stored it, and after a write near the top.
        assertTrue(isLegacyTabletPdfInk(doc(900.0, stack.toFloat().toDouble(), dot(0.5, 0.5)), rendered))
        assertTrue(isLegacyTabletPdfInk(doc(900.0, stack + 288.0, dot(0.5, 0.5)), rendered))
        // No ink, a desktop sheet (54 px padding, whole pixels), another width, a pinned or already moved note.
        assertFalse(isLegacyTabletPdfInk(doc(900.0, stack), rendered))
        assertFalse(isLegacyTabletPdfInk(doc(900.0, kotlin.math.round(desktopPdfSheetHeight(rendered)), dot(0.5, 0.5)), rendered))
        assertFalse(isLegacyTabletPdfInk(doc(900.0, kotlin.math.round(stack + 54.0), dot(0.5, 0.5)), rendered))
        assertFalse(isLegacyTabletPdfInk(doc(1114.0, stack, dot(0.5, 0.5)), rendered))
        val moved = moveLegacyTabletPdfInk(doc(900.0, stack, dot(0.5, 0.5)), pages, PdfInkFrame.LEGACY, "2026-12-01T00:00:00Z")
        assertFalse(isLegacyTabletPdfInk(moved, rendered))
        assertFalse(isLegacyTabletPdfInk(moved.copy(sourceWidth = 900.0, sourceHeight = stack), rendered))
        // A sheet the tablet grew at the bottom is a multiple of 144, which the desktop writes too: not guessed.
        assertFalse(isLegacyTabletPdfInk(doc(900.0, 144.0 * 30, dot(0.5, 0.5)), rendered))
    }

    @Test
    fun movingOldTabletInkKeepsEverySpotOnItsPage() {
        val pages = List(45) { if (it == 1) letter else a4 }
        val rendered = pages.map { it.renderedAspect() }
        val stack = pdfStackHeight(layoutPdfStack(900.0, rendered.take(40)))
        val old = legacyTabletPdfInkPages(stack, rendered)
        val spots = listOf(Triple(0, 0.05, 0.05), Triple(1, 0.5, 0.5), Triple(39, 0.95, 0.9))
        val strokes = spots.map { (page, u, v) -> dot((old[page].left + u * old[page].width) / 900.0, (old[page].top + v * old[page].height) / stack) }
        val before = doc(900.0, stack, *strokes.toTypedArray())
        val moved = moveLegacyTabletPdfInk(before, pages, PdfInkFrame.PAGE, "2026-12-01T00:00:00Z")
        assertEquals(ANDROID_PDF_SHEET_WIDTH, moved.sourceWidth)
        assertEquals(desktopPdfSheetHeight(rendered), moved.sourceHeight, 1e-9)
        val fresh = pdfNoteInkPages(moved, rendered)
        assertEquals(45, fresh.size)
        spots.forEachIndexed { index, (page, u, v) ->
            val point = moved.strokes[index].points[0]
            val box = fresh[page]
            assertEquals(u, (point.x * moved.sourceWidth - box.left) / box.width, 1e-9)
            assertEquals(v, (point.y * moved.sourceHeight - box.top) / box.height, 1e-9)
        }
        assertNotNull(moved.extras.obj(LEGACY_TABLET_MIGRATION_KEY))
        val back = revertLegacyTabletPdfMove(moved, pages)!!
        assertEquals(900.0, back.sourceWidth)
        assertEquals(stack, back.sourceHeight)
        assertNull(back.extras.obj(LEGACY_TABLET_MIGRATION_KEY))
        before.strokes.zip(back.strokes).forEach { (a, b) ->
            assertEquals(a.points[0].x, b.points[0].x, 1e-12)
            assertEquals(a.points[0].y, b.points[0].y, 1e-12)
        }
    }

    @Test
    fun movingIntoTheLegacyFrameTurnsSpotsWithTheirPage() {
        val pages = listOf(turned, a4)
        val rendered = pages.map { it.renderedAspect() }
        val stack = pdfStackHeight(layoutPdfStack(900.0, rendered))
        val old = legacyTabletPdfInkPages(stack, rendered)
        // Written near the top-left of the page as the tablet showed it (turned 90 degrees clockwise).
        val u = 0.1
        val v = 0.2
        val gapY = (old[0].top + old[0].height + 8.0) / stack
        val before = doc(900.0, stack, dot((old[0].left + u * old[0].width) / 900.0, (old[0].top + v * old[0].height) / stack), dot(0.5, gapY), dot(1.1, 0.95))
        val moved = moveLegacyTabletPdfInk(before, pages, PdfInkFrame.LEGACY, "now")
        val fresh = pdfNoteInkPages(moved, pdfFrameAspects(pages, PdfInkFrame.LEGACY))
        val point = moved.strokes[0].points[0]
        // The unturned page: that spot is at (v, 1 - u) of it.
        assertEquals(v, (point.x * moved.sourceWidth - fresh[0].left) / fresh[0].width, 1e-9)
        assertEquals(1 - u, (point.y * moved.sourceHeight - fresh[0].top) / fresh[0].height, 1e-9)
        // The gap point stays in the gap, the point beside the page on the sheet.
        val gap = moved.strokes[1].points[0].y * moved.sourceHeight
        assertTrue(gap > fresh[0].top + fresh[0].height && gap < fresh[1].top)
        val beside = moved.strokes[2].points[0]
        assertTrue(beside.x in 0.0..1.0 && beside.x * moved.sourceWidth > fresh[1].left + fresh[1].width)
        val back = revertLegacyTabletPdfMove(moved, pages)!!
        before.strokes.zip(back.strokes).forEach { (a, b) ->
            assertTrue(abs(a.points[0].x - b.points[0].x) < 1e-12 && abs(a.points[0].y - b.points[0].y) < 1e-12)
        }
    }
    @Test
    fun movingOldTabletInkMovesTheBandEdgesWithThePageAndBack() {
        val pages = listOf(a4, turned, a4)
        val rendered = pages.map { it.renderedAspect() }
        val stack = pdfStackHeight(layoutPdfStack(900.0, rendered))
        val old = legacyTabletPdfInkPages(stack, rendered)
        // A band on page 1 from 20 % to 70 % of the page width, a full-width band on page 3.
        val row = (old[0].top + 0.3 * old[0].height) / stack
        val leftX = (old[0].left + 0.2 * old[0].width) / 900.0
        val rightX = (old[0].left + 0.7 * old[0].width) / 900.0
        val lowRow = (old[2].top + 0.5 * old[2].height) / stack
        val before = withSections(
            doc(900.0, stack, dot(leftX, row), dot(rightX, row)),
            listOf(
                InkSection("a", row, row + 72.0 / stack, left = leftX, width = rightX),
                InkSection("c", lowRow, lowRow + 72.0 / stack),
            ),
        )
        for (frame in listOf(PdfInkFrame.PAGE, PdfInkFrame.LEGACY)) {
            val moved = moveLegacyTabletPdfInk(before, pages, frame, "now")
            assertTrue(moved.sourceWidth != 900.0)
            val fresh = pdfNoteInkPages(moved, pdfFrameAspects(pages, frame))
            val band = sectionsOf(moved).first { it.id == "a" }
            assertEquals(0.2, (band.left * moved.sourceWidth - fresh[0].left) / fresh[0].width, 1e-9)
            assertEquals(0.7, (band.width * moved.sourceWidth - fresh[0].left) / fresh[0].width, 1e-9)
            // The ink at the edges moved with them.
            assertEquals(band.left, moved.strokes[0].points[0].x, 1e-9)
            assertEquals(band.width, moved.strokes[1].points[0].x, 1e-9)
            val full = sectionsOf(moved).first { it.id == "c" }
            assertEquals(0.0, full.left)
            assertEquals(1.0, full.width)
            val back = revertLegacyTabletPdfMove(moved, pages)!!
            val restored = sectionsOf(back).first { it.id == "a" }
            assertEquals(leftX, restored.left, 1e-9)
            assertEquals(rightX, restored.width, 1e-9)
            assertEquals(1.0, sectionsOf(back).first { it.id == "c" }.width)
        }
    }
}
