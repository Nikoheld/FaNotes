package ch.fasrv.fanotes

import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.WorkspaceMemory
import ch.fasrv.fanotes.desk.workspaceMemoryJson
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.VaultIo
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A note whose handwriting could not be loaded (too large, not here yet, unreadable) is shown to read and takes no work,
 * and work that cannot be saved is kept without holding the user in its note.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class UnloadedInkTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private lateinit var model: FaNotesViewModel
    /** Files over this size are too large to open. */
    @Volatile private var limit = Long.MAX_VALUE
    /** The note is write-protected: every save of it fails. */
    @Volatile private var locked = false
    @Volatile private var unreachable = false

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()
    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(20))
            if (until()) return
            Thread.sleep(5)
        }
        assertTrue("timed out waiting for $what, message ${model.message.value}", until())
    }
    private fun quiet() = repeat(60) { shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(100)); Thread.sleep(3) }

    private fun line(session: InkSession, y: Double) {
        session.beginStroke()
        for (i in 0..60) session.addSample(StrokePoint(0.1 + i * 0.01, y, i * 9.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#112233"), "2026-12-22T00:00:00.000Z")
    }

    private fun file(name: String) = File(graph.defaultRoot, name)
    private fun copies() = File(graph.defaultRoot.parentFile, "note-recovery").listFiles().orEmpty().filter { it.name.endsWith(".json") }

    /** `B.md` holds 20 strokes; `C.md` is open. */
    private fun vault() {
        graph.defaultRoot.mkdirs()
        val plain = NoteStore(graph.vault)
        for (name in listOf("A.md", "B.md")) {
            file(name).writeText("# $name\n")
            val ink = InkSession(plain.readNote(name).document)
            for (i in 1..20) line(ink, i * 0.04)
            plain.save(plain.readNote(name), ink.document, "# $name\n\nGetippt\n")
        }
        file("C.md").writeText("# C\n")
        val io = graph.vault
        val guarded = object : VaultIo by io {
            override fun isReadOnly(path: String) = locked && path.startsWith("B.") || io.isReadOnly(path)
            override fun read(path: String): ByteArray? = if (unreachable && path.startsWith("B.")) throw java.io.IOException("no answer") else io.read(path)
        }
        graph.store = NoteStore(guarded, noteReadLimit = { limit })
        graph.writeDesk(graph.readDesk() + mapOf("last-open" to "C.md", "fanote-format" to "off"))
    }
    private fun start(active: String = "C.md") {
        model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
        settle("the start") { shown() == active && model.startupFinished && opened() }
    }
    private fun opened() = model.openJob?.isCompleted != false
    private fun shown() = model.open.value?.path ?: model.unloaded.value?.path
    private fun missing(split: Boolean) = (if (split) model.splitUnloaded.value?.takeIf { it.path == model.splitPath.value } else model.unloaded.value)?.missing?.name
    private fun strokes(split: Boolean) = (if (split) model.splitSession else model.session).document.strokes.size
    private fun text(split: Boolean) = if (split) model.splitMarkdown.value else model.markdown.value

    private fun show(name: String, split: Boolean) {
        if (split) { model.loadSplit(name); settle("the split") { model.splitPath.value == name && (missing(true) != null || model.splitEditable.value) } }
        else { model.openPath(name); settle("the note") { shown() == name && opened() } }
    }

    private fun work(split: Boolean) {
        val session = if (split) model.splitSession else model.session
        line(session, 0.9)
        if (split) { model.splitChanged(); model.updateSplitMarkdown(model.splitMarkdown.value + "\nneu\n") }
        else {
            model.inkEdited()
            model.updateMarkdown(model.markdown.value + "\nneu\n")
            model.storePlacedTextField(NoteTextField(id = "tf-1", text = "Feld", x = 0.2, y = 0.3, page = 1, width = 0.3, fontSize = 18))
        }
    }

    private fun takesNothing(why: String, split: Boolean, break_: () -> Unit) {
        vault()
        break_()
        val famd = file("B.famd").takeIf { it.exists() }?.readBytes()
        val markdown = file("B.md").readBytes()
        start()
        show("B.md", split)
        assertEquals(why, missing(split))
        assertTrue("the text stays readable: ${text(split)}", "Getippt" in text(split))
        work(split)
        quiet()
        assertEquals("nothing stays on the page that is saved nowhere", 0, strokes(split))
        assertFalse("neu" in text(split))
        assertTrue(model.noteTextFields.value.isEmpty())
        assertEquals(INK_NOT_LOADED_NOTICE, model.message.value)
        assertFalse(model.unsaved.value || model.splitUnsaved.value)
        assertArrayEquals(famd, file("B.famd").takeIf { it.exists() }?.readBytes())
        assertArrayEquals(markdown, file("B.md").readBytes())
        assertEquals(emptyList<File>(), copies())
        // It never holds the user.
        limit = Long.MAX_VALUE
        show("A.md", split)
        assertEquals(null, missing(split))
        assertEquals(20, strokes(split))
    }

    private fun record(name: String) = File(graph.defaultRoot, ".fanotes/assets/${NoteStore(graph.vault).peekNote("$name.md").inkId}.json")
    /** Neither the page nor its copy in the drawing library is here: with the copy the note opens from that. */
    private fun notArrived(name: String) { record(name).delete(); file("$name.famd").delete() }

    private fun damage() = file("B.famd").let { f -> f.writeBytes(f.readBytes().also { b -> for (i in b.size / 2 until b.size / 2 + 40) b[i] = 'x'.code.toByte() }) }

    @Test fun tooLargeInTheMainView() = takesNothing("TOO_LARGE", split = false) { limit = 600 }
    @Test fun tooLargeInTheSplit() = takesNothing("TOO_LARGE", split = true) { limit = 600 }
    @Test fun aLibraryCopyTooLargeInTheMainView() = takesNothing("TOO_LARGE", split = false) { file("B.famd").delete(); limit = 600 }
    @Test fun aLibraryCopyTooLargeInTheSplit() = takesNothing("TOO_LARGE", split = true) { file("B.famd").delete(); limit = 600 }
    @Test fun aLibraryCopyThatIsUnreadableInTheMainView() = takesNothing("PENDING", split = false) { record("B").writeText("{\"strokes\":[{"); file("B.famd").delete() }
    @Test fun aLibraryCopyThatIsUnreadableInTheSplit() = takesNothing("PENDING", split = true) { record("B").writeText("{\"strokes\":[{"); file("B.famd").delete() }

    /** The handwriting is only in the drawing library: the note opens with it, takes work, and has a page of its own then. */
    private fun opensFromTheLibrary(split: Boolean) {
        vault()
        file("B.famd").delete()
        start()
        show("B.md", split)
        assertEquals(null, missing(split))
        assertEquals(20, strokes(split))
        work(split)
        settle("the save") { !model.unsaved.value && !model.splitUnsaved.value && file("B.famd").exists() }
        val stored = NoteStore(graph.vault).peekNote("B.md")
        assertEquals(21, stored.document.strokes.size)
        assertTrue("neu" in stored.markdown)
        assertFalse(stored.inkFromCopy)
    }
    @Test fun aNoteOnlyInTheLibraryOpensInTheMainView() = opensFromTheLibrary(split = false)
    @Test fun aNoteOnlyInTheLibraryOpensInTheSplit() = opensFromTheLibrary(split = true)

    @Test fun notArrivedInTheMainView() = takesNothing("PENDING", split = false) { notArrived("B") }
    @Test fun notArrivedInTheSplit() = takesNothing("PENDING", split = true) { notArrived("B") }
    @Test fun damagedInTheMainView() = takesNothing("UNREADABLE", split = false) { damage() }
    @Test fun damagedInTheSplit() = takesNothing("UNREADABLE", split = true) { damage() }

    @Test
    fun loadAgainBringsTheHandwritingBack() {
        vault()
        limit = 600
        start()
        show("B.md", split = false)
        show("A.md", split = true)
        model.loadUnloadedAgain()
        settle("the second try") { opened() }
        assertEquals("TOO_LARGE", missing(false))
        limit = Long.MAX_VALUE
        model.loadUnloadedAgain()
        settle("the note") { model.open.value?.path == "B.md" && opened() }
        assertEquals(20, strokes(false))
        model.loadSplitAgain()
        settle("the split") { model.splitEditable.value }
        assertEquals(20, strokes(true))
        work(false)
        model.saveInBackground()
        settle("the save") { !model.unsaved.value }
        assertEquals(21, NoteStore(graph.vault).peekNote("B.md").document.strokes.size)
    }

    /** The heap was full of memory that only waited for its cleanup: one cleanup, and the note opens. */
    @Test
    fun aSecondLookAfterCleaningUpOpensTheNote() {
        vault()
        val asked = AtomicInteger()
        start()
        graph.store = NoteStore(graph.vault, noteReadLimit = {
            // The search index and the note list read in the background too: only the pane's own readings count.
            val pane = Throwable().stackTrace.any { "readForPane" in it.methodName }
            if (pane && asked.incrementAndGet() == 1) 600 else Long.MAX_VALUE
        })
        show("B.md", split = true)
        assertEquals(null, missing(true))
        assertEquals(20, strokes(true))
        assertEquals("one more read, not more", 2, asked.get())
    }

    private fun missingHandwritingAppearsWhenTheSyncBringsIt(split: Boolean) {
        vault()
        val famd = file("B.famd").readBytes()
        notArrived("B")
        start()
        show("B.md", split)
        assertEquals("PENDING", missing(split))
        file("B.famd").writeBytes(famd)
        for (listener in synchronized(graph.remoteListeners) { graph.remoteListeners.toList() }) listener(listOf("B.famd"), emptyList())
        settle("the handwriting, split $split") { strokes(split) == 20 && missing(split) == null }
    }
    @Test fun theSyncBringsTheHandwritingInTheMainView() = missingHandwritingAppearsWhenTheSyncBringsIt(split = false)
    @Test fun theSyncBringsTheHandwritingInTheSplit() = missingHandwritingAppearsWhenTheSyncBringsIt(split = true)

    private fun aLaterReloadThatFailsLocksThePageAndKeepsTheWork(split: Boolean) {
        limit = Long.MAX_VALUE
        vault()
        start()
        show("B.md", split)
        work(split)
        model.saveInBackground()
        settle("the save") { !model.unsaved.value && !model.splitUnsaved.value }
        limit = 600
        for (listener in synchronized(graph.remoteListeners) { graph.remoteListeners.toList() }) listener(listOf("B.famd"), emptyList())
        settle("the lock, split $split") { missing(split) == "TOO_LARGE" }
        line(if (split) model.splitSession else model.session, 0.95)
        if (split) model.splitChanged() else model.inkEdited()
        quiet()
        assertEquals(0, strokes(split))
        assertEquals(21, NoteStore(graph.vault).peekNote("B.md").document.strokes.size)
    }
    @Test fun aLaterReloadFailsInTheMainView() = aLaterReloadThatFailsLocksThePageAndKeepsTheWork(split = false)
    @Test fun aLaterReloadFailsInTheSplit() = aLaterReloadThatFailsLocksThePageAndKeepsTheWork(split = true)

    /** A page that is shown is worth more than storage that does not answer right now. */
    @Test
    fun aPageStaysWhenItsStorageDoesNotAnswer() {
        vault()
        start()
        show("B.md", split = false)
        unreachable = true
        model.openPath("B.md", force = true)
        settle("the answer") { opened() && model.message.value != null }
        unreachable = false
        assertEquals("B.md", model.open.value?.path)
        assertEquals(20, strokes(false))
    }

    @Test
    fun aRestoredSplitThatCannotBeReadIsNoEmptyPage() {
        vault()
        damage()
        graph.writeWorkspace(graph.vaultId, workspaceMemoryJson(WorkspaceMemory(tabs = listOf("C.md", "B.md"), pinned = emptyList(), active = "C.md", split = "B.md")))
        start()
        assertEquals("B.md", model.splitPath.value)
        assertFalse("no pen before the note is read", model.splitEditable.value)
        settle("the split") { missing(true) == "UNREADABLE" }
        line(model.splitSession, 0.5)
        model.splitChanged()
        assertEquals(0, strokes(true))
        assertEquals(INK_NOT_LOADED_NOTICE, model.message.value)
    }

    @Test
    fun panesSwapWhenOneHasNoHandwriting() {
        vault()
        notArrived("B")
        start()
        show("A.md", split = false)
        show("B.md", split = true)
        model.swapSplit()
        settle("swapped") { shown() == "B.md" && model.splitPath.value == "A.md" && model.splitEditable.value }
        assertEquals("PENDING", missing(false))
        assertEquals(20, strokes(true))
        model.swapSplit()
        settle("and back") { model.open.value?.path == "A.md" && model.splitPath.value == "B.md" && missing(true) == "PENDING" }
        assertEquals(20, strokes(false))
        model.closeTab("B.md")
        settle("closed") { model.splitPath.value == null }
    }

    @Test
    fun aTabWithoutItsHandwritingCloses() {
        vault()
        notArrived("B")
        start()
        show("B.md", split = false)
        model.closeTabs("all")
        settle("closed") { shown() == null }
        assertEquals("", model.markdown.value)
    }

    private fun unsavable(split: Boolean) {
        vault()
        start()
        show("B.md", split)
        locked = true
        work(split)
    }

    /** Leaving a note that cannot be saved: allowed, with all of the work in a copy of its own. */
    private fun aNoteThatCannotBeSavedDoesNotHoldTheUser(split: Boolean) {
        unsavable(split)
        val before = copies().size
        show("A.md", split)
        assertEquals(20, strokes(split))
        assertEquals(WORK_KEPT_NOTICE.replace("{1}", "B"), model.message.value)
        assertEquals(before + 1, copies().size)
        val newest = copies().maxByOrNull { it.lastModified() }!!.readText()
        assertTrue(newest.startsWith("{\"format\":\"fanotes-recovery-v1\",\"path\":\"B.md\",\"savedAt\":\""))
        val ink = (ch.fasrv.fanotes.json.parseJson(newest) as ch.fasrv.fanotes.json.JsonValue.Obj).obj("ink")!!
        assertEquals(21, ink.array("strokes")!!.items.size)
        assertTrue("neu" in newest)
        if (!split) assertTrue("the text box is in the copy", "Feld" in newest)
        locked = false
    }
    @Test fun anUnsavableNoteIsLeftInTheMainView() = aNoteThatCannotBeSavedDoesNotHoldTheUser(split = false)
    @Test fun anUnsavableNoteIsLeftInTheSplit() = aNoteThatCannotBeSavedDoesNotHoldTheUser(split = true)

    /** The way back: the copy opens as a new note beside the old one, and goes only when the user says so. */
    @Test
    fun theWorkInACopyComesBackAsANewNote() {
        unsavable(split = false)
        show("A.md", split = false)
        locked = false
        val old = file("B.famd").readBytes()
        model.openRecoveryCopies()
        settle("the list") { model.recoveryCopies.value != null }
        val copy = model.recoveryCopies.value!!.single()
        assertEquals("B.md", copy.path)
        assertTrue(copy.complete)
        model.restoreRecoveryCopy(copy)
        settle("the new note") { shown() == "B (wiederhergestellt).md" && opened() && model.message.value == RECOVERY_RESTORED_NOTICE }
        assertEquals(21, strokes(false))
        assertTrue("neu" in text(false))
        assertEquals(listOf("Feld"), model.noteTextFields.value.map { it.text })
        assertArrayEquals(old, file("B.famd").readBytes())
        assertEquals(null, model.recoveryCopies.value)
        assertTrue("the copy stays", copy.file.exists())

        model.openRecoveryCopies()
        settle("the list") { model.recoveryCopies.value != null }
        model.askDeleteRecoveryCopy(model.recoveryCopies.value!!.single())
        quiet()
        assertTrue("nothing goes before the answer", copy.file.exists())
        model.dismissConfirm()
        quiet()
        assertTrue(copy.file.exists())
        model.askDeleteRecoveryCopy(model.recoveryCopies.value!!.single())
        model.acceptConfirm()
        settle("the deletion") { model.recoveryCopies.value?.isEmpty() == true }
        assertFalse(copy.file.exists())
    }

    @Test
    fun laterWorkNeverReplacesAnEarlierCopy() {
        unsavable(false)
        val old = File(graph.defaultRoot.parentFile, "note-recovery").apply { mkdirs() }.let { graph.noteRecovery.fileFor("B.md") }.apply { writeText("{\"old\":true}") }
        show("A.md", split = false)
        val first = (copies() - old).single()
        val kept = first.readBytes()
        show("B.md", split = false)
        assertEquals("the file as it was", 20, strokes(false))
        work(false)
        settle("the second copy") { copies().size == 3 }
        assertArrayEquals(kept, first.readBytes())
        // Saved after all: only the copy of this opening goes.
        locked = false
        model.saveInBackground()
        settle("the save") { !model.unsaved.value && copies().size == 2 }
        assertArrayEquals(kept, first.readBytes())
        assertEquals("{\"old\":true}", old.readText())
        assertEquals(21, NoteStore(graph.vault).peekNote("B.md").document.strokes.size)
    }

    /** No room for a copy either: the note stays, and says why. */
    private fun withoutACopyTheNoteIsNotLeft(split: Boolean) {
        File(graph.defaultRoot.parentFile, "note-recovery").writeText("no folder can be made here")
        unsavable(split)
        if (split) model.loadSplit("A.md") else model.openPath("A.md")
        settle("the answer") { model.message.value == WORK_NOT_KEPT_NOTICE }
        quiet()
        assertEquals("B.md", if (split) model.splitPath.value else model.open.value?.path)
        assertEquals(21, strokes(split))
        assertTrue(if (split) model.splitUnsaved.value else model.unsaved.value)
        if (split) { model.closeSplit(); quiet(); assertEquals("B.md", model.splitPath.value) }
        else { model.closeTab("B.md"); quiet(); assertEquals("B.md", model.open.value?.path) }
        locked = false
        model.saveInBackground()
        settle("the save") { !model.unsaved.value && !model.splitUnsaved.value }
        assertEquals(21, NoteStore(graph.vault).peekNote("B.md").document.strokes.size)
    }
    @Test fun withoutACopyTheMainNoteStays() = withoutACopyTheNoteIsNotLeft(split = false)
    @Test fun withoutACopyTheSplitNoteStays() = withoutACopyTheNoteIsNotLeft(split = true)

    /** The other note does not open: the one that was given up to its copy is still shown, and still unsaved. */
    @Test
    fun aNoteGivenUpToItsCopyStaysUnsavedWhenTheOtherOneDoesNotOpen() {
        unsavable(false)
        model.openPath("Gibt es nicht.png")
        settle("the answer") { opened() && model.message.value != null }
        assertEquals("B.md", model.open.value?.path)
        assertEquals(21, strokes(false))
        assertTrue(model.unsaved.value)
    }

    private fun touch(tool: Int, action: Int, x: Float, y: Float, time: Long, down: Long, buttons: Int = 0): MotionEvent {
        val props = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = tool })
        val coords = arrayOf(MotionEvent.PointerCoords().apply { this.x = x; this.y = y; pressure = 0.6f })
        return MotionEvent.obtain(down, time, action, 1, props, coords, 0, buttons, 1f, 1f, 0, 0, 0x4002, 0)
    }

    @Test
    fun aPageToReadTakesNoPen() {
        val activity = Robolectric.buildActivity(android.app.Activity::class.java).create().start().resume().visible().get()
        val view = InkSurfaceView(activity)
        val session = InkSession(ch.fasrv.fanotes.ink.newInkDocument("T", "plain", "2026-12-22T00:00:00.000Z"))
        view.session = session
        activity.setContentView(view)
        view.measure(View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1400, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, 1000, 1400)
        fun draw(tool: Int, buttons: Int = 0): Int {
            val t = SystemClock.uptimeMillis()
            view.dispatchTouchEvent(touch(tool, MotionEvent.ACTION_DOWN, 200f, 300f, t, t, buttons))
            for (i in 1..12) view.dispatchTouchEvent(touch(tool, MotionEvent.ACTION_MOVE, 200f + i * 20f, 300f + i * 9f, t + i * 8L, t, buttons))
            view.dispatchTouchEvent(touch(tool, MotionEvent.ACTION_UP, 440f, 408f, t + 110, t))
            return session.document.strokes.size
        }
        view.readOnly = true
        view.fingerDraws = true
        for (tool in listOf(MotionEvent.TOOL_TYPE_STYLUS, MotionEvent.TOOL_TYPE_ERASER, MotionEvent.TOOL_TYPE_MOUSE, MotionEvent.TOOL_TYPE_FINGER)) assertEquals(0, draw(tool))
        assertEquals(0, draw(MotionEvent.TOOL_TYPE_STYLUS, MotionEvent.BUTTON_STYLUS_PRIMARY))
        view.readOnly = false
        assertEquals("the same gesture writes on a normal page", 1, draw(MotionEvent.TOOL_TYPE_STYLUS))
    }

    private fun page(root: View): InkSurfaceView? =
        root as? InkSurfaceView ?: (root as? ViewGroup)?.let { group -> (0 until group.childCount).firstNotNullOfOrNull { page(group.getChildAt(it)) } }

    /** A page moved aside does not move the next note aside; a note that was moved itself keeps its place in the split. */
    private fun anotherNoteStartsAtItsOwnPlace(split: Boolean) {
        vault()
        notArrived("A")
        notArrived("B")
        start()
        show("A.md", split)
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).create().start().resume().visible()
        controller.get().setContent {
            if (split) SplitPane(model, ch.fasrv.fanotes.ink.InkTool.PEN, StrokeStyle(), false, Modifier.fillMaxSize())
            else {
                val note by model.unloaded.collectAsStateWithLifecycle()
                note?.let { UnloadedPage(model, it, "# A", emptyList(), 0, Modifier.fillMaxSize()) }
            }
        }
        fun view() = page(controller.get().window.decorView)
        settle("the page") { (view()?.width ?: 0) > 0 }
        quiet()
        val rest = view()!!.cameraSample()!!
        // To the left: the sample counts a page moved to the right as resting.
        view()!!.panBy(-120f, 0f)
        val moved = view()!!.cameraSample()!!
        assertTrue("the page moved", kotlin.math.abs(moved.centreX - rest.centreX) > 1)
        show("B.md", split)
        quiet()
        assertEquals("the next note is at its start", rest.centreX, view()!!.cameraSample()!!.centreX, 0.5)
        if (!split) return
        assertEquals("the start is no place to remember", null, model.recallPaperCamera("B.md"))
        show("A.md", true)
        quiet()
        assertEquals("the moved note keeps its place", moved.centreX, view()!!.cameraSample()!!.centreX, 0.5)
    }
    @Test fun anotherNoteStartsAtItsOwnPlaceInTheMainView() = anotherNoteStartsAtItsOwnPlace(split = false)
    @Test fun anotherNoteStartsAtItsOwnPlaceInTheSplit() = anotherNoteStartsAtItsOwnPlace(split = true)
}
