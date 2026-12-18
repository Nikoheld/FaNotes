package ch.fasrv.fanotes.desk

/**
 * Undo and redo of the places a handwriting section edit (insert, fold, unfold, reorder, resize) gave the placed
 * pictures, the twin of [SectionTextBoxHistory]. The ink side of the edit is one [ch.fasrv.fanotes.ink.InkSession] step
 * that swaps the whole page; this history keeps, next to it, the placements the pictures had before and after, keyed by
 * the id of that step. An undo of exactly that step puts the pictures back, a redo moves them again.
 */
class SectionPictureHistory(private val limit: Int = 50) {
    private class Entry(val inkStamp: Long, val before: Map<String, SheetImagePlacement>, val after: Map<String, SheetImagePlacement>)

    private val undo = ArrayDeque<Entry>()
    private val redo = ArrayDeque<Entry>()

    var key: String? = null
        private set

    fun reset(key: String?) {
        this.key = key
        undo.clear()
        redo.clear()
    }

    /** A section edit, ink step [inkStamp], moved pictures from [before] to [after]; an edit that moved none records nothing. */
    fun record(inkStamp: Long, before: Map<String, SheetImagePlacement>, after: Map<String, SheetImagePlacement>) {
        val moved = after.keys.filter { id -> before[id]?.let { it != after[id] } == true }
        if (moved.isEmpty()) return
        redo.clear()
        undo.addLast(Entry(inkStamp, moved.associateWith { before.getValue(it) }, moved.associateWith { after.getValue(it) }))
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

    /** Drops every entry's place of a removed worksheet. */
    fun purge(worksheetId: String) {
        // Entries are immutable maps: rebuild without the id.
        fun strip(queue: ArrayDeque<Entry>) {
            val kept = queue.map { Entry(it.inkStamp, it.before - worksheetId, it.after - worksheetId) }.filter { it.before.isNotEmpty() }
            queue.clear()
            queue.addAll(kept)
        }
        strip(undo)
        strip(redo)
    }
}
