package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.noteLinksJson
import ch.fasrv.fanotes.desk.parseNoteLinkMarks
import ch.fasrv.fanotes.famd.RecoveredWork
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.safeWorksheetSource
import ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown
import ch.fasrv.fanotes.famd.worksheetRecordPath
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.util.UUID

/** Nothing of a damaged copy can be read: no note was made. */
class NothingToRestoreException : IllegalStateException("Nothing in this recovery copy can be read")

/** [complete] is false when the copy was damaged, or a PDF or worksheet the ink belongs to is gone. */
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
    val pdf = source?.let { pdfOf(store, io, it) }
    val pdfGone = pdf == null && source?.endsWith(".pdf", ignoreCase = true) == true

    val created = if (pdf != null) store.importUniquePdf(folder, "$name.pdf", pdf) else store.createUniqueMarkdown(folder, name)
    val path = if (io.exists(created)) created else fanoteTwinOf(created)
    val written = ArrayList<String>()
    try {
        val note = store.readNote(path)
        val sheets = copyWorksheets(io, markdown, written)
        val body = noteInkId(sheets.markdown)?.let { old ->
            sheets.markdown.replaceFirst(Regex("""<!--\s*fanotes-ink:${Regex.escape(old)}\s*-->"""), "<!-- fanotes-ink:${note.inkId} -->")
        } ?: sheets.markdown
        store.save(note, work.document, body, payloadPatch = { payload -> work.payload?.let { addRecovered(payload, it, path) } })
        return RestoredCopy(path, work.complete && !pdfGone && sheets.complete)
    } catch (error: Throwable) {
        // Only what was made here a moment ago; the copy still holds the work.
        runCatching { store.delete(path) }
        for (file in written) runCatching { io.delete(file) }
        throw error
    }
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

/**
 * The PDF of the note at [path] or of the archive it became; null when it is no PDF note or is gone. This opens the
 * archive, so [io] then also finds the worksheets inside it.
 */
private fun pdfOf(store: NoteStore, io: VaultIo, path: String): ByteArray? = try {
    val archive = if (isFanotePath(path)) path else fanoteTwinOf(path)
    when {
        path.endsWith(".pdf", ignoreCase = true) && io.exists(path) -> io.read(path)
        io.exists(archive) -> store.fanote?.editing(archive) { session ->
            if (session.kind == FanoteKind.PDF) session.treeIo.read(session.pdfTreePath) else null
        }
        else -> null
    }?.takeIf(::looksLikePdf)
} catch (_: Exception) {
    null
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
