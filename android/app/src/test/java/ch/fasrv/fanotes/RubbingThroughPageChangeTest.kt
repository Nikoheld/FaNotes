package ch.fasrv.fanotes

import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.widget.EditText
import androidx.lifecycle.ViewModelStore
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkTool
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import java.io.File
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A hand lies on the page and rubs (finger draws, eraser), the other hand or a key changes the page, then the rubbing turns out
 * to be a palm. The page is then the one the change makes without any palm: no line twice, none at its old place, no extra step.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class, qualifiers = "w1280dp-h1600dp-port-mdpi")
class RubbingThroughPageChangeTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private val text = "# A\n\neins\n\n# B\n\nzwei\n"

    private fun rest(ms: Long = 20) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < end) { rest(); if (until()) return; Thread.sleep(5) }
        assertTrue("timed out waiting for $what", until())
    }

    private val open = ArrayList<() -> Unit>()

    /** Ends the windows and view models used so far: Robolectric keeps them, and all classes of a shard share one process. */
    @After fun closeAll() {
        open.forEach { it() }
        open.clear()
        rest()
    }

    private inner class Desk(val textMode: Boolean, val split: Boolean = false) {
        val model: FaNotesViewModel
        val page: NotePageView
        val ink: InkSurfaceView
        private val root: View get() = if (split) ink else page
        private var since = 0L
        private val down = LinkedHashMap<Int, Triple<Int, Float, Float>>()
        val session: InkSession get() = if (split) model.splitSession else model.session

        init {
            closeAll()
            graph.defaultRoot.mkdirs()
            graph.defaultRoot.listFiles()!!.filter { it.name.endsWith(".md") || it.name.endsWith(".famd") }.forEach { it.delete() }
            File(graph.defaultRoot, "A.md").writeText(text)
            File(graph.defaultRoot, "S.md").writeText(text)
            // A note with a stroke of its own, as the desktop app writes it.
            val inserted = "# C\n\ndrei\n\n<!-- fanotes-ink:c-ink -->\n"
            val json = """{"schema":"fanotes-famd-v1","updatedAt":"2026-12-01T10:00:00.000Z","ink":{"schemaVersion":1,"title":"Handschrift","paperStyle":"lines","sourceWidth":900,"sourceHeight":1273,"createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","strokes":[{"baseWidth":4,"color":"#112233","pressureEnabled":true,"points":[{"x":0.2,"y":0.1,"t":1,"pressure":0.5},{"x":0.3,"y":0.1,"t":2,"pressure":0.5}]}]},"worksheets":[],"textFields":[]}"""
            File(graph.defaultRoot, "B.md").writeText(inserted)
            File(graph.defaultRoot, "B.famd").writeText("$inserted\n<!-- fanotes-famd:v1 chars=${json.length} -->\n$json")
            graph.writeDesk(graph.readDesk() + mapOf("last-open" to "A.md", "fanote-format" to "off"))
            model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
            settle("the start") { model.open.value?.path == "A.md" && model.startupFinished && model.openJob?.isCompleted != false }
            val window = Robolectric.buildActivity(android.app.Activity::class.java).create().start().resume().visible()
            val store = ViewModelStore().apply { put("model", model) }
            open += { window.pause().stop().destroy(); store.clear() }
            val activity = window.get()
            page = NotePageView(activity)
            if (split) {
                model.openInSplit("S.md")
                settle("the split") { model.splitPath.value == "S.md" && model.splitMarkdown.value.trimEnd() == text.trimEnd() }
                ink = InkSurfaceView(activity).apply { splitPane = true; onChanged = { model.splitChanged() } }
                ink.session = model.splitSession
                model.beforeSplitChange = { ink.takeBackRubbing() }
                activity.setContentView(ink)
            } else {
                ink = page.ink
                activity.setContentView(page)
            }
            // As MainActivity wires them.
            page.attachSession(model.session)
            page.ink.onChanged = { model.noteChanged() }
            page.ink.onEdited = { model.inkEdited() }
            page.onToggleHeading = { model.toggleHeadingAtVisibleLine(it) }
            page.onEditorFold = { command, offset -> model.foldEditorCommand(command, offset) }
            page.onUnfoldHeading = { model.unfoldHeading(it) }
            page.onClear = { model.clearInk() }
            page.onUndo = { model.undo() }
            model.noteInsert.textHeight = { text -> text.replace(Regex("<!--.*?-->"), "").let { if (it.isBlank()) 0.0 else it.split('\n').size * 27.5 } }
            model.beforePageChange = { page.ink.takeBackRubbing() }
            show(); rest(100); show(); rest(50)
            check(ink.width == 1280 && ink.height > 1200) { "${ink.width} x ${ink.height}" }
            line(300f); line(620f)
            val first = session.document.strokes[0].points
            assertEquals(ch.fasrv.fanotes.ink.SECTION_PLACE_DONE, insertSection(first.first().y - 0.005))
            val (one, two) = session.document.strokes.sortedBy { it.points.first().y }
            assertEquals(ch.fasrv.fanotes.ink.SECTION_PLACE_DONE, insertSection((one.points.last().y + two.points.first().y) / 2))
            show(); rest(50)
        }

        private fun insertSection(y: Double): String {
            if (!split) return model.insertSection(y)
            val before = session.document
            session.updateDocument(ch.fasrv.fanotes.ink.insertSection(before, y))
            return ch.fasrv.fanotes.ink.sectionInsertNotice(before, session.document)
        }

        fun show() {
            if (split) { ink.inkTool = InkTool.ERASER; ink.fingerDraws = true; ink.refresh(); return }
            page.apply("A.md", model.markdown.value, InkTool.ERASER, StrokeStyle(), "dots", true, textMode, "", false, false, false, false, folded = model.foldedHeadings.value)
            page.ink.refresh()
        }

        private fun norm(x: Float, y: Float): Pair<Double, Double> {
            val norm = InkSurfaceView::class.java.getDeclaredMethod("pageNorm", Float::class.java, Float::class.java).apply { isAccessible = true }.invoke(ink, x, y) as Pair<*, *>
            return norm.first as Double to norm.second as Double
        }
        /** Beside the text column, where the page is free in text mode too. */
        private val marginX get() = ink.cameraLeft() + 26f * ink.cameraScale()
        private fun line(top: Float) {
            session.beginStroke()
            for (i in 0..40) norm(marginX, top + i * 4f).let { session.addSample(StrokePoint(it.first, it.second, i * 9.0, 0.5, 0.0, 0.0, "pen")) }
            session.endStroke(StrokeStyle(color = "#112233"), "2026-12-22T00:00:00.000Z")
        }
        private fun screenY(y: Double): Float {
            val a = norm(marginX, 0f).second; val b = norm(marginX, 1000f).second
            return ((y - a) / (b - a) * 1000).toFloat()
        }

        private fun send(action: Int, flags: Int = 0) {
            rest(8)
            val now = SystemClock.uptimeMillis()
            if (action == MotionEvent.ACTION_DOWN) since = now
            val props = down.map { (key, value) -> MotionEvent.PointerProperties().apply { id = key; toolType = value.first } }.toTypedArray()
            val coords = down.values.map { MotionEvent.PointerCoords().apply { x = it.second; y = it.third; pressure = 0.5f } }.toTypedArray()
            val event = MotionEvent.obtain(since, now, action, down.size, props, coords, 0, 0, 1f, 1f, 0, 0, 0x4002, flags)
            root.dispatchTouchEvent(event)
            event.recycle()
        }
        private fun of(id: Int, action: Int) = action or (down.keys.indexOf(id) shl MotionEvent.ACTION_POINTER_INDEX_SHIFT)

        fun palmDrags() {
            ink.inkTool = InkTool.LASSO
            ink.fingerDraws = false
            val index = session.document.strokes.indexOfFirst { it.points.size == 41 }
            session.selectIndices(setOf(index))
            val y = screenY(session.document.strokes[index].points[18].y)
            val before = points()
            down[0] = Triple(MotionEvent.TOOL_TYPE_FINGER, marginX, y)
            send(MotionEvent.ACTION_DOWN)
            down[0] = Triple(MotionEvent.TOOL_TYPE_FINGER, marginX + 60f, y)
            send(MotionEvent.ACTION_MOVE)
            assertNotEquals("the finger moved ink", before, points())
        }

        /** The palm rubs over the middle of the stroke in section [section]. */
        fun palmRubs(section: Int, tool: Int = MotionEvent.TOOL_TYPE_FINGER) {
            val before = points()
            val stroke = session.document.strokes.filter { it.points.size == 41 }.sortedBy { it.points.first().y }.let { if (it.size == 1) it[0] else it[section] }
            val y = screenY(stroke.points[18].y)
            down[0] = Triple(tool, marginX - 3f, y); send(MotionEvent.ACTION_DOWN)
            for (i in 1..5) { down[0] = Triple(tool, marginX - 3f + i, y + i * 2f); send(MotionEvent.ACTION_MOVE) }
            assertTrue("a rubbing runs", session.erasing)
            assertNotEquals("it took something", before, points())
        }
        fun secondFingerTaps(view: View, x: Float, y: Float) {
            assertTrue("the fold mark is on show", view.visibility == View.VISIBLE)
            down[1] = Triple(MotionEvent.TOOL_TYPE_FINGER, view.left + x, view.top + y)
            val alone = down.size == 1
            send(if (alone) MotionEvent.ACTION_DOWN else of(1, MotionEvent.ACTION_POINTER_DOWN))
            send(if (alone) MotionEvent.ACTION_UP else of(1, MotionEvent.ACTION_POINTER_UP))
            down.remove(1)
        }
        fun lifts() { send(MotionEvent.ACTION_UP); down.clear() }
        /** The system takes the touch back, or the pen lands on the page. */
        fun wasAPalm(end: String) {
            show()
            if (end == "pen") {
                down[2] = Triple(MotionEvent.TOOL_TYPE_STYLUS, marginX, 1300f)
                send(of(2, MotionEvent.ACTION_POINTER_DOWN))
            } else {
                send(MotionEvent.ACTION_CANCEL, MotionEvent.FLAG_CANCELED)
                down.clear()
            }
        }
        fun child(name: String) = NotePageView::class.java.getDeclaredField(name).apply { isAccessible = true }.get(page) as View
        fun points() = session.document.strokes.map { stroke -> stroke.points.map { Math.round(it.x * 5000) to Math.round(it.y * 5000) }.let { "${it.size}:${it.first()}-${it.last()}" } }.sorted()
        fun steps(): Int { session.endErase(); var count = 0; while (session.undo()) count += 1; return count }
    }

    private class Route(val name: String, val textMode: Boolean, val section: Int, val split: Boolean = false, val before: Desk.() -> Unit = {}, val change: Desk.() -> Unit)

    private fun Desk.foldKey(code: Int, alt: Boolean = false) {
        val editor = child("editor") as EditText
        editor.requestFocus(); editor.setSelection(1)
        val meta = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON or if (alt) KeyEvent.META_ALT_ON or KeyEvent.META_ALT_LEFT_ON else KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
        for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) editor.dispatchKeyEventPreIme(KeyEvent(0, 0, action, code, 0, meta))
    }

    private fun route(route: Route) {
        val wrong = ArrayList<String>()
        fun run(end: String?): Triple<List<String>, List<String>, Int> {
            val desk = Desk(route.textMode, route.split)
            with(desk) {
                route.before(this); show(); rest(50)
                val from = points()
                if (end != null) palmRubs(route.section)
                val under = points()
                route.change(this)
                assertNotEquals("${route.name}: the page changed", under, points())
                if (end != null) wasAPalm(end)
                val after = points()
                return Triple(from, after, steps())
            }
        }
        val (_, wanted, steps) = run(null)
        for (end in listOf("cancel", "pen")) {
            val (_, got, gotSteps) = run(end)
            println("RUB ${if (got == wanted && gotSteps == steps) "ok " else "BAD"} ${route.name}, $end: wanted $wanted in $steps steps, got $got in $gotSteps steps")
            if (got != wanted || gotSteps != steps) wrong += "${route.name}, $end"
        }
        assertEquals(emptyList<String>(), wrong)
    }

    private val foldRubbed = Route("fold mark, rubbed section folds", true, 0) { child("foldMarks").let { secondFingerTaps(it, it.width / 2f, 8f) } }
    private val foldAbove = Route("fold mark, section above folds", true, 1) { child("foldMarks").let { secondFingerTaps(it, it.width / 2f, 8f) } }
    private val foldKey = Route("Ctrl+Shift+[", true, 1) { foldKey(KeyEvent.KEYCODE_LEFT_BRACKET) }
    private val foldAll = Route("Ctrl+Alt+[", true, 1) { foldKey(KeyEvent.KEYCODE_LEFT_BRACKET, alt = true) }
    private val jump = Route("jump into a folded section", false, 1, before = { model.toggleHeadingFold(1) }) { page.revealLine(3) }
    private val clear = Route("clear", false, 1) { page.handleToolbarAction("clear") }
    private val insert = Route("insert a note with ink", false, 1) {
        val before = model.markdown.value
        model.noteInsert.insertVaultNote("B.md")
        settle("the insertion") { model.noteInsert.state.value.let { it is NoteInsertFlow.State.Closed || it is NoteInsertFlow.State.Failed } }
        assertEquals(NoteInsertFlow.State.Closed, model.noteInsert.state.value)
        assertNotEquals(before, model.markdown.value)
        assertTrue("its stroke came along", session.document.strokes.any { it.points.size == 2 })
    }
    private val splitAbove = Route("split, section above folds", false, 1, split = true) { model.toggleSplitHeading(1) }
    private val splitRubbed = Route("split, rubbed section folds", false, 0, split = true) { model.toggleSplitHeading(1) }

    @Test fun aSecondFingerFoldsTheRubbedSection() = route(foldRubbed)
    @Test fun aSecondFingerFoldsTheSectionAbove() = route(foldAbove)
    @Test fun aKeyFoldsTheSectionAbove() = route(foldKey)
    @Test fun aKeyFoldsAll() = route(foldAll)
    @Test fun aJumpOpensTheSectionAbove() = route(jump)
    @Test fun allInkIsCleared() = route(clear)
    @Test fun aNoteIsInserted() = route(insert)
    @Test fun theSplitFoldsTheSectionAbove() = route(splitAbove)
    @Test fun theSplitFoldsTheRubbedSection() = route(splitRubbed)

    /** A pen is no palm: what it rubs out while the page changes stays rubbed out, as if it had lifted before the change. */
    @Test fun thePensOwnErasingStays() {
        val wrong = ArrayList<String>()
        for (route in listOf(foldRubbed, foldAbove, foldKey, foldAll, jump, clear, insert, splitAbove, splitRubbed)) {
            fun run(liftsFirst: Boolean): Pair<List<String>, Int> = with(Desk(route.textMode, route.split)) {
                route.before(this); show(); rest(50)
                palmRubs(route.section, MotionEvent.TOOL_TYPE_STYLUS)
                if (liftsFirst) lifts()
                route.change(this)
                if (!liftsFirst) { assertTrue("${route.name}: the pen still rubs", session.erasing); lifts() }
                points() to steps()
            }
            val wanted = run(true)
            val got = run(false)
            println("PEN ${if (got == wanted) "ok " else "BAD"} ${route.name}: wanted $wanted, got $got")
            if (got != wanted) wrong += route.name
        }
        assertEquals(emptyList<String>(), wrong)
    }

    /** Somebody who really rubs with a finger, lifts it and folds then: it stays rubbed out, as one step. */
    @Test fun aFingersErasingStaysWhenItEndedBeforeTheFold() {
        for (route in listOf(foldAbove, foldRubbed, splitAbove)) with(Desk(route.textMode, route.split)) {
            val whole = points()
            palmRubs(route.section)
            lifts()
            val rubbed = points()
            route.change(this)
            assertNotEquals("${route.name}: folded", rubbed, points())
            assertTrue(session.undo())
            assertEquals("${route.name}: the fold is one step", rubbed, points())
            assertTrue(session.undo())
            assertEquals("${route.name}: the rubbing is one step", whole, points())
        }
    }

    /** Asked while nobody rubs, it changes nothing: no save, no step, the insertion's target stays; a pen's stroke goes on. */
    @Test fun nothingHappensWhenNobodyRubs() {
        for (split in listOf(false, true)) with(Desk(false, split)) {
            settle("saved") { !model.unsaved.value && !model.splitUnsaved.value }
            fun state() = listOf(points(), session.undoStamp, session.changeCount, session.generation, model.markdown.value, model.unsaved.value, model.splitUnsaved.value, session.livePoints.size)
            val before = state()
            val document = session.document
            fun ask() { model.beforePageChange(); model.beforeSplitChange() }
            ask()
            assertEquals(before, state())
            session.beginStroke()
            session.addSample(StrokePoint(0.5, 0.5, 0.0, 0.5, 0.0, 0.0, "pen"))
            ask()
            assertEquals(1, session.livePoints.size)
            session.cancelStroke()
            assertEquals(before, state())
            assertTrue("the very same page", document === session.document)
        }
    }

    @Test fun bothPanesReturnHeldInkBeforeThePageChanges() {
        for (split in listOf(false, true)) with(Desk(false, split)) {
            val whole = points()
            if (split) model.undoSplit() else model.undo()
            val before = points()
            palmDrags()
            if (split) model.beforeSplitChange() else model.beforePageChange()
            assertEquals(before, points())
            if (split) model.redoSplit() else model.redo()
            assertEquals(whole, points())
            lifts()
        }
    }

    @Test fun typingInABoxDuringADragKeepsTheOldRedo() = with(Desk(false)) {
        val box = ch.fasrv.fanotes.desk.NoteTextField(id = "box", page = 1, x = 0.5, y = 0.3, width = 0.3, text = "A", fontSize = 16)
        model.storePlacedTextField(box)
        model.undo()
        val before = points()
        palmDrags()
        model.updateNoteTextFieldText(box.id, "B")
        model.beforePageChange()
        assertEquals(before, points())
        assertEquals("B", model.noteTextFields.value.single().text)
        assertTrue(session.canRedo)
        model.redo()
        assertEquals("B", model.noteTextFields.value.single().text)
    }

    /** The page and the split of the app are wired as this test wires them. */
    @Test fun theAppWiresBothPages() {
        val source = listOf(File("src/main/java/ch/fasrv/fanotes/MainActivity.kt"), File("android/app/src/main/java/ch/fasrv/fanotes/MainActivity.kt")).first { it.isFile }.readText()
        assertTrue("page", "model.beforePageChange = { page.ink.takeBackRubbing() }" in source)
        assertTrue("split", "model.beforeSplitChange = { pane.get()?.takeBackRubbing() }" in source)
    }

    /** Undo by the other hand takes the rubbing itself back: nothing is left to come back. */
    @Test fun undoUnderAPalm() {
        for (end in listOf("cancel", "pen")) with(Desk(false)) {
            val whole = points()
            palmRubs(1)
            page.onUndo()
            wasAPalm(end)
            assertEquals(end, whole, points())
        }
    }
}
