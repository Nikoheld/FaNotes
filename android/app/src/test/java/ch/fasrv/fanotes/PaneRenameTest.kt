package ch.fasrv.fanotes

import android.os.Looper
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getAllSemanticsNodes
import androidx.compose.ui.semantics.getOrNull
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowChoreographer

/**
 * The note in the second pane is renamed or moved while somebody writes there. It is the same note: the text field stays open,
 * what is typed before, during and right after the move is in the file under the new name, and undo reaches back over the move.
 * The move is held on its way, so letters fall into every part of it.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class PaneRenameTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private lateinit var model: FaNotesViewModel
    private var pane: ActivityController<ComponentActivity>? = null
    private val activity get() = pane!!.get()
    private val reached = CountDownLatch(1)
    private val go = CountDownLatch(1)

    /** The first move of a file or a folder stops until [go]. */
    private inner class Gate(private val inner: VaultIo) : VaultIo by inner {
        override fun move(from: String, to: String) {
            reached.countDown()
            go.await(30, TimeUnit.SECONDS)
            inner.move(from, to)
        }
    }

    @After fun letGo() {
        go.countDown()
        pane?.pause()?.stop()?.destroy()
        // Compose has one frame clock for all tests of a process: a frame left waiting here would stop it in the next one.
        idle(200)
    }

    /** Lets time pass. Nothing is drawn here, and Compose measures while drawing, so it is asked to. */
    private fun idle(ms: Long) {
        Snapshot.sendApplyNotifications()
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
        if (pane != null) all().filterIsInstance<RootForTest>().toList().forEach { it.measureAndLayoutForTest() }
    }

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < end) {
            idle(20)
            if (until()) return
            Thread.sleep(3)
        }
        assertTrue("timed out waiting for $what; message=${model.message.value}; ${if (pane == null) "no window" else shown()}", until())
    }

    private fun put(name: String, text: String) {
        val file = File(graph.defaultRoot, name)
        file.parentFile!!.mkdirs()
        if (name.endsWith(".fanote")) file.writeBytes(newMarkdownFanote(file.nameWithoutExtension, text.toByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-11-02T08:00:00.000Z"))
        else file.writeText(text)
    }

    private fun views(view: View): Sequence<View> =
        sequenceOf(view) + if (view is ViewGroup) (0 until view.childCount).asSequence().flatMap { views(view.getChildAt(it)) } else emptySequence()

    private fun all() = views(activity.window.decorView)
    private fun editor() = all().filterIsInstance<SplitEditorView>().firstOrNull()
    private fun page() = all().filterIsInstance<InkSurfaceView>().first()

    private fun shown() = "field=${editor()?.text}, page=${page().markdown}, editable=${model.splitEditable.value}, path=${model.splitPath.value}, buttons=" +
        all().filterIsInstance<RootForTest>().flatMap { it.semanticsOwner.getAllSemanticsNodes(mergingEnabled = true) }.flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }.joinToString()

    private fun press(word: String) {
        fun button() = all().filterIsInstance<RootForTest>().flatMap { it.semanticsOwner.getAllSemanticsNodes(mergingEnabled = true) }
            .firstOrNull { node -> node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == word } && node.config.getOrNull(SemanticsActions.OnClick) != null }
        settle("the button $word") { button() != null }
        button()!!.config[SemanticsActions.OnClick].action!!.invoke()
    }

    /** Letter by letter, as the keyboard on the screen gives them, each in the field that is there at that moment. */
    private fun type(word: String) {
        for (letter in word) {
            editor()?.onCreateInputConnection(EditorInfo())?.commitText(letter.toString(), 1)
            idle(16)
        }
    }

    private fun key(code: Int) = editor()!!.let { it.onKeyPreIme(code, KeyEvent(0, 0, KeyEvent.ACTION_DOWN, code, 0, KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON)) }

    private fun split(note: String, vararg others: String) {
        for (name in listOf("A.md", note, *others)) put(name, "# ${name.substringAfterLast('/').substringBeforeLast('.')}\n\nAnfang")
        graph.writeDesk(graph.readDesk() + mapOf("last-open" to "A.md", "fanote-format" to if (note.endsWith(".fanote")) "on" else "off", "autocorrect" to "off"))
        model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
        settle("the start") { model.startupFinished && model.openJob?.isCompleted != false && model.open.value?.path == "A.md" }
        show(note)
        // A window is attached with its first frame, which must not wait for time to pass; after that frames cost time.
        ShadowChoreographer.setPaused(false)
        pane = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        ShadowChoreographer.setPaused(true)
        ShadowChoreographer.setFrameDelay(Duration.ofMillis(16))
        activity.setContent { SplitPane(model, ch.fasrv.fanotes.ink.InkTool.PEN, StrokeStyle(), false, Modifier.fillMaxSize()) }
    }

    private fun show(note: String) {
        model.loadSplit(note)
        settle("$note in the second pane") { model.splitPath.value == note && model.splitEditable.value }
    }

    private fun write() {
        press("Text")
        settle("the text field") { editor()?.text?.contains("Anfang") == true }
        editor()!!.requestFocus()
        editor()!!.setSelection(editor()!!.text!!.length)
    }

    private fun held(move: () -> Unit) {
        graph.store = NoteStore(Gate(graph.vault), fanote = graph.fanoteWorkspace)
        move()
    }

    private fun stored(name: String) = NoteStore(graph.vault, fanote = graph.fanoteWorkspace).peekNote(name)
    private fun words(text: String) = text.replace(Regex("\\n*<!-- fanotes-ink:[^>]*-->"), "").trimEnd()

    private fun writtenOver(from: String, to: String, move: () -> Unit) {
        split(from)
        write()
        val field = editor()
        type(" vor")
        held(move)
        type(" gleich")
        settle("the move is under way") { reached.count == 0L }
        type(" dabei")
        go.countDown()
        // On and on, while the pane takes over the new name and after it.
        var more = 0
        while (model.splitPath.value != to && more < 200) { type("."); more += 1; Thread.sleep(2) }
        type(" danach")
        val title = to.substringAfterLast('/').substringBeforeLast('.')
        settle("the new name") { model.splitPath.value == to && !model.splitUnsaved.value }
        type(" Ende")
        val all = "# ${from.substringAfterLast('/').substringBeforeLast('.')}\n\nAnfang vor gleich dabei${".".repeat(more)} danach Ende"
        assertSame("the text field stays open ($title)", field, editor())
        assertEquals("on the screen", all, words(editor()!!.text.toString()))
        settle("the save") { !model.splitUnsaved.value }
        assertEquals("in the file", all, words(stored(to).markdown))
        assertTrue("nothing is left under the old name", !File(graph.defaultRoot, from).exists())
        assertEquals(emptyList<String>(), graph.defaultRoot.walk().map { it.name }.filter { "Konflikt" in it }.toList())
        // Undo reaches back to before the move, also after a look at the page.
        press("Stift")
        settle("the page") { editor() == null }
        press("Text")
        settle("the text field again") { editor()?.text?.contains("Ende") == true }
        repeat(400) { key(KeyEvent.KEYCODE_Z) }
        assertEquals("everything typed is taken back", "Anfang", words(editor()!!.text.toString()).substringAfterLast('\n'))
        repeat(400) { key(KeyEvent.KEYCODE_Y) }
        assertEquals("and comes again", all, words(editor()!!.text.toString()))
        settle("the last save") { !model.splitUnsaved.value }
        assertEquals(all, words(stored(to).markdown))
    }

    @Test fun aLooseNoteIsRenamed() = writtenOver("B.md", "Neu.md") { model.rename("B.md", "Neu") }
    @Test fun anArchiveIsRenamed() = writtenOver("B.fanote", "Neu.fanote") { model.rename("B.fanote", "Neu") }
    @Test fun theFolderAboveIsRenamed() = writtenOver("Fach/B.md", "Kurs/B.md") { model.rename("Fach", "Kurs") }
    @Test fun theNoteIsMoved() { File(graph.defaultRoot, "Ziel").mkdirs(); writtenOver("B.md", "Ziel/B.md") { model.moveEntry("B.md", "Ziel") } }
    @Test fun severalAreMoved() { File(graph.defaultRoot, "Ziel").mkdirs(); put("C.md", "# C\n"); writtenOver("B.md", "Ziel/B.md") { model.moveEntries(listOf("B.md", "C.md"), "Ziel") } }

    /** Pen: the page is not started anew, so it stays where it was moved to, and every stroke is there and can be taken back. */
    @Test fun thePageAndItsStrokesStay() {
        split("B.md")
        settle("the page") { page().width > 0 && page().markdown.contains("Anfang") }
        fun draw(y: Double) {
            model.splitSession.beginStroke()
            for (i in 0..5) model.splitSession.addSample(StrokePoint(0.3 + i * 0.01, y, i * 9.0, 0.5, 0.0, 0.0, "pen"))
            model.splitSession.endStroke(StrokeStyle(color = "#112233"), "2026-12-22T00:00:00.000Z")
            model.splitChanged()
        }
        draw(0.2)
        page().panBy(-120f, 0f)
        val place = page().cameraSample()!!
        val view = page()
        held { model.rename("B.md", "Neu") }
        draw(0.3)
        settle("the move is under way") { reached.count == 0L }
        draw(0.4)
        go.countDown()
        settle("the new name") { model.splitPath.value == "Neu.md" }
        draw(0.5)
        settle("the save") { !model.splitUnsaved.value }
        assertSame(view, page())
        assertEquals(place.centreX, page().cameraSample()!!.centreX, 0.5)
        assertEquals(4, stored("Neu.md").document.strokes.size)
        repeat(4) { model.undoSplit() }
        settle("the save of the undo") { !model.splitUnsaved.value }
        assertEquals(0, stored("Neu.md").document.strokes.size)
    }

    /** Another note is another one: it opens as a page, and its undo knows nothing of the note before, also under a freed name. */
    @Test fun anotherNoteStartsAnew() {
        split("B.md", "C.md")
        write()
        type(" von B")
        settle("the save") { !model.splitUnsaved.value }
        go.countDown()
        model.rename("B.md", "Neu")
        settle("the new name") { model.splitPath.value == "Neu.md" }
        assertNotNull(editor())
        show("C.md")
        settle("the page of C") { editor() == null }
        put("B.md", "# B\n\nAnfang zwei")
        show("B.md")
        settle("the page of the new B") { page().markdown.contains("zwei") }
        assertNull(editor())
        write()
        key(KeyEvent.KEYCODE_Z)
        assertEquals("# B\n\nAnfang zwei", words(editor()!!.text.toString()))
        assertEquals("# B\n\nAnfang von B", words(stored("Neu.md").markdown))
    }

    /** The panes are exchanged: the second one shows another note, also when that was renamed before. */
    @Test fun anExchangeIsAnotherNote() {
        split("B.md")
        write()
        type(" von B")
        settle("the save") { !model.splitUnsaved.value }
        model.swapSplit()
        settle("the exchange") { model.splitPath.value == "A.md" && model.open.value?.path == "B.md" }
        settle("the page of A") { editor() == null }
        write()
        key(KeyEvent.KEYCODE_Z)
        assertEquals("# A\n\nAnfang", words(editor()!!.text.toString()))
    }
}
