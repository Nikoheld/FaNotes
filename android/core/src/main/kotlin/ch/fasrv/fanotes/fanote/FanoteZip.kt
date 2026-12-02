package ch.fasrv.fanotes.fanote

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.text.Normalizer
import java.util.zip.CRC32
import java.util.zip.DataFormatException
import java.util.zip.Inflater

/*
 * The ZIP container, a port of fanotes/src/lib/fanote/zip.ts: the same deterministic writer (byte for byte) and the
 * same checks, in the same order, on untrusted archives (so both platforms refuse a file with the same code).
 */

const val METHOD_STORED = 0
const val METHOD_DEFLATED = 8

private const val LOCAL_SIG = 0x04034b50L
private const val CENTRAL_SIG = 0x02014b50L
private const val END_SIG = 0x06054b50L
private const val ZIP64_LOCATOR_SIG = 0x07064b50L
private const val DOS_DATE_1980_01_01 = 0x0021
private const val FLAG_UTF8 = 0x0800
private const val MAX_U32 = 0xffffffffL

data class ZipLimits(
    val maxArchiveBytes: Long = 1024L * 1024 * 1024,
    val maxEntries: Int = 10_000,
    val maxEntryBytes: Long = 1024L * 1024 * 1024,
    val maxTotalBytes: Long = 2L * 1024 * 1024 * 1024,
)

class ZipWriteEntry(val name: String, val data: ByteArray, val method: Int)

private class ByteSink(capacity: Long) {
    private var buffer = ByteArray(maxOf(256L, minOf(capacity, Int.MAX_VALUE - 8L)).toInt())
    var length = 0
        private set

    private fun ensure(extra: Int) {
        if (length + extra <= buffer.size) return
        var size = buffer.size.toLong() * 2
        while (size < length.toLong() + extra) size *= 2
        buffer = buffer.copyOf(minOf(size, Int.MAX_VALUE - 8L).toInt())
    }

    fun u16(value: Int) {
        ensure(2)
        buffer[length] = value.toByte()
        buffer[length + 1] = (value ushr 8).toByte()
        length += 2
    }

    fun u32(value: Long) {
        ensure(4)
        buffer[length] = value.toByte()
        buffer[length + 1] = (value ushr 8).toByte()
        buffer[length + 2] = (value ushr 16).toByte()
        buffer[length + 3] = (value ushr 24).toByte()
        length += 4
    }

    fun bytes(data: ByteArray) {
        ensure(data.size)
        System.arraycopy(data, 0, buffer, length, data.size)
        length += data.size
    }

    fun result(): ByteArray = buffer.copyOf(length)
}

private fun crcOf(data: ByteArray): Long = CRC32().apply { update(data) }.value

