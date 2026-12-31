package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.json.JsonLimits
import ch.fasrv.fanotes.json.JsonLimitException
import ch.fasrv.fanotes.json.JsonParseException
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNull
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.json.shape
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.CRC32

/**
 * Compact companion (`fanotes-famd:v2`). Markdown stays in front of the
 * header. Points are 36 little-endian bytes (coordinates, pressure, time, and
 * tilt), then a JSON-safe base-85. A shared pointer type is stored once.
 * A bad length or CRC throws instead of looking like an empty note.
 */
const val FAMD_V2_SCHEMA = "fanotes-famd-v2"
private const val FAMD_V2_TOKEN = "fanotes-famd:v2"
private const val POINT_STRIDE = 36
private val PACKED_POINT_KEYS = setOf("x", "y", "t", "pressure", "tiltX", "tiltY", "pointerType")
internal val PACKED_STROKE_KEYS = setOf("points", "famdPts", "famdPtExtra", "famdPtr", "famdPtrList", "famdPtrIdx")
private const val MAX_PAYLOAD_CHARS = MAX_FAMD_PAYLOAD_CHARS
internal const val FAMD85 =
    "!#\$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvw"

class FamdCorruptException(message: String) : IllegalArgumentException(message)

internal val FAMD85_INDEX = IntArray(128) { -1 }.also { table ->
    check(FAMD85.length == 85)
    FAMD85.forEachIndexed { index, char -> table[char.code] = index }
}

private val V2_HEADER_PATTERN =
    Regex("""^<!--\s*fanotes-famd:v2\s+chars=(\d+)\s+crc=([0-9a-fA-F]{8})\s*-->\r?\n""").toPattern()
private const val V2_HEADER_MAX_CHARS = 1024

fun crcHex(text: String): String {
    val crc = CRC32()
    crc.update(text.toByteArray(Charsets.UTF_8))
    return "%08x".format(crc.value)
}

fun famdEncodingForSave(existing: String?): String {
    if (existing.isNullOrEmpty()) return "v2"
    if (isActiveV2(existing)) return "v2"
    if (existing.contains("fanotes-famd:v1")) return "v1"
    return "v2"
}

fun isActiveV2(source: String): Boolean {
    if (source.isEmpty()) return false
    val (v1, v2) = markerRank(source, stringProbe(source))
    return v2 >= 0 && v2 > v1
}

fun v2CutIndex(source: String): Int {
    if (!source.contains(FAMD_V2_TOKEN)) return -1
    return payloadCutIndex(source, 2)
}

/** [payloadCutIndex] for both versions: a header whose payload checks out wins over a damaged-looking line of the other. */
internal fun payloadCutIndexAny(source: String): Int {
    val probe = stringProbe(source)
    val h1 = lastHeader(source, 1, probe)
    val h2 = lastHeader(source, 2, probe)
    val at = when {
        outranks(h1, h2) -> h1.at
        outranks(h2, h1) -> h2.at
        else -> maxOf(h1.at, h2.at)
    }
    return if (at > 0 && source[at - 1] == '\n') at - 1 else at
}

/** Where the trailing payload of [version] (1 or 2) starts (the newline before its header, if any), or -1. */
internal fun payloadCutIndex(source: String, version: Int): Int {
    val at = lastRealHeader(source, version, stringProbe(source))
    return if (at > 0 && source[at - 1] == '\n') at - 1 else at
}

private const val ANY_TOKEN = "fanotes-famd:v"

/**
 * Where the payload of a format after v2 starts in the text of a `.famd` (its header, on a line of its own, is the last one of
 * all), or -1. Only for a `.famd` whose payload was not understood: a note may write about such a line.
 */
internal fun newerPayloadIndex(source: String): Int {
    val token = source.lastIndexOf(ANY_TOKEN)
    if (token < 0) return -1
    val version = source.substring(token + ANY_TOKEN.length).takeWhile { it in '0'..'9' }
    if (version.length > 6 || (version.toIntOrNull() ?: 0) <= 2) return -1
    val opener = source.substring(0, token).trimEnd()
    val at = opener.length - 4
    return if (opener.endsWith("<!--") && (at == 0 || source[at - 1] == '\n' || source[at - 1] == '\uFEFF')) at else -1
}

private val HEADER_OPENERS = arrayOf(
    Regex("""<!--\s*fanotes-famd:v1\b""").toPattern(),
    Regex("""<!--\s*fanotes-famd:v2\b""").toPattern(),
)
private val HEADER_LINES = arrayOf(
    Regex("""<!--\s*fanotes-famd:v1\s+chars=(\d+)\s*-->\r?\n""").toPattern(),
    V2_HEADER_PATTERN,
)
private const val HEADER_LINE_MAX = 1024
private const val SCHEMA_LINE = "{\"schema\":\"fanotes-famd-v"

