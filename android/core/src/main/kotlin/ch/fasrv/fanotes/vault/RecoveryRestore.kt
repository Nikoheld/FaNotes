package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.noteLinksJson
import ch.fasrv.fanotes.desk.parseNoteLinkMarks
import ch.fasrv.fanotes.famd.RecoveredWork
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.safeWorksheetSource
import ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown
import ch.fasrv.fanotes.famd.worksheetRecordPath
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.isLaterNote
import ch.fasrv.fanotes.sync.madeAtAnotherTime
import ch.fasrv.fanotes.sync.sha256Hex
import java.util.UUID

/** Nothing of a damaged copy can be read: no note was made. */
class NothingToRestoreException : IllegalStateException("Nothing in this recovery copy can be read")

/** [complete] is false when the copy was damaged, or a PDF or worksheet the ink belongs to is gone or not surely its own. */
class RestoredCopy(val path: String, val complete: Boolean)

/**
 * Puts the work of a recovery copy into a new note named `<title> <suffix>`, beside its old note when that folder still
 * exists. No existing note is ever changed or written over, and the copy itself is not touched. The new note has its own
 * handwriting id and its own worksheets. Throws when the note cannot be saved; no half note is left then.
 *
 * [io] is the vault [store] works on.
 */
fun restoreRecoveredWork(store: NoteStore, io: VaultIo, work: RecoveredWork, suffix: String, untitled: String): RestoredCopy {
    val markdown = work.markdown.orEmpty()
    val strokes = work.document.strokes.size + work.document.opaqueStrokes.size
    val boxes = work.payload?.array("textFields")?.items.orEmpty()
    if (!work.complete && strokes == 0 && markdown.isBlank() && boxes.isEmpty()) throw NothingToRestoreException()
    val source = work.path?.let(::normalize)
    val parent = source?.substringBeforeLast('/', "").orEmpty()
    val folder = if (parent.isNotEmpty() && io.exists(parent)) parent else ""
    val name = "${source?.let(::titleOf)?.ifBlank { null } ?: untitled} $suffix"
    val found = source?.let { noteOf(store, io, work, it) }
    val pdf = found?.pdf

    val created = if (pdf != null) store.importUniquePdf(folder, "$name.pdf", pdf) else store.createUniqueMarkdown(folder, name)
    val path = if (io.exists(created)) created else fanoteTwinOf(created)
    val written = ArrayList<String>()
    try {
        val note = store.readNote(path)
        val sheets = copyWorksheets(io, markdown, written)
        val body = noteInkId(sheets.markdown)?.let { old ->
            sheets.markdown.replaceFirst(Regex("""<!--\s*fanotes-ink:${Regex.escape(old)}\s*-->"""), "<!-- fanotes-ink:${note.inkId} -->")
        } ?: sheets.markdown
        store.save(note, if (pdf == null) asTextNote(work.document) else work.document, body, payloadPatch = { payload -> work.payload?.let { addRecovered(payload, it, path) } })
        return RestoredCopy(path, work.complete && found?.pdfGone != true && sheets.complete)
    } catch (error: Throwable) {
        // Only what was made here a moment ago; the copy still holds the work.
        runCatching { store.delete(path) }
        for (file in written) runCatching { io.delete(file) }
        throw error
    }
}

/**
 * Opens the version [file] of a note that had [path] before as a new note, as [restoreRecoveredWork] does: another note has
 * the path now and is not touched, and the version stays in the history. The new note has a date of its own.
 */
fun restoreVersionAsNote(store: NoteStore, io: VaultIo, path: String, file: HistorySnapshotFile, suffix: String, untitled: String): RestoredCopy {
    val inkOnly = path.endsWith(ch.fasrv.fanotes.famd.FAMD_EXTENSION, ignoreCase = true)
    val ink = file.companion?.takeIf { it.isNotEmpty() } ?: file.content
    val read = ch.fasrv.fanotes.famd.readFamdForEdit(ink.encodeToByteArray(), titleOf(path), null)
    val markdown = if (inkOnly) read.markdown else ch.fasrv.fanotes.famd.stripFamdPayload(file.content)
    // Beside a history of handwriting there was a PDF, or nothing: the note is looked for by its date.
    val mark = NoteMark(file.noteCreated, if (inkOnly) "" else null)
    return restoreRecoveredWork(store, io, RecoveredWork(path, file.createdAt, markdown, read.document, read.payload, true, mark), suffix, untitled)
}

