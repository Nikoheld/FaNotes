package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSource
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.OpaqueStroke
import ch.fasrv.fanotes.ink.PointBlockBuilder
import ch.fasrv.fanotes.ink.StrokeOrigin
import ch.fasrv.fanotes.ink.addJsonPoint
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.ink.parseStroke
import ch.fasrv.fanotes.ink.strokeFromFields
import ch.fasrv.fanotes.json.ByteJsonReader
import ch.fasrv.fanotes.json.JsonLimitException
import ch.fasrv.fanotes.json.JsonLimits
import ch.fasrv.fanotes.json.JsonParseException
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.ink.toJson
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.CRC32

/*
 * Reading a note file for editing without a JSON tree of its ink. The file's bytes are read in place: the payload is
 * located and checked (v2: CRC-32 over its byte range), the payload object is parsed as JSON except for the ink's
 * stroke list, whose points go straight into each stroke's arrays (v2: the packed `famdPts` block is decoded point by
 * point; v1: the point objects are read number by number). The result equals what `parseFamd` followed by
 * `parseInkDocument` gives: anything this reader does not handle the same way (an exotic stroke, a broken file) is read
 * the old way, a stroke at a time where possible, the whole file otherwise.
 */

/**
 * Key of the ink shell in [EditableFamd.payload]: the strokes are held by the [InkDocument], not by the payload; the
 * value says whether the stored ink had marks (see [inkHasMarks]). Never written: a save replaces the payload's ink.
 */
const val INK_HELD_KEY = "fanotes:heldStrokes"

/** A note file read for editing. [payload] holds the ink as a shell without strokes (see [INK_HELD_KEY]). */
class EditableFamd(
    val markdown: String,
    val payload: JsonValue.Obj?,
    val document: InkDocument,
)

/** The payload of [document] for the note's [payload] map: the document-level ink fields and [INK_HELD_KEY]. */
fun inkShell(ink: JsonValue.Obj?, marks: Boolean): JsonValue.Obj {
    val shell = JsonValue.Obj()
    if (ink != null) for ((key, value) in ink.fields) if (key != "strokes" && key != INK_HELD_KEY) shell.fields[key] = value
    shell.fields[INK_HELD_KEY] = jsonBool(marks)
    return shell
}

/** Counters of the last [readFamdForEdit] (tests): strokes read in place, strokes read the old way, whole-file fallbacks. */
internal object FamdReadStats {
    @Volatile var fastStrokes = 0
    @Volatile var slowStrokes = 0
    @Volatile var fileFallbacks = 0
}

/**
 * Reads [bytes] (a `.famd` file, or a Markdown file with an embedded payload) for editing. [sha256] names this
 * version of the file; strokes remember where their text sits in it so a save can copy them (see [StrokeOrigin]).
 * Throws as `parseFamd` does for a corrupt v2 payload; [JsonLimitException] when the non-ink JSON is too large.
 */
fun readFamdForEdit(bytes: ByteArray, title: String, sha256: String?, limits: JsonLimits = JsonLimits()): EditableFamd {
    try {
        val fast = FastFamdReader(bytes, title, sha256, limits).read()
        if (fast != null) return fast
    } catch (error: JsonLimitException) {
        throw error
    } catch (error: OutOfMemoryError) {
        throw error
    } catch (_: Exception) {
        // Read the old way below; it throws what the old reader threw.
    }
    FamdReadStats.fileFallbacks++
    return readFamdOldWay(bytes.decodeToString(), title, limits)
}

/** The work in a recovery copy. [markdown] is null when the file is damaged before it; [complete] is false when the file is cut off or damaged. */
class RecoveredWork(
    val path: String?,
    val savedAt: String?,
    val markdown: String?,
    val document: InkDocument,
    /** The note's other data without its ink; null in copies of older versions. */
    val payload: JsonValue.Obj?,
    val complete: Boolean,
    /** The note it was written for; null in copies of older versions. */
    val mark: ch.fasrv.fanotes.vault.NoteMark? = null,
)

/** Reads a recovery copy stroke by stroke, without a JSON tree of its ink. A damaged one gives what stands before the fault. */
internal fun readRecoveredWork(bytes: ByteArray, title: String): RecoveredWork = FastFamdReader(bytes, title, null, JsonLimits()).readCopy()

