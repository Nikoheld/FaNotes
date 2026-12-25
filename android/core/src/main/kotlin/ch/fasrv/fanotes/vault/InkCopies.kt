package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.documentHasMarks
import ch.fasrv.fanotes.famd.eachInkRecordStroke
import ch.fasrv.fanotes.famd.readInkRecord
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.ink.parseStroke
import ch.fasrv.fanotes.json.JsonLimitException
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.canonicalMetaJson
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
    /** It is there, and the free memory does not hold it now. */
    data object TooLarge : InkCopy()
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
 * Pressure and time are stored as they are. A stamp has one point and neither of them, so what it shows is in its name too.
 * The point count comes first, see [holds]. What has nothing of that to tell it apart is compared by its [outlineOf] as well.
 */
private fun nameOf(stroke: InkStroke): String {
    var hash = 17L
    for (index in 0 until stroke.pointCount) {
        hash = hash * 31 + Math.round(stroke.pressure(index) * 1000)
        hash = hash * 31 + Math.round(stroke.t(index) * 1000)
    }
    return "${stroke.pointCount}:$hash:${stroke.color}:${whatItShows(stroke)}"
}

/** The fields of a stamp (figure, function graph, symbol) that say what it is, as the desktop and this app store them. */
private val STAMP_FIELDS = listOf("figureId", "figureParams", "graphExpression", "graphXMin", "graphXMax", "graphPaths", "symbolId", "symbolPaths")

/** The desktop gives everything it places itself a seed of its own; it writes 1 for a stroke that has none. */
private fun seedOf(stroke: InkStroke): Double? =
    if (stroke.extras.fields.isEmpty()) null else stroke.extras.double("textureSeed")?.takeIf { it != 1.0 }

/**
 * Null for a pen stroke. A stamp's size is in sheet px, so it stays the same when the page grows, but on a PDF the desktop fits it
 * to the width of its window: it only counts where no seed tells two stamps apart.
 */
private fun whatItShows(stroke: InkStroke): String? {
    val stored = stroke.extras.fields
    val seed = seedOf(stroke)
    val stamp = stroke.symbolId != null || stroke.figurePaths.isNotEmpty() || stored.isNotEmpty() && STAMP_FIELDS.any(stored::containsKey)
    if (!stamp) return seed?.toString()
    val own = JsonValue.Obj()
    for (field in STAMP_FIELDS) stored[field]?.let { own.fields[field] = it }
    val size = if (seed != null) null else "${Math.round(stroke.baseWidth)}:${stroke.figureLineWidth?.let { Math.round(it * 10) }}"
    val text = "${stroke.symbolId}:$seed:$size:${stroke.symbolRotation}:${stroke.figurePaths}:${canonicalMetaJson(own)}"
    return UUID.nameUUIDFromBytes(text.encodeToByteArray()).toString()
}

/** A stored stroke as one this app can draw: one in a folded section, or one with a damaged point. Null without points. */
private fun readable(raw: JsonValue): InkStroke? {
    val stroke = raw as? JsonValue.Obj ?: return null
    parseStroke(stroke)?.let { return it }
    val points = stroke.array("points")?.items.orEmpty().map { point ->
        JsonValue.Obj(LinkedHashMap((point as? JsonValue.Obj)?.fields.orEmpty())).also { for (axis in listOf("x", "y")) if (it[axis] !is JsonValue.Num) it.put(axis, jsonNumber(0.0)) }
    }
    return parseStroke(JsonValue.Obj(LinkedHashMap(stroke.fields)).also { it.put("points", JsonValue.Arr(points.toMutableList())) })
}

/**
 * The place of a stroke that has no times and no seed (a fill or a stamp of this app, an import), in px of its sheet of
 * [width] x [height]; null for every other. Paper added at the bottom keeps it; at the top or left it does not, and the record stays.
 */
private fun outlineOf(stroke: InkStroke, width: Double, height: Double): FloatArray? {
    for (index in 0 until stroke.pointCount) if (stroke.t(index) != 0.0) return null
    if (seedOf(stroke) != null) return null
    return FloatArray(stroke.pointCount * 2) { at -> (if (at % 2 == 0) stroke.x(at / 2) * width else stroke.y(at / 2) * height).toFloat() }
}

/** A `.famd` v2 rounds a place to 1/65535 of the sheet, and a page that grew was rounded more than once. */
private const val OUTLINE_PX = 1.5f
private fun sameOutline(one: FloatArray, other: FloatArray): Boolean =
    one.size == other.size && one.indices.all { Math.abs(one[it] - other[it]) <= OUTLINE_PX }