/** The desktop's writing page is at most this tall; only a sheet with `ink.pdfLayout` may be taller there. */
private const val DESKTOP_WRITING_PAGE_CAP = ch.fasrv.fanotes.ink.PAGE_START_HEIGHT * 40

/**
 * The ink of a PDF note that comes back as a text note, without `ink.pdfLayout`: the record says that a `.famd` is a
 * PDF's (FANOTE_FORMAT.md 11.3, step 9). No reader places a text note's strokes by it. A sheet taller than the desktop's
 * writing page keeps it: there the record is what lets the desktop keep that height, and without it the strokes move.
 */
private fun asTextNote(document: InkDocument): InkDocument {
    val key = ch.fasrv.fanotes.ink.PDF_INK_LAYOUT_KEY
    if (key !in document.extras.fields || document.sourceHeight > DESKTOP_WRITING_PAGE_CAP) return document
    return document.copy(extras = (document.extras.deepCopy() as JsonValue.Obj).also { it.fields.remove(key) })
}

/** Written by every save itself, or belonging to the old note only. */
private val OWN_KEYS = setOf("schema", "updatedAt", "ink", "worksheets", "paperStyle", "pageStats", "noteBackups", "noteLinks")

private fun addRecovered(payload: JsonValue.Obj, recovered: JsonValue.Obj, path: String) {
    for ((key, value) in recovered.fields) if (key !in OWN_KEYS) payload.fields[key] = value.deepCopy()
    val links = parseNoteLinkMarks(recovered).map { link ->
        link.copy(id = "nl-${UUID.randomUUID().toString().replace("-", "").take(12)}", sourcePath = path)
    }
    if (links.isNotEmpty()) payload.put("noteLinks", noteLinksJson(links))
}

/** What was found of the copy's note: its PDF, and whether it had one that cannot be found or is not surely its own. */
private class FoundNote(val pdf: ByteArray?, val pdfGone: Boolean)

/**
 * Finds the note of [work] and its PDF. The path decides only when nothing says otherwise: the note may have been renamed,
 * moved or put into the trash since, and another one may have its name. This opens the archive of the note, so the vault then
 * also finds the worksheets inside it.
 */
private fun noteOf(store: NoteStore, io: VaultIo, work: RecoveredWork, path: String): FoundNote {
    val mark = work.mark
    val named = path.endsWith(".pdf", ignoreCase = true)
    if (mark == null) {
        val pdf = pdfOf(store, io, path) { created, note -> !contradicts(work, created, note) }
        return FoundNote(pdf.bytes, pdf.bytes == null && (named || pdf.refused))
    }
    val sheets = worksheetIdsFromMarkdown(work.markdown.orEmpty()).isNotEmpty()
    if (!mark.isPdf && !sheets) return FoundNote(null, false)
    // A loose PDF has no date. Without a hash nothing tells it from another one, so it is judged like in an older copy.
    val datelessCopy = mark.created == null && mark.hash == null
    val here = pdfOf(store, io, path) { created, note ->
        if (datelessCopy) !contradicts(work, created, note) else madeAtTheSameTime(created, mark.created) || (mark.hash != null && note.pdfHash() == mark.hash)
    }
    if (!mark.isPdf) {
        // Only its worksheets are needed: opened wherever it is now.
        if (!here.found) find(io, mark)?.let { at -> runCatching { store.fanote?.editing(at) { } } }
        return FoundNote(null, false)
    }
    val pdf = here.bytes ?: if (datelessCopy) null else find(io, mark)?.let { at -> pdfOf(store, io, at) { _, _ -> true }.bytes }
    return FoundNote(pdf, pdf == null)
}

/**
 * The path of the note [mark] was made for, among all notes of the vault: the one with the same PDF, or else the only one
 * made at the same moment. Null when there is none, or when several have the date and no hash decides.
 */
private fun find(io: VaultIo, mark: NoteMark): String? = try {
    if (mark.created == null && mark.hash == null) null else search(io, mark)
} catch (_: Exception) {
    null
}

private fun search(io: VaultIo, mark: NoteMark): String? {
    val files = io.walkFiles().map { it.path }.filter(::isVisibleNotePath).sorted()
    val dated = ArrayList<String>()
    for (path in files) if (isFanotePath(path)) {
        val manifest = runCatching { openVaultFanote(io, path)?.use { it.manifest } }.getOrNull() ?: continue
        if (mark.hash != null && manifest.entries[ENTRY_DOCUMENT_PDF]?.sha256.equals(mark.hash, ignoreCase = true)) return path
        if (madeAtTheSameTime(manifest.created, mark.created)) dated += path
    }
    if (dated.isNotEmpty()) return dated.singleOrNull()
    if (mark.hash == null) return null
    return files.firstOrNull { path ->
        path.endsWith(".pdf", ignoreCase = true) && runCatching { io.openInput(path)?.use { streamSha256(it).first } }.getOrNull() == mark.hash
    }
}

