package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.documentHasMarks
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.sha256Hex
import java.util.concurrent.ConcurrentHashMap

/*
 * The drawing record of a note (`.fanotes/assets/<id>.json`, named by the hidden ink line). It mirrors the page in the
 * note's `.famd`, but older versions left notes whose handwriting is only there: in the vault, or in the copy a `.fanote`
 * took along. The desktop shows it for such a note, and so does this app (electron/ink-save-guard.cjs has the same rule).
 */

/** What a record says about a note without a page of its own. */
internal sealed class InkCopy {
    data object None : InkCopy()
    /** It is there and cannot be read: nobody knows what the note has. */
    data object Unreadable : InkCopy()
    class Page(val document: InkDocument) : InkCopy()
}

internal fun inkCopyPath(id: String) = "$INK_ASSETS_DIR$id.json"

/** The page is empty and says that this was done on purpose: every erase leaves an undo step (`inkHistoryHasSteps`). */
internal fun emptiedOnPurpose(document: InkDocument): Boolean {
    val history = document.extras["inkHistory"] as? JsonValue.Obj ?: return false
    return listOf("undo", "redo").any { history.array(it)?.items?.isNotEmpty() == true }
}

/**
 * [document] with that sign when it is empty. One undo step that brings nothing back, as the desktop writes for a step it
 * cannot store. Without it the desktop takes the page for one that never loaded and shows the old record again.
 */
internal fun withEmptiedSign(document: InkDocument): InkDocument {
    if (documentHasMarks(document) || emptiedOnPurpose(document)) return document
    return document.copy(extras = JsonValue.Obj(LinkedHashMap(document.extras.fields)).also { it.put("inkHistory", parseJson(EMPTIED)) })
}

/** Drawn on again: the sign goes, or the desktop would offer to undo to an empty page. */
internal fun withoutEmptiedSign(document: InkDocument): InkDocument {
    val history = document.extras["inkHistory"] as? JsonValue.Obj ?: return document
    if (!documentHasMarks(document) || history.stringify() != EMPTIED) return document
    return document.copy(extras = JsonValue.Obj(LinkedHashMap(document.extras.fields)).also { it.fields.remove("inkHistory") })
}
private const val EMPTIED = "{\"extras\":[],\"undo\":[[]],\"redo\":[]}"

private const val NAMING_HEAD = 1024 * 1024

/** A stroke whatever its place on the sheet: a page that grew stores other coordinates for it. */
private fun nameOf(stroke: InkStroke): String {
    var hash = 17L
    for (index in 0 until stroke.pointCount) {
        hash = hash * 31 + Math.round(stroke.pressure(index) * 1000)
        hash = hash * 31 + Math.round(stroke.t(index) * 1000)
    }
    return "${stroke.pointCount}:$hash:${stroke.color}:${stroke.symbolId}"
}

private fun countOf(document: InkDocument): HashMap<String, Int> {
    val count = HashMap<String, Int>()
    for (stroke in document.strokes) count.merge(nameOf(stroke), 1, Int::plus)
    // Folded sections and strokes only the desktop can draw: known by their stored text.
    for (stroke in document.opaqueStrokes) count.merge(stroke.raw.stringify(), 1, Int::plus)
    document.extras["sections"]?.let { count.merge(it.stringify(), 1, Int::plus) }
    return count
}

/** Whether every stroke of [copy] is in one of [pages]. */
private fun holdsAll(copy: InkDocument, vararg pages: InkDocument): Boolean {
    val there = pages.map(::countOf)
    return countOf(copy).all { (name, times) -> there.any { (it[name] ?: 0) >= times } }
}

private fun parsed(bytes: ByteArray, title: String): InkDocument? = try {
    (parseJson(bytes.decodeToString()) as? JsonValue.Obj)?.takeIf { it.array("strokes") != null }?.let { parseInkDocument(it, title, "dots", isoNow()) }
} catch (_: Exception) {
    null
} catch (_: OutOfMemoryError) {
    null
}