/** `parseFamd` and `parseInkDocument`, then the payload's ink replaced by its shell. */
internal fun readFamdOldWay(text: String, title: String, limits: JsonLimits = JsonLimits()): EditableFamd {
    val parsed = parseFamd(text, limits = limits)
    val payload = parsed.payload ?: return EditableFamd(parsed.markdown, null, newInkDocument(title, "dots", isoNow()))
    val ink = payload.obj("ink")
    val document = parseInkDocument(ink, title, payload.string("paperStyle") ?: "dots", payload.string("updatedAt") ?: isoNow())
    if (ink != null) payload.put("ink", inkShell(ink, inkHasMarks(ink)))
    return EditableFamd(parsed.markdown, payload, document)
}

/**
 * The payload of a note file without its ink (the ink is replaced by null), for reading text boxes and the like.
 * Null when the file has no readable payload.
 */
fun readFamdPayloadWithoutInk(bytes: ByteArray): JsonValue.Obj? {
    try {
        val reader = FastFamdReader(bytes, "", null, JsonLimits())
        reader.skipInk = true
        val result = reader.read()
        if (result != null) return result.payload
    } catch (error: OutOfMemoryError) {
        throw error
    } catch (_: Exception) {
        // Below.
    }
    val payload = try { parseFamd(bytes.decodeToString(), unpackPoints = false).payload } catch (_: Exception) { null } ?: return null
    payload.put("ink", JsonValue.Null)
    return payload
}

/**
 * The page in a drawing record (`.fanotes/assets/<id>.json`), read like the ink of a v1 note file: however many points it has,
 * they go straight into arrays. Throws for anything that is no such page, and [JsonLimitException] when the rest is too large.
 */
internal fun readInkRecord(bytes: ByteArray, title: String): InkDocument = FastFamdReader(bytes, title, null, JsonLimits()).readRecord(null)!!

/**
 * The strokes of a drawing record one after the other, none of them kept: an [InkStroke], or the stored value of one that is
 * unusual. Returns the record without its strokes. Throws as [readInkRecord] does.
 */
internal fun eachInkRecordStroke(bytes: ByteArray, each: (Any) -> Unit): JsonValue.Obj {
    val reader = FastFamdReader(bytes, "", null, JsonLimits())
    reader.readRecord(each)
    return reader.recordShell!!
}

/** [famdEncodingForSave] for the bytes of the file on disk. */
fun famdEncodingForSaveBytes(existing: ByteArray?): String {
    if (existing == null || existing.isEmpty()) return "v2"
    val (v1, v2) = markerRank(Latin1(existing), byteProbe(existing))
    if (v2 >= 0 && v2 > v1) return "v2"
    if (v1 >= 0) return "v1"
    return "v2"
}

/** [lastRealHeader] over raw bytes: the payload is measured in UTF-16 units of its strict UTF-8, never decoded. */
internal fun byteProbe(bytes: ByteArray) = HeaderProbe(
    unitsEnd = { start, length -> utf16End(bytes, start, length) },
    vouches = { version, start, end, crc ->
        if (version == 2) {
            val check = CRC32()
            check.update(bytes, start, end - start)
            "%08x".format(check.value).equals(crc, ignoreCase = true)
        } else {
            jsonHasSchema(String(bytes, start, end - start, Charsets.UTF_8), FAMD_SCHEMA)
        }
    },
    bomUnits = 3,
)

internal val V2_TOKEN_BYTES = "fanotes-famd:v2".encodeToByteArray()
internal val V1_TOKEN_BYTES = "fanotes-famd:v1".encodeToByteArray()

internal fun lastIndexOf(bytes: ByteArray, token: ByteArray, before: Int = bytes.size): Int {
    var at = minOf(before, bytes.size - token.size)
    val first = token[0]
    while (at >= 0) {
        if (bytes[at] == first) {
            var match = true
            for (i in 1 until token.size) if (bytes[at + i] != token[i]) { match = false; break }
            if (match) return at
        }
        at--
    }
    return -1
}

/** A view of bytes as ISO-8859-1 characters, so the header regexes run on the file without decoding it. */
internal class Latin1(private val bytes: ByteArray) : CharSequence {
    override val length: Int get() = bytes.size
    override fun get(index: Int): Char = (bytes[index].toInt() and 0xFF).toChar()
    override fun subSequence(startIndex: Int, endIndex: Int): CharSequence = String(bytes, startIndex, endIndex - startIndex, Charsets.ISO_8859_1)
    override fun toString(): String = String(bytes, Charsets.ISO_8859_1)
}

