package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.SectionEdit
import ch.fasrv.fanotes.ink.SectionTurns
import ch.fasrv.fanotes.ink.SheetPictureSpan
import ch.fasrv.fanotes.ink.SheetTextBoxSpan
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.hiddenSectionPictureIds
import ch.fasrv.fanotes.ink.hiddenSectionTextBoxIds
import ch.fasrv.fanotes.ink.insertSectionWithPictures
import ch.fasrv.fanotes.ink.insertSubsectionWithPictures
import ch.fasrv.fanotes.ink.mergeSectionsWithPictures
import ch.fasrv.fanotes.ink.moveSectionHeaderWithPictures
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.removeSectionWithPictures
import ch.fasrv.fanotes.ink.reorderSectionWithPictures
import ch.fasrv.fanotes.ink.resizeSectionBodyWithPictures
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.toggleSectionWithPictures
import ch.fasrv.fanotes.json.stringify
import kotlin.math.abs
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/** Undo and redo of a section step keep what the user has moved since, for text boxes and placed pictures alike. Made-up pages. */
class SectionStepPlacesTest {
    private val now = "2026-01-01T00:00:00.000Z"
    /** A margin line: a fold that takes a body away from beside it leaves the page as long as it needs. */
    private fun margin(from: Double, to: Double) = InkStroke(listOf(StrokePoint(0.1, from, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.1, to, 1.0, 0.5, 0.0, 0.0, "pen")), 3.0, false, "#202333")
    private fun line(y: Double) = InkStroke(listOf(StrokePoint(0.2, y, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.4, y, 1.0, 0.5, 0.0, 0.0, "pen")), 3.0, false, "#202333")

