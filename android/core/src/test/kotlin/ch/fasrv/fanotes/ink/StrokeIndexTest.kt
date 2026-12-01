package ch.fasrv.fanotes.ink

import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class StrokeIndexTest {
    private fun stroke(vararg xy: Pair<Double, Double>, width: Double = 3.5) =
        InkStroke(xy.map { StrokePoint(it.first, it.second, 0.0, 0.5, 0.0, 0.0, "pen") }, width, true, "#202333")

    private fun randomStrokes(count: Int, seed: Int = 3): List<InkStroke> {
        val random = Random(seed)
        return List(count) {
            val x = random.nextDouble(0.0, 0.95)
            val y = random.nextDouble(0.0, 0.98)
            val points = List(5 + random.nextInt(20)) { i -> StrokePoint(x + i * 0.002, y + random.nextDouble(-0.002, 0.002), 0.0, 0.5, 0.0, 0.0, "pen") }
            InkStroke(points, 1.0 + random.nextDouble(6.0), random.nextBoolean(), "#202333")
        }
    }

    /** What every query must return: a scan of every stroke's padded box, as the callers did before the index. */
    private fun brute(strokes: List<InkStroke>, w: Double, h: Double, l: Double, t: Double, r: Double, b: Double): IntArray =
        strokes.indices.filter { index ->
            val s = strokes[index]
            val box = s.bounds()
            val pad = maxRibbonHalfWidth(s) + 1.0
            box[2] * w + pad >= l && box[0] * w - pad <= r && box[3] * h + pad >= t && box[1] * h - pad <= b
        }.toIntArray()

    @Test
    fun queriesMatchAScanOfEveryStroke() {
        val strokes = randomStrokes(3000)
        val grid = StrokeGrid.build(strokes, 900.0, 12_000.0)
        val random = Random(9)
        repeat(300) {
            val l = random.nextDouble(-50.0, 900.0)
            val t = random.nextDouble(-50.0, 12_000.0)
            val r = l + random.nextDouble(0.0, 600.0)
            val b = t + random.nextDouble(0.0, 900.0)
            assertContentEquals(brute(strokes, 900.0, 12_000.0, l, t, r, b), grid.query(l, t, r, b))
        }
    }

    @Test
    fun aStrokeWithAnUnknownPositionIsAlwaysACandidate() {
        val broken = stroke(Double.NaN to Double.NaN)
        val partly = stroke(0.1 to 0.1, Double.NaN to 0.5, 0.2 to 0.2)
        val far = stroke(0.9 to 0.9)
        val empty = InkStroke(emptyList(), 3.0, false, "#000000")
        val grid = StrokeGrid.build(listOf(broken, partly, far, empty), 1000.0, 1000.0)
        // Any non-finite coordinate: returned everywhere, the caller's own test decides. No points: never.
        assertContentEquals(intArrayOf(0, 1), grid.query(90.0, 90.0, 110.0, 110.0))
        assertContentEquals(intArrayOf(0, 1, 2), grid.query(880.0, 880.0, 920.0, 920.0))
        assertTrue(grid.box(0)[0].isNaN())
    }

    @Test
    fun aHugePageGetsLargerCellsAndStillFindsEverything() {
        val strokes = randomStrokes(500)
        val grid = StrokeGrid.build(strokes, 900.0, 1273.0 * 2000)
        assertContentEquals(strokes.indices.toList().toIntArray(), grid.query(-1e9, -1e9, 1e9, 1e9))
    }

    @Test
    fun deltaOfAnAppendedStrokeIsAppendOnly() {
        val a = stroke(0.1 to 0.1)
        val b = stroke(0.2 to 0.2)
        val c = stroke(0.3 to 0.3)
        val delta = inkDelta(listOf(a, b), listOf(a, b, c))
        assertTrue(delta.appendedOnly)
        assertEquals(listOf(c), delta.added)
        assertTrue(delta.removed.isEmpty())
        val middle = inkDelta(listOf(a, c), listOf(a, b, c))
        assertFalse(middle.appendedOnly)
        assertEquals(listOf(b), middle.added)
        val dropped = inkDelta(listOf(a, b, c), listOf(a, c))
        assertEquals(listOf(b), dropped.removed)
        assertFalse(dropped.appendedOnly)
    }

    @Test
    fun undoAndRedoReportExactlyTheStrokesOfTheStep() {
        val session = InkSession(newInkDocument("T", "dots", "2026-12-01T08:00:00.000Z"))
        repeat(3) { i ->
            session.beginStroke()
            session.addSample(StrokePoint(0.1 + i * 0.1, 0.1, 0.0, 0.5, 0.0, 0.0, "pen"))
            session.addSample(StrokePoint(0.15 + i * 0.1, 0.12, 1.0, 0.5, 0.0, 0.0, "pen"))
            session.endStroke(StrokeStyle(), "2026-12-01T08:00:0$i.000Z")
        }
        val full = session.document.strokes
        assertTrue(session.undo())
        val undone = assertNotNull(session.lastDelta)
        assertEquals(listOf(full[2].key), undone.removed.map { it.key })
        assertTrue(undone.added.isEmpty())
        assertTrue(undone.before === full)
        assertTrue(undone.after === session.document.strokes)
        assertTrue(session.redo())
        val redone = session.lastDelta!!
        assertEquals(listOf(full[2].key), redone.added.map { it.key })
        assertTrue(redone.appendedOnly)
        assertTrue(redone.after === session.document.strokes)
    }

    @Test
    fun keyStaysThroughAGrowAndChangesWithAnEdit() {
        val session = InkSession(newInkDocument("T", "dots", "2026-12-01T08:00:00.000Z"))
        session.beginStroke()
        session.addSample(StrokePoint(0.5, 0.5, 0.0, 0.5, 0.0, 0.0, "pen"))
        session.addSample(StrokePoint(0.52, 0.5, 1.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(), "2026-12-01T08:00:00.000Z")
        val first = session.document.strokes[0]
        // A sample below the page grows it; the first stroke is read through the grow with its key kept.
        session.beginStroke()
        session.addSample(StrokePoint(0.5, 0.999, 0.0, 0.5, 0.0, 0.0, "pen"))
        session.addSample(StrokePoint(0.5, 1.0, 1.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(), "2026-12-01T08:00:01.000Z")
        assertEquals(first.key, session.document.strokes[0].key)
        assertFalse(first.key == first.copy(color = "#ff0000").key)
    }
}
