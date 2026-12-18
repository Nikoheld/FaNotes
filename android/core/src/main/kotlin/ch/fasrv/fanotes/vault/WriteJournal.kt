package ch.fasrv.fanotes.vault

import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest

/**
 * Redo journal for a vault whose writes are not atomic. A Storage Access Framework document is replaced by
 * truncating it and writing it again ("wt"); SAF has no rename-over, so the safe temp-file-and-replace that
 * [DirectoryVault] uses is not available there. A write that is cut off (the app killed, the battery gone) would
 * leave a short note, and the sync would see it as an edit.
 *
 * Before the document is touched, the complete new bytes are stored here (app-private storage, where a rename is
 * atomic), and they are removed only after the document was written and its length checked. Until then the path
 * counts as unfinished: the sync neither uploads it nor writes a remote version over it, and [recover] completes
 * the write from the journal, but only when the document still holds what the cut-off write can have left (nothing,
 * a prefix of the new bytes, or the untouched previous version). Anything else was changed outside the app after
 * the write was cut off; it is left as it is, and the path stays unfinished until the app saves it again.
 *
 * One journal per directory per process ([forDirectory]), so every vault instance of a tree sees the same state;
 * the constructor (a second instance, as after a restart) is for tests.
 */
class WriteJournal internal constructor(private val dir: File) {
    /** The previous version of the document as the write found it: size in bytes and modification time. */
    data class Previous(val size: Long, val mtimeMs: Long)

    class Entry(val path: String, val bytes: ByteArray, val previous: Previous?)

    private val pending = mutableSetOf<String>()

    init {
        dir.mkdirs()
        for (file in records()) {
            val path = runCatching { readRecord(file).path }.getOrNull()
            if (path == null) file.delete() else pending += path
        }
        // A record whose rename never happened was not in effect yet: the document was not touched for it.
        dir.listFiles { file -> file.name.endsWith(".tmp") }?.forEach { it.delete() }
    }

    @Synchronized
    fun isPending(path: String): Boolean = path in pending

    @Synchronized
    fun hasPending(): Boolean = pending.isNotEmpty()

    /** Stores [bytes] as the intended content of [path], durably, before the document is written. */
    @Synchronized
    fun begin(path: String, bytes: ByteArray, previous: Previous?) {
        val target = recordFile(path)
        val temp = File(dir, "${target.name}.tmp")
        FileOutputStream(temp).use { stream ->
            DataOutputStream(stream.buffered()).apply {
                writeInt(MAGIC)
                writeUTF(path)
                writeLong(previous?.size ?: -1L)
                writeLong(previous?.mtimeMs ?: -1L)
                writeInt(bytes.size)
                write(bytes)
                flush()
            }
            stream.fd.sync()
        }
        if (!temp.renameTo(target)) {
            temp.delete()
            throw java.io.IOException("Could not prepare the write of $path")
        }
        pending += path
    }

    /**
     * [begin] for a writer that may find a cut-off record of the same document: [settle] (the caller's [recover]) runs
     * first, so a record that still holds the only copy of a truncated document's tail is completed, not replaced.
     */
    fun beginSettled(path: String, bytes: ByteArray, previous: () -> Previous?, settle: () -> Unit) {
        if (isPending(path)) settle()
        begin(path, bytes, previous())
    }

    /** The document holds the bytes of [begin] now. */
    @Synchronized
    fun finish(path: String) {
        recordFile(path).delete()
        pending -= path
    }

    /** [path] (a file, or a folder and everything in it) was deleted on purpose: no unfinished write brings it back. */
    @Synchronized
    fun forget(path: String) {
        for (pendingPath in pending.filter { it == path || it.startsWith("$path/") }) finish(pendingPath)
    }

    /**
     * Completes every write that was cut off. [current] reads the document (null: missing), [stat] gives its size
     * and modification time, [write] writes and verifies it (throws when it cannot). A record that cannot be
     * completed now stays for the next call.
     */
    fun recover(
        current: (String) -> ByteArray?,
        stat: (String) -> Previous?,
        write: (String, ByteArray) -> Unit,
        exclusive: (String, () -> Unit) -> Unit = { _, block -> block() },
    ) {
        val entries = synchronized(this) { records().mapNotNull { file -> runCatching { readRecord(file) }.getOrNull() } }
        for (entry in entries) {
            try {
                // [exclusive] is the caller's per-document write lock: while it is held no writer of this path is between
                // begin and finish, so a record that is still the same one here is a cut-off write, never a live one.
                exclusive(entry.path) { recoverEntry(entry, current, stat, write) }
            } catch (_: Exception) {
                // The provider is not reachable now; the record stays and the next scan tries again.
            }
        }
    }

    private fun recoverEntry(entry: Entry, current: (String) -> ByteArray?, stat: (String) -> Previous?, write: (String, ByteArray) -> Unit) {
        // The write finished, or a newer one began, since the records were listed: old bytes are never written back over it.
        val file = synchronized(this) { recordFile(entry.path).takeIf { it.isFile } } ?: return
        if (!runCatching { readRecord(file).bytes.contentEquals(entry.bytes) }.getOrDefault(false)) return
        val now = current(entry.path)
        when {
            now != null && now.contentEquals(entry.bytes) -> Unit
            now == null || isPrefix(now, entry.bytes) || (entry.previous != null && stat(entry.path) == entry.previous) ->
                write(entry.path, entry.bytes)
            // Changed outside the app since the write was cut off: never written over automatically.
            else -> return
        }
        synchronized(this) {
            val again = recordFile(entry.path)
            if (again.isFile && runCatching { readRecord(again).bytes.contentEquals(entry.bytes) }.getOrDefault(false)) finish(entry.path)
        }
    }

    private fun records(): List<File> = dir.listFiles { file -> file.name.endsWith(RECORD) }?.toList().orEmpty()

    private fun recordFile(path: String) = File(dir, sha256(path) + RECORD)

    private fun readRecord(file: File): Entry = DataInputStream(file.inputStream().buffered()).use { input ->
        if (input.readInt() != MAGIC) throw java.io.IOException("not a write record")
        val path = input.readUTF()
        val size = input.readLong()
        val mtime = input.readLong()
        val length = input.readInt()
        if (length < 0) throw java.io.IOException("bad length")
        val bytes = ByteArray(length)
        input.readFully(bytes)
        Entry(path, bytes, if (size >= 0) Previous(size, mtime) else null)
    }

    companion object {
        private const val MAGIC = 0x46574a31 // "FWJ1"
        private const val RECORD = ".write"
        private val journals = mutableMapOf<String, WriteJournal>()

        fun forDirectory(dir: File): WriteJournal = synchronized(journals) {
            journals.getOrPut(dir.absoluteFile.normalize().path) { WriteJournal(dir) }
        }

        private fun isPrefix(prefix: ByteArray, of: ByteArray): Boolean {
            if (prefix.size >= of.size) return false
            for (index in prefix.indices) if (prefix[index] != of[index]) return false
            return true
        }

        private fun sha256(text: String): String =
            MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    }
}
