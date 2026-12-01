package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

/*
 * Writing on a PDF note from a phone (Kanti+). The editor shows the note's sheet with every PDF page in the box the
 * desktop gives it (see [desktopPdfInkPages]) and stores each point in sheet px, so a point drawn at page-local
 * (u, v) is read back at (u, v) by every client. Unlike [preparePdfNoteInk], nothing that already has ink or a frame
 * is moved or resized: old tablet ink is edited in the frame it was written in.
 */

/**
 * What a phone editor writes on a PDF note with. [document] is the ink to edit: the canonical desktop sheet for a
 * note without ink or layout, otherwise the ink as stored (with `ink.pdfLayout` added when the column is known).
 * [pages] are the page boxes in sheet px, one per page shown (an old tablet frame lays out its first 40 pages only);
 * [turns] the clockwise turn of PdfRenderer's bitmap of each page so it shows as [frame] shows it. [border] is the
 * page border around each box (the desktop draws the page element 1 px larger on every side).
 * [markerToRecord] is the `pdfFrame` to add on the next save, or null.
 */
data class PdfInkEditSetup(
    val document: InkDocument,
    val pages: List<PdfInkPage>,
    val turns: List<Int>,
    val frame: PdfInkFrame,
    val markerToRecord: Int?,
    val legacyTablet: Boolean,
    val border: Double,
)

/**
 * Decides how [document] (the ink of a PDF note whose payload is [payload]) is edited over [rendered] pages:
 *  - old tablet ink stays in the tablet frame it was written in (its sheet is never resized; no layout is recorded,
 *    which would hide that frame from every reader);
 *  - a note without strokes, bands and `ink.pdfLayout` gets the canonical desktop sheet and the default layout;
 *  - any other note keeps its sheet; its layout is recorded as `ink.pdfLayout` when the sheet height gives the
 *    column back exactly (what every reader computes anyway), and left unrecorded when the column is only a guess.
 */
fun preparePdfInkEdit(
    document: InkDocument,
    payload: JsonValue.Obj?,
    rendered: List<PdfRenderedPage>,
    sidePagesExist: Boolean = false,
): PdfInkEditSetup {
    val frame = resolvePdfInkFrame(payload, sidePagesExist)
    val marker = pdfFrameMarkerToRecord(payload, rendered.any { it.turn % 360 != 0 }, sidePagesExist)
    if (rendered.isEmpty()) return PdfInkEditSetup(document, emptyList(), emptyList(), frame, marker, false, DESKTOP_PDF_PAGE_BORDER)
    val renderedAspects = rendered.map { it.renderedAspect() }
    if (isLegacyTabletPdfInk(document, renderedAspects)) {
        val pages = legacyTabletPdfInkPages(document.sourceHeight, renderedAspects)
        return PdfInkEditSetup(document, pages, List(pages.size) { 0 }, frame, marker, true, 0.0)
    }
    val aspects = pdfFrameAspects(rendered, frame)
    val pin = document.pdfLayoutPin()
    val blank = document.strokes.isEmpty() && document.opaqueStrokes.isEmpty() && sectionsOf(document).isEmpty()
    val ink = when {
        pin != null -> document
        blank -> {
            val (width, height) = canonicalPdfInkSheet(aspects)
            document.copy(
                sourceWidth = width, sourceHeight = height, originX = 0.0, originY = 0.0, paperStyle = "blank",
                extras = withPdfInkLayout(document.extras, PdfInkLayoutPin(DESKTOP_PDF_COLUMN_DEFAULT)),
            )
        }
        else -> solvedDesktopPdfColumn(document.sourceWidth, document.sourceHeight, aspects)
            ?.let { document.copy(extras = withPdfInkLayout(document.extras, PdfInkLayoutPin(it))) }
            ?: document
    }
    val pages = pdfNoteInkPages(ink, aspects)
    val border = ink.pdfLayoutPin()?.border ?: DESKTOP_PDF_PAGE_BORDER
    return PdfInkEditSetup(ink, pages, rendered.map { pdfFrameBitmapTurn(it, frame) }, frame, marker, false, border)
}

private fun round3(value: Double) = round(value * 1000) / 1000

/** `ink.pdfLayout` as the desktop writes it (`pdfSheetLayoutRecord`: column, top, gap, border, rounded to 0.001). */
fun pdfInkLayoutJson(pin: PdfInkLayoutPin): JsonValue.Obj = jsonObject(
    "column" to jsonNumber(round3(pin.column)),
    "top" to jsonNumber(round3(pin.top)),
    "gap" to jsonNumber(round3(pin.gap)),
    "border" to jsonNumber(round3(pin.border)),
)

