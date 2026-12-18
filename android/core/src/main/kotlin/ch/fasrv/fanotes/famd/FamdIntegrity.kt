package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.json.JsonValue
import java.util.zip.CRC32

/**
 * Longest payload JSON (in UTF-16 code units, JavaScript `String.length`) any reader accepts, v1 and v2 alike, on
 * Android and on the desktop. A writer must never produce more: the file would be written fine and then be
 * unreadable everywhere.
 */
const val MAX_FAMD_PAYLOAD_CHARS = 32 * 1024 * 1024

/**
 * The note's payload is longer than [MAX_FAMD_PAYLOAD_CHARS]. Thrown before anything is written, so the file on disk
 * keeps its previous, readable version; the caller keeps the edit (see `NoteRecovery`).
 */
class FamdTooLargeException(val chars: Long, val maxChars: Int = MAX_FAMD_PAYLOAD_CHARS) : IllegalStateException(
    "This note is too large to save (its handwriting is over ${maxChars / (1024 * 1024)} MB). The file was left unchanged.",
)

internal fun requirePayloadFits(json: String) {
    if (json.length > MAX_FAMD_PAYLOAD_CHARS) throw FamdTooLargeException(json.length.toLong())
}

/** What [famdIntegrity] found in the bytes of a note file. */
enum class FamdIntegrity {
    /** No FaNotes payload: plain text, nothing to check. */
    NO_PAYLOAD,

    /** The payload header, its length and (v2) its checksum all hold. */
    INTACT,

    /** A payload header is there, but the payload is cut off, too long, not UTF-8, or (v2) fails its checksum. */
    CORRUPT,
}

private val V2_TOKEN = "fanotes-famd:v2".encodeToByteArray()

private val COMMENT_OPEN = "<!--".encodeToByteArray()

/**
 * Checks a note file's payload the way the readers locate it, without decoding the text or parsing the JSON: one
 * pass over the bytes. A v2 payload must have exactly `chars` UTF-16 units of well-formed UTF-8 after its header and
 * match its CRC-32; a v1 payload must fit and look like one JSON object. Used before a write is committed and before
 * a note too large to parse is uploaded.
 */
fun famdIntegrity(bytes: ByteArray): FamdIntegrity {
    val view = Latin1(bytes)
    val (v1, v2) = markerRank(view, byteProbe(bytes))
    if (v2 < 0 && v1 < 0) return FamdIntegrity.NO_PAYLOAD
    if (v2 > v1) {
        // A real header starts at [v2]; a damaged mid-line opener is found from its token.
        val start = if (lastRealHeader(view, 2, byteProbe(bytes)) == v2) v2 else lastIndexOfBytes(bytes, COMMENT_OPEN, v2)
        return if (start < 0) FamdIntegrity.CORRUPT else checkV2(bytes, start)
    }
    // A v1 payload is only ever read from a real header; a damaged opener elsewhere is a cut-off header.
    return if (lastRealHeader(view, 1, byteProbe(bytes)) == v1) checkV1(bytes, v1) else FamdIntegrity.CORRUPT
}

