package ch.fasrv.fanotes

import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.PdfInkHeld
import ch.fasrv.fanotes.vault.VaultIo
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A PDF beside a note of its name in both panes of the tablet (FANOTE_FORMAT.md 11.6): it shows and takes only handwriting that is
 * its own, says why, and follows the answer while it is open. Made-up notes.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class PdfHeldInkTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private lateinit var model: FaNotesViewModel
    @Volatile private var full = false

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
    private fun file(name: String) = File(graph.defaultRoot, name)
    private fun conflicts() = graph.defaultRoot.list()!!.filter { "(Konflikt" in it }
    private fun recovery() = File(graph.defaultRoot.parentFile, "note-recovery").listFiles().orEmpty().filter { it.name.endsWith(".json") }

    private fun line(session: InkSession, y: Double) {
        session.beginStroke()
        for (i in 0..60) session.addSample(StrokePoint(0.1 + i * 0.01, y, i * 9.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#112233"), "2026-12-30T00:00:00.000Z")
    }

    /** `X.pdf` with three strokes in `X.famd` that no record gives to anybody; `C.md` is open. */
    private fun start(note: Boolean) {
        graph.defaultRoot.mkdirs()
        file("C.md").writeText("# C\n")
        file("X.pdf").writeBytes("%PDF-1.4 made up".toByteArray())
        val plain = NoteStore(graph.vault)
        val ink = InkSession(plain.readNote("X.pdf").document)
        for (i in 1..3) line(ink, i * 0.1)
        plain.save(plain.readNote("X.pdf"), ink.document, "")
        if (note) file("X.md").writeText("# X\n\nGetippt\n")
        val io = graph.vault
        graph.store = NoteStore(object : VaultIo by io {
            override fun write(path: String, bytes: ByteArray) { if (full && path.startsWith("X")) throw java.io.IOException("No space left on device"); io.write(path, bytes) }
        })
        graph.writeDesk(graph.readDesk() + mapOf("last-open" to "C.md", "fanote-format" to "off"))
        model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
        settle("the start") { model.open.value?.path == "C.md" && model.startupFinished && model.openJob?.isCompleted != false }
    }
    private fun missing(split: Boolean) = (if (split) model.splitUnloaded.value else model.unloaded.value)?.takeIf { it.path == "X.pdf" }?.missing
    private fun session(split: Boolean) = if (split) model.splitSession else model.session
    private fun strokes(split: Boolean) = session(split).document.strokes.size
    private fun shows(split: Boolean) = if (split) model.splitPath.value == "X.pdf" && model.splitEditable.value else model.open.value?.path == "X.pdf"
    private fun show(split: Boolean) {
        if (split) model.loadSplit("X.pdf") else model.openPath("X.pdf")
        settle("the PDF") { missing(split) != null || shows(split) && model.openJob?.isCompleted != false }
        quiet()
    }
    private fun changed(split: Boolean) = if (split) model.splitChanged() else model.inkEdited()

    private fun showsAndTakesNothing(split: Boolean) {
        start(note = true)
        val before = file("X.famd").readBytes()
        show(split)
        assertEquals(InkMissing.MAYBE_ANOTHERS, missing(split))
        assertEquals(0, strokes(split))
        line(session(split), 0.7)
        changed(split)
        quiet()
        assertEquals("a stroke that is not taken does not stay", 0, strokes(split))
        assertEquals(PdfInkHeld.MAYBE_HIDDEN.sentence, model.message.value)
        assertFalse(model.unsaved.value || model.splitUnsaved.value)
        model.closeSplit()
        model.openPath("C.md")
        settle("another note") { model.open.value?.path == "C.md" }
        assertArrayEquals(before, file("X.famd").readBytes())
        assertEquals(emptyList<String>(), conflicts())
        assertEquals(emptyList<File>(), recovery())
        file("X.famd").delete()
        show(split)
        assertEquals(InkMissing.NAME_TAKEN, missing(split))
    }
    @Test fun theMainViewShowsAndTakesNothing() = showsAndTakesNothing(split = false)
    @Test fun theSplitShowsAndTakesNothing() = showsAndTakesNothing(split = true)

    /** Another device takes the note away, or its text comes: the page follows without being opened again. */
    private fun followsTheAnswer(split: Boolean) {
        start(note = true)
        show(split)
        assertEquals(InkMissing.MAYBE_ANOTHERS, missing(split))
        file("X.md").delete()
        model.refreshTree()
        settle("the handwriting") { missing(split) == null && shows(split) && strokes(split) == 3 }
        quiet()
        // A note arrives, nothing is unsaved: the handwriting goes from the page, and into no file.
        val before = file("X.famd").readBytes()
        file("X.md").writeText("# X\n\nGetippt\n")
        model.refreshTree()
        settle("without it") { missing(split) == InkMissing.MAYBE_ANOTHERS && strokes(split) == 0 }
        assertArrayEquals(before, file("X.famd").readBytes())
        assertEquals(emptyList<String>(), conflicts())
    }
    @Test fun theMainViewFollowsTheAnswer() = followsTheAnswer(split = false)
    @Test fun theSplitFollowsTheAnswer() = followsTheAnswer(split = true)

    /** A note takes the name while somebody writes: one copy with every stroke, the page is read again, and undo brings nothing back. */
    private fun oneCopyWithEveryStroke(split: Boolean) {
        start(note = false)
        show(split)
        assertEquals(3, strokes(split))
        val before = file("X.famd").readBytes()
        file("X.md").writeText("# X\n\nGetippt\n")
        line(session(split), 0.6)
        changed(split)
        line(session(split), 0.8)
        changed(split)
        settle("the page is read again") { missing(split) == InkMissing.MAYBE_ANOTHERS }
        quiet()
        assertArrayEquals(before, file("X.famd").readBytes())
        fun check(what: String) {
            assertEquals("$what: one PDF and its handwriting", 2, conflicts().size)
            assertEquals(what, 5, graph.store.readNote(conflicts().single { it.endsWith(".pdf") }).document.strokes.size)
        }
        check("after the save")
        if (!split) model.undo()
        assertEquals(0, strokes(split))
        model.closeSplit()
        model.openPath("C.md")
        settle("another note") { model.open.value?.path == "C.md" }
        quiet()
        check("after the page was left")
        // The app was ended and starts again.
        model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
        settle("the start") { model.startupFinished }
        show(split)
        assertEquals(InkMissing.MAYBE_ANOTHERS, missing(split))
        check("after a new start")
        assertArrayEquals(before, file("X.famd").readBytes())
    }
    @Test fun strokesOfTheMainViewGoIntoOneCopy() = oneCopyWithEveryStroke(split = false)
    @Test fun strokesOfTheSplitGoIntoOneCopy() = oneCopyWithEveryStroke(split = true)

    /** The copy cannot be written: the page stays with its strokes and says so; then there is one copy. */
    private fun aFullDiskKeepsThePage(split: Boolean) {
        start(note = false)
        show(split)
        file("X.md").writeText("# X\n\nGetippt\n")
        full = true
        line(session(split), 0.6)
        changed(split)
        settle("the failed save") { model.message.value != null }
        quiet()
        assertNull(missing(split))
        assertEquals(4, strokes(split))
        assertTrue(model.unsaved.value || model.splitUnsaved.value)
        assertEquals(emptyList<String>(), conflicts())
        full = false
        line(session(split), 0.8)
        changed(split)
        settle("the page is read again") { missing(split) == InkMissing.MAYBE_ANOTHERS }
        assertEquals(2, conflicts().size)
        assertEquals(5, graph.store.readNote(conflicts().single { it.endsWith(".pdf") }).document.strokes.size)
    }
    @Test fun aFullDiskKeepsTheMainView() = aFullDiskKeepsThePage(split = false)
    @Test fun aFullDiskKeepsTheSplit() = aFullDiskKeepsThePage(split = true)

    /** The button: the PDF goes on under its own name with the page open, and the note keeps its handwriting. */
    private fun theButtonHelps(split: Boolean) {
        start(note = true)
        val before = file("X.famd").readBytes()
        show(split)
        model.givePdfItsOwnName("X.pdf")
        settle("the new name") { if (split) model.splitPath.value == "X (PDF).pdf" && model.splitEditable.value else model.open.value?.path == "X (PDF).pdf" }
        quiet()
        assertNull(if (split) model.splitUnloaded.value else model.unloaded.value)
        line(session(split), 0.6)
        changed(split)
        settle("the save") { file("X (PDF).famd").exists() }
        assertArrayEquals(before, file("X.famd").readBytes())
    }
    @Test fun theButtonHelpsInTheMainView() = theButtonHelps(split = false)
    @Test fun theButtonHelpsInTheSplit() = theButtonHelps(split = true)

    /** Nothing is drawn yet and the note comes while the page is open: the sentence is there before the first stroke. */
    private fun nothingDrawnYet(split: Boolean) {
        start(note = false)
        file("X.famd").delete()
        show(split)
        assertNull(missing(split))
        file("X.md").writeText("# X\n\nGetippt\n")
        model.refreshTree()
        settle("the sentence") { missing(split) == InkMissing.NAME_TAKEN }
        line(session(split), 0.7)
        changed(split)
        quiet()
        assertEquals(PdfInkHeld.NAME_TAKEN.sentence, model.message.value)
        assertEquals(0, strokes(split))
        assertFalse("no file for a stroke that is not taken", file("X.famd").exists())
        model.givePdfItsOwnName("X.pdf")
        settle("the new name") { if (split) model.splitPath.value == "X (PDF).pdf" && model.splitEditable.value else model.open.value?.path == "X (PDF).pdf" }
        quiet()
        line(session(split), 0.6)
        changed(split)
        settle("the save") { file("X (PDF).famd").exists() }
        assertEquals(1, NoteStore(graph.vault).readNote("X (PDF).pdf").document.strokes.size)
        assertFalse(file("X.famd").exists())
        assertEquals(emptyList<String>(), conflicts())
    }
    @Test fun theFirstStrokeWaitsInTheMainView() = nothingDrawnYet(split = false)
    @Test fun theFirstStrokeWaitsInTheSplit() = nothingDrawnYet(split = true)

    /**
     * The known limit: an older file whose page column is only a guess gets no record at a save (this one has no layout at all), so a
     * note that comes later hides its handwriting. It is said, and after the button the old and the new strokes are in the named copy.
     */
    @Test
    fun strokesWithoutARecordAreInTheNamedCopyAfterTheButton() {
        start(note = false)
        show(split = false)
        assertEquals(3, strokes(false))
        line(session(false), 0.7)
        changed(false)
        settle("the save") { NoteStore(graph.vault).readNote("X.pdf").document.strokes.size == 4 && !model.unsaved.value }
        assertFalse("\"pdfLayout\"" in file("X.famd").readText())
        val bytes = file("X.famd").readBytes()
        file("X.md").writeText("# X\n\nGetippt\n")
        model.refreshTree()
        settle("the sentence") { missing(false) == InkMissing.MAYBE_ANOTHERS }
        assertEquals(emptyList<String>(), conflicts())
        model.givePdfItsOwnName("X.pdf")
        settle("the new name") { model.open.value?.path == "X (PDF).pdf" }
        val copy = conflicts().single()
        settle("its name is said") { model.message.value?.contains(copy.removeSuffix(".famd")) == true }
        assertArrayEquals(bytes, file(copy).readBytes())
        assertEquals(4, NoteStore(graph.vault).readNote(copy).document.strokes.size)
    }

    /** The note goes to the trash with its handwriting: the notice names the copy that was kept, and the way back is still offered. */
    @Test
    fun theTrashNoticeNamesTheCopyAndStillGoesBack() {
        start(note = true)
        model.refreshTree()
        model.delete("X.md")
        settle("the notice") { conflicts().size == 1 && model.message.value?.contains(conflicts().single().removeSuffix(".famd")) == true }
        assertFalse(file("X.md").exists() || file("X.famd").exists())
        assertEquals(model.message.value, model.listUndo.value?.notice)
        model.undoListChange()
        // The PDF has the name now, so the note comes back beside it under the next one, with its handwriting.
        settle("the way back") { file("X 2.md").exists() && file("X 2.famd").exists() }
        assertFalse(file("X.famd").exists())
    }

    /** What the sync waits for: [paths] by a made-up file id. */
    @Suppress("UNCHECKED_CAST")
    private fun waiting() = graph.engine.javaClass.getDeclaredField("waitingPaths").apply { isAccessible = true }.get(graph.engine) as MutableMap<String, String>

    /** A note of the name is on its way: the page waits, says so and offers the own name only while no sync runs. */
    private fun aNoteOnItsWay(split: Boolean) {
        start(note = false)
        graph.store = NoteStore(graph.vault, awaited = graph::awaitedPaths)
        waiting()["made-up"] = "X.md"
        show(split)
        assertEquals(InkMissing.NAME_ARRIVING, missing(split))
        assertEquals(0, strokes(split))
        assertTrue(missing(split)!!.offersOwnName(syncing = false))
        assertFalse(missing(split)!!.offersOwnName(syncing = true))
        model.refreshTree()
        quiet()
        assertEquals("asked again, it still waits", InkMissing.NAME_ARRIVING, missing(split))
        // No stroke begins before that.
        val before = file("X.famd").readBytes()
        line(session(split), 0.7)
        changed(split)
        quiet()
        assertEquals(0, strokes(split))
        assertFalse(model.unsaved.value || model.splitUnsaved.value)
        assertArrayEquals(before, file("X.famd").readBytes())
    }

    /** The next stroke is saved with the [count] - 1 before it, each once, and into no copy. */
    private fun strokeGoesToTheOthers(split: Boolean, count: Int) {
        line(session(split), 0.2 + count * 0.06)
        changed(split)
        settle("stroke $count in the file") { stored().size == count && !(if (split) model.splitUnsaved.value else model.unsaved.value) }
        assertEquals("each once", count, stored().toSet().size)
        assertEquals(count, strokes(split))
        assertEquals(emptyList<String>(), conflicts())
    }
    /** Where each stroke of `X.famd` begins. */
    private fun stored() = ch.fasrv.fanotes.famd.readFamdForEdit(file("X.famd").readBytes(), "X", null).document.strokes.map { Math.round(it.points.first().y * 1000) }

    @Suppress("UNCHECKED_CAST")
    private fun syncState() = graph.engine.javaClass.declaredFields.onEach { it.isAccessible = true }.map { it.get(graph.engine) }
        .first { it is kotlinx.coroutines.flow.MutableStateFlow<*> && it.value is ch.fasrv.fanotes.sync.SyncPublicState } as kotlinx.coroutines.flow.MutableStateFlow<ch.fasrv.fanotes.sync.SyncPublicState>
    private fun sync(status: ch.fasrv.fanotes.sync.SyncStatus) { syncState().let { it.value = it.value.copy(status = status) } }

    /** `X.famd` says that it was made on the PDF, as every save of a shown page leaves it. */
    private fun withRecord() {
        val payload = ch.fasrv.fanotes.famd.parseFamd(file("X.famd").readText()).payload!!
        payload.obj("ink")!!.fields[ch.fasrv.fanotes.ink.PDF_INK_LAYOUT_KEY] = ch.fasrv.fanotes.json.parseJson("""{"column":760,"top":20,"gap":14,"border":1}""")
        file("X.famd").writeText(ch.fasrv.fanotes.famd.serializeFamd("", payload))
    }

    /** The PDF is open and a note of its name is on its way: every stroke is saved by itself, once, whether the note comes or the sync fails. */
    private fun strokesDuringTheSync(split: Boolean, comes: Boolean) {
        start(note = false)
        withRecord()
        graph.store = NoteStore(graph.vault, awaited = graph::awaitedPaths)
        show(split)
        assertEquals(3, strokes(split))
        sync(ch.fasrv.fanotes.sync.SyncStatus.SYNCING)
        waiting()["made-up"] = "X.md"
        for (count in 4..6) strokeGoesToTheOthers(split, count)
        // One more is not saved yet when the sync ends.
        line(session(split), 0.95)
        changed(split)
        if (comes) file("X.md").writeText("# X\n\nGetippt\n")
        waiting().clear()
        sync(if (comes) ch.fasrv.fanotes.sync.SyncStatus.IDLE else ch.fasrv.fanotes.sync.SyncStatus.ERROR)
        model.refreshTree()
        settle("the last stroke") { stored().size == 7 }
        quiet()
        assertNull(missing(split))
        assertEquals(7, strokes(split))
        strokeGoesToTheOthers(split, 8)
        assertEquals(emptyList<File>(), recovery())
    }
    @Test fun strokesOfTheMainViewWhileTheNoteComes() = strokesDuringTheSync(split = false, comes = true)
    @Test fun strokesOfTheSplitWhileTheNoteComes() = strokesDuringTheSync(split = true, comes = true)
    @Test fun strokesOfTheMainViewWhileTheSyncFails() = strokesDuringTheSync(split = false, comes = false)
    @Test fun strokesOfTheSplitWhileTheSyncFails() = strokesDuringTheSync(split = true, comes = false)

    /**
     * The app is closed while the note is on its way, and starts again: the strokes are in the file already, nothing is put back into a
     * copy, whether the sync has listed the note again or not yet (after a restart it has not).
     */
    private fun closedMeanwhile(split: Boolean, listed: Boolean) {
        start(note = false)
        withRecord()
        graph.store = NoteStore(graph.vault, awaited = graph::awaitedPaths)
        show(split)
        waiting()["made-up"] = "X.md"
        for (count in 4..5) strokeGoesToTheOthers(split, count)
        line(session(split), 0.95)
        changed(split)
        // As the activity does when it goes away.
        val leaving = model.saveInBackground()
        settle("the last save") { leaving.isCompleted }
        assertEquals(6, stored().size)
        waiting().clear()
        if (listed) waiting()["made-up"] = "X.md"
        model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
        settle("the start") { model.startupFinished }
        show(split)
        quiet()
        assertEquals(emptyList<String>(), conflicts())
        assertEquals(emptyList<File>(), recovery())
        assertEquals(6, stored().toSet().size)
        assertEquals(if (listed) InkMissing.NAME_ARRIVING else null, missing(split))
        sync(ch.fasrv.fanotes.sync.SyncStatus.SYNCING)
        shadowOf(Looper.getMainLooper()).idle()
        file("X.md").writeText("# X\n\nGetippt\n")
        waiting().clear()
        sync(ch.fasrv.fanotes.sync.SyncStatus.IDLE)
        settle("the handwriting") { missing(split) == null && shows(split) && strokes(split) == 6 }
        strokeGoesToTheOthers(split, 7)
    }
    @Test fun theMainViewIsClosedMeanwhile() { closedMeanwhile(split = false, listed = true) }
    @Test fun theSplitIsClosedMeanwhile() { closedMeanwhile(split = true, listed = true) }
    @Test fun theMainViewIsClosedMeanwhileAndTheNoteIsNotListedYet() { closedMeanwhile(split = false, listed = false) }

    /** The files of the name are here while the sync goes on with others: the page does not wait for its end. */
    private fun goesOnDuringTheSync(split: Boolean) {
        aNoteOnItsWay(split)
        waiting().clear()
        syncState().let { state -> state.value = state.value.copy(progress = ch.fasrv.fanotes.sync.SyncProgress("pull", 3, 900)) }
        settle("the handwriting") { missing(split) == null && shows(split) && strokes(split) == 3 }
        strokeGoesToTheOthers(split, 4)
    }
    @Test fun theMainViewGoesOnDuringTheSync() = goesOnDuringTheSync(split = false)
    @Test fun theSplitGoesOnDuringTheSync() = goesOnDuringTheSync(split = true)

    /** The note never arrives: under its own name the PDF takes strokes again, and the handwriting is in one named copy. */
    private fun aNoteThatNeverArrives(split: Boolean) {
        aNoteOnItsWay(split)
        val before = file("X.famd").readBytes()
        model.givePdfItsOwnName("X.pdf")
        settle("the new name") { if (split) model.splitPath.value == "X (PDF).pdf" && model.splitEditable.value else model.open.value?.path == "X (PDF).pdf" }
        quiet()
        line(session(split), 0.6)
        changed(split)
        settle("the save") { file("X (PDF).famd").exists() }
        assertArrayEquals(before, file("X.famd").readBytes())
        assertArrayEquals(before, file(conflicts().single()).readBytes())
    }
    @Test fun aNoteThatNeverArrivesLeavesTheMainViewAWayOut() = aNoteThatNeverArrives(split = false)
    @Test fun aNoteThatNeverArrivesLeavesTheSplitAWayOut() = aNoteThatNeverArrives(split = true)

    /** A pen on such a page is refused with the sentence; a finger only scrolls. */
    @Test
    fun aPenIsRefusedAloud() {
        start(note = true)
        show(split = false)
        val view = InkSurfaceView(ApplicationProvider.getApplicationContext())
        view.session = model.session
        view.readOnly = true
        view.onRefusedPen = model::penRefused
        view.measure(View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, 800, 1000)
        fun down(tool: Int) {
            val t = SystemClock.uptimeMillis()
            val pointer = MotionEvent.PointerProperties().apply { id = 0; toolType = tool }
            val at = MotionEvent.PointerCoords().apply { x = 200f; y = 300f; pressure = 0.5f }
            for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) view.dispatchTouchEvent(MotionEvent.obtain(t, t, action, 1, arrayOf(pointer), arrayOf(at), 0, 0, 1f, 1f, 0, 0, 0, 0))
        }
        model.message.value = null
        down(MotionEvent.TOOL_TYPE_FINGER)
        assertNull(model.message.value)
        down(MotionEvent.TOOL_TYPE_STYLUS)
        assertEquals(PdfInkHeld.MAYBE_HIDDEN.sentence, model.message.value)
        assertEquals(0, model.session.document.strokes.size)
    }
}
