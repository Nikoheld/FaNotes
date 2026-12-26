package ch.fasrv.fanotes.ink

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** An eraser gesture that was a palm: what it took comes back, and nobody else's work goes. */
class CancelEraseTest {
    private val now = "2026-12-26T10:00:00.000Z"
    private val session = InkSession(newInkDocument("T", "plain", now))

    private fun line(y: Double) = InkStroke((0..20).map { StrokePoint(0.2 + it * 0.02, y, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 3.0, true, "#112233")
    private fun write(y: Double) { session.beginStroke(); line(y).points.forEach { session.addSample(it) }; session.endStroke(StrokeStyle(), now) }
    /** Something else puts a stroke on the page: another device, a friend, an insert. */
    private fun foreign(y: Double) = line(y).also { session.updateDocument(session.document.copy(strokes = session.document.strokes + it)) }
    private fun rub(x: Double, y: Double) = session.eraseSamples(listOf(StrokePoint(x, y, 0.0, 0.5, 0.0, 0.0, "touch")), 12.0, now)
    private val page get() = session.document.strokes

    @Test fun nothingRubbedOutTakesNobodysWorkBack() {
        write(0.2)
        val own = page.single()
        session.beginErase()
        assertFalse(rub(0.5, 0.8))
        val other = foreign(0.6)
        assertFalse(session.cancelErase(now))
        assertEquals(listOf(own, other), page)
        assertTrue(session.undo()); assertEquals(listOf(own), page)
    }

    @Test fun nothingRubbedOutAndNothingElse() {
        write(0.2)
        session.beginErase(); assertFalse(rub(0.5, 0.8))
        assertFalse(session.cancelErase(now))
        assertEquals(1, page.size)
    }

    @Test fun rubbedOutComesBackAsIfNothingHadBeen() {
        write(0.2); write(0.4)
        val before = page
        session.beginErase()
        assertTrue(rub(0.3, 0.2)); assertTrue(rub(0.4, 0.2)); assertTrue(rub(0.4, 0.4))
        assertTrue(session.cancelErase(now))
        assertEquals(before, page)
        assertTrue(session.undo()); assertEquals(1, page.size)
    }

    @Test fun rubbedOutComesBackAndTheForeignStrokeStays() {
        write(0.2); write(0.4)
        val before = page
        session.beginErase()
        assertTrue(rub(0.3, 0.2)); assertTrue(rub(0.4, 0.2))
        val other = foreign(0.6)
        assertTrue(session.cancelErase(now))
        assertEquals(before + other, page)
    }

    @Test fun rubbingOnAfterTheForeignStroke() {
        write(0.2); write(0.4)
        val before = page
        session.beginErase()
        assertTrue(rub(0.3, 0.2))
        val other = foreign(0.6)
        assertTrue(rub(0.4, 0.2)); assertTrue(rub(0.4, 0.4)); assertTrue(rub(0.4, 0.6))
        assertTrue(session.cancelErase(now))
        assertEquals(before + other, page)
        // Every step back and forth still fits the page.
        val steps = session.undoDepth
        repeat(steps) { assertTrue(session.undo()) }
        assertEquals(emptyList(), page)
        repeat(steps) { assertTrue(session.redo()) }
        assertEquals(before + other, page)
    }

    /** The page got longer meanwhile: the stroke comes back where it lay on the paper. */
    @Test fun aPageThatGrewMeanwhile() {
        write(0.4)
        session.beginErase()
        assertTrue(rub(0.3, 0.4))
        val half = page
        session.updateDocument(session.document.copy(sourceHeight = session.document.sourceHeight * 2, strokes = half.map { s -> s.copy(points = s.points.map { it.copy(y = it.y / 2) }) } + line(0.9)))
        assertTrue(session.cancelErase(now))
        val back = page.first { it.points.size == 21 && it.points[0].y < 0.5 }
        assertEquals(0.2, back.points[0].y, 1e-9)
        assertEquals(0.2, back.points[0].x, 1e-9)
    }

    /** Somebody already took the erase back. */
    @Test fun undoneMeanwhile() {
        write(0.2); write(0.4)
        val before = page
        session.beginErase()
        assertTrue(rub(0.3, 0.2))
        assertTrue(session.undo())
        session.cancelErase(now)
        assertEquals(before, page)
    }

    /** Another note is on the page by now: nothing of the first one goes there. */
    @Test fun anotherNoteOnThePage() {
        write(0.2)
        session.beginErase()
        assertTrue(rub(0.3, 0.2))
        val other = newInkDocument("Andere", "plain", now).copy(strokes = listOf(line(0.7)))
        session.replace(other)
        assertFalse(session.cancelErase(now))
        assertEquals(other.strokes, page)
    }

    @Test fun anErasePenKeeps() {
        write(0.2)
        session.beginErase()
        assertTrue(session.erasing)
        assertTrue(rub(0.3, 0.2))
        session.endErase()
        assertFalse(session.erasing)
        assertFalse(session.cancelErase(now))
        assertEquals(2, page.size)
    }
}