/**
 * A copy of an older version names no note, only a path. These say that another note has it now: its archive was made after
 * the copy was written, or both have handwriting and it was begun at different times.
 */
private fun contradicts(work: RecoveredWork, created: String?, note: NoteAtPath): Boolean {
    if (isLaterNote(created, work.savedAt)) return true
    val drawn = work.document.strokes.isNotEmpty() || work.document.opaqueStrokes.isNotEmpty()
    if (!drawn) return false
    val there = note.ink() ?: return false
    return (there.strokes.isNotEmpty() || there.opaqueStrokes.isNotEmpty()) && madeAtAnotherTime(there.createdAt, work.document.createdAt)
}

private class NoteAtPath(val pdf: ByteArray?, val ink: () -> InkDocument?) {
    fun pdfHash(): String? = pdf?.let(::sha256Hex)
}

/** [found]: the note at the path was taken for the copy's own. [refused]: it has a PDF, but was not. */
private class PdfAtPath(val bytes: ByteArray?, val found: Boolean, val refused: Boolean)

/** The PDF at [path] or in the archive the note there became, if [isOwn] (given the archive's date) says it is the copy's note. */
private fun pdfOf(store: NoteStore, io: VaultIo, path: String, isOwn: (String?, NoteAtPath) -> Boolean): PdfAtPath {
    fun judge(created: String?, bytes: ByteArray?, ink: () -> InkDocument?): PdfAtPath {
        val pdf = bytes?.takeIf(::looksLikePdf)
        val own = isOwn(created, NoteAtPath(pdf) { runCatching(ink).getOrNull() })
        return PdfAtPath(pdf.takeIf { own }, own, !own && pdf != null)
    }
    return try {
        val archive = if (isFanotePath(path)) path else fanoteTwinOf(path)
        when {
            path.endsWith(".pdf", ignoreCase = true) && io.exists(path) -> judge(null, io.read(path)) { store.readNote(path).document }
            io.exists(archive) -> store.fanote?.editing(archive) { session ->
                judge(session.meta.created, if (session.kind == FanoteKind.PDF) session.treeIo.read(session.pdfTreePath) else null) {
                    session.store.readNote(session.mainTreePath).document
                }
            }
            else -> null
        }
    } catch (_: Exception) {
        null
    } ?: PdfAtPath(null, false, false)
}

private class CopiedSheets(val markdown: String, val complete: Boolean)

/** Gives the text worksheets of its own. One that is gone keeps its marker, so it shows again if it comes back. */
private fun copyWorksheets(io: VaultIo, markdown: String, written: MutableList<String>): CopiedSheets {
    val copied = HashMap<String, String>()
    val ids = worksheetIdsFromMarkdown(markdown).distinct()
    var missing = false
    // A record of another shape is shared with the old note: its marker stays as it is.
    for (id in ids) {
        val record = worksheetRecordPath(id)?.let { io.read(it) }?.decodeToString()
        if (record == null) { missing = true; continue }
        val fields = (runCatching { parseJson(record) }.getOrNull() as? JsonValue.Obj)?.deepCopy() as? JsonValue.Obj ?: continue
        val source = safeWorksheetSource(id, fields.string("sourceRelativePath")) ?: continue
        val bytes = io.read(source)
        if (bytes == null) { missing = true; continue }
        val newId = UUID.randomUUID().toString()
        val newSource = ".fanotes/worksheets/$newId.${source.substringAfterLast('.')}"
        val newRecord = worksheetRecordPath(newId) ?: continue
        fields.put("id", jsonString(newId))
        fields.put("sourceRelativePath", jsonString(newSource))
        fields.put("dataRelativePath", jsonString(newRecord))
        written += newSource
        io.write(newSource, bytes)
        written += newRecord
        io.write(newRecord, fields.stringify().encodeToByteArray())
        copied[id] = newId
    }
    val text = Regex("""<!--\s*fanotes-worksheet:([a-zA-Z0-9_-]{1,96})\s*-->""").replace(markdown) { match ->
        copied[match.groupValues[1]]?.let { "<!-- fanotes-worksheet:$it -->" } ?: match.value
    }
    return CopiedSheets(text, !missing)
}
