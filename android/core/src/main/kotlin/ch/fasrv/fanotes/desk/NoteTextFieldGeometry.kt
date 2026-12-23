package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy

import ch.fasrv.fanotes.ink.PdfInkPage
import kotlin.math.max
import kotlin.math.min

/*
 * Where a note text box is drawn and where a drag takes it, in sheet px (the ink's coordinate space), following the
 * desktop `NoteTextFieldLayer.tsx` / `noteTextField.ts`:
 *  - Markdown sheet: x and width are fractions of the sheet width; y is a fraction of the sheet height, read through
 *    the box's `aspect` basis when it has one. Font size and the 96 px minimum width are sheet px.
 *  - PDF page: x/y are fractions of the page box (the boxes of the shared ink-frame fixture), width a fraction of the
 *    page element's width (the page box and its border), and the font scales with that width over 820 px.
 *  - A box the desktop placed on its blank side page (`side`) has no place here: phones have no side pages, and
 *    showing it on the PDF page would put it where it was not written. It is never drawn and never edited.
 */

/** A box's place on the sheet: top-left corner, width and font size in sheet px. [pageWidth] is what width is a fraction of. */
data class NoteTextFieldBox(val left: Double, val top: Double, val width: Double, val fontPx: Double, val pageWidth: Double)

/** A page (PDF) or the whole sheet (Markdown, page 1) boxes sit on, in sheet px. */
data class NoteTextFieldPageRect(val page: Int, val left: Double, val top: Double, val width: Double, val height: Double)

/** Smallest width of a box on screen (desktop `min-width: 96px`, layout px). */
const val NOTE_TEXT_FIELD_MIN_WIDTH_PX = 96.0

/** Smallest height of a box, in em of its font (desktop `MIN_BOX_HEIGHT`). */
const val NOTE_TEXT_FIELD_MIN_HEIGHT_EM = 1.9

/** How boxes are laid out on one note: its PDF pages (with their border), or its sheet. */
class NoteTextFieldSurface private constructor(
    val rects: List<NoteTextFieldPageRect>,
    val pdf: Boolean,
    val sourceWidth: Double,
    val sourceHeight: Double,
    private val border: Double,
) {
    private val byPage: Map<Int, NoteTextFieldPageRect> = rects.associateBy { it.page }

    /** Height over width of the sheet, the basis a new or moved box on a Markdown sheet records; null on a PDF. */
    val sheetAspect: Double? get() = if (pdf) null else noteTextFieldSheetAspect(sourceWidth, sourceHeight)

    /**
     * Where [field] is drawn; null for a box on a desktop side page, and for a PDF box whose page is not laid out
     * (the desktop does not show it either).
     */
    fun box(field: NoteTextField): NoteTextFieldBox? {
        if (field.side) return null
        if (pdf) {
            val rect = byPage[field.page] ?: return null
            val pageWidth = rect.width + 2 * border
            return NoteTextFieldBox(
                left = rect.left + field.x * rect.width,
                top = rect.top + field.y * rect.height,
                width = max(NOTE_TEXT_FIELD_MIN_WIDTH_PX, field.width * pageWidth),
                fontPx = field.fontSize * pageWidth / NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH,
                pageWidth = pageWidth,
            )
        }
        val aspect = if (sourceWidth > 0) sourceHeight / sourceWidth else 0.0
        return NoteTextFieldBox(
            left = field.x * sourceWidth,
            top = noteTextFieldYOnSheet(field, aspect.takeIf { it > 0 }) * sourceHeight,
            width = max(NOTE_TEXT_FIELD_MIN_WIDTH_PX, field.width * sourceWidth),
            fontPx = field.fontSize.toDouble(),
            pageWidth = sourceWidth,
        )
    }

    /** The page (or sheet) point under sheet px ([x], [y]); outside every page it snaps to the nearest one. */
    fun pointAt(x: Double, y: Double): NoteLinkPoint? = noteTextFieldPointFromRects(rects, x, y)

    /** A new empty box with its top-left corner at sheet px ([x], [y]); [fontSize] is the size last chosen. */
    fun place(x: Double, y: Double, fontSize: Int = NOTE_TEXT_FIELD_FONT, now: Long = System.currentTimeMillis()): NoteTextField? {
        val point = pointAt(x, y) ?: return null
        return placeNoteTextField(point, now = now, fontSize = noteTextFieldFontSizeOrNull(fontSize) ?: NOTE_TEXT_FIELD_FONT, aspect = sheetAspect)
    }

    /**
     * Where [field] took hold of by the pointer at sheet px ([x], [y]) is: see [noteTextFieldGrab]. Taken from where the
     * box is drawn: its stored y belongs to the height the sheet had when it was written, and on a sheet that has grown
     * the box jumped by the difference.
     */
    fun grab(field: NoteTextField, x: Double, y: Double): NoteTextFieldGrab? =
        noteTextFieldGrab(rects, if (pdf) field else field.copy(y = noteTextFieldYOnSheet(field, (sourceHeight / sourceWidth).takeIf { it > 0 })), x, y)

    /** Where a box held at [grab] goes when the pointer is at sheet px ([x], [y]). */
    fun moveTarget(grab: NoteTextFieldGrab, x: Double, y: Double): NoteLinkPoint? = noteTextFieldMoveTarget(rects, grab, x, y)

    /** The width fraction after a resize handle moved [dxSheet] sheet px from where [startWidth] was taken. */
    fun resizedWidth(field: NoteTextField, startWidth: Double, dxSheet: Double): Double {
        val pageWidth = box(field)?.pageWidth ?: return startWidth
        return min(startWidth + dxSheet / pageWidth.coerceAtLeast(1.0), 0.98 - field.x)
    }

    companion object {
        /** Boxes of a Markdown note: on its ink sheet of [sourceWidth] x [sourceHeight] sheet px. */
        fun sheet(sourceWidth: Double, sourceHeight: Double) = NoteTextFieldSurface(
            listOf(NoteTextFieldPageRect(1, 0.0, 0.0, sourceWidth, sourceHeight)), false, sourceWidth, sourceHeight, 0.0,
        )

        /** Boxes of a PDF note: on its page boxes (page numbers 1-based), each page element [border] px larger. */
        fun pdf(pages: List<PdfInkPage>, sourceWidth: Double, sourceHeight: Double, border: Double) = NoteTextFieldSurface(
            pages.map { NoteTextFieldPageRect(it.index + 1, it.left, it.top, it.width, it.height) }, true, sourceWidth, sourceHeight, border,
        )
    }
}