/** Whether the record at [path] has every stroke of the one at [older]. */
internal fun inkRecordHoldsAll(io: VaultIo, path: String, older: String): Boolean {
    fun page(file: String) = runCatching { io.read(file) }.getOrNull()?.let { parsed(it, "") }
    return holdsAll(page(older) ?: return false, page(path) ?: return false)
}

/** The records of one store: [io] is its vault or the working copy of an archive, [vault] the vault around that archive. */
internal class InkCopies(private val io: VaultIo, private val vault: VaultIo?) {
    /** Record path to the SHA-256 this store wrote there last: that one is this device's own page, and may be replaced. */
    private val written = ConcurrentHashMap<String, String>()
    private val shared = ConcurrentHashMap<String, Boolean>()

    /**
     * The page a note without one of its own has in the record [id]. [limit]: the largest record read. A copied file still
     * names the record of its original, and nothing tells which of the two it belongs to: both show it, as on the desktop,
     * and no save of either changes it ([mayReplace]).
     */
    fun pageFor(id: String, title: String, limit: Long): InkCopy {
        val file = inkCopyPath(id)
        val found = ArrayList<InkDocument>()
        for (place in listOfNotNull(io, vault)) {
            if (!place.exists(file)) continue
            if (place.size(file) > limit) return InkCopy.Unreadable
            val bytes = try { place.read(file) } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }
            found += bytes?.let { parsed(it, title) } ?: return InkCopy.Unreadable
        }
        val pages = found.filter(::documentHasMarks)
        // The one that has all of the other. With strokes of its own in each, the newer; the other stays as it is ([mayReplace]).
        val page = pages.firstOrNull { one -> pages.all { holdsAll(it, one) } } ?: pages.maxByOrNull { stampOf(it.updatedAt) } ?: return InkCopy.None
        return InkCopy.Page(page)
    }

    /** The other notes that name the record [id]: a copied file still names the one of its original. */
    private fun othersNaming(path: String, id: String): Sequence<String> {
        val all = vault ?: io
        val own = path.substringBeforeLast('.')
        return all.walkFiles().asSequence().map { it.path }.filter { other ->
            val ending = other.substringAfterLast('.', "").lowercase()
            if (other.startsWith(".fanotes/") || ending !in setOf("md", "markdown", "famd", "fanote") || other.substringBeforeLast('.') == own) return@filter false
            val text = if (ending == "fanote") fanoteNoteText(all, other) else all.readHead(other, NAMING_HEAD)?.bytes?.decodeToString()
            // One that cannot be read, or is longer than what was read, may name it as well.
            text == null || noteInkId(text) == id || ending != "fanote" && ending != "famd" && noteInkId(text) == null && all.size(other) > NAMING_HEAD
        }
    }

    /** The record may be the only copy another note has. Looked up once a note, and only for the vault's records: an archive has its own. */
    private fun isShared(path: String, id: String): Boolean =
        vault == null && shared.getOrPut("$id $path") { runCatching { othersNaming(path, id).any() }.getOrDefault(true) }

    /**
     * Whether a save of the note [path] may write [next] over the record [id]. Only when the record's strokes are all in it,
     * were on the page this note was read with ([loaded]: the person erased them), or this store wrote the record itself.
     * A record another note names keeps its strokes, no more and no fewer.
     */
    fun mayReplace(path: String, id: String, title: String, next: InkDocument, loaded: InkDocument): Boolean {
        val file = inkCopyPath(id)
        if (!io.exists(file)) return true
        val bytes = try { io.read(file) } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null } ?: return false
        val copy = parsed(bytes, title) ?: return false
        if (countOf(copy) == countOf(next)) return true
        if (written[file] != sha256Hex(bytes) && !holdsAll(copy, next, loaded)) return false
        return !isShared(path, id)
    }

    fun hasWritten(file: String) = written.containsKey(file)

    fun wrote(file: String, bytes: ByteArray) { written[file] = sha256Hex(bytes) }
}

private fun stampOf(value: String): Long = runCatching { java.time.Instant.parse(value).toEpochMilli() }.getOrDefault(0L)