/**
 * How [lastRealHeader] reads a file: [unitsEnd] is where `length` UTF-16 units of payload starting at `start` end, or
 * null when the file ends first; [vouches] decides, for a payload that has text after it, whether it still is one.
 * [bomUnits] is how many characters a UTF-8 byte order mark takes in the view (1 for a String, 3 for the Latin-1 view
 * of raw bytes).
 */
internal class HeaderProbe(
    val unitsEnd: (start: Int, length: Int) -> Int?,
    val vouches: (version: Int, start: Int, end: Int, crc: String?) -> Boolean,
    val bomUnits: Int = 1,
)

internal fun stringProbe(source: String) = HeaderProbe(
    unitsEnd = { start, length -> if (start.toLong() + length <= source.length) start + length else null },
    vouches = { version, start, end, crc ->
        val json = source.substring(start, end)
        if (version == 2) crcHex(json).equals(crc, ignoreCase = true) else jsonHasSchema(json, FAMD_SCHEMA)
    },
)

internal fun jsonHasSchema(json: String, schema: String): Boolean = try {
    (parseJson(json) as? JsonValue.Obj)?.string("schema") == schema
} catch (_: Exception) {
    false
}

/** Length of a byte order mark that starts at [at] (0 when there is none). */
private fun bomLength(source: CharSequence, at: Int, bomUnits: Int): Int = when {
    bomUnits == 1 -> if (at < source.length && source[at] == '\uFEFF') 1 else 0
    at + 2 < source.length && source[at] == '\u00EF' && source[at + 1] == '\u00BB' && source[at + 2] == '\u00BF' -> 3
    else -> 0
}

/**
 * Only ASCII whitespace and a byte order mark count as blank after a header or a payload (the same rule as the
 * desktop `blankFrom`; `isWhitespace` and the JS `\s` differ on a few characters). Stops at the first other character.
 */
private fun blankFrom(source: CharSequence, from: Int, bomUnits: Int): Boolean {
    var index = from
    while (index < source.length) {
        val c = source[index]
        if (c == ' ' || c in '\t'..'\r') {
            index++
            continue
        }
        val bom = bomLength(source, index, bomUnits)
        if (bom == 0) return false
        index += bom
    }
    return true
}

private fun oneLineFrom(source: CharSequence, from: Int, bomUnits: Int): Boolean {
    var index = from
    while (index < source.length && source[index] != '\n') index++
    return blankFrom(source, index, bomUnits)
}

/** A header starts a line; a byte order mark in front of the file does not hide the first line. */
private fun startsLine(source: CharSequence, at: Int, bomUnits: Int): Boolean =
    at == 0 || source[at - 1] == '\n' || (at == bomUnits && bomLength(source, 0, bomUnits) == bomUnits)

/** What [classifyOpener] found: [kind] is [KIND_PAYLOAD], [KIND_DAMAGED] or 0 (text); [verify] tells whether it is a complete payload that checks out (only called when that decides between two headers). */
private class OpenerKind(val kind: Int, val verify: () -> Boolean = { false })

private const val KIND_PAYLOAD = 2
private const val KIND_DAMAGED = 1
private val TEXT = OpenerKind(0)
private val DAMAGED = OpenerKind(KIND_DAMAGED)

/**
 * How the line-start opener at [at] (already known to be `<!-- fanotes-famd:vN`) relates to a payload: [KIND_PAYLOAD]
 * for a complete one, one cut short, or one with damage in the payload itself, [KIND_DAMAGED] for a header that is not
 * valid but carries a sign of damage, 0 for text. A damaged header is not text: reading it must fail (or hide it) so a
 * save never writes the payload into the note body. A header that is not valid is damaged when the next line starts
 * the payload JSON, when a v2 line names `crc=`/`chars=` (only a writer or its damage does), or when nothing but
 * whitespace follows it. Anything else is text the user typed. Same rule as the desktop `classifyOpener`.
 */
