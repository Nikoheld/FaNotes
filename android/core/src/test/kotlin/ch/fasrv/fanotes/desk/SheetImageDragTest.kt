package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SheetImageDragTest {
    private val frame = WorksheetPlacement("a", 100.0, -1.0, 200.0, 300.0, 150.0)

    @Test
    fun cornerHandleBeatsBody() {
        assertEquals(SheetImageGrab.CORNER, hitSheetImage(frame, 398.0, 348.0, 20.0))
        assertEquals(SheetImageGrab.BODY, hitSheetImage(frame, 200.0, 250.0, 20.0))
        assertEquals(SheetImageGrab.NONE, hitSheetImage(frame, 50.0, 250.0, 20.0))
    }

    @Test
    fun onlyFloatingPicturesAreGrabbed() {
        val other = WorksheetPlacement("b", 0.0, 0.0, 0.0, 1000.0, 1000.0)
        assertNull(sheetImageAt(listOf(other), setOf("a"), 10.0, 10.0))
        assertEquals("a", sheetImageAt(listOf(other, frame), setOf("a"), 200.0, 250.0)?.id)
    }

    @Test
    fun bodyDragMovesAndClamps() {
        val start = SheetImagePlacement(0.2, 0.5, 0.4)
        val moved = draggedSheetPlacement(start, SheetImageGrab.BODY, 100.0, -50.0, 1000.0, 0.5)
        assertEquals(0.3, moved.x, 1e-9)
        assertEquals(0.45, moved.y, 1e-9)
        assertEquals(0.4, moved.width, 1e-9)
        val edge = draggedSheetPlacement(start, SheetImageGrab.BODY, 5000.0, -5000.0, 1000.0, 0.5)
        assertEquals(0.6, edge.x, 1e-9)
        assertEquals(0.0, edge.y, 1e-9)
    }

    @Test
    fun cornerDragResizesKeepingTopLeft() {
        val start = SheetImagePlacement(0.2, 0.5, 0.4)
        val grown = draggedSheetPlacement(start, SheetImageGrab.CORNER, 100.0, 0.0, 1000.0, 1.0)
        assertEquals(0.5, grown.width, 1e-9)
        assertEquals(0.2, grown.x, 1e-9)
        assertEquals(0.5, grown.y, 1e-9)
        val tiny = draggedSheetPlacement(start, SheetImageGrab.CORNER, -900.0, 0.0, 1000.0, 1.0)
        assertEquals(SHEET_IMAGE_MIN_WIDTH, tiny.width, 1e-9)
        // A vertical pull counts through the aspect: height 0.5 * 0.4 -> +0.1 height is +0.2 width at aspect 0.5.
        val vertical = draggedSheetPlacement(start, SheetImageGrab.CORNER, 0.0, 100.0, 1000.0, 0.5)
        assertEquals(0.6, vertical.width, 1e-9)
    }

    @Test
    fun tapDoesNotCount() {
        val a = SheetImagePlacement(0.2, 0.5, 0.4)
        assertFalse(sheetPlacementChanged(a, a.copy(x = 0.2005)))
        assertTrue(sheetPlacementChanged(a, a.copy(y = 0.6)))
    }
}
