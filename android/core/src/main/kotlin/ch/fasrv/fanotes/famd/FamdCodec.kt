package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.json.JsonLimits
import ch.fasrv.fanotes.json.JsonLimitException
import ch.fasrv.fanotes.json.JsonParseException
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.jsonNull
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify

/**
 * Sidecar written beside every note. v1 is
 * `<!-- fanotes-famd:v1 chars=N -->` plus N UTF-16 code units of JSON.
 * v2 keeps the markdown in front and packs ink; see [FamdV2].
 * `chars` matches JavaScript `String.length`, which is [String.length] on the JVM.
 */
const val FAMD_SCHEMA = "fanotes-famd-v1"
const val FAMD_EXTENSION = ".famd"
private val PAPER_STYLES = setOf("blank", "dots", "squares", "grid", "lines", "millimeter")
private val HEADER = Regex("""<!--\s*fanotes-famd:v1\s+chars=(\d+)\s*-->\r?\n""")
private val WORKSHEET_MARKER = Regex("""<!--\s*fanotes-worksheet:([a-zA-Z0-9_-]{1,96})\s*-->""")
private val INK_MARKER = Regex("""<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->""")
private const val MAX_JSON_CHARS = MAX_FAMD_PAYLOAD_CHARS

data class FamdDocument(
    val markdown: String,
    /** Null when the file has no companion payload. The object keeps unknown nested fields. */
    val payload: JsonValue.Obj?,
)

fun isPaperStyle(value: String?): Boolean = value != null && value in PAPER_STYLES

fun noteStem(relativePath: String): String = relativePath.replace(Regex("""\.(md|markdown|famd|pdf)$""", RegexOption.IGNORE_CASE), "")

fun companionPath(relativePath: String, extension: String): String = noteStem(relativePath) + extension

fun worksheetIdsFromMarkdown(markdown: String): List<String> =
    WORKSHEET_MARKER.findAll(markdown).map { it.groupValues[1] }.toList()

private val WORKSHEET_ID = Regex("""^[a-zA-Z0-9_-]{1,96}$""")

/** Same attachment rule as `attachWorksheet` in the desktop client. */
fun attachWorksheet(content: String, id: String): String {
    if (!WORKSHEET_ID.matches(id)) return content
    if (id in worksheetIdsFromMarkdown(content)) return content
    val separator = when {
        content.isEmpty() -> ""
        content.endsWith("\n") -> "\n"
        else -> "\n\n"
    }
    return "$content$separator<!-- fanotes-worksheet:$id -->\n"
}

fun worksheetRecordPath(id: String): String? =
    if (WORKSHEET_ID.matches(id)) ".fanotes/worksheets/$id.json" else null

/**
 * The image or PDF next to a worksheet record. Anything outside
 * `.fanotes/worksheets/<id>.<ext>` is refused, including `..`.
 */
fun safeWorksheetSource(id: String, relative: String?): String? {
    if (!WORKSHEET_ID.matches(id)) return null
    val path = relative?.replace('\\', '/')?.trim()?.removePrefix("/") ?: return null
    val pattern = Regex("""^\.fanotes/worksheets/${Regex.escape(id)}\.(?:png|jpe?g|webp|gif|pdf|html)$""")
    return if (pattern.matches(path)) path else null
}

/** Removes one worksheet marker and collapses the blank lines it left behind. */
fun detachWorksheet(content: String, id: String): String {
    if (!WORKSHEET_ID.matches(id)) return content
    // Only the marker goes: blank lines elsewhere stay as written (the desktop `detachWorksheet` does the same).
    return Regex("""(?:\r?\n)*<!--\s*fanotes-worksheet:$id\s*-->\s*""")
        .replace(content) { if (it.range.first == 0) "" else "\n" }
}

/**
 * True when nothing in a note needs a `.famd` sidecar: no ink strokes, worksheets, links, backups, text
 * boxes or annotations, and no paper style other than the default. Page statistics do not count (desktop
 * keeps those in a local store). Mirrors `payloadIsStatsOnly` of the desktop client.
 */