private fun classifyOpener(source: CharSequence, at: Int, version: Int, probe: HeaderProbe): OpenerKind {
    val limit = minOf(source.length, at + HEADER_LINE_MAX)
    val matcher = HEADER_LINES[version - 1].matcher(source).region(at, limit)
    if (matcher.lookingAt()) {
        val length = matcher.group(1).toLongOrNull()
        val jsonStart = matcher.end()
        if (length != null && length >= 2 && length <= Int.MAX_VALUE && jsonStart < source.length && source[jsonStart] == '{') {
            val end = probe.unitsEnd(jsonStart, length.toInt())
            val crc = if (version == 2) matcher.group(2) else null
            if (end == null) return OpenerKind(KIND_PAYLOAD)
            val vouches = { source[end - 1] == '}' && probe.vouches(version, jsonStart, end, crc) }
            if (blankFrom(source, end, probe.bomUnits)) return OpenerKind(KIND_PAYLOAD, vouches)
            // Text after the payload: appended by an outside tool (the payload still checks out), or the payload is
            // damaged. The payload is one line, so a header followed by one line is damage, not prose.
            if (oneLineFrom(source, jsonStart, probe.bomUnits)) return OpenerKind(KIND_PAYLOAD, vouches)
            if (probe.vouches(version, jsonStart, end, crc)) return OpenerKind(KIND_PAYLOAD) { true }
        }
    }
    var lineEnd = at
    while (lineEnd < limit && source[lineEnd] != '\n') lineEnd++
    val line = source.subSequence(at, lineEnd).toString()
    val named = version == 2 && (line.contains("crc=") || line.contains("chars="))
    if (lineEnd == limit) {
        // No line end within the window: the file ends inside the header line, or the line is not one.
        return if (limit == source.length || named) DAMAGED else TEXT
    }
    if (named) return DAMAGED
    val next = lineEnd + 1
    return if (source.regionMatches(next, SCHEMA_LINE, 0, SCHEMA_LINE.length) || blankFrom(source, next, probe.bomUnits)) DAMAGED else TEXT
}

/** Where a header was found and how sure: 2 its payload checks out, 1 payload-shaped, 0 damage signs only. */
internal class HeaderHit(val at: Int, strengthOf: () -> Int) {
    constructor(at: Int, strength: Int) : this(at, { strength })

    val strength: Int by lazy(strengthOf)
}

/** [a] is a header that checks out and [b] a weaker one: both exist, and only then is the strength worked out. */
private fun outranks(a: HeaderHit, b: HeaderHit) = a.at >= 0 && b.at >= 0 && a.strength > b.strength

private const val MANGLED_LEAD_MAX = 8
private val MANGLED_HEADER = arrayOf(
    Regex("""^fanotes-famd:v1[ \t]+chars=([0-9]+)([ \t]+crc=[0-9a-fA-F]{8})?[ \t]*(-->)?[ \t\r]*$"""),
    Regex("""^fanotes-famd:v2[ \t]+chars=([0-9]+)([ \t]+crc=[0-9a-fA-F]{8})?[ \t]*(-->)?[ \t\r]*$"""),
)

private fun isAsciiAlnum(c: Char) = c in '0'..'9' || c in 'A'..'Z' || c in 'a'..'z'

/**
 * The `chars=` of a mangled header line, or -1 when the line is not one. After up to [MANGLED_LEAD_MAX] leading
 * characters that are not ASCII letters or digits (`!--`, `<!-`, a BOM, NBSP, ...) the line must be exactly
 * `fanotes-famd:vN chars=<digits>[ crc=<8 hex>][ -->]`: prose that merely names the token, or quotes a header in
 * inline code, does not match. Explicit ASCII sets, the same as the desktop.
 */
private fun mangledHeaderChars(line: String, version: Int): Long {
    var lead = 0
    while (lead < line.length && !isAsciiAlnum(line[lead])) lead++
    if (lead > MANGLED_LEAD_MAX) return -1
    val match = MANGLED_HEADER[version - 1].matchEntire(line.substring(lead)) ?: return -1
    val length = match.groupValues[1].toLongOrNull() ?: return -1
    return if (length >= 2) length else -1
}

/**
 * A mangled header line (`<!- fanotes-famd:v2 chars=5 crc=...`, or `!-- ...` with the `<` lost) directly followed by
 * the payload's JSON line. The payload is there and its header is damaged, however the opener got mangled, so no
 * particular opener is required. But the line must be a header ([mangledHeaderChars]) AND the next line must be the
 * payload it announces: exactly `chars=` characters long, or the file ends before that many are there (truncation).
 * Anything else, prose that names the token above a JSON line included, is text. Returns the start of the line, or -1.
 * Same rule as the desktop.
 */
