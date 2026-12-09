package ch.fasrv.fanotes.ink

import kotlin.math.hypot
import kotlin.math.max

/**
 * The part of the eraser that runs around [splitStroke]: which samples one call walks, and which strokes
 * it can skip. The intersection maths (where a stroke is cut) stays in [splitStroke].
 *
 * Android delivers an eraser gesture in frames, and every [InkSession.eraseSamples] call only saw the
 * samples of its own frame. The stretch between the last sample of one frame and the first of the next was
 * never tested, so a fast sweep left a dotted trail of ink, and a frame with a single sample was only a
 * disk. [eraserSweep] prepends where the previous call ended, so the nib always covers a capsule from
 * where it was. [strokeMayBeTouched] is the cheap reject desktop `toolErase.ts` already has: a stroke whose
 * box cannot reach the swept box is not densified, not copied and not even looked at again.
 */

/** Samples nearer than this (page px) to the previous kept one add no coverage; desktop `eraserPath` uses the same. */
const val ERASER_MIN_STEP_PX = 0.4

/** Slack (page px) on the reject, so a stroke exactly at the edge of the reach is never skipped by rounding. */
private const val REJECT_SLACK_PX = 1.0

/** Where the previous call ended, with the page size its coordinates are normalised against. */
class EraserCarry(val point: StrokePoint, val sourceWidth: Double, val sourceHeight: Double)

private fun finite(point: StrokePoint) = !point.x.isNaN() && !point.y.isNaN() && !point.x.isInfinite() && !point.y.isInfinite()

/**
 * The samples one call walks: the [carry] (when the page has not changed size since, otherwise its
 * coordinates mean another spot) followed by [samples], without non-finite points and without samples
 * under [ERASER_MIN_STEP_PX] from the previous kept one. Never empty when [samples] has a finite point.
 */
fun eraserSweep(carry: EraserCarry?, samples: List<StrokePoint>, sourceWidth: Double, sourceHeight: Double): List<StrokePoint> {
    val path = ArrayList<StrokePoint>(samples.size + 1)
    var lastX = Double.NaN
    var lastY = Double.NaN
    fun add(point: StrokePoint) {
        if (!finite(point)) return
        val x = point.x * sourceWidth
        val y = point.y * sourceHeight
        if (path.isNotEmpty() && hypot(x - lastX, y - lastY) < ERASER_MIN_STEP_PX) return
        path += point
        lastX = x
        lastY = y
    }
    if (carry != null && carry.sourceWidth == sourceWidth && carry.sourceHeight == sourceHeight) add(carry.point)
    for (sample in samples) add(sample)
    return path
}

/** The last finite sample of a call, which the next call continues from; null when there is none. */
fun eraserCarryOf(samples: List<StrokePoint>, sourceWidth: Double, sourceHeight: Double): EraserCarry? {
    val last = samples.lastOrNull { finite(it) } ?: return null
    return EraserCarry(last, sourceWidth, sourceHeight)
}

/** Box [left, top, right, bottom] in page px of [path]; null for an empty path. */
fun sweepBounds(path: List<StrokePoint>, sourceWidth: Double, sourceHeight: Double): DoubleArray? {
    if (path.isEmpty()) return null
    var left = Double.POSITIVE_INFINITY
    var top = Double.POSITIVE_INFINITY
    var right = Double.NEGATIVE_INFINITY
    var bottom = Double.NEGATIVE_INFINITY
    for (point in path) {
        val x = point.x * sourceWidth
        val y = point.y * sourceHeight
        if (x < left) left = x
        if (x > right) right = x
        if (y < top) top = y
        if (y > bottom) bottom = y
    }
    return doubleArrayOf(left, top, right, bottom)
}

/**
 * The widest half-width a stroke's ribbon can be drawn with: full pressure on the widest brush. It only pads
 * the reject, so it errs large, and it never drops below the half base width [splitStroke] reaches with.
 */
fun maxRibbonHalfWidth(stroke: InkStroke): Double {
    val pressure = if (stroke.pressureEnabled) 0.4 + 1.5 * 1.12 else 1.0
    return stroke.baseWidth * pressure * max(1.0, brushWidthScale(stroke.brush)) / 2.0
}

/**
 * How far past its samples [stroke] can paint, in page px, as the painters draw it: the widest pass at full
 * pressure, a neon glow, a symbol's or figure's rotated 24×24 box with its line. It errs large: the repaint
 * after an erase and the tile selection rely on it covering every pixel the stroke can leave on a tile.
 */
