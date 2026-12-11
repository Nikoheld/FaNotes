package ch.fasrv.fanotes.sync

import java.io.InputStream
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec

/*
 * Chunked (resumable) uploads, FANOTE-CHUNKED-UPLOAD.md. Cloudflare in front of the sync server refuses request
 * bodies over 100 MB, so a file whose ciphertext is larger than `chunkedUpload.minBytes` is sent in sequential
 * PATCH chunks. The ciphertext is never held whole: it is AES-GCM exactly as [encryptBytes] writes it
 * (`iv || ciphertext || tag`), computed in CTR mode with the GHASH tag kept from a first pass, so any byte range can be
 * produced again from the plain file, also after the process was killed.
 */

/** The server's size rules (`GET /limits`), with the documented fallbacks for an older or unreachable server. */
data class SyncLimits(
    val maxFileBytes: Long = 256L * 1024 * 1024,
    val maxSingleRequestBytes: Long = 90L * 1024 * 1024,
    val chunkedMinBytes: Long = 16L * 1024 * 1024,
    val chunkBytes: Long = 32L * 1024 * 1024,
    val maxChunkBytes: Long = 90L * 1024 * 1024,
    /** False on a server without the upload routes (an older one): everything goes by PUT as before. */
    val chunked: Boolean = true,
) {
    /** A ciphertext body of [cipherBytes] goes through the chunked upload. */
    fun wantsChunked(cipherBytes: Long): Boolean = chunked && (cipherBytes > chunkedMinBytes || cipherBytes > maxSingleRequestBytes)

    /**
     * The chunk size this device sends: the server's recommendation, never above its hard cap or the single-request
     * limit, and at most [ANDROID_CHUNK_CAP] so a chunk is a modest buffer on a tablet or a phone.
     */
    fun sendChunkBytes(): Int = minOf(chunkBytes, maxChunkBytes, maxSingleRequestBytes, ANDROID_CHUNK_CAP).coerceAtLeast(1L).toInt()

    companion object {
        /** The largest chunk an Android client holds in memory at once. */
        const val ANDROID_CHUNK_CAP = 16L * 1024 * 1024
    }
}

internal fun parseSyncLimits(json: ch.fasrv.fanotes.json.JsonValue.Obj): SyncLimits {
    val defaults = SyncLimits()
    val chunked = json.obj("chunkedUpload")
    fun positive(value: Double?): Long? = value?.toLong()?.takeIf { it > 0 }
    return SyncLimits(
        maxFileBytes = positive(json.double("maxFileBytes")) ?: defaults.maxFileBytes,
        maxSingleRequestBytes = positive(json.double("maxSingleRequestBytes")) ?: defaults.maxSingleRequestBytes,
        chunkedMinBytes = positive(chunked?.double("minBytes")) ?: defaults.chunkedMinBytes,
        chunkBytes = positive(chunked?.double("chunkBytes")) ?: defaults.chunkBytes,
        maxChunkBytes = positive(chunked?.double("maxChunkBytes")) ?: defaults.maxChunkBytes,
        // A server that names no `chunkedUpload` has no upload routes yet (the limits route came first).
        chunked = chunked != null,
    )
}

/** The plain bytes of an upload, opened as often as needed (a file, or bytes already in memory). */
interface UploadPlain {
    val size: Long
    fun open(): InputStream
}

class BytesUploadPlain(private val bytes: ByteArray) : UploadPlain {
    override val size: Long get() = bytes.size.toLong()
    override fun open(): InputStream = bytes.inputStream()
}

/**
 * What the first pass over the plain bytes gives: the whole ciphertext's size and SHA-256, the GCM tag, and the
 * SHA-256 of the plain bytes this pass read (the caller checks them against the hash its meta names).
 */
data class SealedUpload(val size: Long, val sha256: String, val tag: ByteArray, val plainSha256: String)

/**
 * AES-GCM over a stream, byte for byte what `Cipher("AES/GCM/NoPadding")` gives for the same key, IV and AAD (the
 * tests compare them). Android's own GCM buffers the whole input until the end, which a 256 MiB file must never do.
 */
class StreamingGcm(private val keys: SyncKeys, private val fileId: String, private val iv: ByteArray) {
    init {
        require(iv.size == GCM_IV_BYTES)
    }

