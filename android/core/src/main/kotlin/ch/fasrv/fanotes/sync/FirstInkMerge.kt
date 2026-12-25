package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.famd.FamdDocument
import ch.fasrv.fanotes.famd.applyLineEnding
import ch.fasrv.fanotes.famd.attachNoteInk
import ch.fasrv.fanotes.famd.detectLineEnding
import ch.fasrv.fanotes.famd.inkJsonBytes
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.toLf
import ch.fasrv.fanotes.ink.DEFAULT_PAPER
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.ink.WRITE_CAP_HEIGHT
import ch.fasrv.fanotes.ink.WRITE_CAP_WIDTH
import ch.fasrv.fanotes.ink.keepMarkOnPage
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber

/*
 * The first handwriting of a note, written on two devices before they synced. Each device names the drawing itself
 * (`<!-- fanotes-ink:ID -->`), so the two versions looked like two drawings and became a conflict copy. There is no older
 * drawing that anything could have been erased from: every stroke and box of both sides stays, under the id of the version
 * on the server (R). The device that wrote R then only takes the result over, whatever its version of the app.
 * The desktop has the same rule.
 */

private val INK_LINE = Regex("""(<!--\s*fanotes-ink:)[a-zA-Z0-9_-]{1,96}(\s*-->)""")

/** The note had no drawing in the common version ([base]) and both sides began one of their own. */
internal fun beganInkTwice(base: String, local: String, remote: String): Boolean {
    val mine = noteInkId(local) ?: return false
    val theirs = noteInkId(remote) ?: return false
    return mine != theirs && noteInkId(base) == null
}

/** Neither side names its drawing: a PDF's belongs to the file. */
private fun unnamed(vararg texts: String) = texts.all { noteInkId(it) == null }

/** This side's text with the other side's drawing id. */
internal fun withInkIdOf(text: String, remote: String): String {
    val id = noteInkId(remote) ?: return text
    val line = INK_LINE.find(text) ?: return text
    return text.replaceRange(line.range, line.groupValues[1] + id + line.groupValues[2])
}

/** The common text with the drawing's hidden line where both apps put it, so the line itself is no edit. */
private fun baseWithInkLine(base: String, remote: String): String {
    val ending = detectLineEnding(if (base.contains('\n')) base else remote)
    return applyLineEnding(attachNoteInk(toLf(base), noteInkId(remote)!!), ending)
}

/** Text of a note both sides began to draw on. Null: the same lines were changed on both sides. */
internal fun mergeFirstInkText(base: String, local: String, remote: String): String? {
    // The task list and the calendar are never merged by line.
    if (managedKindOf(base, local, remote) != null) return null
    val merged = mergeTextStrict(baseWithInkLine(base, remote), withInkIdOf(local, remote), remote) ?: return null
    return merged.takeIf { INK_LINE.findAll(it).count() == 1 && noteInkId(it) == noteInkId(remote) }
}

private fun JsonValue.Obj.copyOf() = JsonValue.Obj(LinkedHashMap(fields))

private fun hasStrokes(payload: JsonValue.Obj?) = payload?.obj("ink")?.array("strokes")?.items?.isNotEmpty() == true

/** Parts of a page the user chooses for the page as a whole: this device's choice stays, no stroke depends on them. */
private val PAGE_CHOICES = setOf("title", "paperStyle", "createdAt")
private val PAGE_SIZE = setOf("sourceWidth", "sourceHeight", "sourceOriginX", "sourceOriginY")

/** A page as its strokes see it: they are fractions of the size, and paper put in at the left or top moved them. */
private data class InkPage(val width: Double, val height: Double, val originX: Double, val originY: Double)

private fun pageOf(ink: JsonValue.Obj): InkPage? {
    val width = ink.double("sourceWidth") ?: return null
    val height = ink.double("sourceHeight") ?: return null
    val page = InkPage(width, height, maxOf(0.0, ink.double("sourceOriginX") ?: 0.0), maxOf(0.0, ink.double("sourceOriginY") ?: 0.0))
    return page.takeIf { width >= 1 && height >= 1 && listOf(width, height, page.originX, page.originY).all(Double::isFinite) }
}

/** The page both fit on without moving a stroke on the paper: the larger margin, and the larger rest. */
private fun commonPage(a: InkPage, b: InkPage): InkPage? {
    val originX = maxOf(a.originX, b.originX)
    val originY = maxOf(a.originY, b.originY)
    val width = originX + maxOf(a.width - a.originX, b.width - b.originX)
    val height = originY + maxOf(a.height - a.originY, b.height - b.originY)
    return InkPage(width, height, originX, originY).takeIf { width <= WRITE_CAP_WIDTH && height <= WRITE_CAP_HEIGHT }
}

