package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.InsertNote
import ch.fasrv.fanotes.desk.InsertWorksheet
import ch.fasrv.fanotes.desk.NewWorksheet
import ch.fasrv.fanotes.desk.NoteInsertProblem
import ch.fasrv.fanotes.desk.resolveWikiTarget
import ch.fasrv.fanotes.desk.retargetNoteLinks
import ch.fasrv.fanotes.famd.MAX_SYNC_DOCUMENT_BYTES
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.famd.safeWorksheetSource
import ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown
import ch.fasrv.fanotes.famd.worksheetRecordPath
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.fanote.FanoteErrorCode
import ch.fasrv.fanotes.fanote.FanoteException
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanoteLimits
import ch.fasrv.fanotes.fanote.ZipLimits
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.sha256Hex
import ch.fasrv.fanotes.text.resolvePaperImagePaths
import java.net.URLEncoder

/*
 * The files behind "insert a note into this note": reads the note to insert (a vault note or a `.fanote` from
 * anywhere) without changing it, and writes the copies of its pictures under new names.
 */

/** Largest note the tablet puts into another one. */
const val INSERT_MAX_SOURCE_BYTES = 64L * 1024 * 1024
/** What a `.fanote` to insert may unpack to: each of its texts (held and laid out in memory), and all entries together. */
const val INSERT_MAX_TEXT_BYTES = MAX_SYNC_DOCUMENT_BYTES.toLong()
const val INSERT_MAX_UNPACKED_BYTES = 2 * INSERT_MAX_SOURCE_BYTES
private val TEXT_ENTRY = Regex("""\.(md|famd|json)$""")
private val PICTURES = setOf("png", "jpg", "jpeg", "webp", "gif")

/**
 * A source that was read and checked. Its files are read from [io]: the vault, or a private copy of an archive that
 * [close] deletes. [pictures] are the archive's linked pictures, stored once per content.
 */
class InsertSource(val note: InsertNote, private val io: VaultIo, private val scratch: java.nio.file.Path?, private val pictures: Map<String, ByteArray>) : AutoCloseable {
    override fun close() { scratch?.toFile()?.deleteRecursively() }

    /**
     * Writes the new worksheets and the linked pictures into [target]: all, or none when one fails. Returns the paths
     * written, so a caller that stops afterwards can take them away again ([deleteInserted]). [planned] hears the paths
     * before the first one is there. [room]: what the note may still grow by, when its pictures go into its own file.
     */
    fun writeFiles(target: VaultIo, worksheets: List<NewWorksheet>, room: Long = Long.MAX_VALUE, planned: (List<String>) -> Unit = {}): List<String> {
        val files = LinkedHashMap<String, () -> ByteArray>()
        var size = pictures.values.sumOf { it.size.toLong() }
        for (sheet in worksheets) {
            val record = note.worksheets.firstOrNull { it.id == sheet.sourceId }?.record ?: throw NoteInsertProblem("missing-picture")
            val from = safeWorksheetSource(sheet.sourceId, record.string("sourceRelativePath")) ?: throw NoteInsertProblem("damaged")
            val to = safeWorksheetSource(sheet.id, sheet.record.string("sourceRelativePath")) ?: throw NoteInsertProblem("damaged")
            size += maxOf(0L, io.size(from))
            files[to] = { io.read(from) ?: throw NoteInsertProblem("missing-picture") }
            files[worksheetRecordPath(sheet.id) ?: throw NoteInsertProblem("damaged")] = { sheet.record.stringify().encodeToByteArray() }
        }
        for ((path, bytes) in pictures) if (!target.exists(path)) files[path] = { bytes }
        if (size > room) throw NoteInsertProblem("too-big")
        planned(files.keys.toList())
        val written = ArrayList<String>()
        try {
            for ((path, bytes) in files) {
                // New names only: nothing of the vault is ever written over.
                if (target.exists(path)) throw IllegalStateException("$path exists already")
                val content = bytes()
                written += path
                target.write(path, content)
            }
        } catch (error: Throwable) {
            deleteInserted(target, written)
            throw error
        }
        return written
    }
}

/** The pictures an inserted [text] shows are still there (a redo brings back only the text that names them). */
fun insertedPicturesThere(io: VaultIo, text: String): Boolean =
    (worksheetIdsFromMarkdown(text).mapNotNull(::worksheetRecordPath) + LINKED_PICTURE.findAll(text).map { it.value }).all(io::exists)

private val LINKED_PICTURE = Regex("""\.fanotes/assets/inserted/[0-9a-f]{64}\.[a-z]+""")

/** What a note in an archive may still grow by before the sync would refuse the file; other notes keep pictures outside. */
fun insertRoom(io: VaultIo, path: String): Long =
    if (isFanotePath(path)) ch.fasrv.fanotes.sync.syncMaxFileBytes - maxOf(0L, io.size(path)) else Long.MAX_VALUE

/** Takes back what [InsertSource.writeFiles] stored, but never a whole linked picture: it is shared by its content. */
fun deleteInserted(io: VaultIo, paths: List<String>) {
    for (path in paths) runCatching { if (io.exists(path) && !(isLinkedPicture(path) && wholeLinkedPicture(io, path))) io.delete(path) }
}

