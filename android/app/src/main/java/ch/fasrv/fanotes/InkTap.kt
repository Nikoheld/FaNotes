package ch.fasrv.fanotes

import ch.fasrv.fanotes.desk.strokeSampleBounds
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StampExtent
import ch.fasrv.fanotes.ink.isFill
import ch.fasrv.fanotes.ink.pointInFillStroke
import kotlin.math.hypot
import kotlin.math.max

/** The box a stroke is drawn in (0-1 of the page): a figure or symbol is one point, drawn in a box around it. */
internal fun drawnInkBox(stroke: InkStroke, width: Double, height: Double): DoubleArray? =
    StampExtent.extent(stroke, width, height) ?: strokeSampleBounds(stroke)

/**
 * The place of the stroke a tap at ([x], [y]) means, or null; the same rule as on the computer (lib/inkTap.ts). The
 * uppermost stroke that lies under the point counts; when none does, the nearest within [beside] screen px. Next to a line
 * on a filled area the line counts, not the area below. [scale]: screen px of one page px, so it is the same at every zoom.
 */
internal fun strokeAtTap(strokes: List<InkStroke>, x: Double, y: Double, width: Double, height: Double, scale: Double, beside: Double): Int? {
    val px = x * width * scale
    val py = y * height * scale
    var near: Int? = null
    var nearGap = Double.POSITIVE_INFINITY
    for (index in strokes.indices.reversed()) {
        val stroke = strokes[index]
        if (stroke.pointCount == 0) continue
        if (stroke.isFill()) {
            if (pointInFillStroke(stroke, width, height, x * width, y * height)) return near ?: index
            continue
        }
        val stamp = StampExtent.extent(stroke, width, height)
        val half = if (stamp == null) stroke.baseWidth / 2 * scale else 0.0
        val box = stamp ?: strokeSampleBounds(stroke) ?: continue
        val outside = hypot(
            max(0.0, max(box[0] * width * scale - px, px - box[2] * width * scale)),
            max(0.0, max(box[1] * height * scale - py, py - box[3] * height * scale)),
        ) - half
        // Only a stroke whose box is near is walked.
        if (outside > beside) continue
        val gap = if (stamp != null) outside else distanceToStroke(stroke, px, py, width * scale, height * scale) - half
        if (gap <= 0.0) return index
        if (gap <= beside && gap < nearGap) {
            near = index
            nearGap = gap
        }
    }
    return near
}

private fun distanceToStroke(stroke: InkStroke, px: Double, py: Double, unitX: Double, unitY: Double): Double {
    var ax = stroke.x(0) * unitX
    var ay = stroke.y(0) * unitY
    var best = hypot(ax - px, ay - py)
    for (index in 1 until stroke.pointCount) {
        val bx = stroke.x(index) * unitX
        val by = stroke.y(index) * unitY
        val dx = bx - ax
        val dy = by - ay
        val length = dx * dx + dy * dy
        val t = if (length == 0.0) 0.0 else (((px - ax) * dx + (py - ay) * dy) / length).coerceIn(0.0, 1.0)
        best = minOf(best, hypot(ax + t * dx - px, ay + t * dy - py))
        ax = bx
        ay = by
    }
    return best
}
