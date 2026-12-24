package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.documentHasMarks
import ch.fasrv.fanotes.famd.inkJsonBytes
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.DEFAULT_PEN_COLOR
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.ink.parseStroke
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.text.Normalizer
import java.util.UUID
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

/**
 * A stroke whatever its place on the sheet: a page that grew stores other coordinates for it, and a `.famd` v2 rounds them.
 * Pressure and time are stored as they are. The point count comes first, see [holds].
 */
private fun nameOf(points: Int, pressure: (Int) -> Double, time: (Int) -> Double, color: String, symbol: String?): String {
    var hash = 17L
    for (index in 0 until points) {
        hash = hash * 31 + Math.round(pressure(index) * 1000)
        hash = hash * 31 + Math.round(time(index) * 1000)
    }
    return "$points:$hash:$color:$symbol"
}
private fun nameOf(stroke: InkStroke) = nameOf(stroke.pointCount, stroke::pressure, stroke::t, stroke.color, stroke.symbolId)

/** The same name for a stroke in its stored form: one in a folded section, or one only the desktop can draw. */
private fun nameOf(raw: JsonValue): String {
    val stroke = raw as? JsonValue.Obj ?: return "0:${raw.stringify()}"
    parseStroke(stroke)?.let { return nameOf(it) }
    val points = stroke.array("points")?.items.orEmpty().map { it as? JsonValue.Obj }
    return nameOf(points.size, { (points[it]?.double("pressure") ?: 0.5).coerceIn(0.0, 1.0) }, { points[it]?.double("t") ?: 0.0 }, stroke.string("color") ?: DEFAULT_PEN_COLOR, stroke.string("symbolId"))
}

/** The strokes of folded sections, which may have folded sections in them. */
private fun foldedStrokes(sections: JsonValue?, out: MutableList<JsonValue> = ArrayList(), depth: Int = 0): List<JsonValue> {
    if (depth < 8) for (section in (sections as? JsonValue.Arr)?.items.orEmpty()) {
        val hidden = (section as? JsonValue.Obj)?.get("hidden") as? JsonValue.Obj ?: continue
        out += hidden.array("strokes")?.items.orEmpty()
        foldedStrokes(hidden["sections"], out, depth + 1)
    }
    return out
}

private fun countOf(document: InkDocument): HashMap<String, Int> {
    val count = HashMap<String, Int>()
    for (stroke in document.strokes) count.merge(nameOf(stroke), 1, Int::plus)
    for (stroke in document.opaqueStrokes) count.merge(nameOf(stroke.raw), 1, Int::plus)
    for (stroke in foldedStrokes(document.extras["sections"])) count.merge(nameOf(stroke), 1, Int::plus)
    return count
}

/** A stroke of a record that no page has, or not [times] times. */
private class MissingStroke(val name: String, val times: Int)

private fun missingIn(copy: InkDocument, vararg pages: InkDocument): MissingStroke? {
    val there = pages.map(::countOf)
    return countOf(copy).entries.firstOrNull { (name, times) -> there.none { (it[name] ?: 0) >= times } }?.let { MissingStroke(it.key, it.value) }
}

/** Whether every stroke of [copy] is in one of [pages]. */
private fun holdsAll(copy: InkDocument, vararg pages: InkDocument): Boolean = missingIn(copy, *pages) == null

/** Whether [page] has the stroke now. Only strokes with as many points are looked at, so a large page is asked at every save. */
private fun holds(page: InkDocument, missing: MissingStroke): Boolean {
    val points = missing.name.substringBefore(':').toInt()
    return page.strokes.count { it.pointCount == points && nameOf(it) == missing.name } +
        page.opaqueStrokes.count { nameOf(it.raw) == missing.name } +
        foldedStrokes(page.extras["sections"]).count { nameOf(it) == missing.name } >= missing.times
}

/**
 * The ink id of a loose note that found its page in the record [id], from its next save on. The same on every device, or two
 * of them would disagree about the note's text.
 */
internal fun ownInkId(path: String, id: String): String =
    UUID.nameUUIDFromBytes("${Normalizer.normalize(path, Normalizer.Form.NFC)}\n$id".encodeToByteArray()).toString()