internal fun isLinkedPicture(path: String) = LINKED_PICTURE.matches(path)

/** The file holds what its name says (one cut off while it was written does not, and nobody can use it). */
internal fun wholeLinkedPicture(io: VaultIo, path: String): Boolean =
    io.read(path)?.let(::sha256Hex) == path.substringAfterLast('/').substringBefore('.')

/** Reads the vault note at [path] for an insertion into [targetPath]. [vaultPaths] lists the vault's files (for links). */
fun readInsertSource(store: NoteStore, io: VaultIo, path: String, targetPath: String, vaultPaths: List<String>): InsertSource {
    if (StoryFiles.isStoryFolder(path)) throw NoteInsertProblem("story")
    if (isFanotePath(path)) {
        // What is open or was edited lately is in the working copy, not yet in the archive.
        val size = io.size(path)
        if (size < 0) throw NoteInsertProblem("source-gone")
        if (size > INSERT_MAX_SOURCE_BYTES) throw NoteInsertProblem("source-too-big")
        store.packForReading(path)
        return readInsertArchive(io.read(path) ?: throw NoteInsertProblem("source-gone"), path, targetPath, vaultPaths)
    }
    if (path.endsWith(".pdf", ignoreCase = true)) throw NoteInsertProblem("pdf")
    if (!io.exists(path) && !io.exists(companionPath(path, ".famd"))) throw NoteInsertProblem("source-gone")
    return InsertSource(insertNoteFrom(readChecked(store, path), io, path, targetPath, vaultPaths), io, null, emptyMap())
}

/**
 * Reads a `.fanote` for an insertion. [bytes] may come from anywhere: the archive reader checks its directory, names,
 * sizes and every entry's checksum, and it is unpacked into a private folder, never into the vault. [sourcePath] is
 * null for a file from outside the vault (its links then stay as written).
 */
fun readInsertArchive(bytes: ByteArray, sourcePath: String?, targetPath: String, vaultPaths: List<String>): InsertSource {
    if (bytes.size > INSERT_MAX_SOURCE_BYTES) throw NoteInsertProblem("source-too-big")
    val scratch = java.nio.file.Files.createTempDirectory("fanote-insert")
    try {
        val archive = try {
            // The reader counts what it unpacks and stops at the size an entry declares: these limits on the declared
            // sizes therefore bound what is really unpacked, and they refuse before anything is.
            val limits = FanoteLimits(ZipLimits(maxEntryBytes = INSERT_MAX_SOURCE_BYTES, maxTotalBytes = INSERT_MAX_UNPACKED_BYTES))
            openFanote(bytes, limits).also { opened ->
                if (opened.names.any { TEXT_ENTRY.containsMatchIn(it) && opened.sizeOf(it) > INSERT_MAX_TEXT_BYTES }) throw NoteInsertProblem("source-too-big")
                if (!opened.readOnly) opened.verifyAll()
            }
        } catch (error: FanoteException) {
            throw NoteInsertProblem(
                when (error.code) {
                    FanoteErrorCode.ENCRYPTED -> "encrypted"
                    FanoteErrorCode.TOO_LARGE -> "source-too-big"
                    FanoteErrorCode.BAD_MIMETYPE, FanoteErrorCode.MANIFEST_MISSING -> "not-fanote"
                    // A file cut off in the middle still starts like an archive; a photo or a text never did.
                    FanoteErrorCode.NOT_ZIP -> if (bytes.size > 1 && bytes[0] == 'P'.code.toByte() && bytes[1] == 'K'.code.toByte()) "damaged" else "not-fanote"
                    else -> "damaged"
                },
            )
        }
        if (archive.readOnly) throw NoteInsertProblem("newer")
        val kind = FanoteKind.of(archive.manifest.kind) ?: throw NoteInsertProblem("newer")
        if (kind == FanoteKind.STORY) throw NoteInsertProblem("story")
        if (kind == FanoteKind.PDF) throw NoteInsertProblem("pdf")
        java.nio.file.Files.write(scratch.resolve("in$FANOTE_EXTENSION"), bytes)
        val io = DirectoryVault(scratch)
        convertBack(io, "in$FANOTE_EXTENSION", io, "", "n")
        val main = legacyMainPath(kind, "", "n", archive.manifest.legacyExtension)
        // Pictures the text points to inside the archive go to the vault's shared folder, once per content.
        val pictures = LinkedHashMap<String, ByteArray>()
        val links = HashMap<String, String>()
        val note = readChecked(NoteStore(io), main)
        fun embedded(written: String): String? {
            val name = runCatching { java.net.URLDecoder.decode(written.replace("+", "%2B"), "UTF-8") }.getOrDefault(written).removePrefix("/").removePrefix("./")
            val stored = listOf(name, ".fanotes/$name").firstOrNull { it.startsWith(".fanotes/assets/") && ".." !in it.split('/') && io.exists(it) } ?: run {
                if (name.startsWith("files/") && archive.has(name)) throw NoteInsertProblem("attachment")
                return null
            }
            val extension = stored.substringAfterLast('.', "").lowercase()
            if (extension !in PICTURES) throw NoteInsertProblem("attachment")
            return links.getOrPut(stored) {
                val content = io.read(stored) ?: throw NoteInsertProblem("missing-picture")
                ".fanotes/assets/inserted/${sha256Hex(content)}.$extension".also { pictures[it] = content }.let { "/$it" }
            }
        }
        retargetNoteLinks(allText(note), { embedded(it); null }, { null })
        return InsertSource(insertNoteFrom(note, io, sourcePath, targetPath, vaultPaths, ::embedded), io, scratch, pictures)
    } catch (error: Throwable) {
        scratch.toFile().deleteRecursively()
        throw error
    }
}

