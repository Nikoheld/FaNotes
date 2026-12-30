package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import android.view.MotionEvent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.BoxPlace
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.SheetFrame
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
import kotlinx.coroutines.launch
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

    // ---- a box the user moves after a step ---------------------------------------------------------------------------

    /** [box] dragged to [top] px of the paper (nothing above or left of it has grown). */
    private fun NoteEditorController.dragBox(id: String, top: Double, x: Double = 0.4) { moveTextField(id, ch.fasrv.fanotes.desk.NoteLinkPoint(1, x, top / doc().sourceHeight)); assertEquals(px(top), topOf(id)) }
    private fun NoteEditorController.topOf(id: String) = boxes().single { it[0] == id }[2] as Long

    @Test fun aBoxDraggedOutOfAnOpenedSectionStaysOnShow() {
        for (top in listOf(20.0, 1500.0)) {
            val name = "Out${top.toInt()}"
            val editor = open(name, two(), listOf(box("in", 0.3, "in"), box("low", 0.8, "low")))
            val low = editor.topOf("low")
            editor.toggleSection("a"); val step = low - editor.topOf("low")
            assertTrue(step > 0); assertEquals(1, editor.boxes().size)
            editor.toggleSection("a")
            editor.dragBox("in", top)
            val open = editor.page()
            editor.undo()
            assertEquals("undo", if (top == 20.0) 20L else 1500 - step, editor.topOf("in"))
            val folded = editor.page()
            editor.redo(); assertEquals("redo", open, editor.page())
            editor.undo(); assertEquals("undo again", folded, editor.page())
            val again = reopen(editor, name)
            assertEquals("reopened", folded, again.page())
            again.toggleSection("a"); assertEquals("opened by hand", open.first, again.page().first)
        }
    }

    @Test fun aBoxMovedAfterAStepKeepsItsMove() {
        val editor = open("Moved", two(), listOf(box("a", 0.8, "a"), box("b", 0.85, "b"), box("c", 0.9, "c")))
        val before = editor.topOf("c")
        editor.placeSection(0.6, false)
        val step = editor.topOf("c") - before
        assertTrue(step > 0)
        editor.dragBox("a", 1700.0); editor.dragBox("b", 200.0)
        val moved = editor.page()
        editor.undo()
        assertEquals(listOf(1700 - step, 200L, before), listOf("a", "b", "c").map { editor.topOf(it) })
        editor.redo(); assertEquals(moved, editor.page())
        editor.undo(); editor.dragBox("a", 300.0); editor.dragBox("b", 1400.0)
        editor.redo()
        assertEquals(listOf(300L, 1400 + step, before + step), listOf("a", "b", "c").map { editor.topOf(it) })
        val last = editor.page()
        assertEquals(last, reopen(editor, "Moved").page())
    }

    @Test fun aBoxDraggedToItsNarrowestOrWidestKeepsThatWidth() {
        for ((index, width) in listOf(0.5, 0.05, 1.0).withIndex()) {
            val editor = open("Width$index", two(), listOf(box("low", 0.8, "low")))
            fun now() = editor.textFields.single().width
            editor.placeSection(0.02, false)
            editor.resizeTextField("low", width); val meant = now()
            assertEquals(width.coerceIn(0.12, 0.92), meant, 1e-9)
            repeat(2) { editor.undo(); assertEquals("undo, $width", meant, now(), 1e-6); editor.redo(); assertEquals("redo, $width", meant, now(), 1e-6) }
            editor.undo()
            assertEquals("reopened, $width", meant, reopen(editor, "Width$index").textFields.single().width, 1e-6)
        }
    }

    @Test fun aBoxChangedInAnOpenedSectionKeepsThatBehindTheFoldToo() {
        val editor = open("Opened", two(), listOf(box("in", 0.3, "in")))
        editor.toggleSection("a"); editor.toggleSection("a")
        editor.dragBox("in", 600.0); editor.resizeTextField("in", 0.5)
        val meant = editor.boxes()
        repeat(2) {
            editor.undo(); editor.undo(); assertEquals("undo", meant, editor.boxes())
            editor.redo(); editor.redo(); assertEquals("redo", meant, editor.boxes())
        }
        editor.undo(); editor.undo()
        assertEquals("reopened", meant, reopen(editor, "Opened").boxes())
    }

    @Test fun aBoxMovedAfterSeveralFoldsKeepsItsHeightThroughAllUndos() {
        for ((n, case) in listOf(Triple(500.0, 700.0, "aabb"), Triple(500.0, 700.0, "abab"), Triple(1600.0, 1520.0, "bb"), Triple(1600.0, 1100.0, "bb"), Triple(1600.0, 100.0, "aabb"), Triple(1600.0, 100.0, "abab")).withIndex()) {
            val (from, to, folds) = case
            val editor = open("Folds$n", two(), listOf(box("x", from / 1800, "x")))
            folds.forEach { editor.toggleSection(it.toString()) }
            assertEquals(px(from), editor.boxes().single()[2])
            editor.dragBox("x", to)
            val meant = editor.boxes()
            repeat(2) {
                repeat(folds.length) { editor.undo() }; assertEquals("$case undone", meant, editor.boxes())
                repeat(folds.length) { editor.redo() }; assertEquals("$case redone", meant, editor.boxes())
            }
            repeat(folds.length) { editor.undo() }
            assertEquals("$case reopened", meant, reopen(editor, "Folds$n").boxes())
        }
    }

    /** Sections folded and opened in any order until the page is as it was; then boxes moved anywhere, and every step undone and redone. */
    @Test fun boxesMovedAfterAnyFoldsKeepTheirHeight() {
        var moved = 0
        for (seed in 1..30) {
            val random = kotlin.random.Random(seed)
            val editor = open("Any$seed", two(), (1..4).map { box("b$it", random.nextDouble(0.1, 0.9), "b$it") })
            val before = editor.page()
            var steps = 0
            fun toggle(id: String) { editor.toggleSection(id); steps++ }
            repeat(1 + random.nextInt(5)) { toggle(listOf("a", "b").random(random)) }
            while (true) toggle((sectionsOf(editor.doc()).firstOrNull { it.collapsed } ?: break).id)
            if (editor.page() != before) continue
            for (i in 1..3) { editor.dragBox("b$i", random.nextDouble(10.0, 1650.0)); moved++ }
            val meant = editor.boxes()
            repeat(2) {
                repeat(steps) { editor.undo() }; assertEquals("$seed undone", meant, editor.boxes())
                repeat(steps) { editor.redo() }; assertEquals("$seed redone", meant, editor.boxes())
            }
        }
        assertTrue("$moved", moved > 40)
    }

    /** Made narrow by the user, a title's box is no longer as the dissolve made it: the undo leaves it. */
    @Test fun aTitlesBoxMadeNarrowStaysThroughTheUndo() {
        val editor = open("NarrowTitle", two())
        editor.removeSection("a")
        val made = editor.textFields.single()
        editor.resizeTextField(made.id, 0.05)
        editor.undo()
        assertEquals(0.12, editor.textFields.single().width, 1e-9)
    }

    // ---- a title typed after a step --------------------------------------------------------------------------------

    private fun titleAfter(name: String, step: NoteEditorController.() -> Unit) {
        val editor = open(name, two())
        val bands = editor.bands()
        editor.step()
        val stepped = editor.bands()
        assertFalse("the step did nothing", bands == stepped)
        editor.setSectionTitle("a", "Zellkern")
        val titled = stepped.map { if (it[0] == "a") listOf("a", "Zellkern") + it.drop(2) else it }
        assertEquals(titled, editor.bands())
        // One order: the title is the newer step.
        editor.undo(); assertEquals("undo the title", stepped, editor.bands())
        editor.undo(); assertEquals("undo the step", bands, editor.bands())
        assertFalse(editor.canUndo)
        editor.redo(); assertEquals("redo the step", stepped, editor.bands())
        editor.redo(); assertEquals("redo the title", titled, editor.bands())
        // Writing on takes a redo away, never a title.
        editor.draw()
        assertFalse(editor.canRedo)
        assertTrue("Zellkern" in reopen(editor, name).words())
    }
    @Test fun aTitleTypedAfterAFoldStays() = titleAfter("TitleFold") { toggleSection("b") }
    @Test fun aTitleTypedAfterAnInsertStays() = titleAfter("TitleInsert") { placeSection(0.8, false) }
    @Test fun aTitleTypedAfterAMoveStays() = titleAfter("TitleMove") { dragSection("b", 0.01, 0.0) }
    @Test fun aTitleTypedAfterAHeightDragStays() = titleAfter("TitleHeight") { resizeSectionBody("a", 0.6) }

    @Test fun aTitleTypedOnASubsectionStaysWhenItIsFoldedAwayAndBack() {
        val doc = withSections(
            SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3), SectionFixtures.strokeOf(0.6, 5))),
            listOf(InkSection("b", 0.05, 0.09, title = "Zwei"), InkSection("s", 0.4, 0.43, parentId = "b", title = "Unter")),
        )
        val editor = open("Nested", doc)
        editor.toggleSection("b")
        editor.undo()
        editor.setSectionTitle("s", "Mitose")
        assertFalse("a new title ends the redo", editor.canRedo)
        editor.toggleSection("b")
        repeat(2) { editor.undo() }
        assertEquals(listOf("Zwei", "Unter"), editor.words())
        repeat(2) { editor.redo() }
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
            // Its box deleted by hand: the redo gives the title one again, rather than losing it.
            if (delete) editor.deleteTextField(editor.textFields.single().id)
            repeat(2) { editor.undo() }
            assertEquals(listOf("Teilung", "Zellen"), editor.words().sorted())
            assertEquals(emptyList<NoteTextField>(), editor.textFields)
            editor.redo()
            assertEquals("deleted $delete", listOf("Teilung", "Zellen"), editor.words())
            editor.redo()
            assertEquals(written, editor.ink())
            assertEquals("deleted $delete", listOf("Teilung", "Zellen"), reopen(editor, name).words())
        }
    }

    // ---- a hand that rubs ------------------------------------------------------------------------------------------------

    /** A finger that rubs on the open note's sheet, as the view gets it. */
    private inner class Rubbing(val editor: NoteEditorController, val tool: Int = MotionEvent.TOOL_TYPE_FINGER) {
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
            val event = MotionEvent.obtain(1_000_000L, time, action, 1, arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = tool }),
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
        // The rubbing is taken back, and the redo of before goes through.
        hand.rub()
        assertTrue(editor.canRedo)
        editor.redo()
        assertEquals(after, editor.page())
        assertFalse(editor.canRedo)
        hand.send(MotionEvent.ACTION_UP)
        assertEquals(after, editor.page())
        assertEquals(after, reopen(editor, "RubUndo").page())
    }

    /** Undone steps wait while a palm rubs, and their text boxes and the box of a title with them. */
    @Test fun aRedoThatOutlivesAPalmBringsTheTextBoxesAlong() {
        for (tap in listOf(true, false)) {
            val name = "PalmRedo$tap"
            val editor = open(name, two(), listOf(box("in", 0.3, "Drin"), box("low", 0.8, "Low")))
            val pages = mutableListOf(editor.page())
            for (act in listOf<NoteEditorController.() -> Unit>({ dragSection("b", 0.01, 0.0) }, { removeSection("a") }, { toggleSection("b") })) { editor.act(); pages += editor.page() }
            for (at in 2 downTo 0) { editor.undo(); assertEquals(pages[at], editor.page()) }
            for (at in 1..3) {
                val hand = Rubbing(editor)
                hand.rub()
                assertTrue("the button while the palm rubs", editor.canRedo)
                // Redo tapped while it rubs, or after the system took the palm away.
                if (!tap) { hand.send(MotionEvent.ACTION_CANCEL); assertEquals(pages[at - 1], editor.page()); assertTrue(editor.canRedo) }
                editor.redo()
                assertEquals("redo to $at", pages[at], editor.page())
                hand.send(MotionEvent.ACTION_UP)
                assertEquals("the hand leaves at $at", pages[at], editor.page())
            }
            assertFalse(editor.canRedo)
            assertEquals(pages.last(), reopen(editor, name).page())
        }
    }

    /**
     * A save while the palm rubs writes the rubbed page. With the palm taken back the session counts as before it: that may not
     * make the note count as saved, nor the older save, whether it had ended or was still being written then.
     */
    @Test fun aSaveWhileAPalmRubsIsNotTakenForThePageAfterIt() {
        for (running in listOf(false, true)) for (tap in listOf(true, false)) {
            val name = "PalmSave$running$tap"
            val editor = open(name, two(), listOf(box("low", 0.8, "Low")))
            fun onDisk() = runBlocking { model.graph.store.readNote("$name.md") }.document.strokes.map { it.points.size }
            fun shown() = editor.doc().strokes.map { it.points.size }
            editor.toggleSection("a")
            val folded = editor.page()
            editor.undo()
            assertTrue(runBlocking { editor.save() })
            assertFalse(editor.dirty)
            val page = editor.page(); val counts = editor.session!!.let { it.undoStamp to it.changeCount }
            val hand = Rubbing(editor)
            hand.rub()
            assertTrue(editor.dirty)
            val rubbed = shown()
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
            val entered = CountDownLatch(1); val go = CountDownLatch(1)
            var done = false
            if (running) {
                editor.beforeSave = { entered.countDown(); go.await(30, TimeUnit.SECONDS) }
                scope.launch { editor.save(); done = true }
                val end = System.currentTimeMillis() + 20_000
                while (entered.count > 0 && System.currentTimeMillis() < end) { idle(); Thread.sleep(5) }
                assertEquals(0L, entered.count)
                editor.beforeSave = {}
            } else {
                assertTrue(runBlocking { editor.save() })
                assertFalse(editor.dirty)
                assertEquals(rubbed, onDisk())
            }
            if (tap) editor.redo() else hand.send(MotionEvent.ACTION_CANCEL)
            val wanted = if (tap) folded else page
            assertEquals(wanted, editor.page())
            if (!tap) assertEquals(counts, editor.session!!.let { it.undoStamp to it.changeCount })
            if (running) {
                go.countDown()
                val end = System.currentTimeMillis() + 20_000
                while (!done && System.currentTimeMillis() < end) { idle(); Thread.sleep(5) }
                assertTrue(done)
                assertEquals("the save that was running", rubbed, onDisk())
            }
            assertTrue("$name: the page is not on the disk yet", editor.dirty)
            assertTrue(runBlocking { editor.save() })
            assertFalse(editor.dirty)
            assertEquals(shown(), onDisk())
            assertEquals(wanted, editor.page())
            // The other way round: a redo after that save is an edit too.
            if (!tap) { editor.redo(); assertEquals(folded, editor.page()); assertTrue(editor.dirty) }
            hand.send(MotionEvent.ACTION_UP)
            scope.cancel()
            assertEquals(folded, reopen(editor, name).page())
        }
    }

    @Test fun rubbingThatIsMeantAndATextBoxChangedMeanwhileEndTheRedo() {
        fun undone(name: String) = open(name, two(), listOf(box("low", 0.8, "Low"))).also { it.toggleSection("a"); it.undo(); assertTrue(it.canRedo) }
        // The finger lifts: it was the eraser.
        undone("Meant").let { editor -> Rubbing(editor).run { rub(); send(MotionEvent.ACTION_UP) }; assertFalse(editor.canRedo); val page = editor.page(); editor.redo(); assertEquals(page, editor.page()) }
        // A pen is no palm: what it takes stays taken, so the button is off at once.
        undone("Pen").let { editor -> val pen = Rubbing(editor, MotionEvent.TOOL_TYPE_STYLUS); pen.rub(); assertFalse(editor.canRedo); pen.send(MotionEvent.ACTION_UP); assertFalse(editor.canRedo) }
        // Text typed in a box while the palm rubs.
        undone("Typed").let { editor ->
            val hand = Rubbing(editor)
            hand.rub()
            editor.setTextFieldText("low", "Neu")
            assertFalse(editor.canRedo)
            hand.send(MotionEvent.ACTION_CANCEL)
            assertFalse(editor.canRedo)
            val page = editor.page(); editor.redo(); assertEquals(page, editor.page()); assertTrue("Neu" in editor.words())
        }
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
        editor.deleteTextField(editor.textFields.single().id)
        repeat(3) { editor.undo() }
        repeat(2) { editor.redo() }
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

    // ---- one order for everything ------------------------------------------------------------------------------------------

    private fun NoteEditorController.write(x: Double, dx: Double, y: Double, dy: Double = 0.0) {
        val ink = session!!
        ink.beginStroke()
        for (i in 0..2) ink.addSample(StrokePoint(x + i * dx, y + i * dy, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        ink.endStroke(StrokeStyle(color = "#202333", baseWidth = 3.0, pressureEnabled = false), isoNow())
        inkChanged()
    }

    /** Runs [steps], each one undo step, then all the way back and forth twice; every page is compared, the last one also reopened. */
    private fun order(name: String, doc: InkDocument, boxes: List<NoteTextField>, vararg steps: NoteEditorController.() -> Unit) {
        val editor = open(name, doc, boxes)
        val pages = mutableListOf(editor.page())
        for (step in steps) { editor.step(); assertFalse("step ${pages.size} did nothing", editor.page() == pages.last()); pages += editor.page() }
        repeat(2) {
            for (at in pages.size - 2 downTo 0) { editor.undo(); assertEquals("undo to $at", pages[at], editor.page()) }
            assertFalse(editor.canUndo)
            for (at in 1 until pages.size) { editor.redo(); assertEquals("redo to $at", pages[at], editor.page()) }
            assertFalse(editor.canRedo)
        }
        assertEquals("reopened", pages.last(), reopen(editor, name).page())
    }

    @Test fun boxesKeepPlaceAndWidthWhenThePageGrowsAtAnySide() {
        val edges = listOf<Pair<String, NoteEditorController.() -> Unit>>(
            "Right" to { write(0.96, 0.02, 0.3) }, "Left" to { write(0.04, -0.02, 0.3) },
            "Top" to { write(0.3, 0.02, 0.03, -0.01) }, "Bottom" to { write(0.3, 0.02, 0.97, 0.01) },
        )
        // "in" is folded away while the page grows.
        val boxes = listOf(box("up", 0.02, "Up"), box("in", 0.3, "Drin"), box("low", 0.8, "Low"))
        for ((side, grow) in edges) order("Grow$side", two(), boxes, { toggleSection("a") }, grow, { toggleSection("a") }, { removeSection("b") })
    }

    @Test fun aStepThatMovesOnlyTextBoxesIsUndone() {
        val doc = withSections(SectionFixtures.base(), listOf(InkSection("a", 0.05, 0.09, title = "Zellen", left = 0.1, width = 0.8), InkSection("b", 0.5, 0.54, title = "Teilung", left = 0.1, width = 0.8)))
        order("OnlyBoxes", doc, listOf(box("in", 0.2, "Drin"), box("low", 0.7, "Low")), { resizeSectionBody("a", 0.6) }, { dragSection("b", 0.01, 0.0) }, { setSectionTitle("a", "Zellkern") })
    }

    @Test fun aTitlesBoxIsMovedByTheRedoOfLaterStepsToo() =
        order("Later", two(), listOf(box("low", 0.8, "Low")), { removeSection("b") }, { placeSection(0.3, false) }, { resizeSectionBody("a", 0.35) }, { draw() })

    @Test fun aRetitledBandLeavesOnlyItsNewTitle() {
        order("Retitled", two(), emptyList(), { toggleSection("b") }, { setSectionTitle("a", "Zellkern") }, { removeSection("a") }, { draw() })
        assertEquals(listOf("Teilung", "Zellkern"), open("Retitled").words())
    }

    /** Synced after the fold; another device types in the box the fold had moved; then the fold is undone here. */
    @Test fun textThatArrivesBetweenAFoldAndItsUndoStaysAndThePlacesAreThoseOfTheUndo() {
        val editor = open("Arrives", two(), listOf(box("low", 0.8, "Low")))
        val before = editor.boxes().single()
        editor.toggleSection("a")
        assertTrue(runBlocking { editor.save() })
        val file = java.io.File(fixture.vault, "Arrives.famd")
        val payload = ch.fasrv.fanotes.famd.parseFamd(file.readText()).payload!!
        val fields = ch.fasrv.fanotes.desk.parseNoteTextFields(payload.array("textFields")).map { it.copy(text = "Low, getippt", updatedAt = System.currentTimeMillis() + 60_000) }
        payload.put("textFields", ch.fasrv.fanotes.desk.noteTextFieldsJson(fields))
        file.writeText(ch.fasrv.fanotes.famd.serializeFamd(java.io.File(fixture.vault, "Arrives.md").readText(), payload))
        editor.undo()
        val after = listOf<Any>("Low, getippt") + before.drop(1)
        val again = reopen(editor, "Arrives")
        assertEquals(after, again.boxes().single())
        assertFalse(again.bands().any { it[3] as Boolean })
    }

    /** Made-up runs: strokes past every edge, section steps, titles, dissolves, a palm that rubs meanwhile, typing in boxes. */
    /** [first], two titles taken back, a stroke in their place, a title: the way back must still know what [first] did to the boxes. */
    private fun branched(name: String, first: NoteEditorController.() -> Unit) {
        val editor = open(name, two(), listOf(box("low", 0.8, "Low")))
        val pages = mutableListOf(editor.page())
        fun step(act: NoteEditorController.() -> Unit) { editor.act(); assertFalse(editor.page() == pages.last()); pages += editor.page() }
        step(first)
        editor.setSectionTitle("b", "X1"); editor.setSectionTitle("b", "X2")
        editor.undo(); editor.undo()
        assertEquals(pages.last(), editor.page())
        step { draw() }
        step { setSectionTitle("b", "X3") }
        repeat(2) {
            for (at in pages.size - 2 downTo 0) { editor.undo(); assertEquals("undo to $at", pages[at], editor.page()) }
            for (at in 1 until pages.size) { editor.redo(); assertEquals("redo to $at", pages[at], editor.page()) }
        }
    }

    @Test fun aDragIsUndoneWithItsBoxesAfterStepsBehindItWereReplaced() = branched("BranchDrag") { dragSection("b", 0.01, 0.0) }
    @Test fun aDissolveIsUndoneWithItsTitlesBoxAfterStepsBehindItWereReplaced() = branched("BranchGone") { removeSection("a") }

    @Test fun anyOrderOfStepsIsUndoneAndRedoneExactly() {
        var rubbed = 0
        var branches = 0
        val kinds = HashMap<String, Int>()
        for (seed in 1..24) {
            val random = kotlin.random.Random(seed)
            val name = "Run$seed"
            val editor = open(name, two(), listOf(box("up", 0.02, "Up"), box("in", 0.3, "Drin"), box("low", 0.8, "Low")))
            // What is typed in a box is no step: only its place is compared, and the text must be the newest at the end.
            fun page() = editor.doc().let { doc -> Triple(editor.textFields.map { listOf(it.id, if (it.id == "up") "" else it.text) + BoxPlace.of(it, SheetFrame(doc)).let { p -> listOf(px(p.left), px(p.top), px(p.width)) } }.sortedBy { it[0] as String }, editor.ink(), editor.bands()) }
            // The file holds no box narrower than 12 % of its sheet: on one that has grown very wide it is that wide, undone or not.
            fun asWide(page: Triple<List<List<Any>>, *, *>) = page.first.map { it.dropLast(1) + maxOf(it.last() as Long, px(0.12 * editor.doc().sourceWidth)) } to (page.second to page.third)
            fun same(what: String, then: Triple<List<List<Any>>, *, *>) = assertEquals("seed $seed, $what", asWide(then), asWide(page()))
            val pages = mutableListOf(page())
            var typed = "Up"
            var branched = 0
            repeat(24) { round ->
                // Some steps back, and the next one takes their place: what it ended must not be taken for a step still there.
                if (random.nextInt(5) == 0 && pages.size > 3) repeat(1 + random.nextInt(minOf(4, pages.size - 2))) {
                    editor.undo(); pages.removeAt(pages.lastIndex); same("back to ${pages.size - 1}", pages.last()); branched++
                }
                val bands = sectionsOf(editor.doc())
                // Every other run writes only right after steps back: few strokes and many ended section steps.
                val (kind, act) = when (if (seed % 2 == 0) (if (branched > 0) random.nextInt(5) else random.nextInt(5, 12)) else random.nextInt(12)) {
                    0 -> "draw" to { editor.write(random.nextDouble(0.1, 0.8), 0.01, random.nextDouble(0.06, 0.9)) }
                    1 -> "right" to { editor.write(0.96, 0.02, random.nextDouble(0.1, 0.9)) }
                    2 -> "left" to { editor.write(0.04, -0.02, random.nextDouble(0.1, 0.9)) }
                    3 -> "top" to { editor.write(0.5, 0.01, 0.03, -0.01) }
                    4 -> "bottom" to { editor.write(0.5, 0.01, 0.97, 0.01) }
                    5 -> "insert" to { if (bands.size < 4) editor.placeSection(random.nextDouble(0.02, 0.9), false) }
                    6, 7 -> "fold" to { bands.randomOrNull(random)?.let { editor.toggleSection(it.id) } }
                    8 -> "title" to { bands.randomOrNull(random)?.let { editor.setSectionTitle(it.id, "T$round") } }
                    9 -> "dissolve" to { if (random.nextBoolean()) bands.randomOrNull(random)?.let { editor.removeSection(it.id) } }
                    10 -> "drag" to { bands.randomOrNull(random)?.let { editor.dragSection(it.id, random.nextDouble(), random.nextDouble()) } }
                    else -> "height" to { bands.randomOrNull(random)?.let { editor.resizeSectionBody(it.id, random.nextDouble()) } }
                }
                val hand = if (kind in listOf("draw", "right", "left", "top", "bottom") || random.nextInt(3) > 0) null else Rubbing(editor).takeIf { it.rubAnything() }
                if (hand != null) rubbed++
                val depth = editor.session!!.undoDepth - if (hand != null) 1 else 0
                act()
                hand?.send(if (random.nextBoolean()) MotionEvent.ACTION_CANCEL else MotionEvent.ACTION_UP)
                if (random.nextInt(4) == 0) { typed = "Up $round"; editor.setTextFieldText("up", typed) }
                val steps = editor.session!!.undoDepth - depth
                assertTrue("seed $seed, $kind: $steps steps", steps in 0..1)
                if (steps == 1) { pages += page(); if (branched > 0) { branches++; branched = 0 }; kinds.merge(kind, 1, Int::plus) } else same(kind, pages.last())
            }
            if (branched > 0) { editor.draw(); pages += page() }
            repeat(2) {
                for (at in pages.size - 2 downTo 0) { editor.undo(); same("undo to $at", pages[at]) }
                assertFalse(editor.canUndo)
                for (at in 1 until pages.size) { editor.redo(); same("redo to $at", pages[at]) }
                assertFalse(editor.canRedo)
            }
            val last = editor.page()
            val again = reopen(editor, name)
            assertEquals("seed $seed, reopened", last, again.page())
            assertEquals("seed $seed", typed, again.allTexts()["up"])
            assertTrue(runBlocking { again.close() })
        }
        assertTrue("palms: $rubbed", rubbed > 15)
        assertTrue("branches: $branches", branches > 60)
        assertEquals("$kinds", 11, kinds.size)
    }

    /** Every box as it is saved, folded ones too. */
    private fun NoteEditorController.allTexts(): Map<String, String> = ch.fasrv.fanotes.desk.parseNoteTextFields(note!!.payload.array("textFields")).associate { it.id to it.text }

    private fun Rubbing.rubAnything(): Boolean {
        val doc = editor.doc()
        val scale = 900 / doc.sourceWidth
        for (stroke in doc.strokes) {
            val points = (0 until stroke.pointCount).map { (stroke.x(it) * doc.sourceWidth * scale).toFloat() to (stroke.y(it) * doc.sourceHeight * scale).toFloat() }
            if (points.any { it.first !in 5f..895f || it.second !in 5f..1795f }) continue
            val had = editor.doc().strokes
            send(MotionEvent.ACTION_DOWN, points.first())
            points.forEach { send(MotionEvent.ACTION_MOVE, it) }
            if (editor.doc().strokes !== had) return true
            send(MotionEvent.ACTION_CANCEL)
        }
        return false
    }
}