fun payloadIsStatsOnly(payload: JsonValue.Obj?, body: String, hasStrokes: Boolean, paperStyle: String): Boolean {
    if (hasStrokes || worksheetIdsFromMarkdown(body).isNotEmpty()) return false
    if (paperStyle != "dots") return false
    if (payload == null) return true
    if (payload.string("paperStyle").let { it != null && it != "dots" }) return false
    if (inkHasMarks(payload.get("ink"))) return false
    return listOf("worksheets", "noteLinks", "noteBackups", "textFields", "textFieldTombstones", "annotations")
        .none { payload.array(it)?.items.orEmpty().isNotEmpty() }
}

/** `crlf` when most line breaks in [text] are CRLF, otherwise `lf` (same rule as the desktop `detectLineEnding`). */
fun detectLineEnding(text: String): String {
    var crlf = 0
    var lf = 0
    var i = text.indexOf('\n')
    while (i >= 0) {
        if (i > 0 && text[i - 1] == '\r') crlf++ else lf++
        i = text.indexOf('\n', i + 1)
    }
    return if (crlf > lf) "crlf" else "lf"
}

/** CRLF and lone CR become LF, so the editor never sees carriage returns. */
fun toLf(text: String): String = if (text.indexOf('\r') < 0) text else text.replace("\r\n", "\n").replace('\r', '\n')

/** LF text written with the file's own line ending. */
fun applyLineEnding(text: String, ending: String): String =
    if (ending == "crlf") toLf(text).replace("\n", "\r\n") else text

fun noteInkId(markdown: String): String? = INK_MARKER.find(markdown)?.groupValues?.get(1)

/**
 * Same attachment rule as `attachNoteInk` in the desktop client: no blank line before the marker. The marker line is
 * hidden on the desktop, a blank line is not: it pushed a worksheet below the text away from the ink written on it.
 */
fun attachNoteInk(content: String, id: String): String {
    if (noteInkId(content) != null) return content
    val separator = if (content.isEmpty() || content.endsWith("\n")) "" else "\n"
    return "$content$separator<!-- fanotes-ink:$id -->\n"
}

/**
 * The text of a note with worksheets as it reads back after its first save with ink: the ink marker is there and the
 * file's final newline is not. The tablet's paper counts every line above a sheet, so an editor that shows this text
 * from the start keeps the sheet where it is when the note is opened again. Notes without a worksheet stay as they are.
 */
fun withSheetInkMarker(content: String, inkId: String): String =
    if (noteInkId(content) != null || worksheetIdsFromMarkdown(content).isEmpty()) content else attachNoteInk(content, inkId).removeSuffix("\n")

/** [attachWorksheet] for an open note: the text as it reads back after the save (see [withSheetInkMarker]). */
fun attachWorksheetToOpenNote(content: String, id: String, inkId: String): String {
    val attached = attachWorksheet(content, id)
    return if (attached == content) content else withSheetInkMarker(attached, inkId).removeSuffix("\n")
}

private val INK_MARKER_AFTER_BLANK_LINE = Regex("""\n[ \t]*\n<!--\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\s*-->\s*$""")

/**
 * [text] for the save of an editor that took the ink marker out of [stored]. Older versions wrote a blank line before
 * the marker; in a note with a worksheet it stays, because the sheet stands below it and must not move.
 */
fun keepInkMarkerGap(stored: String, text: String): String =
    if (worksheetIdsFromMarkdown(text).isEmpty() || noteInkId(text) != null || !INK_MARKER_AFTER_BLANK_LINE.containsMatchIn(stored)) text
    else text.trimEnd('\n') + "\n\n"

/** A note's text as an editor without the ink marker shows it: the marker and what is empty at the end are taken off. */
fun textWithoutInkMarker(markdown: String): String = INK_MARKER.replace(markdown, "").trimEnd()

/**
 * What to store for [text] from an editor that shows [stored] as [textWithoutInkMarker]. An unedited text stays as it
 * was read: a sheet inserted below the ink marker must not move away from the ink on it. In an edited text the marker
 * goes back on its own line when the text on one side of it is unchanged; otherwise the save adds it at the end.
 */
