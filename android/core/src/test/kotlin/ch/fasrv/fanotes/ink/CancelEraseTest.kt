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
    /** The very same strokes: content, order and id, so nothing takes one for a new stroke. */
    private fun same(wanted: List<InkStroke>) {
        assertEquals(wanted, page)
        assertEquals(wanted.map { it.key }, page.map { it.key })
    }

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
        same(before)
        assertFalse(session.redo(), "a palm's rubbing is nothing to do again")
        assertTrue(session.undo()); assertEquals(1, page.size)
        assertTrue(session.redo()); same(before)
    }

    @Test fun rubbedOutComesBackAndTheForeignStrokeStays() {
        write(0.2); write(0.4)
        val before = page
        session.beginErase()
        assertTrue(rub(0.3, 0.2)); assertTrue(rub(0.4, 0.2))
        val other = foreign(0.6)
        assertTrue(session.cancelErase(now))
        same(before + other)
    }

    @Test fun rubbingOnAfterTheForeignStroke() {
        write(0.2); write(0.4)
        val before = page
        session.beginErase()
        assertTrue(rub(0.3, 0.2))
        val other = foreign(0.6)
        assertTrue(rub(0.4, 0.2)); assertTrue(rub(0.4, 0.4)); assertTrue(rub(0.4, 0.6))
        assertTrue(session.cancelErase(now))
        same(before + other)
        // Every step back and forth still fits the page.
        val steps = session.undoDepth
        repeat(steps) { assertTrue(session.undo()) }
        assertEquals(emptyList(), page)
        repeat(steps) { assertTrue(session.redo()) }
        same(before + other)
    }

    private fun dot(y: Double) = InkStroke(listOf(StrokePoint(0.3, y, 0.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, "#112233")
    private fun insert(at: Int, stroke: InkStroke) = session.updateDocument(session.document.copy(strokes = page.toMutableList().also { it.add(at, stroke) }))

    /** Each sample shortens the list: the second stroke was at the first place when it was taken. */
    @Test fun oneAfterTheOtherInTheirOrder() {
        for (stroke in listOf(dot(0.2), dot(0.4), dot(0.6))) insert(page.size, stroke)
        val before = page
        session.beginErase()
        assertTrue(rub(0.3, 0.2)); assertTrue(rub(0.3, 0.4))
        assertEquals(1, page.size)
        val other = foreign(0.8)
        assertTrue(session.cancelErase(now))
        same(before + other)
    }

    /** The last strokes, or all of them, are gone when another one comes to the end: they were there before it. */
    @Test fun rubbedOutAtTheEndAndAForeignStrokeAfterIt() {
        for (stroke in listOf(dot(0.2), dot(0.4), dot(0.6))) insert(page.size, stroke)
        val before = page
        for (from in listOf(0.6, 0.4, 0.2)) {
            session.beginErase()
            assertTrue(rub(0.3, 0.6)); if (from < 0.6) assertTrue(rub(0.3, from))
            assertEquals(before.count { it.y(0) < from - 0.01 }, page.size)
            val other = foreign(0.8)
            assertTrue(session.cancelErase(now))
            same(before + other)
            assertTrue(session.undo()); assertTrue(session.undo()); assertTrue(session.undo())
            same(before)
        }
    }

    /** Pieces lengthen the list, other strokes come in between and are rubbed out too, before and after the page changed. */
    @Test fun piecesAndForeignStrokesInBetween() {
        for (stroke in listOf(line(0.1), dot(0.2), dot(0.3), line(0.4), dot(0.5), dot(0.6))) insert(page.size, stroke)
        val (a, b, c, d, e) = page
        val f = page[5]
        session.beginErase()
        assertTrue(rub(0.3, 0.1)); assertTrue(rub(0.45, 0.1)); assertTrue(rub(0.3, 0.3))
        assertEquals(listOf(b, d, e, f).map { it.key }, page.map { it.key }.filter { key -> key in listOf(a, b, c, d, e, f).map { it.key } })
        val x = dot(0.7); val y = dot(0.8); val z = dot(0.9)
        insert(page.indexOf(d), x); insert(page.indexOf(e), y)
        // The nib sweeps from one place to the next and takes what lies between, the foreign ones too.
        assertTrue(rub(0.3, 0.4)); assertTrue(rub(0.3, 0.8)); assertTrue(rub(0.3, 0.2))
        assertFalse(listOf(b, e, f, x, y).any { it in page })
        insert(page.size, z)
        assertTrue(rub(0.45, 0.4))
        assertTrue(session.cancelErase(now))
        same(listOf(a, b, c, x, d, y, e, f, z))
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
        val steps = session.undoDepth
        assertFalse(session.cancelErase(now))
        same(before)
        assertEquals(steps, session.undoDepth)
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
        assertFalse(session.undo(), "what the file brought is no step of this page")
        assertFalse(session.redo())
        same(other.strokes)
    }

    /** A section folded or an insert while nobody rubs: one step, and the next rubbing is one of its own. */
    @Test fun aChangeOfThePageWithoutARunningErase() {
        write(0.2); write(0.4)
        session.beginErase(); assertTrue(rub(0.3, 0.2)); session.endErase()
        val rubbed = page
        val steps = session.undoDepth
        val other = foreign(0.6)
        assertEquals(steps + 1, session.undoDepth)
        assertFalse(session.erasing)
        assertFalse(session.cancelErase(now), "the erase before it had ended")
        same(rubbed + other)
        session.beginErase(); assertTrue(rub(0.3, 0.4)); assertTrue(rub(0.4, 0.4)); session.endErase()
        val after = page
        assertEquals(steps + 2, session.undoDepth)
        assertTrue(session.undo()); same(rubbed + other)
        assertTrue(session.undo()); same(rubbed)
        assertTrue(session.redo()); same(rubbed + other)
        assertTrue(session.redo()); same(after)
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
