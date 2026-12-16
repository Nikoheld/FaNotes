package ch.fasrv.fanotes.desk

/**
 * Undo and redo of the places a handwriting section edit (insert, fold, unfold) gave the text boxes. The ink side of
 * the edit is one [ch.fasrv.fanotes.ink.InkSession] step that swaps the whole page; this history keeps, next to it, the
 * places the boxes had before and after, keyed by the id of that step ([ch.fasrv.fanotes.ink.InkSession.undoStamp]).
 * An undo of exactly that step puts the boxes back, a redo moves them again. Only the place (y with its basis) is
 * restored, by id, onto the boxes as they are then: text typed since stays, a box deleted since stays deleted.
 */
class SectionTextBoxHistory(private val limit: Int = 50) {
    data class Place(val y: Double, val aspect: Double?)

    private class Entry(val inkStamp: Long, val before: Map<String, Place>, val after: Map<String, Place>)

    private val undo = ArrayDeque<Entry>()
    private val redo = ArrayDeque<Entry>()

    var key: String? = null
        private set

    fun reset(key: String?) {
        this.key = key
        undo.clear()
        redo.clear()
    }

    /**
     * A section edit, ink step [inkStamp] (the session's undo stamp right after it), moved boxes from [before] to
     * [after]. Boxes whose place did not change are not kept; an edit that moved none records nothing.
     */
    fun record(inkStamp: Long, before: List<NoteTextField>, after: List<NoteTextField>) {
        val was = before.associate { it.id to Place(it.y, it.aspect) }
        val now = after.mapNotNull { field -> was[field.id]?.let { old -> Place(field.y, field.aspect).takeIf { it != old }?.let { field.id to (old to it) } } }
        if (now.isEmpty()) return
        redo.clear()
        undo.addLast(Entry(inkStamp, now.associate { it.first to it.second.first }, now.associate { it.first to it.second.second }))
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
 * [fields] with the [places] of an undo or redo taken over by id: y and its basis together, nothing else. The same
 * list when nothing changes.
 */
fun noteTextFieldsWithPlaces(fields: List<NoteTextField>, places: Map<String, SectionTextBoxHistory.Place>): List<NoteTextField> {
    var changed = false
    val next = fields.map { field ->
        val place = places[field.id] ?: return@map field
        if (place.y == field.y && place.aspect == field.aspect) return@map field
        changed = true
        field.copy(y = place.y, aspect = place.aspect)
    }
    return if (changed) next else fields
}
