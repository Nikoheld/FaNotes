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

private fun crcOf(data: ByteArray): Long = CRC32().apply { update(data) }.value

/**
 * One entry as it will be written: name bytes, method, CRC, sizes, and the payload (compressed or stored bytes).
 * [payload] writes exactly [compressedSize] bytes; a streamed entry copies them from its source instead of holding
 * them. [writeZipTo] is the only place that lays out headers, so the in-memory and the streaming writer give the same
 * bytes by construction.
 */
class ZipEntryPlan(
    val name: String,
    val method: Int,
    val crc: Long,
    val compressedSize: Long,
    val size: Long,
    val payload: (java.io.OutputStream) -> Unit,
) {
    internal val nameBytes: ByteArray = name.toByteArray(Charsets.UTF_8)
}

private fun checkWriteName(name: String) {
    val problem = entryNameProblem(name)
    if (problem != null || name.endsWith('/')) {
        throw fanoteError(FanoteErrorCode.BAD_ENTRY_NAME, "Bad entry name \"$name\": ${problem ?: "directory"}")
    }
}

/** The plan of an in-memory entry: deflated when that is smaller, stored otherwise. */
fun planZipEntry(entry: ZipWriteEntry): ZipEntryPlan {
    checkWriteName(entry.name)
    var method = entry.method
    var payload = entry.data
    if (method == METHOD_DEFLATED) {
        val deflated = deflateRaw(entry.data)
        if (deflated.size < entry.data.size) payload = deflated else method = METHOD_STORED
    }
    val bytes = payload
    return ZipEntryPlan(entry.name, method, crcOf(entry.data), bytes.size.toLong(), entry.data.size.toLong()) { it.write(bytes) }
}

/** A stored entry whose bytes are copied from [open] at write time; [crc] and [size] come from a first pass. */
fun planStoredZipEntry(name: String, crc: Long, size: Long, open: () -> java.io.InputStream): ZipEntryPlan {
    checkWriteName(name)
    return ZipEntryPlan(name, METHOD_STORED, crc, size, size) { out ->
        open().use { input ->
            val buffer = ByteArray(64 * 1024)
            var left = size
            while (left > 0) {
                val n = input.read(buffer, 0, minOf(buffer.size.toLong(), left).toInt())
                if (n < 0) throw java.io.IOException("Entry $name became shorter while it was written")
                out.write(buffer, 0, n)
                left -= n
            }
        }
    }
}

/** Total archive size for [plans] (no ZIP64: refused past 4 GiB). */
fun zipSizeOf(plans: List<ZipEntryPlan>): Long =
    plans.fold(22L) { sum, entry -> sum + 30 + entry.nameBytes.size + entry.compressedSize + 46 + entry.nameBytes.size }

private class LeWriter(val out: java.io.OutputStream) {
    var length = 0L
        private set
    private val scratch = ByteArray(4)

    fun u16(value: Int) {
        scratch[0] = value.toByte()
        scratch[1] = (value ushr 8).toByte()
        out.write(scratch, 0, 2)
        length += 2
    }

    fun u32(value: Long) {
        scratch[0] = value.toByte()
        scratch[1] = (value ushr 8).toByte()
        scratch[2] = (value ushr 16).toByte()
        scratch[3] = (value ushr 24).toByte()
        out.write(scratch, 0, 4)
        length += 4
    }

    fun bytes(data: ByteArray) {
        out.write(data)
        length += data.size
    }

    fun skip(count: Long) {
        length += count
    }
}

/** Writes the planned entries in the given order with the format's fixed header fields. */
fun writeZipTo(plans: List<ZipEntryPlan>, out: java.io.OutputStream) {
    if (plans.size > 0xffff) throw fanoteError(FanoteErrorCode.TOO_MANY_ENTRIES, "More than 65535 entries")
    if (zipSizeOf(plans) > MAX_U32) throw fanoteError(FanoteErrorCode.TOO_LARGE, "Archive would exceed 4 GiB")
    val sink = LeWriter(out)
    val offsets = ArrayList<Long>()
    for (entry in plans) {
        offsets.add(sink.length)
        sink.u32(LOCAL_SIG)
        sink.u16(20)
        sink.u16(FLAG_UTF8)
        sink.u16(entry.method)
        sink.u16(0)
        sink.u16(DOS_DATE_1980_01_01)
        sink.u32(entry.crc)
        sink.u32(entry.compressedSize)
        sink.u32(entry.size)
        sink.u16(entry.nameBytes.size)
        sink.u16(0)
        sink.bytes(entry.nameBytes)
        entry.payload(out)
        sink.skip(entry.compressedSize)
    }
    val centralStart = sink.length
    plans.forEachIndexed { index, entry ->
        sink.u32(CENTRAL_SIG)
        sink.u16(20)
        sink.u16(20)
        sink.u16(FLAG_UTF8)
        sink.u16(entry.method)
        sink.u16(0)
        sink.u16(DOS_DATE_1980_01_01)
        sink.u32(entry.crc)
        sink.u32(entry.compressedSize)
        sink.u32(entry.size)
        sink.u16(entry.nameBytes.size)
        sink.u16(0)
        sink.u16(0)
        sink.u16(0)
        sink.u16(0)
        sink.u32(0)
        sink.u32(offsets[index])
        sink.bytes(entry.nameBytes)
    }
    val centralSize = sink.length - centralStart
    sink.u32(END_SIG)
    sink.u16(0)
    sink.u16(0)
    sink.u16(plans.size)
    sink.u16(plans.size)
    sink.u32(centralSize)
    sink.u32(centralStart)
    sink.u16(0)
}

