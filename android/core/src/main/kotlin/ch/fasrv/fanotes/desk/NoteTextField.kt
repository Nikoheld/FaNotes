package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.ink.keepMarkOnPage
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import kotlin.math.max
import kotlin.math.min

/**
 * Keyboard text box on a markdown or PDF note.
 * Ported from `fanotes/src/lib/noteTextField.ts`.
 * Stored in the famd `textFields` array, not in the markdown body.
 */

data class NoteTextField(
    val id: String,
    val page: Int,
    val x: Double,
    val y: Double,
    val width: Double,
    val text: String,
    val fontSize: Int,
    /** Optional #rrggbb ink colour written by desktop; null means the default dark ink. */
    val color: String? = null,
    val bold: Boolean = false,
    /**
     * Epoch milliseconds of the last edit of this box. Desktop windows, devices and share editors use it to
     * decide which edit of one box is newer. Null for boxes written before desktop stamped them.
     */
    val updatedAt: Long? = null,
    /**
     * Sheet height/width that [y] was written against (additive; null on older files and on PDF pages, where the box
     * is placed on its page). A box with it sits `y * aspect` sheet widths below the top, however tall the sheet is
     * now. Android writes it the way the desktop does: the sheet's ratio whenever it sets y on a note sheet.
     */
    val aspect: Double? = null,
    /**
     * PDF notes: desktop placed the box on the blank side page of [page] (additive). Android has no side pages, so it
     * shows the box on the PDF page, keeps the flag as read, and drops it when it moves the box itself.
     */
    val side: Boolean = false,
)

/** Largest epoch millisecond a JS Date can hold; a stamp beyond it is junk. */
private const val TEXT_FIELD_STAMP_MAX = 8_640_000_000_000_000L
private val TEXT_FIELD_COLOR = Regex("^#[0-9a-fA-F]{6}$")
private val TEXT_FIELD_ID = Regex("^[a-zA-Z0-9._-]{1,96}$")
const val NOTE_TEXT_FIELD_LIMIT = 200
const val TEXT_FIELD_LIMIT_MESSAGE = "Auf dieser Notiz sind schon 200 Textfelder."
/** The longest text a placed text box keeps; the desktop input uses the same `maxLength`. */
const val TEXT_FIELD_MAX_CHARS = 8000
const val NOTE_TEXT_FIELD_WIDTH = 0.32
const val NOTE_TEXT_FIELD_FONT = 16

data class ArmedTextFieldTap(
    val fields: List<NoteTextField>,
    val placed: NoteTextField?,
    val message: String?,
    val stillPlacing: Boolean,
)

fun newNoteTextFieldId(): String {
    val suffix = java.util.UUID.randomUUID().toString().replace("-", "").take(6)
    return "tf-${System.currentTimeMillis().toString(36)}-$suffix"
}

/**
 * Click point becomes the top-left of a new empty field, kept on the page. [fontSize] is the size the owner last
 * chose on this device (desktop `readLastNoteTextFieldFontSize`).
 */
fun placeNoteTextField(
    point: NoteLinkPoint,
    id: String? = null,
    now: Long = System.currentTimeMillis(),
    fontSize: Int = NOTE_TEXT_FIELD_FONT,
    aspect: Double? = null,
): NoteTextField {
    val width = NOTE_TEXT_FIELD_WIDTH
    return sanitizeNoteTextField(
        id = id,
        page = point.page,
        x = min(clampUnit(point.x, 0.5), 1.0 - width),
        y = min(clampUnit(point.y, 0.5), 0.92),
        width = width,
        text = "",
        fontSize = fontSize,
        updatedAt = now,
        aspect = aspect,
    )
}

/** Height/width of a note sheet as a box basis (desktop `clampAspect`); null for a sheet without a size. */
fun noteTextFieldSheetAspect(sourceWidth: Double, sourceHeight: Double): Double? {
    if (!(sourceWidth > 0.0) || !(sourceHeight > 0.0)) return null
    val ratio = sourceHeight / sourceWidth
    return ratio.takeIf { it.isFinite() && it in 0.05..200.0 }?.let { Math.round(it * 1e6) / 1e6 }
}