private fun mangledOpenerStart(source: CharSequence, version: Int, probe: HeaderProbe): Int {
    val marker = "\n$SCHEMA_LINE"
    var at = source.lastIndexOf(marker)
    while (at >= 0) {
        var lineStart = at
        while (lineStart > 0 && source[lineStart - 1] != '\n') lineStart--
        if (at - lineStart <= HEADER_LINE_MAX) {
            val length = mangledHeaderChars(source.subSequence(lineStart, at).toString(), version)
            if (length in 2..Int.MAX_VALUE) {
                val jsonStart = at + 1
                var lineEnd = jsonStart
                while (lineEnd < source.length && source[lineEnd] != '\n') lineEnd++
                val jsonEnd = probe.unitsEnd(jsonStart, length.toInt())
                if (jsonEnd == null || jsonEnd == lineEnd || (jsonEnd == lineEnd - 1 && source[jsonEnd] == '\r')) return lineStart
            }
        }
        if (at == 0) break
        at = source.lastIndexOf(marker, at - 1)
    }
    return -1
}

/**
 * Start of a `<!-- fanotes-famd:v2` header that lost the newline before it ("Text.<!-- ... -->") and whose payload
 * checks out (length and CRC), or -1. Only a verified one is a real header: prose can name an opener mid-line.
 */
private fun midLineV2Start(source: CharSequence, probe: HeaderProbe): Int {
    var at = source.lastIndexOf(FAMD_V2_TOKEN)
    while (at >= 0) {
        var open = at
        while (open > 0 && source[open - 1].let { it == ' ' || it in '\t'..'\r' }) open--
        open -= 4
        if (open > 0 && source.regionMatches(open, "<!--", 0, 4) && !startsLine(source, open, probe.bomUnits)) {
            val matcher = HEADER_LINES[1].matcher(source).region(open, minOf(source.length, open + HEADER_LINE_MAX))
            if (matcher.lookingAt()) {
                val length = matcher.group(1).toLongOrNull()
                val jsonStart = matcher.end()
                if (length != null && length >= 2 && length <= Int.MAX_VALUE && jsonStart < source.length && source[jsonStart] == '{') {
                    val end = probe.unitsEnd(jsonStart, length.toInt())
                    if (end != null && probe.vouches(2, jsonStart, end, matcher.group(2))) return open
                }
            }
        }
        if (at == 0) break
        at = source.lastIndexOf(FAMD_V2_TOKEN, at - 1)
    }
    return -1
}

/**
 * The trailing header of [version] (1 or 2): the last line-start opener that belongs to a payload (see
 * [classifyOpener]), or -1. Prose that names the token, or a header line typed into the note, is user text. The
 * payload JSON never holds a raw newline, so a header inside a text box is not one either. A header that is only
 * damaged gives way to an earlier one whose payload fully verifies: text appended after a real payload is not the
 * payload.
 */
internal fun lastHeader(source: CharSequence, version: Int, probe: HeaderProbe): HeaderHit {
    val opener = HEADER_OPENERS[version - 1]
    var damaged = -1
    var at = source.lastIndexOf("<!--")
    while (at >= 0) {
        if (startsLine(source, at, probe.bomUnits)) {
            val limit = minOf(source.length, at + HEADER_LINE_MAX)
            if (opener.matcher(source).region(at, limit).lookingAt()) {
                val found = classifyOpener(source, at, version, probe)
                if (found.kind == KIND_PAYLOAD && (damaged < 0 || found.verify())) return HeaderHit(at) { if (found.verify()) 2 else 1 }
                if (found.kind == KIND_DAMAGED && damaged < 0) damaged = at
            }
        }
        if (at == 0) break
        at = source.lastIndexOf("<!--", at - 1)
    }
    if (version == 2) {
        val midLine = midLineV2Start(source, probe)
        if (midLine >= 0) return HeaderHit(midLine, 2)
    }
    return HeaderHit(if (damaged >= 0) damaged else mangledOpenerStart(source, version, probe), 0)
}

internal fun lastRealHeader(source: CharSequence, version: Int, probe: HeaderProbe): Int = lastHeader(source, version, probe).at

/** The last `<!-- fanotes-famd:vN` opener that does not start its line (a damaged header), as the token index. */
internal fun lastOpenerToken(source: CharSequence, token: String): Int {
    var at = source.lastIndexOf(token)
    while (at >= 0) {
        var open = at
        while (open > 0 && source[open - 1].isWhitespace()) open--
        open -= 4
        if (open > 0 && source.regionMatches(open, "<!--", 0, 4) && source[open - 1] != '\n') return at
        if (at == 0) break
        at = source.lastIndexOf(token, at - 1)
    }
    return -1
}

