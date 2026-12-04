package ch.fasrv.fanotes.ink

import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.ceil
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Pure parts of the fill tool and the midpoint tool (see `docs/INK_FILL_MARKER_SPEC.md`): the raster window,
 * where a new fill sits in the stroke list, the re-fill replacement and midpoint snapping. No Android types.
 * Page px are the units of a 0-1 coordinate times [InkDocument.sourceWidth] / [InkDocument.sourceHeight].
 */
const val FILL_BRUSH = "fill"

/** Barrier raster cap in cells (2.5 M, as on the desktop). */
const val FILL_MAX_CELLS = 2_500_000

/** Boxes of two fills with an IoU above this are the same area: re-colouring replaces the old fill. */
const val FILL_REPLACE_IOU = 0.85

/** Midpoint taps snap to a stroke end, corner or other mark centre within this many CSS px / dp. */
const val MIDPOINT_SNAP_DP = 12.0

/** Arm length of the midpoint "x" mark in CSS px / dp. */
const val MIDPOINT_ARM_DP = 5.0

fun InkStroke.isFill(): Boolean = brush == FILL_BRUSH

/** The raster the barrier is drawn into: a window of the sheet cut into square cells of [cell] page px. */
class FillWindow(val originX: Double, val originY: Double, val cell: Double, val cols: Int, val rows: Int) {
    fun cellX(pageX: Double) = (pageX - originX) / cell
    fun cellY(pageY: Double) = (pageY - originY) / cell
    fun pageX(cellX: Double) = originX + cellX * cell
    fun pageY(cellY: Double) = originY + cellY * cell
}

/**
 * The visible part of the sheet as a raster window. [cellPagePx] is the page size of one cell (1 dp at the
 * current zoom); it grows until the window fits [maxCells]. Null when the visible box misses the sheet.
 */
fun fillWindow(
    visibleLeft: Double,
    visibleTop: Double,
    visibleRight: Double,
    visibleBottom: Double,
    sheetWidth: Double,
    sheetHeight: Double,
    cellPagePx: Double,
    maxCells: Int = FILL_MAX_CELLS,
): FillWindow? {
    val left = max(0.0, visibleLeft)
    val top = max(0.0, visibleTop)
    val right = min(sheetWidth, visibleRight)
    val bottom = min(sheetHeight, visibleBottom)
    if (!(right > left) || !(bottom > top) || !(cellPagePx > 0.0) || !cellPagePx.isFinite()) return null
    var cell = cellPagePx
    val width = right - left
    val height = bottom - top
    var cols = ceil(width / cell).toInt()
    var rows = ceil(height / cell).toInt()
    if (cols.toLong() * rows > maxCells) {
        cell = max(cell, sqrt(width * height / maxCells.toDouble()))
        do {
            cols = ceil(width / cell).toInt()
            rows = ceil(height / cell).toInt()
            if (cols.toLong() * rows > maxCells) cell *= 1.01
        } while (cols.toLong() * rows > maxCells)
    }
    return FillWindow(left, top, cell, max(1, cols), max(1, rows))
}

/** Index where a new fill goes: right after the leading run of fills, so fills sit under all ink. */
fun fillInsertIndex(strokes: List<InkStroke>): Int {
    var index = 0
    while (index < strokes.size && strokes[index].isFill()) index += 1
    return index
}

private fun boxIou(a: DoubleArray, b: DoubleArray): Double {
    val ix = min(a[2], b[2]) - max(a[0], b[0])
    val iy = min(a[3], b[3]) - max(a[1], b[1])
    if (ix <= 0 || iy <= 0) return 0.0
    val inter = ix * iy
    val union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return if (union <= 0) 0.0 else inter / union
}

/** Indices of earlier fills whose box overlaps [box] (minX, minY, maxX, maxY) with an IoU above [FILL_REPLACE_IOU]. */
fun fillsReplacedBy(strokes: List<InkStroke>, box: DoubleArray): Set<Int> {
    val out = HashSet<Int>()
    for (index in strokes.indices) {
        val stroke = strokes[index]
        if (!stroke.isFill()) continue
        val other = stroke.bounds()
        if (other[0].isNaN()) continue
        if (boxIou(box, other) > FILL_REPLACE_IOU) out.add(index)
    }
    return out
}

/** Stroke list after adding [fill]: replaced fills removed, [fill] inserted behind the leading fills. */
fun withFill(strokes: List<InkStroke>, fill: InkStroke): List<InkStroke> {
    val box = fill.bounds()
    val replaced = if (box[0].isNaN()) emptySet() else fillsReplacedBy(strokes, box)
    val kept = if (replaced.isEmpty()) strokes else strokes.filterIndexed { index, _ -> index !in replaced }
    val at = fillInsertIndex(kept)
    val out = ArrayList<InkStroke>(kept.size + 1)
    out.addAll(kept.subList(0, at))
    out.add(fill)
    out.addAll(kept.subList(at, kept.size))
    return out
}