/** Things with a place of their own on the page, which only the strokes' rule does not move. */
private fun placedOnPage(payload: JsonValue.Obj): Boolean =
    listOf("textFields", "noteLinks", "annotations").any { payload.array(it)?.items?.isNotEmpty() == true } ||
        payload.obj("ink")!!.let { it.array("sections")?.items?.isNotEmpty() == true || it.fields["pdfLayout"] is JsonValue.Obj }

/** [ink] on the page [to], by the rule the apps use when a page grows; itself when it is there already. Null: a stroke this app cannot read. */
private fun onPage(ink: JsonValue.Obj, from: InkPage, to: InkPage): JsonValue.Obj? {
    if (from == to) return ink
    val strokes = (ink.array("strokes")?.items.orEmpty()).map { item ->
        val stroke = item as? JsonValue.Obj ?: return null
        val points = stroke.array("points")?.items?.takeIf { it.isNotEmpty() } ?: return null
        stroke.copyOf().also { moved ->
            moved.fields["points"] = JsonValue.Arr(points.mapTo(ArrayList<JsonValue>(points.size)) { value ->
                val point = value as? JsonValue.Obj ?: return null
                val x = point.double("x") ?: return null
                val y = point.double("y") ?: return null
                point.copyOf().also {
                    it.fields["x"] = jsonNumber(keepMarkOnPage(x, from.width, to.width, to.originX - from.originX))
                    it.fields["y"] = jsonNumber(keepMarkOnPage(y, from.height, to.height, to.originY - from.originY))
                }
            })
        }
    }
    return ink.copyOf().also { page ->
        page.fields["strokes"] = JsonValue.Arr(strokes.toMutableList())
        // Its steps hold strokes on the old page.
        page.fields.remove("inkHistory")
    }
}

/** A stored position is one of 65535 steps of the page. */
private const val POSITION_STEP = 1.0 / 65_535

/** The written strokes are [wanted]: as many, with as many points, each within one step of its place. */
internal fun strokesInPlace(wanted: List<JsonValue>, written: List<JsonValue>): Boolean {
    fun points(stroke: JsonValue) = (stroke as? JsonValue.Obj)?.array("points")?.items
    return wanted.size == written.size && wanted.indices.all { index ->
        val a = points(wanted[index]) ?: return@all stable(wanted[index]) == stable(written[index])
        val b = points(written[index]) ?: return false
        a.size == b.size && a.indices.all { at ->
            listOf("x", "y").all { axis ->
                val from = (a[at] as? JsonValue.Obj)?.double(axis)
                val to = (b[at] as? JsonValue.Obj)?.double(axis)
                from == to || (from != null && to != null && kotlin.math.abs(from - to) <= POSITION_STEP)
            }
        }
    }
}

private fun JsonValue?.orNone(): JsonValue? = takeUnless { it == null || it == JsonValue.Null || (it is JsonValue.Arr && it.items.isEmpty()) }

/**
 * Both drawings on one page, after an empty drawing on that page as their common version. What only one side has (folded
 * sections) stays; a part both have differently is not decided here: null.
 */
private fun onePage(local: JsonValue.Obj, remote: JsonValue.Obj): Triple<JsonValue.Obj, JsonValue.Obj, JsonValue.Obj>? {
    val l = local.obj("ink")!!
    val r = remote.obj("ink")!!
    val here = pageOf(l) ?: return null
    val there = pageOf(r) ?: return null
    if (here != there && (placedOnPage(local) || placedOnPage(remote))) return null
    // A placed picture is moved with the page's origin, in a record of its own. The list names pictures and worksheets by
    // id only, so every entry counts. A page that only got higher or wider moves nothing.
    if ((here.originX != there.originX || here.originY != there.originY) && listOf(local, remote).any { it.array("worksheets")?.items?.isNotEmpty() == true }) return null
    val page = if (here == there) here else commonPage(here, there) ?: return null
    val mine = onPage(l, here, page) ?: return null
    val theirs = onPage(r, there, page) ?: return null
    // One id for two different strokes: which of them it means is not known.
    fun byId(ink: JsonValue.Obj) = ink.array("strokes")?.items.orEmpty().mapNotNull { stroke -> (stroke as? JsonValue.Obj)?.string("id")?.let { it to strokeForm(stroke) } }
    val known = byId(mine).toMap()
    if (byId(theirs).any { (id, stroke) -> known[id].let { it != null && it != stroke } }) return null
    val shared = JsonValue.Obj()
    for (key in r.fields.keys + l.fields.keys) {
        if (key == "strokes" || key == "updatedAt" || key == "inkHistory" || key in PAGE_SIZE || key in INK_DERIVED) continue
        val own = l.fields[key].orNone()
        val other = r.fields[key].orNone()
        shared.fields[key] = when {
            key == "id" -> other ?: own
            own == null || other == null || stable(own) == stable(other) || key in PAGE_CHOICES -> own ?: other
            else -> return null
        } ?: continue
    }
    shared.fields["sourceWidth"] = jsonNumber(page.width)
    shared.fields["sourceHeight"] = jsonNumber(page.height)
    if (page.originX > 0) shared.fields["sourceOriginX"] = jsonNumber(page.originX)
    if (page.originY > 0) shared.fields["sourceOriginY"] = jsonNumber(page.originY)
    fun side(ink: JsonValue.Obj) = shared.copyOf().also { side ->
        for ((key, value) in ink.fields) if (key == "strokes" || key == "updatedAt" || key == "inkHistory" || key in INK_DERIVED) side.fields[key] = value
    }
    return Triple(shared.copyOf().also { it.fields["strokes"] = JsonValue.Arr() }, side(mine), side(theirs))
}

