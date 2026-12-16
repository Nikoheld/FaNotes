package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.PlacedSheet
import ch.fasrv.fanotes.desk.sectionPictureSpans
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.SectionPicturesEdit
import ch.fasrv.fanotes.ink.insertSectionWithPictures
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.toggleSectionWithPictures
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString

/**
 * One section edit: the new [document], the new top edge (paper widths) of every picture whose place the edit decided
 * ([moves]) and the pictures a folded body now holds ([hidden]); see [SectionPicturesEdit].
 */
class SectionEdit(val document: InkDocument, val moves: Map<String, Double> = emptyMap(), val hidden: Set<String> = emptySet()) {
    /** An edit that changes only the document's extras (a title, the edges): no ink and no picture moves. */
    val extrasOnly: Boolean get() = moves.isEmpty() && hidden.isEmpty()
}

/**
 * The ONE place where a section changes a document. Everything here is a thin function over the shared section maths;
 * the editor never edits sections any other way. A function returns null when the edit is not possible (not available
 * yet, blocked, or it would not change anything) and the document stays as it is.
 *
 * Phase 1: insert and toggle call core; title and edges write only the stored `extras.sections` entry (nothing in the
 * ink moves). The rest are stubs that return null, each naming the desktop function (fanotes/src/lib/inkSections.ts)
 * that will replace it.
 */
object SectionOps {
    private val CARRIED = listOf("title", "parentId", "left", "width")

    private fun SectionPicturesEdit.edit(before: InkDocument) = SectionEdit(keepFields(before, document), moves, hidden)

    /** A header at normalized sheet y [y]; null where a title already is. Placed [pictures] move like ink. */
    fun insert(document: InkDocument, y: Double, pictures: List<PlacedSheet>): SectionEdit? {
        val edit = insertSectionWithPictures(document, y, sectionPictureSpans(pictures))
        if (sectionsOf(edit.document).size == sectionsOf(document).size) return null
        return edit.edit(document)
    }

    /** True when a tap at normalized y [y] lands on an existing header (an insert there is blocked, not "unavailable"). */
    fun insertBlocked(document: InkDocument, y: Double): Boolean = sectionsOf(document).any { y >= it.top && y < it.bodyTop }

    /** Folds or unfolds [id]. */
    fun toggle(document: InkDocument, id: String, pictures: List<PlacedSheet>): SectionEdit? {
        // CORE: core's fold keeps no subsections: a fold with subsections in the body, or an unfold of a body that holds
        // parked subsections (desktop `hidden.sections`), would lose them. Refuse until core handles them.
        if (hasSubsections(document, id) || hasParkedSubsections(document, id)) return null
        if (sectionsOf(document).none { it.id == id }) return null
        return toggleSectionWithPictures(document, id, sectionPictureSpans(pictures)).edit(document)
    }

    /** The typed title of [id] (empty clears it). Only the stored entry changes. */
    // CORE: replace with setSectionTitle (title kept on the core section) when core has it.
    fun setTitle(document: InkDocument, id: String, title: String): SectionEdit? {
        val clean = readSectionTitle(title)
        return editEntries(document) { entries ->
            val entry = entries.firstOrNull { it.string("id") == id } ?: return@editEntries false
            if (readSectionTitle(entry.string("title")) == clean && (clean.isNotEmpty() || entry["title"] == null)) return@editEntries false
            if (clean.isEmpty()) entry.put("title", null) else entry.put("title", jsonString(clean))
            true
        }
    }

    /**
     * The edges of [id] ([span] is right minus left): desktop copies one left and one right edge onto every section, including the ones parked in
     * a folded body, and writes `left` only when above 0 and `width` (the right edge) only when below 1. No stroke moves.
     */
    // CORE: replace with applySharedSectionEdges when core has it.
    fun setEdges(document: InkDocument, id: String, left: Double, span: Double): SectionEdit? {
        if (!left.isFinite() || !span.isFinite()) return null
        // The file stores the right edge under `width` (see SectionBand.width): the span becomes right = left + span.
        val w = clampSectionWidth(left + span)
        val l = clampSectionLeft(left, w)
        return editEntries(document) { entries ->
            if (entries.none { it.string("id") == id }) return@editEntries false
            var changed = false
            fun write(entry: JsonValue.Obj) {
                val oldLeft = entry.double("left") ?: 0.0
                val oldWidth = entry.double("width") ?: 1.0
                if (oldLeft != l || oldWidth != w) changed = true
                if (l > 0.0) entry.put("left", jsonNumber(l)) else entry.put("left", null)
                if (w != 1.0) entry.put("width", jsonNumber(w)) else entry.put("width", null)
                entry.obj("hidden")?.array("sections")?.items?.forEach { (it as? JsonValue.Obj)?.let(::write) }
            }
            entries.forEach(::write)
            changed
        }
    }

