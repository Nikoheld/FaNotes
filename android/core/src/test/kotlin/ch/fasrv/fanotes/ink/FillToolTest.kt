package ch.fasrv.fanotes.ink

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class FillToolTest {
    private fun pt(x: Double, y: Double) = StrokePoint(x, y, 0.0, 0.5, 0.0, 0.0, "pen")
    private fun ink(vararg p: Pair<Double, Double>, brush: String = "fineliner", purpose: String = "handwriting") =
        InkStroke(p.map { pt(it.first, it.second) }, 3.0, false, "#000000", purpose = purpose, brush = brush)
    private fun fillStroke(x0: Double, y0: Double, x1: Double, y1: Double, color: String = "#e81123") =
        InkStroke(listOf(pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1), pt(x0, y0)), 1.0, false, color, purpose = "art", brush = FILL_BRUSH)

    private fun doc(strokes: List<InkStroke>) =
        InkDocument("t", "blank", 1000.0, 1000.0, strokes, "2026-12-03T00:00:00.000Z", "2026-12-03T00:00:00.000Z")

    @Test
    fun windowClampsToTheSheetAndUsesOneDpCells() {
        val win = fillWindow(-50.0, -20.0, 400.0, 300.0, 1000.0, 1000.0, 0.5)!!
        assertEquals(0.0, win.originX)
        assertEquals(0.0, win.originY)
        assertEquals(0.5, win.cell)
        assertEquals(800, win.cols)
        assertEquals(600, win.rows)
        assertEquals(100.0, win.cellX(50.0))
        assertEquals(50.0, win.pageX(100.0))
        assertNull(fillWindow(2000.0, 0.0, 3000.0, 100.0, 1000.0, 1000.0, 1.0))
    }

    @Test
    fun windowGrowsTheCellToStayUnderTheCap() {
        val win = fillWindow(0.0, 0.0, 10000.0, 10000.0, 10000.0, 10000.0, 1.0)!!
        assertTrue(win.cols.toLong() * win.rows <= FILL_MAX_CELLS)
        assertTrue(win.cell > 1.0)
        val small = fillWindow(0.0, 0.0, 100.0, 100.0, 1000.0, 1000.0, 1.0, maxCells = 400)!!
        assertTrue(small.cols * small.rows <= 400)
    }

    @Test
    fun newFillGoesBehindTheLeadingFillsAndUnderInk() {
        val a = fillStroke(0.1, 0.1, 0.3, 0.3)
        val b = fillStroke(0.5, 0.5, 0.7, 0.7)
        val line = ink(0.0 to 0.0, 0.9 to 0.9)
        val c = fillStroke(0.2, 0.6, 0.4, 0.8)
        val out = withFill(listOf(a, b, line), c)
        assertEquals(listOf(a, b, c, line), out)
        assertEquals(0, fillInsertIndex(listOf(line)))
        assertEquals(2, fillInsertIndex(listOf(a, b, line, fillStroke(0.0, 0.0, 0.01, 0.01))))
    }

    @Test
    fun refillOfTheSameAreaReplacesInsteadOfStacking() {
        val old = fillStroke(0.1, 0.1, 0.5, 0.5, "#e81123")
        val other = fillStroke(0.6, 0.6, 0.9, 0.9)
        val line = ink(0.0 to 0.0, 0.9 to 0.9)
        val recolored = fillStroke(0.11, 0.11, 0.5, 0.5, "#10a33a")
        val out = withFill(listOf(old, other, line), recolored)
        assertEquals(3, out.size)
        assertEquals("#10a33a", out[1].color)
        assertTrue(out.none { it === old })
        // A clearly different area stays.
        assertEquals(4, withFill(listOf(old, other, line), fillStroke(0.1, 0.1, 0.3, 0.3)).size)
    }

    @Test
    fun sessionAddsAFillAsOneUndoStepUnderTheInk() {
        val line = ink(0.1 to 0.1, 0.9 to 0.9)
        val session = InkSession(doc(listOf(line)))
        val points = listOf(pt(0.2, 0.2), pt(0.4, 0.2), pt(0.4, 0.4), pt(0.2, 0.2))
        val stroke = session.commitFill(points, StrokeStyle(color = "#ff8c00", purpose = "art"), "now")
        assertNotNull(stroke)
        assertEquals(FILL_BRUSH, session.document.strokes[0].brush)
        assertEquals("art", session.document.strokes[0].purpose)
        assertEquals(1.0, session.document.strokes[0].opacity)
        assertEquals(2, session.document.strokes.size)
        assertTrue(session.undo())
        assertEquals(listOf(line), session.document.strokes)
        assertTrue(session.redo())
        assertEquals(FILL_BRUSH, session.document.strokes[0].brush)
    }

    @Test
    fun eraserRemovesAFillWholeOnlyOnBareFill() {
        val fill = fillStroke(0.2, 0.2, 0.6, 0.6)
        val line = ink(0.2 to 0.4, 0.6 to 0.4)
        val session = InkSession(doc(listOf(fill, line)))
        // Over the ink first: the ink goes, the fill stays.
        assertTrue(session.erase(listOf(pt(0.4, 0.4)), 10.0, "n"))
        // The line is cut in two around the nib; the fill is still whole.
        assertEquals(3, session.document.strokes.size)
        assertEquals(FILL_BRUSH, session.document.strokes[0].brush)
        assertEquals(5, session.document.strokes[0].pointCount)
        // Bare fill: the whole stroke goes, never cut into pieces.
        assertTrue(session.erase(listOf(pt(0.3, 0.5)), 10.0, "n"))
        assertEquals(2, session.document.strokes.size)
        assertTrue(session.document.strokes.none { it.isFill() })
        assertTrue(session.erasedBounds!![2] >= 0.6 * 1000.0)
    }

    @Test
    fun eraserOutsideAFillLeavesItAlone() {
        val fill = fillStroke(0.2, 0.2, 0.6, 0.6)
        val session = InkSession(doc(listOf(fill)))
        // Close to the outline but outside: no hit even though the outline is near.
        assertEquals(false, session.erase(listOf(pt(0.9, 0.9)), 10.0, "n"))
        assertEquals(1, session.document.strokes.size)
    }

    @Test
    fun midpointSnapsToEndsAndCornersButNotFills() {
        val l = ink(0.1 to 0.1, 0.3 to 0.1, 0.3 to 0.3)
        val fill = fillStroke(0.5, 0.5, 0.7, 0.7)
        val strokes = listOf(fill, l)
        val end = midpointSnap(strokes, 1000.0, 1000.0, 103.0, 98.0, 12.0)!!
        assertEquals(100.0, end[0], 1e-9)
        assertEquals(100.0, end[1], 1e-9)
        val corner = midpointSnap(strokes, 1000.0, 1000.0, 305.0, 104.0, 12.0)!!
        assertEquals(300.0, corner[0], 1e-9)
        assertEquals(100.0, corner[1], 1e-9)
        assertNull(midpointSnap(strokes, 1000.0, 1000.0, 200.0, 100.0, 12.0), "mid-line is no target")
        assertNull(midpointSnap(strokes, 1000.0, 1000.0, 500.0, 500.0, 12.0), "fill corners are ignored")
    }

    @Test
    fun midpointSnapsToAnEarlierMarkCentre() {
        val arms = midpointMarkArms(400.0, 400.0, 5.0).map {
            ink(it[0] / 1000 to it[1] / 1000, it[2] / 1000 to it[3] / 1000, brush = "fineliner", purpose = "art")
        }
        val c = midpointSnap(arms, 1000.0, 1000.0, 404.0, 403.0, 12.0)!!
        assertEquals(400.0, c[0], 1e-6)
        assertEquals(400.0, c[1], 1e-6)
        assertEquals(listOf(500.0, 150.0), midpointOf(400.0, 100.0, 600.0, 200.0).toList())
    }

    @Test
    fun lassoPicksAFillByTheCentreOfItsBox() {
        val fill = fillStroke(0.2, 0.2, 0.6, 0.6)
        val square = { x0: Double, y0: Double, x1: Double, y1: Double -> listOf(pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)) }
        // The lasso covers only a quarter of the outline points but the box centre (0.4, 0.4).
        assertEquals(setOf(0), lassoHits(listOf(fill), square(0.3, 0.3, 0.5, 0.5)))
        assertEquals(emptySet(), lassoHits(listOf(fill), square(0.0, 0.0, 0.3, 0.3)))
    }

    @Test
    fun scribbleEraseNeverTargetsFills() {
        assertEquals(false, isScribbleErasable(fillStroke(0.1, 0.1, 0.2, 0.2)))
    }

    @Test
    fun oldPenColoursMigrateToTheIntenseOnes() {
        assertEquals("#000000", migratePenColor("#202333"))
        assertEquals("#1a56f0", migratePenColor("#2457D6"))
        assertEquals("#8a2be2", migratePenColor("#7a4dd6"))
        assertEquals("#e81123", migratePenColor("#d23b4a"))
        assertEquals("#ff8c00", migratePenColor("#df7627"))
        assertEquals("#10a33a", migratePenColor("#1f8a4c"))
        assertEquals("#ffb900", migratePenColor("#e2a21b"))
        assertEquals("#123456", migratePenColor("#123456"))
        val memory = decodeToolMemory("v1|writing|w=#2457d6,3,1,fineliner,,solid|r=#202333;#abcdef")
        assertEquals("#1a56f0", memory.writing!!.color)
        assertEquals(listOf("#000000", "#abcdef"), memory.recentColors)
    }
}