/** Even-odd test of a page-px point against a stored fill stroke, without building points. */
fun pointInFillStroke(stroke: InkStroke, sourceWidth: Double, sourceHeight: Double, x: Double, y: Double): Boolean {
    val count = stroke.pointCount
    if (count < 3) return false
    var inside = false
    var prev = count - 1
    for (index in 0 until count) {
        val ax = stroke.x(index) * sourceWidth
        val ay = stroke.y(index) * sourceHeight
        val bx = stroke.x(prev) * sourceWidth
        val by = stroke.y(prev) * sourceHeight
        if ((ay > y) != (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside
        prev = index
    }
    return inside
}

/** Midpoint of A and B. */
fun midpointOf(ax: Double, ay: Double, bx: Double, by: Double) = doubleArrayOf((ax + bx) / 2.0, (ay + by) / 2.0)

/**
 * The two arm segments of the "x" mark at ([cx], [cy]), page px: [x0, y0, x1, y1] each.
 */
fun midpointMarkArms(cx: Double, cy: Double, arm: Double): List<DoubleArray> = listOf(
    doubleArrayOf(cx - arm, cy - arm, cx + arm, cy + arm),
    doubleArrayOf(cx - arm, cy + arm, cx + arm, cy - arm),
)

private const val CORNER_MIN_STEP_PX = 3.0
private const val CORNER_MIN_TURN_DEG = 50.0

/**
 * Where a midpoint tap at ([x], [y]) lands (page px): the nearest stroke end, sharp corner or centre of an earlier
 * midpoint mark within [radius]; null when none is that close (the tap is used as it is). Fills are ignored.
 */
fun midpointSnap(strokes: List<InkStroke>, sourceWidth: Double, sourceHeight: Double, x: Double, y: Double, radius: Double): DoubleArray? {
    var bestX = 0.0
    var bestY = 0.0
    var best = radius * radius
    var found = false
    val markCentres = ArrayList<DoubleArray>()
    var markBest = radius * radius
    var markX = 0.0
    var markY = 0.0
    var markFound = false
    fun consider(px: Double, py: Double) {
        val d = (px - x) * (px - x) + (py - y) * (py - y)
        if (d <= best) { best = d; bestX = px; bestY = py; found = true }
    }
    for (stroke in strokes) {
        if (stroke.isFill()) continue
        val count = stroke.pointCount
        if (count == 0 || stroke.symbolId != null) continue
        val box = stroke.bounds()
        if (!box[0].isNaN()) {
            val pad = radius + stroke.baseWidth
            if (box[2] * sourceWidth < x - pad || box[0] * sourceWidth > x + pad ||
                box[3] * sourceHeight < y - pad || box[1] * sourceHeight > y + pad
            ) continue
        }
        if (count == 2 && stroke.purpose == "art" && stroke.brush == "fineliner") {
            val c = midpointOf(stroke.x(0) * sourceWidth, stroke.y(0) * sourceHeight, stroke.x(1) * sourceWidth, stroke.y(1) * sourceHeight)
            if (hypot(c[0] - x, c[1] - y) <= radius) markCentres.add(c)
        }
        consider(stroke.x(0) * sourceWidth, stroke.y(0) * sourceHeight)
        if (count > 1) consider(stroke.x(count - 1) * sourceWidth, stroke.y(count - 1) * sourceHeight)
        for (index in 1 until count - 1) {
            val px = stroke.x(index) * sourceWidth
            val py = stroke.y(index) * sourceHeight
            if ((px - x) * (px - x) + (py - y) * (py - y) > best) continue
            // Turn between the directions that arrive and leave at least a few px away, so pen jitter is no corner.
            var a = index - 1
            while (a > 0 && hypot(stroke.x(a) * sourceWidth - px, stroke.y(a) * sourceHeight - py) < CORNER_MIN_STEP_PX) a -= 1
            var b = index + 1
            while (b < count - 1 && hypot(stroke.x(b) * sourceWidth - px, stroke.y(b) * sourceHeight - py) < CORNER_MIN_STEP_PX) b += 1
            val ux = px - stroke.x(a) * sourceWidth
            val uy = py - stroke.y(a) * sourceHeight
            val vx = stroke.x(b) * sourceWidth - px
            val vy = stroke.y(b) * sourceHeight - py
            val lu = hypot(ux, uy)
            val lv = hypot(vx, vy)
            if (lu < CORNER_MIN_STEP_PX * 0.5 || lv < CORNER_MIN_STEP_PX * 0.5) continue
            val turn = Math.toDegrees(acos(((ux * vx + uy * vy) / (lu * lv)).coerceIn(-1.0, 1.0)))
            if (turn >= CORNER_MIN_TURN_DEG) consider(px, py)
        }
    }
    // A mark centre counts when a second arm shares it (an "x" is two strokes through one point).
    for (i in markCentres.indices) {
        for (j in i + 1 until markCentres.size) {
            if (abs(markCentres[i][0] - markCentres[j][0]) < 0.75 && abs(markCentres[i][1] - markCentres[j][1]) < 0.75) {
                val d = (markCentres[i][0] - x) * (markCentres[i][0] - x) + (markCentres[i][1] - y) * (markCentres[i][1] - y)
                if (d <= markBest) { markBest = d; markX = markCentres[i][0]; markY = markCentres[i][1]; markFound = true }
            }
        }
    }
    // A mark centre wins over the arm ends around it: the ends of the "x" are no useful target.
    if (markFound) return doubleArrayOf(markX, markY)
    return if (found) doubleArrayOf(bestX, bestY) else null
}
