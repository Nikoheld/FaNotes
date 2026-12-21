package ch.fasrv.fanotes.desk

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.roundToInt

/**
 * How a highlight on a PDF page is painted: the same rule and numbers as `pdfMarkPaint.ts` on the desktop.
 *
 * On light paper the colour is multiplied with the page, like a real highlighter: black letters stay black. On a dark
 * page that would hide the mark, so there the colour is screened: the dark paper takes the tint and white letters stay
 * white. The marked place decides, so a page with a dark header and a light body gets both.
 */
enum class PdfMarkLook(val alpha: Double) {
    /** Multiplied with the page. */
    ON_LIGHT(0.55),

    /** Screened onto the page. */
    ON_DARK(0.25),
}

/** Paper darker than this (0-255) takes the dark look. */
const val PDF_MARK_DARK_PAPER = 48

/** Width the page is read in: enough to tell the paper from the letters. */
const val PDF_TONE_WIDTH = 480
const val PDF_TONE_HEIGHT_MAX = 1600

/** Which places of a page are dark, read in [width] x [height] cells. */
class PdfPageTones internal constructor(val width: Int, val height: Int, private val dark: java.util.BitSet) {
    internal fun isDark(x: Int, y: Int) = dark.get(y * width + x)
}

/** Reads a page from its opaque pixels (ARGB, row by row). */
fun tonesOfPixels(pixels: IntArray, width: Int, height: Int): PdfPageTones {
    val dark = java.util.BitSet(width * height)
    for (index in 0 until width * height) {
        val pixel = pixels[index]
        val luma = (0.2126 * (pixel shr 16 and 0xff) + 0.7152 * (pixel shr 8 and 0xff) + 0.0722 * (pixel and 0xff)).roundToInt()
        if (luma < PDF_MARK_DARK_PAPER) dark.set(index)
    }
    return PdfPageTones(width, height, dark)
}

/** A corner of a mark in fractions (0-1) of the page's width and height, y down. */
data class PdfMarkPoint(val x: Double, val y: Double)

private const val SAMPLES_MAX = 400

/**
 * The look of a highlight on its place, [corners] being the four corners around it. More than half of the place dark
 * means dark paper: letters cover less than half of a line. Without [tones] (page not drawn yet): the light look.
 */
fun pdfMarkLook(tones: PdfPageTones?, corners: List<PdfMarkPoint>): PdfMarkLook {
    if (tones == null) return PdfMarkLook.ON_LIGHT
    val a = corners[0]
    val b = corners[1]
    val d = corners[3]
    // One sample per cell along both sides of the mark, at the middle of its cell.
    fun samples(to: PdfMarkPoint) = ceil(hypot((to.x - a.x) * tones.width, (to.y - a.y) * tones.height)).toInt().coerceIn(1, SAMPLES_MAX)
    fun cell(fraction: Double, size: Int) = floor(fraction * size).toInt().coerceIn(0, size - 1)
    val along = samples(b)
    val across = samples(d)
    var dark = 0
    for (j in 0 until across) {
        val t = (j + 0.5) / across
        for (i in 0 until along) {
            val s = (i + 0.5) / along
            val x = cell(a.x + s * (b.x - a.x) + t * (d.x - a.x), tones.width)
            val y = cell(a.y + s * (b.y - a.y) + t * (d.y - a.y), tones.height)
            if (tones.isDark(x, y)) dark += 1
        }
    }
    return if (dark * 2 > along * across) PdfMarkLook.ON_DARK else PdfMarkLook.ON_LIGHT
}

/** [pdfMarkLook] for an upright box. */
fun pdfMarkLook(tones: PdfPageTones?, left: Double, top: Double, right: Double, bottom: Double): PdfMarkLook = pdfMarkLook(
    tones,
    listOf(PdfMarkPoint(left, top), PdfMarkPoint(right, top), PdfMarkPoint(right, bottom), PdfMarkPoint(left, bottom)),
)