fun strokePaintReach(stroke: InkStroke): Double {
    if (stroke.symbolId != null || stroke.figurePaths.isNotEmpty()) {
        // Drawn around the first sample in a 24×24 box scaled to baseWidth and rotated: a corner is 12·√2 units out.
        val unit = max(0.0, stroke.baseWidth) / 24.0
        val line = if (stroke.symbolId != null) 1.75 else figureStampStrokeWidth(stroke.baseWidth, stroke.figureLineWidth)
        return unit * (12.0 * Math.sqrt(2.0) + line / 2.0) + PAINT_SLACK_PX
    }
    if (stroke.isFill()) return PAINT_SLACK_PX
    val pressure = if (stroke.pressureEnabled) 0.4 + 1.5 * 1.12 else 1.0
    val factor = max(max(1.0, brushWidthScale(stroke.brush)), brushPasses(stroke.brush).maxOf { it.widthFactor })
    val width = max(0.0, stroke.baseWidth) * pressure * factor
    // Neon strokes once more through a blur of 0.85 × the pass width (at least 4 px), see applyInkEffect.
    val glow = if (stroke.colorEffect == "neon") max(4.0, 0.85 * max(0.0, stroke.baseWidth) * factor) else 0.0
    return width / 2.0 + glow + PAINT_SLACK_PX
}

/** Antialiasing, pencil jitter and spray dot radii: all stay below this past the nib, in page px. */
private const val PAINT_SLACK_PX = 2.0

/**
 * Box [left, top, right, bottom] in page px that [stroke] can paint into ([strokePaintReach] around its samples);
 * null for a stroke without a finite sample.
 */
fun strokePaintBounds(stroke: InkStroke, sourceWidth: Double, sourceHeight: Double): DoubleArray? {
    val count = stroke.pointCount
    if (count == 0) return null
    val box = stroke.bounds()
    var left = box[0]
    var top = box[1]
    var right = box[2]
    var bottom = box[3]
    if (left.isNaN() || top.isNaN() || right.isNaN() || bottom.isNaN()) {
        left = Double.POSITIVE_INFINITY; top = Double.POSITIVE_INFINITY
        right = Double.NEGATIVE_INFINITY; bottom = Double.NEGATIVE_INFINITY
        for (index in 0 until count) {
            val x = stroke.x(index)
            val y = stroke.y(index)
            if (!x.isFinite() || !y.isFinite()) continue
            if (x < left) left = x
            if (x > right) right = x
            if (y < top) top = y
            if (y > bottom) bottom = y
        }
        if (left > right) return null
    }
    val reach = strokePaintReach(stroke)
    return doubleArrayOf(left * sourceWidth - reach, top * sourceHeight - reach, right * sourceWidth + reach, bottom * sourceHeight + reach)
}

/**
 * False when [stroke] cannot come within the eraser's reach of the swept box [sweep] (from [sweepBounds]), so
 * [splitStroke] would leave it alone. True means "look closer", never "it is hit".
 */
fun strokeMayBeTouched(stroke: InkStroke, sweep: DoubleArray, radiusPagePx: Double, sourceWidth: Double, sourceHeight: Double): Boolean {
    val count = stroke.pointCount
    if (count == 0) return false
    val box = stroke.bounds()
    var left = box[0]
    var top = box[1]
    var right = box[2]
    var bottom = box[3]
    if (left.isNaN()) {
        // A coordinate that is no finite number: walk the points. A NaN fails every comparison and never widens the
        // box, like the probe walk it replaces.
        left = Double.POSITIVE_INFINITY; top = Double.POSITIVE_INFINITY
        right = Double.NEGATIVE_INFINITY; bottom = Double.NEGATIVE_INFINITY
        for (index in 0 until count) {
            val x = stroke.x(index)
            val y = stroke.y(index)
            if (x < left) left = x
            if (x > right) right = x
            if (y < top) top = y
            if (y > bottom) bottom = y
        }
    }
    val pad = radiusPagePx + maxRibbonHalfWidth(stroke) + REJECT_SLACK_PX
    return right * sourceWidth >= sweep[0] - pad && left * sourceWidth <= sweep[2] + pad &&
        bottom * sourceHeight >= sweep[1] - pad && top * sourceHeight <= sweep[3] + pad
}

/**
 * The box the ink changed by one call lies in: the swept box grown by the reach, by the widest ribbon that was
 * cut and by one probe step, because [splitStroke] ends a surviving piece at the last probe outside the reach.
 */
fun erasedBox(sweep: DoubleArray, radiusPagePx: Double, widestHalfWidth: Double): DoubleArray {
    val probeStep = max(1.0, radiusPagePx / 3.0)
    val pad = radiusPagePx + probeStep + widestHalfWidth + REJECT_SLACK_PX
    return doubleArrayOf(sweep[0] - pad, sweep[1] - pad, sweep[2] + pad, sweep[3] + pad)
}
