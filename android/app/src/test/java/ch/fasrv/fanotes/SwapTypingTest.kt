package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.newMarkdownFanote
import java.io.File
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The panes have been exchanged and the picture of the page is still loading: what is written now, in either pane, was
 * marked as saved when the loading ended. Closing the split then dropped it.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class SwapTypingTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private lateinit var model: FaNotesViewModel
    private lateinit var plainVault: VaultIo
    private var gate: Gate? = null

    /** [wait] says which reads stop until [go]. */
    private class Gate(private val inner: VaultIo, private val fails: Boolean = false, private val wait: (String) -> Boolean) : VaultIo by inner {
        val reached = CountDownLatch(1)
        val go = CountDownLatch(1)
        private fun pass(path: String) {
            if (go.count == 0L || !wait(path)) return
            reached.countDown()
            go.await(60, TimeUnit.SECONDS)
            if (fails) throw java.io.IOException("The folder does not answer.")
        }
        override fun read(path: String): ByteArray? { pass(path); return inner.read(path) }
    }

    @After fun letGo() { gate?.go?.countDown() }

    private fun settle(what: String, stepMs: Long = 20, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(stepMs))
            if (until()) return
            Thread.sleep(3)
        }
        assertTrue("timed out waiting for $what; message=${model.message.value}", until())
    }

    private fun opened() = model.openJob?.isCompleted != false

    private fun put(name: String, text: String) {
        graph.defaultRoot.mkdirs()
        val file = File(graph.defaultRoot, name)
        if (name.endsWith(".fanote")) file.writeBytes(newMarkdownFanote(name.removeSuffix(".fanote"), text.toByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-11-02T08:00:00.000Z"))
        else file.writeText(text)
    }

    private fun open(name: String) {
        model.openPath(name)
        settle("$name open") { model.open.value?.path == name && opened() }
    }

    private fun draw(session: InkSession, y: Double) {
        session.beginStroke()
        for (i in 0..2) session.addSample(StrokePoint(0.3 + i * 0.01, y, i * 9.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#112233"), "2026-12-22T00:00:00.000Z")
    }

    private fun ys(strokes: List<InkStroke>) = strokes.map { Math.round(it.points.first().y * 10) / 10.0 }

    private enum class Then { WAIT, BACKGROUND, CLOSE, ONLY_NOTE, OTHER_NOTE }

    private var round = 0

    /** A is swapped into the split, B into the main pane. While the sheet on B is loading, both are written on. */
    private fun swapped(pen: Boolean, ending: String, then: Then, loadingFails: Boolean = false): List<String> {
        round += 1
        val what = "${if (pen) "pen" else "text"} $ending, then $then${if (loadingFails) ", the loading fails" else ""}"
        val a = "A$round.$ending"
        val b = "B$round.$ending"
        val c = "C$round.$ending"
        put(a, "# A\n")
        put(b, "# B\n\n<!-- fanotes-worksheet:blatt$round -->\n")
        put(c, "# C\n")
        if (round == 1) {
            graph.writeDesk(graph.readDesk() + mapOf("last-open" to a, "fanote-format" to "on"))
            model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
            settle("the start") { model.startupFinished && opened() }
            plainVault = graph.vault
        } else {
            model.closeSplit()
            settle("no split") { model.splitPath.value == null }
        }
        open(a)
        model.loadSplit(b)
        settle("the split") { model.splitPath.value == b && !model.unsaved.value && !model.splitUnsaved.value }
        val held = Gate(plainVault, loadingFails) { path -> path == ".fanotes/worksheets/blatt$round.json" }
        gate = held
        graph.vault = held
        model.swapSplit()
        settle("the exchange") { model.splitPath.value == a && model.open.value?.path == b && held.reached.count == 0L }
        assertTrue("$what: the loading waits", !opened())
        if (pen) {
            draw(model.splitSession, 0.2); model.splitChanged()
            draw(model.session, 0.4); model.inkEdited()
        } else {
            model.updateSplitMarkdown(model.splitMarkdown.value.trimEnd() + "\n\nim Split\n")
            model.updateMarkdown(model.markdown.value.trimEnd() + "\n\nim Hauptfenster\n")
        }
        held.go.countDown()
        // The clock stands still: no autosave comes to the rescue before the flags are looked at.
        settle("the end of the loading", 0) { opened() }
        val wrong = ArrayList<String>()
        if (!model.splitUnsaved.value) wrong += "$what: the split counts as saved"
        if (!model.unsaved.value) wrong += "$what: the main pane counts as saved"
        val shownA = model.splitMarkdown.value.trimEnd()
        val shownB = model.markdown.value.trimEnd()
        when (then) {
            Then.WAIT -> settle("the autosaves") { !model.unsaved.value && !model.splitUnsaved.value }
            Then.BACKGROUND -> {
                val saving = model.saveInBackground()
                settle("the save on leaving", 0) { saving.isCompleted }
            }
            Then.CLOSE -> { model.closeSplit(); settle("no split") { model.splitPath.value == null } }
            Then.ONLY_NOTE -> { model.promoteSplit(); settle("the only note") { model.splitPath.value == null && model.open.value?.path == a && opened() } }
            Then.OTHER_NOTE -> { model.loadSplit(c); settle("the other note") { model.splitPath.value == c } }
        }
        graph.vault = plainVault
        // The first save of a stroke adds the line that names the note's ink: it is no text of the user.
        fun words(text: String) = text.replace(Regex("\\n*<!-- fanotes-ink:[^>]*-->"), "").trimEnd()
        fun compare(where: String, name: String, text: String, strokes: List<InkStroke>, shown: String, y: Double) {
            if (words(text) != words(shown)) wrong += "$what: $name $where has the text '${text.trimEnd()}', the screen had '$shown'"
            if (ys(strokes) != if (pen) listOf(y) else emptyList<Double>()) wrong += "$what: $name $where has the strokes ${ys(strokes)}"
        }
        fun file(name: String, shown: String, y: Double) = NoteStore(graph.vault, fanote = graph.fanoteWorkspace).peekNote(name).let { compare("in the file", name, it.markdown, it.document.strokes, shown, y) }
        // On leaving the app nothing else may have to follow: the split is looked at before any autosave.
        if (then == Then.BACKGROUND) {
            file(a, shownA, 0.2)
            file(b, shownB, 0.4)
            // Back in front: in the background an edit is saved at once, and the next round could not see it unsaved.
            model.appResumed()
        }
        settle("the main pane is saved") { !model.unsaved.value && !model.splitUnsaved.value }
        model.closeSplit()
        settle("no split") { model.splitPath.value == null }
        file(a, shownA, 0.2)
        file(b, shownB, 0.4)
        open(c)
        for ((name, shown, y) in listOf(Triple(a, shownA, 0.2), Triple(b, shownB, 0.4))) {
            open(name)
            compare("opened again", name, model.markdown.value, model.session.document.strokes, shown, y)
        }
        val copies = graph.defaultRoot.list()!!.filter { "Konflikt" in it }
        if (copies.isNotEmpty()) wrong += "$what: $copies"
        return wrong
    }

    private fun all(pen: Boolean, ending: String) {
        val wrong = Then.entries.flatMap { swapped(pen, ending, it) } + swapped(pen, ending, Then.CLOSE, loadingFails = true)
        assertEquals("", wrong.joinToString("\n"))
    }

    @Test fun textInBothPanesOfLooseNotes() = all(pen = false, "md")
    @Test fun textInBothPanesOfArchives() = all(pen = false, "fanote")
    @Test fun strokesInBothPanesOfLooseNotes() = all(pen = true, "md")
    @Test fun strokesInBothPanesOfArchives() = all(pen = true, "fanote")
}