    /** The tablet's undo and redo: the ink session, a box and a picture of every name, each with its history. */
    private inner class Page(vararg tops: Pair<String, Double>, ink: List<InkStroke> = listOf(line(0.1), line(0.3), line(0.7))) {
        val session = InkSession(newInkDocument("Seite", "dots", now).copy(sourceWidth = 900.0, sourceHeight = 1800.0, strokes = ink))
        var boxes = tops.map { (id, px) -> NoteTextField(id, 1, 0.5, px / 1800.0, 0.3, id, 16, aspect = 2.0) }
        var sheets = tops.map { (id, px) -> PlacedSheet(id, SheetImagePlacement(0.5, px / 900.0, 0.3), 0.2) }
        val boxSteps = SectionTextBoxHistory()
        val pictureSteps = SectionPictureHistory()
        val doc get() = session.document

        fun edit(run: (InkDocument, List<SheetPictureSpan>, List<SheetTextBoxSpan>) -> SectionEdit): SectionEdit {
            val edit = run(doc, sectionPictureSpans(sheets), sectionTextBoxSpans(boxes, doc.sourceWidth, doc.sourceHeight))
            assertTrue(edit.changed)
            session.updateDocument(edit.document)
            boxSteps.record(session, boxes, edit); pictureSteps.record(session, sheets, edit)
            boxes = noteTextFieldsAfterSectionMoves(boxes, edit.textBoxMoves, doc.sourceWidth, doc.sourceHeight)
            place(sectionPictureChanges(sheets, edit.moves))
            return edit
        }
        fun place(places: Map<String, SheetImagePlacement>) { sheets = sheets.map { sheet -> places[sheet.id]?.let { sheet.copy(placement = it) } ?: sheet } }
        fun insert(y: Double) = edit { doc, pictures, boxes -> insertSectionWithPictures(doc, y / doc.sourceHeight, pictures, textBoxes = boxes) }.sectionId!!
        fun toggle(id: String) = edit { doc, pictures, boxes -> toggleSectionWithPictures(doc, id, pictures, boxes) }
        fun undo() {
            val stamp = session.undoStamp
            assertTrue(session.undo())
            boxSteps.undo(stamp, session, boxes)?.let { boxes = noteTextFieldsWithPlaces(boxes, it) }
            pictureSteps.undo(stamp, session, sheets)?.let(::place)
        }
        fun redo() {
            assertTrue(session.redo())
            boxSteps.redo(session.undoStamp, session, boxes)?.let { boxes = noteTextFieldsWithPlaces(boxes, it) }
            pictureSteps.redo(session.undoStamp, session, sheets)?.let(::place)
        }
        /** The user drags both [id]s to [top] (px of the paper) and [x]. */
        fun drag(id: String, top: Double, x: Double = 0.1) {
            boxes = patchNoteTextField(boxes, id, x = x, y = (top + doc.originY) / doc.sourceHeight, sheetAspect = doc.sourceHeight / doc.sourceWidth)
            sheets = sheets.map { if (it.id == id) it.copy(placement = SheetImagePlacement(x, (top + doc.originY) / doc.sourceWidth, it.placement.width)) else it }
        }
        fun add(id: String, top: Double) {
            boxes = boxes + NoteTextField(id, 1, 0.2, (top + doc.originY) / doc.sourceHeight, 0.3, id, 16, aspect = noteTextFieldSheetAspect(doc.sourceWidth, doc.sourceHeight))
            sheets = sheets + PlacedSheet(id, SheetImagePlacement(0.2, (top + doc.originY) / doc.sourceWidth, 0.3), 0.2)
        }
        fun write(x: Double, y: Double, dx: Double = 0.0, dy: Double = 0.0) {
            val before = doc
            session.beginStroke()
            for (i in 0..3) session.addSample(StrokePoint(x + i * dx, y + i * dy, i * 8.0, 0.5, 0.0, 0.0, "pen"))
            session.endStroke(StrokeStyle(), now)
            // As the tablet does it for the boxes; it leaves a picture's stored numbers alone.
            boxes = noteTextFieldsAfterOriginGrow(boxes, before.sourceWidth, before.sourceHeight, doc.sourceWidth, doc.sourceHeight, doc.originX - before.originX, doc.originY - before.originY)
        }
        private val frame get() = SheetFrame(doc)
        fun box(id: String) = BoxPlace.of(boxes.single { it.id == id }, frame)
        fun picture(id: String) = BoxPlace.of(sheets.single { it.id == id }.placement, frame)
        /** Where both [id]s lie, in px of the paper. */
        fun at(id: String): Pair<Double, Double> {
            // A picture is as wide as its share of the sheet, also on one that grew wider.
            assertTrue(box(id).nearTop(picture(id)) && abs(box(id).left - picture(id).left) < 0.5, "$id: box ${box(id)}, picture ${picture(id)}")
            return box(id).left to box(id).top
        }
        fun shown(id: String): Boolean {
            assertEquals(id in hiddenSectionTextBoxIds(doc), id in hiddenSectionPictureIds(doc))
            return id !in hiddenSectionTextBoxIds(doc)
        }
        fun assertAt(id: String, left: Double, top: Double, what: String = "") { val (x, y) = at(id); assertEquals(left, x, 0.51, "$what: $id left"); assertEquals(top, y, 0.51, "$what: $id top") }
        val state get() = boxes to sheets
    }

    @Test fun whatNobodyMovedGoesBackExactly() {
        val page = Page("up" to 100.0, "low" to 1000.0)
        val start = page.state
        page.insert(600.0)
        val inserted = page.state
        assertNotEquals(start, inserted)
        repeat(2) { page.undo(); assertEquals(start, page.state); page.redo(); assertEquals(inserted, page.state) }
    }

    @Test fun aMoveInThePartTheStepMovedIsKeptAndShifted() {
        val page = Page("low" to 1000.0)
        page.insert(600.0)
        page.assertAt("low", 450.0, 1072.0)
        page.drag("low", 1300.0)
        page.undo(); page.assertAt("low", 90.0, 1228.0, "undo")
        page.redo(); page.assertAt("low", 90.0, 1300.0, "redo")
        page.undo(); page.drag("low", 900.0, 0.3)
        page.redo(); page.assertAt("low", 270.0, 972.0, "moved before the redo")
        page.undo(); page.assertAt("low", 270.0, 900.0, "undo again")
    }

