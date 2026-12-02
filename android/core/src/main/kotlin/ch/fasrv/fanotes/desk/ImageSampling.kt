package ch.fasrv.fanotes.desk

/** Longest edge a worksheet picture is decoded to; the sheet is drawn at screen width, so this is generous. */
const val WORKSHEET_IMAGE_MAX_EDGE = 2400

/** Pictures over this many pixels (about 100 MP) are refused instead of decoded. */
const val IMAGE_MAX_PIXELS = 100_000_000L

/**
 * The power-of-two `inSampleSize` that brings the long edge of a [width] x [height] image to at most [maxEdge], or 0 when
 * the size is unusable or the picture has more than [IMAGE_MAX_PIXELS] pixels.
 */
fun imageSampleSize(width: Int, height: Int, maxEdge: Int): Int {
    if (width <= 0 || height <= 0 || maxEdge <= 0) return 0
    if (width.toLong() * height.toLong() > IMAGE_MAX_PIXELS) return 0
    var sample = 1
    while (width / sample > maxEdge || height / sample > maxEdge) sample *= 2
    return sample
}

/**
 * Pixel size of a worksheet PDF page: [width] wide unless that would exceed the per-page share of [budgetBytes]
 * (ARGB, 4 bytes a pixel) over [pageCount] pages or [maxHeight]; never narrower than [minWidth].
 */
fun worksheetPdfPageSize(
    pageWidth: Int,
    pageHeight: Int,
    pageCount: Int,
    width: Int = 1200,
    maxHeight: Int = 4000,
    budgetBytes: Long = 160L * 1024 * 1024,
    minWidth: Int = 480,
): Pair<Int, Int> {
    val aspect = pageHeight.coerceAtLeast(1).toDouble() / pageWidth.coerceAtLeast(1).toDouble()
    val perPage = budgetBytes.toDouble() / pageCount.coerceAtLeast(1) / 4.0
    val byBudget = kotlin.math.sqrt(perPage / aspect).coerceAtLeast(minWidth.toDouble())
    val w = minOf(width.toDouble(), maxHeight / aspect, byBudget).toInt().coerceAtLeast(16)
    return w to (w * aspect).toInt().coerceAtLeast(1)
}
