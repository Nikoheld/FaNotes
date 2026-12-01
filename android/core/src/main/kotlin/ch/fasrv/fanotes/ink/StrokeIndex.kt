package ch.fasrv.fanotes.ink

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * A uniform grid over the strokes of one stroke list, in page px of a [pageWidth] × [pageHeight] page. Each stroke is
 * filed under every cell its box (from [InkStroke.bounds], grown by its own pad) touches, so a query for a region
 * (a tile, the viewport, a PDF page, the eraser's sweep) reads only the strokes filed near it instead of every stroke.
 *
 * Built once per stroke list (immutable, thread-safe to query). A stroke whose bounds are unknown (a coordinate that
 * is no finite number) has its finite points walked once; one with no finite point is returned by every query, so
 * the caller's own exact test decides, as it did without the index.
 *
 * Queries return list indices in ascending order (the drawing order), each once, and only for strokes whose padded box
 * overlaps the region; callers that need an exact test still apply it.
 */
class StrokeGrid private constructor(
    val strokes: List<InkStroke>,
    val pageWidth: Double,
    val pageHeight: Double,
    private val cell: Double,
    private val cols: Int,
    private val rows: Int,
    private val cells: Array<IntArray?>,
    /** Padded box per stroke, page px: left, top, right, bottom (NaN: unknown). */
    private val boxes: DoubleArray,
    private val everywhere: IntArray,
) {
    val size: Int get() = strokes.size

    /** The padded box of stroke [index] in page px, [left, top, right, bottom]; NaN when its position is unknown. */
    fun box(index: Int): DoubleArray = doubleArrayOf(boxes[index * 4], boxes[index * 4 + 1], boxes[index * 4 + 2], boxes[index * 4 + 3])

    /** Calls [action] with the index of every stroke whose padded box overlaps the region (page px), in list order. */
    inline fun forEachIn(left: Double, top: Double, right: Double, bottom: Double, action: (Int) -> Unit) {
        val hits = query(left, top, right, bottom)
        for (index in hits) action(index)
    }

    /** Indices (ascending) of the strokes whose padded box overlaps [left]..[right] × [top]..[bottom] in page px. */
    fun query(left: Double, top: Double, right: Double, bottom: Double): IntArray {
        if (strokes.isEmpty() || left.isNaN() || top.isNaN() || right.isNaN() || bottom.isNaN() || right < left || bottom < top) {
            return everywhere.copyOf()
        }
        val c0 = cellCol(left)
        val c1 = cellCol(right)
        val r0 = cellRow(top)
        val r1 = cellRow(bottom)
        var out = IntArray(64)
        var count = 0
        for (row in r0..r1) {
            for (col in c0..c1) {
                val list = cells[row * cols + col] ?: continue
                for (index in list) {
                    val at = index * 4
                    if (boxes[at + 2] < left || boxes[at] > right || boxes[at + 3] < top || boxes[at + 1] > bottom) continue
                    if (count == out.size) out = out.copyOf(out.size * 2)
                    out[count++] = index
                }
            }
        }
        for (index in everywhere) {
            if (count == out.size) out = out.copyOf(out.size * 2)
            out[count++] = index
        }
        if (count == 0) return IntArray(0)
        out.sort(0, count)
        // A stroke filed in several cells comes once.
        var unique = 1
        for (i in 1 until count) if (out[i] != out[unique - 1]) out[unique++] = out[i]
        return out.copyOf(unique)
    }

    private fun cellCol(x: Double): Int = floor(x / cell).toInt().coerceIn(0, cols - 1)
    private fun cellRow(y: Double): Int = floor(y / cell).toInt().coerceIn(0, rows - 1)

    companion object {
        /** Most cells a grid has; a larger page gets larger cells. */
        const val MAX_CELLS = 1 shl 16

        /**
         * Files [strokes] of a [pageWidth] × [pageHeight] page. [pad] is how far past its points a stroke may paint,
         * in page px (by default the widest ribbon the stroke can have plus a pixel).
         */
        fun build(
            strokes: List<InkStroke>,
            pageWidth: Double,
            pageHeight: Double,
            cellSize: Double = 256.0,
            pad: (InkStroke) -> Double = { maxRibbonHalfWidth(it) + 1.0 },
        ): StrokeGrid {
            val width = if (pageWidth.isFinite() && pageWidth > 0) pageWidth else 1.0
            val height = if (pageHeight.isFinite() && pageHeight > 0) pageHeight else 1.0
            var cell = max(16.0, cellSize)
            while (ceil(width / cell) * ceil(height / cell) > MAX_CELLS) cell *= 2.0
            val cols = ceil(width / cell).toInt().coerceAtLeast(1)
            val rows = ceil(height / cell).toInt().coerceAtLeast(1)
            val boxes = DoubleArray(strokes.size * 4)
            val counts = IntArray(cols * rows)
            val span = IntArray(strokes.size * 4)
            val everywhere = ArrayList<Int>()
            for (index in strokes.indices) {
                val stroke = strokes[index]
                val box = finiteBounds(stroke)
                val at = index * 4
                if (box == null) {
                    boxes[at] = Double.NaN; boxes[at + 1] = Double.NaN; boxes[at + 2] = Double.NaN; boxes[at + 3] = Double.NaN
                    span[at] = -1
                    everywhere += index
                    continue
                }
                val reach = pad(stroke).let { if (it.isFinite()) max(0.0, it) else 0.0 }
                val left = box[0] * width - reach
                val top = box[1] * height - reach
                val right = box[2] * width + reach
                val bottom = box[3] * height + reach
                boxes[at] = left; boxes[at + 1] = top; boxes[at + 2] = right; boxes[at + 3] = bottom
                val c0 = floor(left / cell).toInt().coerceIn(0, cols - 1)
                val c1 = floor(right / cell).toInt().coerceIn(0, cols - 1)
                val r0 = floor(top / cell).toInt().coerceIn(0, rows - 1)
                val r1 = floor(bottom / cell).toInt().coerceIn(0, rows - 1)
                span[at] = c0; span[at + 1] = c1; span[at + 2] = r0; span[at + 3] = r1
                for (row in r0..r1) for (col in c0..c1) counts[row * cols + col]++
            }
            val cells = arrayOfNulls<IntArray>(cols * rows)
            val fill = IntArray(cols * rows)
            for (i in cells.indices) if (counts[i] > 0) cells[i] = IntArray(counts[i])
            for (index in strokes.indices) {
                val at = index * 4
                if (span[at] < 0) continue
                for (row in span[at + 2]..span[at + 3]) for (col in span[at]..span[at + 1]) {
                    val c = row * cols + col
                    cells[c]!![fill[c]++] = index
                }
            }
            return StrokeGrid(strokes, width, height, cell, cols, rows, cells, boxes, everywhere.toIntArray())
        }

        /** The stroke's bounds (0–1) over its finite points; null when it has none. */
        private fun finiteBounds(stroke: InkStroke): DoubleArray? {
            if (stroke.pointCount == 0) return null
            val box = stroke.bounds()
            if (!box[0].isNaN() && !box[1].isNaN() && !box[2].isNaN() && !box[3].isNaN() &&
                !box[0].isInfinite() && !box[1].isInfinite() && !box[2].isInfinite() && !box[3].isInfinite()
            ) return box
            var left = Double.POSITIVE_INFINITY
            var top = Double.POSITIVE_INFINITY
            var right = Double.NEGATIVE_INFINITY
            var bottom = Double.NEGATIVE_INFINITY
            for (i in 0 until stroke.pointCount) {
                val x = stroke.x(i)
                val y = stroke.y(i)
                if (!x.isFinite() || !y.isFinite()) continue
                left = min(left, x); right = max(right, x); top = min(top, y); bottom = max(bottom, y)
            }
            return if (left <= right && top <= bottom) doubleArrayOf(left, top, right, bottom) else null
        }
    }
}

/**
 * What changed between two stroke lists of one page: the strokes [removed] from [before] and the strokes [added] in
 * [after] (strokes are matched by [InkStroke.key], which a page grow keeps). [appendedOnly] is true when nothing was
 * removed and every added stroke sits at the end of [after], so a renderer can paint the new strokes over what it has.
 */
class InkDelta(
    val before: List<InkStroke>,
    val after: List<InkStroke>,
    val removed: List<InkStroke>,
    val added: List<InkStroke>,
    val appendedOnly: Boolean,
)

/** The [InkDelta] that turns [before] into [after] (the same matching the undo history records, see [InkChange]). */
fun inkDelta(before: List<InkStroke>, after: List<InkStroke>): InkDelta = deltaOf(inkChange(0L, before, 0, after, 0), before, after)

internal fun deltaOf(change: InkChange, before: List<InkStroke>, after: List<InkStroke>): InkDelta =
    deltaAt(before, after, change.removedAt, change.addedAt)

/** The delta that drops the strokes at [removedAt] (indices in [before]) and has the strokes at [addedAt] (in [after]). */
internal fun deltaAt(before: List<InkStroke>, after: List<InkStroke>, removedAt: IntArray, addedAt: IntArray): InkDelta {
    val tail = after.size - addedAt.size
    var appended = removedAt.isEmpty()
    if (appended) for (i in addedAt.indices) if (addedAt[i] != tail + i) { appended = false; break }
    return InkDelta(before, after, removedAt.map { before[it] }, addedAt.map { after[it] }, appended)
}
