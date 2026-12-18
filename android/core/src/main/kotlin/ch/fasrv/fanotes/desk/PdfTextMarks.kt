package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.parseJson

/**
 * Highlights anchored to a PDF text quote and page, stored in the note.
 * Ported from `fanotes/src/lib/pdfTextMarks.ts`.
 */

const val PDF_MARKS_START = "<!-- fanotes-pdf-marks-v1"
const val PDF_MARKS_END = "-->"
private const val QUOTE_MAX = 400

/**
 * @property nth only this occurrence of the quote on the page (0-based, counted at every start, overlapping ones
 *   included). Null: every occurrence, as marks were stored before. Erasing part of a highlight writes the remaining
 *   parts with it, so a remnant does not light up the same words elsewhere on the page.
 */
data class PdfTextMark(
    val id: String,
    val page: Int,
    val quote: String,
    val kind: String,
    val nth: Int? = null,
    /** `#rrggbb`; null is the default yellow (the first of [PDF_MARK_COLORS]), as marks were stored before. */
    val color: String? = null,
    /**
     * Exact anchor next to [nth]: up to [PDF_CONTEXT_LENGTH] non-space characters of page text just before and after
     * the quote. A reader that splits or orders the page text differently still finds the chosen occurrence by them;
     * [nth] stays for apps that do not know them and as the fallback.
     */
    val pre: String? = null,
    val post: String? = null,
)

/** The colours of the desktop's highlighter; the first one is stored as "no colour". */
val PDF_MARK_COLORS = listOf("#facc15", "#f97316", "#22c55e", "#38bdf8", "#e879f9")
const val PDF_CONTEXT_LENGTH = 16
private val HEX_COLOR = Regex("^#[0-9a-fA-F]{6}$")

fun cleanMarkColor(value: String?): String? = value?.trim()?.takeIf { HEX_COLOR.matches(it) }?.lowercase()

/** The colour to store: the default yellow is no colour. */
private fun storedColor(value: String?): String? = cleanMarkColor(value)?.takeIf { it != PDF_MARK_COLORS[0] }

private fun cleanContext(value: String?, pre: Boolean): String? {
    val text = value?.filterNot { it.isWhitespace() }.orEmpty()
    if (text.isEmpty()) return null
    return if (pre) text.takeLast(PDF_CONTEXT_LENGTH * 2) else text.take(PDF_CONTEXT_LENGTH * 2)
}

/** Where a `<!-- marker {json} -->` block sits. User text inside the JSON may contain `-->`. */
internal data class EmbeddedJsonComment(val start: Int, val jsonStart: Int, val jsonEnd: Int, val end: Int)

/** Port of `locateEmbeddedJsonComment` (`fanotes/src/lib/embeddedJsonComment.ts`). */
internal fun locateEmbeddedJsonComment(source: String, marker: String): EmbeddedJsonComment? {
    val start = source.indexOf(marker)
    if (start < 0) return null
    var index = start + marker.length
    while (index < source.length && source[index].isWhitespace()) index += 1
    if (index >= source.length || source[index] != '{') return null
    val jsonStart = index
    var depth = 0
    var inString = false
    var escape = false
    while (index < source.length) {
        val char = source[index]
        if (inString) {
            when {
                escape -> escape = false
                char == '\\' -> escape = true
                char == '"' -> inString = false
            }
        } else if (char == '"') {
            inString = true
        } else if (char == '{') {
            depth += 1
        } else if (char == '}') {
            depth -= 1
            if (depth == 0) {
                val jsonEnd = index + 1
                var closer = jsonEnd
                while (closer < source.length && source[closer].isWhitespace()) closer += 1
                if (!source.startsWith(PDF_MARKS_END, closer)) return null
                return EmbeddedJsonComment(start, jsonStart, jsonEnd, closer + PDF_MARKS_END.length)
            }
        }
        index += 1
    }
    return null
}