private fun checkV2(bytes: ByteArray, start: Int): FamdIntegrity {
    // `<!--\s*fanotes-famd:v2\s+chars=(\d+)\s+crc=([0-9a-fA-F]{8})\s*-->\n`, read from [start].
    // A mangled opener (`<!- fanotes-famd:v2 ...`) is a damaged header, not a shorter comment start.
    if (!matchesAt(bytes, start, COMMENT_OPEN)) return FamdIntegrity.CORRUPT
    var index = start + COMMENT_OPEN.size
    index = skipSpace(bytes, index)
    if (!matchesAt(bytes, index, V2_TOKEN)) return FamdIntegrity.CORRUPT
    index += V2_TOKEN.size
    val afterToken = skipSpace(bytes, index)
    if (afterToken == index) return FamdIntegrity.CORRUPT
    index = afterToken
    if (!matchesAt(bytes, index, "chars=".encodeToByteArray())) return FamdIntegrity.CORRUPT
    index += 6
    var length = 0L
    val digitsAt = index
    while (index < bytes.size && bytes[index] in '0'.code.toByte()..'9'.code.toByte()) {
        length = length * 10 + (bytes[index] - '0'.code.toByte())
        if (length > Int.MAX_VALUE) return FamdIntegrity.CORRUPT
        index++
    }
    if (index == digitsAt) return FamdIntegrity.CORRUPT
    val afterDigits = skipSpace(bytes, index)
    if (afterDigits == index) return FamdIntegrity.CORRUPT
    index = afterDigits
    if (!matchesAt(bytes, index, "crc=".encodeToByteArray())) return FamdIntegrity.CORRUPT
    index += 4
    if (index + 8 > bytes.size) return FamdIntegrity.CORRUPT
    val crcText = String(bytes, index, 8, Charsets.US_ASCII)
    val expected = crcText.toLongOrNull(16) ?: return FamdIntegrity.CORRUPT
    if (!crcText.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) return FamdIntegrity.CORRUPT
    index = skipSpace(bytes, index + 8)
    if (!matchesAt(bytes, index, "-->".encodeToByteArray())) return FamdIntegrity.CORRUPT
    index += 3
    if (index < bytes.size && bytes[index] == '\r'.code.toByte()) index++
    if (!matchesAt(bytes, index, "\n".encodeToByteArray())) return FamdIntegrity.CORRUPT
    index++
    if (length < 2 || length > MAX_FAMD_PAYLOAD_CHARS) return FamdIntegrity.CORRUPT
    val end = utf16End(bytes, index, length.toInt()) ?: return FamdIntegrity.CORRUPT
    val crc = CRC32()
    crc.update(bytes, index, end - index)
    if (crc.value != expected) return FamdIntegrity.CORRUPT
    if (bytes[index] != '{'.code.toByte() || bytes[end - 1] != '}'.code.toByte()) return FamdIntegrity.CORRUPT
    return FamdIntegrity.INTACT
}

private val V1_HEADER = Regex("""<!--\s*fanotes-famd:v1\s+chars=(\d+)\s*-->\r?\n""")

private fun checkV1(bytes: ByteArray, headerAt: Int): FamdIntegrity {
    // The header is ASCII; only its line is decoded, never the payload. [headerAt] is a real header or the opener of a
    // damaged one.
    val from = headerAt.coerceAtLeast(0)
    val to = minOf(bytes.size, from + 1024)
    val window = String(bytes, from, to - from, Charsets.ISO_8859_1)
    val match = V1_HEADER.toPattern().matcher(window).also { if (!it.lookingAt()) return FamdIntegrity.CORRUPT }
    val length = match.group(1).toLongOrNull() ?: return FamdIntegrity.CORRUPT
    if (length < 2 || length > MAX_FAMD_PAYLOAD_CHARS) return FamdIntegrity.CORRUPT
    val start = from + match.end()
    val end = utf16End(bytes, start, length.toInt()) ?: return FamdIntegrity.CORRUPT
    if (bytes[start] != '{'.code.toByte() || bytes[end - 1] != '}'.code.toByte()) return FamdIntegrity.CORRUPT
    return FamdIntegrity.INTACT
}

/**
 * The byte offset after [units] UTF-16 code units of strict UTF-8 starting at [start], or null when the bytes end
 * first, a sequence is malformed (the decoder would substitute U+FFFD and the checksum would no longer match), or the
 * last unit would split a surrogate pair.
 */
