package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSource
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokeOrigin
import ch.fasrv.fanotes.ink.toJson
import ch.fasrv.fanotes.ink.toJsonWith
import ch.fasrv.fanotes.json.JsonLimits
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.stringify
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.CRC32

/*
 * Writing a note file without a JSON tree of its ink. The bytes are what `serializeFamd` writes for the same payload
 * with `ink = document.toJson()` (tested against it), except that a stroke whose text sits unchanged in the file on
 * disk (see [StrokeOrigin]) is copied from there instead of encoded again: re-saving a big note after adding one stroke
 * encodes one stroke. Strokes are encoded one at a time from their point arrays, so there is no node limit on ink;
 * the 32 Mi-char payload cap ([MAX_FAMD_PAYLOAD_CHARS]) is checked as the payload grows.
 */

/** The note file [writeFamdFile] built, and where each of its strokes went. */
class WrittenFamd internal constructor(
    val bytes: ByteArray,
    /** `v1` or `v2`: what was written (a v2 note that cannot be packed exactly is written as v1). */
    val encoding: String,
    /** Strokes copied from the file on disk / encoded. */
    val copiedStrokes: Int,
    val encodedStrokes: Int,
    private val strokes: List<InkStroke>,
    private val ranges: IntArray,
) {
    /**
     * Call once [bytes] are on disk as the version named [sha256]: every stroke then remembers where its text sits, so
     * the next save copies it.
     */
    fun adoptOrigins(sha256: String) {
        val source = InkSource(sha256, encoding)
        for ((index, stroke) in strokes.withIndex()) stroke.origin = StrokeOrigin(source, ranges[index * 2], ranges[index * 2 + 1])
    }
}

/** Counters of the last [writeFamdFile] (tests and benchmarks). */
internal object FamdWriteStats {
    @Volatile var copiedStrokes = 0
    @Volatile var encodedStrokes = 0
}

/**
 * The file `serializeFamd(markdown, payload with ink = document.toJson(), encoding)` writes. [previous] is the file on
 * disk and [previousSha] its SHA-256: strokes whose [StrokeOrigin] names that exact version (and the same encoding) are
 * copied from it. Throws [FamdTooLargeException] before the payload passes the readers' cap.
 */
fun writeFamdFile(
    markdown: String,
    payload: JsonValue.Obj,
    document: InkDocument,
    encoding: String,
    previous: ByteArray? = null,
    previousSha: String? = null,
): WrittenFamd {
    try {
        return writeFamdFileAs(markdown, payload, document, encoding, previous, previousSha)
    } catch (tooLarge: FamdTooLargeException) {
        // A v1 note whose page outgrew the v1 text (about 100 chars a point against 45 packed) becomes a v2 note
        // instead of refusing to save, as on the desktop. Over the cap in v2 as well, the v1 error stands.
        if (encoding == "v2" || !inkPacksLosslessly(document)) throw tooLarge
        try {
            return writeFamdFileAs(markdown, payload, document, "v2", previous, previousSha)
        } catch (_: FamdTooLargeException) {
            throw tooLarge
        }
    }
}