/** (v1, v2) marker positions: a real header wins; a damaged mid-line opener counts only when no header exists. */
internal fun markerRank(source: CharSequence, probe: HeaderProbe): Pair<Int, Int> {
    val h1 = lastHeader(source, 1, probe)
    val h2 = lastHeader(source, 2, probe)
    // A header whose payload checks out is not shadowed by a damaged-looking line of the other version.
    val v1 = if (outranks(h2, h1)) -1 else h1.at
    val v2 = if (outranks(h1, h2)) -1 else h2.at
    if (v1 >= 0 || v2 >= 0) return v1 to v2
    return lastOpenerToken(source, "fanotes-famd:v1") to lastOpenerToken(source, FAMD_V2_TOKEN)
}

fun readV2Payload(
    source: String,
    unpackPoints: Boolean = true,
    limits: JsonLimits = JsonLimits(),
): JsonValue.Obj {
    val located = locateV2(source) ?: throw FamdCorruptException("missing famd v2 header")
    if (located.jsonStart + located.length > source.length) throw FamdCorruptException("truncated famd v2 payload")
    val json = source.substring(located.jsonStart, located.jsonStart + located.length)
    if (json.length != located.length) throw FamdCorruptException("truncated famd v2 payload")
    if (crcHex(json) != located.crc) throw FamdCorruptException("famd v2 checksum")
    val parsed = try {
        parseJson(json, limits) as? JsonValue.Obj
    } catch (error: JsonLimitException) {
        throw error
    } catch (_: JsonParseException) {
        null
    } ?: throw FamdCorruptException("famd v2 json")
    if (parsed.string("schema") != FAMD_V2_SCHEMA) throw FamdCorruptException("famd v2 schema")
    val ink = parsed["ink"]
    // Blank notes and a reused guest document store ink as null or an empty
    // stroke list. Validating or unpacking that allocates nothing useful.
    if (ink != null && inkHasMarks(ink)) {
        if (unpackPoints) parsed.put("ink", unpackInk(ink)) else validatePackedInk(ink)
    }
    parsed.put("schema", jsonString(FAMD_SCHEMA))
    return parsed
}

fun encodeV2Document(body: String, payload: JsonValue.Obj): String {
    payload.shape() // Reject cycles/depth/size before packing allocates buffers.
    val json = v2StoredPayload(payload).stringify()
    // Every reader refuses a longer payload: writing it would leave a file nobody can open.
    requirePayloadFits(json)
    val header = "<!-- fanotes-famd:v2 chars=${json.length} crc=${crcHex(json)} -->\n"
    return if (body.isEmpty()) "$header$json\n" else "$body\n\n$header$json\n"
}

/** The stored v2 payload object for [payload]: v2 schema, packed ink, the other keys in their order. */
internal fun v2StoredPayload(payload: JsonValue.Obj): JsonValue.Obj {
    val stored = JsonValue.Obj()
    stored.put("schema", jsonString(FAMD_V2_SCHEMA))
    stored.put("updatedAt", payload["updatedAt"] ?: jsonString(isoNow()))
    stored.put("ink", packInk(payload["ink"]))
    stored.put("worksheets", payload["worksheets"] ?: JsonValue.Arr())
    val paper = payload.string("paperStyle")
    if (isPaperStyle(paper)) stored.put("paperStyle", jsonString(paper!!))
    copyArray(payload, stored, "noteLinks")
    copyArray(payload, stored, "noteBackups")
    val stats = payload["pageStats"]
    if (stats is JsonValue.Obj) stored.put("pageStats", stats)
    copyArray(payload, stored, "textFields")
    copyArray(payload, stored, "textFieldTombstones")
    copyArray(payload, stored, "annotations")
    // Keys of other clients (pdfFrame, officeSource, newer ones) are carried through as they are.
    for ((key, value) in payload.fields) if (key !in OWNED_PAYLOAD_KEYS) stored.put(key, value)
    return stored
}

private data class LocatedV2(val cut: Int, val jsonStart: Int, val length: Int, val crc: String)

private fun locateV2(source: String): LocatedV2? {
    val probe = stringProbe(source)
    var start = lastRealHeader(source, 2, probe)
    if (start < 0) {
        // A real v1 header means a v1 note; a token elsewhere is plain text.
        if (lastRealHeader(source, 1, probe) >= 0) return null
        val tokenAt = lastOpenerToken(source, FAMD_V2_TOKEN)
        if (tokenAt < 0) return null
        start = source.lastIndexOf("<!--", tokenAt)
        if (start < 0) throw FamdCorruptException("truncated famd v2 header")
    }
    // Only the header line is matched. Copying the rest of the file (up to 32 Mi chars of payload) for it cost a
    // second copy of the whole note on every parse.
    val matcher = V2_HEADER_PATTERN.matcher(source)
    matcher.region(start, minOf(source.length, start + V2_HEADER_MAX_CHARS))
    if (!matcher.lookingAt()) throw FamdCorruptException("truncated famd v2 header")
    val length = matcher.group(1).toIntOrNull() ?: throw FamdCorruptException("famd v2 length")
    if (length < 2 || length > MAX_PAYLOAD_CHARS) throw FamdCorruptException("famd v2 length")
    val cut = if (start > 0 && source[start - 1] == '\n') start - 1 else start
    return LocatedV2(cut, matcher.end(), length, matcher.group(2).lowercase())
}