internal fun utf16End(bytes: ByteArray, start: Int, units: Int): Int? {
    var index = start
    var counted = 0
    while (counted < units) {
        if (index >= bytes.size) return null
        val lead = bytes[index].toInt() and 0xFF
        val size: Int
        val unitCount: Int
        when {
            lead < 0x80 -> { size = 1; unitCount = 1 }
            lead in 0xC2..0xDF -> { size = 2; unitCount = 1 }
            lead in 0xE0..0xEF -> { size = 3; unitCount = 1 }
            lead in 0xF0..0xF4 -> { size = 4; unitCount = 2 }
            else -> return null
        }
        if (index + size > bytes.size) return null
        if (size >= 2) {
            val second = bytes[index + 1].toInt() and 0xFF
            val low = when (lead) {
                0xE0 -> 0xA0
                0xF0 -> 0x90
                else -> 0x80
            }
            val high = when (lead) {
                0xED -> 0x9F // No UTF-8 encoded surrogates.
                0xF4 -> 0x8F
                else -> 0xBF
            }
            if (second !in low..high) return null
            for (offset in 2 until size) {
                if ((bytes[index + offset].toInt() and 0xC0) != 0x80) return null
            }
        }
        counted += unitCount
        index += size
    }
    return if (counted == units) index else null
}

private fun skipSpace(bytes: ByteArray, from: Int): Int {
    var index = from
    while (index < bytes.size) {
        val b = bytes[index].toInt()
        if (b == ' '.code || b == '\t'.code || b == '\n'.code || b == '\r'.code || b == 0x0B || b == 0x0C) index++ else break
    }
    return index
}

private fun matchesAt(bytes: ByteArray, at: Int, token: ByteArray): Boolean {
    if (at < 0 || at + token.size > bytes.size) return false
    for (i in token.indices) if (bytes[at + i] != token[i]) return false
    return true
}

private fun lastIndexOfBytes(bytes: ByteArray, token: ByteArray, before: Int = bytes.size): Int {
    var at = minOf(before, bytes.size - token.size)
    while (at >= 0) {
        if (matchesAt(bytes, at, token)) return at
        at--
    }
    return -1
}

private val PACKED_POINT_NUMBERS = listOf("t", "pressure", "tiltX", "tiltY")
internal val PACKED_STROKE_ONLY = setOf("famdPts", "famdPtExtra", "famdPtr", "famdPtrList", "famdPtrIdx")

/**
 * True when the v2 packer stores every point of [ink] exactly as it is (up to its 1/65535 coordinate grid). It
 * cannot store a coordinate outside 0–1 or one that is no number, a time, pressure or tilt that is no number, a
 * pointer type that is no string, or a point that is no object: those would be clamped or zeroed silently, so such a
 * note is written as v1, which every reader also accepts.
 */
fun v2PacksLosslessly(ink: JsonValue?): Boolean {
    val strokes = (ink as? JsonValue.Obj)?.array("strokes") ?: return true
    for (stroke in strokes.items) if (!strokePacksLosslessly(stroke)) return false
    return true
}

/** [v2PacksLosslessly] for one stored stroke. */
internal fun strokePacksLosslessly(stroke: JsonValue): Boolean {
    val obj = stroke as? JsonValue.Obj ?: return true
    val points = obj.array("points") ?: return true
    if (obj.fields.keys.any { it in PACKED_STROKE_ONLY }) return false
    for (item in points.items) {
        val point = item as? JsonValue.Obj ?: return false
        for (axis in arrayOf("x", "y")) {
            val value = (point[axis] as? JsonValue.Num)?.value ?: return false
            if (!(value >= 0.0 && value <= 1.0)) return false
        }
        for (key in PACKED_POINT_NUMBERS) {
            val value = point[key] ?: continue
            if (value !is JsonValue.Num || !value.value.isFinite()) return false
        }
        val pointer = point["pointerType"]
        if (pointer != null && pointer !is JsonValue.Str) return false
    }
    return true
}

/** CRC-32 of [bytes] as eight hex digits (the v2 header's `crc=`). */
internal fun crcHexOf(bytes: ByteArray): String {
    val crc = CRC32()
    crc.update(bytes)
    return "%08x".format(crc.value)
}
