package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.stringify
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

    /**
     * A fold leaves the page as long as the ink that stays on it, and a band that goes leaves what nobody can read of it in an entry
     * without edges. Both belong to their step: gone after its undo, there once after its redo, also on a page that grew since.
     */
    @Test fun aLongStrokeAndAnUnreadableBodyGoThroughUndoAndRedo() {
        fun line(x: Double, from: Double, to: Double) = InkStroke(listOf(StrokePoint(x, from / 1144, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(x, to / 1144, 8.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, "#202333")
        val page = withSections(
            newInkDocument("Page", "dots", now()).copy(sourceWidth = 900.0, sourceHeight = 1144.0, strokes = listOf(line(0.15, 10.0, 1000.0), line(0.5, 250.0, 300.0), line(0.5, 700.0, 760.0))),
            listOf(InkSection("a", 100.0 / 1144, 180.0 / 1144), InkSection("b", 500.0 / 1144, 580.0 / 1144)),
        )
        (page.extras.array("sections")!!.items[1] as JsonValue.Obj).put("hidden", ch.fasrv.fanotes.json.parseJson("[1,2]"))
        val session = InkSession(page)
        fun apart() = session.document.extras.array("sections")!!.items.count { (it as JsonValue.Obj)["top"] == null && it["hidden"]?.stringify() == "[1,2]" }
        fun exact() = listOf(session.document.sourceHeight, session.document.extras.stringify(), session.paper())
        val states = arrayListOf(exact())
        session.fold("a"); states += exact()
        assertEquals(1, sectionsOf(session.document).first().hidden!!.strokes.size)
        assertEquals(1144.0, session.document.sourceHeight, "as long as the line needs it")
        session.pageStep(removeSection(session.document, "b")); states += exact()
        assertEquals(1, apart())
        session.fold("a"); states += exact()
        repeat(2) {
            for (at in 2 downTo 0) { session.undo(); assertEquals(states[at], exact(), "undo to $at") }
            assertEquals(0, apart())
            for (at in 1..3) { session.redo(); assertEquals(states[at], exact(), "redo to $at") }
            assertEquals(1, apart())
        }
        // The page grows at the top and the bottom behind the steps.
        val whole = session.paper()
        session.write(0.3, 0.02, 0.03, -0.02); session.write(0.3, 0.02, 0.97, 0.02)
        val last = session.paper()
        while (session.canUndo) { session.undo(); assertTrue(session.onSheet()) }
        assertEquals(states[0][2], session.paper()); assertEquals(0, apart())
        repeat(3) { session.redo() }
        assertEquals(whole, session.paper()); assertEquals(1, apart())
        repeat(2) { session.redo() }
        assertEquals(last, session.paper()); assertTrue(session.onSheet())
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
        // Under 1 KB each: the header as it was.
        assertTrue(session.historyHeapBytes < MAX_UNDO_STEPS * 1000L, "${session.historyHeapBytes}")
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

    // ---- folded ink ------------------------------------------------------------------------------------------------------------

    private fun strokes(n: Int) = (0 until n).map { i -> InkStroke((0 until 50).map { StrokePoint(0.1 + (i % 40) * 0.02 + it * 0.0003, 0.1 + 0.8 * i / n, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 3.0, true, "#202333") }
    /** a holds [n] strokes (folded away or not), b and c lie below it. */
    private fun page(n: Int, folded: Boolean = true) = withSections(newInkDocument("Page", "dots", now()).copy(sourceHeight = 9000.0, strokes = strokes(n)), listOf(InkSection("a", 0.02, 0.04), InkSection("b", 0.95, 0.96), InkSection("c", 0.97, 0.98)))
        .let { if (folded) toggleSection(it, "a") else it }
    private fun heap(): Long { repeat(4) { System.gc(); Thread.sleep(30) }; return Runtime.getRuntime().let { it.totalMemory() - it.freeMemory() } }
    /** Heap the history alone keeps alive, and what the session says it is. */
    private fun InkSession.held(): Pair<Long, Long> { val said = historyHeapBytes; val all = heap(); replace(document); return all - heap() to said }
    private fun InkDocument.hiddenOf(id: String) = (extras.array("sections")!!.items.single { (it as JsonValue.Obj).string("id") == id } as JsonValue.Obj)["hidden"]

    @Test fun stepsThatLeaveTheFoldedInkAloneHoldNoCopyOfIt() {
        // One copy of it is some 12 MB.
        val steps = listOf<Pair<String, (InkDocument, Int) -> InkDocument>>(
            "title" to { d, i -> setSectionTitle(d, "b", "T$i").document },
            "edge" to { d, i -> setSectionEdges(d, "b", 0.1, 0.5 + 0.02 * i).document },
            "drag" to { d, _ -> dragSectionWithPictures(d, sectionsOf(d).last().id, 0.0, sectionsOf(d)[1].top).document },
        )
        for ((name, step) in steps) {
            val session = InkSession(page(300))
            repeat(10) { session.pageStep(step(session.document, it)) }
            assertEquals(10, session.undoDepth, name)
            val hidden = session.document.hiddenOf("a")
            repeat(5) { session.undo() }
            assertTrue(hidden === session.document.hiddenOf("a"), name)
            val (held, said) = session.held()
            assertTrue(held < 6_000_000, "$name: $held")
            assertTrue(said < 1_000_000, "$name says $said")
        }
    }

    @Test fun aPageThatGrewOrGotATranscriptBetweenTheStepsIsNotHeldAgainForEach() {
        val session = InkSession(page(300))
        repeat(10) {
            session.title("T$it")
            session.setSearchTranscript("Haus $it")
            session.beginStroke(); session.addSample(StrokePoint(0.5, 0.9999, 0.0, 0.5, 0.0, 0.0, "touch")); session.cancelStroke()
        }
        val (held, said) = session.held()
        // The page itself has a copy of its own since the last step.
        assertTrue(held < 20_000_000, "$held")
        assertTrue(said in held / 2..held * 2, "says $said, holds $held")
    }

    @Test fun foldedInkThatAStepHoldsIsCountedAndTheBudgetTrimsIt() {
        // An unfold takes the JSON off the page: its step holds it.
        val one = InkSession(page(300))
        one.pageStep(toggleSection(one.document, "a"))
        one.held().let { (held, said) -> assertTrue(held > 5_000_000 && said in held / 2..held * 2, "says $said, holds $held") }
        // A fold holds the strokes alone, until it is undone.
        val two = InkSession(page(300, folded = false))
        two.pageStep(toggleSection(two.document, "a"))
        assertTrue(two.historyHeapBytes < 4_000_000, "${two.historyHeapBytes}")
        two.undo()
        two.held().let { (held, said) -> assertTrue(held > 5_000_000 && said in held / 2..held * 2, "undone: says $said, holds $held") }
        // Folded and unfolded in turns: nearly every point is the one the step before had, and is held once.
        repeat(6) { two.pageStep(toggleSection(two.document, "a")) }
        two.held().let { (held, said) -> assertTrue(said in held / 2..held * 2 + 1_000_000, "in turns: says $said, holds $held") }
        // Ten bodies unfolded, more than the budget together: the oldest steps go.
        val open = withSections(newInkDocument("Page", "dots", now()).copy(sourceHeight = 9000.0, strokes = strokes(1_500)), (0 until 10).map { InkSection("s$it", 0.09 + 0.08 * it, 0.095 + 0.08 * it) })
        val many = InkSession((0 until 10).fold(open) { page, i -> toggleSection(page, "s$i") })
        repeat(10) { many.pageStep(toggleSection(many.document, "s$it")) }
        assertTrue(many.undoDepth in 2..9, "${many.undoDepth}")
        val (held, said) = many.held()
        assertTrue(said <= HISTORY_BUDGET_BYTES && held <= HISTORY_BUDGET_BYTES * 3 / 2, "says $said, holds $held")
    }

    /** JSON that throws when anybody changes it. */
    private fun frozen(value: JsonValue): JsonValue = when (value) {
        is JsonValue.Obj -> JsonValue.Obj(object : LinkedHashMap<String, JsonValue>(value.fields.mapValues { frozen(it.value) }) {
            // The copy constructor does not come through here.
            override fun put(key: String, value: JsonValue): JsonValue? = throw UnsupportedOperationException(key)
            override fun remove(key: String): JsonValue? = throw UnsupportedOperationException(key)
            override fun clear() = throw UnsupportedOperationException()
        })
        is JsonValue.Arr -> JsonValue.Arr(java.util.Collections.unmodifiableList(value.items.map { frozen(it) }))
        else -> value
    }

    @Test fun nobodyChangesTheJsonThatStepsShare() {
        val session = session()
        for (i in 0 until 8) session.write(0.3, 0.01, 0.1 + 0.1 * i)
        val a = session.insert(0.15); val b = session.insert(0.55)
        val states = arrayListOf(session.paper())
        fun step(next: InkDocument) { session.pageStep(next.copy(extras = frozen(next.extras) as JsonValue.Obj)); states += session.paper() }
        fun stroke(x: Double, dx: Double, y: Double, dy: Double = 0.0) { session.write(x, dx, y, dy); states += session.paper() }
        step(insertSubsection(session.document, sectionsOf(session.document).first { it.id == a }.bodyTop + 0.1))
        step(toggleSection(session.document, a))
        step(setSectionTitle(session.document, b, "Zellen").document)
        stroke(0.04, -0.02, 0.9); stroke(0.96, 0.02, 0.9); stroke(0.5, 0.01, 0.03, -0.01); stroke(0.5, 0.01, 0.97, 0.01)
        session.setSearchTranscript("Haus")
        step(setSectionEdges(session.document, b, 0.1, 0.7).document)
        step(toggleSection(session.document, b))
        step(dragSectionWithPictures(session.document, b, 0.0, 0.0).document)
        step(toggleSection(session.document, a))
        step(removeSection(session.document, b))
        // To a tenth of a px: a value that lies on the edge of two tenths may be read as either.
        fun flat(value: Any?): List<Any?> = when (value) { is Pair<*, *> -> flat(value.first) + flat(value.second); is List<*> -> value.flatMap(::flat) + "end"; else -> listOf(value) }
        fun same(at: Int, what: String) {
            val want = flat(states[at]); val got = flat(session.paper())
            assertEquals(want.size, got.size, "$what $at")
            want.zip(got).forEach { (a, b) -> assertTrue(if (a is Long && b is Long) a - b in -1L..1L else a == b, "$what $at: $a, $b") }
            session.document.toJson()
        }
        repeat(2) {
            for (at in states.size - 2 downTo 0) { assertTrue(session.undo()); same(at, "undo to") }
            for (at in 1 until states.size) { assertTrue(session.redo()); same(at, "redo to") }
        }
    }

    @Test fun sharingChangesNothingOfWhatAPageSays() {
        fun section(id: String, n: Int, hidden: JsonValue = JsonValue.Null) = ch.fasrv.fanotes.json.jsonObject("id" to jsonString(id), "top" to ch.fasrv.fanotes.json.jsonNumber(n / 10.0), "hidden" to hidden)
        fun ink(vararg x: Int) = ch.fasrv.fanotes.json.jsonObject("strokes" to JsonValue.Arr(x.map { ch.fasrv.fanotes.json.jsonObject("x" to ch.fasrv.fanotes.json.jsonNumber(it.toDouble())) as JsonValue }.toMutableList()))
        fun extras(vararg s: JsonValue) = ch.fasrv.fanotes.json.jsonObject("sections" to JsonValue.Arr(s.toMutableList()), "words" to jsonString("Haus"))
        fun JsonValue.text() = this.stringify()
        val old = extras(section("a", 1, ink(1, 2)), section("b", 2, ink(3)))
        val oldText = old.text()
        val moved = listOf(
            extras(section("b", 2, ink(3)), section("a", 1, ink(1, 2))), extras(section("n", 0), section("a", 4, ink(1, 2)), section("b", 5, ink(3))),
            extras(section("a", 1, ink(1, 2, 3)), section("b", 2)), extras(section("a", 1, ink(1)), section("a", 2, ink(3))),
            extras(section("p", 1, ink(9).also { it.put("sections", JsonValue.Arr(mutableListOf(section("a", 3, ink(1, 2))))) })), extras(jsonString("?"), JsonValue.Null), extras(),
        )
        for (next in moved) {
            val text = next.text()
            assertEquals(text, sharedExtras(old, next).text())
            assertEquals(text, next.text()); assertEquals(oldText, old.text())
        }
        assertTrue(old === sharedExtras(old, extras(section("a", 1, ink(1, 2)), section("b", 2, ink(3)))))
        val parked = sharedExtras(old, moved[4]).array("sections")!!.items.single() as JsonValue.Obj
        assertTrue(((parked.obj("hidden")!!.array("sections")!!.items.single() as JsonValue.Obj)["hidden"]) === old.array("sections")!!.items.first().let { (it as JsonValue.Obj)["hidden"] })
    }

    @Test fun holdsKnowsTheStepsThatCanStillBeUndoneOrRedone() {
        val session = session()
        assertFalse(session.holds(0))
        session.write(0.3, 0.02, 0.2)
        assertTrue(session.holds(session.undoStamp), "the open step")
        val ids = arrayListOf(session.undoStamp, session.pageStep(insertSection(session.document, 0.5)), session.title("A"), session.title("B"))
        session.undo(); session.undo()
        assertEquals(listOf(true, true, true, true), ids.map(session::holds))
        session.write(0.3, 0.02, 0.8)
        assertEquals(listOf(true, true, false, false), ids.map(session::holds))
        assertTrue(session.holds(session.undoStamp))
        session.replace(session.document)
        assertTrue(ids.none(session::holds))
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
