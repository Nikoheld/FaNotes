package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class SectionPictureHistoryTest {
    private val a = SheetImagePlacement(0.1, 0.5, 0.4)
    private val b = SheetImagePlacement(0.1, 0.9, 0.4)

    @Test
    fun undoOfTheSectionEditPutsThePictureBackAndRedoMovesItAgain() {
        val history = SectionPictureHistory()
        history.record(7, mapOf("w" to a), mapOf("w" to b))
        assertNull(history.undo(6))
        assertEquals(mapOf("w" to a), history.undo(7))
        assertNull(history.undo(7))
        assertNull(history.redo(6))
        assertEquals(mapOf("w" to b), history.redo(7))
    }

    @Test
    fun anEditThatMovedNoPictureRecordsNothing() {
        val history = SectionPictureHistory()
        history.record(7, mapOf("w" to a), mapOf("w" to a))
        assertNull(history.undo(7))
    }

    @Test
    fun aRemovedSheetLeavesNothingToRestore() {
        val history = SectionPictureHistory()
        history.record(7, mapOf("w" to a, "x" to a), mapOf("w" to b, "x" to b))
        history.purge("w")
        assertEquals(mapOf("x" to a), history.undo(7))
    }
}
