package ch.fasrv.fanotes.desk

/**
 * Undo and redo for moving or resizing placed worksheet pictures. It interleaves with the ink history by the
 * ink history's newest entry, exactly like [PdfMarkHistory]: a picture change recorded while that entry was X is
 * undone before X. Entries store the worksheet id and both placements.
 */
class SheetImageHistory(private val limit: Int = 50) {
    data class Step(val worksheetId: String, val before: SheetImagePlacement, val after: SheetImagePlacement)

    private class Entry(val step: Step, val inkStamp: Long, var inkChanges: Long = 0)

    private val undo = ArrayDeque<Entry>()
    private val redo = ArrayDeque<Entry>()

    var key: String? = null
        private set

    fun reset(key: String?) {
        this.key = key
        undo.clear()
        redo.clear()
    }

    fun record(step: Step, inkStamp: Long) {
        if (step.before == step.after) return
        redo.clear()
        undo.addLast(Entry(step, inkStamp))
        if (undo.size > limit) undo.removeFirst()
    }

    /** Drops every entry of a worksheet that was removed: its undo would do nothing and use up a press (A-66). */
    fun purge(worksheetId: String) {
        undo.removeAll { it.step.worksheetId == worksheetId }
        redo.removeAll { it.step.worksheetId == worksheetId }
    }

    fun canUndo(inkStamp: Long): Boolean = undo.lastOrNull()?.inkStamp == inkStamp

    fun canRedo(inkStamp: Long, inkChanges: Long): Boolean =
        redo.lastOrNull()?.let { it.inkStamp == inkStamp && it.inkChanges == inkChanges } == true

    /** The step to revert (apply [Step.before]), or null. */
    fun undo(inkChanges: Long): Step? {
        val entry = undo.removeLastOrNull() ?: return null
        entry.inkChanges = inkChanges
        redo.addLast(entry)
        return entry.step
    }

    /** The step to re-apply (apply [Step.after]), or null. */
    fun redo(): Step? {
        val entry = redo.removeLastOrNull() ?: return null
        undo.addLast(entry)
        return entry.step
    }
}