/** The strokes of a page or a record: how often each name is there, and the outlines of those that need one. */
private class Names {
    val count = HashMap<String, Int>()
    val outlines = HashMap<String, MutableList<FloatArray>>()

    fun add(stroke: InkStroke, width: Double, height: Double) {
        val outline = outlineOf(stroke, width, height)
        // On the same outline, how it is drawn tells two apart. The desktop writes an opacity of 1 where none is stored.
        val drawn = if (outline == null) "" else ":${stroke.brush}:${Math.round(stroke.baseWidth * 10)}:${Math.round((stroke.opacity ?: 1.0) * 100)}"
        add(nameOf(stroke) + drawn, outline)
    }
    /** Without points, everything a stroke has is its name. */
    fun add(raw: JsonValue, width: Double, height: Double) = readable(raw)?.let { add(it, width, height) } ?: add("0:${canonicalMetaJson(raw)}", null)
    private fun add(name: String, outline: FloatArray?) {
        count.merge(name, 1, Int::plus)
        if (outline != null) outlines.getOrPut(name, ::ArrayList) += outline
    }
    fun addFolded(sections: JsonValue?) = foldedStrokes(sections) { stroke, width, height -> add(stroke, width, height) }

    /** Whether it has [times] strokes [name], and one of its own for each of [places]. */
    fun has(name: String, times: Int, places: List<FloatArray>): Boolean {
        if ((count[name] ?: 0) < times) return false
        if (places.isEmpty()) return true
        val left = ArrayList(outlines[name].orEmpty())
        return places.all { place -> left.indexOfFirst { sameOutline(it, place) }.let { if (it >= 0) left.removeAt(it); it >= 0 } }
    }
}

/** The strokes of folded sections, which may have folded sections in them, each with the size of the box it is stored in. */
private fun foldedStrokes(sections: JsonValue?, depth: Int = 0, each: (JsonValue, Double, Double) -> Unit) {
    if (depth < 8) for (section in (sections as? JsonValue.Arr)?.items.orEmpty()) {
        val hidden = (section as? JsonValue.Obj)?.get("hidden") as? JsonValue.Obj ?: continue
        for (stroke in hidden.array("strokes")?.items.orEmpty()) each(stroke, hidden.double("widthPx") ?: 0.0, hidden.double("heightPx") ?: 0.0)
        foldedStrokes(hidden["sections"], depth + 1, each)
    }
}

/** The strokes of [document], only those with [points] points when given: a large page is asked at every save. */
private fun namesOf(document: InkDocument, points: Int? = null): Names = Names().apply {
    for (stroke in document.strokes) if (points == null || stroke.pointCount == points) add(stroke, document.sourceWidth, document.sourceHeight)
    for (stroke in document.opaqueStrokes) add(stroke.raw, document.sourceWidth, document.sourceHeight)
    addFolded(document.extras["sections"])
}

/** A stroke of a record that no page has, or not [times] times at these [places]. */
private class MissingStroke(val name: String, val times: Int, val places: List<FloatArray>)

private fun missingIn(names: Names, vararg pages: InkDocument): MissingStroke? {
    val there = pages.map { namesOf(it) }
    // Each stroke for itself: one may be on the page that is saved, and another only on the one that was read.
    for ((name, times) in names.count) {
        val places = names.outlines[name].orEmpty()
        if (there.none { it.has(name, times, places) }) return MissingStroke(name, times, places)
    }
    return null
}

/** Whether every stroke of [copy] is in [page]. */
private fun holdsAll(copy: InkDocument, page: InkDocument): Boolean = missingIn(namesOf(copy), page) == null

/** The strokes of a record. It is read stroke by stroke, so this takes little more memory than its bytes. */
private fun namesIn(bytes: ByteArray): Names = Names().apply {
    // The size of the sheet may be stored after the strokes.
    val placed = ArrayList<Any>()
    val rest = eachInkRecordStroke(bytes) { if (it !is InkStroke || outlineOf(it, 1.0, 1.0) != null) placed += it else add(it, 1.0, 1.0) }
    val sheet = parseInkDocument(rest, "", "dots", "")
    for (stroke in placed) if (stroke is InkStroke) add(stroke, sheet.sourceWidth, sheet.sourceHeight) else add(stroke as JsonValue, sheet.sourceWidth, sheet.sourceHeight)
    addFolded(rest["sections"])
}

/** Whether [page] has the stroke now. */
private fun holds(page: InkDocument, missing: MissingStroke): Boolean =
    namesOf(page, missing.name.substringBefore(':').toInt()).has(missing.name, missing.times, missing.places)

/**
 * The ink id of a loose note that found its page in the record [id], from its next save on. The same on every device, or two
 * of them would disagree about the note's text.
 */