/** The y a box has on a sheet of this height/width ratio (desktop `noteTextFieldYOnSheet`). */
fun noteTextFieldYOnSheet(field: NoteTextField, sheetAspect: Double?): Double {
    val aspect = field.aspect ?: return field.y
    if (sheetAspect == null || !(sheetAspect > 0.0)) return field.y
    return (field.y * aspect / sheetAspect).coerceIn(0.0, 1.0)
}

/**
 * A tap while text-field placement is armed stores a note text field on any
 * open page. Empty frames are a normal markdown page with no worksheet bitmap:
 * the point stays on page 1. This does not create a worksheet box.
 */
fun commitArmedTextFieldTap(
    armed: Boolean,
    x: Double,
    y: Double,
    frames: List<PageFrame>,
    sourceWidth: Double,
    sourceHeight: Double,
    existing: List<NoteTextField>,
    id: String? = null,
    fontSize: Int = NOTE_TEXT_FIELD_FONT,
): ArmedTextFieldTap {
    val current = parseNoteTextFieldList(existing)
    if (!armed) return ArmedTextFieldTap(current, null, null, false)
    if (current.size >= NOTE_TEXT_FIELD_LIMIT) {
        return ArmedTextFieldTap(current, null, TEXT_FIELD_LIMIT_MESSAGE, true)
    }
    val point = noteLinkPointOnSheet(x, y, frames, sourceWidth, sourceHeight)
    // On a note sheet y is a fraction of the sheet as it is now: record that sheet, as the desktop does. Boxes on a
    // PDF page are placed on the page and have none.
    val aspect = if (frames.isEmpty()) noteTextFieldSheetAspect(sourceWidth, sourceHeight) else null
    return acceptPlacedTextField(current, placeNoteTextField(point, id, fontSize = fontSize, aspect = aspect))
}

fun acceptPlacedTextField(existing: List<NoteTextField>, field: NoteTextField): ArmedTextFieldTap {
    val current = parseNoteTextFieldList(existing)
    if (current.size >= NOTE_TEXT_FIELD_LIMIT) {
        return ArmedTextFieldTap(current, null, TEXT_FIELD_LIMIT_MESSAGE, true)
    }
    val clean = sanitizeNoteTextField(field.id, field.page, field.x, field.y, field.width, field.text, field.fontSize, field.color, field.bold, field.updatedAt, field.aspect, field.side)
    if (current.any { it.id == clean.id }) return ArmedTextFieldTap(current, null, null, true)
    return ArmedTextFieldTap(current + clean, clean, null, false)
}

fun parseNoteTextFields(array: JsonValue.Arr?): List<NoteTextField> {
    val items = array?.items ?: return emptyList()
    val seen = linkedSetOf<String>()
    val fields = mutableListOf<NoteTextField>()
    for (item in items) {
        val obj = item as? JsonValue.Obj ?: continue
        val field = sanitizeNoteTextField(
            id = obj.string("id"),
            page = wholeInt(obj, "page"),
            x = obj.double("x"),
            y = obj.double("y"),
            width = obj.double("width"),
            text = obj.string("text"),
            fontSize = wholeInt(obj, "fontSize"),
            color = obj.string("color"),
            bold = (obj.get("bold") as? JsonValue.Bool)?.value == true,
            updatedAt = obj.double("updatedAt")?.takeIf { it.isFinite() }?.toLong(),
            aspect = obj.double("aspect"),
            side = (obj.get("side") as? JsonValue.Bool)?.value == true,
        )
        if (field.id in seen) continue
        seen += field.id
        fields += field
        if (fields.size >= NOTE_TEXT_FIELD_LIMIT) break
    }
    return fields
}

fun parseNoteTextFieldList(fields: List<NoteTextField>): List<NoteTextField> {
    val seen = linkedSetOf<String>()
    val clean = mutableListOf<NoteTextField>()
    for (field in fields) {
        val next = sanitizeNoteTextField(field.id, field.page, field.x, field.y, field.width, field.text, field.fontSize, field.color, field.bold, field.updatedAt, field.aspect, field.side)
        if (next.id in seen) continue
        seen += next.id
        clean += next
        if (clean.size >= NOTE_TEXT_FIELD_LIMIT) break
    }
    return clean
}