private fun withPdfInkLayout(extras: JsonValue.Obj, pin: PdfInkLayoutPin): JsonValue.Obj {
    val copy = extras.deepCopy() as JsonValue.Obj
    copy.put(PDF_INK_LAYOUT_KEY, pdfInkLayoutJson(pin))
    return copy
}

/** Index in [pages] of the page box holding sheet px ([x], [y]), or -1 when the point is beside or between pages. */
fun pdfInkPageAt(pages: List<PdfInkPage>, x: Double, y: Double): Int {
    if (!x.isFinite() || !y.isFinite()) return -1
    // Pages run top to bottom: a binary search finds the last page starting above the point.
    var low = 0
    var high = pages.size - 1
    var found = -1
    while (low <= high) {
        val mid = (low + high) ushr 1
        if (pages[mid].top <= y) { found = mid; low = mid + 1 } else high = mid - 1
    }
    if (found < 0) return -1
    val page = pages[found]
    return if (y <= page.top + page.height && x >= page.left && x <= page.left + page.width) found else -1
}

/** True when sheet px ([x], [y]) lies in [page]'s box (edges included). */
fun PdfInkPage.holds(x: Double, y: Double): Boolean = x >= left && x <= left + width && y >= top && y <= top + height

/** Sheet px of the page-local fraction ([u], [v]) of [page]. */
fun PdfInkPage.sheetPoint(u: Double, v: Double): Pair<Double, Double> = left + u * width to top + v * height

/** Page-local fraction of sheet px ([x], [y]) on [page]. */
fun PdfInkPage.localPoint(x: Double, y: Double): Pair<Double, Double> = (x - left) / width to (y - top) / height

/**
 * Where the segment from ([ax], [ay]) to ([bx], [by]) crosses the border of [page], as the fraction of the way from a
 * to b (0..1), when one end is inside and the other outside; null otherwise. Liang–Barsky against the page box.
 */
fun pdfInkPageCrossing(page: PdfInkPage, ax: Double, ay: Double, bx: Double, by: Double): Double? {
    val inA = page.holds(ax, ay)
    val inB = page.holds(bx, by)
    if (inA == inB) return null
    val dx = bx - ax
    val dy = by - ay
    var enter = 0.0
    var leave = 1.0
    fun clip(p: Double, q: Double): Boolean {
        if (p == 0.0) return q >= 0
        val r = q / p
        if (p < 0) { if (r > leave) return false; if (r > enter) enter = r }
        else { if (r < enter) return false; if (r < leave) leave = r }
        return true
    }
    if (!clip(-dx, ax - page.left) || !clip(dx, page.left + page.width - ax) ||
        !clip(-dy, ay - page.top) || !clip(dy, page.top + page.height - ay)
    ) return null
    return (if (inA) leave else enter).coerceIn(0.0, 1.0)
}

/**
 * Splits a pen gesture into the pieces that lie on one page: samples outside the page are dropped, and where the pen
 * leaves or comes back the piece ends or starts exactly on the page border. Feed sheet px with [add]; each call says
 * what to do with the stroke under the pen.
 */
class PdfPageStrokeClip(val page: PdfInkPage) {
    private var lastX = Double.NaN
    private var lastY = Double.NaN
    private var inside = false

    /** What one sample does: [end] the piece at [edge] first, or [start] a piece at [edge], then append the sample when [append]. */
    data class Step(val edge: Pair<Double, Double>?, val end: Boolean, val start: Boolean, val append: Boolean)

    fun add(x: Double, y: Double): Step {
        val now = page.holds(x, y)
        val first = lastX.isNaN()
        val step = when {
            first -> Step(null, end = false, start = now, append = now)
            inside && now -> Step(null, end = false, start = false, append = true)
            inside && !now -> Step(edge(x, y), end = true, start = false, append = false)
            !inside && now -> Step(edge(x, y), end = false, start = true, append = true)
            else -> Step(null, end = false, start = false, append = false)
        }
        lastX = x
        lastY = y
        inside = now
        return step
    }

    private fun edge(x: Double, y: Double): Pair<Double, Double>? {
        val t = pdfInkPageCrossing(page, lastX, lastY, x, y) ?: return null
        val ex = lastX + (x - lastX) * t
        val ey = lastY + (y - lastY) * t
        return min(max(ex, page.left), page.left + page.width) to min(max(ey, page.top), page.top + page.height)
    }
}
