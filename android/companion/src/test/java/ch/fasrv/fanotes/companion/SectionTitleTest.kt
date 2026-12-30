package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.noteTextFieldTopPx
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.HiddenSectionInk
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.hiddenSectionTextBoxIds
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.withSections
import ch.fasrv.fanotes.json.stringify
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Dissolving and merging sections in Kanti+: no typed title is ever lost and nothing moves. A title that goes stays in
 * its place as a text box. Positions are on the paper (from the page's origin), so a grown page changes none of them.
 * Synthetic notes only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SectionTitleTest {
    private val apps = OpenedApps()
    private lateinit var fixture: ReaderFixture
    private lateinit var model: CompanionModel

    @After fun release() = apps.release()

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun open(name: String, doc: InkDocument? = null, boxes: List<NoteTextField> = emptyList(), picture: Double? = null): NoteEditorController {
        if (doc != null) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            AppLanguage.install(app)
            fixture = ReaderFixture(app)
            fixture.writeInkNote(name, if (picture == null) "Text\n" else "Text\n\n<!-- fanotes-worksheet:pic1 -->\n", doc, boxes)
            if (picture != null) fixture.write(
                ".fanotes/worksheets/pic1.json",
                """{"id":"pic1","kind":"image","sourceRelativePath":".fanotes/worksheets/pic1.png","placement":{"x":0.1,"y":$picture,"width":0.5},"aspect":0.75,"updatedAt":"2026-12-01T08:00:00.000Z"}""",
            )
            model = apps.add(fixture.model())
        }
        val editor = fixture.open(model, "$name.md")
        val start = System.currentTimeMillis()
        while (!editor.sectionWorkIdle && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(10) }
        assertTrue(editor.sectionsEnabled)
        return editor
    }

    private fun reopen(editor: NoteEditorController, name: String): NoteEditorController {
        assertTrue(runBlocking { editor.close() })
        idle()
        return open(name)
    }

    // ---- synthetic pages: sheet 900 × 1800 ----------------------------------------------------------------------

    // Section a: header 90–162 px; b: header 900–972.
    private fun titled(a: String = "Zellen", b: String = "Teilung") = withSections(
        SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3), SectionFixtures.strokeOf(0.7, 5))),
        listOf(InkSection("a", 0.05, 0.09, title = a, left = 0.1, width = 0.8), InkSection("b", 0.5, 0.54, title = b, left = 0.1, width = 0.8)),
    )

    private fun withSubsection() = withSections(
        SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3), SectionFixtures.strokeOf(0.45, 4), SectionFixtures.strokeOf(0.8, 5))),
        listOf(
            InkSection("a", 0.05, 0.09, title = "Eins"),
            InkSection("b", 0.3, 0.34, title = "Zwei"),
            InkSection("s", 0.5, 0.53, parentId = "b", title = "Unter"),
            InkSection("c", 0.65, 0.69, title = "Drei"),
        ),
    )

    // c is folded (header 360–432 px, two strokes inside), d below it is open.
    private fun folded() = withSections(
        SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.8, 5))),
        listOf(
            InkSection("c", 0.2, 0.24, title = "Alt", collapsed = true, left = 0.1, width = 0.8,
                hidden = HiddenSectionInk(900.0, 300.0, listOf(SectionFixtures.stroke(0.1), SectionFixtures.stroke(0.5)))),
            InkSection("d", 0.6, 0.64, title = "Rest", left = 0.1, width = 0.8),
        ),
    )

    private fun box(id: String, y: Double, text: String) = NoteTextField(id, 0, 0.3, y, 0.3, text, 16, updatedAt = 1_780_000_000_000L, aspect = 2.0)

    private fun ownBoxes() = listOf(box("up", 0.05, "Up"), box("low", 0.8, "Low"))

    // ---- what is on the paper ------------------------------------------------------------------------------------

    private fun NoteEditorController.doc() = session!!.document
    private fun NoteEditorController.ids() = sectionsOf(doc()).map { it.id }
    private fun px(value: Double) = Math.round(value)
    private fun NoteEditorController.ink() = doc().let { doc ->
        doc.strokes.map { s -> (0 until s.pointCount).map { px(s.x(it) * doc.sourceWidth - doc.originX) to px(s.y(it) * doc.sourceHeight - doc.originY) } }
    }
    private fun NoteEditorController.place(field: NoteTextField) = doc().let { doc ->
        listOf(field.text, px(field.x * doc.sourceWidth - doc.originX), px(noteTextFieldTopPx(field, doc.sourceWidth, doc.sourceHeight) - doc.originY), px(field.width * doc.sourceWidth), field.fontSize, field.color, field.bold)
    }
    private fun NoteEditorController.field(text: String) = textFields.single { it.text == text }
    private fun NoteEditorController.at(text: String) = place(field(text))
    private fun NoteEditorController.boxTexts() = textFields.map { it.text }.sorted()
    private fun NoteEditorController.own(vararg texts: String) = textFields.filter { it.text in texts }.map { place(it) }.sortedBy { it[0] as String }
    private fun NoteEditorController.stored() = doc().extras["sections"]?.stringify()
    private fun NoteEditorController.bands() = doc().let { doc ->
        sectionsOf(doc).map { listOf(it.id, it.title, px(it.left * doc.sourceWidth - doc.originX), px(it.width * doc.sourceWidth - doc.originX), px(it.top * doc.sourceHeight - doc.originY), it.collapsed) }
    }
    private fun bandTitles(sections: List<InkSection>): List<String> = sections.flatMap { listOf(it.title) + bandTitles(it.hidden?.sections.orEmpty()) }.filter { it.isNotEmpty() }

    // ---- what the user does --------------------------------------------------------------------------------------

    private fun NoteEditorController.line(x: Double, step: Double, y: Double, dy: Double, points: Int) {
        val ink = session!!
        ink.beginStroke()
        for (i in 0 until points) ink.addSample(StrokePoint(x + i * step, y + i * dy, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        ink.endStroke(StrokeStyle(color = "#202333", baseWidth = 3.0, pressureEnabled = false), isoNow())
        inkChanged()
    }
    private fun NoteEditorController.draw(y: Double) = line(0.3, 0.02, y, 0.001, 7)
    private fun NoteEditorController.pastRight() = line(0.96, 0.02, 0.2, 0.001, 5)
    private fun NoteEditorController.pastLeft() = line(0.04, -0.02, 0.2, 0.001, 5)
    private fun NoteEditorController.pastBottom() = line(0.3, 0.02, 0.97, 0.02, 5)
    private fun NoteEditorController.pastTop() = line(0.3, 0.02, 0.03, -0.02, 5)

    private fun NoteEditorController.eraseLast() {
        val ink = session!!
        ink.beginErase()
        assertTrue(ink.erase(ink.document.strokes.last().points, 4.0, isoNow()))
        ink.endErase()
        inkChanged()
    }

    private fun NoteEditorController.type(text: String, x: Double, y: Double) {
        placeTextField(x, y)
        setTextFieldText(selectedTextField!!, text)
        selectTextField(null)
    }

    private fun NoteEditorController.merge(vararg ids: String) {
        beginSectionMerge()
        ids.forEach(::toggleMergePick)
        commitSectionMerge()
    }

    // ---- a mis-tap: dissolve or merge, then undo at once ----------------------------------------------------------

    private fun misTap(name: String, doc: InkDocument, saved: Boolean, act: NoteEditorController.() -> Unit) {
        val editor = open(name, doc, ownBoxes())
        val bands = editor.stored()
        val ink = editor.ink()
        val boxes = editor.textFields.map { editor.place(it) }
        assertFalse(editor.canUndo)
        editor.act()
        val after = Triple(editor.stored(), editor.ink(), editor.textFields.map { editor.place(it) })
        assertTrue(editor.canUndo)
        // The autosave may run in between.
        if (saved) assertTrue(runBlocking { editor.save() })
        editor.undo()
        assertEquals(bands, editor.stored())
        assertEquals(ink, editor.ink())
        assertEquals(boxes, editor.textFields.map { editor.place(it) })
        assertFalse(editor.canUndo)
        assertTrue(editor.canRedo)
        editor.redo()
        assertEquals(after, Triple(editor.stored(), editor.ink(), editor.textFields.map { editor.place(it) }))
        editor.undo()
        val again = reopen(editor, name)
        assertEquals(bands, again.stored())
        assertEquals(ink, again.ink())
        assertEquals(boxes, again.textFields.map { again.place(it) })
    }

    @Test fun aMisTapOnAnOpenSectionIsTakenBack() = misTap("Tap", titled(), saved = false) { removeSection("a") }
    @Test fun aMisTapIsTakenBackAfterTheAutosaveToo() = misTap("TapSaved", titled(), saved = true) { removeSection("a") }
    @Test fun aMisTapOnAMergeIsTakenBack() = misTap("TapMerge", withSubsection(), saved = false) { merge("a", "b", "c") }
    @Test fun aMisTapOnAFoldedSectionIsTakenBack() = misTap("TapFolded", folded(), saved = false) { removeSection("c") }
    @Test fun aMisTapOnAFoldedSectionIsTakenBackAfterTheAutosaveToo() = misTap("TapFoldedSaved", folded(), saved = true) { removeSection("c") }

    @Test fun theTitleStaysAsABoxWhereItsHeaderWas() {
        val editor = open("Place", titled(), ownBoxes())
        val ink = editor.ink()
        val own = editor.own("Up", "Low")
        editor.removeSection("a")
        assertEquals(listOf("b"), editor.ids())
        // Beside the arrow, in the middle of the header that went: 0.1 × 900 + 78 and 126 − 18.
        assertEquals(listOf("Zellen", 168L, 108L, 288L, 20, null, true), editor.at("Zellen"))
        assertEquals(own, editor.own("Up", "Low"))
        assertEquals(ink, editor.ink())
        val again = reopen(editor, "Place")
        assertEquals(listOf("b"), again.ids())
        assertEquals(listOf("Low", "Up", "Zellen"), again.boxTexts())
    }

    @Test fun aMergeKeepsEveryTitleThatGoesAlsoOfSubsections() {
        val editor = open("Merge", withSubsection())
        val ink = editor.ink()
        editor.merge("a", "b", "c")
        assertEquals(listOf("a"), editor.ids())
        assertEquals(listOf("Drei", "Unter", "Zwei"), editor.boxTexts())
        assertEquals(558L, editor.at("Zwei")[2])
        assertEquals(909L, editor.at("Unter")[2])
        assertEquals(1188L, editor.at("Drei")[2])
        assertEquals(ink, editor.ink())
    }

    @Test fun aFoldedParentKeepsTheTitleOfTheSubsectionInsideIt() {
        val editor = open("Parent", SectionOps.toggle(withSubsection(), "b", emptyList())!!.document)
        val bands = editor.bands()
        editor.removeSection("b")
        assertEquals(listOf("a", "c"), editor.ids())
        assertEquals(listOf("Unter", "Zwei"), editor.boxTexts())
        assertEquals(558L, editor.at("Zwei")[2])
        assertEquals(909L, editor.at("Unter")[2])
        editor.undo()
        assertEquals(bands, editor.bands())
        assertEquals(emptyList<String>(), editor.boxTexts())
    }

    @Test fun anUntitledSectionIsTakenBackAndNotTheStrokeBeforeIt() {
        val editor = open("Empty", titled(a = ""))
        editor.draw(0.3)
        val bands = editor.stored()
        val ink = editor.ink()
        editor.removeSection("a")
        assertEquals(emptyList<String>(), editor.boxTexts())
        editor.undo()
        assertEquals(bands, editor.stored())
        assertEquals(ink, editor.ink())
    }

    // ---- the reviewer's cases ------------------------------------------------------------------------------------

    private fun savedAsShown(editor: NoteEditorController, name: String) {
        val boxes = editor.textFields.map { editor.place(it) }
        val bands = editor.bands()
        val ink = editor.ink()
        val again = reopen(editor, name)
        assertEquals(boxes, again.textFields.map { again.place(it) })
        assertEquals(bands, again.bands())
        assertEquals(ink, again.ink())
    }

    @Test fun writingAtTheLeftMarginAfterADissolveThenUndoAndRedoMovesNothing() {
        val editor = open("LeftGrow", titled(), ownBoxes())
        val first = editor.bands()
        val own = editor.textFields.map { editor.place(it) }
        editor.removeSection("a")
        val boxes = editor.textFields.map { editor.place(it) }
        val bands = editor.bands()
        val ink = editor.ink()
        editor.pastLeft()
        assertTrue(editor.doc().originX > 0)
        val written = editor.ink()
        fun same() {
            assertEquals(boxes, editor.textFields.map { editor.place(it) })
            assertEquals(bands, editor.bands())
        }
        same()
        editor.undo(); same(); assertEquals(ink, editor.ink())
        editor.undo(); assertEquals(first, editor.bands()); assertEquals(own, editor.textFields.map { editor.place(it) }); assertEquals(ink, editor.ink())
        editor.redo(); same(); assertEquals(ink, editor.ink())
        editor.redo(); same(); assertEquals(written, editor.ink())
        savedAsShown(editor, "LeftGrow")
    }

    @Test fun aBoxTypedOnPaperThatGrewAtTheBottomStaysThereThroughUndo() {
        val editor = open("BottomGrow", titled())
        editor.removeSection("a")
        editor.draw(0.95)
        editor.type("Below", 300.0, editor.doc().sourceHeight - 60)
        val below = editor.at("Below")
        repeat(2) {
            editor.undo()
            assertEquals(below, editor.at("Below"))
            assertTrue(noteTextFieldTopPx(editor.field("Below"), editor.doc().sourceWidth, editor.doc().sourceHeight) < editor.doc().sourceHeight)
        }
        editor.draw(0.3)
        assertEquals(below, editor.at("Below"))
        // The dissolve was undone with its box; the stroke drawn since ended its redo.
        assertEquals(listOf("a", "b"), editor.ids())
        assertEquals(listOf("Below"), editor.boxTexts())
        savedAsShown(editor, "BottomGrow")
    }

    @Test fun aBoxTypedOnPaperThatGrewAtTheRightKeepsItsPlaceThroughUndoAndRedo() {
        val editor = open("RightGrow", titled())
        editor.removeSection("a")
        editor.pastRight()
        editor.type("Right", editor.doc().sourceWidth - 100, 1000.0)
        val typed = editor.at("Right")
        val title = editor.at("Zellen")
        for ((step, dissolved) in listOf(editor::undo to true, editor::undo to false, editor::undo to false, editor::redo to true, editor::redo to true, editor::redo to true)) {
            step()
            assertEquals(typed, editor.at("Right"))
            if (dissolved) assertEquals(title, editor.at("Zellen")) else assertEquals(listOf("Right"), editor.boxTexts())
        }
        savedAsShown(editor, "RightGrow")
    }

    @Test fun aSectionFoldedAboveTheTitleBoxHidesItAgainOnRedo() {
        val editor = open("FoldAbove", titled())
        editor.removeSection("b")
        val title = editor.at("Teilung")
        val id = editor.field("Teilung").id
        editor.toggleSection("a")
        assertEquals(emptyList<String>(), editor.boxTexts())
        editor.undo()
        assertEquals(title, editor.at("Teilung"))
        editor.undo()
        assertEquals(emptyList<String>(), editor.boxTexts())
        assertEquals(listOf("a", "b"), editor.ids())
        repeat(2) { editor.redo() }
        assertEquals(setOf(id), hiddenSectionTextBoxIds(editor.doc()))
        editor.toggleSection("a")
        assertEquals(title, editor.at("Teilung"))
        assertEquals(listOf("a"), editor.ids())
        savedAsShown(editor, "FoldAbove")
    }

    @Test fun aSectionInsertedAboveTheTitleBoxMovesItTheSameWayOnRedo() {
        val editor = open("InsertAbove", titled())
        editor.removeSection("b")
        editor.placeSection(0.3, false)
        val moved = editor.at("Teilung")
        val bands = editor.bands()
        repeat(2) { editor.undo() }
        repeat(2) { editor.redo() }
        assertEquals(moved, editor.at("Teilung"))
        assertEquals(bands, editor.bands())
        savedAsShown(editor, "InsertAbove")
    }

    // ---- every other step, in every order ------------------------------------------------------------------------

    private enum class Kind { OPEN, MERGE, FOLDED }
    private enum class Other { NOTHING, STROKE, ERASER, INSERT, FOLD, RIGHT, LEFT, BOTTOM, TOP, BOX, TITLE, EDGES }

    /** U and R in turns, so every depth is reached from both sides. */
    private val walk = "URURUURRUUURRRURUUUURRRRUURUURRR"

    /** Everything on the paper. A header of the full width stays on the edges of a sheet that grows. */
    private fun NoteEditorController.all() = Triple(
        ink(), textFields.filter { it.text != "Late" }.map { place(it) }.sortedBy { it[0] as String },
        doc().let { doc -> sectionsOf(doc).map { listOf(it.id, it.title, if (it.left == 0.0) "edge" else px(it.left * doc.sourceWidth - doc.originX), if (it.width == 1.0) "edge" else px(it.width * doc.sourceWidth - doc.originX), px(it.top * doc.sourceHeight - doc.originY), it.collapsed) } },
    )

    private fun runs(kind: Kind) {
        for (other in Other.entries) {
            val where = "$kind, $other"
            val name = "Walk$kind$other"
            val doc = when (kind) { Kind.OPEN -> titled(); Kind.MERGE -> withSubsection(); Kind.FOLDED -> folded() }
            val editor = open(name, doc, ownBoxes())
            val survivor = when (kind) { Kind.OPEN -> "b"; Kind.MERGE -> "a"; Kind.FOLDED -> "d" }
            val states = mutableListOf(editor.all())
            when (kind) { Kind.OPEN -> editor.removeSection("a"); Kind.MERGE -> editor.merge("a", "b", "c"); Kind.FOLDED -> editor.removeSection("c") }
            states += editor.all()
            when (other) {
                Other.NOTHING -> {}
                Other.STROKE -> editor.draw(0.35)
                Other.ERASER -> editor.eraseLast()
                Other.INSERT -> editor.placeSection(0.95, false)
                Other.FOLD -> editor.toggleSection(survivor)
                Other.RIGHT -> editor.pastRight()
                Other.LEFT -> editor.pastLeft()
                Other.BOTTOM -> editor.pastBottom()
                Other.TOP -> editor.pastTop()
                Other.BOX -> editor.type("Late", 300.0, 1600.0)
                Other.TITLE -> editor.setSectionTitle(survivor, "Neu")
                Other.EDGES -> editor.setSectionEdges(survivor, 0.2, 0.7)
            }
            // A box somebody types is no step of the page.
            if (other != Other.NOTHING && other != Other.BOX) { assertFalse(where, editor.all() == states.last()); states += editor.all() }
            val late = if (other == Other.BOX) editor.at("Late") else null
            var at = states.size - 1
            fun check(page: NoteEditorController, step: String) {
                assertEquals("$where, $step", states[at], page.all())
                // Folded again, the 300 px of the body above it are gone: it goes along with the strokes beside it.
                val shift = if (kind == Kind.FOLDED && at == 0) 300L else 0L
                if (late != null) assertEquals("$where, $step", late.mapIndexed { i, value -> if (i == 2) (value as Long) - shift else value }, page.at("Late"))
            }
            check(editor, "")
            walk.forEachIndexed { index, step ->
                if (step == 'U') { editor.undo(); at = maxOf(0, at - 1) } else { editor.redo(); at = minOf(states.size - 1, at + 1) }
                check(editor, walk.take(index + 1))
                assertEquals("$where, ${walk.take(index + 1)}", (at > 0) to (at < states.size - 1), editor.canUndo to editor.canRedo)
            }
            // Saved and opened again.
            val again = reopen(editor, name)
            check(again, "reopened")
            assertTrue(runBlocking { again.close() })
        }
    }

    @Test fun undoAndRedoAroundAnOpenDissolveLoseAndMoveNothing() = runs(Kind.OPEN)
    @Test fun undoAndRedoAroundAMergeLoseAndMoveNothing() = runs(Kind.MERGE)
    @Test fun undoAndRedoAroundAFoldedDissolveLoseAndMoveNothing() = runs(Kind.FOLDED)

    // ---- what ends the pending step, and old redo steps ----------------------------------------------------------

    /** Whatever else happens after a dissolve: its undo brings the band back, and what was done to a box is never lost. */
    @Test fun aDissolveIsTakenBackAfterAnyOtherChangeAndNothingDoneToABoxIsLost() {
        val changes = listOf<Triple<String, Boolean, NoteEditorController.() -> Unit>>(
            Triple("moved", true) { moveTextField(field("Zellen").id, ch.fasrv.fanotes.desk.NoteLinkPoint(1, 0.5, 0.3)) },
            Triple("recoloured", true) { restyleTextField(field("Zellen").id, setColor = true, color = "#1d4ed8") },
            Triple("resized", true) { resizeTextField(field("Zellen").id, 0.5) },
            Triple("typed", true) { setTextFieldText(field("Zellen").id, "Zellen und Gewebe") },
            Triple("deleted", false) { deleteTextField(field("Up").id) },
            Triple("a title", false) { setSectionTitle("b", "Teilung 2") },
            Triple("edges", false) { setSectionEdges("b", 0.2, 0.7) },
        )
        for ((what, touched, change) in changes) {
            val editor = open("End ${what.replace(' ', '_')}", titled(), ownBoxes())
            val first = editor.stored()
            editor.removeSection("a")
            val made = editor.field("Zellen").id
            editor.change()
            val boxes = editor.textFields.map { editor.place(it) }
            val bands = editor.stored()
            var steps = 0
            while (editor.canUndo) { editor.undo(); steps++ }
            assertEquals(what, if (what == "a title" || what == "edges") 2 else 1, steps)
            assertEquals(what, first, editor.stored())
            // A touched box stays, and the title then stands twice.
            assertEquals(what, boxes.filter { touched || it[0] != "Zellen" }, editor.textFields.map { editor.place(it) })
            while (editor.canRedo) editor.redo()
            assertEquals(what, boxes, editor.textFields.map { editor.place(it) })
            assertEquals(what, bands, editor.stored())
            assertTrue(what, editor.textFields.any { it.id == made })
            // Once more: a box somebody touched stays touched, also through a redo.
            while (editor.canUndo) editor.undo()
            assertEquals(what, boxes.filter { touched || it[0] != "Zellen" }, editor.textFields.map { editor.place(it) })
        }
    }

    @Test fun aChangeAfterTheUndoEndsTheRedo() {
        val editor = open("NoRedo", titled())
        editor.removeSection("a")
        editor.undo()
        assertTrue(editor.canRedo)
        editor.setSectionTitle("a", "Gewebe")
        assertFalse(editor.canRedo)
        editor.redo()
        assertEquals(listOf("a", "b"), editor.ids())
        assertEquals(emptyList<String>(), editor.boxTexts())
    }

    @Test fun aDissolveEndsTheRedoLikeEveryOtherChange() {
        val olds = listOf<Pair<String, NoteEditorController.() -> Unit>>(
            "stroke" to { stroke(0.3, 6) },
            "fold" to { toggleSection("b") },
            "insert" to { placeSection(0.3, false) },
        )
        for ((what, old) in olds) {
            val editor = open("Leftover$what", titled())
            val ink = editor.ink()
            val bands = editor.stored()
            editor.old()
            editor.undo()
            editor.removeSection("a")
            assertFalse(what, editor.canRedo)
            editor.redo()
            assertEquals(what, listOf("b"), editor.ids())
            assertEquals(what, ink, editor.ink())
            assertEquals(what, listOf("Zellen"), editor.boxTexts())
            editor.undo()
            assertEquals(what, bands, editor.stored())
            assertFalse(what, editor.canUndo)
        }
    }

    // ---- redo is never refused for a band: every stroke comes back ------------------------------------------------

    /** A step between the two inserts and the dissolve, still applied when the title is dissolved. */
    private enum class Then { INSERT, FOLD, EDGE }

    /** A stroke of its own length, so each one is told apart (the page's ink is compared stroke for stroke). */
    private fun NoteEditorController.stroke(y: Double, points: Int) = line(0.3, 0.02, y, 0.001, points)

    private fun NoteEditorController.insert(y: Double, title: String): String {
        val old = ids().toSet()
        placeSection(y, false)
        val id = ids().single { it !in old }
        setSectionTitle(id, title)
        return id
    }

    private fun page() = withSections(
        SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.05, 3), SectionFixtures.strokeOf(0.9, 4))),
        listOf(InkSection("z", 0.8, 0.84, title = "Unten", left = 0.1, width = 0.8)),
    )

    private fun NoteEditorController.then(step: Then, a: String) {
        val before = doc().sourceHeight
        when (step) {
            Then.INSERT -> insert(0.6, "Bb")
            Then.FOLD -> toggleSection("z")
            Then.EDGE -> resizeSectionBody(a, 0.7)
        }
        assertTrue("$step is no ink step", before != doc().sourceHeight)
    }

    private fun NoteEditorController.allBackAndForth() {
        var steps = 0
        while (canUndo && steps++ < 20) undo()
        steps = 0
        while (canRedo && steps++ < 20) redo()
    }

    private fun assertAllBack(editor: NoteEditorController, name: String, ink: List<List<Pair<Long, Long>>>, title: String, boxes: List<String> = emptyList()) {
        fun check(page: NoteEditorController, at: String) {
            assertEquals("$at: strokes", ink.map { it.size }, page.ink().map { it.size })
            assertEquals("$at: ink", ink, page.ink())
            assertTrue("$at: $title is gone", title in bandTitles(sectionsOf(page.doc())) + page.boxTexts())
            assertTrue("$at: ${page.boxTexts()}", page.boxTexts().containsAll(boxes))
        }
        check(editor, name)
        check(reopen(editor, name), "$name, reopened")
    }

    private fun strokesAfterTheDissolve(then: Then) {
        val name = "Later$then"
        val editor = open(name, page())
        val a = editor.insert(0.2, "Aa")
        editor.then(then, a)
        editor.removeSection(a)
        repeat(3) { editor.stroke(0.3 + it * 0.05, 6 + it) }
        val ink = editor.ink()
        editor.allBackAndForth()
        assertAllBack(editor, name, ink, "Aa")
    }

    @Test fun strokesWrittenAfterADissolveAllComeBackAfterAnInsert() = strokesAfterTheDissolve(Then.INSERT)
    @Test fun strokesWrittenAfterADissolveAllComeBackAfterAFold() = strokesAfterTheDissolve(Then.FOLD)
    @Test fun strokesWrittenAfterADissolveAllComeBackAfterADraggedEdge() = strokesAfterTheDissolve(Then.EDGE)

    private fun strokesBeforeTheDissolve(then: Then) {
        val name = "Earlier$then"
        val editor = open(name, page())
        val a = editor.insert(0.2, "Aa")
        editor.stroke(0.4, 6)
        editor.then(then, a)
        editor.removeSection(a)
        editor.type("own", 300.0, 200.0)
        val ink = editor.ink()
        editor.allBackAndForth()
        assertAllBack(editor, name, ink, "Aa", listOf("own"))
    }

    @Test fun strokesWrittenBeforeADissolveAllComeBackAfterAnInsert() = strokesBeforeTheDissolve(Then.INSERT)
    @Test fun strokesWrittenBeforeADissolveAllComeBackAfterAFold() = strokesBeforeTheDissolve(Then.FOLD)
    @Test fun strokesWrittenBeforeADissolveAllComeBackAfterADraggedEdge() = strokesBeforeTheDissolve(Then.EDGE)

    // ---- folded: main's ink step, with the title boxes beside it -------------------------------------------------

    @Test fun aFoldedSectionComesBackFoldedAndItsBoxGoesOnlyIfNobodyTouchedIt() {
        val changes = listOf<Pair<String, NoteEditorController.() -> Unit>>(
            "moved" to { moveTextField(field("Alt").id, ch.fasrv.fanotes.desk.NoteLinkPoint(1, 0.5, 0.3)) },
            "recoloured" to { restyleTextField(field("Alt").id, setColor = true, color = "#1d4ed8") },
            "resized" to { resizeTextField(field("Alt").id, 0.5) },
            "typed" to { setTextFieldText(field("Alt").id, "Alt und neu") },
        )
        for ((what, change) in changes) {
            val editor = open("Keep ${what.replace(' ', '_')}", folded())
            val ink = editor.ink()
            editor.removeSection("c")
            editor.change()
            val boxes = editor.boxTexts()
            editor.undo()
            assertEquals(what, listOf("c", "d"), editor.ids())
            assertTrue(what, sectionsOf(editor.doc()).first().collapsed)
            assertEquals(what, ink, editor.ink())
            assertEquals(what, boxes, editor.boxTexts())
        }
        // What does not touch the box does not keep it.
        val other = open("Keep_other", folded())
        other.removeSection("c")
        other.type("Late", 300.0, 1600.0)
        other.undo()
        assertEquals(listOf("Late"), other.boxTexts())
        assertEquals(listOf("c", "d"), other.ids())
    }

    @Test fun aRedoGivesEveryTitleWithoutItsBoxAnotherOne() {
        val editor = open("Again", folded())
        editor.removeSection("c")
        val place = editor.at("Alt")
        editor.undo()
        editor.redo()
        assertEquals(place, editor.at("Alt"))
        // Deleted by hand, then undone and done again.
        editor.deleteTextField(editor.field("Alt").id)
        editor.undo()
        editor.redo()
        assertEquals(place, editor.at("Alt"))
        // Typed anew on the band that came back: that ends the redo, and the next dissolve keeps the new title.
        editor.undo()
        editor.setSectionTitle("c", "Neu")
        assertFalse(editor.canRedo)
        editor.redo()
        assertEquals(emptyList<String>(), editor.boxTexts())
        editor.removeSection("c")
        assertEquals(listOf("Neu"), editor.boxTexts())
    }

    @Test fun aTitleTypedAfterAFoldedDissolveIsAStepOfItsOwn() {
        val editor = open("Later", folded())
        fun rest() = sectionsOf(editor.doc()).first { it.id == "d" }.title
        editor.removeSection("c")
        editor.setSectionTitle("d", "Rest 2")
        editor.undo()
        assertEquals("Rest", rest()); assertEquals(listOf("d"), editor.ids())
        editor.undo()
        assertEquals("Rest", rest()); assertEquals(listOf("c", "d"), editor.ids())
        repeat(2) { editor.redo() }
        assertEquals("Rest 2", rest()); assertEquals(listOf("d"), editor.ids())
        assertEquals(listOf("Alt"), editor.boxTexts())
    }

    @Test fun withAPictureThatMovesThereIsNoUndoAndTheTitleStillStays() {
        val editor = open("Picture", folded(), picture = 1.0)
        editor.removeSection("c")
        assertFalse(editor.canUndo)
        assertEquals(listOf("Alt"), editor.boxTexts())
        assertEquals(378L, editor.at("Alt")[2])
        val again = reopen(editor, "Picture")
        assertEquals(listOf("Alt"), again.boxTexts())
    }

    @Test fun withAPictureThatStaysTheDissolveIsTakenBack() {
        val editor = open("Still", titled(), picture = 1.5)
        val bands = editor.stored()
        editor.removeSection("a")
        assertEquals(listOf("Zellen"), editor.boxTexts())
        editor.undo()
        assertEquals(bands, editor.stored())
        assertEquals(emptyList<String>(), editor.boxTexts())
    }

    // ---- no room for the box -------------------------------------------------------------------------------------

    private fun many(count: Int) = List(count) { box("tf-$it", 0.9, "n$it") }

    @Test fun atTheBoxLimitATitledSectionIsNotDissolved() {
        val editor = open("Full", titled(b = ""), many(200))
        val bands = editor.stored()
        editor.removeSection("a")
        assertEquals(bands, editor.stored())
        assertEquals(200, editor.textFields.size)
        assertFalse(editor.canUndo)
        assertTrue(editor.sectionNotice.orEmpty(), "200" in editor.sectionNotice.orEmpty())
        // Without a title nothing needs a box.
        editor.removeSection("b")
        assertEquals(listOf("a"), editor.ids())
    }

    @Test fun aMergeThatNeedsMoreBoxesThanAreFreeChangesNothing() {
        val editor = open("Nearly", withSubsection(), many(198))
        val bands = editor.stored()
        editor.merge("a", "b", "c")
        assertEquals(bands, editor.stored())
        assertEquals(198, editor.textFields.size)
        assertEquals(listOf("a", "b", "c"), editor.sectionMergePicks)
        assertTrue("200" in editor.sectionNotice.orEmpty())
    }

    @Test fun aRedoWithoutRoomForTheBoxKeepsTheBandAndItsTitle() {
        val editor = open("RedoFull", folded(), many(199))
        editor.removeSection("c")
        editor.stroke(0.4, 6)
        val written = editor.ink()
        repeat(2) { editor.undo() }
        assertFalse("Alt" in editor.boxTexts())
        editor.type("the two hundredth", 300.0, 1600.0)
        val bands = editor.stored()
        editor.redo()
        assertEquals(bands, editor.stored())
        assertEquals(200, editor.textFields.size)
        assertTrue("200" in editor.sectionNotice.orEmpty())
        // With room again the redo goes through, and the stroke behind it too.
        editor.deleteTextField(editor.field("the two hundredth").id)
        repeat(2) { editor.redo() }
        assertEquals(listOf("d"), editor.ids())
        assertEquals(written, editor.ink())
        editor.field("Alt")
    }
}