fun noteTextFieldsJson(fields: List<NoteTextField>): JsonValue.Arr = JsonValue.Arr(parseNoteTextFieldList(fields).map { field ->
    val obj = ch.fasrv.fanotes.json.jsonObject(
        "id" to jsonString(field.id),
        "page" to jsonNumber(field.page.toDouble()),
        "x" to jsonNumber(field.x),
        "y" to jsonNumber(field.y),
        "width" to jsonNumber(field.width),
        "fontSize" to jsonNumber(field.fontSize.toDouble()),
        "text" to jsonString(field.text),
    )
    field.color?.let { obj.put("color", jsonString(it)) }
    if (field.bold) obj.put("bold", JsonValue.Bool(true))
    // Written back as read, so desktop's per-box merge still sees when this box was last edited.
    field.updatedAt?.let { obj.put("updatedAt", jsonNumber(it.toDouble())) }
    field.aspect?.let { obj.put("aspect", jsonNumber(it)) }
    if (field.side) obj.put("side", JsonValue.Bool(true))
    obj
}.toMutableList())

/** Writes `textFields` on a payload copy. An empty list removes the key. Markdown is not touched. */
fun writeNoteTextFields(payload: JsonValue.Obj, fields: List<NoteTextField>): JsonValue.Obj {
    val next = payload.deepCopy() as JsonValue.Obj
    val clean = parseNoteTextFieldList(fields)
    if (clean.isEmpty()) next.put("textFields", null) else next.put("textFields", noteTextFieldsJson(clean))
    return next
}

/** A real change stamps the box with `now` (always newer than its old stamp); a patch that changes nothing keeps it. */
fun patchNoteTextField(
    fields: List<NoteTextField>,
    id: String,
    text: String? = null,
    page: Int? = null,
    x: Double? = null,
    y: Double? = null,
    width: Double? = null,
    fontSize: Int? = null,
    color: String? = null,
    bold: Boolean? = null,
    now: Long = System.currentTimeMillis(),
    /** Height/width of the note sheet the new y is a fraction of; null on a PDF page. Only used when x or y move. */
    sheetAspect: Double? = null,
): List<NoteTextField> {
    val current = parseNoteTextFieldList(fields)
    return parseNoteTextFieldList(current.map { field ->
        if (field.id != id) return@map field
        val changed = field.copy(
            page = page ?: field.page,
            x = x ?: field.x,
            y = y ?: field.y,
            width = width ?: field.width,
            text = text ?: field.text,
            fontSize = fontSize ?: field.fontSize,
            color = color ?: field.color,
            bold = bold ?: field.bold,
        )
        // y is a fraction of the sheet as it is now: the basis becomes that sheet (none on a PDF page), as on the desktop.
        val moved = changed.x != field.x || changed.y != field.y
        // A box moved here was moved on the PDF page, where this device shows it.
        val placed = if (moved || changed.page != field.page) changed.copy(side = false) else changed
        val rebased = if (moved) placed.copy(aspect = sheetAspect?.let { noteTextFieldSheetAspect(1.0, it) }) else placed
        if (rebased == field) field else rebased.copy(updatedAt = maxOf(now, (field.updatedAt ?: 0L) + 1L))
    })
}

fun removeNoteTextField(fields: List<NoteTextField>, id: String): List<NoteTextField> =
    parseNoteTextFieldList(fields).filter { it.id != id }

/**
 * Stored x/y/width are fractions of the painted sheet, the same space as ink.
 * A page grow keeps the box on the same paper instead of stretching it.
 */
fun noteTextFieldsAfterOriginGrow(
    fields: List<NoteTextField>,
    prevWidth: Double,
    prevHeight: Double,
    nextWidth: Double,
    nextHeight: Double,
    padX: Double = 0.0,
    padY: Double = 0.0,
): List<NoteTextField> {
    val padXSafe = max(0.0, if (padX.isFinite()) padX else 0.0)
    val padYSafe = max(0.0, if (padY.isFinite()) padY else 0.0)
    val prevW = if (prevWidth > 0.0) prevWidth else 1.0
    val nextW = if (nextWidth > 0.0) nextWidth else prevW
    val widthScale = prevW / nextW
    val prevAspect = if (prevWidth > 0.0 && prevHeight > 0.0) prevHeight / prevWidth else 0.0
    val nextAspect = noteTextFieldSheetAspect(nextWidth, nextHeight)
    var changed = false
    val remapped = fields.map { field ->
        // y against the sheet as it was laid out before the grow, then against the new one (desktop port).
        val baseY = noteTextFieldYOnSheet(field, prevAspect)
        val x = keepMarkOnPage(field.x, prevWidth, nextWidth, padXSafe)
        val y = keepMarkOnPage(baseY, prevHeight, nextHeight, padYSafe)
        val width = clampWidth(field.width * widthScale)
        val aspect = if (nextAspect != null && (field.aspect != null || y != field.y)) nextAspect else field.aspect
        if (x == field.x && y == field.y && width == field.width && aspect == field.aspect) field
        else {
            changed = true
            field.copy(x = x, y = y, width = width, aspect = aspect)
        }
    }
    return if (changed) remapped else fields
}