fun readPdfMarks(markdown: String): List<PdfTextMark> {
    val block = locateEmbeddedJsonComment(markdown, PDF_MARKS_START) ?: return emptyList()
    return try {
        val parsed = parseJson(markdown.substring(block.jsonStart, block.jsonEnd)) as? JsonValue.Obj
            ?: return emptyList()
        val marks = parsed.array("marks") ?: return emptyList()
        marks.items.mapNotNull { item ->
            val obj = item as? JsonValue.Obj ?: return@mapNotNull null
            val quote = cleanQuote(obj.string("quote").orEmpty())
            val page = wholePage(obj["page"])
            if (quote.isEmpty() || page == null) return@mapNotNull null
            val rawId = obj.string("id")
            val nth = obj.double("nth")?.takeIf { it.isFinite() && it % 1.0 == 0.0 && it >= 0 && it < 100_000 }?.toInt()
            PdfTextMark(
                id = if (rawId != null && rawId.length < 80) rawId else "mark-$page-${quote.take(12)}",
                page = page,
                quote = quote,
                kind = if (obj.string("kind") == "underline") "underline" else "highlight",
                nth = nth,
                color = cleanMarkColor(obj.string("color")),
                pre = cleanContext(obj.string("pre"), pre = true),
                post = cleanContext(obj.string("post"), pre = false),
            )
        }.take(PDF_MARKS_STORED_MAX)
    } catch (_: Exception) {
        emptyList()
    }
}

/**
 * Safety cap against a damaged or hostile file, far above anything a person marks: reading and writing never drop a
 * mark below it, so a note with many marks keeps all of them when saved.
 */
const val PDF_MARKS_STORED_MAX = 20_000

/**
 * Marks a person can add to one note. Older apps read at most 400 marks of a file and write back only those, so the
 * limit leaves room below that for the pieces erasing makes. A new mark beyond it is refused, never a mark deleted.
 */
const val PDF_MARKS_ADD_MAX = 300

/** True when a mark for this passage fits in the note: a passage that is marked already takes no room. */
fun pdfMarksHaveRoom(marks: List<PdfTextMark>, page: Int, quote: String, nth: Int?): Boolean {
    val cleaned = cleanQuote(quote)
    if (cleaned.isEmpty() || marks.any { it.page == page && it.quote == cleaned && it.nth == nth }) return true
    return marks.size < PDF_MARKS_ADD_MAX
}

fun writePdfMarks(markdown: String, marks: List<PdfTextMark>): String {
    val block = locateEmbeddedJsonComment(markdown, PDF_MARKS_START)
    val start = block?.start ?: markdown.indexOf(PDF_MARKS_START)
    // A block whose JSON does not parse is still replaced, not written a second time.
    val end = block?.end ?: if (start >= 0) markdown.indexOf(PDF_MARKS_END, start).let { if (it < 0) -1 else it + PDF_MARKS_END.length } else -1
    val without = if (start >= 0 && end >= 0) {
        markdown.substring(0, start) + markdown.substring(end)
    } else {
        markdown
    }
    val payload = marks.take(PDF_MARKS_STORED_MAX).mapNotNull { mark ->
        val quote = cleanQuote(mark.quote)
        if (quote.isEmpty()) {
            null
        } else {
            mark.copy(
                quote = quote,
                kind = if (mark.kind == "underline") "underline" else "highlight",
                color = cleanMarkColor(mark.color),
                pre = cleanContext(mark.pre, pre = true),
                post = cleanContext(mark.post, pre = false),
            )
        }
    }
    if (payload.isEmpty()) return without.replace(Regex("""\n{3,}"""), "\n\n")
    val written = "\n$PDF_MARKS_START\n${pdfMarksJson(payload)}\n$PDF_MARKS_END\n"
    return trimTrailingRegexSpace(without) + written
}

/**
 * [nth] pins the mark to one occurrence of the quote on the page; null marks every occurrence (an old mark). [pre] and
 * [post] are the exact anchor (see [PdfTextMark.pre]). The same passage again only changes its colour.
 */