private val V2_HEADER_AT = Regex("""<!--\s*fanotes-famd:v2\s+chars=(\d+)\s+crc=([0-9a-fA-F]{8})\s*-->\r?\n""").toPattern()
private val V1_HEADER_AT = Regex("""<!--\s*fanotes-famd:v1\s+chars=(\d+)\s*-->\r?\n""").toPattern()

/** Not handled here; the caller reads the file the old way. */
private class Unsupported(message: String) : Exception(message)

/** The ink of a stored stroke list, before the payload's other keys (paper style) are known. */
private class InkParts(
    val shell: JsonValue.Obj,
    /** In stored order: an [InkStroke] read in place, or a stroke as a JSON value to be read the old way. */
    val items: ArrayList<Any>,
    val ranges: ArrayList<IntArray>,
)

private class FastFamdReader(
    private val bytes: ByteArray,
    private val title: String,
    sha256: String?,
    private val limits: JsonLimits,
) {
    var skipInk = false
    private var v2 = false
    private var source: InkSource? = null
    private val sourceSha = sha256

    fun read(): EditableFamd? {
        if (bytes.isEmpty()) return null
        val view = Latin1(bytes)
        val probe = byteProbe(bytes)
        val v2At = lastRealHeader(view, 2, probe)
        val v1At = lastRealHeader(view, 1, probe)
        // No real header: prose, or a damaged header the old reader judges.
        if (v2At < 0 && v1At < 0) return null
        val cut: Int
        val jsonStart: Int
        val length: Int
        var crc: Long = -1
        if (v2At > v1At) {
            v2 = true
            val start = v2At
            val matcher = V2_HEADER_AT.matcher(view).region(start, minOf(bytes.size, start + 256))
            if (!matcher.lookingAt()) return null
            length = matcher.group(1).toIntOrNull() ?: return null
            if (length < 2 || length > MAX_FAMD_PAYLOAD_CHARS) return null
            crc = matcher.group(2).toLong(16)
            jsonStart = matcher.end()
            cut = if (start > 0 && bytes[start - 1] == '\n'.code.toByte()) start - 1 else start
        } else {
            if (v2At >= 0) return null // Both formats in one file: the old reader decides.
            val matcher = V1_HEADER_AT.matcher(view).region(v1At, minOf(bytes.size, v1At + 256))
            if (!matcher.lookingAt()) return null
            length = matcher.group(1).toIntOrNull() ?: return null
            if (length < 2 || length > MAX_FAMD_PAYLOAD_CHARS) return null
            jsonStart = matcher.end()
            cut = if (v1At > 0 && bytes[v1At - 1] == '\n'.code.toByte()) v1At - 1 else v1At
        }
        val end = utf16End(bytes, jsonStart, length) ?: return null
        if (v2) {
            val check = CRC32()
            check.update(bytes, jsonStart, end - jsonStart)
            if (check.value != crc) return null // The old reader throws its checksum error.
        }
        val encoding = if (v2) "v2" else "v1"
        if (sourceSha != null) source = InkSource(sourceSha, encoding)
        val markdown = finishFamdStrip(bytes.decodeToString(0, cut))
        val reader = ByteJsonReader(bytes, jsonStart, end, limits)
        reader.skip()
        if (reader.peek() != '{'.code) return null
        var parts: InkParts? = null
        val payload = JsonValue.Obj()
        reader.index++
        var first = true
        while (reader.nextMember(first)) {
            first = false
            val key = reader.readKey()
            if (key == "ink" && reader.peek() == '{'.code) {
                if (parts != null || payload.fields.containsKey("ink")) throw Unsupported("ink twice")
                if (skipInk) {
                    reader.skipValue()
                    payload.fields["ink"] = JsonValue.Null
                } else {
                    parts = readInk(reader)
                    payload.fields["ink"] = parts.shell
                }
            } else {
                if (key == "ink" && parts != null) throw Unsupported("ink twice")
                payload.fields[key] = reader.readValue(2)
            }
        }
        reader.skip()
        if (!reader.atEnd()) return null
        if (v2) {
            if (payload.string("schema") != FAMD_V2_SCHEMA) return null
            payload.put("schema", jsonString(FAMD_SCHEMA))
        } else if (payload.string("schema") != FAMD_SCHEMA) {
            return null
        }
        if (skipInk) return EditableFamd(markdown, payload, newInkDocument(title, "dots", ""))
        val paper = payload.string("paperStyle") ?: "dots"
        val now = payload.string("updatedAt") ?: isoNow()
        val ink = parts ?: run {
            // No ink object (null, missing, not an object): the payload is small; read it the old way.
            val document = parseInkDocument(payload.obj("ink"), title, paper, now)
            return EditableFamd(markdown, payload, document)
        }
        return EditableFamd(markdown, payload, finishInk(payload, ink, paper, now))
    }

    /** The JSON of a recovery copy (`NoteRecovery`): what stands before the first fault is kept. */
    fun readCopy(): RecoveredWork {
        val fields = JsonValue.Obj()
        val parts = InkParts(JsonValue.Obj(), ArrayList(), ArrayList())
        var whole = false
        try {
            val reader = ByteJsonReader(bytes, 0, bytes.size, limits)
            reader.skip()
            reader.expect('{')
            var first = true
            while (reader.nextMember(first)) {
                first = false
                val key = reader.readKey()
                if (key == "ink" && reader.peek() == '{'.code) readInk(reader, parts) else fields.fields[key] = reader.readValue(2)
            }
            reader.skip()
            whole = reader.atEnd()
        } catch (_: Exception) {
            // Cut off or damaged here: everything read so far counts.
        }
        val savedAt = fields.string("savedAt")
        val document = finishInk(JsonValue.Obj(), parts, "dots", savedAt ?: isoNow())
        return RecoveredWork(fields.string("path"), savedAt, fields.string("markdown"), document, fields.obj("payload"), whole, ch.fasrv.fanotes.vault.NoteMark.read(fields))
    }

    var recordShell: JsonValue.Obj? = null
    private var each: ((Any) -> Unit)? = null

    /** The bytes are the ink alone. With [each] the strokes go there, and there is no document. */
    fun readRecord(each: ((Any) -> Unit)?): InkDocument? {
        this.each = each
        val reader = ByteJsonReader(bytes, 0, bytes.size, limits)
        reader.skip()
        if (reader.peek() != '{'.code) throw Unsupported("no ink")
        val parts = readInk(reader)
        reader.skip()
        if (!reader.atEnd() || parts.shell.array("strokes") == null) throw Unsupported("no ink")
        recordShell = parts.shell
        return if (each != null) null else finishInk(JsonValue.Obj(), parts, "dots", isoNow())
    }

    private fun readInk(reader: ByteJsonReader, into: InkParts = InkParts(JsonValue.Obj(), ArrayList(), ArrayList())): InkParts {
        reader.index++
        val shell = into.shell
        val items = into.items
        val ranges = into.ranges
        var strokesSeen = false
        var first = true
        while (reader.nextMember(first)) {
            first = false
            val key = reader.readKey()
            if (key == "strokes" && reader.peek() == '['.code) {
                if (strokesSeen || shell.fields.containsKey("strokes")) throw Unsupported("strokes twice")
                strokesSeen = true
                readStrokes(reader, items, ranges)
                shell.fields["strokes"] = JsonValue.Arr()
            } else {
                if (key == "strokes" && strokesSeen) throw Unsupported("strokes twice")
                shell.fields[key] = reader.readValue(3)
            }
        }
        return into
    }

    private fun readStrokes(reader: ByteJsonReader, items: ArrayList<Any>, ranges: ArrayList<IntArray>) {
        reader.index++
        var first = true
        while (reader.nextItem(first)) {
            first = false
            reader.skip()
            val start = reader.index
            val item: Any = if (reader.peek() == '{'.code) {
                readStroke(reader) ?: run {
                    reader.index = start
                    FamdReadStats.slowStrokes++
                    reader.readValue(4)
                }
            } else {
                reader.readValue(4)
            }
            each?.let { it(item); continue }
            ranges += intArrayOf(start, reader.index)
            items += item
        }
    }

    /** A stroke read in place, or null when it must be read the old way (the reader is then anywhere in it). */
    private fun readStroke(reader: ByteJsonReader): InkStroke? {
        reader.index++
        val fields = JsonValue.Obj()
        var points: PointBlockBuilder? = null
        var packed: IntArray? = null
        var first = true
        while (reader.nextMember(first)) {
            first = false
            val key = reader.readKey()
            when {
                key == "points" && reader.peek() == '['.code -> {
                    if (points != null || packed != null || fields.fields.containsKey(key)) return null
                    points = readPoints(reader) ?: return null
                }
                key == "famdPts" && v2 && reader.peek() == '"'.code -> {
                    if (points != null || packed != null || fields.fields.containsKey(key)) return null
                    packed = reader.plainStringRange() ?: return null
                }
                else -> {
                    if ((key == "points" && points != null) || (key == "famdPts" && packed != null)) return null
                    if (v2 && key == "points") return null
                    fields.fields[key] = reader.readValue(5)
                }
            }
        }
        val block = when {
            packed != null -> {
                if (fields.fields.containsKey("points")) return null
                unpackPoints(packed, fields) ?: return null
            }
            points != null -> {
                // A v2 stroke with plain points is unpacked as it is, so it reads the same as in v1.
                if (v2 && fields.fields.containsKey("famdPts")) return null
                points
            }
            else -> return null
        }
        if (block.size == 0) return null
        if (packed != null) for (key in PACKED_STROKE_KEYS) fields.fields.remove(key)
        FamdReadStats.fastStrokes++
        return strokeFromFields(fields, block.build())
    }

    private val pointerCache = HashMap<String, String>()

    /** Plain point objects, number by number; a point with anything unusual is read as a tree. Null: not a drawable stroke. */
    private fun readPoints(reader: ByteJsonReader): PointBlockBuilder? {
        reader.index++
        val builder = PointBlockBuilder(64)
        var first = true
        while (reader.nextItem(first)) {
            first = false
            reader.skip()
            if (reader.peek() != '{'.code) return null
            val start = reader.index
            if (!readPlainPoint(reader, builder)) {
                reader.index = start
                val obj = reader.readValue(7) as? JsonValue.Obj ?: return null
                if (!addJsonPoint(builder, obj)) return null
            }
        }
        return builder
    }

    /** A point of exactly the known keys with their plain types; false (nothing added) otherwise. */
    private fun readPlainPoint(reader: ByteJsonReader, builder: PointBlockBuilder): Boolean {
        reader.index++
        var seen = 0
        var x = 0.0
        var y = 0.0
        var t = 0.0
        var pressure = 0.5
        var tiltX = 0.0
        var tiltY = 0.0
        var pointer = "pen"
        var first = true
        while (reader.nextMember(first)) {
            first = false
            val bit = pointKey(reader)
            if (bit == 0 || seen and bit != 0) return false
            seen = seen or bit
            if (bit == POINTER) {
                if (reader.peek() != '"'.code) return false
                val name = reader.readString()
                pointer = pointerCache.getOrPut(name) { name }
                continue
            }
            if (!reader.atNumber()) return false
            val value = reader.readDouble()
            when (bit) {
                X -> x = value
                Y -> y = value
                T -> t = value
                PRESSURE -> { if (value < 0.0 || value > 1.0) return false; pressure = value }
                TILT_X -> tiltX = value
                TILT_Y -> tiltY = value
            }
        }
        if (seen and (X or Y) != (X or Y)) return false
        builder.add(x, y, t, pressure, tiltX, tiltY, pointer, null)
        return true
    }

    /** The bit of a known point key (after its `:`), 0 for any other key. */
    private fun pointKey(reader: ByteJsonReader): Int {
        reader.skip()
        val range = reader.plainStringRange() ?: return 0
        reader.skip()
        reader.expect(':')
        reader.skip()
        val length = range[1] - range[0]
        val at = range[0]
        return when {
            length == 1 && bytes[at] == 'x'.code.toByte() -> X
            length == 1 && bytes[at] == 'y'.code.toByte() -> Y
            length == 1 && bytes[at] == 't'.code.toByte() -> T
            matches(at, length, PRESSURE_KEY) -> PRESSURE
            matches(at, length, TILT_X_KEY) -> TILT_X
            matches(at, length, TILT_Y_KEY) -> TILT_Y
            matches(at, length, POINTER_KEY) -> POINTER
            else -> 0
        }
    }

    private fun matches(at: Int, length: Int, key: ByteArray): Boolean {
        if (length != key.size) return false
        for (i in key.indices) if (bytes[at + i] != key[i]) return false
        return true
    }

    /**
     * A packed `famdPts` block decoded point by point, as `unpackStroke` and `parseStroke` read it. Null when a point
     * has extra fields (`famdPtExtra`): such a stroke is read the old way.
     */
    private fun unpackPoints(range: IntArray, fields: JsonValue.Obj): PointBlockBuilder? {
        val extras = fields.array("famdPtExtra")
        if (extras != null && extras.items.any { it is JsonValue.Obj }) return null
        val length = range[1] - range[0]
        if (length % 5 != 0) throw FamdCorruptException("famd v2 point block")
        if ((length / 5 * 4) % POINT_BYTES != 0) throw FamdCorruptException("famd v2 point block length")
        val count = length / 5 * 4 / POINT_BYTES
        val strokePointer = fields.string("famdPtr")
        val pointerList = fields.array("famdPtrList")
        val pointerIndex = fields.string("famdPtrIdx")
        val codes = if (pointerList != null && pointerIndex != null) {
            decode85(pointerIndex).also { if (it.size < count) throw FamdCorruptException("famd v2 pointer index") }
        } else {
            null
        }
        val builder = PointBlockBuilder(count)
        val word = ByteArray(POINT_BYTES)
        val view = ByteBuffer.wrap(word).order(ByteOrder.LITTLE_ENDIAN)
        var at = range[0]
        for (index in 0 until count) {
            var offset = 0
            while (offset < POINT_BYTES) {
                var number = 0L
                for (digit in 0 until 5) {
                    val code = bytes[at + digit].toInt() and 0xFF
                    val decoded = if (code < 128) FAMD85_INDEX[code] else -1
                    if (decoded < 0) throw FamdCorruptException("famd v2 point block")
                    number = number * 85 + decoded
                }
                if (number > 0xFFFFFFFFL) throw FamdCorruptException("famd v2 point block")
                word[offset] = (number ushr 24).toByte()
                word[offset + 1] = (number ushr 16).toByte()
                word[offset + 2] = (number ushr 8).toByte()
                word[offset + 3] = number.toByte()
                at += 5
                offset += 4
            }
            view.position(0)
            val x = (view.short.toInt() and 0xFFFF) / 65535.0
            val y = (view.short.toInt() and 0xFFFF) / 65535.0
            val pressure = view.double
            val time = view.double
            val tiltX = view.double
            val tiltY = view.double
            var pointer: String? = strokePointer
            if (codes != null) {
                val code = codes[index].toInt() and 0xFF
                if (code != 255) {
                    pointer = (pointerList!!.items.getOrNull(code) as? JsonValue.Str)?.value
                        ?: throw FamdCorruptException("famd v2 pointer index")
                }
            }
            // The values the unpacked JSON point would hold: a missing number reads as its default; a stored value
            // the model cannot take (a pressure outside 0–1) is kept as it was, like parseStroke keeps it.
            // (An infinite value cannot be a JSON number: jsonNumber throws there, so this does too.)
            var more: JsonValue.Obj? = null
            if (pressure.isInfinite() || time.isInfinite() || tiltX.isInfinite() || tiltY.isInfinite()) {
                throw IllegalArgumentException("JSON numbers must be finite")
            }
            if (!pressure.isNaN() && (pressure < 0.0 || pressure > 1.0)) more = JsonValue.Obj().also { it.put("pressure", jsonNumber(pressure)) }
            builder.add(
                x,
                y,
                if (time.isNaN()) 0.0 else time,
                if (pressure.isNaN()) 0.5 else pressure.coerceIn(0.0, 1.0),
                if (tiltX.isNaN()) 0.0 else tiltX,
                if (tiltY.isNaN()) 0.0 else tiltY,
                pointer ?: "pen",
                more,
            )
        }
        return builder
    }

    /** The document, with each stroke read in place or the old way, and the payload's ink replaced by its shell. */
    private fun finishInk(payload: JsonValue.Obj, parts: InkParts, paper: String, now: String): InkDocument {
        val strokes = ArrayList<InkStroke>(parts.items.size)
        val opaque = ArrayList<OpaqueStroke>()
        // v2 unpacks every stroke only when the ink holds marks (readV2Payload); otherwise strokes stay as stored.
        val marks = parts.items.any { it is InkStroke } || inkHasMarks(parts.shell) ||
            parts.items.any { it is JsonValue && inkHasMarks(it, 1) }
        parts.items.forEachIndexed { index, item ->
            if (item is InkStroke) {
                source?.let { item.origin = StrokeOrigin(it, parts.ranges[index][0], parts.ranges[index][1]) }
                strokes += item
                return@forEachIndexed
            }
            val raw = item as JsonValue
            val stored = if (v2 && marks) unpackStroke(raw) else raw
            val stroke = (stored as? JsonValue.Obj)?.let(::parseStroke)
            if (stroke != null) {
                source?.let { stroke.origin = StrokeOrigin(it, parts.ranges[index][0], parts.ranges[index][1]) }
                strokes += stroke
            } else {
                opaque += OpaqueStroke(index, stored.deepCopy())
            }
        }
        val base = parseInkDocument(parts.shell, title, paper, now)
        payload.put("ink", inkShell(parts.shell, marks))
        return base.copy(strokes = strokes, opaqueStrokes = opaque)
    }

    private companion object {
        const val POINT_BYTES = 36
        const val X = 1
        const val Y = 2
        const val T = 4
        const val PRESSURE = 8
        const val TILT_X = 16
        const val TILT_Y = 32
        const val POINTER = 64
        val PRESSURE_KEY = "pressure".encodeToByteArray()
        val TILT_X_KEY = "tiltX".encodeToByteArray()
        val TILT_Y_KEY = "tiltY".encodeToByteArray()
        val POINTER_KEY = "pointerType".encodeToByteArray()
    }
}