    private val aad = fileId.toByteArray(Charsets.UTF_8)

    private fun ecb(block: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/ECB/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, keys.data)
        return cipher.doFinal(block)
    }

    /** The counter block of plain block [index]: `iv || (2 + index)` (the first counter after J0). */
    private fun counter(index: Long): ByteArray {
        val block = iv.copyOf(16)
        val value = 2L + index
        block[12] = (value ushr 24).toByte()
        block[13] = (value ushr 16).toByte()
        block[14] = (value ushr 8).toByte()
        block[15] = value.toByte()
        return block
    }

    private fun ctr(index: Long): Cipher {
        val cipher = Cipher.getInstance("AES/CTR/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, keys.data, IvParameterSpec(counter(index)))
        return cipher
    }

    /** First pass: the ciphertext's SHA-256 and size, the tag and the plain bytes' SHA-256, in 64 KiB steps. */
    fun seal(plain: UploadPlain): SealedUpload {
        val ghash = Ghash(ecb(ByteArray(16)))
        ghash.update(aad)
        ghash.pad()
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update(iv)
        val plainDigest = MessageDigest.getInstance("SHA-256")
        val cipher = ctr(0)
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        plain.open().use { input ->
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                if (read == 0) continue
                plainDigest.update(buffer, 0, read)
                val out = cipher.update(buffer, 0, read) ?: ByteArray(0)
                ghash.update(out)
                digest.update(out)
                total += out.size
            }
            cipher.doFinal()?.let { rest -> ghash.update(rest); digest.update(rest); total += rest.size }
        }
        if (total != plain.size) throw java.io.IOException("The file changed while it was read for the upload.")
        ghash.pad()
        ghash.lengths(aad.size.toLong() * 8, total * 8)
        val j0 = iv.copyOf(16).also { it[15] = 1 }
        val mask = ecb(j0)
        val tag = ghash.result().also { for (i in it.indices) it[i] = (it[i].toInt() xor mask[i].toInt()).toByte() }
        digest.update(tag)
        return SealedUpload(GCM_IV_BYTES + total + 16, toHex(digest.digest()), tag, toHex(plainDigest.digest()))
    }

    /** Bytes `[offset, offset + length)` of the whole ciphertext `iv || ct || tag`, from the plain bytes. */
    fun range(plain: UploadPlain, tag: ByteArray, offset: Long, length: Int): ByteArray {
        val plainSize = plain.size
        val total = GCM_IV_BYTES + plainSize + 16
        require(offset >= 0 && length >= 0 && offset + length <= total)
        val out = ByteArray(length)
        var at = 0
        var position = offset
        // The IV.
        while (at < length && position < GCM_IV_BYTES) {
            out[at++] = iv[position.toInt()]
            position += 1
        }
        // The ciphertext: CTR from the block that holds the first byte, without the leading bytes of that block.
        val cipherEnd = GCM_IV_BYTES + plainSize
        if (at < length && position < cipherEnd) {
            val plainStart = position - GCM_IV_BYTES
            val count = minOf((length - at).toLong(), plainSize - plainStart).toInt()
            val block = plainStart / 16
            val skip = (plainStart % 16).toInt()
            val cipher = ctr(block)
            plain.open().use { input ->
                skipFully(input, block * 16)
                val buffer = ByteArray(64 * 1024)
                var dropped = 0
                var produced = 0
                while (produced < count) {
                    val want = minOf(buffer.size.toLong(), (skip - dropped + count - produced).toLong()).toInt()
                    val read = input.read(buffer, 0, want)
                    if (read < 0) throw java.io.IOException("The file is shorter than when the upload started.")
                    if (read == 0) continue
                    val enc = cipher.update(buffer, 0, read) ?: continue
                    var from = 0
                    if (dropped < skip) {
                        val drop = minOf(skip - dropped, enc.size)
                        dropped += drop
                        from = drop
                    }
                    val take = minOf(enc.size - from, count - produced)
                    enc.copyInto(out, at + produced, from, from + take)
                    produced += take
                }
            }
            at += count
            position += count
        }
        // The tag.
        while (at < length) {
            out[at++] = tag[(position - cipherEnd).toInt()]
            position += 1
        }
        return out
    }
}