fun addPdfMark(
    marks: List<PdfTextMark>,
    page: Int,
    quote: String,
    kind: String = "highlight",
    nth: Int? = null,
    color: String? = null,
    pre: String? = null,
    post: String? = null,
): List<PdfTextMark> {
    val cleaned = cleanQuote(quote)
    if (cleaned.isEmpty() || page < 1) return marks.toList()
    val safeKind = if (kind == "underline") "underline" else "highlight"
    val safeNth = nth?.takeIf { it >= 0 }
    val stored = storedColor(color)
    val known = marks.firstOrNull { it.page == page && it.quote == cleaned && it.nth == safeNth }
    if (known != null) {
        if (known.color == stored && known.kind == safeKind) return marks.toList()
        return marks.map {
            if (it !== known) it else it.copy(
                kind = safeKind,
                color = stored,
                pre = cleanContext(pre, pre = true) ?: it.pre,
                post = cleanContext(post, pre = false) ?: it.post,
            )
        }
    }
    // Never drop an existing mark to make room: the new one is refused.
    if (marks.size >= PDF_MARKS_ADD_MAX) return marks.toList()
    return (marks + PdfTextMark(
        id = nextPdfMarkId(),
        page = page,
        quote = cleaned,
        kind = safeKind,
        nth = safeNth,
        color = stored,
        pre = cleanContext(pre, pre = true),
        post = cleanContext(post, pre = false),
    ))
}

/** One mark in a new colour (null or the default yellow: back to "no colour"). */
fun recolorPdfMark(marks: List<PdfTextMark>, id: String, color: String?): List<PdfTextMark> {
    val stored = storedColor(color)
    return marks.map { if (it.id == id) it.copy(color = stored) else it }
}

fun removePdfMark(marks: List<PdfTextMark>, id: String): List<PdfTextMark> = marks.filter { it.id != id }

private var pdfMarkSerial = 0

/** Distinct ids within one millisecond too (an unmark writes several pieces at once). */
internal fun nextPdfMarkId(): String {
    pdfMarkSerial = (pdfMarkSerial + 1) % 1_000_000
    return "mark-${System.currentTimeMillis().toString(36)}-${pdfMarkSerial.toString(36)}"
}

fun quotesOnPage(marks: List<PdfTextMark>, page: Int) = marks.filter { it.page == page }.map { it.quote }

internal fun cleanQuote(value: String) = value.replace(Regex("""\s+"""), " ").trim().take(QUOTE_MAX)

private fun wholePage(value: JsonValue?): Int? {
    val number = when (value) {
        is JsonValue.Num -> value.value
        is JsonValue.Str -> value.value.toDoubleOrNull()
        else -> null
    } ?: return null
    if (!number.isFinite() || number < 1 || number > 5_000 || number % 1.0 != 0.0) return null
    return number.toInt()
}

private fun pdfMarksJson(marks: List<PdfTextMark>): String {
    val body = marks.joinToString(",\n") { mark ->
        """    {
      "id": ${escapeJson(mark.id)},
      "page": ${mark.page},
      "quote": ${escapeJson(mark.quote)},
      "kind": ${escapeJson(mark.kind)}${if (mark.nth != null) ",\n      \"nth\": ${mark.nth}" else ""}${if (mark.color != null) ",\n      \"color\": ${escapeJson(mark.color)}" else ""}${if (mark.pre != null) ",\n      \"pre\": ${escapeJson(mark.pre)}" else ""}${if (mark.post != null) ",\n      \"post\": ${escapeJson(mark.post)}" else ""}
    }"""
    }
    return "{\n  \"marks\": [\n$body\n  ]\n}"
}

// Same characters as the regex class \s; a regex "\s+$" is quadratic on long whitespace runs inside a note.
private fun trimTrailingRegexSpace(value: String): String {
    var end = value.length
    while (end > 0 && value[end - 1] in " \t\n\u000B\u000C\r") end -= 1
    return value.substring(0, end)
}
