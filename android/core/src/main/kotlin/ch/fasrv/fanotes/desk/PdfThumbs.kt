package ch.fasrv.fanotes.desk

import kotlin.math.max
import kotlin.math.min

/** Pages the PDF text search and the thumbnail strip read. The note itself draws every page on demand. */
const val PDF_NOTE_PAGE_CAP = 40

/** Pages the PDF text search reads (its text is read off the main thread; a longer book is searched up to here). */
const val PDF_SEARCH_PAGE_CAP = 400

/** Desktop thumbnail sidebar: at most 80 pages, 76px wide, at least 48px tall. */
const val PDF_THUMB_MAX = 80
const val PDF_THUMB_WIDTH = 76
const val PDF_THUMB_MIN_HEIGHT = 48

fun pdfThumbPages(pageCount: Int, renderedPages: Int = pageCount): Int {
    if (pageCount <= 0 || renderedPages <= 0) return 0
    return min(pageCount, min(renderedPages, PDF_THUMB_MAX))
}

/** CSS height of a 76px-wide thumbnail. Matches `Math.round` in the desktop viewer. */
fun pdfThumbHeight(pageWidth: Int, pageHeight: Int): Int {
    val width = pageWidth.coerceAtLeast(1)
    val ratio = pageHeight.coerceAtLeast(1).toDouble() / width.toDouble()
    val rounded = kotlin.math.floor(PDF_THUMB_WIDTH * ratio + 0.5).toInt()
    return max(PDF_THUMB_MIN_HEIGHT, rounded)
}

/**
 * 1-based page under [centerPagePx]. A point in the gap uses the nearer page centre.
 */
fun pdfPageAt(centerPagePx: Double, frames: List<Pair<Double, Double>>): Int {
    if (frames.isEmpty() || !centerPagePx.isFinite()) return 1
    val inside = frames.indexOfFirst { (top, height) ->
        height > 0.0 && centerPagePx >= top && centerPagePx < top + height
    }
    if (inside >= 0) return inside + 1
    val nearest = frames.indices.minBy { index ->
        val (top, height) = frames[index]
        kotlin.math.abs(top + height / 2.0 - centerPagePx)
    }
    return nearest + 1
}

/**
 * [pdfPageAt] over page boxes given as arrays ([tops] ascending, all [heights] above 0): a binary search and no list
 * of pairs, since the view asks on every move event of a scroll.
 */
fun pdfPageAt(centerPagePx: Double, tops: DoubleArray, heights: DoubleArray): Int {
    val count = minOf(tops.size, heights.size)
    if (count == 0 || !centerPagePx.isFinite()) return 1
    // First page whose bottom is below the centre.
    var lo = 0
    var hi = count
    while (lo < hi) {
        val mid = (lo + hi) ushr 1
        if (tops[mid] + heights[mid] <= centerPagePx) lo = mid + 1 else hi = mid
    }
    if (lo < count && centerPagePx >= tops[lo]) return lo + 1
    // In a gap (or above the first / below the last page): the nearer page centre, the earlier page on a tie.
    val before = lo - 1
    if (before < 0) return lo + 1
    if (lo >= count) return count
    val upper = kotlin.math.abs(tops[before] + heights[before] / 2.0 - centerPagePx)
    val lower = kotlin.math.abs(tops[lo] + heights[lo] / 2.0 - centerPagePx)
    return if (lower < upper) lo + 1 else before + 1
}