internal fun ownInkId(path: String, id: String): String =
    UUID.nameUUIDFromBytes("${Normalizer.normalize(path, Normalizer.Form.NFC)}\n$id".encodeToByteArray()).toString()

/** The records a save of this open note may write: the sync leaves them alone while the note is open. */
fun OpenNote.inkRecordPaths(): Set<String> =
    if (inkFromCopy && !isFanotePath(path)) setOf(inkCopyPath(inkId), inkCopyPath(ownInkId(path, inkId))) else setOf(inkCopyPath(inkId))

/** Whether the record at [path] has every stroke of the one at [older]. */
internal fun inkRecordHoldsAll(io: VaultIo, path: String, older: String): Boolean = try {
    val there = namesIn(io.read(path)!!)
    namesIn(io.read(older)!!).let { old -> old.count.all { (name, times) -> there.has(name, times, old.outlines[name].orEmpty()) } }
} catch (_: Exception) {
    false
} catch (_: OutOfMemoryError) {
    false
}

/** The records of one store: [io] is its vault or the working copy of an archive, [vault] the vault around that archive. */
internal class InkCopies(private val io: VaultIo, private val vault: VaultIo?) {
    /** Record path to the size and time of what this store wrote there last: that is this device's own page, and may be replaced. */
    private val written = ConcurrentHashMap<String, Pair<Long, Long>>()
    /** Records left as they are. */
    private val left = ConcurrentHashMap<String, Left>()
    /** A record of this size and time ([stamp]) has a stroke the note does not have, or cannot be read; [short]: the limit when the memory ran out over it. */
    private class Left(val stamp: Pair<Long, Long>, val missing: MissingStroke?, val short: Long?)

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
            if (place.size(file) > limit) return InkCopy.TooLarge
            found += try {
                readInkRecord(place.read(file) ?: return InkCopy.Unreadable, title)
            } catch (_: JsonLimitException) {
                return InkCopy.TooLarge
            } catch (_: Exception) {
                return InkCopy.Unreadable
            } catch (_: OutOfMemoryError) {
                return InkCopy.TooLarge
            }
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
     * record with its original, so before strokes go from one this store did not write, they are put aside; it stays when
     * that fails. The record in an archive belongs to that note alone.
     *
     * Every save asks, so it must cost next to nothing: a record is read once per run, or again when it changed. [limit]: the size
     * a note may have to be opened now; with too little memory even to go through the record, it is left as it is until there is more.
     */
    fun mayReplace(id: String, next: InkDocument, loaded: InkDocument, limit: Long, putAside: (InkDocument) -> Unit): Boolean {
        val file = inkCopyPath(id)
        if (!io.exists(file)) return true
        val stamp = stampOn(file)
        if (stamp != null) {
            if (written[file] == stamp) return true
            // Asked again when the record changes, or the page has the stroke now (an undo, or the page from another device).
            // After a try that ran out of memory, only once twice as much is free.
            left[file]?.takeIf { it.stamp == stamp }?.let { was ->
                if (was.short != null) { if (limit / 2 < was.short) return false }
                else if (was.missing == null || !holds(next, was.missing) && !holds(loaded, was.missing)) return false
            }
        }
        // No look at the record, so nothing to remember: the next save asks again, which costs no more than its size.
        if (io.size(file) / NAMES_PER_PAGE > limit) return false
        var short: Long? = null
        var missing: MissingStroke? = null
        val may = try {
            val names = io.read(file)?.let(::namesIn)
            when {
                names == null -> false
                missingIn(names, next) == null -> true
                else -> {
                    missing = missingIn(names, next, loaded)
                    // Every stroke that goes is one of [loaded], so that page is what is put aside.
                    if (missing != null) false
                    else if (vault == null && runCatching { putAside(loaded) }.isFailure) return false
                    else true
                }
            }
        } catch (_: Exception) {
            false
        } catch (_: OutOfMemoryError) {
            short = limit
            false
        }
        if (!may && stamp != null) left[file] = Left(stamp, missing, short)
        return may
    }

    private fun stampOn(file: String): Pair<Long, Long>? = (io.size(file) to io.mtime(file)).takeIf { it.first > 0 && it.second > 0 }

    fun wrote(file: String, bytes: ByteArray) {
        val stamp = stampOn(file)?.takeIf { it.first == bytes.size.toLong() }
        if (stamp != null) written[file] = stamp else written.remove(file)
    }
}

/** A page may take 24 times its size of the free heap ([noteReadLimitFor]); the names of a record take its bytes and little more. */
private const val NAMES_PER_PAGE = 6L

private fun stampOf(value: String): Long = runCatching { java.time.Instant.parse(value).toEpochMilli() }.getOrDefault(0L)