    @Test fun aMoveToThePartTheStepDidNotMoveStays() {
        val page = Page("low" to 1000.0)
        page.insert(600.0)
        page.drag("low", 200.0)
        page.undo(); page.assertAt("low", 90.0, 200.0, "undo")
        page.redo(); page.assertAt("low", 90.0, 200.0, "redo")
        page.undo(); page.drag("low", 300.0)
        page.redo(); page.assertAt("low", 90.0, 300.0, "moved before the redo")
        // Only sideways: the height is still the one of the step.
        val other = Page("low" to 1000.0)
        other.insert(600.0); other.drag("low", 1072.0)
        other.undo(); other.assertAt("low", 90.0, 1000.0, "sideways")
    }

    @Test fun whatWasPutThereSinceFollowsTheSameRule() {
        val page = Page()
        page.insert(600.0)
        page.add("above", 200.0); page.add("below", 1000.0)
        page.undo(); page.assertAt("above", 180.0, 200.0); page.assertAt("below", 180.0, 928.0)
        page.redo(); page.assertAt("above", 180.0, 200.0); page.assertAt("below", 180.0, 1000.0)
    }

    /** A section at 600 with a line at 1260 and "in" in its body, folded and opened again: the undo folds it once more. */
    private fun opened(): Pair<Page, String> {
        val page = Page("in" to 800.0, "low" to 1500.0)
        val id = page.insert(600.0)
        page.insert(1400.0)
        page.toggle(id); assertFalse(page.shown("in"))
        page.toggle(id); assertTrue(page.shown("in"))
        return page to id
    }

    @Test fun whatIsDraggedOutOfAnOpenedSectionStaysOnShow() {
        for (top in listOf(100.0, 1550.0)) {
            val (page, id) = opened()
            val body = page.doc.let { doc -> sectionsOf(doc).let { (it[1].top - it[0].bodyTop) * doc.sourceHeight } }
            page.drag("in", top)
            val there = if (top == 100.0) top else top - body
            repeat(2) {
                page.undo(); assertTrue(page.shown("in"), "$top"); page.assertAt("in", 90.0, there, "undo")
                page.redo(); assertTrue(page.shown("in"), "$top"); page.assertAt("in", 90.0, top, "redo")
            }
            page.undo()
            page.toggle(id); assertTrue(page.shown("in")); page.assertAt("in", 90.0, top, "opened by hand")
        }
    }

    @Test fun whatIsMovedInsideTheOpenedSectionFoldsAwayWithItAndWhatWasPutInStaysOnShow() {
        val (page, id) = opened()
        page.drag("in", 1100.0); page.add("new", 900.0)
        val open = page.state
        page.undo(); assertFalse(page.shown("in")); assertTrue(page.shown("new")); page.assertAt("new", 180.0, 900.0)
        page.redo(); assertTrue(page.shown("in")); assertTrue(page.shown("new")); assertEquals(open, page.state)
        page.undo(); page.toggle(id)
        assertTrue(page.shown("in")); page.assertAt("in", 90.0, 1100.0)
    }

    /** The fold behind it had the box and the picture in their old places: they keep what the user did while the section was open. */
    @Test fun whatIsChangedInTheOpenedSectionKeepsThatBehindTheFoldToo() {
        for (sideways in listOf(false, true)) {
            val (page, _) = opened()
            val old = page.box("in").top
            page.drag("in", if (sideways) old else 1100.0, 0.05)
            page.boxes = page.boxes.map { if (it.id == "in") it.copy(width = 0.5) else it }
            page.sheets = page.sheets.map { if (it.id == "in") it.copy(placement = it.placement.copy(width = 0.5)) else it }
            val open = page.state; val places = page.box("in") to page.picture("in")
            fun same(what: String) {
                assertTrue(page.shown("in"), what)
                assertTrue(page.box("in").near(places.first) && page.picture("in").near(places.second), "$what: ${page.box("in")}, ${page.picture("in")}, not $places")
                assertEquals(open.first.last().y, page.boxes.last().y, 1e-6, "$what: low")
            }
            repeat(2) {
                page.undo(); assertFalse(page.shown("in")); page.undo(); same("undo")
                page.redo(); assertFalse(page.shown("in")); page.redo(); same("redo")
            }
        }
    }

