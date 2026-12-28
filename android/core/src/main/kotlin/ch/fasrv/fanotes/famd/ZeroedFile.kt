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

/** The content is gone, all of it or its rest: like a file that was cut off, it is never sent and never put over a good one. */
fun isZeroedFile(path: String, bytes: ByteArray): Boolean = isOnlyZeros(bytes) ||
    (isTextToTheEnd(path) && bytes.size > ZERO_REST && (bytes.size - ZERO_REST until bytes.size).all { bytes[it] == 0.toByte() })
