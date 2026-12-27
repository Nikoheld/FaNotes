package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import android.os.SystemClock
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import java.io.File
import java.time.Duration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Someone who writes or types without a pause loses about ten seconds at most when the app is killed. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class AutosaveWithoutPauseTest {
    private val app = ApplicationProvider.getApplicationContext<Application>()
    private lateinit var fixture: ReaderFixture

    @Before fun setUp() { AppLanguage.install(app); fixture = ReaderFixture(app) }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /** Whether the open editor is writing. */
    private var saving: () -> Boolean = { false }

    /**
     * Moves the main looper's clock. A save that has begun then runs to its real end, however long the machine takes for
     * it, while the clock stands still: only the app's own waiting counts. One that has not begun is not waited for.
     */
    private fun advance(ms: Long) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
        settle("the end of a save") { !saving() }
    }

    private fun settle(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(5) }
        assertTrue("timed out: $what", done())
    }

    private fun onDisk() = NoteStore(DirectoryVault(fixture.vault.toPath())).readNote("A.md")

    private fun openSheet(): NoteEditorController {
        fixture.writeInkNote("A", "# A\n", SectionFixtures.base())
        return fixture.open(fixture.model(), "A.md").also { editor -> saving = { editor.saving } }
    }

    /** In the middle of the page: ink near an edge makes the page grow. */
    private fun sample(editor: NoteEditorController, number: Int, index: Int) {
        editor.session!!.addSample(StrokePoint(0.3 + index * 0.002, 0.2 + (number % 50) * 0.01, index * 8.0, 0.5, 0.0, 0.0, "pen"))
    }

    private fun stroke(editor: NoteEditorController, number: Int) {
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..5) sample(editor, number, i)
        session.endStroke(StrokeStyle(color = "#202333"), "2026-12-24T12:00:00.000Z")
        editor.inkChanged()
    }

    /** Runs [step] every 200 ms for 30 s and returns the longest time an edit was missing on disk. */
    private fun longestLoss(step: (Int) -> Unit, stored: () -> Int): Long {
        val madeAt = ArrayList<Long>()
        var longest = 0L
        repeat(150) { number ->
            step(number)
            madeAt += SystemClock.elapsedRealtime()
            advance(200)
            madeAt.getOrNull(stored())?.let { longest = maxOf(longest, SystemClock.elapsedRealtime() - it) }
        }
        return longest
    }

    @Test
    fun strokesWithoutAPauseReachTheDisk() {
        val editor = openSheet()
        val session = editor.session
        val longest = longestLoss({ stroke(editor, it) }) { onDisk().document.strokes.size }
        assertTrue("a stroke was not on disk for $longest ms", longest <= AT_MOST_MS)
        assertSame(session, editor.session)
        advance(750)
        settle("the last strokes after a pause") { onDisk().document.strokes.size == 150 && !editor.dirty }
        assertEquals(150, session!!.undoDepth)
    }

    @Test
    fun typingInANoteWithoutAPauseReachesTheDisk() {
        val editor = openSheet()
        val longest = longestLoss({ editor.editText(editor.markdown + "x") }) { File(fixture.vault, "A.md").readText().count { it == 'x' } }
        assertTrue("a letter was not on disk for $longest ms", longest <= AT_MOST_MS)
    }

    @Test
    fun typingInATextFileWithoutAPauseReachesTheDisk() {
        fixture.write("Liste.txt", "eins\n")
        val model = fixture.model()
        val controller = TextFileController(model.graph, model.viewModelScope, "Liste.txt")
        settle("opened") { !controller.loading }
        saving = { controller.saving }
        val longest = longestLoss({ controller.editText(controller.text + "x") }) { File(fixture.vault, "Liste.txt").readText().count { it == 'x' } }
        assertTrue("a letter was not on disk for $longest ms", longest <= AT_MOST_MS)
    }

    /** A stroke longer than the pause: the save of the strokes before it runs while the pen is still down. */
    @Test
    fun aSaveInTheMiddleOfDrawingLeavesTheEditorAsItIs() {
        val editor = openSheet()
        stroke(editor, 0)
        editor.placeTextField(200.0, 900.0)
        val box = editor.selectedTextField!!
        editor.setTextFieldText(box, "half a wo")
        val session = editor.session!!
        val generation = session.generation
        session.beginStroke()
        for (i in 0..5) sample(editor, 1, i)
        val live = session.livePoints
        val undoDepth = session.undoDepth
        advance(750)
        settle("saved under the pen") { !editor.dirty }
        assertEquals("only the finished stroke is stored", 1, onDisk().document.strokes.size)
        assertSame(session, editor.session)
        assertEquals(generation, session.generation)
        assertSame("the stroke under the pen goes on", live, session.livePoints)
        assertEquals(6, live.size)
        assertEquals(undoDepth, session.undoDepth)
        assertEquals(box, editor.selectedTextField)
        assertEquals("half a wo", editor.textFields.single().text)

        for (i in 6..11) sample(editor, 1, i)
        session.endStroke(StrokeStyle(color = "#202333"), "2026-12-24T12:00:01.000Z")
        editor.inkChanged()
        editor.setTextFieldText(box, "half a word")
        advance(750)
        settle("the rest") { !editor.dirty }
        assertEquals(listOf(6, 12), onDisk().document.strokes.map { it.points.size })
        assertEquals("half a word", ch.fasrv.fanotes.desk.parseNoteTextFields(onDisk().payload.array("textFields")).single().text)
        assertTrue(fixture.vault.list().orEmpty().none { "Konflikt" in it })
    }

    private companion object {
        const val AT_MOST_MS = 10_500L
    }
}
