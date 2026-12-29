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
import kotlin.math.roundToLong

/*
 * What a conversion asks of a file written meanwhile (FANOTE_FORMAT.md 11.3): does it hold everything the archive has, and
 * how side pages that stay loose can be shown.
 */

/**
 * Where a part of a payload stands: what is no content there (FANOTE_FORMAT.md 11.3, differs between two saves of the same
 * work) is not compared there, and nowhere else.
 */
private enum class Level(val skipped: Set<String>) {
    FILE(setOf("updatedAt", "pageStats")),
    DRAWING(INK_DERIVED + setOf("updatedAt", "inkHistory")),
    SIDE_PAGES(setOf("updatedAt")),
    OTHER(emptySet()),
}

/** They say where the strokes lie: the same in both, and missing in both or in neither. */
private val PLACE = listOf("sourceWidth", "sourceHeight", "sourceOriginX", "sourceOriginY", "pdfFrame")

private const val SIDE_PAGES_KIND = "fanotes-pdf-side-pages"

/**
 * Whether the `.famd` [newer] holds everything [older] does: the same typed text, and every stroke, box, mark, section,
 * picture and other field with the same content. Whenever that is not certain the answer is no: a file that is not
 * understood to its end, a page number twice, anything a stroke or a point has that differs.
 */
internal fun famdHoldsAll(older: String, newer: String): Boolean = runCatching {
    // A file that never had a payload says its text only. One with the mark of a payload that cannot be read says nothing.
    val stored = "fanotes-famd:v" in older
    // Text after a payload would not be compared.
    if (stored && !older.trimEnd().endsWith("}") || !newer.trimEnd().endsWith("}")) return false
    val before = parseFamd(older)
    val after = parseFamd(newer)
    val had = before.payload
    val has = after.payload ?: return false
    if (had == null && stored) return false
    fun typed(text: String) = text.replace(HIDDEN, "").replace("\r\n", "\n").trim()
    fun hidden(text: String) = HIDDEN.findAll(text).map { it.value }.toList()
    val left = hidden(after.markdown).groupingBy { it }.eachCount().toMutableMap()
    typed(before.markdown) == typed(after.markdown) &&
        hidden(before.markdown).all { comment -> (left[comment] ?: 0).also { left[comment] = it - 1 } > 0 } &&
        (had == null || holds(had, has, "", Level.FILE))
}.getOrDefault(false)

private val HIDDEN = Regex("""<!--\s*fanotes-[\s\S]*?-->""")

private fun isEmpty(value: JsonValue?) = value == null || value == JsonValue.Null || value is JsonValue.Arr && value.items.isEmpty()

/** New fields and new list items are welcome; an item of a list is the same only as a whole. */
private fun holds(older: JsonValue?, newer: JsonValue?, key: String, level: Level): Boolean {
    if (isEmpty(older)) return true
    return when (older) {
        is JsonValue.Obj -> newer is JsonValue.Obj &&
            PLACE.all { older.fields[it]?.stringify() == newer.fields[it]?.stringify() } &&
            older.fields.all { (name, value) ->
                val other = newer.fields[name]
                when {
                    name in level.skipped -> true
                    level == Level.SIDE_PAGES && name == "ink" -> holdsPages(value, other)
                    name == "ink" && level == Level.FILE ->
                        holds(value, other, name, if ((value as? JsonValue.Obj)?.string("kind") == SIDE_PAGES_KIND) Level.SIDE_PAGES else Level.DRAWING)
                    else -> holds(value, other, name, Level.OTHER)
                }
            }
        is JsonValue.Arr -> {
            if (newer !is JsonValue.Arr) return false
            // When an item was last touched is no content.
            fun content(item: JsonValue) = if (item is JsonValue.Obj && "updatedAt" in item.fields) {
                (item.deepCopy() as JsonValue.Obj).also { it.fields.remove("updatedAt") }
            } else item
            val form: (JsonValue) -> String = { item -> if (key == "strokes") wholeStroke(content(item)) else stable(content(item)) }
            val left = newer.items.groupingBy(form).eachCount().toMutableMap()
            older.items.all { item -> form(item).let { (left[it] ?: 0).also { count -> left[it] = count - 1 } > 0 } }
        }
        else -> older!!.stringify() == newer?.stringify()
    }
}

/** Side pages are compared page by page, each like the drawing of a note. */
private fun holdsPages(older: JsonValue?, newer: JsonValue?): Boolean {
    fun numbered(value: JsonValue?): Map<Double, JsonValue.Obj>? {
        val pages = (value as? JsonValue.Arr)?.items ?: return null
        val found = pages.associate { ((it as? JsonValue.Obj)?.double("page") ?: return null) to it as JsonValue.Obj }
        return found.takeIf { it.size == pages.size }
    }
    val before = numbered(older) ?: return false
    val after = numbered(newer) ?: return false
    return before.all { (number, page) ->
        val other = after[number] ?: return@all false
        page.fields.all { (name, value) -> holds(value, other.fields[name], name, if (name == "ink") Level.DRAWING else Level.OTHER) }
    }
}

/**
 * A stroke with everything it and its points have. Only a coordinate on the page is taken in the steps of 1/65535 a file
 * keeps it in.
 */
private fun wholeStroke(stroke: JsonValue): String {
    val whole = stroke.deepCopy()
    for (point in (whole as? JsonValue.Obj)?.array("points")?.items.orEmpty()) {
        if (point !is JsonValue.Obj) continue
        for (axis in listOf("x", "y")) {
            val value = point.double(axis)?.takeIf { it in 0.0..1.0 } ?: continue
            point.fields[axis] = jsonString("page ${(value * 65_535).roundToLong()}")
        }
    }
    return stable(whole)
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