/** Writes the entries in the given order with the format's fixed header fields. */
fun writeZip(entries: List<ZipWriteEntry>): ByteArray {
    if (entries.size > 0xffff) throw fanoteError(FanoteErrorCode.TOO_MANY_ENTRIES, "More than 65535 entries")
    val plans = entries.map(::planZipEntry)
    val total = zipSizeOf(plans)
    if (total > MAX_U32 || total > Int.MAX_VALUE - 8L) throw fanoteError(FanoteErrorCode.TOO_LARGE, "Archive would exceed 4 GiB")
    val sink = ExactByteSink(total.toInt())
    writeZipTo(plans, sink)
    return sink.result()
}

private class ExactByteSink(capacity: Int) : java.io.OutputStream() {
    private val buffer = ByteArray(capacity)
    private var length = 0

    override fun write(b: Int) {
        buffer[length++] = b.toByte()
    }

    override fun write(b: ByteArray, off: Int, len: Int) {
        System.arraycopy(b, off, buffer, length, len)
        length += len
    }

    fun result(): ByteArray = if (length == buffer.size) buffer else buffer.copyOf(length)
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
fun readZipDirectory(data: ByteArray, limits: ZipLimits = ZipLimits()): ZipDirectory =
    readZipDirectory(ByteArrayFanoteSource(data), limits)

/** [readZipDirectory] over a random-access source: reads the end record, the directory and the local headers only. */
fun readZipDirectory(source: FanoteSource, limits: ZipLimits = ZipLimits()): ZipDirectory {
    val data = SourceReader(source)
    val length = source.length
    if (length > limits.maxArchiveBytes) throw fanoteError(FanoteErrorCode.TOO_LARGE, "Archive larger than ${limits.maxArchiveBytes} bytes")
    if (length < 22) throw fanoteError(FanoteErrorCode.NOT_ZIP, "Too short for a ZIP archive")
    var end = -1L
    val lowest = maxOf(0L, length - 22 - 0xffff)
    var at = length - 22
    while (at >= lowest) {
        if (data.u32(at) == END_SIG && at + 22 + data.u16(at + 20) == length) {
            end = at
            break
        }
        at -= 1
    }
    if (end < 0) throw fanoteError(FanoteErrorCode.NOT_ZIP, "No ZIP end record")
    if (end >= 20 && data.u32(end - 20) == ZIP64_LOCATOR_SIG) throw fanoteError(FanoteErrorCode.ZIP64, "ZIP64 archives are not supported")
    val disk = data.u16(end + 4)
    val centralDisk = data.u16(end + 6)
    val onDisk = data.u16(end + 8)
    val count = data.u16(end + 10)
    val centralSize = data.u32(end + 12)
    val centralStart = data.u32(end + 16)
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
        if (at + 46 > end || data.u32(at) != CENTRAL_SIG) throw fanoteError(FanoteErrorCode.CORRUPT, "Bad central directory entry")
        val madeBy = data.u16(at + 4)
        val flags = data.u16(at + 8)
        val method = data.u16(at + 10)
        val crc = data.u32(at + 16)
        val compressedSize = data.u32(at + 20)
        val size = data.u32(at + 24)
        val nameLength = data.u16(at + 28)
        val extraLength = data.u16(at + 30)
        val commentLength = data.u16(at + 32)
        val diskStart = data.u16(at + 34)
        val external = data.u32(at + 38)
        val localOffset = data.u32(at + 42)
        val next = at + 46 + nameLength + extraLength + commentLength
        if (next > end) throw fanoteError(FanoteErrorCode.CORRUPT, "Central directory entry overruns")
        val rawName = data.bytes(at + 46, nameLength)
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

        if (localOffset + 30 > centralStart || data.u32(localOffset) != LOCAL_SIG) throw fanoteError(FanoteErrorCode.CORRUPT, "Bad local header for \"$name\"")
        val localFlags = data.u16(localOffset + 6)
        val localMethod = data.u16(localOffset + 8)
        val localNameLength = data.u16(localOffset + 26)
        val localExtraLength = data.u16(localOffset + 28)
        val sameName = localNameLength == nameLength && localOffset + 30 + localNameLength <= length &&
            (0 until nameLength).all { data.u8(localOffset + 30 + it).toByte() == rawName[it] }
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
fun extractZipEntry(data: ByteArray, entry: ZipEntryInfo): ByteArray = extractZipEntry(ByteArrayFanoteSource(data), entry)

/** [extractZipEntry] from a random-access source. */
fun extractZipEntry(source: FanoteSource, entry: ZipEntryInfo): ByteArray {
    if (entry.size > Int.MAX_VALUE - 8L) throw fanoteError(FanoteErrorCode.TOO_LARGE, "Entry ${entry.name} is too large to read into memory")
    val out = ExactByteSink(entry.size.toInt())
    copyZipEntry(source, entry, out)
    return out.result()
}

/**
 * Streams one entry's uncompressed bytes to [out] in 64 KiB steps and checks size and CRC at the end; returns the
 * SHA-256 (hex) of what was written. Inflation never produces more than the declared size. A caller that writes to a
 * file must discard it when this throws (the bytes written so far are not trustworthy).
 */
fun copyZipEntry(source: FanoteSource, entry: ZipEntryInfo, out: java.io.OutputStream): String {
    val crc = CRC32()
    val digest = java.security.MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    var produced = 0L
    fun emit(chunk: ByteArray, count: Int) {
        if (produced + count > entry.size) throw fanoteError(FanoteErrorCode.SIZE_MISMATCH, "Entry ${entry.name} inflates past its declared size")
        crc.update(chunk, 0, count)
        digest.update(chunk, 0, count)
        out.write(chunk, 0, count)
        produced += count
    }
    try {
        if (entry.method == METHOD_STORED) {
            var at = entry.dataOffset
            var left = entry.compressedSize
            while (left > 0) {
                val n = minOf(buffer.size.toLong(), left).toInt()
                source.readFully(at, buffer, 0, n)
                emit(buffer, n)
                at += n
                left -= n
            }
        } else {
            inflateStreaming(source, entry, buffer, ::emit)
        }
    } catch (error: java.io.EOFException) {
        throw fanoteError(FanoteErrorCode.CORRUPT, "Entry ${entry.name} runs past the end of the archive")
    }
    if (produced != entry.size) throw fanoteError(FanoteErrorCode.SIZE_MISMATCH, "Entry ${entry.name} has the wrong size")
    if (crc.value != entry.crc32) throw fanoteError(FanoteErrorCode.CRC_MISMATCH, "Entry ${entry.name} is damaged (CRC mismatch)")
    return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
}

private fun inflateStreaming(source: FanoteSource, entry: ZipEntryInfo, out: ByteArray, emit: (ByteArray, Int) -> Unit) {
    val inflater = Inflater(true)
    val input = ByteArray(64 * 1024)
    var inputAt = entry.dataOffset
    var inputLeft = entry.compressedSize
    var produced = 0L
    try {
        while (true) {
            if (inflater.needsInput() && inputLeft > 0) {
                val n = minOf(input.size.toLong(), inputLeft).toInt()
                source.readFully(inputAt, input, 0, n)
                inflater.setInput(input, 0, n)
                inputAt += n
                inputLeft -= n
            }
            // Ask for one byte more than declared at the end, so data past the declared size is noticed.
            val want = minOf(out.size.toLong(), entry.size - produced + 1).toInt()
            val n = inflater.inflate(out, 0, want)
            if (n > 0) {
                if (produced + n > entry.size) throw fanoteError(FanoteErrorCode.SIZE_MISMATCH, "Entry ${entry.name} inflates past its declared size")
                emit(out, n)
                produced += n
                continue
            }
            if (inflater.finished()) break
            if (inflater.needsDictionary()) throw fanoteError(FanoteErrorCode.CORRUPT, "Damaged compressed data: preset dictionary")
            if (inflater.needsInput() && inputLeft == 0L) throw fanoteError(FanoteErrorCode.CORRUPT, "Damaged compressed data: unexpected end")
        }
        if (produced != entry.size) {
            throw fanoteError(FanoteErrorCode.SIZE_MISMATCH, "Entry ${entry.name} inflated to $produced bytes, ${entry.size} declared")
        }
    } catch (error: DataFormatException) {
        throw fanoteError(FanoteErrorCode.CORRUPT, "Damaged compressed data: ${error.message}")
    } finally {
        inflater.end()
    }
}