    /** Sections, some inside others, folded and opened in any order until all are open; then moved anywhere, and every step undone and redone. */
    @Test fun aMoveOutlivesAnyNumberOfFoldsAtItsHeight() {
        var moved = 0; var elsewhere = 0
        for (seed in 1..900) {
            val random = kotlin.random.Random(seed)
            val page = Page(ink = (0 until 6).map { line(0.05 + it * 0.15) } + if (seed % 3 == 0) listOf(margin(0.02, 0.93)) else emptyList())
            for (y in listOf(270.0, 810.0, 1350.0)) page.insert(y)
            val inside = random.nextDouble(0.25, 0.95)
            if (seed % 2 == 0 && insertSubsectionWithPictures(page.doc, inside).changed) page.edit { doc, pictures, boxes -> insertSubsectionWithPictures(doc, inside, pictures, textBoxes = boxes) }
            val bands = sectionsOf(page.doc).map { it.top * page.doc.sourceHeight to it.bodyTop * page.doc.sourceHeight }.sortedBy { it.first }
            fun home(y: Double) = bands.indexOfLast { it.first <= y }.takeIf { it >= 0 && y >= bands[it].second }
            fun spot(): Double { while (true) { val y = random.nextDouble(5.0, page.doc.sourceHeight - 200); if (home(y) != null) return y } }
            for (id in listOf("one", "two", "still")) page.add(id, spot())
            fun places() = page.boxes.associate { it.id to page.box(it.id) } + page.sheets.associate { "${it.id} picture" to page.picture(it.id) }
            val layout = Triple(places(), page.doc.sourceHeight, page.doc.strokes.map { it.bounds().toList() })
            var steps = 0
            fun toggle(id: String) { page.toggle(id); steps++ }
            repeat(1 + random.nextInt(6)) { toggle(sectionsOf(page.doc).random(random).id) }
            while (true) toggle((sectionsOf(page.doc).firstOrNull { it.collapsed } ?: break).id)
            fun near(a: Map<String, BoxPlace>, b: Map<String, BoxPlace>) = a.all { (id, at) -> at.near(b.getValue(id)) }
            // An empty body opens one px high: such a page really is another one.
            if (page.doc.sourceHeight != layout.second || !near(layout.first, places())) continue
            for (id in listOf("one", "two")) { val was = home(page.box(id).top); page.drag(id, spot()); moved++; if (home(page.box(id).top) != was) elsewhere++ }
            val meant = places()
            repeat(2) {
                repeat(steps) { page.undo() }; assertTrue(near(meant, places()), "seed $seed undone: $meant, ${places()}")
                repeat(steps) { page.redo() }; assertTrue(near(meant, places()), "seed $seed redone: $meant, ${places()}")
            }
        }
        assertTrue(moved > 200 && elsewhere > 100, "$moved $elsewhere")
    }

    /** Put into a section that is folded away in the steps undone: shown meanwhile, and back where the user put it. */
    @Test fun whatIsShownForWantOfItsPlaceKeepsItsHome() {
        val page = Page(ink = listOf(line(0.1), line(0.45), line(0.8)))
        val one = page.insert(300.0); val two = page.insert(1100.0)
        val body = sectionsOf(page.doc).first { it.id == one }.bodyTop * page.doc.sourceHeight
        page.add("b", sectionsOf(page.doc).first { it.id == two }.bodyTop * page.doc.sourceHeight + 200)
        page.toggle(one); page.toggle(two); page.toggle(one); page.toggle(two)
        page.drag("b", body + 60)
        repeat(3) { page.undo() }
        assertTrue(page.shown("b"))
        page.undo(); page.assertAt("b", 90.0, body + 60, "undone")
        repeat(4) { page.redo() }; page.assertAt("b", 90.0, body + 60, "redone")
    }

