package ch.fasrv.fanotes.ink

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SelectionHitTest {
    private fun line(vararg xy: Pair<Double, Double>) = InkStroke(
        points = xy.map { (x, y) -> StrokePoint(x, y, 0.0, 0.5, 0.0, 0.0, "pen") },
        baseWidth = 3.0,
        pressureEnabled = false,
        color = "#000000",
    )

    @Test
    fun theHitRadiusIsInScreenPixelsAndFollowsTheSegments() {
        // Two samples far apart: the middle of the line is a hit, a point well off it is not (A-67).
        val stroke = line(0.1 to 0.5, 0.9 to 0.5)
        assertTrue(strokeNearPoint(stroke, 0.5, 0.5, 1000.0, 1000.0, 24.0))
        assertTrue(strokeNearPoint(stroke, 0.5, 0.52, 1000.0, 1000.0, 24.0))
        assertFalse(strokeNearPoint(stroke, 0.5, 0.6, 1000.0, 1000.0, 24.0))
        // Zoomed out the same 24 px reach is more page.
        assertTrue(strokeNearPoint(stroke, 0.5, 0.6, 100.0, 100.0, 24.0))
        // A tall page: the same normalised offset is far more pixels on y.
        assertFalse(strokeNearPoint(stroke, 0.5, 0.52, 1000.0, 3000.0, 24.0))
    }
}
