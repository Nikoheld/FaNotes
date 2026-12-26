package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.companionPath

/**
 * Which PDF a loose PDF note had when it was opened. A sync can rename the note and put another one in its place, and a `.famd`
 * does not say which PDF it was drawn on. Size and time are only the quick way to see that nothing happened; when they differ,
 * the content decides. [remember] reads it once, in the background: opening a large PDF does not wait for it.
 */
class OpenedPdf(val size: Long, private val openedAt: Long) {
    /** The time of the same content as it was last seen: a file written again with the same bytes is hashed only once. */
    @Volatile private var mtimeMs = openedAt

    /** SHA-256 of the content at opening, null until it is read, or when the file was replaced before that. */
    @Volatile var hash: String? = null
        private set

    private fun unchanged(io: VaultIo, path: String) = io.size(path) == size && io.mtime(path) == mtimeMs

    /** Reads the PDF as a whole, unless that was done. Never on the main thread. */
    @Synchronized
    fun remember(io: VaultIo, path: String): String? {
        hash?.let { return it }
        if (!unchanged(io, path)) return null
        val read = hashOf(io, path)
        // Replaced while it was read: these may be the other file's bytes.
        if (unchanged(io, path)) hash = read
        return hash
    }

    /** The copy that already holds the work of this opening (see [Copy]). */
    @Volatile internal var copy: Copy? = null

    /** A conflict copy of the opened note: its PDF's [path], the ink id in it and the SHA-256 of its handwriting as it was written. */
    internal class Copy(val path: String, val inkId: String, val famd: String)

    /**
     * Whether [path] does not surely hold the opened PDF: another one is there, or none (it was renamed or deleted; handwriting
     * without its PDF is a note no list shows). [ink] is the hash of the `.famd` the note was read with. Never waits for [remember].
     */
    fun isAnother(io: VaultIo, path: String, ink: String?): Boolean {
        if (io.size(path) != size) return true
        val time = io.mtime(path)
        if (time == mtimeMs && time > 0) return false
        // Some storage providers have no time: then only the content tells, and until it is known nothing speaks for another one.
        // At another time the handwriting tells: a sync that renames the note takes it along. Without any, it stays in doubt.
        val known = hash ?: return time != mtimeMs && (ink == null || hashOf(io, companionPath(path, FAMD_EXTENSION)) != ink)
        if (hashOf(io, path) != known) return true
        mtimeMs = time
        return false
    }

    /**
     * The bytes of the opened PDF: from [note]'s path, or from where the note is now. By content when that is known, else by the
     * handwriting [note] was read with, which moved along. Null when it is not certain.
     */
    fun find(io: VaultIo, note: OpenNote): ByteArray? {
        if (io.exists(note.path) && !isAnother(io, note.path, note.diskStamp?.famd)) read(io, note.path)?.let { return it }
        val files = io.walkFiles().filter { !it.directory && isVisibleNotePath(it.path) }
        val loose = files.filter { it.path != note.path && it.size == size && it.path.endsWith(".pdf", ignoreCase = true) }.map { it.path }.sorted()
        if (hash != null) {
            loose.firstNotNullOfOrNull { read(io, it) }?.let { return it }
            for (file in files) if (isFanotePath(file.path) && file.size > 0) {
                val found = runCatching {
                    openVaultFanote(io, file.path)?.use { archive ->
                        if (archive.manifest.entries[ENTRY_DOCUMENT_PDF]?.sha256.equals(hash, ignoreCase = true)) archive.read(ENTRY_DOCUMENT_PDF) else null
                    }
                }.getOrNull()
                if (found != null) return found
            }
            return null
        }
        val ink = note.diskStamp?.famd ?: return null
        return loose.singleOrNull { hashOf(io, companionPath(it, FAMD_EXTENSION)) == ink }?.let { read(io, it) }
    }

    private fun read(io: VaultIo, path: String): ByteArray? =
        runCatching { io.read(path) }.getOrNull()?.takeIf { it.size.toLong() == size && (hash == null || ch.fasrv.fanotes.sync.sha256Hex(it) == hash) }

    private fun hashOf(io: VaultIo, path: String): String? = runCatching { io.openInput(path)?.use { streamSha256(it).first.lowercase() } }.getOrNull()

    override fun equals(other: Any?) = other is OpenedPdf && other.size == size && other.openedAt == openedAt
    override fun hashCode() = 31 * size.hashCode() + openedAt.hashCode()

    companion object {
        /** Null when there is no file: nothing to compare with later. */
        fun at(io: VaultIo, path: String): OpenedPdf? = io.size(path).takeIf { it >= 0 }?.let { OpenedPdf(it, io.mtime(path)) }
    }
}
