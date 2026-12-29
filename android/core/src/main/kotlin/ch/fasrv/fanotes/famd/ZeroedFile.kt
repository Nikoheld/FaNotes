package ch.fasrv.fanotes.famd

// A power cut can leave a file with its size and zero bytes in place of its content: all of it, or from some place to the end.
// The desktop and the web app decide the same way (src/lib/zeroedFile.ts); the shared cases are
// fanotes/scripts/fixtures/zeroed-file-cases.json.

/** So many zero bytes at the end of a text are no text. A few can be left by an old program and stay valid. */
private const val ZERO_REST = 16

/** Kinds that are text to the last byte. A PDF or a picture may well end with zeros. */
private fun isTextToTheEnd(path: String) = isFamdSyncPath(path) || path.endsWith(".json", ignoreCase = true)

/** Nothing but zeros, whatever the file is: there is nothing in it to keep. Any other file costs a look at its first byte. */
fun isOnlyZeros(bytes: ByteArray): Boolean = bytes.isNotEmpty() && bytes.all { it == 0.toByte() }

/** [isOnlyZeros] of a file read from its stream, up to the first byte that is not zero. */
fun isOnlyZeros(input: java.io.InputStream): Boolean {
    val buffer = ByteArray(64 * 1024)
    var any = false
    while (true) {
        val count = input.read(buffer)
        if (count < 0) return any
        for (index in 0 until count) if (buffer[index] != 0.toByte()) return false
        if (count > 0) any = true
    }
}

/** Notices on the way whether a file that is read anyway holds nothing but zeros: [onlyZeros] once it is read to its end. */
class ZeroWatch(input: java.io.InputStream) : java.io.FilterInputStream(input) {
    private var any = false
    private var other = false
    val onlyZeros: Boolean get() = any && !other

    override fun read(): Int = super.read().also { if (it >= 0) { any = true; if (it != 0) other = true } }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int = super.read(buffer, offset, length).also { count ->
        if (count > 0 && !other) {
            any = true
            for (index in offset until offset + count) if (buffer[index] != 0.toByte()) { other = true; break }
        }
    }
}

/** [isZeroedFile] of a text that was read already (the task list, the calendar): a list from it would be written over the good one. */
fun isZeroedText(text: String): Boolean = text.isNotEmpty() && (text.all { it == '\u0000' } ||
    (text.length >= ZERO_REST && (text.length - ZERO_REST until text.length).all { text[it] == '\u0000' }))

/** The content is gone, all of it or its rest: like a file that was cut off, it is never sent and never put over a good one. */
fun isZeroedFile(path: String, bytes: ByteArray): Boolean = isOnlyZeros(bytes) ||
    (isTextToTheEnd(path) && bytes.size > ZERO_REST && (bytes.size - ZERO_REST until bytes.size).all { bytes[it] == 0.toByte() })
