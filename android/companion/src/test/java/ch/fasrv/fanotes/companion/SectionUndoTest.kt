package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import android.view.MotionEvent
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
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.withSections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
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
 * Undo and redo of a section step (fold, insert, move, height, dissolve): no typed title is lost, no text box and no stroke
 * lands elsewhere, also after the note is saved and opened again. Places are px on the paper. Synthetic notes only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SectionUndoTest {
    private val apps = OpenedApps()
    private lateinit var fixture: ReaderFixture
    private lateinit var model: CompanionModel

    @After fun release() = apps.release()

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun open(name: String, doc: InkDocument? = null, boxes: List<NoteTextField> = emptyList()): NoteEditorController {
        if (doc != null) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            AppLanguage.install(app)
            fixture = ReaderFixture(app)
            fixture.writeInkNote(name, "Text\n", doc, boxes)
            model = apps.add(fixture.model())
        }
        return ready(fixture.open(model, "$name.md"))
    }

    private fun ready(editor: NoteEditorController): NoteEditorController {
        val end = System.currentTimeMillis() + 20_000
        while ((editor.loading || !editor.sectionWorkIdle) && System.currentTimeMillis() < end) { idle(); Thread.sleep(10) }
        assertTrue(editor.sectionsEnabled)
        return editor
    }

    /**
     * The note [name] with its readings in the test's hand: after [hold] the next one ends only behind [go]. Without that it can
     * be over the moment it is started, though the main looper stands still: `withContext` goes on at once, without the looper,
     * when its block on the other thread has ended before the caller gives way.
     */
    private inner class HeldReading(name: String, doc: InkDocument) {
        private var latch = CountDownLatch(0)
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        val editor: NoteEditorController

        init {
            assertTrue(runBlocking { open(name, doc).close() })
            editor = ready(NoteEditorController(model.graph, scope, "$name.md", beforeParse = { latch.await(30, TimeUnit.SECONDS) }))
        }
        fun hold() { latch = CountDownLatch(1) }
        fun go() = latch.countDown()
        fun close() { go(); assertTrue(runBlocking { editor.close() }); scope.cancel() }
    }

    private fun reopen(editor: NoteEditorController, name: String): NoteEditorController {
        assertTrue(runBlocking { editor.close() })
        idle()
        return open(name)
    }

    // ---- synthetic pages, 900 × 1800 -----------------------------------------------------------------------------

    private fun two() = withSections(
        SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3), SectionFixtures.strokeOf(0.7, 5))),
        listOf(InkSection("a", 0.05, 0.09, title = "Zellen", left = 0.1, width = 0.8), InkSection("b", 0.5, 0.54, title = "Teilung", left = 0.1, width = 0.8)),
    )

    /** c is folded with two strokes inside, d below it is open. */
    private fun folded() = withSections(
        SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.8, 5))),
        listOf(
            InkSection("c", 0.2, 0.24, collapsed = true, left = 0.1, width = 0.8,
                hidden = HiddenSectionInk(900.0, 300.0, listOf(SectionFixtures.stroke(0.1), SectionFixtures.stroke(0.5)))),
            InkSection("d", 0.6, 0.64, left = 0.1, width = 0.8),
        ),
    )

    private fun box(id: String, y: Double, text: String, aspect: Double? = 2.0) = NoteTextField(id, 0, 0.3, y, 0.3, text, 16, updatedAt = 1_780_000_000_000L, aspect = aspect)

    // ---- what is on the paper ------------------------------------------------------------------------------------

    private fun NoteEditorController.doc() = session!!.document
    private fun px(value: Double) = Math.round(value)
    private fun NoteEditorController.boxes() = doc().let { doc ->
        textFields.map { listOf(it.text, px(it.x * doc.sourceWidth - doc.originX), px(noteTextFieldTopPx(it, doc.sourceWidth, doc.sourceHeight) - doc.originY), px(it.width * doc.sourceWidth)) }.sortedBy { it[0] as String }
    }
    private fun NoteEditorController.ink() = doc().let { doc ->
        doc.strokes.map { s -> (0 until s.pointCount).map { px(s.x(it) * doc.sourceWidth - doc.originX) to px(s.y(it) * doc.sourceHeight - doc.originY) } }
    }
    private fun NoteEditorController.bands() = doc().let { doc -> sectionsOf(doc).map { listOf(it.id, it.title, px(it.top * doc.sourceHeight - doc.originY), it.collapsed) } }
    private fun NoteEditorController.page() = Triple(boxes(), ink(), bands())
    /** Every title that can be found again: on a band, inside a folded one, or in a text box. */
    private fun NoteEditorController.words(): List<String> {
        fun titles(list: List<InkSection>): List<String> = list.flatMap { listOf(it.title) + titles(it.hidden?.sections.orEmpty()) }
        return titles(sectionsOf(doc())).filter { it.isNotEmpty() } + textFields.map { it.text }
    }

    private fun NoteEditorController.draw(y: Double = 0.3) {
        val ink = session!!
        ink.beginStroke()
        for (i in 0..4) ink.addSample(StrokePoint(0.3 + i * 0.02, y + i * 0.001, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        ink.endStroke(StrokeStyle(color = "#202333", baseWidth = 3.0, pressureEnabled = false), isoNow())
        inkChanged()
    }

    // ---- text boxes ----------------------------------------------------------------------------------------------

    @Test fun undoOfAFoldLeavesTheBoxItHadHiddenInItsPlace() {
        val doc = withSections(SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3), SectionFixtures.strokeOf(0.9, 5))), listOf(InkSection("a", 0.05, 0.09, left = 0.1, width = 0.8)))
        val editor = open("Hidden", doc, listOf(box("in", 0.85, "Drin")))
        val before = editor.page()
        editor.toggleSection("a")
        val after = editor.page()
        assertEquals(emptyList<List<Any>>(), after.first)
        editor.undo()
        assertEquals(before, editor.page())
        editor.redo()
        assertEquals(after, editor.page())
        editor.undo()
        assertEquals(before, reopen(editor, "Hidden").page())
    }

    /** The pen's page grew at the bottom under a stroke that was then dropped (a second finger): nobody told the boxes. */
    @Test fun aBoxStaysInItsPlaceWhenADroppedStrokeHadGrownThePage() {
        // As the desktop stored boxes before they had a basis of their own.
        val editor = open("Dropped", two(), listOf(box("up", 0.02, "Up"), box("low", 0.8, "Low", aspect = null)))
        val low = editor.boxes().first()
        val height = editor.doc().sourceHeight
        val ink = editor.session!!
        ink.beginStroke()
        for (i in 0..4) ink.addSample(StrokePoint(0.3, 0.97 + i * 0.01, i * 8.0, 0.5, 0.0, 0.0, "touch"))
        ink.cancelStroke()
        assertTrue(editor.doc().sourceHeight > height)
        // The step moves nothing that lies above it.
        editor.placeSection(0.97, false)
        assertEquals(3, editor.bands().size)
        assertEquals(low, editor.boxes().first())
        editor.undo()
        assertEquals(low, editor.boxes().first())
        assertEquals(low, reopen(editor, "Dropped").boxes().first())
    }

    // ---- a title typed after a step --------------------------------------------------------------------------------

    private fun titleAfter(name: String, step: NoteEditorController.() -> Unit) {
        val editor = open(name, two())
        val bands = editor.bands()
        editor.step()
        val stepped = editor.bands()
        assertFalse("the step did nothing", bands == stepped)
        editor.setSectionTitle("a", "Zellkern")
        editor.undo()
        assertEquals("undo", bands.map { if (it[0] == "a") listOf("a", "Zellkern") + it.drop(2) else it }, editor.bands())
        // Typed between undo and redo.
        editor.setSectionTitle("a", "Zellwand")
        editor.redo()
        assertEquals("redo", stepped.map { if (it[0] == "a") listOf("a", "Zellwand") + it.drop(2) else it }, editor.bands())
        editor.undo()
        // Writing on takes the redo away.
        editor.draw()
        assertFalse(editor.canRedo)
        assertTrue("Zellwand" in reopen(editor, name).words())
    }
    @Test fun aTitleTypedAfterAFoldStays() = titleAfter("TitleFold") { toggleSection("b") }
    @Test fun aTitleTypedAfterAnInsertStays() = titleAfter("TitleInsert") { placeSection(0.8, false) }
    @Test fun aTitleTypedAfterAMoveStays() = titleAfter("TitleMove") { dragSection("b", 0.01, 0.0) }
    @Test fun aTitleTypedAfterAHeightDragStays() = titleAfter("TitleHeight") { resizeSectionBody("a", 0.6) }

    @Test fun aTitleTypedOnASubsectionStaysWhenARedoFoldsItAway() {
        val doc = withSections(
            SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3), SectionFixtures.strokeOf(0.6, 5))),
            listOf(InkSection("b", 0.05, 0.09, title = "Zwei"), InkSection("s", 0.4, 0.43, parentId = "b", title = "Unter")),
        )
        val editor = open("Nested", doc)
        editor.toggleSection("b")
        editor.undo()
        editor.setSectionTitle("s", "Mitose")
        editor.redo()
        assertTrue(sectionsOf(editor.doc()).single().collapsed)
        assertEquals(listOf("Zwei", "Mitose"), editor.words())
        val again = reopen(editor, "Nested")
        assertEquals(listOf("Zwei", "Mitose"), again.words())
        again.toggleSection("b")
        assertEquals(listOf("Zwei", "Mitose"), again.bands().map { it[1] })
    }

    // ---- a dissolve between a fold and its undo ----------------------------------------------------------------------

    @Test fun aRedoThatTakesADissolvedBandAwayAgainKeepsItsTitle() {
        for (delete in listOf(true, false)) {
            val name = "Between$delete"
            val editor = open(name, two())
            editor.toggleSection("b")
            editor.removeSection("a")
            editor.draw()
            val written = editor.ink()
            repeat(2) { editor.undo() }
            assertEquals(listOf("Teilung", "Zellen", "Zellen"), editor.words().sorted())
            if (delete) editor.deleteTextField(editor.textFields.single().id)
            editor.redo()
            assertEquals("deleted $delete", listOf("Teilung", "Zellen"), editor.words())
            editor.redo()
            assertEquals(written, editor.ink())
            assertEquals("deleted $delete", listOf("Teilung", "Zellen"), reopen(editor, name).words())
        }
    }

    // ---- a hand that rubs ------------------------------------------------------------------------------------------------

    /** A finger that rubs on the open note's sheet, as the view gets it. */
    private inner class Rubbing(val editor: NoteEditorController) {
        val view = CompanionInkView(ApplicationProvider.getApplicationContext<Application>(), editor.session!!, editor::inkChanged).also {
            it.onPenDown = editor::penDown
            it.eraser = true
            it.layout(0, 0, 900, 1800)
            editor.sheet = it
        }
        private var time = 1_000_000L
        private var at = 0f to 0f
        fun send(action: Int, to: Pair<Float, Float> = at) {
            at = to; time += 8
            val event = MotionEvent.obtain(1_000_000L, time, action, 1, arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER }),
                arrayOf(MotionEvent.PointerCoords().apply { x = to.first; y = to.second; pressure = 0.5f }), 0, 0, 1f, 1f, 0, 0, 0x4002, 0)
            view.onTouchEvent(event)
            event.recycle()
        }
        /** Over the page's last stroke; the finger stays down. */
        fun rub() {
            val had = editor.ink()
            val points = had.last().map { it.first.toFloat() to it.second.toFloat() }
            send(MotionEvent.ACTION_DOWN, points.first())
            points.forEach { send(MotionEvent.ACTION_MOVE, it) }
            assertFalse("nothing was rubbed out", had == editor.ink())
        }
    }

    private fun palm(name: String, doc: InkDocument, act: NoteEditorController.() -> Unit) {
        val boxes = listOf(box("up", 0.1, "Up"), box("low", 0.8, "Low"))
        val plain = open(name + "Plain", doc, boxes).let { it.act(); it.page() }
        for (end in listOf(MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_UP)) {
            val editor = open(name + end, doc, boxes)
            val before = editor.page()
            val hand = Rubbing(editor)
            hand.rub()
            editor.act()
            assertEquals("the page as without the hand", plain, editor.page())
            hand.send(MotionEvent.ACTION_MOVE)
            hand.send(end)
            assertEquals("the hand leaves", plain, editor.page())
            editor.undo()
            assertEquals("undo", before, editor.page())
            assertFalse("no step of the hand is left", editor.canUndo)
            editor.redo()
            assertEquals("redo", plain, editor.page())
            assertEquals("reopened", plain, reopen(editor, name + end).page())
        }
    }
    @Test fun aHandThatRubsDuringAFoldTakesNothing() = palm("RubFold", two()) { toggleSection("a") }
    @Test fun aHandThatRubsDuringAFoldedDissolveTakesNothing() = palm("RubFolded", folded()) { removeSection("c") }
    @Test fun aHandThatRubsDuringAnOpenDissolveTakesNothing() = palm("RubOpen", two()) { removeSection("a") }

    @Test fun aHandThatRubsDuringUndoAndRedoTakesNothing() {
        val editor = open("RubUndo", two())
        val before = editor.page()
        editor.toggleSection("a")
        val after = editor.page()
        val hand = Rubbing(editor)
        hand.rub()
        editor.undo()
        assertEquals(before, editor.page())
        hand.send(MotionEvent.ACTION_CANCEL)
        assertEquals(before, editor.page())
        editor.redo()
        assertEquals(after, editor.page())
        editor.undo()
        // Rubbing ends the redo, as every change of the ink does, also when it is taken back.
        hand.rub()
        editor.redo()
        assertEquals(before, editor.page())
        assertFalse(editor.canRedo)
        hand.send(MotionEvent.ACTION_UP)
        assertEquals(before, editor.page())
        assertEquals(before, reopen(editor, "RubUndo").page())
    }

    /** Rubbing that has ended is an edit like any other. */
    @Test fun whatWasRubbedOutBeforeStaysRubbedOut() {
        val editor = open("Rubbed", two())
        val hand = Rubbing(editor)
        hand.rub()
        hand.send(MotionEvent.ACTION_UP)
        val left = editor.ink().size
        editor.toggleSection("a")
        editor.undo()
        assertEquals(left, editor.ink().size)
        assertTrue(editor.canUndo)
    }

    // ---- the buttons -----------------------------------------------------------------------------------------------------

    @Test fun afterTheNoteIsReadAgainThereIsNothingToUndoOrRedo() {
        for (redo in listOf(false, true)) {
            val editor = open("Buttons$redo", two())
            editor.toggleSection("b")
            if (redo) editor.undo()
            assertTrue(runBlocking { editor.save() })
            assertTrue(if (redo) editor.canRedo else editor.canUndo)
            editor.load()
            ready(editor)
            assertFalse("undo", editor.canUndo)
            assertFalse("redo", editor.canRedo)
        }
    }

    // ---- the page grows meanwhile ----------------------------------------------------------------------------------------

    /** Writes over the lower edge of the page; [dropped]: the stroke is given up, and nobody is told. */
    private fun NoteEditorController.growDown(dropped: Boolean) {
        val had = doc()
        val ink = session!!
        ink.beginStroke()
        for (i in 0..4) ink.addSample(StrokePoint(0.3, 0.97 + i * 0.01, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        if (dropped) ink.cancelStroke() else { ink.endStroke(StrokeStyle(color = "#202333", baseWidth = 3.0, pressureEnabled = false), isoNow()); inkChanged() }
        assertTrue("the page did not grow", doc().sourceHeight > had.sourceHeight)
        assertEquals(listOf(had.sourceWidth, had.originY), listOf(doc().sourceWidth, doc().originY))
    }

    private fun hiddenWhileGrowing(name: String, dropped: Boolean, unfold: Boolean) {
        val doc = withSections(SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3), SectionFixtures.strokeOf(0.9, 5))), listOf(InkSection("a", 0.05, 0.09, left = 0.1, width = 0.8)))
        val editor = open(name, doc, listOf(box("one", 0.7, "Eins"), box("two", 0.85, "Zwei")))
        val before = editor.boxes()
        assertEquals(listOf(1260L, 1530L), before.map { it[2] })
        editor.toggleSection("a")
        assertTrue(editor.doc().sourceHeight < 1260)
        editor.growDown(dropped)
        if (unfold) {
            editor.toggleSection("a")
            assertEquals("unfolded", before, editor.boxes())
            editor.undo()
        }
        while (sectionsOf(editor.doc()).single().collapsed) { assertTrue(editor.canUndo); editor.undo() }
        assertEquals(before, editor.boxes())
        assertEquals(before, reopen(editor, name).boxes())
    }
    @Test fun aHiddenBoxKeepsItsPlaceWhenADroppedStrokeGrowsTheFoldedPage() = hiddenWhileGrowing("GrowDrop", dropped = true, unfold = false)
    @Test fun aHiddenBoxKeepsItsPlaceWhenAPenStrokeGrowsTheFoldedPage() = hiddenWhileGrowing("GrowPen", dropped = false, unfold = false)
    @Test fun aHiddenBoxKeepsItsPlaceThroughAnUnfoldAndItsUndoOnAGrownPage() {
        hiddenWhileGrowing("GrowDropOpen", dropped = true, unfold = true)
        hiddenWhileGrowing("GrowPenOpen", dropped = false, unfold = true)
    }

    @Test fun aBoxPlacedOnAPageThatOnlyADroppedStrokeHadGrownStaysThere() {
        val editor = open("GrowBox", two())
        editor.growDown(dropped = true)
        editor.setSectionTitle("a", "Zellen")
        editor.placeTextField(270.0, 2385.0)
        editor.setTextFieldText(editor.selectedTextField!!, "Unten")
        val placed = editor.boxes()
        assertTrue("$placed", placed.single()[2] as Long > 2300)
        assertEquals(placed, reopen(editor, "GrowBox").boxes())
    }

    @Test fun aSectionActionThatChangesNothingOnAGrownPageIsNoEdit() {
        val editor = open("GrowNothing", two())
        val files = listOf("md", "famd").map { java.io.File(fixture.vault, "GrowNothing.$it") }
        val had = files.map { it.readText() to it.lastModified() }
        editor.growDown(dropped = true)
        editor.setSectionTitle("a", "Zellen")
        assertFalse(editor.dirty)
        assertTrue(runBlocking { editor.close() })
        assertEquals(had, files.map { it.readText() to it.lastModified() })
    }

    // ---- the box a redo makes for a title --------------------------------------------------------------------------------

    @Test fun aRedoMakesNoSecondBoxForATitleWhoseBoxWasEdited() {
        val editor = open("Edited", two())
        editor.toggleSection("b")
        editor.removeSection("a")
        editor.setTextFieldText(editor.textFields.single().id, "Anders")
        editor.draw()
        repeat(2) { editor.undo() }
        editor.redo()
        assertEquals(listOf("Teilung", "Anders"), editor.words())
        assertEquals(listOf("Teilung", "Anders"), reopen(editor, "Edited").words())
    }

    @Test fun aRedoPutsTheNewBoxOfATitleWhereTheFirstOneWas() {
        val editor = open("Again", two())
        editor.toggleSection("a")
        editor.removeSection("b")
        val first = editor.boxes()
        editor.draw()
        repeat(2) { editor.undo() }
        editor.deleteTextField(editor.textFields.single().id)
        editor.redo()
        assertEquals(first, editor.boxes())
        assertEquals(first, reopen(editor, "Again").boxes())
    }

    // ---- the note is read again ------------------------------------------------------------------------------------------

    @Test fun undoAndRedoDoNothingWhileTheNoteIsReadAgain() {
        for (redo in listOf(false, true)) {
            val reading = HeldReading("Reading$redo", two())
            val editor = reading.editor
            editor.toggleSection("b")
            if (redo) editor.undo()
            assertTrue(runBlocking { editor.save() })
            val page = editor.page()
            reading.hold()
            editor.load()
            assertTrue(editor.loading)
            if (redo) editor.redo() else editor.undo()
            assertEquals(page, editor.page())
            assertFalse(editor.dirty)
            reading.go()
            ready(editor)
            assertEquals(page, editor.page())
            reading.close()
        }
    }

    @Test fun aTitleThatAReadingTakesAwayIsSaid() {
        val reading = HeldReading("Said", two())
        val editor = reading.editor
        editor.setSectionTitle("b", "Mitose")
        val hand = Rubbing(editor)
        // Rests where nothing is written.
        hand.send(MotionEvent.ACTION_DOWN, 700f to 700f)
        val file = java.io.File(fixture.vault, "Said.famd")
        val payload = ch.fasrv.fanotes.famd.parseFamd(file.readText()).payload!!
        val there = ch.fasrv.fanotes.ink.parseInkDocument(payload.obj("ink")!!, "Said", "blank", "2026-12-01T08:00:00.000Z")
        payload.put("ink", there.copy(strokes = there.strokes + SectionFixtures.strokeOf(0.01, 9)).toJson())
        file.writeText(ch.fasrv.fanotes.famd.serializeFamd(java.io.File(fixture.vault, "Said.md").readText(), payload))
        runBlocking { editor.save() }
        assertFalse("the reading waits for the hand", editor.loading)
        assertEquals(null, editor.sectionNotice)
        reading.hold()
        editor.setSectionTitle("a", "Zellkern")
        assertTrue(editor.loading)
        assertEquals(t(R.string.note_changed_meanwhile), editor.sectionNotice)
        reading.go()
        ready(editor)
        assertEquals(3, editor.ink().size)
        assertFalse("Zellkern" in editor.words())
        reading.close()
    }
}
