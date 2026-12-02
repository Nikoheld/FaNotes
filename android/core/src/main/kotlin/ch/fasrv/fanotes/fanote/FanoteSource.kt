package ch.fasrv.fanotes.fanote

import java.io.Closeable
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.channels.FileChannel

/*
 * Random access to an archive's bytes, so a big note (a 50 MB PDF) is never held in memory: the reader fetches the end
 * record, the central directory and each local header, and entries are streamed or read by offset (stored entries are
 * the file's own bytes). The byte-array source keeps the old in-memory API and the golden vectors unchanged.
 */

interface FanoteSource : Closeable {
    val length: Long

    /** Reads exactly [len] bytes at [at] into [dst], or throws [IOException] when the source is shorter. */
    fun readFully(at: Long, dst: ByteArray, off: Int = 0, len: Int = dst.size - off)

    override fun close() {}
}

class ByteArrayFanoteSource(private val data: ByteArray) : FanoteSource {
    override val length: Long get() = data.size.toLong()

    override fun readFully(at: Long, dst: ByteArray, off: Int, len: Int) {
        if (at < 0 || at + len > data.size) throw EOFException("Read past the end of the archive")
        System.arraycopy(data, at.toInt(), dst, off, len)
    }
}

/**
 * A file opened for positional reads (a [FileChannel] from a plain file or an Android `ParcelFileDescriptor`). The
 * length is taken once when it is opened: an archive that changes meanwhile fails its CRC or size checks, never
 * reads half of two versions silently.
 */
class ChannelFanoteSource(private val channel: FileChannel, private val owner: Closeable? = null) : FanoteSource {
    override val length: Long = channel.size()

    override fun readFully(at: Long, dst: ByteArray, off: Int, len: Int) {
        if (at < 0 || at + len > length) throw EOFException("Read past the end of the archive")
        val buffer = ByteBuffer.wrap(dst, off, len)
        var position = at
        while (buffer.hasRemaining()) {
            val n = channel.read(buffer, position)
            if (n < 0) throw EOFException("Read past the end of the archive")
            position += n
        }
    }

    override fun close() {
        runCatching { channel.close() }
        runCatching { owner?.close() }
    }

    companion object {
        fun open(file: File): ChannelFanoteSource {
            val raf = RandomAccessFile(file, "r")
            return ChannelFanoteSource(raf.channel, raf)
        }
    }
}

/** A window of [length] bytes at [start] of [source], read in chunks (stored entries, compressed data). */
class FanoteRangeStream(
    private val source: FanoteSource,
    private val start: Long,
    private val length: Long,
) : InputStream() {
    private var position = 0L

    override fun read(): Int {
        val one = ByteArray(1)
        return if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 0xff
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
        if (len == 0) return 0
        val left = length - position
        if (left <= 0) return -1
        val n = minOf(len.toLong(), left).toInt()
        source.readFully(start + position, b, off, n)
        position += n
        return n
    }

    override fun skip(n: Long): Long {
        val step = minOf(maxOf(n, 0L), length - position)
        position += step
        return step
    }

    override fun available(): Int = minOf(Int.MAX_VALUE.toLong(), length - position).toInt()
}

/** Little-endian reads through a small block cache, so the directory walk costs a few reads, not one per field. */
internal class SourceReader(val source: FanoteSource) {
    private val blockSize = 64 * 1024
    private var blockStart = -1L
    private var block = ByteArray(0)

    private fun byteAt(at: Long): Int {
        if (at < 0 || at >= source.length) throw fanoteError(FanoteErrorCode.CORRUPT, "Read past the end of the archive")
        if (blockStart < 0 || at < blockStart || at >= blockStart + block.size) {
            val start = (at / blockSize) * blockSize
            val size = minOf(blockSize.toLong(), source.length - start).toInt()
            val next = ByteArray(size)
            try {
                source.readFully(start, next)
            } catch (error: IOException) {
                throw fanoteError(FanoteErrorCode.CORRUPT, "The archive could not be read: ${error.message}")
            }
            block = next
            blockStart = start
        }
        return block[(at - blockStart).toInt()].toInt() and 0xff
    }

    fun u8(at: Long): Int = byteAt(at)
    fun u16(at: Long): Int = byteAt(at) or (byteAt(at + 1) shl 8)
    fun u32(at: Long): Long = u16(at).toLong() or (u16(at + 2).toLong() shl 16)

    fun bytes(at: Long, length: Int): ByteArray {
        val out = ByteArray(length)
        for (i in 0 until length) out[i] = byteAt(at + i).toByte()
        return out
    }
}
