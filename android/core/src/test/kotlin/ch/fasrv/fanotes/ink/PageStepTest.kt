package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** [InkSession.pageStep]: every page change is one step in the order of the ink, and undo and redo bring each page back. Made-up pages. */
class PageStepTest {
    private var clock = 0L
    private fun now() = isoNow(1_780_000_000_000L + 1000 * ++clock)
    private fun session() = InkSession(newInkDocument("Page", "dots", now()))

    private fun InkSession.write(x: Double, dx: Double, y: Double, dy: Double = 0.0, points: Int = 5) {
        beginStroke()
        for (i in 0 until points) addSample(StrokePoint(x + i * dx, y + i * dy, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        endStroke(StrokeStyle(), now())
    }
    private fun InkSession.title(text: String) = pageStep(withSections(document, sectionsOf(document).map { it.copy(title = text) }).copy(updatedAt = now()))
    private fun InkSession.insert(y: Double): String {
        val old = sectionsOf(document).map { it.id }.toSet()
        pageStep(insertSection(document, y).copy(updatedAt = now()))
        return sectionsOf(document).single { it.id !in old }.id
    }
    private fun InkSession.fold(id: String) = pageStep(toggleSection(document, id).copy(updatedAt = now()))

    /** In px of the paper, from its origin: a page that has grown shows the same. */
    private fun InkSession.ink() = document.let { d -> d.strokes.map { s -> (0 until s.pointCount).map { Math.round(10 * (s.x(it) * d.sourceWidth - d.originX)) to Math.round(10 * (s.y(it) * d.sourceHeight - d.originY)) } } }
    // A header of the full width stays on the edges of a sheet that grows.
    private fun InkSession.bands() = document.let { d -> sectionsOf(d).map { listOf(it.id, it.title, it.collapsed, Math.round(10 * (it.top * d.sourceHeight - d.originY)), if (it.left == 0.0) "edge" else Math.round(10 * (it.left * d.sourceWidth - d.originX)), it.hidden?.strokes?.size) } }
    private fun InkSession.paper() = ink() to bands()
    private fun InkSession.onSheet() = document.strokes.all { s -> (0 until s.pointCount).all { s.x(it) in 0.0..1.0 && s.y(it) in 0.0..1.0 } }

    @Test fun everyStateComesBackInOrderOnPaperThatStaysGrown() {
        val session = session()
        session.write(0.3, 0.02, 0.2); session.write(0.3, 0.02, 0.6)
        val older = session.undoDepth
        val states = arrayListOf(session.paper())
        fun step(act: () -> Unit) { act(); states += session.paper() }
        lateinit var id: String
        step { id = session.insert(0.4) }
        step { session.write(0.04, -0.02, 0.3) }
        step { session.title("Zellen") }
        step { session.write(0.96, 0.02, 0.3) }
        step { session.fold(id) }
        step { session.write(0.3, 0.02, 0.03, -0.02) }
        step { session.write(0.3, 0.02, 0.97, 0.02) }
        assertEquals(older + states.size - 1, session.undoDepth, "one step each")
        repeat(3) {
            for (at in states.size - 2 downTo 0) { assertTrue(session.undo()); assertEquals(states[at], session.paper(), "undo to $at"); assertTrue(session.onSheet()) }
            for (at in 1 until states.size) { assertTrue(session.redo()); assertEquals(states[at], session.paper(), "redo to $at"); assertTrue(session.onSheet()) }
        }
    }

    @Test fun strokesOlderThanAPageStepAreUndoneRightOnAPageThatGrewAfterIt() {
        val session = session()
        session.write(0.3, 0.02, 0.2)
        val one = session.ink()
        session.write(0.3, 0.02, 0.6)
        val two = session.ink()
        val id = session.insert(0.4)
        session.write(0.04, -0.02, 0.3)
        session.fold(id)
        session.write(0.3, 0.02, 0.03, -0.02)
        val last = session.paper()
        assertTrue(session.document.originX > 0 && session.document.originY > 0)
        while (sectionsOf(session.document).isNotEmpty()) session.undo()
        assertEquals(two, session.ink())
        session.undo(); assertEquals(one, session.ink())
        session.undo(); assertEquals(0, session.document.strokes.size); assertFalse(session.canUndo)
        // A page that grew once more meanwhile, under a stroke that was dropped.
        session.beginStroke()
        for (i in 0..4) session.addSample(StrokePoint(0.97 + 0.01 * i, 0.5, i * 8.0, 0.5, 0.0, 0.0, "touch"))
        session.cancelStroke()
        assertTrue(session.canRedo)
        session.redo(); assertEquals(one, session.ink())
        session.redo(); assertEquals(two, session.ink())
        while (session.canRedo) session.redo()
        assertEquals(last, session.paper())
    }

    // ---- a gesture that is still running ----------------------------------------------------------------------------------

    private fun InkSession.rub(stroke: Int) {
        beginErase()
        assertTrue(eraseSamples(document.strokes[stroke].points, 6.0, now()))
    }

    @Test fun aPalmThatRubsWhileATitleIsTypedTakesNothing() {
        val session = session()
        repeat(3) { session.write(0.3, 0.02, 0.2 + 0.2 * it) }
        session.insert(0.75)
        val ink = session.ink()
        session.rub(1)
        session.title("Zellen")
        assertTrue(session.erasing)
        assertTrue(session.cancelErase(now()))
        assertEquals(ink, session.ink())
        assertEquals("Zellen", sectionsOf(session.document).single().title)
        while (session.canUndo) session.undo()
        while (session.canRedo) session.redo()
        assertEquals(ink, session.ink())
        assertEquals("Zellen", sectionsOf(session.document).single().title)
    }

    @Test fun rubbingBeforeAStepThatMovesInkIsAStepOfItsOwnAndNothingComesBackElsewhere() {
        val session = session()
        repeat(3) { session.write(0.3, 0.02, 0.2 + 0.2 * it) }
        val whole = session.ink()
        session.rub(1)
        val rubbed = session.ink()
        session.insert(0.3)
        val moved = session.paper()
        assertFalse(session.cancelErase(now()), "its place is another one now")
        assertEquals(moved, session.paper())
        session.undo(); assertEquals(rubbed, session.ink())
        session.undo(); assertEquals(whole, session.ink())
        session.redo(); session.redo(); assertEquals(moved, session.paper())
    }

    @Test fun rubbingGoesOnAfterAPageStepAsAStepOfItsOwn() {
        val session = session()
        repeat(3) { session.write(0.3, 0.02, 0.2 + 0.2 * it) }
        session.rub(2)
        session.insert(0.3)
        val moved = session.paper()
        val depth = session.undoDepth
        assertTrue(session.eraseSamples(session.document.strokes[0].points, 6.0, now()))
        assertEquals(depth + 1, session.undoDepth)
        // A palm after all: what it took since is back, exactly.
        assertTrue(session.cancelErase(now()))
        assertEquals(moved, session.paper())
        assertEquals(depth, session.undoDepth)
    }

    @Test fun aStrokeUnderThePenKeepsItsPlaceOnThePaper() {
        fun live(session: InkSession) = session.document.let { d -> session.livePoints.map { Math.round(10 * (it.x * d.sourceWidth - d.originX)) to Math.round(10 * (it.y * d.sourceHeight - d.originY)) } }
        val session = session()
        session.write(0.3, 0.02, 0.2); session.write(0.3, 0.02, 0.6)
        val id = session.insert(0.1)
        val open = session.document.sourceHeight
        session.beginStroke()
        for (i in 0..4) session.addSample(StrokePoint(0.5 + i * 0.01, 0.8, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        val drawn = live(session)
        session.fold(id)
        assertEquals(drawn, live(session), "the fold")
        assertTrue(session.livePoints.all { it.y in 0.0..1.0 })
        session.undo()
        assertEquals(drawn, live(session), "its undo")
        session.redo()
        assertEquals(drawn, live(session), "its redo")
        val last = session.livePoints.last()
        session.addSample(last.copy(x = last.x + 0.01, t = 40.0))
        session.endStroke(StrokeStyle(), now())
        assertEquals(drawn, session.ink().last().take(5))
        assertTrue(session.onSheet())
        val done = session.paper()
        session.undo(); session.undo()
        assertEquals(2, session.document.strokes.size)
        assertTrue(session.document.sourceHeight >= open)
        session.redo(); session.redo()
        assertEquals(done, session.paper())
    }

    // ---- the history's budget -----------------------------------------------------------------------------------------------

    @Test fun titlesCostNextToNothingAndTheOldestStepsGoFirst() {
        val session = session()
        session.write(0.3, 0.02, 0.2)
        session.insert(0.1)
        session.write(0.96, 0.02, 0.5)
        repeat(MAX_UNDO_STEPS + 50) { session.title("T$it") }
        assertEquals(MAX_UNDO_STEPS, session.undoDepth)
        assertTrue(session.historyHeapBytes < 1_000_000, "${session.historyHeapBytes}")
        val ink = session.ink()
        while (session.canUndo) session.undo()
        assertEquals("T49", sectionsOf(session.document).single().title)
        assertEquals(ink, session.ink())
        while (session.canRedo) session.redo()
        assertEquals("T${MAX_UNDO_STEPS + 49}", sectionsOf(session.document).single().title)
    }

    @Test fun pagesThatMoveMuchInkStayWithinTheBudget() {
        val strokes = (0 until 3_000).map { i -> InkStroke((0 until 60).map { StrokePoint(0.1 + it * 0.001, 0.2 + i * 0.0002, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 3.0, true, "#202333") }
        val session = InkSession(newInkDocument("Page", "dots", now()).copy(strokes = strokes))
        // Every stroke goes up and down in turns, as when a header is put in and taken out above it.
        fun move(dy: Double) = session.pageStep(session.document.copy(strokes = session.document.strokes.map { s -> s.copy(points = s.points.map { it.copy(y = it.y + dy) }) }))
        move(0.1)
        val open = session.paper()
        move(-0.1)
        val folded = session.paper()
        repeat(30) { move(0.1); move(-0.1) }
        assertTrue(session.historyHeapBytes <= HISTORY_BUDGET_BYTES, "${session.historyHeapBytes}")
        assertTrue(session.undoDepth in 1..61, "${session.undoDepth}")
        var steps = 0
        while (session.canUndo) { session.undo(); steps++; assertEquals(if (steps % 2 == 0) folded else open, session.paper()) }
        while (session.canRedo) { session.redo(); steps-- }
        assertEquals(0, steps)
        assertEquals(folded, session.paper())
    }

    // ---- what is no part of the step -----------------------------------------------------------------------------------------

    @Test fun theEditTimeNeverGoesBack() {
        val session = session()
        session.write(0.3, 0.02, 0.2)
        var last = session.document.updatedAt
        fun later(what: String) { assertTrue(session.document.updatedAt >= last, "$what: ${session.document.updatedAt} after $last"); last = session.document.updatedAt }
        val id = session.insert(0.1); later("insert")
        session.fold(id); later("fold")
        session.title("Zellen"); later("title")
        session.write(0.3, 0.02, 0.05); later("stroke")
        // An edit made from an older copy.
        session.pageStep(toggleSection(session.document, id).copy(updatedAt = isoNow(0))); later("older")
        repeat(5) { session.undo(); later("undo $it") }
        repeat(5) { session.redo(); later("redo $it") }
    }

    @Test fun aTranscriptAndAPaperChosenSinceStayThroughUndoAndRedo() {
        val session = session()
        session.write(0.3, 0.02, 0.2)
        session.pageStep(session.document.copy(extras = JsonValue.Obj(LinkedHashMap(session.document.extras.fields)).also { it.put("other", jsonString("kept")) }))
        session.insert(0.1)
        session.title("Zellen")
        session.setSearchTranscript("Haus")
        session.setPaperStyle("lines", now())
        repeat(2) { session.undo() }
        assertEquals(0, sectionsOf(session.document).size)
        fun same() { assertEquals("Haus", session.document.extras.string("searchTranscript")); assertEquals("lines", session.document.paperStyle); assertEquals("kept", session.document.extras.string("other")) }
        same()
        repeat(2) { session.redo() }
        assertEquals("Zellen", sectionsOf(session.document).single().title)
        same()
    }

    // ---- at random --------------------------------------------------------------------------------------------------------------

    @Test fun anyOrderOfStepsComesBackExactly() {
        for (seed in 1..120) {
            val random = Random(seed)
            val session = session()
            val states = arrayListOf(session.paper())
            fun drop() {
                session.beginStroke()
                val (x, y) = listOf(0.98 to 0.5, 0.02 to 0.5, 0.5 to 0.02, 0.5 to 0.98)[random.nextInt(4)]
                repeat(3) { session.addSample(StrokePoint(x, y, it * 8.0, 0.5, 0.0, 0.0, "touch")) }
                session.cancelStroke()
            }
            repeat(14) {
                val depth = session.undoDepth
                val bands = sectionsOf(session.document)
                when (random.nextInt(9)) {
                    0, 1 -> session.write(random.nextDouble(0.1, 0.8), 0.01, random.nextDouble(0.06, 0.95))
                    2 -> session.write(0.96, 0.02, random.nextDouble(0.1, 0.9), points = 3)
                    3 -> session.write(0.04, -0.02, random.nextDouble(0.1, 0.9), points = 3)
                    4 -> {
                        // A tap on a header puts none in.
                        val next = insertSection(session.document, random.nextDouble(0.02, 0.9))
                        if (bands.size < 4 && sectionsOf(next).size > bands.size) session.pageStep(next)
                    }
                    5 -> if (bands.isNotEmpty()) session.fold(bands.random(random).id)
                    6 -> if (bands.isNotEmpty()) session.title("T$it")
                    7 -> { drop() }
                    8 -> if (session.document.strokes.isNotEmpty()) {
                        // A palm: it takes nothing and leaves no step.
                        session.rub(random.nextInt(session.document.strokes.size)); session.cancelErase(now())
                    }
                }
                if (session.undoDepth > depth) states += session.paper() else assertEquals(states.last(), session.paper(), "seed $seed")
            }
            repeat(2) {
                for (at in states.size - 2 downTo 0) { assertTrue(session.undo()); assertEquals(states[at], session.paper(), "seed $seed, undo to $at"); if (random.nextInt(4) == 0) drop() }
                assertFalse(session.canUndo)
                for (at in 1 until states.size) { assertTrue(session.redo()); assertEquals(states[at], session.paper(), "seed $seed, redo to $at"); if (random.nextInt(4) == 0) drop() }
                assertFalse(session.canRedo)
            }
            assertTrue(session.onSheet(), "seed $seed")
        }
    }
}
