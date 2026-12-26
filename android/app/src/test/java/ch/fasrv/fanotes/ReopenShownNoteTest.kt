package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.newMarkdownFanote
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A note is opened (again) and work goes on before its file has been read. The state read earlier never replaces newer
 * strokes, text or boxes, and no "Konflikt" copy of the user's own work appears.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ReopenShownNoteTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private lateinit var model: FaNotesViewModel

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < end) {
            // The clock runs too: autosaves and waits of the view model end.
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(20))
            if (until()) return
            Thread.sleep(5)
        }
        assertTrue("timed out waiting for $what", until())
    }

    private fun begin(session: InkSession, y: Double) {
        session.beginStroke()
        for (i in 0..2) session.addSample(StrokePoint(0.3 + i * 0.01, y, i * 9.0, 0.5, 0.0, 0.0, "pen"))
    }
    private fun end(session: InkSession) = session.endStroke(StrokeStyle(color = "#112233"), "2026-12-22T00:00:00.000Z")
    private fun write(y: Double) { begin(model.session, y); end(model.session); model.inkEdited() }
    private fun writeSplit(y: Double) { begin(model.splitSession, y); end(model.splitSession); model.splitChanged() }
    private fun box(text: String) = model.storePlacedTextField(NoteTextField(id = "tf-$text", text = text, x = 0.2, y = 0.3, page = 1, width = 0.3, fontSize = 18))
    private fun type(line: String) = model.updateMarkdown(model.markdown.value.trimEnd() + "\n$line\n")

    private fun put(name: String) {
        graph.defaultRoot.mkdirs()
        val text = "# ${name.first()}\n"
        if (name.endsWith(".fanote")) File(graph.defaultRoot, name).writeBytes(newMarkdownFanote(name.removeSuffix(".fanote"), text.toByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-11-02T08:00:00.000Z"))
        else File(graph.defaultRoot, name).writeText(text)
    }

    private fun started(ending: String) {
        put("A.$ending")
        put("B.$ending")
        graph.writeDesk(graph.readDesk() + mapOf("last-open" to "A.$ending", "fanote-format" to if (ending == "fanote") "on" else "off"))
        model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
        settle("the start") { model.open.value?.path == "A.$ending" && model.startupFinished && opened() }
    }

    private fun opened() = model.openJob?.isCompleted != false
    private fun saved() {
        model.saveInBackground()
        settle("the save") { !model.unsaved.value && !model.splitUnsaved.value && opened() }
        repeat(20) { idle(); Thread.sleep(5) }
        graph.packFanotes()
    }
    private fun notes() = graph.defaultRoot.list()!!.filter { it.endsWith(".md") || it.endsWith(".fanote") }.sorted()
    private fun disk(name: String) = NoteStore(graph.vault).peekNote(name)
    private fun ys(strokes: List<ch.fasrv.fanotes.ink.InkStroke>) = strokes.map { Math.round(it.points.first().y * 10) / 10.0 }

    private fun again(ending: String, waitForSave: Boolean = false) {
        started(ending)
        val name = "A.$ending"
        model.openPath(name)
        // Nothing of the reading arrives before the main thread is free again: this is the time while the file is read.
        write(0.2)
        type("Eins")
        box("Feld")
        settle("opened again") { opened() }
        assertEquals("the stroke stays on the page", 1, model.session.document.strokes.size)
        assertTrue("the text stays", "Eins" in model.markdown.value)
        assertEquals("the box stays", listOf("Feld"), model.noteTextFields.value.map { it.text })
        write(0.4)
        type("Zwei")
        saved()
        assertEquals(2, model.session.document.strokes.size)
        assertEquals("no second copy", listOf("A.$ending", "B.$ending"), notes())
        val note = disk(name)
        assertEquals(2, note.document.strokes.size)
        assertTrue(note.markdown, "Eins" in note.markdown && "Zwei" in note.markdown)
        assertEquals(listOf("Feld"), parseNoteTextFields(note.payload.array("textFields")).map { it.text })
    }

    /** The changed file waits for the eraser as it waits for the pen: until it lifts, nobody knows whether it was a palm. */
    @Test
    fun aChangedFileWaitsForTheEndOfAnErase() {
        started("md")
        write(0.2); saved()
        model.session.beginErase()
        File(graph.defaultRoot, "A.md").let { it.writeText(it.readText().replace("# A", "# A\n\nvon anderswo")) }
        model.openPath("A.md", force = true)
        repeat(50) { shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(20)); Thread.sleep(5) }
        assertTrue("the page stays under the eraser", "von anderswo" !in model.markdown.value)
        model.session.cancelErase("2026-12-26T10:00:00.000Z")
        settle("the changed file") { "von anderswo" in model.markdown.value && opened() }
        assertEquals(1, model.session.document.strokes.size)
    }

    /** An eraser whose end never comes holds the changed file up for ten seconds, once. */
    @Test
    fun anEraseWithoutAnEndHoldsNothingUpForGood() {
        started("md")
        write(0.2); saved()
        model.session.beginErase()
        val file = File(graph.defaultRoot, "A.md")
        fun elsewhere(text: String): Long {
            file.writeText(file.readText().replace("# A", "# A\n\n$text"))
            model.openPath("A.md", force = true)
            val from = android.os.SystemClock.uptimeMillis()
            settle(text) { text in model.markdown.value && opened() }
            return android.os.SystemClock.uptimeMillis() - from
        }
        val first = elsewhere("von anderswo")
        assertTrue("waited $first ms", first in 9_000L..14_000L)
        assertEquals(false, model.session.erasing)
        val second = elsewhere("noch einmal")
        assertTrue("waited $second ms", second < 9_000L)
        assertEquals(1, model.session.document.strokes.size)
        // Work goes on meanwhile, so the page stays and no reload ends the eraser.
        model.session.beginErase()
        model.openPath("A.md")
        type("Eins")
        settle("opened again") { opened() }
        assertTrue("the work stays", "Eins" in model.markdown.value)
        assertEquals("the eraser is not waited for again", false, model.session.erasing)
    }

    /** Every point as the file holds it: places on its grid of 1/65535 of the page, the rest exact. */
    private fun onGrid(strokes: List<ch.fasrv.fanotes.ink.InkStroke>) = strokes.map { stroke ->
        stroke.points.map { listOf(Math.floor(it.x * 65535 + 0.5), Math.floor(it.y * 65535 + 0.5), it.t, it.pressure) }
    }

    /**
     * A finger or palm rubs, an autosave writes the half-rubbed page, then the system takes the touch back (or the view goes away):
     * the page is whole again, and so is the file. A pen's rubbing stays when the view goes away. Either way nothing waits any more.
     */
    @Test
    fun whatAPalmRubbedOutIsBackInTheFileToo() {
        started("md")
        val activity = org.robolectric.Robolectric.buildActivity(android.app.Activity::class.java).create().start().resume().visible().get()
        for (end in listOf("cancel", "gone", "pen, gone")) {
            val view = InkSurfaceView(activity)
            view.session = model.session
            view.fingerDraws = true
            view.onEdited = { model.inkEdited() }
            activity.setContentView(view)
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(50))
            val tool = if (end == "pen, gone") android.view.MotionEvent.TOOL_TYPE_STYLUS else android.view.MotionEvent.TOOL_TYPE_FINGER
            val since = android.os.SystemClock.uptimeMillis()
            var step = 0
            fun touch(action: Int, x: Float) {
                val props = arrayOf(android.view.MotionEvent.PointerProperties().apply { id = 0; toolType = tool })
                val coords = arrayOf(android.view.MotionEvent.PointerCoords().apply { this.x = x; y = view.height * 0.5f; pressure = 0.5f })
                val event = android.view.MotionEvent.obtain(since, since + step++ * 8L, action, 1, props, coords, 0, 0, 1f, 1f, 0, 0, 0x4002, 0)
                view.dispatchTouchEvent(event)
                event.recycle()
            }
            fun drag() { touch(android.view.MotionEvent.ACTION_DOWN, view.width * 0.3f); for (i in 1..12) touch(android.view.MotionEvent.ACTION_MOVE, view.width * (0.3f + i * 0.02f)) }
            drag(); touch(android.view.MotionEvent.ACTION_UP, view.width * 0.54f)
            saved()
            val whole = model.session.document.strokes
            assertEquals("$end: drawn", onGrid(whole), onGrid(disk("A.md").document.strokes))
            view.inkTool = ch.fasrv.fanotes.ink.InkTool.ERASER
            touch(android.view.MotionEvent.ACTION_DOWN, view.width * 0.4f); touch(android.view.MotionEvent.ACTION_MOVE, view.width * 0.42f)
            val half = model.session.document.strokes
            assertTrue("$end: something is rubbed out", half != whole)
            assertTrue("$end: an erase runs", model.session.erasing)
            settle("$end: the autosave under the eraser") { !model.unsaved.value }
            assertEquals("$end: the file has the half", onGrid(half), onGrid(disk("A.md").document.strokes))
            if (end == "cancel") touch(android.view.MotionEvent.ACTION_CANCEL, view.width * 0.42f) else (view.parent as android.view.ViewGroup).removeView(view)
            val wanted = if (tool == android.view.MotionEvent.TOOL_TYPE_FINGER) whole else half
            assertEquals("$end: the page", wanted, model.session.document.strokes)
            assertEquals("$end: the ids", wanted.map { it.key }, model.session.document.strokes.map { it.key })
            assertEquals("$end: nothing waits", false, model.session.erasing)
            assertEquals("$end: to be saved", tool == android.view.MotionEvent.TOOL_TYPE_FINGER, model.unsaved.value)
            // Only the ordinary autosave, nobody asks for it.
            settle("$end: the autosave after it") { !model.unsaved.value }
            assertEquals("$end: the file", onGrid(wanted), onGrid(disk("A.md").document.strokes))
        }
        assertEquals("no second copy", listOf("A.md", "B.md"), notes())
    }

    @Test fun workDoneWhileTheOpenNoteIsReadAgainStaysMd() = again("md")
    @Test fun workDoneWhileTheOpenNoteIsReadAgainStaysFanote() = again("fanote")

    /** The start shows the remembered note while the user taps it too. */
    @Test
    fun tappedTwiceInARow() {
        started("md")
        model.openPath("A.md", force = true, restoring = true)
        model.openPath("A.md")
        write(0.2)
        settle("opened") { opened() }
        model.openPath("A.md")
        write(0.4)
        settle("opened") { opened() }
        saved()
        assertEquals(2, model.session.document.strokes.size)
        assertEquals(listOf("A.md", "B.md"), notes())
        assertEquals(2, disk("A.md").document.strokes.size)
    }

    /** The pen is down when the reading ends. */
    @Test
    fun aStrokeUnderThePenIsFinishedInTheReopenedNote() {
        started("md")
        model.openPath("A.md")
        begin(model.session, 0.2)
        settle("read") { opened() }
        end(model.session)
        model.inkEdited()
        saved()
        assertEquals(listOf(0.2), ys(model.session.document.strokes))
        assertEquals(listOf(0.2), ys(disk("A.md").document.strokes))
    }

    /** B is asked for and A is still shown: a very quick reading can be over at once, then it is tried again. */
    private fun leaveWhileReading() {
        repeat(50) {
            model.openPath("B.md")
            if (model.open.value?.path == "A.md") return
            model.openPath("A.md")
            settle("back") { model.open.value?.path == "A.md" && opened() }
        }
        error("the reading was always over at once")
    }

    @Test
    fun aStrokeUnderThePenBelongsToTheNoteThatIsLeft() {
        started("md")
        leaveWhileReading()
        begin(model.session, 0.2)
        repeat(30) { idle(); Thread.sleep(5) }
        end(model.session)
        model.inkEdited()
        settle("the other note") { model.open.value?.path == "B.md" && opened() }
        saved()
        assertEquals(listOf(0.2), ys(disk("A.md").document.strokes))
        assertEquals(emptyList<Double>(), ys(disk("B.md").document.strokes))
        assertEquals(listOf("A.md", "B.md"), notes())
    }

    /** The pen never comes up (a lost event): opening goes on after a while, and the stroke is in the note it was drawn on. */
    @Test
    fun aStrokeThatNeverEndsIsKeptInItsNote() {
        started("md")
        leaveWhileReading()
        begin(model.session, 0.2)
        settle("the other note") { model.open.value?.path == "B.md" && opened() }
        saved()
        assertEquals(listOf(0.2), ys(disk("A.md").document.strokes))
        assertEquals(emptyList<Double>(), ys(disk("B.md").document.strokes))
        assertEquals(emptyList<Double>(), ys(model.session.document.strokes))
    }

    /** The file changed and its reload is under way: a very quick reload can be over at once, then it is tried again. */
    private fun changedElsewhere() {
        repeat(50) { round ->
            File(graph.defaultRoot, "A.md").writeText("# A\n\nVon anderswo $round\n")
            val listeners = synchronized(graph.remoteListeners) { graph.remoteListeners.toList() }
            for (listener in listeners) listener(listOf("A.md"), emptyList())
            settle("the reload") { !opened() || "anderswo $round" in model.markdown.value }
            if ("anderswo $round" !in model.markdown.value) return
            settle("the end of the reload") { opened() }
        }
        error("the reload was always over at once")
    }

    /** Another device really changed the note: nothing of it is hidden, and this tablet's stroke is in a copy. */
    @Test
    fun aRealChangeFromAnotherDeviceStillMakesACopy() {
        started("md")
        changedElsewhere()
        write(0.2)
        saved()
        settle("the file is shown") { "Von anderswo" in model.markdown.value && opened() }
        val copy = notes().single { it !in setOf("A.md", "B.md") }
        assertTrue(copy, "Konflikt" in copy)
        assertEquals(listOf(0.2), ys(disk(copy).document.strokes))
        assertTrue("Von anderswo" in disk("A.md").markdown)
    }

    /** A pen touch that leaves nothing behind does not hide what the sync brought. */
    @Test
    fun aCancelledStrokeDoesNotHideTheChange() {
        started("md")
        changedElsewhere()
        begin(model.session, 0.2)
        repeat(20) { idle(); Thread.sleep(5) }
        model.session.cancelStroke()
        settle("the file is shown") { "Von anderswo" in model.markdown.value && opened() }
        assertEquals(listOf("A.md", "B.md"), notes())
    }

    private fun split() {
        started("md")
        model.loadSplit("B.md")
        settle("the split") { model.splitPath.value == "B.md" }
        repeat(20) { idle(); Thread.sleep(5) }
    }

    @Test
    fun aStrokeUnderThePenStaysWhenTheSplitIsReadAgain() {
        split()
        model.loadSplit("B.md", reload = true)
        begin(model.splitSession, 0.2)
        repeat(40) { idle(); Thread.sleep(5) }
        end(model.splitSession)
        model.splitChanged()
        saved()
        assertEquals(listOf(0.2), ys(model.splitSession.document.strokes))
        assertEquals(listOf(0.2), ys(disk("B.md").document.strokes))
    }

    /** Both panes are written on while the swap saves them. */
    @Test
    fun strokesWrittenWhileThePanesSwapStayInTheirNotes() {
        split()
        write(0.2)
        writeSplit(0.3)
        model.swapSplit()
        write(0.4)
        // Now the other pane is being saved, or still is the first one: a stroke in each after every step.
        var n = 0
        while (n < 6 && !opened()) {
            if (model.open.value?.path == "A.md") { write(0.5); writeSplit(0.6); n += 1 }
            Thread.sleep(3)
            idle()
        }
        settle("the swap") { opened() }
        saved()
        assertEquals(listOf("A.md", "B.md"), notes())
        assertEquals(listOf(0.2, 0.4) + List(n) { 0.5 }, ys(disk("A.md").document.strokes))
        assertEquals(listOf(0.3) + List(n) { 0.6 }, ys(disk("B.md").document.strokes))
    }

    /** A move of a file waits until the test lets it go on. */
    private class SlowMove(private val from: ch.fasrv.fanotes.vault.VaultIo) : ch.fasrv.fanotes.vault.VaultIo by from {
        val go = java.util.concurrent.CountDownLatch(1)
        @Volatile var waiting = false
        override fun move(from: String, to: String) {
            if (from.startsWith("B.")) { waiting = true; go.await(20, java.util.concurrent.TimeUnit.SECONDS) }
            this.from.move(from, to)
        }
    }

    /** The autosave of the split asks for its turn while the note is being renamed: it gets it when the note has its new name. */
    private fun splitDrawnWhileRenamed(ending: String) {
        val slow = SlowMove(ch.fasrv.fanotes.vault.DirectoryVault(graph.defaultRoot.toPath()))
        graph.useSaf(slow, "content://test/tree/slow-move-$ending")
        started(ending)
        model.loadSplit("B.$ending")
        settle("the split") { model.splitPath.value == "B.$ending" }
        writeSplit(0.2)
        saved()
        model.message.value = null
        model.rename("B.$ending", "Neu")
        settle("the rename under way") { slow.waiting }
        writeSplit(0.4)
        shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(5))
        assertTrue("the autosave waits", model.splitUnsaved.value)
        slow.go.countDown()
        settle("renamed") { model.splitPath.value == "Neu.$ending" }
        settle("the save") { !model.splitUnsaved.value && opened() }
        saved()
        assertEquals("one note under its new name, no copy", listOf("A.$ending", "Neu.$ending"), notes())
        assertEquals(listOf(0.2, 0.4), ys(disk("Neu.$ending").document.strokes))
        assertEquals("the pane shows it", listOf(0.2, 0.4), ys(model.splitSession.document.strokes))
        assertEquals("nothing had to be kept aside", emptyList<Any>(), graph.noteRecovery.list())
        assertEquals(null, model.message.value)
    }

    @Test
    fun aSplitNoteDrawnOnWhileItIsRenamedKeepsTheStroke() = splitDrawnWhileRenamed("md")

    @Test
    fun aSplitArchiveDrawnOnWhileItIsRenamedKeepsTheStroke() = splitDrawnWhileRenamed("fanote")
}