    @Test fun aWidthAtTheLimitIsKept() {
        for (width in listOf(0.12, 0.92, 0.5)) for (grown in listOf(false, true)) {
            val page = Page("low" to 1000.0)
            page.insert(600.0)
            if (grown) page.write(0.96, 0.4, dx = 0.02)
            page.boxes = page.boxes.map { it.copy(x = 0.05, width = width) }
            page.sheets = page.sheets.map { it.copy(placement = it.placement.copy(x = 0.05, width = width)) }
            val wide = page.box("low").width
            // The stroke that made the sheet wider: the paper stays.
            if (grown) page.undo()
            assertEquals(wide, page.box("low").width, 0.51, "$width, $grown")
            // Behind the insert the sheet is the narrow one again: a box can be no wider than its share of that.
            page.undo(); assertEquals(minOf(wide, 0.92 * 900.0), page.box("low").width, 0.51, "$width, $grown, undo")
            if (!grown) assertEquals(wide, page.picture("low").width, 0.51, "$width, undo, picture")
            page.redo(); assertEquals(wide, page.box("low").width, 0.51, "$width, $grown, redo")
        }
    }

    @Test fun aBoxOfManyLinesIsWhollyOnThePageAfterTheUndo() {
        val page = Page("low" to 1000.0, ink = listOf(margin(0.01, 0.9)))
        val id = page.insert(200.0); page.insert(900.0); page.toggle(id)
        val height = 5 * 24.0 + 8
        page.boxes = page.boxes.map { it.copy(text = "1\n2\n3\n4\n5") }
        val top = page.doc.sourceHeight - height
        page.drag("low", top)
        page.undo(); assertEquals(page.doc.sourceHeight - height, page.box("low").top, 0.51)
        page.redo(); assertEquals(top, page.box("low").top, 0.51)
    }

    /** Between the undo of a fold and its redo. */
    @Test fun aRedoOfAFoldLeavesOnShowWhatWasTakenOutOrPutIn() {
        val page = Page("in" to 800.0, "out" to 200.0)
        val id = page.insert(600.0); page.insert(1400.0)
        page.toggle(id); page.undo()
        page.drag("in", 100.0); page.drag("out", 900.0)
        page.redo()
        assertTrue(page.shown("in")); page.assertAt("in", 90.0, 100.0); assertTrue(page.shown("out")); page.assertAt("out", 90.0, 900.0)
        page.undo(); assertTrue(page.shown("out")); page.assertAt("out", 90.0, 900.0)
    }

    /** Its section is nowhere on that page: nothing may be folded away into it. */
    @Test fun withoutAnEdgeItStaysWhereTheUserPutIt() {
        val sheet = SheetFrame(900.0, 1800.0, 0.0, 0.0)
        val (page, _) = opened()
        val turns = page.boxTurns()
        val place = BoxPlace(90.0, 900.0, 270.0)
        fun over(folds: Set<String>, turns: SectionTurns) = placeOverStep(place, SectionTurns.Landing(place.top), null, null, null, null, false, null, 32.0, turns, true, folds, sheet, sheet)
        assertEquals(place, over(emptySet(), turns).place); assertEquals(null, over(emptySet(), turns).fold)
        assertNotEquals(null, over(sectionsOf(page.doc).mapTo(HashSet()) { it.id }, turns).fold)
        assertEquals(place, over(emptySet(), SectionTurns.NONE).place)
    }
    private fun Page.boxTurns(): SectionTurns { val id = sectionsOf(doc).first().id; return toggleSectionWithPictures(toggleSectionWithPictures(doc, id).document, id).turns }

