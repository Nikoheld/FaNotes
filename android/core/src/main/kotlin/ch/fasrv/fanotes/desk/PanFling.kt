package ch.fasrv.fanotes.desk

/** Fling bounds of one pan axis in whole px: the same range [clampPanOffset] keeps, widened to include the start. */
data class FlingRange(val min: Int, val max: Int)

/**
 * Range a fling along one axis may travel, matching [clampPanOffset]. The start [offset] is always inside the range, so the
 * scroller never begins outside its bounds. A view too small for the margin gets a zero-width range (no fling on that axis).
 */
fun flingRangeX(offset: Float, viewExtent: Float, pageExtent: Float, margin: Float): FlingRange {
    val start = Math.round(offset)
    val low = margin - pageExtent
    val high = viewExtent - margin
    if (!offset.isFinite() || !low.isFinite() || !high.isFinite() || low > high) return FlingRange(start, start)
    return FlingRange(Math.round(low).coerceAtMost(start), Math.round(high).coerceAtLeast(start))
}

/** Vertical range: free upwards (the page grows downwards), kept [margin] px on screen at the bottom edge of the move. */
fun flingRangeY(offset: Float, viewExtent: Float, margin: Float): FlingRange {
    val start = Math.round(offset)
    val high = viewExtent - margin
    val max = if (high.isFinite()) Math.round(high).coerceAtLeast(start) else start
    return FlingRange(Int.MIN_VALUE / 2, max)
}

/** [velocity] (px/s) as the scroller should get it: zero under [minimum], otherwise capped at [maximum] with its sign. */
fun flingVelocity(velocity: Float, minimum: Float, maximum: Float): Float {
    if (!velocity.isFinite() || kotlin.math.abs(velocity) < minimum) return 0f
    return velocity.coerceIn(-maximum, maximum)
}

/**
 * Whether a lifted contact may start a fling: only a single finger that panned (never a pen, a mouse, a pinch or a
 * contact the system cancelled) and only when it did not draw or hold another tool.
 */
fun mayStartFling(isFinger: Boolean, cancelled: Boolean, peakFingers: Int, toolOwnsContact: Boolean): Boolean =
    isFinger && !cancelled && peakFingers <= 1 && !toolOwnsContact

/** Whether a fling is running; any touch down stops it at once and reports whether it did. */
class FlingGate {
    var active = false
        private set

    fun start() {
        active = true
    }

    /** True when a fling was running (the touch that stopped it must not count as a tap). */
    fun stop(): Boolean {
        val was = active
        active = false
        return was
    }
}