/** The ciphertext of a download did not authenticate (wrong key, damaged or cut off): nothing of it may be used. */
class SyncDecryptFailed : java.io.IOException("The encrypted content is damaged.")

/**
 * [decryptBytes] over a stream: `iv || ciphertext || tag` of [cipherSize] bytes from [input], the plain bytes to
 * [output] as they are decrypted (CTR), the tag checked at the end over all of it (GHASH). Byte for byte what
 * `Cipher("AES/GCM/NoPadding")` gives, without holding the file: Android's own GCM buffers the whole input. The
 * plain bytes are only usable once this returns; on [SyncDecryptFailed] the caller drops what was written. Returns
 * the SHA-256 (hex) of the plain bytes.
 */
fun decryptStreaming(keys: SyncKeys, fileId: String, input: InputStream, cipherSize: Long, output: java.io.OutputStream): String {
    if (cipherSize < GCM_IV_BYTES + 16) throw SyncDecryptFailed()
    val iv = ByteArray(GCM_IV_BYTES)
    readFully(input, iv, GCM_IV_BYTES)
    val ecb = Cipher.getInstance("AES/ECB/NoPadding").apply { init(Cipher.ENCRYPT_MODE, keys.data) }
    val aad = fileId.toByteArray(Charsets.UTF_8)
    val ghash = Ghash(ecb.doFinal(ByteArray(16)))
    ghash.update(aad)
    ghash.pad()
    val counter = iv.copyOf(16).also { it[15] = 2 }
    val ctr = Cipher.getInstance("AES/CTR/NoPadding").apply { init(Cipher.ENCRYPT_MODE, keys.data, IvParameterSpec(counter)) }
    val plainDigest = MessageDigest.getInstance("SHA-256")
    val cipherBytes = cipherSize - GCM_IV_BYTES - 16
    val buffer = ByteArray(64 * 1024)
    var left = cipherBytes
    while (left > 0) {
        val read = input.read(buffer, 0, minOf(buffer.size.toLong(), left).toInt())
        if (read < 0) throw SyncDecryptFailed()
        if (read == 0) continue
        ghash.update(buffer, 0, read)
        val plain = ctr.update(buffer, 0, read)
        if (plain != null && plain.isNotEmpty()) {
            output.write(plain)
            plainDigest.update(plain)
        }
        left -= read
    }
    ctr.doFinal()?.takeIf { it.isNotEmpty() }?.let { output.write(it); plainDigest.update(it) }
    val tag = ByteArray(16)
    readFully(input, tag, 16)
    if (input.read() >= 0) throw SyncDecryptFailed()
    ghash.pad()
    ghash.lengths(aad.size.toLong() * 8, cipherBytes * 8)
    val mask = ecb.doFinal(iv.copyOf(16).also { it[15] = 1 })
    val expected = ghash.result().also { for (i in it.indices) it[i] = (it[i].toInt() xor mask[i].toInt()).toByte() }
    if (!MessageDigest.isEqual(expected, tag)) throw SyncDecryptFailed()
    output.flush()
    return toHex(plainDigest.digest())
}

private fun readFully(input: InputStream, into: ByteArray, count: Int) {
    var at = 0
    while (at < count) {
        val read = input.read(into, at, count - at)
        if (read < 0) throw SyncDecryptFailed()
        at += read
    }
}

private fun skipFully(input: InputStream, count: Long) {
    var left = count
    val scratch = ByteArray(64 * 1024)
    while (left > 0) {
        val skipped = input.skip(left)
        if (skipped > 0) {
            left -= skipped
            continue
        }
        val read = input.read(scratch, 0, minOf(scratch.size.toLong(), left).toInt())
        if (read < 0) throw java.io.IOException("The file is shorter than when the upload started.")
        left -= read
    }
}

/** GHASH of GCM (NIST SP 800-38D), with 4-bit tables per nibble position: 32 lookups per 16-byte block. */
internal class Ghash(h: ByteArray) {
    private val tableHi = LongArray(32 * 16)
    private val tableLo = LongArray(32 * 16)
    private var yHi = 0L
    private var yLo = 0L
    private val pending = ByteArray(16)
    private var pendingCount = 0