/** Writes the entries in the given order with the format's fixed header fields. */
fun writeZip(entries: List<ZipWriteEntry>): ByteArray {
    if (entries.size > 0xffff) throw fanoteError(FanoteErrorCode.TOO_MANY_ENTRIES, "More than 65535 entries")
    class Prepared(val name: ByteArray, val payload: ByteArray, val method: Int, val crc: Long, val size: Int)
    val prepared = entries.map { entry ->
        val problem = entryNameProblem(entry.name)
        if (problem != null || entry.name.endsWith('/')) {
            throw fanoteError(FanoteErrorCode.BAD_ENTRY_NAME, "Bad entry name \"${entry.name}\": ${problem ?: "directory"}")
        }
        var method = entry.method
        var payload = entry.data
        if (method == METHOD_DEFLATED) {
            val deflated = deflateRaw(entry.data)
            if (deflated.size < entry.data.size) payload = deflated else method = METHOD_STORED
        }
        Prepared(entry.name.toByteArray(Charsets.UTF_8), payload, method, crcOf(entry.data), entry.data.size)
    }
    val total = prepared.fold(22L) { sum, entry -> sum + 30 + entry.name.size + entry.payload.size + 46 + entry.name.size }
    if (total > MAX_U32 || total > Int.MAX_VALUE - 8L) throw fanoteError(FanoteErrorCode.TOO_LARGE, "Archive would exceed 4 GiB")
    val sink = ByteSink(total)
    val offsets = ArrayList<Int>()
    for (entry in prepared) {
        offsets.add(sink.length)
        sink.u32(LOCAL_SIG)
        sink.u16(20)
        sink.u16(FLAG_UTF8)
        sink.u16(entry.method)
        sink.u16(0)
        sink.u16(DOS_DATE_1980_01_01)
        sink.u32(entry.crc)
        sink.u32(entry.payload.size.toLong())
        sink.u32(entry.size.toLong())
        sink.u16(entry.name.size)
        sink.u16(0)
        sink.bytes(entry.name)
        sink.bytes(entry.payload)
    }
    val centralStart = sink.length
    prepared.forEachIndexed { index, entry ->
        sink.u32(CENTRAL_SIG)
        sink.u16(20)
        sink.u16(20)
        sink.u16(FLAG_UTF8)
        sink.u16(entry.method)
        sink.u16(0)
        sink.u16(DOS_DATE_1980_01_01)
        sink.u32(entry.crc)
        sink.u32(entry.payload.size.toLong())
        sink.u32(entry.size.toLong())
        sink.u16(entry.name.size)
        sink.u16(0)
        sink.u16(0)
        sink.u16(0)
        sink.u16(0)
        sink.u32(0)
        sink.u32(offsets[index].toLong())
        sink.bytes(entry.name)
    }
    val centralSize = sink.length - centralStart
    sink.u32(END_SIG)
    sink.u16(0)
    sink.u16(0)
    sink.u16(prepared.size)
    sink.u16(prepared.size)
    sink.u32(centralSize.toLong())
    sink.u32(centralStart.toLong())
    sink.u16(0)
    return sink.result()
}

class ZipEntryInfo(
    val name: String,
    val method: Int,
    val crc32: Long,
    val compressedSize: Long,
    val size: Long,
    val dataOffset: Long,
    val directory: Boolean,
)

class ZipDirectory(val entries: List<ZipEntryInfo>, val byName: Map<String, ZipEntryInfo>)

private fun u16(data: ByteArray, at: Long): Int = (data[at.toInt()].toInt() and 0xff) or ((data[at.toInt() + 1].toInt() and 0xff) shl 8)
private fun u32(data: ByteArray, at: Long): Long = u16(data, at).toLong() or (u16(data, at + 2).toLong() shl 16)

private const val CP437_HIGH =
    "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ "

private fun decodeName(raw: ByteArray, utf8Flag: Boolean): String {
    if (raw.all { it >= 0 }) return String(raw, Charsets.US_ASCII)
    try {
        return Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(raw))
            .toString()
    } catch (_: CharacterCodingException) {
        if (utf8Flag) throw fanoteError(FanoteErrorCode.BAD_ENTRY_NAME, "Entry name is not valid UTF-8")
    }
    return buildString { for (byte in raw) { val b = byte.toInt() and 0xff; append(if (b < 0x80) b.toChar() else CP437_HIGH[b - 0x80]) } }
}