private fun copyArray(from: JsonValue.Obj, to: JsonValue.Obj, key: String) {
    val value = from[key] as? JsonValue.Arr ?: return
    if (value.items.isEmpty()) return
    to.put(key, value)
}

private fun encode85(bytes: ByteArray): String {
    if (bytes.size % 4 != 0) throw FamdCorruptException("famd v2 point block length")
    val out = StringBuilder(bytes.size / 4 * 5)
    var index = 0
    while (index < bytes.size) {
        var value = ((bytes[index].toLong() and 0xFF) shl 24) or
            ((bytes[index + 1].toLong() and 0xFF) shl 16) or
            ((bytes[index + 2].toLong() and 0xFF) shl 8) or
            (bytes[index + 3].toLong() and 0xFF)
        val chars = CharArray(5)
        for (digit in 4 downTo 0) {
            chars[digit] = FAMD85[(value % 85).toInt()]
            value /= 85
        }
        out.append(chars)
        index += 4
    }
    return out.toString()
}

/**
 * How deep [inkHasMarks] looks: a collapsed subsection parks its strokes eight levels under the famd payload, and the
 * desktop searches 24 levels (`inkHasMarks` in `famd.ts`). A shallower search calls a note with only such strokes empty.
 */
private const val INK_MARKS_MAX_DEPTH = 24

/** True when packed strokes, loose points, or figures hold marks. Null and empty ink do not. */
fun inkHasMarks(value: JsonValue?, depth: Int = 0): Boolean {
    if (value == null || depth > INK_MARKS_MAX_DEPTH) return false
    return when (value) {
        is JsonValue.Arr -> value.items.any { inkHasMarks(it, depth + 1) }
        is JsonValue.Obj -> {
            // A note's ink shell: the strokes are held by its InkDocument (see INK_HELD_KEY).
            if (value.bool(INK_HELD_KEY) == true) return true
            val packed = value.string("famdPts")
            if (!packed.isNullOrEmpty()) return true
            val points = value.array("points")
            if (points != null && points.items.isNotEmpty()) return true
            val figures = value.array("figurePaths")
            if (figures != null && figures.items.isNotEmpty()) return true
            val strokes = value.array("strokes")
            if (strokes != null && strokes.items.any { inkHasMarks(it, depth + 1) }) return true
            inkHasMarks(value["ink"], depth + 1) || inkHasMarks(value["hidden"], depth + 1) || inkHasMarks(value["sections"], depth + 1)
        }
        else -> false
    }
}

/** Same packed-block checks as unpacking, without allocating bytes or point maps. */
private fun validate85(value: String, word: (Long, Int) -> Unit = { _, _ -> }) {
    if (value.length % 5 != 0) throw FamdCorruptException("famd v2 point block")
    var index = 0
    while (index < value.length) {
        var number = 0L
        for (digit in 0 until 5) {
            val code = value[index + digit].code
            val decoded = if (code < 128) FAMD85_INDEX[code] else -1
            if (decoded < 0) throw FamdCorruptException("famd v2 point block")
            number = number * 85 + decoded
        }
        if (number > 0xFFFFFFFFL) throw FamdCorruptException("famd v2 point block")
        word(number, index / 5 * 4)
        index += 5
    }
}

private fun validatePackedInk(ink: JsonValue) {
    val strokes = (ink as? JsonValue.Obj)?.array("strokes") ?: return
    for (stroke in strokes.items) {
        val obj = stroke as? JsonValue.Obj ?: continue
        val packed = obj.string("famdPts") ?: continue
        if (packed.length % 45 != 0) throw FamdCorruptException("famd v2 point block length")
        validate85(packed)
        val count = packed.length / 45
        val list = obj.array("famdPtrList")
        val indices = obj.string("famdPtrIdx")
        if (list != null && indices != null) {
            if (indices.length / 5 * 4 < count) throw FamdCorruptException("famd v2 pointer index")
            validate85(indices) { number, offset ->
                for (byte in 0 until minOf(4, count - offset)) {
                    val code = ((number ushr (24 - byte * 8)) and 0xFF).toInt()
                    if (code != 255 && list.items.getOrNull(code) !is JsonValue.Str) throw FamdCorruptException("famd v2 pointer index")
                }
            }
        }
    }
}