/** The three payloads a first-ink merge starts from. */
internal class FirstInk(val base: JsonValue.Obj, val local: JsonValue.Obj, val remote: JsonValue.Obj)

/**
 * The payloads to merge for [remote] and [local], with a base that says "no drawing yet". Two pages of
 * different sizes become one. The merge itself refuses a box with two contents and anything else it cannot keep twice.
 */
internal fun firstInkPayloads(base: JsonValue.Obj?, remote: JsonValue.Obj, local: JsonValue.Obj): FirstInk? {
    if (hasStrokes(base)) return null
    val before = base?.copyOf() ?: JsonValue.Obj()
    val theirs = remote.copyOf()
    val ours = local.copyOf()
    before.fields.remove("ink")
    // An empty list and an absent one are the same: files that only one side has are no difference to decide.
    for (side in listOf(before, theirs, ours)) if ((side.fields["worksheets"] ?: JsonValue.Null) == JsonValue.Null) side.fields["worksheets"] = JsonValue.Arr()
    if (local.obj("ink") != null && remote.obj("ink") != null) {
        val (empty, mine, other) = onePage(local, remote) ?: return null
        before.fields["ink"] = empty
        ours.fields["ink"] = mine
        theirs.fields["ink"] = other
    } else {
        // Only one side drew; the other holds text boxes alone.
        for (side in listOf(ours, theirs)) if (side.obj("ink") == null) side.fields.remove("ink")
    }
    return FirstInk(before, ours, theirs)
}

/**
 * Both sides' first `.famd` of one note. [baseText] is the note's common text without a drawing; [mergedText] the note's
 * text when that was merged already (it holds every line of both sides then, or it is not used).
 */
internal fun mergeFirstFamd(baseText: String?, mergedText: String?, local: ByteArray, remote: ByteArray): ByteArray? = try {
    mergeFirstFamdOrThrow(baseText, mergedText, local, remote)
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

private fun mergeFirstFamdOrThrow(baseText: String?, mergedText: String?, local: ByteArray, remote: ByteArray): ByteArray? {
    val localText = strictText(local) ?: return null
    val remoteText = strictText(remote) ?: return null
    val mine = parseFamd(localText)
    val theirs = parseFamd(remoteText)
    if (mine.payload == null || theirs.payload == null) return null
    val unnamed = unnamed(mine.markdown, theirs.markdown)
    if (!unnamed && !beganInkTwice("", mine.markdown, theirs.markdown)) return null
    val swapped = withInkIdOf(mine.markdown, theirs.markdown)
    val markdown = when {
        toLf(swapped).trimEnd() == toLf(theirs.markdown).trimEnd() -> theirs.markdown
        mergedText != null && holdsEveryLine(mergedText, swapped, theirs.markdown) -> mergedText
        !unnamed && baseText != null && noteInkId(baseText) == null -> mergeFirstInkText(baseText, mine.markdown, theirs.markdown)
        else -> null
    } ?: return null
    return mergeParsedNotes(null, FamdDocument(swapped, mine.payload), theirs, markdown, listOf(localText, remoteText), firstInk = true)
}

private fun holdsEveryLine(merged: String, vararg sides: String): Boolean {
    if (noteInkId(merged) != noteInkId(sides.last())) return false
    fun lines(text: String) = toLf(text).split('\n').filter { it.isNotBlank() }.groupingBy { it }.eachCount()
    val held = lines(merged)
    return sides.all { side -> lines(side).all { (line, times) -> (held[line] ?: 0) >= times } }
}

/** The drawing of a `.famd` as its record (`.fanotes/assets/ID.json`) holds it, with the id; null without one. */
internal fun inkRecordOf(famd: ByteArray): Pair<String, ByteArray>? {
    val parsed = parseFamd(strictText(famd) ?: return null)
    val id = noteInkId(parsed.markdown) ?: return null
    val ink = parsed.payload?.obj("ink") ?: return null
    return id to inkJsonBytes(parseInkDocument(ink, ink.string("title").orEmpty(), ink.string("paperStyle") ?: DEFAULT_PAPER, ink.string("updatedAt").orEmpty()))
}