/** Reads and checks the central directory; nothing is inflated. Same checks and order as readZipDirectory in zip.ts. */
fun readZipDirectory(data: ByteArray, limits: ZipLimits = ZipLimits()): ZipDirectory {
    val length = data.size.toLong()
    if (length > limits.maxArchiveBytes) throw fanoteError(FanoteErrorCode.TOO_LARGE, "Archive larger than ${limits.maxArchiveBytes} bytes")
    if (length < 22) throw fanoteError(FanoteErrorCode.NOT_ZIP, "Too short for a ZIP archive")
    var end = -1L
    val lowest = maxOf(0L, length - 22 - 0xffff)
    var at = length - 22
    while (at >= lowest) {
        if (u32(data, at) == END_SIG && at + 22 + u16(data, at + 20) == length) {
            end = at
            break
        }
        at -= 1
    }
    if (end < 0) throw fanoteError(FanoteErrorCode.NOT_ZIP, "No ZIP end record")
    if (end >= 20 && u32(data, end - 20) == ZIP64_LOCATOR_SIG) throw fanoteError(FanoteErrorCode.ZIP64, "ZIP64 archives are not supported")
    val disk = u16(data, end + 4)
    val centralDisk = u16(data, end + 6)
    val onDisk = u16(data, end + 8)
    val count = u16(data, end + 10)
    val centralSize = u32(data, end + 12)
    val centralStart = u32(data, end + 16)
    if (disk != 0 || centralDisk != 0 || onDisk != count) throw fanoteError(FanoteErrorCode.CORRUPT, "Multi-disk archives are not supported")
    if (count == 0xffff || centralSize == MAX_U32 || centralStart == MAX_U32) throw fanoteError(FanoteErrorCode.ZIP64, "ZIP64 archives are not supported")
    if (count > limits.maxEntries) throw fanoteError(FanoteErrorCode.TOO_MANY_ENTRIES, "More than ${limits.maxEntries} entries")
    if (centralStart + centralSize != end) throw fanoteError(FanoteErrorCode.CORRUPT, "Central directory does not end at the end record")

    val entries = ArrayList<ZipEntryInfo>()
    val byName = LinkedHashMap<String, ZipEntryInfo>()
    val folded = HashSet<String>()
    val ranges = ArrayList<LongArray>()
    var total = 0L
    at = centralStart
    repeat(count) {
        if (at + 46 > end || u32(data, at) != CENTRAL_SIG) throw fanoteError(FanoteErrorCode.CORRUPT, "Bad central directory entry")
        val madeBy = u16(data, at + 4)
        val flags = u16(data, at + 8)
        val method = u16(data, at + 10)
        val crc = u32(data, at + 16)
        val compressedSize = u32(data, at + 20)
        val size = u32(data, at + 24)
        val nameLength = u16(data, at + 28)
        val extraLength = u16(data, at + 30)
        val commentLength = u16(data, at + 32)
        val diskStart = u16(data, at + 34)
        val external = u32(data, at + 38)
        val localOffset = u32(data, at + 42)
        val next = at + 46 + nameLength + extraLength + commentLength
        if (next > end) throw fanoteError(FanoteErrorCode.CORRUPT, "Central directory entry overruns")
        val rawName = data.copyOfRange((at + 46).toInt(), (at + 46 + nameLength).toInt())
        if (flags and 0x0001 != 0 || flags and 0x0040 != 0) throw fanoteError(FanoteErrorCode.ENCRYPTED, "Encrypted entries are not supported")
        if (method != METHOD_STORED && method != METHOD_DEFLATED) throw fanoteError(FanoteErrorCode.UNSUPPORTED_METHOD, "Compression method $method is not supported")
        if (compressedSize == MAX_U32 || size == MAX_U32 || localOffset == MAX_U32) throw fanoteError(FanoteErrorCode.ZIP64, "ZIP64 entries are not supported")
        if (diskStart != 0) throw fanoteError(FanoteErrorCode.CORRUPT, "Multi-disk archives are not supported")
        val name = decodeName(rawName, flags and FLAG_UTF8 != 0)
        val fileType = (external ushr 16) and 0xf000L
        if (madeBy ushr 8 == 3 && fileType == 0xa000L) throw fanoteError(FanoteErrorCode.SYMLINK, "Entry \"$name\" is a symbolic link")
        val normalized = Normalizer.normalize(name, Normalizer.Form.NFC)
        val problem = entryNameProblem(normalized)
        if (problem != null) throw fanoteError(FanoteErrorCode.BAD_ENTRY_NAME, "Bad entry name \"$name\": $problem")
        val directory = normalized.endsWith('/')
        if (directory && size != 0L) throw fanoteError(FanoteErrorCode.CORRUPT, "Directory entry \"$name\" has data")
        if (method == METHOD_STORED && compressedSize != size) throw fanoteError(FanoteErrorCode.CORRUPT, "Stored entry \"$name\" has two sizes")
        if (size > limits.maxEntryBytes) throw fanoteError(FanoteErrorCode.TOO_LARGE, "Entry \"$name\" is larger than ${limits.maxEntryBytes} bytes")
        total += size
        if (total > limits.maxTotalBytes) throw fanoteError(FanoteErrorCode.TOO_LARGE, "Entries add up to more than ${limits.maxTotalBytes} bytes")
        val key = if (directory) normalized else entryFoldKey(normalized)
        if (byName.containsKey(normalized) || key in folded) throw fanoteError(FanoteErrorCode.DUPLICATE_ENTRY, "Entry \"$name\" appears twice")

        if (localOffset + 30 > centralStart || u32(data, localOffset) != LOCAL_SIG) throw fanoteError(FanoteErrorCode.CORRUPT, "Bad local header for \"$name\"")
        val localFlags = u16(data, localOffset + 6)
        val localMethod = u16(data, localOffset + 8)
        val localNameLength = u16(data, localOffset + 26)
        val localExtraLength = u16(data, localOffset + 28)
        val sameName = localNameLength == nameLength && localOffset + 30 + localNameLength <= length &&
            (0 until nameLength).all { data[(localOffset + 30 + it).toInt()] == rawName[it] }
        if (localMethod != method || localFlags and 0x0001 != 0 || !sameName) {
            throw fanoteError(FanoteErrorCode.CORRUPT, "Local header of \"$name\" does not match the directory")
        }
        val dataOffset = localOffset + 30 + localNameLength + localExtraLength
        val dataEnd = dataOffset + compressedSize
        if (dataEnd > centralStart) throw fanoteError(FanoteErrorCode.CORRUPT, "Entry \"$name\" runs into the directory")
        ranges.add(longArrayOf(localOffset, dataEnd))

        val info = ZipEntryInfo(normalized, method, crc, compressedSize, size, dataOffset, directory)
        entries.add(info)
        byName[normalized] = info
        folded.add(key)
        at = next
    }
    if (at != end) throw fanoteError(FanoteErrorCode.CORRUPT, "Central directory size does not match its entries")
    ranges.sortBy { it[0] }
    for (i in 1 until ranges.size) {
        if (ranges[i][0] < ranges[i - 1][1]) throw fanoteError(FanoteErrorCode.OVERLAP, "Entries overlap")
    }
    return ZipDirectory(entries, byName)
}

