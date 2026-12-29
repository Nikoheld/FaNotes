package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.INK_DERIVED
import ch.fasrv.fanotes.sync.stable
import ch.fasrv.fanotes.sync.strokeForm

/*
 * What a conversion asks of a file written meanwhile (FANOTE_FORMAT.md 11.3): does it hold everything the archive has, and
 * how side pages that stay loose can be shown.
 */

/** No content (FANOTE_FORMAT.md 11.3): these differ between two saves of the same work. */
private val NOT_WORK = INK_DERIVED + setOf("updatedAt", "pageStats", "inkHistory")

/** They say where the strokes lie: the same in both, and missing in both or in neither. */
private val PLACE = listOf("sourceWidth", "sourceHeight", "sourceOriginX", "sourceOriginY", "pdfFrame")

/**
 * Whether the `.famd` [newer] holds everything [older] does: the same typed text, and every stroke, box, mark, section,
 * picture and other field with the same content. A file that cannot be understood holds nothing.
 */
internal fun famdHoldsAll(older: String, newer: String): Boolean = runCatching {
    val before = parseFamd(older)
    val after = parseFamd(newer)
    fun typed(text: String) = text.replace(HIDDEN, "").replace("\r\n", "\n").trim()
    fun hidden(text: String) = HIDDEN.findAll(text).map { it.value }.toList()
    val left = hidden(after.markdown).groupingBy { it }.eachCount().toMutableMap()
    typed(before.markdown) == typed(after.markdown) &&
        hidden(before.markdown).all { comment -> (left[comment] ?: 0).also { left[comment] = it - 1 } > 0 } &&
        holds(sidePagesNamed(before.payload), sidePagesNamed(after.payload), "")
}.getOrDefault(false)

private val HIDDEN = Regex("""<!--\s*fanotes-[\s\S]*?-->""")

private const val SIDE_PAGES = "side pages"

private fun pageNumber(page: JsonValue) = (page as? JsonValue.Obj)?.double("page")

/** The pages of a side-pages file under their own name: their list is no list of whole items. */
private fun sidePagesNamed(payload: JsonValue.Obj?): JsonValue? {
    val ink = payload?.obj("ink")?.takeIf { it.string("kind") == "fanotes-pdf-side-pages" } ?: return payload
    val named = payload.deepCopy() as JsonValue.Obj
    named.obj("ink")!!.fields.apply { remove("ink")?.let { put(SIDE_PAGES, it) } }
    return named
}

private fun isEmpty(value: JsonValue?) = value == null || value == JsonValue.Null || value is JsonValue.Arr && value.items.isEmpty()

/** New fields and new list items are welcome; an item of a list is the same only as a whole. */
private fun holds(older: JsonValue?, newer: JsonValue?, key: String): Boolean {
    if (isEmpty(older)) return true
    return when (older) {
        is JsonValue.Obj -> newer is JsonValue.Obj &&
            PLACE.all { older.fields[it]?.stringify() == newer.fields[it]?.stringify() } &&
            older.fields.all { (name, value) -> name in NOT_WORK || holds(value, newer.fields[name], name) }
        is JsonValue.Arr -> {
            if (newer !is JsonValue.Arr) return false
            // Side pages are compared page by page, each like the drawing of a note.
            if (key == SIDE_PAGES) return older.items.all { page -> newer.items.any { pageNumber(it) == pageNumber(page) && holds(page, it, "page") } }
            val form: (JsonValue) -> String = if (key == "strokes") ::strokeForm else ::stable
            val left = newer.items.groupingBy(form).eachCount().toMutableMap()
            older.items.all { item -> form(item).let { (left[it] ?: 0).also { count -> left[it] = count - 1 } > 0 } }
        }
        else -> older!!.stringify() == newer?.stringify()
    }
}

/**
 * The side pages of a PDF ([source], `.fanotes/pdf-side/…`) as one page of handwriting, one below the other, so that the
 * apps that show no side pages show what is on them. Null when nothing is drawn there. The same [source] gives the same
 * text on every device.
 */
internal fun sidePagesAsHandwriting(source: String, title: String): String? {
    val payload = parseFamd(source).payload ?: return null
    val pages = payload.obj("ink")?.array("ink")?.items.orEmpty()
        .mapNotNull { (it as? JsonValue.Obj)?.obj("ink") }
        .filter { it.array("strokes")?.items.orEmpty().isNotEmpty() }
    if (pages.isEmpty()) return null
    fun width(page: JsonValue.Obj) = page.double("sourceWidth")?.takeIf { it > 0 } ?: 900.0
    fun height(page: JsonValue.Obj) = page.double("sourceHeight")?.takeIf { it > 0 } ?: 1200.0
    val wide = pages.maxOf(::width)
    val high = pages.sumOf(::height)
    var above = 0.0
    val strokes = ArrayList<JsonValue>()
    for (page in pages) {
        for (stroke in page.array("strokes")!!.items) {
            val moved = stroke.deepCopy()
            for (point in (moved as? JsonValue.Obj)?.array("points")?.items.orEmpty()) {
                if (point !is JsonValue.Obj) continue
                point.double("x")?.let { point.fields["x"] = jsonNumber(it * width(page) / wide) }
                point.double("y")?.let { point.fields["y"] = jsonNumber((above + it * height(page)) / high) }
            }
            strokes.add(moved)
        }
        above += height(page)
    }
    val updated = payload.string("updatedAt") ?: "1970-01-01T00:00:00.000Z"
    val sheet = (pages.first().deepCopy() as JsonValue.Obj).also { ink ->
        ink.fields.remove("pdfLayout")
        ink.fields["title"] = jsonString(title)
        ink.fields["sourceWidth"] = jsonNumber(wide)
        ink.fields["sourceHeight"] = jsonNumber(high)
        ink.fields["strokes"] = JsonValue.Arr(strokes)
        for ((name, value) in listOf("paperStyle" to "blank", "createdAt" to updated, "updatedAt" to updated)) {
            if (name !in ink.fields) ink.fields[name] = jsonString(value)
        }
        if ("version" !in ink.fields && "schemaVersion" !in ink.fields) ink.fields["version"] = jsonNumber(1.0)
    }
    return serializeFamd("", emptyFamdPayload(updated).also { it.fields["ink"] = sheet })
}