    init {
        // V_k = H * x^k; GCM bit k of a block is bit (127 - k) counting from the low end of (hi, lo).
        var vHi = readLong(h, 0)
        var vLo = readLong(h, 8)
        val basisHi = LongArray(128)
        val basisLo = LongArray(128)
        for (k in 0 until 128) {
            basisHi[k] = vHi
            basisLo[k] = vLo
            val lsb = vLo and 1L
            vLo = (vLo ushr 1) or (vHi shl 63)
            vHi = vHi ushr 1
            if (lsb != 0L) vHi = vHi xor -0x1f00000000000000L // 0xE1 << 56
        }
        for (position in 0 until 32) {
            for (nibble in 0 until 16) {
                var hi = 0L
                var lo = 0L
                for (bit in 0 until 4) {
                    if ((nibble shr (3 - bit)) and 1 != 0) {
                        hi = hi xor basisHi[position * 4 + bit]
                        lo = lo xor basisLo[position * 4 + bit]
                    }
                }
                tableHi[position * 16 + nibble] = hi
                tableLo[position * 16 + nibble] = lo
            }
        }
    }

    private fun block(data: ByteArray, offset: Int) {
        val xHi = yHi xor readLong(data, offset)
        val xLo = yLo xor readLong(data, offset + 8)
        var hi = 0L
        var lo = 0L
        for (i in 0 until 16) {
            val word = if (i < 8) xHi else xLo
            val byte = ((word ushr ((7 - (i and 7)) * 8)) and 0xff).toInt()
            val high = (2 * i) * 16 + (byte ushr 4)
            val low = (2 * i + 1) * 16 + (byte and 0x0f)
            hi = hi xor tableHi[high] xor tableHi[low]
            lo = lo xor tableLo[high] xor tableLo[low]
        }
        yHi = hi
        yLo = lo
    }

    fun update(data: ByteArray, offset: Int = 0, length: Int = data.size) {
        var at = offset
        var left = length
        if (pendingCount > 0) {
            val take = minOf(16 - pendingCount, left)
            data.copyInto(pending, pendingCount, at, at + take)
            pendingCount += take
            at += take
            left -= take
            if (pendingCount == 16) {
                block(pending, 0)
                pendingCount = 0
            }
        }
        while (left >= 16) {
            block(data, at)
            at += 16
            left -= 16
        }
        if (left > 0) {
            data.copyInto(pending, 0, at, at + left)
            pendingCount = left
        }
    }

    /** Pads the bytes so far to a whole block with zeros (the end of the AAD or of the ciphertext). */
    fun pad() {
        if (pendingCount == 0) return
        pending.fill(0, pendingCount, 16)
        block(pending, 0)
        pendingCount = 0
    }

    fun lengths(aadBits: Long, cipherBits: Long) {
        val block = ByteArray(16)
        writeLong(block, 0, aadBits)
        writeLong(block, 8, cipherBits)
        block(block, 0)
    }

    fun result(): ByteArray = ByteArray(16).also {
        writeLong(it, 0, yHi)
        writeLong(it, 8, yLo)
    }

    private fun readLong(data: ByteArray, offset: Int): Long {
        var value = 0L
        for (i in 0 until 8) value = (value shl 8) or (data[offset + i].toLong() and 0xff)
        return value
    }

    private fun writeLong(data: ByteArray, offset: Int, value: Long) {
        for (i in 0 until 8) data[offset + i] = (value ushr ((7 - i) * 8)).toByte()
    }
}

/**
 * An upload in progress, kept in the sync state so it resumes after the process was killed
 * (FANOTE-CHUNKED-UPLOAD.md 3): the server's ids, the whole ciphertext's size and SHA-256, the base revision and
 * flags it was created with, and the IV and tag that make the same ciphertext again from the same plain bytes.
 */
data class PendingUpload(
    val fileId: String,
    val uploadId: String,
    val size: Long,
    val sha256: String,
    val baseRevision: Long,
    val iv: String,
    val tag: String,
    /** SHA-256 of the plain bytes: another value means the local file changed, so the upload is aborted. */
    val plainSha256: String,
    val blank: Boolean,
    val clear: Boolean,
    /** `complete` was sent and its answer may have been lost: the next attempt repeats it before anything else. */
    val completing: Boolean = false,
)

/** The server's view of an upload (create, PATCH, GET). */
data class UploadStatus(val uploadId: String, val offset: Long, val size: Long)