private fun readChecked(store: NoteStore, path: String): OpenNote {
    val note = try {
        store.readNote(path)
    } catch (error: Exception) {
        if (error is kotlinx.coroutines.CancellationException) throw error
        throw NoteInsertProblem("damaged")
    }
    if (note.inkPending) throw NoteInsertProblem("damaged")
    if (note.inkTooLarge) throw NoteInsertProblem("source-too-big")
    if (note.kind == NoteKind.PDF) throw NoteInsertProblem("pdf")
    return note
}

private fun boxTexts(payload: JsonValue.Obj) = payload.array("textFields")?.items?.filterIsInstance<JsonValue.Obj>().orEmpty()
private fun allText(note: OpenNote) = (listOf(note.markdown) + boxTexts(note.payload).map { it.string("text").orEmpty() }).joinToString("\n\n")

private fun encodedPath(path: String) = path.split('/').joinToString("/") { part ->
    part.map { char -> if (char == '%' || char.isWhitespace() || char in "()<>") URLEncoder.encode(char.toString(), "UTF-8").replace("+", "%20") else char.toString() }.joinToString("")
}

private val SCHEME = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:")

private fun insertNoteFrom(
    note: OpenNote,
    io: VaultIo,
    sourcePath: String?,
    targetPath: String,
    vaultPaths: List<String>,
    embedded: (String) -> String? = { null },
): InsertNote {
    val known = vaultPaths.toHashSet()
    val sameFolder = sourcePath == null || sourcePath.substringBeforeLast('/', "") == targetPath.substringBeforeLast('/', "")
    /** A link that would open another file (or none) from the target's folder is written as a path from the vault root. */
    fun markdownLink(written: String): String? {
        embedded(written)?.let { return it }
        if (sameFolder || sourcePath == null || SCHEME.containsMatchIn(written) || written.startsWith("#") || written.startsWith("/")) return null
        val path = written.substringBefore('#').substringBefore('?')
        val suffix = written.substring(path.length)
        fun direct(from: String) = resolvePaperImagePaths(from, path).firstOrNull { it in known || it.startsWith(".fanotes/") && io.exists(it) }
        val meant = direct(sourcePath) ?: return null
        return if (direct(targetPath) == meant) null else "/${encodedPath(meant)}$suffix"
    }
    fun wikiLink(written: String): String? {
        if (sameFolder || sourcePath == null) return null
        val name = written.substringBefore('#').trim()
        if (name.isEmpty()) return null
        val meant = resolveWikiTarget(name, vaultPaths, sourcePath) ?: return null
        return if (resolveWikiTarget(name, vaultPaths, targetPath) == meant) null else meant + written.substring(written.substringBefore('#').length)
    }
    val payload = note.payload.deepCopy() as JsonValue.Obj
    for (box in boxTexts(payload)) box.put("text", jsonString(retargetNoteLinks(box.string("text").orEmpty(), ::markdownLink, ::wikiLink)))
    val worksheets = worksheetIdsFromMarkdown(note.markdown).distinct().mapNotNull { id ->
        val raw = worksheetRecordPath(id)?.let(io::read) ?: return@mapNotNull null
        val record = runCatching { parseJson(raw.decodeToString()) as? JsonValue.Obj }.getOrNull() ?: throw NoteInsertProblem("damaged")
        val file = safeWorksheetSource(id, record.string("sourceRelativePath")) ?: throw NoteInsertProblem("damaged")
        // Missing here: the insertion refuses with "a picture is missing" instead of leaving an empty frame.
        if (!io.exists(file)) null else InsertWorksheet(id, record)
    }
    return InsertNote(retargetNoteLinks(note.markdown, ::markdownLink, ::wikiLink), note.document, payload, worksheets)
}

/** The worksheet records of the open note, as the insertion needs them. A record that cannot be read counts as a block. */
fun insertWorksheetsOf(io: VaultIo, markdown: String): List<InsertWorksheet> = worksheetIdsFromMarkdown(markdown).distinct().map { id ->
    val record = runCatching { worksheetRecordPath(id)?.let(io::read)?.let { parseJson(it.decodeToString()) as? JsonValue.Obj } }.getOrNull()
    InsertWorksheet(id, record ?: JsonValue.Obj())
}