    /** A subsection at normalized y [y] inside the body of an expanded top-level section. */
    // CORE: desktop insertSubsectionAt / planInsertSection with a parentId (SUBSECTION_HEADER_PX, SUBSECTION_MIN_BODY_PX).
    @Suppress("UNUSED_PARAMETER")
    fun insertSubsection(document: InkDocument, y: Double, pictures: List<PlacedSheet>): SectionEdit? = null

    /** The body of [id] ends at sheet px [bodyEndPx]: the next header and everything below move, the ink above stays. */
    // CORE: planBodyResize + applyBodyResize (minBodyHeightPx keeps the body above its lowest ink).
    @Suppress("UNUSED_PARAMETER")
    fun resizeBody(document: InkDocument, id: String, bodyEndPx: Double, pictures: List<PlacedSheet>): SectionEdit? = null

    /** Merges the picked sections into the topmost; the ink stays where it is. */
    // CORE: planMergeSections + sectionsAfterMerge (open a folded band before dropping it so its hidden ink is kept).
    @Suppress("UNUSED_PARAMETER")
    fun merge(document: InkDocument, ids: List<String>, pictures: List<PlacedSheet>): SectionEdit? = null

    /** Moves section [id] (with its body) so its header lands at sheet px [dropYPx]; raises it when dragged up. */
    // CORE: planSectionDrag + reorderSection + planSectionRaise (sectionRaiseLimit, sectionDropIndex).
    @Suppress("UNUSED_PARAMETER")
    fun drag(document: InkDocument, id: String, dropYPx: Double, pictures: List<PlacedSheet>): SectionEdit? = null

    /** Dissolves [id] ("Abschnitt auflösen"): the header goes, the ink stays on the page. */
    // CORE: removeSection (a folded body is opened first so its hidden ink returns to the page).
    @Suppress("UNUSED_PARAMETER")
    fun remove(document: InkDocument, id: String, pictures: List<PlacedSheet>): SectionEdit? = null

    /** After the pen wrote [stroke]: a body that was written past its end grows by what is missing. */
    // CORE: planBodyRoom + growBodyRoom (SECTION_BODY_MARGIN_PX before the next header).
    @Suppress("UNUSED_PARAMETER")
    fun bodyRoom(document: InkDocument, stroke: InkStroke, pictures: List<PlacedSheet>): SectionEdit? = null

    // ---- guards ----------------------------------------------------------------------------------------------------

    private fun entriesOf(document: InkDocument): List<JsonValue.Obj> =
        (document.extras["sections"] as? JsonValue.Arr)?.items.orEmpty().filterIsInstance<JsonValue.Obj>()

    private fun hasSubsections(document: InkDocument, id: String) = entriesOf(document).any { it.string("parentId") == id }

    private fun hasParkedSubsections(document: InkDocument, id: String): Boolean {
        val entry = entriesOf(document).firstOrNull { it.string("id") == id } ?: return false
        return entry.obj("hidden")?.array("sections")?.items?.isNotEmpty() == true
    }

    /**
     * Core writes a section back from its own fields, which do not yet include the title, edges and parent: copies
     * them from [before] onto the entry with the same id so a fold or an insert never drops them.
     */
    // CORE: drop when core's InkSection carries title, left, width and parentId.
    private fun keepFields(before: InkDocument, after: InkDocument): InkDocument {
        val old = entriesOf(before)
        if (after.extras["sections"] !is JsonValue.Arr) return after
        if (old.isEmpty()) return after
        val extras = after.extras.deepCopy() as JsonValue.Obj
        val items = (extras["sections"] as JsonValue.Arr).items
        var changed = false
        for (item in items) {
            val entry = item as? JsonValue.Obj ?: continue
            val source = old.firstOrNull { it.string("id") == entry.string("id") } ?: continue
            for (key in CARRIED) if (entry[key] == null && source[key] != null) { entry.put(key, source[key]!!.deepCopy()); changed = true }
        }
        return if (changed) after.copy(extras = extras) else after
    }

    /** Runs [change] on a copy of the stored entries; null when it reports no change. Everything else in extras stays. */
    private fun editEntries(document: InkDocument, change: (List<JsonValue.Obj>) -> Boolean): SectionEdit? {
        if (document.extras["sections"] !is JsonValue.Arr) return null
        val extras = document.extras.deepCopy() as JsonValue.Obj
        val entries = (extras["sections"] as JsonValue.Arr).items.filterIsInstance<JsonValue.Obj>()
        if (!change(entries)) return null
        return SectionEdit(document.copy(extras = extras))
    }
}
