package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PanFlingTest {
    @Test
    fun rangeXMatchesPanClamp() {
        val range = flingRangeX(100f, 1000f, 800f, 64f)
        assertEquals(64 - 800, range.min)
        assertEquals(1000 - 64, range.max)
        assertEquals(range.max.toFloat(), clampPanOffset(5000f, 1000f, 800f, 64f))
    }

    @Test
    fun rangeAlwaysContainsStart() {
        val range = flingRangeX(2000f, 1000f, 800f, 64f)
        assertTrue(range.min <= 2000 && 2000 <= range.max)
    }

    @Test
    fun tinyViewGivesNoRange() {
        val range = flingRangeX(10f, 50f, 20f, 64f)
        assertEquals(10, range.min)
        assertEquals(10, range.max)
        val nan = flingRangeX(Float.NaN, 50f, 20f, 64f)
        assertEquals(nan.min, nan.max)
    }

    @Test
    fun rangeYStopsAtBottomMargin() {
        val range = flingRangeY(10f, 1200f, 64f)
        assertEquals(1136, range.max)
        assertTrue(range.min < -1_000_000)
        assertEquals(1500, flingRangeY(1500f, 1200f, 64f).max)
    }

    @Test
    fun velocityThresholds() {
        assertEquals(0f, flingVelocity(49f, 50f, 8000f))
        assertEquals(-8000f, flingVelocity(-20000f, 50f, 8000f))
        assertEquals(300f, flingVelocity(300f, 50f, 8000f))
        assertEquals(0f, flingVelocity(Float.NaN, 50f, 8000f))
    }

    @Test
    fun onlyASingleFingerFlings() {
        assertTrue(mayStartFling(true, false, 1, false))
        assertFalse(mayStartFling(false, false, 1, false))
        assertFalse(mayStartFling(true, true, 1, false))
        assertFalse(mayStartFling(true, false, 2, false))
        assertFalse(mayStartFling(true, false, 1, true))
    }

    @Test
    fun touchStopsFling() {
        val gate = FlingGate()
        assertFalse(gate.stop())
        gate.start()
        assertTrue(gate.active)
        assertTrue(gate.stop())
        assertFalse(gate.active)
        assertFalse(gate.stop())
    }
}
