package ch.fasrv.fanotes.desk

import kotlin.math.abs

/**
 * Which occurrence of a word the user selected. `PdfRenderer` answers a selection made by two points with the text and
 * its boxes, but without the character positions, and the text alone is not enough: "Aufgabe" may stand on the page
 * sixteen times. So the place decides, not the order.
 */

/** A line box in PDF points of its page. */
data class PdfTextBox(val left: Float, val top: Float, val right: Float, val bottom: Float)

/** Raw ranges of every occurrence of [picked] in [pageText], white space ignored, in reading order. */
fun pdfOccurrences(pageText: String, picked: String): List<IntRange> {
    val index = PdfPageTextIndex(pageText)
    val needle = picked.filterNot { it.isWhitespace() }
    return quoteStarts(index.compact, needle).mapNotNull { index.rawRange(it, it + needle.length) }
}

private fun distance(a: PdfTextBox, b: PdfTextBox) =
    abs(a.left - b.left) + abs(a.top - b.top) + abs(a.right - b.right) + abs(a.bottom - b.bottom)

/** True when both boxes are the same place, up to the rounding of the PDF library. */
fun samePdfPlace(a: PdfTextBox, b: PdfTextBox): Boolean = distance(a, b) <= SAME_PLACE_POINTS

private const val SAME_PLACE_POINTS = 2f

/**
 * The occurrence that stands where [selected] is. [candidates] are the raw ranges of the same text, [hints] places the
 * PDF search found for it (raw start and box) and [boxOf] the first line box of a range, the one a mark is painted in.
 * The hints only choose which range is asked first, so a long page is not asked for every "e". Null when nothing on
 * the page can be placed: no mark is better than a mark on another word.
 */
fun pdfSelectedOccurrence(
    candidates: List<IntRange>,
    selected: PdfTextBox,
    hints: List<Pair<Int, PdfTextBox>>,
    boxOf: (IntRange) -> PdfTextBox?,
): IntRange? {
    if (candidates.size <= 1) return candidates.firstOrNull()
    val near = hints.minByOrNull { distance(it.second, selected) }?.first
    val order = if (near == null) candidates else candidates.sortedBy { abs(it.first - near) }
    var best: IntRange? = null
    var bestDistance = Float.MAX_VALUE
    for (range in order) {
        val box = boxOf(range) ?: continue
        if (samePdfPlace(box, selected)) return range
        val away = distance(box, selected)
        if (away < bestDistance) {
            best = range
            bestDistance = away
        }
    }
    // Not the same box, yet the same line and overlapping: a library that cuts boxes differently.
    val box = best?.let(boxOf) ?: return null
    val overlaps = box.left < selected.right && selected.left < box.right && box.top < selected.bottom && selected.top < box.bottom
    return best.takeIf { overlaps }
}