/** Sheet fractions for the field origin. Without frames the stored point is already on the sheet. */
fun noteTextFieldOrigin(
    field: NoteTextField,
    frames: List<PageFrame>,
    sourceWidth: Double,
    sourceHeight: Double,
): Pair<Double, Double> {
    val frame = frames.firstOrNull { it.page == field.page } ?: frames.singleOrNull()
    if (frame == null || sourceWidth <= 0.0 || sourceHeight <= 0.0 || frame.height <= 0.0 || frame.width <= 0.0) {
        // A note sheet: y is read against the sheet it was written on when the box records it.
        return field.x to noteTextFieldYOnSheet(field, if (frames.isEmpty()) sourceHeight / sourceWidth else null)
    }
    return (frame.left + field.x * frame.width) / sourceWidth to (frame.top + field.y * frame.height) / sourceHeight
}

/** Width as a fraction of the whole sheet. Without frames the stored width is that fraction. */
fun noteTextFieldWidthFraction(field: NoteTextField, frames: List<PageFrame>, sourceWidth: Double): Double {
    val frame = frames.firstOrNull { it.page == field.page } ?: frames.singleOrNull()
    if (frame == null || sourceWidth <= 0.0 || frame.width <= 0.0) return field.width
    return field.width * frame.width / sourceWidth
}

private fun sanitizeNoteTextField(
    id: String?,
    page: Int?,
    x: Double?,
    y: Double?,
    width: Double?,
    text: String?,
    fontSize: Int?,
    color: String? = null,
    bold: Boolean = false,
    updatedAt: Long? = null,
    aspect: Double? = null,
    side: Boolean = false,
): NoteTextField {
    val safeId = if (id != null && TEXT_FIELD_ID.matches(id)) id else newNoteTextFieldId()
    return NoteTextField(
        id = safeId,
        page = clampPage(page),
        x = clampUnit(x, 0.5),
        y = clampUnit(y, 0.5),
        width = clampWidth(width),
        text = text?.take(TEXT_FIELD_MAX_CHARS) ?: "",
        fontSize = clampFontSize(fontSize),
        color = color?.takeIf { TEXT_FIELD_COLOR.matches(it) }?.lowercase(),
        bold = bold,
        updatedAt = updatedAt?.takeIf { it in 1..TEXT_FIELD_STAMP_MAX },
        aspect = aspect?.takeIf { it.isFinite() && it in 0.05..200.0 }?.let { Math.round(it * 1e6) / 1e6 },
        side = side,
    )
}

private fun wholeInt(obj: JsonValue.Obj, key: String): Int? {
    val number = obj.double(key)
    if (number != null) {
        if (!number.isFinite()) return null
        val asInt = number.toInt()
        return if (asInt.toDouble() == number) asInt else null
    }
    return obj.string(key)?.toIntOrNull()
}

private fun clampUnit(value: Double?, fallback: Double): Double {
    val number = value ?: return fallback
    if (!number.isFinite()) return fallback
    return number.coerceIn(0.0, 1.0)
}

private fun clampWidth(value: Double?): Double {
    val number = value ?: return NOTE_TEXT_FIELD_WIDTH
    if (!number.isFinite()) return NOTE_TEXT_FIELD_WIDTH
    return number.coerceIn(0.12, 0.92)
}

private fun clampPage(value: Int?): Int = if (value != null && value in 1..10_000) value else 1

private fun clampFontSize(value: Int?): Int = if (value != null && value in 10..48) value else NOTE_TEXT_FIELD_FONT