internal fun decode85(value: String): ByteArray {
    if (value.length % 5 != 0) throw FamdCorruptException("famd v2 point block")
    val bytes = ByteArray(value.length / 5 * 4)
    var index = 0
    var offset = 0
    while (index < value.length) {
        var number = 0L
        for (digit in 0 until 5) {
            val code = value[index + digit].code
            val decoded = if (code < 128) FAMD85_INDEX[code] else -1
            if (decoded < 0) throw FamdCorruptException("famd v2 point block")
            number = number * 85 + decoded
        }
        if (number > 0xFFFFFFFFL) throw FamdCorruptException("famd v2 point block")
        bytes[offset] = (number ushr 24).toByte()
        bytes[offset + 1] = (number ushr 16).toByte()
        bytes[offset + 2] = (number ushr 8).toByte()
        bytes[offset + 3] = number.toByte()
        index += 5
        offset += 4
    }
    return bytes
}

internal fun quantizeUnit(value: Double?): Int {
    if (value == null || !value.isFinite()) return 0
    // Math.round of the desktop: halves go up (kotlin.math.round would go to even: 19660.5 gave 19660, not 19661).
    return Math.floor(value.coerceIn(0.0, 1.0) * 65535.0 + 0.5).toInt()
}

private fun finiteOrNaN(point: JsonValue.Obj?, key: String): Double {
    val number = point?.double(key) ?: return Double.NaN
    return if (number.isFinite()) number else Double.NaN
}

private fun putFloat64(buffer: ByteBuffer, value: Double) {
    if (value.isFinite()) {
        buffer.putDouble(value)
        return
    }
    buffer.putInt(0)
    buffer.putInt(0x7ff80000)
}

private fun pointExtras(point: JsonValue.Obj?, keepPointer: Boolean): JsonValue.Obj? {
    if (point == null) return null
    val extra = JsonValue.Obj()
    for ((key, value) in point.fields) {
        if (key in PACKED_POINT_KEYS && (key != "pointerType" || !keepPointer)) continue
        extra.fields[key] = value
    }
    return extra.takeIf { it.fields.isNotEmpty() }
}

private class PackedPointer(
    val overflow: Boolean = false,
    val famdPtr: String? = null,
    val famdPtrList: List<String>? = null,
    val famdPtrIdx: String? = null,
)

private fun packPointer(points: JsonValue.Arr): PackedPointer {
    val types = points.items.map { (it as? JsonValue.Obj)?.string("pointerType") }
    if (types.all { it == null }) return PackedPointer()
    val first = types.first()
    if (types.all { it == first }) return PackedPointer(famdPtr = first)
    val dict = mutableListOf<String>()
    val indexOf = LinkedHashMap<String, Int>()
    for (type in types) {
        if (type != null && type !in indexOf) {
            if (dict.size == 255) return PackedPointer(overflow = true)
            indexOf[type] = dict.size
            dict.add(type)
        }
    }
    val raw = ByteArray(types.size)
    types.forEachIndexed { index, type ->
        raw[index] = (if (type == null) 255 else indexOf.getValue(type)).toByte()
    }
    val pad = (4 - (raw.size % 4)) % 4
    val padded = if (pad == 0) raw else raw + ByteArray(pad)
    return PackedPointer(famdPtrList = dict, famdPtrIdx = encode85(padded))
}

private fun packPoints(points: JsonValue.Arr, keepPointer: Boolean): Pair<String, JsonValue.Arr?> {
    if (points.items.size > MAX_PAYLOAD_CHARS / 45) throw FamdCorruptException("famd v2 point limit")
    val buffer = ByteBuffer.allocate(points.items.size * POINT_STRIDE).order(ByteOrder.LITTLE_ENDIAN)
    val extras = JsonValue.Arr()
    var anyExtra = false
    for (item in points.items) {
        val point = item as? JsonValue.Obj
        buffer.putShort((quantizeUnit(point?.double("x")) and 0xFFFF).toShort())
        buffer.putShort((quantizeUnit(point?.double("y")) and 0xFFFF).toShort())
        putFloat64(buffer, finiteOrNaN(point, "pressure"))
        putFloat64(buffer, finiteOrNaN(point, "t"))
        putFloat64(buffer, finiteOrNaN(point, "tiltX"))
        putFloat64(buffer, finiteOrNaN(point, "tiltY"))
        val extra = pointExtras(point, keepPointer)
        if (extra != null) anyExtra = true
        extras.items.add(extra ?: JsonValue.Null)
    }
    return encode85(buffer.array()) to if (anyExtra) extras else null
}

