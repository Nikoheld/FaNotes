package ch.fasrv.fanotes

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import androidx.documentfile.provider.DocumentFile
import ch.fasrv.fanotes.vault.DocumentChild
import ch.fasrv.fanotes.vault.DocumentSource
import ch.fasrv.fanotes.vault.DocumentTree
import ch.fasrv.fanotes.vault.VaultEntry
import ch.fasrv.fanotes.vault.VaultHead
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.moveUnderName
import ch.fasrv.fanotes.vault.holdsSameDataFile
import ch.fasrv.fanotes.vault.WriteJournal
import ch.fasrv.fanotes.vault.normalize
import ch.fasrv.fanotes.vault.StagedDocumentTarget
import ch.fasrv.fanotes.vault.StagedSwapJournal
import ch.fasrv.fanotes.vault.recoverStaged
import ch.fasrv.fanotes.vault.StagedWrite
import ch.fasrv.fanotes.vault.StagingDocuments
import ch.fasrv.fanotes.vault.isStagingDocumentName
import ch.fasrv.fanotes.vault.stagedDocumentName
import ch.fasrv.fanotes.vault.writeStaged

/** A sync download into a folder whose provider cannot rename is written in memory (journaled) only up to this size. */
const val SAF_DOWNLOAD_IN_MEMORY_BYTES = 32L * 1024 * 1024

/** User-selected vault. Paths stay the same forward-slash shape the desktop syncs. */
class SafVault(private val context: Context, private val tree: Uri) : VaultIo {
    override val historyMoves = ch.fasrv.fanotes.vault.HistoryMoves(this)

    private val root: DocumentFile
        get() = DocumentFile.fromTreeUri(context, tree) ?: error("The selected folder is not available")

    /**
     * Reading goes by document id: one cursor query lists a directory (name, type, size and time of
     * every child at once) and a file opens by its id. `DocumentFile.findFile` asked the provider for
     * the name of each sibling it looked at, which is hundreds of binder calls per file in a big folder.
     * Writing, moving and deleting still use the [DocumentFile] path in [locate].
     */
    private val documents: DocumentTree by lazy {
        DocumentTree(
            object : DocumentSource {
                override fun children(directoryId: String): List<DocumentChild> = queryChildren(directoryId)

                override fun open(documentId: String): java.io.InputStream? = try {
                    context.contentResolver.openInputStream(DocumentsContract.buildDocumentUriUsingTree(tree, documentId))
                } catch (_: java.io.FileNotFoundException) {
                    null
                }
            },
            DocumentsContract.getDocumentId(root.uri),
        )
    }

