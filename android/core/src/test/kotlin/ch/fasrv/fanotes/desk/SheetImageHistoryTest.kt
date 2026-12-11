package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SheetImageHistoryTest {
    private val a = SheetImagePlacement(0.1, 0.1, 0.5)
    private val b = SheetImagePlacement(0.3, 0.2, 0.5)
    private val c = SheetImagePlacement(0.3, 0.2, 0.7)

    @Test
    fun undoRedoRoundTrip() {
        val history = SheetImageHistory()
        history.record(SheetImageHistory.Step("w", a, b), inkStamp = 4)
        history.record(SheetImageHistory.Step("w", b, c), inkStamp = 4)
        assertTrue(history.canUndo(4))
        assertEquals(b, history.undo(inkChanges = 4)?.before)
        assertTrue(history.canRedo(4, 4))
        assertEquals(c, history.redo()?.after)
        assertEquals(c, history.undo(4)?.after)
        assertEquals(a, history.undo(4)?.before)
        assertNull(history.undo(4))
    }

    @Test
    fun aRemovedSheetLeavesNoDeadUndoStep() {
        val history = SheetImageHistory()
        history.record(SheetImageHistory.Step("gone", a, b), inkStamp = 4)
        history.record(SheetImageHistory.Step("kept", a, c), inkStamp = 4)
        history.purge("gone")
        assertEquals("kept", history.undo(4)?.worksheetId)
        assertNull(history.undo(4))
    }

    @Test
    fun inkChangeBlocksUndoAndRedo() {
        val history = SheetImageHistory()
        history.record(SheetImageHistory.Step("w", a, b), inkStamp = 4)
        assertFalse(history.canUndo(5))
        history.undo(4)
        assertFalse(history.canRedo(4, 5))
    }

    @Test
    fun newChangeClearsRedoAndNoopsAreIgnored() {
        val history = SheetImageHistory()
        history.record(SheetImageHistory.Step("w", a, a), 1)
        assertFalse(history.canUndo(1))
        history.record(SheetImageHistory.Step("w", a, b), 1)
        history.undo(1)
        history.record(SheetImageHistory.Step("w", a, c), 1)
        assertFalse(history.canRedo(1, 1))
    }

    @Test
    fun limitDropsOldest() {
        val history = SheetImageHistory(limit = 2)
        history.record(SheetImageHistory.Step("w", a, b), 1)
        history.record(SheetImageHistory.Step("w", b, c), 1)
        history.record(SheetImageHistory.Step("w", c, a), 1)
        history.undo(1); history.undo(1)
        assertNull(history.undo(1))
    }

    @Test
    fun aSectionMoveShiftsUndoAndRedoStepsOfThatPictureOnly() {
        val history = SheetImageHistory()
        history.record(SheetImageHistory.Step("w", a, b), 1)
        history.record(SheetImageHistory.Step("other", a, b), 1)
        history.shift("w", -0.05)
        val other = history.undo(1)!!
        assertEquals(a, other.before)
        val shifted = history.undo(1)!!
        assertEquals(0.05, shifted.before.y, 1e-9)
        assertEquals(0.15, shifted.after.y, 1e-9)
        assertEquals(a.x, shifted.before.x, 1e-9)
        // Redo steps move too; a shift past the top clamps at 0 like any placement.
        history.shift("w", -1.0)
        assertEquals(0.0, history.redo()!!.after.y, 1e-9)
    }

    @Test
    fun aFoldedPicturesStepsArePurgedSoUndoCannotWriteAStalePlace() {
        val history = SheetImageHistory()
        history.record(SheetImageHistory.Step("w", a, b), 1)
        history.purge("w")
        assertFalse(history.canUndo(1))
    }
}