/** `inkHasMarks(document.toJson())`, without building the JSON of a stroke that has points. */
fun documentHasMarks(document: InkDocument): Boolean {
    if (inkHasMarks(document.toJsonShell(JsonValue.Arr()))) return true
    for (stroke in document.strokes) {
        if (stroke.pointCount > 0) return true
        if (inkHasMarks(stroke.toJson(), 1)) return true
    }
    return document.opaqueStrokes.any { inkHasMarks(it.raw, 1) }
}

/**
 * True when [a] and [b] hold the same strokes, point for point and field for field (the stored JSON of both would be
 * the same), whatever objects or storage they use. Document-level fields are not compared.
 */
fun sameStrokes(a: InkDocument, b: InkDocument): Boolean {
    if (a.strokes.size != b.strokes.size || a.opaqueStrokes.size != b.opaqueStrokes.size) return false
    for (index in a.opaqueStrokes.indices) {
        val left = a.opaqueStrokes[index]
        val right = b.opaqueStrokes[index]
        if (left.index != right.index || left.raw.stringify(JsonLimits(64, Int.MAX_VALUE)) != right.raw.stringify(JsonLimits(64, Int.MAX_VALUE))) return false
    }
    for (index in a.strokes.indices) if (!sameStroke(a.strokes[index], b.strokes[index])) return false
    return true
}

