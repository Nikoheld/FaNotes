package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.json.deepCopy
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** QA A-5 and A-6: a selection drag and the section and transcript edits keep the undo history usable. */
class InkHistoryKeptTest {
    private fun p(x: Double, y: Double) = StrokePoint(x, y, 0.0, 0.5, 0.0, 0.0, "pen")

    private fun write(session: InkSession, y: Double, at: Long) {
        session.beginStroke()
        session.addSample(p(0.30, y))
        session.addSample(p(0.40, y))
        session.addSample(p(0.50, y))
        session.endStroke(StrokeStyle(), isoNow(at))
    }

    @Test
    fun aSelectionDragIsOneUndoStep() {
        val session = InkSession(newInkDocument("Page", "dots", isoNow(0)))
        write(session, 0.20, 1)
        write(session, 0.40, 2)
        val before = session.document.strokes.map { s -> s.points.map { it.x to it.y } }
        session.selectIndices(setOf(0, 1))
        session.beginMove()
        repeat(200) { session.moveSelection(0.0005, 0.0005, isoNow(3)) }
        session.endMove()
        assertEquals(3, session.undoDepth)
        assertTrue(session.undo())
        assertEquals(before, session.document.strokes.map { s -> s.points.map { it.x to it.y } })
        // The two strokes are still undoable after the drag.
        assertTrue(session.undo())
        assertTrue(session.undo())
        assertEquals(0, session.document.strokes.size)
    }

    @Test
    fun aMoveOutsideADragIsAStepOfItsOwn() {
        val session = InkSession(newInkDocument("Page", "dots", isoNow(0)))
        write(session, 0.20, 1)
        session.selectIndices(setOf(0))
        session.moveSelection(0.01, 0.0, isoNow(2))
        session.moveSelection(0.01, 0.0, isoNow(3))
        assertEquals(3, session.undoDepth)
    }

    @Test
    fun foldingASectionKeepsTheEarlierHistory() {
        val session = InkSession(newInkDocument("Page", "dots", isoNow(0)))
        write(session, 0.10, 1)
        write(session, 0.50, 2)
        val withSection = insertSection(session.document, 0.30)
        session.updateDocument(withSection)
        val id = sectionsOf(session.document).single().id
        session.updateDocument(toggleSection(session.document, id))
        assertTrue(session.canUndo)
        // Unfold, remove the section, then both strokes: every step is still there.
        assertTrue(session.undo())
        assertEquals(withSection.strokes, session.document.strokes)
        assertTrue(session.undo())
        assertEquals(0, sectionsOf(session.document).size)
        assertEquals(2, session.document.strokes.size)
        assertTrue(session.undo())
        assertTrue(session.undo())
        assertEquals(0, session.document.strokes.size)
        // And all the way back.
        repeat(4) { assertTrue(session.redo()) }
        assertEquals(1, sectionsOf(session.document).size)
        assertTrue(sectionsOf(session.document).single().collapsed)
    }

    @Test
    fun aTranscriptCorrectionIsNoUndoStepAndKeepsTheHistory() {
        val session = InkSession(newInkDocument("Page", "dots", isoNow(0)))
        write(session, 0.10, 1)
        val extras = session.document.extras.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj
        extras.put("searchTranscript", ch.fasrv.fanotes.json.jsonString("Haus"))
        session.updateDocument(session.document.copy(extras = extras))
        assertEquals(1, session.undoDepth)
        assertTrue(session.undo())
        assertEquals(0, session.document.strokes.size)
        assertEquals("Haus", session.document.extras.string("searchTranscript"))
    }
}
