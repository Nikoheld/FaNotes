package ch.fasrv.fanotes.ink

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class StrokeIdentitySelectionTest {
    private fun line(y: Double) = listOf(StrokePoint(0.2, y, 0.0, 0.6, 0.0, 0.0, "pen"), StrokePoint(0.4, y, 10.0, 0.6, 0.0, 0.0, "pen"))

    private fun page(): InkSession {
        val session = InkSession(newInkDocument("Page", "dots", "2026-12-09T00:00:00Z"))
        for (y in listOf(0.1, 0.2, 0.3, 0.4)) session.commitShape(line(y), StrokeStyle(), "2026-12-09T00:00:00Z")
        return session
    }

    @Test
    fun capturedStrokesAreFoundAgainAfterAnEarlierStrokeWasDeleted() {
        val session = page()
        val captured = listOf(session.document.strokes[2], session.document.strokes[3])
        // The writer deletes the first stroke while the conversion card is open: the captured strokes are now 1 and 2.
        session.selectIndices(setOf(0))
        session.deleteSelection("2026-12-09T00:00:01Z")
        session.selectStrokes(captured)
        assertEquals(setOf(1, 2), session.selection)
        session.deleteSelection("2026-12-09T00:00:02Z")
        assertEquals(1, session.document.strokes.size)
    }

    @Test
    fun aStrokeThatIsGoneIsNotSelected() {
        val session = page()
        val gone = session.document.strokes[3]
        session.selectIndices(setOf(3))
        session.deleteSelection("2026-12-09T00:00:01Z")
        session.selectStrokes(listOf(gone))
        assertTrue(session.selection.isEmpty())
    }
}