/** Where inside a box the pointer took hold of it: pointer minus box origin, as fractions of the box's page. */
data class NoteTextFieldGrab(val dx: Double, val dy: Double, val width: Double)

private fun unit(value: Double) = if (value.isFinite()) value.coerceIn(0.0, 1.0) else 0.0

/**
 * The page point under ([x], [y]); a point outside every page (gutter, margin, a drag past the edge) snaps to the
 * nearest page, vertical distance weighing four times (desktop `noteTextFieldPointFromRects`).
 */
fun noteTextFieldPointFromRects(rects: List<NoteTextFieldPageRect>, x: Double, y: Double): NoteLinkPoint? {
    var best: NoteTextFieldPageRect? = null
    var bestDistance = Double.POSITIVE_INFINITY
    for (rect in rects) {
        if (!(rect.width > 0) || !(rect.height > 0)) continue
        val dx = max(max(rect.left - x, 0.0), x - (rect.left + rect.width))
        val dy = max(max(rect.top - y, 0.0), y - (rect.top + rect.height))
        val distance = dy * 4 + dx
        if (distance < bestDistance) {
            best = rect
            bestDistance = distance
        }
    }
    val rect = best ?: return null
    return NoteLinkPoint(rect.page, unit((x - rect.left) / rect.width), unit((y - rect.top) / rect.height))
}

/** Desktop `noteTextFieldGrab`. */
fun noteTextFieldGrab(rects: List<NoteTextFieldPageRect>, field: NoteTextField, x: Double, y: Double): NoteTextFieldGrab? {
    if (field.side) return null
    val own = rects.firstOrNull { it.page == field.page && it.width > 0 && it.height > 0 }
    if (own != null) return NoteTextFieldGrab((x - own.left) / own.width - field.x, (y - own.top) / own.height - field.y, field.width)
    val point = noteTextFieldPointFromRects(rects, x, y) ?: return null
    return NoteTextFieldGrab(point.x - field.x, point.y - field.y, field.width)
}

/**
 * Desktop `noteTextFieldMoveTarget`: the page is the one under the box's top middle, not under the pointer, and the
 * box always lands inside the page width (y at most 0.97).
 */
fun noteTextFieldMoveTarget(rects: List<NoteTextFieldPageRect>, grab: NoteTextFieldGrab, x: Double, y: Double): NoteLinkPoint? {
    val under = noteTextFieldPointFromRects(rects, x, y) ?: return null
    val held = rects.first { it.page == under.page && it.width > 0 }
    val middle = x + (grab.width / 2 - grab.dx) * held.width
    val top = y - grab.dy * held.height
    val target = noteTextFieldPointFromRects(rects, middle, top) ?: return null
    val rect = rects.first { it.page == target.page && it.width > 0 }
    return NoteLinkPoint(
        target.page,
        max(0.0, min(1 - grab.width, (x - rect.left) / rect.width - grab.dx)),
        max(0.0, min(0.97, target.y)),
    )
}

/** True when two boxes differ in anything drawn or edited (not just their stamp); see [sameNoteTextFieldContent]. */
fun noteTextFieldsDiffer(left: List<NoteTextField>, right: List<NoteTextField>): Boolean =
    left.size != right.size || left.zip(right).any { (a, b) -> a.id != b.id || !sameNoteTextFieldContent(a, b) }

/** Boxes the desktop placed on its blank side pages: kept as they are, shown and edited only on a computer. */
fun noteTextFieldsOnSidePages(fields: List<NoteTextField>): Int = fields.count { it.side }

/**
 * Puts back the stored JSON of every box in [payload]'s `textFields` that a save wrote unchanged: an item whose box
 * (as read) equals one stored in [sources] (the file on disk, the note as read) is replaced by that stored item, so
 * keys this client does not know and the stored number spelling survive. Boxes on desktop side pages, which this
 * client never edits, therefore stay byte for byte as the desktop wrote them.
 */
fun keepStoredTextFieldItems(payload: JsonValue.Obj, vararg sources: JsonValue.Arr?) {
    val written = payload.array("textFields") ?: return
    val stored = HashMap<String, Pair<NoteTextField, JsonValue>>()
    for (source in sources) for (item in source?.items.orEmpty()) {
        val field = parseNoteTextFields(JsonValue.Arr(mutableListOf(item))).singleOrNull() ?: continue
        if (field.id !in stored) stored[field.id] = field to item
    }
    if (stored.isEmpty()) return
    val items = written.items.map { item ->
        val field = parseNoteTextFields(JsonValue.Arr(mutableListOf(item))).singleOrNull() ?: return@map item
        val match = stored[field.id]
        if (match != null && match.first == field) match.second.deepCopy() else item
    }
    payload.put("textFields", JsonValue.Arr(items.toMutableList()))
}
