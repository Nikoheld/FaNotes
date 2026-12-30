package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.SectionPicturesEdit
import ch.fasrv.fanotes.ink.SectionTurns
import ch.fasrv.fanotes.ink.withFolded

/**
 * Undo and redo of the places a handwriting section edit (insert, fold, unfold) gave the text boxes. The ink side of
 * the edit is one [ch.fasrv.fanotes.ink.InkSession] step that swaps the whole page; this history keeps, next to it, the
 * places the boxes had before and after, keyed by the id of that step ([ch.fasrv.fanotes.ink.InkSession.undoStamp]).
 * An undo of exactly that step puts the boxes back, a redo moves them again. Only the place is restored, by id, onto the
 * boxes as they are then: text typed since stays, a box deleted since stays deleted. With the session at hand a box the user
 * has moved since keeps that move ([placeOverStep]); without it, it gets the place of the step.
 */
class SectionTextBoxHistory(private val limit: Int = 50) {
    /** y and its basis; [x] and [width] only when they change, too. */
    data class Place(val y: Double, val aspect: Double?, val x: Double? = null, val width: Double? = null)

    private class Entry(val inkStamp: Long, val before: Map<String, Place>, val after: Map<String, Place>, val step: Step? = null)
    /** The boxes on both sides; undo and redo renew them, as the ink session does with the page. */
    private class Step(var before: BoxSide, var after: BoxSide, val turns: SectionTurns)

    /** What the last step, undo or redo left: it knows the homes of those shown elsewhere. */
    private var last: BoxSide? = null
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

    /**
     * A section edit, ink step [inkStamp] (the session's undo stamp right after it), moved boxes from [before] to
     * [after]. Boxes whose place did not change are not kept; an edit that moved none records nothing.
     */
    fun record(inkStamp: Long, before: List<NoteTextField>, after: List<NoteTextField>) {
        val moved = moved(inkStamp, before, after, null)
        if (moved.before.isEmpty()) return
        add(moved)
    }

    /**
     * The section edit [edit] is the newest step of [session]; [fields] are the boxes before it. Every edit is recorded, also one
     * that moved no box: the user can still drag one out of the section it opened.
     */
    fun record(session: InkSession, fields: List<NoteTextField>, edit: SectionPicturesEdit) {
        val before = BoxSide.of(session.pageBehind ?: return, fields, last)
        val after = noteTextFieldsAfterSectionMoves(fields, edit.textBoxMoves, edit.document.sourceWidth, edit.document.sourceHeight)
        val now = BoxSide.of(edit.document, after)
        add(moved(session.undoStamp, fields, after, Step(before, now, edit.turns)))
        last = now
    }

    private fun moved(inkStamp: Long, before: List<NoteTextField>, after: List<NoteTextField>, step: Step?): Entry {
        val was = before.associate { it.id to Place(it.y, it.aspect) }
        val now = after.mapNotNull { field -> was[field.id]?.let { old -> Place(field.y, field.aspect).takeIf { it != old }?.let { field.id to (old to it) } } }
        return Entry(inkStamp, now.associate { it.first to it.second.first }, now.associate { it.first to it.second.second }, step)
    }

    private fun add(entry: Entry) {
        redo.clear()
        undo.addLast(entry)
        if (undo.size > limit) undo.removeFirst()
    }

    /**
     * Call right before the ink undo, with the session's undo stamp then. Returns the places to restore when the step
     * about to be undone is a recorded section edit, else null (and nothing changes).
     */
    fun undo(inkStamp: Long): Map<String, Place>? {
        val entry = undo.lastOrNull()?.takeIf { it.inkStamp == inkStamp } ?: return null
        undo.removeLast()
        redo.addLast(entry)
        return entry.before
    }

    /**
     * Call right after the ink undo of the step [inkStamp] with the boxes [fields]: the places by the rule of [placeOverStep], or
     * null when the step is no section edit. What is folded away on the page of [session] is set right along with it.
     */
    fun undo(inkStamp: Long, session: InkSession, fields: List<NoteTextField>): Map<String, Place>? {
        val step = undo.lastOrNull()?.takeIf { it.inkStamp == inkStamp }?.step
        val places = undo(inkStamp) ?: return null
        val left = session.pageAhead
        return if (step == null || left == null) places else over(step, back = true, left, session, fields)
    }

    /** The same right after an ink redo. */
    fun redo(inkStamp: Long, session: InkSession, fields: List<NoteTextField>): Map<String, Place>? {
        val step = redo.lastOrNull()?.takeIf { it.inkStamp == inkStamp }?.step
        val places = redo(inkStamp) ?: return null
        val left = session.pageBehind
        return if (step == null || left == null) places else over(step, back = false, left, session, fields)
    }

    private fun over(step: Step, back: Boolean, left: InkDocument, session: InkSession, fields: List<NoteTextField>): Map<String, Place> {
        val to = session.document
        val now = BoxSide.of(left, fields, last)
        val next = boxesOverStep(fields, now, if (back) step.after else step.before, if (back) step.before else step.after, step.turns, back, to)
        step.before = if (back) next.side else now
        step.after = if (back) now else next.side
        last = next.side
        session.updateDocument(withFolded(to, next.folds, emptyMap()))
        return next.fields.associate { it.id to Place(it.y, it.aspect, it.x, it.width) }
    }

    /**
     * Call right after an ink redo, with the session's undo stamp then (the id of the step that came back). Returns the
     * places to apply again when that step is a recorded section edit, else null.
     */
    fun redo(inkStamp: Long): Map<String, Place>? {
        val entry = redo.lastOrNull()?.takeIf { it.inkStamp == inkStamp } ?: return null
        redo.removeLast()
        undo.addLast(entry)
        return entry.after
    }
}

/**
 * [fields] with the [places] of an undo or redo taken over by id: y and its basis together, x and width if given, nothing
 * else. The same list when nothing changes.
 */
fun noteTextFieldsWithPlaces(fields: List<NoteTextField>, places: Map<String, SectionTextBoxHistory.Place>): List<NoteTextField> {
    var changed = false
    val next = fields.map { field ->
        val place = places[field.id] ?: return@map field
        val next = field.copy(x = place.x ?: field.x, y = place.y, width = place.width ?: field.width, aspect = place.aspect)
        if (next == field) return@map field
        changed = true
        next
    }
    return if (changed) next else fields
}
