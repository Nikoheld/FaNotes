package ch.fasrv.fanotes

import android.os.Looper
import android.os.SystemClock
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import java.time.Duration
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.sync.Mutex
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Someone who writes, types or hatches without a pause loses about ten seconds at most when the app is killed. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class AutosaveLimitTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private val writes = AtomicInteger()

    private fun advance(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 8_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idle()
            if (until()) return
            Thread.sleep(5)
        }
        assertTrue("timed out waiting for $what", until())
    }

    /**
     * Waits for the real end of a save that has begun, however long the machine takes for it; the main looper's clock
     * stands still meanwhile, so only the app's own waiting counts. A save that has not begun is not waited for.
     */
    private fun letWritesEnd(model: FaNotesViewModel) {
        val saves = listOf("saveMutex", "splitSaveMutex").map { name ->
            FaNotesViewModel::class.java.getDeclaredField(name).apply { isAccessible = true }.get(model) as Mutex
        }
        settle("the end of a save") { saves.none { it.isLocked } }
    }

    private fun file(path: String) = java.io.File(graph.defaultRoot, path)
    private fun onDisk(path: String) = NoteStore(DirectoryVault(graph.defaultRoot.toPath())).readNote(path)
    private fun strokesOnDisk(path: String) = onDisk(path).document.strokes

    private fun started(): Pair<FaNotesViewModel, GatedVault> {
        file("A.md").writeText("# A\n")
        file("B.md").writeText("# B\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
        settle("start") { model.open.value?.path == "A.md" && model.startupFinished && model.openJob?.isCompleted != false }
        val gated = GatedVault(DirectoryVault(graph.defaultRoot.toPath()))
        graph.vault = gated
        graph.store = NoteStore(gated, onSaved = { path ->
            writes.incrementAndGet()
            graph.noteSaved(path)
        })
        return model to gated
    }

    /** In the middle of the page: ink near an edge makes the page grow. */
    private fun sample(session: InkSession, stroke: Int, index: Int) = session.addSample(
        StrokePoint(x = 0.4 + index * 0.002, y = 0.4 + (stroke % 60) * 0.001, t = index * 8.0, pressure = 0.5, tiltX = 0.0, tiltY = 0.0, pointerType = "pen"),
    )

    /** One stroke of 400 ms with a gap of 100 ms before the next one. The pen stays down while time passes. */
    private fun stroke(model: FaNotesViewModel, session: InkSession, number: Int, edited: () -> Unit) {
        session.beginStroke()
        repeat(POINTS / 2) { sample(session, number, it) }
        val live = session.livePoints
        advance(400)
        letWritesEnd(model)
        assertSame("a save ended the stroke under the pen", live, session.livePoints)
        assertEquals(POINTS / 2, live.size)
        repeat(POINTS / 2) { sample(session, number, POINTS / 2 + it) }
        session.endStroke(StrokeStyle(), "2026-12-23T12:00:00.000Z")
        edited()
        advance(100)
        letWritesEnd(model)
    }

    /** Runs [step] (half a second each) for 45 s and returns the longest time an edit was missing on disk. */
    private fun longestLoss(step: (Int) -> Unit, stored: () -> Int): Long {
        val madeAt = ArrayList<Long>()
        var longest = 0L
        repeat(90) { number ->
            step(number)
            madeAt += SystemClock.elapsedRealtime()
            val missing = madeAt.getOrNull(stored())
            if (missing != null) longest = maxOf(longest, SystemClock.elapsedRealtime() - missing)
        }
        return longest
    }

    private fun assertWithinLimit(longest: Long) {
        assertTrue("an edit was not on disk for $longest ms", longest <= AT_MOST_MS)
        assertTrue("${writes.get()} writes in 45 s", writes.get() in 3..5)
    }

    @Test
    fun strokesWithoutAPauseReachTheDisk() {
        val (model, _) = started()
        assertWithinLimit(longestLoss({ stroke(model, model.session, it, model::inkEdited) }) { strokesOnDisk("A.md").size })
        assertEquals(setOf(POINTS), strokesOnDisk("A.md").map { it.points.size }.toSet())
        advance(750)
        settle("the last strokes after a pause") { strokesOnDisk("A.md").size == 90 && !model.unsaved.value }
    }

    /** The pen's end never came and another note is opened: the stroke is kept, cut at the edge of a page with a sheet. */
    @Test
    fun aStrokeWithoutAnEndIsCutAtTheEdgeBesideASheet() {
        val (model, _) = started()
        file("Blatt.md").writeText("# Blatt\n\n<!-- fanotes-worksheet:ws-1 -->\n")
        model.openPath("Blatt.md")
        settle("the note") { model.open.value?.path == "Blatt.md" && model.openJob?.isCompleted != false }
        model.session.beginStroke()
        for (i in 0..10) model.session.addSample(StrokePoint(x = 0.205 - i * 0.03, y = 0.4, t = i * 8.0, pressure = 0.5, tiltX = 0.0, tiltY = 0.0, pointerType = "pen")) { _, _ -> true }
        model.openPath("A.md")
        settle("the other note") { advance(100); model.open.value?.path == "A.md" }
        val stroke = strokesOnDisk("Blatt.md").single()
        assertEquals(0.0, stroke.points.minOf { it.x }, 1e-6)
        assertEquals("the samples on the paper and the edge", 8, stroke.points.size)
    }

    @Test
    fun typingWithoutAPauseReachesTheDisk() {
        val (model, _) = started()
        assertWithinLimit(longestLoss({
            model.updateMarkdown(model.markdown.value + "x")
            advance(500)
            letWritesEnd(model)
        }) { file("A.md").readText().count { it == 'x' } })
    }

    @Test
    fun aTextBoxTypedInWithoutAPauseReachesTheDisk() {
        val (model, _) = started()
        model.storePlacedTextField(NoteTextField(id = "a", page = 1, x = 0.1, y = 0.2, width = 0.4, text = "o", fontSize = 16, updatedAt = System.currentTimeMillis() - 60_000))
        advance(750)
        settle("box") { !model.unsaved.value }
        writes.set(0)
        assertWithinLimit(longestLoss({
            model.updateNoteTextFieldText("a", "o" + "x".repeat(it + 1))
            advance(500)
            letWritesEnd(model)
        }) { parseNoteTextFields(onDisk("A.md").payload.array("textFields")).single().text.count { it == 'x' } })
    }

    @Test
    fun strokesInTheSplitWithoutAPauseReachTheDisk() {
        val (model, _) = started()
        model.loadSplit("B.md")
        settle("split") { model.splitMarkdown.value.startsWith("# B") }
        assertWithinLimit(longestLoss({ stroke(model, model.splitSession, it, model::splitChanged) }) { strokesOnDisk("B.md").size })
        assertEquals(setOf(POINTS), strokesOnDisk("B.md").map { it.points.size }.toSet())
    }

    @Test
    fun typingInTheSplitWithoutAPauseReachesTheDisk() {
        val (model, _) = started()
        model.loadSplit("B.md")
        settle("split") { model.splitMarkdown.value.startsWith("# B") }
        assertWithinLimit(longestLoss({
            model.updateSplitMarkdown(model.splitMarkdown.value + "x")
            advance(500)
            letWritesEnd(model)
        }) { file("B.md").readText().count { it == 'x' } })
    }

    /** An edit made during a write waits for its own turn: no second write right behind the first, and none is cancelled. */
    @Test
    fun anEditDuringASaveNeitherCancelsItNorStartsTheNextAtOnce() {
        val (model, gated) = started()
        gated.holdWrite = "A.md"
        model.updateMarkdown("# A\n\none\n")
        advance(750)
        settle("held write") { gated.entered.count == 0L }
        model.updateMarkdown("# A\n\none two\n")
        gated.holdWrite = null
        gated.release.countDown()
        settle("first write") { writes.get() == 1 }
        repeat(5) { letWritesEnd(model) }
        assertEquals("# A\n\none", file("A.md").readText().trimEnd())
        assertEquals(1, writes.get())
        assertTrue(model.unsaved.value)
        advance(750)
        settle("second write") { !model.unsaved.value }
        assertEquals("# A\n\none two", file("A.md").readText().trimEnd())
        assertEquals(emptyList<String>(), graph.defaultRoot.list().orEmpty().filter { "Konflikt" in it })
    }

    private companion object {
        const val POINTS = 12
        const val AT_MOST_MS = 10_500L
    }
}