/** Uncompressed, CRC-checked bytes of one entry; never allocates or inflates past the declared size. */
fun extractZipEntry(data: ByteArray, entry: ZipEntryInfo): ByteArray {
    val start = entry.dataOffset.toInt()
    val bytes = if (entry.method == METHOD_STORED) {
        data.copyOfRange(start, start + entry.compressedSize.toInt())
    } else {
        inflateBounded(data, start, entry.compressedSize.toInt(), entry.size.toInt(), entry.name)
    }
    if (bytes.size.toLong() != entry.size) throw fanoteError(FanoteErrorCode.SIZE_MISMATCH, "Entry ${entry.name} has the wrong size")
    if (crcOf(bytes) != entry.crc32) throw fanoteError(FanoteErrorCode.CRC_MISMATCH, "Entry ${entry.name} is damaged (CRC mismatch)")
    return bytes
}

private fun inflateBounded(data: ByteArray, offset: Int, length: Int, size: Int, name: String): ByteArray {
    val inflater = Inflater(true)
    try {
        inflater.setInput(data, offset, length)
        val out = ByteArray(size)
        var produced = 0
        while (produced < size) {
            val n = inflater.inflate(out, produced, size - produced)
            if (n == 0) {
                if (inflater.finished()) {
                    throw fanoteError(FanoteErrorCode.SIZE_MISMATCH, "Entry $name inflated to $produced bytes, $size declared")
                }
                throw fanoteError(FanoteErrorCode.CORRUPT, "Damaged compressed data: unexpected end")
            }
            produced += n
        }
        if (!inflater.finished()) {
            val probe = ByteArray(1)
            val n = inflater.inflate(probe)
            if (n > 0) throw fanoteError(FanoteErrorCode.SIZE_MISMATCH, "Entry $name inflates past its declared size")
            if (!inflater.finished()) throw fanoteError(FanoteErrorCode.CORRUPT, "Damaged compressed data: unexpected end")
        }
        return out
    } catch (error: DataFormatException) {
        throw fanoteError(FanoteErrorCode.CORRUPT, "Damaged compressed data: ${error.message}")
    } finally {
        inflater.end()
    }
}
