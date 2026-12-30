package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.SectionPicturesEdit
import ch.fasrv.fanotes.ink.SectionTurns
import ch.fasrv.fanotes.ink.withFolded

/**
 * Undo and redo of the places a handwriting section edit (insert, fold, unfold, reorder, resize) gave the placed
 * pictures, the twin of [SectionTextBoxHistory]. The ink side of the edit is one [ch.fasrv.fanotes.ink.InkSession] step
 * that swaps the whole page; this history keeps, next to it, the placements the pictures had before and after, keyed by
 * the id of that step. An undo of exactly that step puts the pictures back, a redo moves them again. With the session at hand
 * a picture the user has moved since keeps that move ([placeOverStep]).
 */
class SectionPictureHistory(private val limit: Int = 50) {
    private class Entry(val inkStamp: Long, val before: Map<String, SheetImagePlacement>, val after: Map<String, SheetImagePlacement>, val step: Step? = null)
    /** The pictures on both sides; undo and redo renew them, as the ink session does with the page. */
    private class Step(var before: PictureSide, var after: PictureSide, val turns: SectionTurns)

    /** What the last step, undo or redo left: it knows the homes of those shown elsewhere. */
    private var last: PictureSide? = null
    private val undo = ArrayDeque<Entry>()
    private val redo = ArrayDeque<Entry>()

    var key: String? = null
        private set

    fun reset(key: String?) {
        this.key = key
        undo.clear()
        redo.clear()
        last = null
    }

    /** A section edit, ink step [inkStamp], moved pictures from [before] to [after]; an edit that moved none records nothing. */
    fun record(inkStamp: Long, before: Map<String, SheetImagePlacement>, after: Map<String, SheetImagePlacement>) {
        val moved = after.keys.filter { id -> before[id]?.let { it != after[id] } == true }
        if (moved.isEmpty()) return
        add(Entry(inkStamp, moved.associateWith { before.getValue(it) }, moved.associateWith { after.getValue(it) }))
    }

    /** The section edit [edit] is the newest step of [session]; [sheets] are the pictures before it. Recorded also when none moved. */
    fun record(session: InkSession, sheets: List<PlacedSheet>, edit: SectionPicturesEdit) {
        val page = session.pageBehind ?: return
        val before = sheets.associate { it.id to it.placement }
        val changes = sectionPictureChanges(sheets, edit.moves)
        val now = PictureSide.of(edit.document, before + changes)
        add(Entry(session.undoStamp, before.filterKeys { it in changes }, changes, Step(PictureSide.of(page, before, last), now, edit.turns)))
        last = now
    }

    private fun add(entry: Entry) {
        redo.clear()
        undo.addLast(entry)
        if (undo.size > limit) undo.removeFirst()
    }

    /** Call right before the ink undo with the session's undo stamp then: the placements to restore, or null. */
    fun undo(inkStamp: Long): Map<String, SheetImagePlacement>? {
        val entry = undo.lastOrNull()?.takeIf { it.inkStamp == inkStamp } ?: return null
        undo.removeLast()
        redo.addLast(entry)
        return entry.before
    }

    /** Call right after an ink redo with the session's undo stamp then: the placements to apply again, or null. */
    fun redo(inkStamp: Long): Map<String, SheetImagePlacement>? {
        val entry = redo.lastOrNull()?.takeIf { it.inkStamp == inkStamp } ?: return null
        redo.removeLast()
        undo.addLast(entry)
        return entry.after
    }

    /**
     * Call right after the ink undo of the step [inkStamp] with the pictures [sheets]: their places by the rule of [placeOverStep],
     * or null when the step is no section edit. What is folded away on the page of [session] is set right along with it.
     */
    fun undo(inkStamp: Long, session: InkSession, sheets: List<PlacedSheet>): Map<String, SheetImagePlacement>? {
        val step = undo.lastOrNull()?.takeIf { it.inkStamp == inkStamp }?.step
        val places = undo(inkStamp) ?: return null
        val left = session.pageAhead
        return if (step == null || left == null) places else over(step, back = true, left, session, sheets)
    }

    /** The same right after an ink redo. */
    fun redo(inkStamp: Long, session: InkSession, sheets: List<PlacedSheet>): Map<String, SheetImagePlacement>? {
        val step = redo.lastOrNull()?.takeIf { it.inkStamp == inkStamp }?.step
        val places = redo(inkStamp) ?: return null
        val left = session.pageBehind
        return if (step == null || left == null) places else over(step, back = false, left, session, sheets)
    }

    private fun over(step: Step, back: Boolean, left: InkDocument, session: InkSession, sheets: List<PlacedSheet>): Map<String, SheetImagePlacement> {
        val to = session.document
        val now = PictureSide.of(left, sheets.associate { it.id to it.placement }, last)
        val next = picturesOverStep(sheets, now, if (back) step.after else step.before, if (back) step.before else step.after, step.turns, back, to)
        step.before = if (back) next.side else now
        step.after = if (back) now else next.side
        last = next.side
        session.updateDocument(withFolded(to, emptyMap(), next.folds))
        return next.side.places.filter { (id, place) -> now.places[id] != place }
    }

    /** Drops every entry's place of a removed worksheet. */
    fun purge(worksheetId: String) {
        // Entries are immutable maps: rebuild without the id.
        fun strip(queue: ArrayDeque<Entry>) {
            val kept = queue.map { Entry(it.inkStamp, it.before - worksheetId, it.after - worksheetId, it.step) }.filter { it.before.isNotEmpty() || it.step != null }
            queue.clear()
            queue.addAll(kept)
        }
        strip(undo)
        strip(redo)
    }
}
