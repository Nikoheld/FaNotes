package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString

/**
 * How a box sits in a form field of a PDF page (desktop `NoteTextFieldForm`): all places are fractions of the page. This
 * app shows such a box as an ordinary one at about the same place, and keeps the fit, so the desktop still draws the
 * text exactly in its field after an edit here.
 */
data class NoteTextFieldForm(
    val kind: String,
    val x: Double,
    val y: Double,
    val w: Double,
    val h: Double,
    val size: Double,
    val baseline: Double? = null,
    val gap: Double? = null,
    val count: Int? = null,
    val cells: Int? = null,
    val align: String? = null,
    val name: String? = null,
)

private val FORM_KINDS = setOf("line", "lines", "box", "comb", "check")
private val CONTROL_CHARS = Regex("[\\u0000-\\u001f\\u007f]")

private fun rounded(value: Double, factor: Double): Double = Math.round(value * factor) / factor

/** The fit as the desktop keeps it, or null when it is not usable: the box is then an ordinary one (desktop `sanitizeNoteTextFieldForm`). */
internal fun sanitizeNoteTextFieldForm(form: NoteTextFieldForm?): NoteTextFieldForm? {
    if (form == null || form.kind !in FORM_KINDS) return null
    if (listOf(form.x, form.y, form.w, form.h, form.size).any { !it.isFinite() }) return null
    if (form.x !in 0.0..1.0 || form.y !in 0.0..1.0 || !(form.w > 0) || form.w > 1 || !(form.h > 0) || form.h > 1) return null
    if (form.size < 4 || form.size > 96) return null
    val baseline = form.baseline?.takeIf { it in 0.0..1.0 }?.let { rounded(it, 1e6) }
    val gap = form.gap?.takeIf { it in 0.002..0.5 }?.let { rounded(it, 1e6) }
    val cells = form.cells?.takeIf { it in 1..60 }
    if (form.kind == "comb" && cells == null) return null
    if (form.kind == "lines" && (gap == null || baseline == null)) return null
    if (form.kind == "line" && baseline == null) return null
    return NoteTextFieldForm(
        kind = form.kind,
        x = rounded(form.x, 1e6),
        y = rounded(form.y, 1e6),
        w = rounded(form.w, 1e6),
        h = rounded(form.h, 1e6),
        size = rounded(form.size, 1e2),
        baseline = baseline,
        gap = gap,
        count = form.count?.takeIf { it in 1..200 },
        cells = cells,
        align = form.align?.takeIf { it == "center" || it == "right" },
        name = form.name?.replace(CONTROL_CHARS, "")?.take(200)?.takeIf { it.isNotEmpty() },
    )
}

internal fun parseNoteTextFieldForm(value: JsonValue?): NoteTextFieldForm? {
    val raw = value as? JsonValue.Obj ?: return null
    fun whole(key: String): Int? = raw.double(key)?.takeIf { it.isFinite() && it == Math.rint(it) && it in 1.0..200.0 }?.toInt()
    return sanitizeNoteTextFieldForm(
        NoteTextFieldForm(
            kind = raw.string("kind") ?: return null,
            x = raw.double("x") ?: return null,
            y = raw.double("y") ?: return null,
            w = raw.double("w") ?: return null,
            h = raw.double("h") ?: return null,
            size = raw.double("size") ?: return null,
            baseline = raw.double("baseline"),
            gap = raw.double("gap"),
            count = whole("count"),
            cells = whole("cells"),
            align = raw.string("align"),
            name = raw.string("name"),
        ),
    )
}

/** The keys in the order the desktop writes them. */
internal fun noteTextFieldFormJson(form: NoteTextFieldForm): JsonValue.Obj {
    val obj = jsonObject(
        "kind" to jsonString(form.kind),
        "x" to jsonNumber(form.x),
        "y" to jsonNumber(form.y),
        "w" to jsonNumber(form.w),
        "h" to jsonNumber(form.h),
        "size" to jsonNumber(form.size),
    )
    form.baseline?.let { obj.put("baseline", jsonNumber(it)) }
    form.gap?.let { obj.put("gap", jsonNumber(it)) }
    form.count?.let { obj.put("count", jsonNumber(it.toDouble())) }
    form.cells?.let { obj.put("cells", jsonNumber(it.toDouble())) }
    form.align?.let { obj.put("align", jsonString(it)) }
    form.name?.let { obj.put("name", jsonString(it)) }
    return obj
}

/**
 * The fit of a box after an edit of the box (desktop `movedNoteTextFieldForm`): it moves with the box, takes a font size
 * chosen in the toolbar, and is given up when the box is made wider or narrower by hand.
 */
internal fun movedNoteTextFieldForm(field: NoteTextField, x: Double? = null, y: Double? = null, width: Double? = null, fontSize: Int? = null): NoteTextFieldForm? {
    val form = field.form ?: return null
    if (width != null && kotlin.math.abs(width - field.width) > 1e-6) return null
    val dx = if (x != null) x - field.x else 0.0
    val dy = if (y != null) y - field.y else 0.0
    val size = if (fontSize != null && fontSize != field.fontSize) fontSize.toDouble() else form.size
    if (dx == 0.0 && dy == 0.0 && size == form.size) return form
    val movedX = (form.x + dx).coerceAtMost(1 - form.w).coerceAtLeast(0.0)
    val movedY = (form.y + dy).coerceAtMost(1 - form.h).coerceAtLeast(0.0)
    return form.copy(
        x = movedX,
        y = movedY,
        size = size,
        baseline = form.baseline?.let { (it + (movedY - form.y)).coerceIn(0.0, 1.0) },
    )
}