    /** Growth between the step and its undo, by a stroke that is undone first; the tablet's page is the old small one again then. */
    @Test fun thePlacesAreRightWhenThePageGrewMeanwhile() {
        val grows = listOf<Pair<String, Page.() -> Unit>>(
            "bottom" to { write(0.3, 0.97, dy = 0.01) }, "top" to { write(0.3, 0.03, dy = -0.01) },
            "left" to { write(0.04, 0.4, dx = -0.02) }, "right" to { write(0.96, 0.4, dx = 0.02) },
        )
        for ((name, grow) in grows) {
            val page = Page("low" to 1000.0, "far" to 1100.0, "up" to 300.0)
            val start = page.state
            page.insert(600.0)
            val sheet = SheetFrame(page.doc)
            page.grow()
            assertNotEquals(sheet, SheetFrame(page.doc), name)
            val moved = page.boxes.map { it.id to page.box(it.id).top }
            assertEquals(listOf(1072.0, 1172.0, 300.0), moved.map { Math.round(it.second).toDouble() }, "$name: the paper kept them")
            page.drag("far", 1400.0, 0.3); page.drag("up", 200.0, 0.3)
            val left = page.box("far").left
            page.undo(); page.undo()
            assertEquals(start.first.first(), page.boxes.first(), name); assertEquals(start.second.first(), page.sheets.first(), name)
            page.assertAt("far", left, 1328.0, name); page.assertAt("up", left, 200.0, name)
            assertEquals(270.0, page.picture("far").width, 0.01, "$name: moved, not widened")
            page.redo()
            assertEquals(1072.0, page.box("low").top, 0.51, name)
            page.assertAt("far", left, 1400.0, "$name, redo"); page.assertAt("up", left, 200.0, "$name, redo")
        }
    }

    @Test fun nothingLandsOutsideThePage() {
        val page = Page("low" to 1000.0)
        page.insert(600.0)
        page.write(0.3, 0.97, dy = 0.01)
        val tall = page.doc.sourceHeight
        page.drag("low", tall - 60.0)
        page.undo(); page.undo()
        assertEquals(1800.0, page.doc.sourceHeight)
        assertTrue(page.box("low").top + 32.0 <= 1800.5 && page.picture("low").top + 54.0 <= 1800.5, "${page.box("low")}, ${page.picture("low")}")
        assertTrue(page.box("low").top > 1700.0)
    }

    /** The fold leaves the page longer than what it took away: what is dragged to its end has no such place on the open page. */
    @Test fun aFoldBesideAMarginLineKeepsTheRule() {
        val page = Page("in" to 400.0, "low" to 1300.0, ink = listOf(margin(0.01, 0.9)))
        val id = page.insert(200.0); page.insert(900.0)
        val open = page.state
        val low = page.box("low").top
        page.toggle(id)
        assertFalse(page.shown("in"))
        val folded = page.doc.sourceHeight; val body = low - page.box("low").top
        assertTrue(body > 300.0 && folded >= page.doc.strokes.single().bounds()[3] * folded + 100.0, "$body, $folded")
        page.undo(); assertEquals(open, page.state); page.redo()
        val sheet = page.doc.sourceHeight
        page.drag("low", folded - 60.0)
        repeat(2) {
            page.undo()
            assertTrue(page.shown("in"))
            for (at in listOf(page.box("low").top + 32.0, page.picture("low").top + 54.0)) assertTrue(at <= page.doc.sourceHeight + 0.5 && at > page.doc.sourceHeight - 60.0, "$at on ${page.doc.sourceHeight}")
            page.redo()
            assertEquals(sheet, page.doc.sourceHeight); page.assertAt("low", 90.0, folded - 60.0, "redo")
        }
        // In the part that moves, with room for it: the move is kept and shifted.
        page.drag("low", 1000.0)
        page.undo(); page.assertAt("low", 90.0, 1000.0 + body, "undo")
        page.redo(); page.assertAt("low", 90.0, 1000.0, "redo")
    }

    /** Only the entry of what was moved changes, with the two fields it always had; fields of other programs stay. */
    @Test fun theFoldedBodyInTheFileKeepsItsFormat() {
        val (page, _) = opened()
        page.undo()
        val before = page.doc.extras.stringify()
        page.redo(); page.undo()
        assertEquals(before, page.doc.extras.stringify())
        page.redo(); page.drag("in", 1000.0); page.undo()
        val number = Regex("\"y\":[0-9.eE+-]+")
        assertNotEquals(before, page.doc.extras.stringify())
        assertEquals(before.replace(number, "y"), page.doc.extras.stringify().replace(number, "y"))
    }