private fun writeFamdFileAs(
    markdown: String,
    payload: JsonValue.Obj,
    document: InkDocument,
    encoding: String,
    previous: ByteArray?,
    previousSha: String?,
): WrittenFamd {
    val body = stripFamdPayload(markdown)
    val withInk = JsonValue.Obj(LinkedHashMap(payload.fields)).put("ink", JsonValue.Obj())
    val next = famdPayloadFor(body, withInk)
    val v2 = encoding == "v2" && inkPacksLosslessly(document)
    val outEncoding = if (v2) "v2" else "v1"
    next.put("ink", jsonString(SLOT))
    val stored = if (v2) v2StoredPayload(next) else next
    val text = stored.stringify()
    val slot = escapeJson(SLOT)
    val at = text.indexOf(slot)
    check(at >= 0 && text.indexOf(slot, at + 1) < 0) { "ink slot" }

    val out = PayloadBuffer()
    out.append(text, 0, at)
    val strokes = ArrayList<InkStroke>(document.strokes.size)
    val ranges = IntArray(document.strokes.size * 2)
    var copied = 0
    var encoded = 0
    val inkShell = document.toJsonShell(jsonString(SLOT)).stringify()
    val inkAt = inkShell.indexOf(slot)
    out.append(inkShell, 0, inkAt)
    out.append('[')
    val canCopy = previous != null && previousSha != null
    for ((index, item) in document.storedOrder().withIndex()) {
        if (index > 0) out.append(',')
        if (item is InkStroke) {
            val start = out.size
            val origin = item.origin
            if (canCopy && origin != null && origin.source.sha256 == previousSha && origin.source.encoding == outEncoding &&
                origin.end <= previous!!.size && origin.start in 0..origin.end
            ) {
                out.appendBytes(previous, origin.start, origin.end - origin.start)
                copied++
            } else {
                // Per-stroke cap: a stroke takes at least 45 chars a point (packed), so one this long never fits.
                val least = item.pointCount.toLong() * MIN_CHARS_PER_POINT
                if (least > MAX_FAMD_PAYLOAD_CHARS) throw FamdTooLargeException(least)
                if (v2) writeStrokeV2(item, out) else writeStrokeV1(item, out)
                encoded++
            }
            ranges[strokes.size * 2] = start
            ranges[strokes.size * 2 + 1] = out.size
            strokes += item
        } else {
            val raw = item as JsonValue
            out.append((if (v2) packStroke(raw) else raw).stringify(UNLIMITED))
        }
    }
    out.append(']')
    out.append(inkShell, inkAt + slot.length, inkShell.length)
    out.append(text, at + slot.length, text.length)

    val chars = out.chars
    if (chars > MAX_FAMD_PAYLOAD_CHARS) throw FamdTooLargeException(chars)
    val header = if (v2) {
        "<!-- fanotes-famd:v2 chars=$chars crc=${"%08x".format(out.crc())} -->\n"
    } else {
        "<!-- fanotes-famd:v1 chars=$chars -->\n"
    }
    val prefix = (if (body.isEmpty()) header else "$body\n\n$header").encodeToByteArray()
    val bytes = ByteArray(prefix.size + out.size + 1)
    System.arraycopy(prefix, 0, bytes, 0, prefix.size)
    out.copyInto(bytes, prefix.size)
    bytes[bytes.size - 1] = '\n'.code.toByte()
    for (index in ranges.indices) ranges[index] += prefix.size
    FamdWriteStats.copiedStrokes = copied
    FamdWriteStats.encodedStrokes = encoded
    return WrittenFamd(bytes, outEncoding, copied, encoded, strokes, ranges)
}

/** The ink of [document] as `document.toJson().stringify()` gives it, as UTF-8 (the desktop's ink asset). */
fun inkJsonBytes(document: InkDocument): ByteArray {
    val out = PayloadBuffer()
    val slot = escapeJson(SLOT)
    val shell = document.toJsonShell(jsonString(SLOT)).stringify()
    val at = shell.indexOf(slot)
    out.append(shell, 0, at)
    out.append('[')
    for ((index, item) in document.storedOrder().withIndex()) {
        if (index > 0) out.append(',')
        if (item is InkStroke) writeStrokeV1(item, out) else out.append((item as JsonValue).stringify(UNLIMITED))
    }
    out.append(']')
    out.append(shell, at + slot.length, shell.length)
    return ByteArray(out.size).also { out.copyInto(it, 0) }
}

/** A placeholder string no note holds: the ink's text goes where it stands. */
private const val SLOT = "\u0000fanotes-ink-slot-7f3c9e1a\u0000"

/** The fewest payload chars a point takes in any format (v2 packs it into 45). */
private const val MIN_CHARS_PER_POINT = 45L

private val UNLIMITED = JsonLimits(maxDepth = 64, maxNodes = Int.MAX_VALUE)