internal fun packStroke(stroke: JsonValue): JsonValue {
    val obj = stroke as? JsonValue.Obj ?: return stroke
    val points = obj.array("points") ?: return stroke
    val next = JsonValue.Obj()
    for ((key, value) in obj.fields) {
        if (key in PACKED_STROKE_KEYS) continue
        next.fields[key] = value
    }
    val pointer = packPointer(points)
    val (encoded, extra) = packPoints(points, pointer.overflow)
    next.put("famdPts", jsonString(encoded))
    if (extra != null) next.put("famdPtExtra", extra)
    if (pointer.famdPtr != null) next.put("famdPtr", jsonString(pointer.famdPtr))
    if (pointer.famdPtrList != null && pointer.famdPtrIdx != null) {
        next.put("famdPtrList", JsonValue.Arr(pointer.famdPtrList.map { jsonString(it) }.toMutableList()))
        next.put("famdPtrIdx", jsonString(pointer.famdPtrIdx))
    }
    return next
}

private fun packInk(ink: JsonValue?): JsonValue {
    val obj = ink as? JsonValue.Obj ?: return ink ?: jsonNull()
    val strokes = obj.array("strokes") ?: return obj
    val next = JsonValue.Obj()
    for ((key, value) in obj.fields) {
        if (key != "strokes") next.fields[key] = value
    }
    next.put("strokes", JsonValue.Arr(strokes.items.map(::packStroke).toMutableList()))
    return next
}

internal fun unpackStroke(stroke: JsonValue): JsonValue {
    val obj = stroke as? JsonValue.Obj ?: return stroke
    val packed = obj.string("famdPts") ?: return stroke
    val bytes = decode85(packed)
    if (bytes.size % POINT_STRIDE != 0) throw FamdCorruptException("famd v2 point block length")
    val view = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    val extras = obj.array("famdPtExtra")
    val points = JsonValue.Arr()
    val count = bytes.size / POINT_STRIDE
    for (index in 0 until count) {
        val point = JsonValue.Obj()
        point.put("x", jsonNumber((view.short.toInt() and 0xFFFF) / 65535.0))
        point.put("y", jsonNumber((view.short.toInt() and 0xFFFF) / 65535.0))
        val pressure = view.double
        val time = view.double
        val tiltX = view.double
        val tiltY = view.double
        if (!time.isNaN()) point.put("t", jsonNumber(time))
        if (!pressure.isNaN()) point.put("pressure", jsonNumber(pressure))
        if (!tiltX.isNaN()) point.put("tiltX", jsonNumber(tiltX))
        if (!tiltY.isNaN()) point.put("tiltY", jsonNumber(tiltY))
        val extra = extras?.items?.getOrNull(index) as? JsonValue.Obj
        if (extra != null) {
            for ((key, value) in extra.fields) point.put(key, value.deepCopy())
        }
        obj.string("famdPtr")?.let { point.put("pointerType", jsonString(it)) }
        points.items.add(point)
    }
    val pointerList = obj.array("famdPtrList")
    val pointerIndex = obj.string("famdPtrIdx")
    if (pointerList != null && pointerIndex != null) {
        val raw = decode85(pointerIndex)
        if (raw.size < count) throw FamdCorruptException("famd v2 pointer index")
        for (index in 0 until count) {
            val code = raw[index].toInt() and 0xFF
            if (code == 255) continue
            val name = (pointerList.items.getOrNull(code) as? JsonValue.Str)?.value
                ?: throw FamdCorruptException("famd v2 pointer index")
            (points.items[index] as JsonValue.Obj).put("pointerType", jsonString(name))
        }
    }
    val next = JsonValue.Obj()
    for ((key, value) in obj.fields) {
        if (key in PACKED_STROKE_KEYS && key != "points") continue
        next.fields[key] = value.deepCopy()
    }
    next.put("points", points)
    return next
}

private fun unpackInk(ink: JsonValue): JsonValue {
    val obj = ink as? JsonValue.Obj ?: return ink
    val strokes = obj.array("strokes") ?: return ink
    val next = JsonValue.Obj()
    for ((key, value) in obj.fields) if (key != "strokes") next.put(key, value.deepCopy())
    next.put("strokes", JsonValue.Arr(strokes.items.map(::unpackStroke).toMutableList()))
    return next
}