/** The records a save of this open note may write: the sync leaves them alone while the note is open. */
fun OpenNote.inkRecordPaths(): Set<String> =
    if (inkFromCopy && !isFanotePath(path)) setOf(inkCopyPath(inkId), inkCopyPath(ownInkId(path, inkId))) else setOf(inkCopyPath(inkId))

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
    /** Record path to the size and time of what this store wrote there last: that is this device's own page, and may be replaced. */
    private val written = ConcurrentHashMap<String, Pair<Long, Long>>()
    /** Records left as they are, with their size and time: too large to look into, or with a stroke the note does not have. */
    private val left = ConcurrentHashMap<String, Pair<Pair<Long, Long>, MissingStroke?>>()

    /**
     * The page a note without one of its own has in the record [id]. [limit]: the largest record read. A copied file still
     * names the record of its original, and nothing tells which of the two it belongs to: both show it, as on the desktop,
     * and no save of either changes it ([ownId]).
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

    /**
     * The ink id of the note [path], which found its page in the record [id], from its next save on. One of its own: the old one
     * may be that of the note it was copied from, whose strokes may be nowhere else, and to find out would take a look into every
     * note. So the old record stays as it is and the new one is surely this note's: the web client, which reads nothing else,
     * sees every later change there. An archive has its own copy and keeps its id.
     */
    fun ownId(path: String, id: String): String =
        if (vault != null) id else ownInkId(path, id)

    /**
     * Whether a save may write [next] over the record [id]. Only when the record's strokes are all in it, were on the page the
     * note was read with ([loaded]: the person erased them), or this store wrote the record itself. A copied note may share the
     * record with its original, so before strokes go from one this store did not write, its page is put aside; it stays when
     * that fails. The record in an archive belongs to that note alone.
     *
     * Every save asks, so it must cost next to nothing: a record is read once per run. As a rule it is what the last save
     * wrote, the page the note was read with, and then it is not parsed. Another one is parsed when it is below
     * [limit], the size a note may have to be opened now; with too little memory even to compare it, it is left as it is.
     */
    fun mayReplace(id: String, title: String, next: InkDocument, loaded: InkDocument, limit: Long, putAside: (InkDocument) -> Unit): Boolean {
        val file = inkCopyPath(id)
        if (!io.exists(file)) return true
        val stamp = stampOn(file)
        if (stamp != null) {
            if (written[file] == stamp) return true
            // Asked again when the record changes, or the page has the stroke now (an undo, or the page from another device).
            left[file]?.takeIf { it.first == stamp }?.let { (_, stroke) -> if (stroke == null || !holds(next, stroke) && !holds(loaded, stroke)) return false }
        }
        var missing: MissingStroke? = null
        val may = try {
            val page = loaded.copy(title = title)
            val copy = if (io.size(file) > limit * COMPARE_PER_PARSE) null else if (holds(file, page)) page else if (io.size(file) > limit) null else io.read(file)?.let { parsed(it, title) }
            when {
                copy == null -> false
                holdsAll(copy, next) -> true
                else -> {
                    missing = missingIn(copy, next, loaded)
                    if (missing != null) false
                    else if (vault == null && runCatching { putAside(copy) }.isFailure) return false
                    else true
                }
            }
        } catch (_: Exception) {
            false
        } catch (_: OutOfMemoryError) {
            false
        }
        if (!may && stamp != null) left[file] = stamp to missing
        return may
    }

    /** Whether the record is [page] byte for byte. */
    private fun holds(file: String, page: InkDocument): Boolean {
        if (page.strokes.sumOf { it.pointCount.toLong() } > io.size(file) / MIN_BYTES_PER_POINT) return false
        val bytes = inkJsonBytes(page)
        return bytes.size.toLong() == io.size(file) && io.read(file)?.contentEquals(bytes) == true
    }

    private fun stampOn(file: String): Pair<Long, Long>? = (io.size(file) to io.mtime(file)).takeIf { it.first > 0 && it.second > 0 }

    fun wrote(file: String, bytes: ByteArray) {
        val stamp = stampOn(file)?.takeIf { it.first == bytes.size.toLong() }
        if (stamp != null) written[file] = stamp else written.remove(file)
    }
}

/** Comparing takes three times a record's size, parsing it 24 times ([NOTE_DECODE_EXPANSION] in half of the free heap). */
private const val COMPARE_PER_PARSE = 6L

/** Fewer than any point takes in a record: tells without writing the page out that it cannot be in there. */
private const val MIN_BYTES_PER_POINT = 20L

private fun stampOf(value: String): Long = runCatching { java.time.Instant.parse(value).toEpochMilli() }.getOrDefault(0L)