fun noteTextForSave(stored: String, text: String): String {
    if (text == textWithoutInkMarker(stored)) return stored
    if (worksheetIdsFromMarkdown(text).isEmpty() || noteInkId(text) != null) return text
    val marker = INK_MARKER.find(stored)
    val rest = if (marker == null) stored else stored.substring(marker.range.last + 1)
    val below = rest.trimEnd()
    if (below.isEmpty()) return keepInkMarkerGap(stored, text)
    val end = if (text.last().isWhitespace()) "" else rest.substring(below.length)
    if (marker == null) return text + end
    val above = stored.substring(0, marker.range.first)
    // The marker's line is empty in the editor. Something typed on it keeps that line, never the hidden marker's.
    if (text.startsWith(above) && text.startsWith("\n", above.length)) return above + marker.value + text.substring(above.length) + end
    val head = text.removeSuffix(below)
    if (below.startsWith("\n") && head.length < text.length && (head.isEmpty() || head.endsWith("\n"))) return head + marker.value + below + end
    return keepInkMarkerGap(stored, text)
}

fun stripFamdPayload(source: String): String {
    if (source.isEmpty()) return ""
    var text = source
    val cut = if (text.contains("fanotes-famd:")) payloadCutIndexAny(text) else -1
    if (cut >= 0) text = text.substring(0, cut)
    return finishFamdStrip(text)
}

/** The note text in front of a payload cut ([text] ends where the payload header began). */
internal fun finishFamdStrip(cutText: String): String {
    // A byte order mark counts as trailing whitespace here, as it does for the desktop `\s`.
    val text = cutText.trimEnd { it.isWhitespace() || it == '\uFEFF' }
    if (isFamdSidecarJson(text)) return ""
    // The legacy sidecar is the last JSON object that starts a line. Earlier lines of the prose may start with `{` too,
    // so the candidates are tried from the end (at most 64), as the desktop `stripFamdPayload` does. Each try parses
    // one tail, and a tail without the schema marker is rejected before parsing.
    if (!text.endsWith('}')) return text
    var from = text.length
    for (tries in 0 until 64) {
        val at = text.lastIndexOf("\n{", from - 1)
        if (at < 0) break
        if (isFamdSidecarJson(text.substring(at + 1))) return text.substring(0, at).trimEnd()
        from = at
    }
    return text
}

private fun isFamdSidecarJson(value: String): Boolean {
    val trimmed = value.trim()
    if (!trimmed.startsWith("{") || !trimmed.contains(FAMD_SCHEMA)) return false
    return try {
        (parseJson(trimmed) as? JsonValue.Obj)?.string("schema") == FAMD_SCHEMA
    } catch (_: JsonParseException) {
        false
    }
}

fun parseFamd(
    source: String,
    unpackPoints: Boolean = true,
    limits: JsonLimits = JsonLimits(),
): FamdDocument {
    val markdown = stripFamdPayload(source)
    if (source.isEmpty()) return FamdDocument("", null)
    if (isActiveV2(source)) return FamdDocument(markdown, readV2Payload(source, unpackPoints, limits))
    // The header strip cuts at: one rule for where the payload starts.
    val headerAt = lastRealHeader(source, 1, stringProbe(source))
    if (headerAt < 0) return FamdDocument(markdown, null)
    val match = HEADER.toPattern().matcher(source).region(headerAt, minOf(source.length, headerAt + 1024))
    if (!match.lookingAt()) return FamdDocument(markdown, null)
    val length = match.group(1).toIntOrNull() ?: return FamdDocument(markdown, null)
    if (length < 2 || length > MAX_JSON_CHARS) return FamdDocument(markdown, null)
    val start = match.end()
    if (start + length > source.length) return FamdDocument(markdown, null)
    val json = source.substring(start, start + length)
    if (json.length != length) return FamdDocument(markdown, null)
    val parsed = try {
        parseJson(json, limits) as? JsonValue.Obj
    } catch (error: JsonLimitException) {
        throw error
    } catch (_: JsonParseException) {
        null
    } ?: return FamdDocument(markdown, null)
    if (parsed.string("schema") != FAMD_SCHEMA) return FamdDocument(markdown, null)
    return FamdDocument(markdown, parsed)
}

fun emptyFamdPayload(updatedAt: String): JsonValue.Obj = jsonObject(
    "schema" to jsonString(FAMD_SCHEMA),
    "updatedAt" to jsonString(updatedAt),
    "ink" to jsonNull(),
    "worksheets" to jsonArray(),
)

private fun jsonObject(vararg pairs: Pair<String, JsonValue>) = JsonValue.Obj().also { obj ->
    for ((key, value) in pairs) obj.fields[key] = value
}