    private fun queryChildren(directoryId: String): List<DocumentChild> {
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, directoryId)
        val cursor = try {
            context.contentResolver.query(childrenUri, CHILD_COLUMNS, null, null, null)
        } catch (error: RuntimeException) {
            throw java.io.IOException("Der Ordner konnte nicht gelesen werden.", error)
        } ?: throw java.io.IOException("Der Ordner konnte nicht gelesen werden.")
        val children = ArrayList<DocumentChild>()
        cursor.use {
            while (it.moveToNext()) {
                val id = it.getString(0) ?: continue
                val name = it.getString(1)?.takeIf { value -> value.isNotEmpty() } ?: continue
                val mime = it.getString(2)
                val directory = mime == DocumentsContract.Document.MIME_TYPE_DIR
                val file = !directory && !mime.isNullOrEmpty()
                val size = if (!file || it.isNull(3)) 0L else it.getLong(3)
                val modified = if (it.isNull(4)) 0L else it.getLong(4)
                children += DocumentChild(id, name, directory, file, size, modified)
            }
        }
        return children
    }

    override fun read(path: String): ByteArray? = documents.read(normalize(path))

    override fun openInput(path: String): java.io.InputStream? = documents.openInput(normalize(path))

    /** Random access through the provider's file descriptor (a large `.fanote` is checked by offset), or null. */
    override fun openSource(path: String): ch.fasrv.fanotes.fanote.FanoteSource? = documents.documentIdOf(normalize(path))?.let(::sourceOfDocument)

    /** By the listing's handle. Null also where the provider cannot seek: the caller then reads by the entry, not the path. */
    override fun openSource(entry: VaultEntry): ch.fasrv.fanotes.fanote.FanoteSource? = documents.documentIdOf(entry)?.let(::sourceOfDocument)

    private fun sourceOfDocument(id: String): ch.fasrv.fanotes.fanote.FanoteSource? {
        val descriptor = try {
            context.contentResolver.openFileDescriptor(DocumentsContract.buildDocumentUriUsingTree(tree, id), "r")
        } catch (_: Exception) {
            null
        } ?: return null
        return try {
            val stream = java.io.FileInputStream(descriptor.fileDescriptor)
            ch.fasrv.fanotes.fanote.ChannelFanoteSource(stream.channel, java.io.Closeable { stream.close(); descriptor.close() })
        } catch (_: Exception) {
            descriptor.close()
            null
        }
    }

    override fun readHead(path: String, maxBytes: Int): VaultHead? = documents.readHead(normalize(path), maxBytes)

    override fun readHead(entry: VaultEntry, maxBytes: Int): VaultHead? = documents.readHead(entry, maxBytes)

    /**
     * Writes that SAF cannot make atomic are journaled (see [WriteJournal]). SAF has no rename-over: a temp document
     * plus replace would mean delete-then-rename, with a moment where the note is gone, a stray temp file in the
     * user's folder (seen by other apps and cloud clients) and providers that refuse or alter the rename. So the
     * document is written in place ("wt") from bytes that are complete in memory, its length is checked after the
     * write, and until that check passed the complete bytes wait in app storage to finish an interrupted write.
     */
    private val journal: WriteJournal by lazy {
        val key = java.security.MessageDigest.getInstance("SHA-256").digest(tree.toString().toByteArray())
            .joinToString("") { "%02x".format(it) }.take(32)
        WriteJournal.forDirectory(java.io.File(context.noBackupFilesDir, "vault-writes/$key"))
    }

    /**
     * Swaps of large downloads in progress ([writeStaged]): settled first thing in every sync cycle and before every
     * listing, move or delete.
     */
    private val swaps: StagedSwapJournal by lazy {
        val key = java.security.MessageDigest.getInstance("SHA-256").digest(tree.toString().toByteArray())
            .joinToString("") { "%02x".format(it) }.take(32)
        StagedSwapJournal(java.io.File(context.noBackupFilesDir, "vault-swaps/$key"))
    }

    /**
     * A process killed between the two renames of a large download left the target missing and its backup beside it:
     * the backup is renamed back before anything lists the folder, so the missing file never looks like a delete.
     */
    private fun recoverSwaps() {
        for (path in swaps.pending()) {
            runCatching {
                synchronized(writeLocks.computeIfAbsent(path) { Any() }) {
                    val parentPath = path.substringBeforeLast('/', "")
                    val parent = if (parentPath.isEmpty()) root else locate(parentPath, create = false)
                    // The folder is gone: there is no backup left to put back.
                    if (parent == null) swaps.finish(path) else recoverStaged(DocumentStagedTarget(parent, path.substringAfterLast('/'), path))
                }
            }
        }
    }

    /**
     * Folders and files are made under one lock: the editor and the sync creating the same missing folder at once made
     * the provider name the second one "x (1)", which no other client reads (A-71).
     */
    private val createLock = Any()
    /** One writer per document at a time, so two writes never interleave truncate, write and verify (A-11). */
    private val writeLocks = java.util.concurrent.ConcurrentHashMap<String, Any>()

    override fun write(path: String, bytes: ByteArray) {
        val normal = normalize(path)
        if (holdsSameDataFile(normal, bytes)) return
        synchronized(writeLocks.computeIfAbsent(normal) { Any() }) {
            // A cut-off write of this document is completed first: begin() replaces the record, and with it the only
            // copy of the bytes the truncated document is missing.
            var file = locate(normal, create = true) ?: error("Could not create $path")
            journal.beginSettled(normal, bytes, previous = {
                file = locate(normal, create = true) ?: error("Could not create $path")
                WriteJournal.Previous(file.length(), file.lastModified())
            }, settle = ::recoverWrites)
            writeVerified(file.uri, bytes, path)
            journal.finish(normal)
        }
    }

    /**
     * A sync download (a large PDF or archive): streamed into a hidden staging document beside the target, read back
     * and checked, then swapped in by renames ([writeStaged]); never held in memory and never left partial. The note
     * saves above keep the journaled in-place write. A provider that cannot rename gets the journaled write for a file
     * that fits [SAF_DOWNLOAD_IN_MEMORY_BYTES]; a larger one is refused (it stays on the server, the sync tries later).
     */
    override fun writeDownloaded(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) {
        val normal = normalize(path)
        recoverWrites()
        recoverSwaps()
        // Marked as in use before its staging document exists, so a sweep of the folder never removes it mid-write.
        val inUse = StagingDocuments.begin(tree.toString(), normal.substringBeforeLast('/', ""), normal.substringAfterLast('/'))
        val outcome = try {
            synchronized(writeLocks.computeIfAbsent(normal) { Any() }) {
                val name = normal.substringAfterLast('/')
                val parentPath = normal.substringBeforeLast('/', "")
                if (parentPath.isNotEmpty()) mkdir(parentPath)
                val parent = if (parentPath.isEmpty()) root else locate(parentPath, create = false) ?: throw java.io.IOException("Could not create the folder of $path")
                writeStaged(DocumentStagedTarget(parent, name, normal), open, size, sha256)
            }
        } finally {
            StagingDocuments.end(inUse)
        }
        if (outcome == StagedWrite.WRITTEN) return
        if (size > SAF_DOWNLOAD_IN_MEMORY_BYTES) throw java.io.IOException("This folder cannot take $path safely (no rename); it stays on the server.")
        val bytes = open().use { ch.fasrv.fanotes.vault.readBounded(it, size) }
        if (bytes.size.toLong() != size || ch.fasrv.fanotes.sync.sha256Hex(bytes) != sha256) throw java.io.IOException("The download of $path did not read back intact")
        write(normal, bytes)
    }

    /** [StagedDocumentTarget] over a SAF folder: staging and backup are hidden `.tmp` documents beside the target. */
    private inner class DocumentStagedTarget(private val parent: DocumentFile, private val name: String, private val path: String) : StagedDocumentTarget {
        private val stagingName = stagedDocumentName(name, staging = true)
        private val backupName = stagedDocumentName(name, staging = false)
        private var staging: DocumentFile? = null

        override fun deleteStaging() {
            staging?.let { runCatching { it.delete() } }
            staging = null
            parent.findFile(stagingName)?.let { runCatching { it.delete() } }
        }

        override fun backupExists(): Boolean = parent.findFile(backupName) != null

        // Only called while the target is in place (see recoverStaged): a backup whose target is missing is never deleted.
        override fun deleteBackup() {
            if (parent.findFile(name) == null) return
            parent.findFile(backupName)?.delete()
        }

        override fun swapStarted() = swaps.begin(path)

        override fun swapFinished() = swaps.finish(path)

        override fun openStaging(): java.io.OutputStream {
            val made = parent.createFile("application/octet-stream", stagingName) ?: throw java.io.IOException("Could not create a staging file")
            staging = made
            // A provider that changed the name must still keep it out of the sync (hidden or `.tmp`).
            val stored = made.name.orEmpty()
            if (!stored.startsWith(".") && !stored.endsWith(".tmp", ignoreCase = true)) throw java.io.IOException("The folder renamed the staging file")
            return context.contentResolver.openOutputStream(made.uri, "w") ?: throw java.io.IOException("Could not write a staging file")
        }

        override fun readStaging(): java.io.InputStream =
            staging?.let { context.contentResolver.openInputStream(it.uri) } ?: throw java.io.IOException("The staging file is gone")

        override fun targetExists(): Boolean = parent.findFile(name) != null

        override fun moveTargetToBackup(): Boolean {
            val file = parent.findFile(name) ?: return false
            if (!file.isFile) return false
            if (!runCatching { file.renameTo(backupName) }.getOrDefault(false)) return false
            if (file.name == backupName) return true
            // Stored under another name: put the name back and treat the provider as one without rename.
            runCatching { file.renameTo(name) }
            return false
        }

        override fun restoreBackup(): Boolean {
            val backup = parent.findFile(backupName) ?: return false
            return runCatching { backup.renameTo(name) }.getOrDefault(false) && backup.name == name
        }

        override fun promoteStaging(): Boolean {
            val file = staging ?: return false
            if (!runCatching { file.renameTo(name) }.getOrDefault(false)) return false
            if (file.name == name) {
                staging = null
                return true
            }
            return false
        }
    }

    /**
     * Truncates and writes [uri], syncs it to the device where the provider hands out a real file, then reads it back
     * and compares every byte (not only the length); one more try before it fails. Until this returns, the journal
     * holds the complete bytes, so a failure or a crash never leaves the note short.
     */
    private fun writeVerified(uri: Uri, bytes: ByteArray, path: String) {
        repeat(2) {
            val descriptor = runCatching { context.contentResolver.openFileDescriptor(uri, "wt") }.getOrNull()
            if (descriptor != null) {
                descriptor.use {
                    java.io.FileOutputStream(it.fileDescriptor).use { stream ->
                        stream.write(bytes)
                        stream.flush()
                        // A provider backed by a pipe or the network has nothing to sync; the read-back still checks it.
                        runCatching { stream.fd.sync() }
                    }
                }
            } else {
                context.contentResolver.openOutputStream(uri, "wt")?.use { it.write(bytes) }
                    ?: error("Could not write $path")
            }
            if (writtenLength(uri) == bytes.size.toLong() && readsBack(uri, bytes)) return
        }
        throw java.io.IOException("Could not write $path completely")
    }

    /** Streams the document against [expected]. */
    private fun readsBack(uri: Uri, expected: ByteArray): Boolean {
        val input = context.contentResolver.openInputStream(uri) ?: return false
        return input.use {
            val buffer = ByteArray(64 * 1024)
            var offset = 0
            while (true) {
                val read = it.read(buffer)
                if (read < 0) break
                if (offset + read > expected.size) return@use false
                for (index in 0 until read) if (buffer[index] != expected[offset + index]) return@use false
                offset += read
            }
            offset == expected.size
        }
    }

    private fun writtenLength(uri: Uri): Long {
        context.contentResolver.openFileDescriptor(uri, "r")?.use { descriptor ->
            if (descriptor.statSize >= 0) return descriptor.statSize
        }
        // A provider that serves a pipe has no size there: count the bytes instead.
        val input = context.contentResolver.openInputStream(uri) ?: return -1L
        return input.use {
            val buffer = ByteArray(64 * 1024)
            var total = 0L
            while (true) {
                val read = it.read(buffer)
                if (read < 0) break
                total += read
            }
            total
        }
    }

    /** Finishes writes that were cut off (the app killed mid-save). Cheap when there are none. */
    private fun recoverWrites() {
        if (!journal.hasPending()) return
        journal.recover(
            current = { path ->
                val file = locate(path, create = false)
                if (file == null || !file.isFile) null else context.contentResolver.openInputStream(file.uri)?.use { it.readBytes() }
            },
            stat = { path -> locate(path, create = false)?.takeIf { it.isFile }?.let { WriteJournal.Previous(it.length(), it.lastModified()) } },
            write = { path, bytes ->
                val file = locate(path, create = true) ?: error("Could not create $path")
                writeVerified(file.uri, bytes, path)
            },
            // The same lock write() holds: a live save of the path is never overtaken by an older cut-off record.
            exclusive = { path, block -> synchronized(writeLocks.computeIfAbsent(path) { Any() }) { block() } },
        )
    }

    override fun settleInterruptedWrites() {
        recoverWrites()
        recoverSwaps()
    }

    // A swap not settled yet (its backup could not be renamed back) counts too: the missing file is not a delete.
    override fun hasUnfinishedWrite(path: String): Boolean = normalize(path).let { journal.isPending(it) || swaps.isPending(it) }

    override fun holdsName(path: String): Boolean = ch.fasrv.fanotes.sync.fitsSharedStorageNames(path)

    override fun delete(path: String) {
        val normal = normalize(path)
        recoverWrites()
        recoverSwaps()
        locate(normal, create = false)?.delete()
        // Deleted on purpose: an unfinished write of it (or of a file in the folder) must not bring it back.
        if (locate(normal, create = false) == null) journal.forget(normal)
    }

    override fun move(from: String, to: String) {
        recoverWrites()
        recoverSwaps()
        val source = locate(normalize(from), create = false) ?: return
        val target = normalize(to)
        val targetName = target.substringAfterLast('/')
        if (targetName.isEmpty()) error("Verschieben ist fehlgeschlagen.")
        val targetParentPath = target.substringBeforeLast('/', "")
        val targetParent = if (targetParentPath.isEmpty()) root else {
            locate(targetParentPath, create = false) ?: error("Der Zielordner wurde nicht gefunden.")
        }
        val sourceParent = source.parentFile ?: root
        if (sourceParent.uri == targetParent.uri) {
            if (source.name != targetName && !source.renameTo(targetName)) error("Umbenennen ist fehlgeschlagen.")
            return
        }
        val name = source.name ?: error("Verschieben ist fehlgeschlagen.")
        moveUnderName(
            name = name,
            newName = targetName,
            sourceHas = { sourceParent.findFile(it) != null },
            targetHas = { targetParent.findFile(it) != null },
            renameInSource = { source.renameTo(it) },
            move = {
                DocumentsContract.moveDocument(
                    context.contentResolver,
                    source.uri,
                    sourceParent.uri,
                    targetParent.uri,
                ) ?: error("Verschieben ist fehlgeschlagen.")
            },
            renameInTarget = { from, to -> targetParent.findFile(from)?.renameTo(to) == true },
        )
    }

    override fun mkdir(path: String) = synchronized(createLock) {
        var current = root
        for (part in normalize(path).split('/')) {
            val child = current.findFile(part)
            current = when {
                child == null -> current.createDirectory(part) ?: error("Der Ordner konnte nicht erstellt werden.")
                child.isDirectory -> child
                else -> error("An diesem Ort liegt schon eine Datei.")
            }
        }
    }

    override fun exists(path: String): Boolean = documents.find(normalize(path)) != null

    override fun mtime(path: String): Long = documents.find(normalize(path))?.mtimeMs ?: 0L

    override fun size(path: String): Long = documents.find(normalize(path))?.takeIf { it.file }?.size ?: -1L

    override fun list(directory: String): List<VaultEntry> =
        documents.list(if (directory.isBlank()) "" else normalize(directory))

    override fun list(directory: VaultEntry): List<VaultEntry> = documents.list(directory)

    /** One listing per directory; the root being unreadable is an error, not an empty vault. */
    override fun walkFiles(): List<VaultEntry> {
        recoverWrites()
        recoverSwaps()
        return sweepStaging(documents.walkFiles())
    }

    /**
     * A process killed while a download streamed into its staging document left it behind before any swap was
     * recorded, so [recoverSwaps] never sees it. Every walk (each sync cycle's scan, the first one after a vault switch)
     * removes staging documents no write is using ([StagingDocuments]). Backups (`.fanotes-previous-*`) are never
     * touched here: only [recoverStaged] renames one back, and never deletes one whose target is missing.
     */
    private fun sweepStaging(entries: List<VaultEntry>): List<VaultEntry> {
        val orphans = entries.filter { !it.directory && isStagingDocumentName(it.path.substringAfterLast('/')) }
        if (orphans.isEmpty()) return entries
        val removed = StagingDocuments.sweep(tree.toString(), orphans.map { it.path }) { path ->
            // Looked up by name now, not by the listing's id: a staging document renamed to its target is never hit.
            val file = locate(path, create = false)
            file != null && file.isFile && isStagingDocumentName(file.name.orEmpty()) && file.delete()
        }
        return if (removed.isEmpty()) entries else entries.filter { it.path !in removed }
    }

    private fun locate(path: String, create: Boolean): DocumentFile? =
        if (create) synchronized(createLock) { walk(path, true) } else walk(path, false)

    private fun walk(path: String, create: Boolean): DocumentFile? {
        var current = root
        val parts = path.split('/')
        for ((index, part) in parts.withIndex()) {
            val last = index == parts.lastIndex
            val child = current.findFile(part)
            current = when {
                child != null -> child
                !create -> return null
                else -> {
                    val made = (if (last) current.createFile(mimeFor(part), part) else current.createDirectory(part)) ?: return null
                    // The provider may store another name (`a:b` as `a_b`, or "x (1)" when that exists). Such a file
                    // can never be found under its path again, and a sync would upload it as a new note: refuse it.
                    val stored = made.name
                    if (stored != null && stored != part) {
                        runCatching { made.delete() }
                        throw java.io.IOException("The folder cannot store the name “$part”.")
                    }
                    made
                }
            }
        }
        return current
    }

    fun documentUri(path: String): android.net.Uri? = locate(normalize(path), create = false)?.uri

    private companion object {
        val CHILD_COLUMNS = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        )
    }

    private fun mimeFor(name: String) = when (name.substringAfterLast('.', "").lowercase()) {
        "md", "markdown" -> "text/markdown"
        "pdf" -> "application/pdf"
        "json" -> "application/json"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "webp" -> "image/webp"
        "gif" -> "image/gif"
        else -> "application/octet-stream"
    }
}
