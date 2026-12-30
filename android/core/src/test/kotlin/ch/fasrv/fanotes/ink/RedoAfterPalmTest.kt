package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.SectionPictureHistory
import ch.fasrv.fanotes.desk.SectionTextBoxHistory
import ch.fasrv.fanotes.desk.SheetImageHistory
import ch.fasrv.fanotes.desk.SheetImagePlacement
import ch.fasrv.fanotes.famd.isoNow
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** An erase that was a palm leaves the redo as it was, but only on exactly the page it began on. Made-up pages. */
class RedoAfterPalmTest {
    private var clock = 0L
    private fun now() = isoNow(1_780_000_000_000L + 1000 * ++clock)
    private fun line(y: Double, points: Int = 21) = InkStroke((0 until points).map { StrokePoint(0.2 + 0.4 * it / (points - 1), y, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 3.0, true, "#112233")
    private fun InkSession.write(y: Double) { beginStroke(); line(y).points.forEach { addSample(it) }; endStroke(StrokeStyle(), now()) }
    private fun InkSession.rub(x: Double, y: Double) = eraseSamples(listOf(StrokePoint(x, y, 0.0, 0.5, 0.0, 0.0, "touch")), 12.0, now())
    private fun InkSession.title(text: String) = pageStep(setSectionTitle(document, sectionsOf(document).first().id, text).document)

    /** Strokes at 0.2, 0.3 and 0.4 under a header; one more, a title and one more are undone and wait for a redo. */
    private fun undone(): Pair<InkSession, List<List<InkStroke>>> {
        val session = InkSession(newInkDocument("Page", "dots", now()))
        session.write(0.2); session.write(0.3); session.write(0.4)
        session.pageStep(insertSection(session.document, 0.1))
        val pages = arrayListOf(session.document.strokes)
        session.write(0.6); pages += session.document.strokes
        session.title("Zellen"); pages += session.document.strokes
        session.write(0.7); pages += session.document.strokes
        repeat(3) { session.undo() }
        return session to pages
    }
    private fun InkSession.y(at: Int) = document.strokes[at].y(0)
    private fun InkSession.sameStrokes(wanted: List<InkStroke>) { assertEquals(wanted, document.strokes); assertEquals(wanted.map { it.key }, document.strokes.map { it.key }) }

    @Test fun theRedoIsThereAgainWhenThePalmIsTakenBack() {
        val (session, pages) = undone()
        val stamp = session.undoStamp; val changes = session.changeCount; val depth = session.undoDepth
        repeat(2) {
            session.beginErase()
            // One stroke cut in two places, another one taken too.
            assertTrue(session.rub(0.3, session.y(0))); assertTrue(session.rub(0.5, session.document.strokes.first().y(0))); assertTrue(session.rub(0.4, pages[0][2].y(0)))
            assertTrue(session.cancelErase(now()))
            session.sameStrokes(pages[0])
            assertTrue(session.canRedo)
            // The tablet's other histories compare these to know that their own redo is still the next one.
            assertEquals(Triple(stamp, changes, depth), Triple(session.undoStamp, session.changeCount, session.undoDepth))
        }
        for (at in 1..3) { assertTrue(session.redo()); session.sameStrokes(pages[at]); assertEquals(if (at > 1) "Zellen" else "", sectionsOf(session.document).single().title) }
        assertFalse(session.redo())
        while (session.canUndo) session.undo()
        assertEquals(0, session.document.strokes.size)
    }

    @Test fun anIdOfAPalmIsNeverUsedAgain() {
        val (session, _) = undone()
        session.beginErase(); session.rub(0.3, session.y(0))
        val palm = session.undoStamp
        session.cancelErase(now())
        session.write(0.8)
        assertTrue(session.undoStamp > palm, "${session.undoStamp}, $palm")
    }

    /** Condition 1: the page is not the one the erase began on, though no step was made. */
    @Test fun aPageThatIsAnotherGetsNoRedo() {
        val changes = listOf<Pair<String, (InkSession) -> Unit>>(
            "transcript" to { it.setSearchTranscript("Haus") },
            "paper" to { it.setPaperStyle("lines", now()) },
            "section, no step" to { it.updateDocument(setSectionTitle(it.document, sectionsOf(it.document).first().id, "Fremd").document) },
        )
        for ((name, change) in changes) {
            val (session, pages) = undone()
            session.beginErase(); assertTrue(session.rub(0.3, session.y(0)))
            change(session)
            assertTrue(session.cancelErase(now()), name)
            session.sameStrokes(pages[0])
            assertFalse(session.canRedo, name); assertFalse(session.redo(), name); session.sameStrokes(pages[0])
        }
    }

    /** Condition 2: whatever is done while the palm rubs ends the redo. */
    @Test fun anythingInBetweenEndsTheRedo() {
        val between = listOf<Pair<String, (InkSession) -> Unit>>(
            "stroke" to { it.write(0.8) },
            "stroke of another device" to { it.updateDocument(it.document.copy(strokes = it.document.strokes + line(0.8))) },
            "title" to { it.title("Neu") },
            "fold" to { s -> s.pageStep(toggleSection(s.document, sectionsOf(s.document).first().id)) },
            "text box" to { it.dropSetAsideRedo() },
            "undo of the rubbing" to { it.undo() },
            "undo of two" to { it.undo(); it.undo() },
            "another note" to { it.replace(newInkDocument("Andere", "dots", now()).copy(strokes = listOf(line(0.5)))) },
            "a new erase" to { it.beginErase() },
        )
        for ((name, act) in between) for (more in listOf(false, true)) {
            val (session, pages) = undone()
            val waiting = session.document.strokes.size
            session.beginErase(); assertTrue(session.rub(0.3, session.y(0)))
            act(session)
            // What a redo may still bring is only what that hand itself took back just now.
            assertFalse(session.redoSetAside, name)
            if (more && session.document.strokes.isNotEmpty()) session.rub(0.4, session.document.strokes.last().y(0))
            session.cancelErase(now())
            var steps = 0
            while (session.redo()) { steps++; assertTrue(session.document.strokes.none { stroke -> pages[3].drop(waiting).any { it.key == stroke.key } }, "$name: an old step came back") }
            assertTrue(steps <= 2, name)
        }
    }

    /** Condition 3. */
    @Test fun nothingIsRedoneWhileThePalmRubs() {
        val (session, _) = undone()
        session.beginErase(); assertTrue(session.rub(0.3, session.y(0)))
        val page = session.document
        assertFalse(session.canRedo); assertTrue(session.redoSetAside)
        assertFalse(session.redo())
        assertTrue(page === session.document)
        assertTrue(session.rub(0.5, session.y(0)))
        assertFalse(session.canRedo); assertFalse(session.redo())
        assertTrue(session.cancelErase(now())); assertTrue(session.canRedo); assertFalse(session.redoSetAside)
    }

    /** Condition 4. */
    @Test fun anEraseThatTookNothingLeavesTheRedoAlone() {
        for (cancel in listOf(true, false)) {
            val (session, pages) = undone()
            session.beginErase(); assertFalse(session.rub(0.9, 0.9))
            assertTrue(session.canRedo); assertFalse(session.redoSetAside)
            if (cancel) assertFalse(session.cancelErase(now())) else session.endErase()
            for (at in 1..3) { assertTrue(session.redo()); session.sameStrokes(pages[at]) }
        }
    }

    /** Redo pressed after the hand came down, before it took a stroke: it goes through, and the rubbing after it is an erase of that page. */
    @Test fun aRedoBeforeTheFirstStrokeIsTakenGoesThrough() {
        for (steps in 1..3) for (cancel in listOf(true, false)) {
            val name = "$steps, cancel $cancel"
            val (session, pages) = undone()
            session.beginErase(); assertFalse(session.rub(0.05, 0.95))
            repeat(steps) { assertTrue(session.redo(), name) }
            session.sameStrokes(pages[steps]); assertFalse(session.redoSetAside)
            val page = session.document; val stamp = session.undoStamp; val depth = session.undoDepth
            assertTrue(session.rub(0.4, session.document.strokes.last().y(0)), name)
            // The steps still waiting were for the page the hand came down on.
            assertFalse(session.canRedo, name); assertFalse(session.redoSetAside, name)
            val rubbed = session.document.strokes
            if (cancel) assertTrue(session.cancelErase(now()), name) else { session.endErase(); session.sameStrokes(rubbed); assertTrue(session.undo()) }
            session.sameStrokes(pages[steps]); assertEquals(sectionsOf(page), sectionsOf(session.document), name)
            assertEquals(stamp to depth, session.undoStamp to session.undoDepth, name)
            assertEquals(!cancel, session.canRedo, name)
            for (at in steps - 1 downTo 0) { assertTrue(session.undo(), name); session.sameStrokes(pages[at]) }
        }
        // Lifted or taken away without a stroke: nothing of the hand is left, and the other steps still wait.
        for (cancel in listOf(true, false)) {
            val (session, pages) = undone()
            session.beginErase(); assertTrue(session.redo())
            if (cancel) assertFalse(session.cancelErase(now())) else session.endErase()
            for (at in 2..3) { assertTrue(session.redo()); session.sameStrokes(pages[at]) }
        }
    }

    /** The way of the hand over the page before is no way over the page the redo brought: nothing between is rubbed out. */
    @Test fun theWayBeforeARedoRubsNothingOutAfterIt() {
        val steps = listOf<Pair<String, (InkSession) -> Unit>>("stroke" to { it.write(0.8) }, "section" to { it.pageStep(insertSection(it.document, 0.1)) })
        for ((name, step) in steps) {
            val session = InkSession(newInkDocument("Page", "dots", now())); session.write(0.4)
            step(session); val page = session.document.strokes; session.undo()
            session.beginErase(); assertFalse(session.rub(0.05, page[0].y(0)))
            assertTrue(session.redo())
            assertFalse(session.rub(0.95, page[0].y(0)), name); session.sameStrokes(page)
            assertFalse(session.cancelErase(now()), name); session.sameStrokes(page)
        }
    }

    @Test fun twoErasesTheFirstAPalmTheSecondMeant() {
        val (session, pages) = undone()
        session.beginErase(); assertTrue(session.rub(0.3, session.y(0))); session.cancelErase(now())
        assertTrue(session.canRedo)
        session.beginErase(); assertTrue(session.rub(0.3, session.y(1))); assertFalse(session.canRedo); session.endErase()
        val rubbed = session.document.strokes
        assertFalse(session.canRedo); assertFalse(session.redo()); session.sameStrokes(rubbed)
        // The erase that was meant is an ordinary step.
        assertTrue(session.undo()); session.sameStrokes(pages[0]); assertTrue(session.redo()); session.sameStrokes(rubbed); assertFalse(session.redo())
    }

    /** What lies beside the ink is kept as long as the step [InkSession.holds]; and its heap counts all the time. */
    @Test fun stepsSetAsideAreHeldAndCounted() {
        val session = InkSession(newInkDocument("Page", "dots", now()))
        session.write(0.2); session.pageStep(insertSection(session.document, 0.1))
        val title = session.title("Zellen")
        session.write(0.7); val stroke = session.undoStamp
        session.undo(); session.undo()
        val bytes = session.historyHeapBytes
        fun held() = session.holds(title) to session.holds(stroke)
        session.beginErase(); assertTrue(session.rub(0.3, session.y(0)))
        assertEquals(true to true, held()); assertTrue(session.historyHeapBytes >= bytes, "${session.historyHeapBytes}, $bytes")
        session.cancelErase(now())
        assertEquals(true to true, held()); assertEquals(bytes, session.historyHeapBytes)
        assertTrue(session.redo()); assertEquals(title, session.undoStamp); assertTrue(session.undo())
        session.beginErase(); assertTrue(session.rub(0.3, session.y(0))); session.endErase()
        assertEquals(false to false, held()); assertTrue(session.historyHeapBytes < bytes + 10_000)
    }

    /** Too much for the budget: the redo that may come back goes, not the work that can be undone. */
    @Test fun aFullHistoryLosesTheRedoBeforeAnUndo() {
        val big = (0 until 10).map { line(0.05 + 0.08 * it, points = 60_000) }
        val each = big[0].pointBytes
        val strokes = (0 until (HISTORY_BUDGET_BYTES / each).toInt() - 1).map { i -> big[i % 10].copy(points = big[i % 10].points) }
        val session = InkSession(newInkDocument("Page", "dots", now()).copy(strokes = strokes))
        session.write(0.95); session.write(0.97)
        val page = session.document.strokes
        session.selectIndices((0 until strokes.size - 2).toSet()); session.deleteSelection(now())
        assertTrue(session.undo()); assertTrue(session.canRedo)
        assertEquals(2, session.undoDepth)
        // The palm takes every stroke of three rows.
        session.beginErase(); for (row in 0..2) assertTrue(session.rub(0.4, page[row].y(0)))
        assertTrue(session.cancelErase(now()))
        session.sameStrokes(page)
        assertFalse(session.canRedo)
        assertEquals(2, session.undoDepth)
        assertTrue(session.historyHeapBytes <= HISTORY_BUDGET_BYTES)
    }

    /** Strokes, erases, titles, folds, undo and redo in any order, with palms at any time that are taken back, some with work in between. */
    @Test fun palmsAtAnyTimeChangeNothing() {
        var redone = 0; var ended = 0
        for (seed in 1..200) {
            val random = Random(seed)
            val session = InkSession(newInkDocument("Page", "dots", now()))
            fun paper() = session.document.let { d -> d.strokes.map { s -> s.key to (0 until s.pointCount).map { Math.round(10 * (s.x(it) * d.sourceWidth - d.originX)) to Math.round(10 * (s.y(it) * d.sourceHeight - d.originY)) } } to sectionsOf(d).map { listOf(it.id, it.title, it.collapsed, it.hidden?.strokes?.size) } }
            val pages = arrayListOf(paper()); var at = 0; var palmed = false
            fun step(what: String, act: () -> Unit) {
                val had = session.changeCount
                act()
                if (session.changeCount == had) { assertEquals(pages[at], paper(), "seed $seed, $what"); return }
                while (pages.size > at + 1) pages.removeAt(pages.lastIndex)
                pages += paper(); at++; palmed = false
            }
            fun rubAny() = session.document.strokes.random(random).let { session.eraseSamples(listOf(it.points.random(random)), 12.0, now()) }
            repeat(60) { round ->
                val bands = sectionsOf(session.document)
                when (random.nextInt(12)) {
                    0, 1 -> step("write") { session.write(random.nextDouble(0.06, 0.95)) }
                    2 -> if (bands.size < 3) insertSection(session.document, random.nextDouble(0.02, 0.9)).let { next -> if (sectionsOf(next).size > bands.size) step("insert") { session.pageStep(next) } }
                    3 -> if (bands.isNotEmpty()) step("title") { session.title("T$round") }
                    4 -> if (bands.isNotEmpty()) step("fold") { session.pageStep(toggleSection(session.document, bands.random(random).id)) }
                    5 -> if (session.document.strokes.isNotEmpty() && random.nextInt(3) == 0) step("erase") { session.beginErase(); rubAny(); session.endErase() }
                    6, 7, 8 -> if (at > 0) { assertTrue(session.undo()); at-- }
                    9 -> if (at < pages.size - 1) { assertTrue(session.redo(), "seed $seed: redo"); at++; if (palmed) redone++ }
                    else -> if (session.document.strokes.isNotEmpty()) {
                        session.beginErase()
                        repeat(1 + random.nextInt(3)) { if (session.document.strokes.isNotEmpty()) rubAny() }
                        if (random.nextInt(5) == 0) {
                            // A stroke of another device meanwhile: the redo is over, and one step holds it and one the strokes that came back.
                            session.updateDocument(session.document.copy(strokes = session.document.strokes + line(0.5)))
                            session.cancelErase(now())
                            assertFalse(session.canRedo, "seed $seed"); if (at < pages.size - 1) ended++
                            pages.clear(); pages += paper(); at = 0
                            session.replace(session.document)
                        } else { session.cancelErase(now()); palmed = true }
                    }
                }
                assertEquals(pages[at], paper(), "seed $seed, round $round")
                assertEquals((at > 0) to (at < pages.size - 1), session.canUndo to session.canRedo, "seed $seed, round $round")
            }
        }
        assertTrue(redone > 100, "$redone"); assertTrue(ended > 20, "$ended")
    }

    @Test fun aPalmDraggingOrTurningLeavesTheOriginalRedo() {
        for (turn in listOf(false, true)) {
            val (session, pages) = undone()
            val stamp = session.undoStamp
            val changes = session.changeCount
            session.selectIndices(setOf(0))
            if (turn) {
                session.beginRotate()
                val center = session.selectionCenter()!!
                for (angle in listOf(10.0, 20.0)) assertTrue(session.rotateSelectionTo(angle, center, now()))
            } else {
                session.beginMove()
                repeat(2) { session.moveSelection(0.01, 0.0, now()) }
            }
            assertFalse(session.canRedo)
            assertTrue(session.redoSetAside)
            assertFalse(session.redo())
            assertTrue(session.cancelMove(now()))
            assertEquals(setOf(0), session.selection)
            session.sameStrokes(pages[0])
            assertEquals(stamp to changes, session.undoStamp to session.changeCount)
            for (at in 1..3) { assertTrue(session.redo()); session.sameStrokes(pages[at]) }
            assertFalse(session.redo())
        }
    }

    @Test fun cancellingADragKeepsOtherWorkEvenIfMoreFramesArrive() {
        for (pen in listOf(false, true)) {
            val (session, pages) = undone()
            session.selectIndices(setOf(0, 1))
            session.beginRotate()
            val center = session.selectionCenter()!!
            assertTrue(session.rotateSelectionTo(20.0, center, now()))
            if (pen) session.write(0.8) else {
                // Sync replaced one of the held strokes and inserted another before them.
                val moved = session.document.strokes
                session.updateDocument(session.document.copy(strokes = listOf(line(0.7), moved[0], line(0.5), moved[2])))
            }
            val other = session.document.strokes
            assertFalse(session.rotateSelectionTo(45.0, center, now()))
            assertTrue(session.cancelMove(now()))
            session.sameStrokes(if (pen) pages[0] + other.last() else listOf(other[0], pages[0][0], other[2], other[3]))
            assertFalse(session.canRedo)
            assertTrue(session.undo())
            session.sameStrokes(other)
        }
    }

    @Test fun aSectionRedoStillOwnsItsBoxesAndPictures() {
        val session = InkSession(newInkDocument("Page", "dots", now()).copy(strokes = listOf(line(0.4))))
        val boxes = SectionTextBoxHistory()
        val pictures = SectionPictureHistory()
        val box = NoteTextField(id = "box", page = 1, x = 0.5, y = 0.5, width = 0.3, text = "A", fontSize = 16)
        val picture = SheetImagePlacement(0.1, 0.5, 0.4)
        val stamp = session.pageStep(insertSection(session.document, 0.2))
        boxes.record(stamp, listOf(box), listOf(box.copy(y = 0.6)))
        pictures.record(stamp, mapOf("p" to picture), mapOf("p" to picture.copy(y = 0.6)))
        assertTrue(session.undo())
        boxes.undo(stamp); pictures.undo(stamp)
        session.selectIndices(setOf(0))
        session.beginMove()
        session.moveSelection(0.05, 0.0, now())
        assertTrue(session.holds(stamp))
        assertTrue(session.cancelMove(now()))
        assertTrue(session.redo())
        assertEquals(0.6, boxes.redo(session.undoStamp)?.get("box")?.y)
        assertEquals(0.6, pictures.redo(session.undoStamp)?.get("p")?.y)
    }

    @Test fun aPictureRedoCanBeTheOnlyRedo() {
        val session = InkSession(newInkDocument("Page", "dots", now()).copy(strokes = listOf(line(0.4))))
        val pictures = SheetImageHistory()
        val place = SheetImagePlacement(0.1, 0.2, 0.4)
        pictures.record(SheetImageHistory.Step("a", place, place.copy(y = 0.3)), session.undoStamp)
        pictures.undo(session.changeCount)
        session.selectIndices(setOf(0))
        session.beginMove()
        session.moveSelection(0.05, 0.0, now())
        assertFalse(pictures.canRedo(session.undoStamp, session.changeCount))
        assertTrue(session.cancelMove(now()))
        assertTrue(pictures.canRedo(session.undoStamp, session.changeCount))
        assertFalse(session.canRedo)
    }

    @Test fun onlyAnUninterruptedCancelledDragReturnsTheRedo() {
        for (action in listOf("early box", "box", "paper", "title", "commit", "no movement", "replace", "undo")) {
            val (session, pages) = undone()
            session.selectIndices(setOf(0))
            session.beginMove()
            if (action == "early box") session.dropSetAsideRedo()
            if (action != "no movement") session.moveSelection(0.05, 0.0, now())
            when (action) {
                "box" -> session.dropSetAsideRedo()
                "paper" -> session.setPaperStyle("lines", now())
                "title" -> session.title("Changed")
                "commit" -> session.endMove()
                "replace" -> session.replace(newInkDocument("Other", "dots", now()))
                "undo" -> assertTrue(session.undo())
            }
            assertEquals(action in listOf("early box", "box", "paper", "title"), session.cancelMove(now()), action)
            if (action == "replace") { assertTrue(session.document.strokes.isEmpty()); continue }
            if (action == "commit") { assertFalse(session.canRedo); assertTrue(session.undo()) }
            session.sameStrokes(pages[0])
            if (action == "title") assertEquals("Changed", sectionsOf(session.document).single().title)
            if (action == "paper") assertEquals("lines", session.document.paperStyle)
            assertEquals(action in listOf("commit", "undo", "no movement"), session.canRedo, action)
        }
    }

    @Test fun aCancelledDragRestoresTheInkInTheGrownFrame() {
        for (write in listOf(false, true)) {
            val (session, _) = undone()
            val page = session.document
            val pen = line(0.4).points.first().copy(x = -0.1, y = -0.1)
            val grown = growDocument(page, pen.x * page.sourceWidth, pen.y * page.sourceHeight).document
            assertTrue(grown.originX > page.originX && grown.originY > page.originY)
            session.selectIndices(setOf(0, 2))
            session.beginMove()
            session.moveSelection(0.05, 0.04, now())
            session.beginStroke()
            session.addSample(pen)
            if (write) session.endStroke(StrokeStyle(), now()) else session.cancelStroke()
            val extra = session.document.strokes.drop(page.strokes.size)
            assertEquals(if (write) 1 else 0, extra.size)
            assertTrue(session.cancelMove(now()))
            assertFalse(session.canRedo)
            assertEquals(grown.sourceWidth to grown.sourceHeight, session.document.sourceWidth to session.document.sourceHeight)
            assertEquals(grown.originX to grown.originY, session.document.originX to session.document.originY)
            session.sameStrokes(grown.strokes + extra)
        }
    }
}