/**
 * Rebuilds the payload in the desktop key order: schema, updatedAt, ink,
 * worksheets, then paper style, note links, backups, page stats and text
 * fields. Nested objects are copied through. `encoding` defaults to v1 so an
 * existing file is not migrated by an ordinary save. New notes pass `"v2"`.
 */
fun serializeFamd(markdown: String, payload: JsonValue.Obj, encoding: String = "v1"): String {
    // An editing payload carries its ink as a shell without strokes (see INK_HELD_KEY): writing it as is would store
    // the note without its handwriting. Only NoteStore's writer may write such a payload, with the document's strokes.
    if ((payload["ink"] as? JsonValue.Obj)?.fields?.containsKey(INK_HELD_KEY) == true) {
        throw IllegalStateException("famd payload without its strokes (ink shell) must not be written")
    }
    val body = stripFamdPayload(markdown)
    val next = famdPayloadFor(body, payload)
    // v2 packs points into a 0–1 grid of fixed fields; a note it cannot hold exactly is written as v1 instead.
    if (encoding == "v2" && v2PacksLosslessly(next["ink"])) return encodeV2Document(body, next)
    val json = next.stringify()
    requirePayloadFits(json)
    val marker = "<!-- fanotes-famd:v1 chars=${json.length} -->\n$json\n"
    return if (body.isEmpty()) marker else "$body\n\n$marker"
}

/** The payload object [serializeFamd] writes for [payload] (desktop key order; [body] is the note text). */
internal fun famdPayloadFor(body: String, payload: JsonValue.Obj): JsonValue.Obj {
    val worksheets = payload.array("worksheets")?.items
        ?.mapNotNull { (it as? JsonValue.Str)?.value }
        ?.filter { Regex("""^[a-zA-Z0-9_-]{1,96}$""").matches(it) }
        .orEmpty()
    val fromBody = worksheetIdsFromMarkdown(body)
    val worksheetValues = (if (worksheets.isNotEmpty()) worksheets else fromBody)
        .map { jsonString(it) }
    val next = JsonValue.Obj()
    next.put("schema", jsonString(FAMD_SCHEMA))
    val updatedAt = payload.string("updatedAt")?.takeIf { it.isNotBlank() } ?: isoNow()
    next.put("updatedAt", jsonString(updatedAt))
    val ink = payload.obj("ink")
    next.put("ink", ink ?: jsonNull())
    next.put("worksheets", JsonValue.Arr(worksheetValues.toMutableList()))
    val paper = payload.string("paperStyle")
    if (isPaperStyle(paper)) next.put("paperStyle", jsonString(paper!!))
    copyIfArray(payload, next, "noteLinks")
    copyIfArray(payload, next, "noteBackups")
    payload["pageStats"]?.let { stats ->
        if (stats is JsonValue.Obj) next.put("pageStats", stats)
    }
    copyIfArray(payload, next, "textFields")
    // Boxes deleted on desktop; desktop uses them to tell a stale edit from a box that never existed.
    copyIfArray(payload, next, "textFieldTombstones")
    // Desktop study annotations (callouts, stamps, images, measures): carried through untouched.
    copyIfArray(payload, next, "annotations")
    // Every other top-level key (pdfFrame, officeSource, and whatever a newer desktop adds) belongs to another
    // client: carried through untouched, after the keys above, as the desktop serializer orders them.
    for ((key, value) in payload.fields) {
        if (key !in OWNED_PAYLOAD_KEYS && key != "__proto__") next.put(key, value)
    }
    return next
}

internal val OWNED_PAYLOAD_KEYS = setOf(
    "schema", "updatedAt", "ink", "worksheets", "paperStyle", "noteLinks", "noteBackups",
    "pageStats", "textFields", "textFieldTombstones", "annotations",
)

private fun copyIfArray(from: JsonValue.Obj, to: JsonValue.Obj, key: String) {
    val value = from[key] as? JsonValue.Arr ?: return
    if (value.items.isEmpty()) return
    to.put(key, value)
}

fun isoNow(epochMs: Long = System.currentTimeMillis()): String {
    val instant = java.time.Instant.ofEpochMilli(epochMs)
    return java.time.format.DateTimeFormatter.ISO_INSTANT.format(instant)
}
