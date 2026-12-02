package ch.fasrv.fanotes.ink

import kotlin.math.hypot

/**
 * Whether the point ([x], [y]) (0-1 page space) lies within [radiusPx] screen px of [stroke], measured along its line
 * segments, with [pxPerUnitX] and [pxPerUnitY] screen px per page unit on each axis. A radius in screen px does not change
 * with the zoom or the page's aspect ratio, and a sparse stroke has no gaps between its samples.
 */
fun strokeNearPoint(stroke: InkStroke, x: Double, y: Double, pxPerUnitX: Double, pxPerUnitY: Double, radiusPx: Double): Boolean {
    val count = stroke.pointCount
    if (count == 0) return false
    val px = x * pxPerUnitX
    val py = y * pxPerUnitY
    var previousX = stroke.x(0) * pxPerUnitX
    var previousY = stroke.y(0) * pxPerUnitY
    if (hypot(previousX - px, previousY - py) <= radiusPx) return true
    for (index in 1 until count) {
        val currentX = stroke.x(index) * pxPerUnitX
        val currentY = stroke.y(index) * pxPerUnitY
        val dx = currentX - previousX
        val dy = currentY - previousY
        val lengthSquared = dx * dx + dy * dy
        val t = if (lengthSquared == 0.0) 0.0 else (((px - previousX) * dx + (py - previousY) * dy) / lengthSquared).coerceIn(0.0, 1.0)
        if (hypot(previousX + t * dx - px, previousY + t * dy - py) <= radiusPx) return true
        previousX = currentX
        previousY = currentY
    }
    return false
}