    /** The turns of every kind of step against the places the engine itself gives the boxes, there and back. */
    @Test fun theTurnsAreWhatTheEngineDoes() {
        val kinds = HashMap<String, Int>()
        for (seed in 1..400) {
            val random = Random(seed)
            var doc = newInkDocument("Seite", "dots", now).copy(sourceWidth = 900.0, sourceHeight = 2400.0, strokes = List(8) { line(random.nextDouble(0.02, 0.98)) } + if (seed % 3 == 0) listOf(margin(random.nextDouble(0.0, 0.4), random.nextDouble(0.6, 1.0))) else emptyList(), originX = 0.0, originY = if (seed % 2 == 0) 0.0 else 200.0)
            var boxes = List(8) { NoteTextField("b$it", 1, 0.2, random.nextDouble(0.0, 0.95), 0.3, "", 16, aspect = 2400.0 / 900.0) }
            repeat(12) {
                val spans = sectionTextBoxSpans(boxes, doc.sourceWidth, doc.sourceHeight)
                val bands = sectionsOf(doc); val id = bands.randomOrNull(random)?.id ?: ""
                val kind = listOf("insert", "sub", "toggle", "toggle", "resize", "header", "reorder", "remove", "merge").random(random)
                val edit = when (kind) {
                    "insert" -> insertSectionWithPictures(doc, random.nextDouble(0.0, 0.95), textBoxes = spans)
                    "sub" -> insertSubsectionWithPictures(doc, random.nextDouble(0.0, 0.95), textBoxes = spans)
                    "toggle" -> toggleSectionWithPictures(doc, id, textBoxes = spans)
                    "resize" -> resizeSectionBodyWithPictures(doc, id, random.nextDouble(-300.0, 300.0), textBoxes = spans)
                    "header" -> moveSectionHeaderWithPictures(doc, id, random.nextDouble(-300.0, 300.0), textBoxes = spans)
                    "reorder" -> reorderSectionWithPictures(doc, id, random.nextInt(4), textBoxes = spans)
                    "remove" -> if (random.nextInt(3) == 0) removeSectionWithPictures(doc, id, textBoxes = spans) else return@repeat
                    else -> if (random.nextInt(3) == 0) mergeSectionsWithPictures(doc, bands.shuffled(random).take(2).map { it.id }, textBoxes = spans) else return@repeat
                }
                if (!edit.changed) return@repeat
                kinds.merge(kind, 1, Int::plus)
                val from = SheetFrame(doc); val to = SheetFrame(edit.document)
                val taken = if (kind == "toggle") sectionsOf(edit.document).find { it.id == id }?.hidden?.heightPx ?: 0.0 else 0.0
                if (taken > 0 && to.height > from.height - taken + 1) kinds.merge("a fold that leaves the page longer", 1, Int::plus)
                val next = noteTextFieldsAfterSectionMoves(boxes, edit.textBoxMoves, to.width, to.height)
                val hidden = hiddenSectionTextBoxIds(doc)
                for ((old, new) in boxes zip next) {
                    if (old.id in hidden) continue
                    val a = BoxPlace.of(old, from).top; val b = BoxPlace.of(new, to).top
                    val there = edit.turns.land(a, back = false)
                    if (old.id in edit.hiddenTextBoxes) {
                        fun find(list: List<ch.fasrv.fanotes.ink.InkSection>): Pair<String, Double>? = list.firstNotNullOfOrNull { s -> s.hidden?.let { h -> h.textBoxes.firstOrNull { it.id == old.id }?.let { s.id to it.y } ?: find(h.sections) } }
                        val (section, y) = find(sectionsOf(edit.document))!!
                        assertEquals(section, there.section, "seed $seed, $kind"); assertEquals(y, there.at, 1e-3, "seed $seed, $kind")
                        continue
                    }
                    assertEquals(null, there.section, "seed $seed, $kind")
                    assertEquals(b, there.top, 0.6, "seed $seed, $kind: ${old.id}")
                    val back = edit.turns.land(there.top, back = true)
                    assertTrue(back.section == null && abs(back.top - a) < 0.1, "seed $seed, $kind back: $a, $back")
                }
                doc = edit.document; boxes = next
            }
        }
        for (kind in listOf("insert", "sub", "toggle", "resize", "header", "reorder", "remove", "merge", "a fold that leaves the page longer")) assertTrue((kinds[kind] ?: 0) > 20, "$kinds")
    }
}
