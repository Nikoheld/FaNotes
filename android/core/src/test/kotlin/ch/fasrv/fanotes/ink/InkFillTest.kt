package ch.fasrv.fanotes.ink

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Port of every assertion of `fanotes/scripts/check-ink-fill.mjs`. */
class InkFillTest {
    private val w = 120
    private val h = 100
    private fun blank() = ByteArray(w * h)

    private fun ring(mask: ByteArray, cx: Double, cy: Double, r: Double, width: Double = 2.0, gapFrom: Double? = null, gapTo: Double? = null) {
        for (y in 0 until h) for (x in 0 until w) {
            val d = hypot(x + .5 - cx, y + .5 - cy)
            if (abs(d - r) > width / 2) continue
            val angle = atan2(y + .5 - cy, x + .5 - cx)
            if (gapFrom != null && gapTo != null && angle >= gapFrom && angle <= gapTo) continue
            mask[y * w + x] = 1
        }
    }

    private fun evenOddArea(points: List<FillPoint>): Int {
        var count = 0
        for (y in 0 until h) for (x in 0 until w) if (InkFill.pointInFill(points, x + .5, y + .5)) count += 1
        return count
    }

    private fun fill(mask: ByteArray, x: Double, y: Double, options: FillOptions = FillOptions()) =
        InkFill.findEnclosedFill(mask, w, h, x, y, options)

    private fun filled(result: FillResult) = result as FillResult.Filled

    @Test
    fun closedCircleFillsAboutPiRSquaredInsideTheInk() {
        val circle = blank()
        ring(circle, 60.0, 50.0, 30.0)
        val result = filled(fill(circle, 60.0, 50.0))
        val area = evenOddArea(result.points)
        assertTrue(area > PI * 28 * 28 && area < PI * 31.2 * 31.2, "circle area $area")
        assertTrue(result.bounds.x0 >= 28 && result.bounds.x1 <= 92, result.bounds.toString())
        assertFalse(InkFill.pointInFill(result.points, 60.0 + 33, 50.0))
    }

    @Test
    fun outsideOnInkAndOutOfRaster() {
        val circle = blank()
        ring(circle, 60.0, 50.0, 30.0)
        assertTrue(fill(circle, 5.0, 5.0) is FillResult.Open)
        assertTrue(fill(circle, 90.0, 50.0) is FillResult.OnInk)
        assertTrue(fill(circle, -1.0, 50.0) is FillResult.Outside)
    }

    @Test
    fun smallGapClosesAndWideGapStaysOpen() {
        val gap = blank()
        ring(gap, 60.0, 50.0, 30.0, 2.0, -0.07, 0.07)
        assertTrue(fill(gap, 60.0, 50.0) is FillResult.Filled)
        val wide = blank()
        ring(wide, 60.0, 50.0, 30.0, 2.0, -0.5, 0.5)
        assertTrue(fill(wide, 60.0, 50.0) is FillResult.Open)
    }

    @Test
    fun innerRingStaysAHole() {
        val donut = blank()
        ring(donut, 60.0, 50.0, 30.0)
        ring(donut, 60.0, 50.0, 10.0)
        val outer = filled(fill(donut, 60.0, 28.0))
        assertTrue(outer.rings >= 2)
        assertFalse(InkFill.pointInFill(outer.points, 60.5, 50.5), "the inner disc is not filled")
        assertTrue(InkFill.pointInFill(outer.points, 60.5, 30.5))
        val inner = filled(fill(donut, 60.0, 50.0))
        assertTrue(inner.area < outer.area)
    }

    @Test
    fun rectangleSimplifiesToFewPoints() {
        val box = blank()
        for (x in 20 until 100) { box[20 * w + x] = 1; box[80 * w + x] = 1 }
        for (y in 20..80) { box[y * w + 20] = 1; box[y * w + 99] = 1 }
        val result = filled(fill(box, 50.0, 50.0))
        assertTrue(result.points.size <= 20, "box points ${result.points.size}")
    }

    @Test
    fun pointBudgetIsKept() {
        val circle = blank()
        ring(circle, 60.0, 50.0, 30.0)
        val capped = filled(fill(circle, 60.0, 50.0, FillOptions(maxPoints = 40)))
        assertTrue(capped.points.size <= 40, "capped ${capped.points.size}")
    }

    @Test
    fun joinRingsClosesOnTheFirstRingsStart() {
        val joined = InkFill.joinRings(
            listOf(
                listOf(FillPoint(0.0, 0.0), FillPoint(4.0, 0.0), FillPoint(4.0, 4.0)),
                listOf(FillPoint(1.0, 1.0), FillPoint(2.0, 1.0), FillPoint(2.0, 2.0)),
            ),
        )
        assertEquals(FillPoint(0.0, 0.0), joined.last())
        assertEquals(3 + 1 + 3 + 2, joined.size)
    }
}