private fun sameStroke(a: InkStroke, b: InkStroke): Boolean {
    if (a === b) return true
    if (a.baseWidth != b.baseWidth || a.pressureEnabled != b.pressureEnabled || a.color != b.color || a.purpose != b.purpose ||
        a.brush != b.brush || a.opacity != b.opacity || a.colorEffect != b.colorEffect || a.symbolId != b.symbolId ||
        a.symbolRotation != b.symbolRotation || a.figureLineWidth != b.figureLineWidth || a.figurePaths != b.figurePaths
    ) return false
    if (a.extras.stringify() != b.extras.stringify()) return false
    val count = a.pointCount
    if (count != b.pointCount) return false
    for (index in 0 until count) {
        if (a.x(index).toRawBits() != b.x(index).toRawBits() || a.y(index).toRawBits() != b.y(index).toRawBits() ||
            a.t(index).toRawBits() != b.t(index).toRawBits() || a.pressure(index).toRawBits() != b.pressure(index).toRawBits() ||
            a.tiltX(index).toRawBits() != b.tiltX(index).toRawBits() || a.tiltY(index).toRawBits() != b.tiltY(index).toRawBits() ||
            a.pointerType(index) != b.pointerType(index)
        ) return false
        val left = a.pointExtras(index)
        val right = b.pointExtras(index)
        if ((left == null) != (right == null)) return false
        if (left != null && left.stringify() != right!!.stringify()) return false
    }
    return true
}