/** True when `v2PacksLosslessly(document.toJson())` would be, without building the JSON. */
internal fun inkPacksLosslessly(document: InkDocument): Boolean {
    for (opaque in document.opaqueStrokes) if (!strokePacksLosslessly(opaque.raw)) return false
    for (stroke in document.strokes) {
        if (stroke.extras.fields.keys.any { it in PACKED_STROKE_ONLY }) return false
        if (stroke.hasPointExtras) {
            if (!strokePacksLosslessly(stroke.toJson())) return false
            continue
        }
        val count = stroke.pointCount
        if (count == 0) continue
        val box = stroke.bounds()
        if (!box[0].isNaN()) {
            if (!(box[0] >= 0.0 && box[2] <= 1.0 && box[1] >= 0.0 && box[3] <= 1.0)) return false
        } else {
            for (index in 0 until count) {
                val x = stroke.x(index)
                val y = stroke.y(index)
                if (!(x >= 0.0 && x <= 1.0 && y >= 0.0 && y <= 1.0)) return false
            }
        }
    }
    return true
}

/** One point as `StrokePoint.toJson()` writes it (no extras). */
private fun writePointV1(stroke: InkStroke, index: Int, out: PayloadBuffer) {
    out.append("{\"x\":").append(jsonNumber(stroke.x(index)).raw)
    out.append(",\"y\":").append(jsonNumber(stroke.y(index)).raw)
    out.append(",\"t\":").append(jsonNumber(stroke.t(index)).raw)
    out.append(",\"pressure\":").append(jsonNumber(stroke.pressure(index)).raw)
    out.append(",\"tiltX\":").append(jsonNumber(stroke.tiltX(index)).raw)
    out.append(",\"tiltY\":").append(jsonNumber(stroke.tiltY(index)).raw)
    out.append(",\"pointerType\":").append(escapeJson(stroke.pointerType(index))).append('}')
}

/** `stroke.toJson().stringify()`, the points written straight from the arrays. */
private fun writeStrokeV1(stroke: InkStroke, out: PayloadBuffer) {
    if (stroke.hasPointExtras) {
        out.append(stroke.toJson().stringify(UNLIMITED))
        return
    }
    val slot = escapeJson(SLOT)
    val shell = stroke.toJsonWith(jsonString(SLOT)).stringify(UNLIMITED)
    val at = shell.indexOf(slot)
    out.append(shell, 0, at)
    out.append('[')
    for (index in 0 until stroke.pointCount) {
        if (index > 0) out.append(',')
        writePointV1(stroke, index, out)
    }
    out.append(']')
    out.append(shell, at + slot.length, shell.length)
}

/** `packStroke(stroke.toJson()).stringify()`, packed straight from the arrays. */
private fun writeStrokeV2(stroke: InkStroke, out: PayloadBuffer) {
    val count = stroke.pointCount
    // The pointer types as packPointer stores them: one shared name, or a dictionary of at most 255.
    var dictionary: ArrayList<String>? = null
    var codes: ByteArray? = null
    if (count > 0 && stroke.sharedPointerType == null) {
        val names = ArrayList<String>()
        val index = HashMap<String, Int>()
        val raw = ByteArray(count)
        var overflow = false
        for (at in 0 until count) {
            val name = stroke.pointerType(at)
            var code = index[name]
            if (code == null) {
                if (names.size == 255) { overflow = true; break }
                code = names.size
                names += name
                index[name] = code
            }
            raw[at] = code.toByte()
        }
        if (overflow) {
            out.append(packStroke(stroke.toJson()).stringify(UNLIMITED))
            return
        }
        if (names.size > 1) {
            dictionary = names
            codes = raw
        }
    }
    if (stroke.hasPointExtras) {
        out.append(packStroke(stroke.toJson()).stringify(UNLIMITED))
        return
    }
    val shell = stroke.toJsonWith(JsonValue.Null)
    for (key in PACKED_STROKE_KEYS) shell.fields.remove(key)
    val text = shell.stringify(UNLIMITED)
    out.append(text, 0, text.length - 1)
    if (text.length > 2) out.append(',')
    out.append("\"famdPts\":\"")
    val buffer = ByteBuffer.allocate(36).order(ByteOrder.LITTLE_ENDIAN)
    for (index in 0 until count) {
        buffer.clear()
        buffer.putShort((quantizeUnit(stroke.x(index)) and 0xFFFF).toShort())
        buffer.putShort((quantizeUnit(stroke.y(index)) and 0xFFFF).toShort())
        buffer.putDouble(finite(stroke.pressure(index)))
        buffer.putDouble(finite(stroke.t(index)))
        buffer.putDouble(finite(stroke.tiltX(index)))
        buffer.putDouble(finite(stroke.tiltY(index)))
        out.append85(buffer.array(), 36)
    }
    out.append('"')
    if (count > 0) {
        if (dictionary == null) {
            out.append(",\"famdPtr\":").append(escapeJson(stroke.pointerType(0)))
        } else {
            out.append(",\"famdPtrList\":[")
            dictionary.forEachIndexed { i, name -> if (i > 0) out.append(','); out.append(escapeJson(name)) }
            out.append("],\"famdPtrIdx\":\"")
            val pad = (4 - (count % 4)) % 4
            val padded = if (pad == 0) codes!! else codes!!.copyOf(count + pad)
            out.append85(padded, padded.size)
            out.append('"')
        }
    }
    out.append('}')
}

/** The value `toJson` would write (a non-finite number throws there too), for the packed float64 fields. */
private fun finite(value: Double): Double = jsonNumber(value).value

/**
 * The payload as UTF-8 in 1 MiB chunks (no doubling copies of a 30 MB array), with its length in UTF-16 units (the
 * header's `chars`, checked against the cap as it grows).
 */
private class PayloadBuffer {
    private val chunks = ArrayList<ByteArray>()
    private var current = ByteArray(CHUNK)
    private var used = 0
    var size = 0
        private set
    var chars = 0L
        private set
    private val scratch = CharArray(5)

    private fun room() {
        if (used == current.size) {
            chunks += current
            current = ByteArray(CHUNK)
            used = 0
        }
    }

    private fun byte(value: Int) {
        room()
        current[used++] = value.toByte()
        size++
    }

    private fun grew(units: Long) {
        chars += units
        if (chars > MAX_FAMD_PAYLOAD_CHARS) throw FamdTooLargeException(chars)
    }

    fun append(char: Char): PayloadBuffer {
        if (char.code < 0x80) {
            byte(char.code)
            grew(1)
        } else {
            append(char.toString())
        }
        return this
    }

    fun append(text: String): PayloadBuffer = append(text, 0, text.length)

    fun append(text: String, from: Int, to: Int): PayloadBuffer {
        var index = from
        while (index < to) {
            val char = text[index]
            if (char.code < 0x80) {
                byte(char.code)
                index++
                continue
            }
            // A non-ASCII run is encoded as UTF-8 (surrogate pairs kept together).
            var end = index
            while (end < to && text[end].code >= 0x80) end++
            val encoded = text.substring(index, end).encodeToByteArray()
            for (b in encoded) byte(b.toInt())
            index = end
        }
        grew((to - from).toLong())
        return this
    }

    fun appendBytes(source: ByteArray, from: Int, length: Int) {
        var units = 0L
        for (i in from until from + length) {
            val b = source[i].toInt() and 0xFF
            if (b and 0xC0 != 0x80) units += if (b >= 0xF0) 2 else 1
        }
        var copied = 0
        while (copied < length) {
            room()
            val step = minOf(length - copied, current.size - used)
            System.arraycopy(source, from + copied, current, used, step)
            used += step
            copied += step
        }
        size += length
        grew(units)
    }

    fun append85(bytes: ByteArray, length: Int) {
        var index = 0
        while (index < length) {
            var value = ((bytes[index].toLong() and 0xFF) shl 24) or ((bytes[index + 1].toLong() and 0xFF) shl 16) or
                ((bytes[index + 2].toLong() and 0xFF) shl 8) or (bytes[index + 3].toLong() and 0xFF)
            for (digit in 4 downTo 0) {
                scratch[digit] = FAMD85[(value % 85).toInt()]
                value /= 85
            }
            for (char in scratch) byte(char.code)
            index += 4
        }
        grew(length / 4 * 5L)
    }

    fun crc(): Long {
        val crc = CRC32()
        for (chunk in chunks) crc.update(chunk, 0, chunk.size)
        crc.update(current, 0, used)
        return crc.value
    }

    fun copyInto(target: ByteArray, offset: Int) {
        var at = offset
        for (chunk in chunks) {
            System.arraycopy(chunk, 0, target, at, chunk.size)
            at += chunk.size
        }
        System.arraycopy(current, 0, target, at, used)
    }

    private companion object {
        const val CHUNK = 1 shl 20
    }
}
