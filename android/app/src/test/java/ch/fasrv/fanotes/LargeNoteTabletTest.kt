package ch.fasrv.fanotes

import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.time.Duration
import java.util.concurrent.ConcurrentLinkedQueue
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.annotation.GraphicsMode
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowChoreographer

/** What must not go over the whole text of a large note on the main thread: at its opening and at every key. Made-up text. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class, qualifiers = "de-rCH-w1280dp-h800dp-land-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LargeNoteTabletTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private lateinit var window: ActivityController<MainActivity>
    private val activity get() = window.get()
    private val model get() = ViewModelProvider(activity)[FaNotesViewModel::class.java]

    private fun idle(ms: Long = 40) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 20_000
        while (System.currentTimeMillis() < end) {
            idle()
            if (runCatching(until).getOrDefault(false)) return
            Thread.sleep(5)
        }
        assertTrue("timed out waiting for $what", until())
    }

    private fun under(view: View): Sequence<View> = sequence {
        yield(view)
        if (view is ViewGroup) for (i in 0 until view.childCount) yieldAll(under(view.getChildAt(i)))
    }

    private fun page() = under(activity.window.decorView).filterIsInstance<NotePageView>().first()
    private fun editor() = under(page()).filterIsInstance<EditText>().maxBy { it.length() }
    private fun marks() = under(page()).filterIsInstance<TextView>().first { it !is EditText && it.text.startsWith("▾") }

    private val body = (1..5_000).joinToString("\n") { "Zeile $it mit etwas Text darin" }

    private fun start() {
        ViewModelProvider.AndroidViewModelFactory::class.java.getDeclaredField("_instance").apply { isAccessible = true }.set(null, null)
        graph.writeDesk(mapOf("welcomed" to "yes", "ui-language" to "de", "reduce-motion" to "on"))
        File(graph.defaultRoot, "Klein.md").apply { parentFile?.mkdirs() }.writeText("# Klein\n\nText\n")
        File(graph.defaultRoot, "Gross.md").writeText("# Gross\n\n![Bild](bild.png)\n\n$body\n")
        InstrumentationRegistry.getInstrumentation().setInTouchMode(true)
        ShadowChoreographer.setPaused(false)
        window = Robolectric.buildActivity(MainActivity::class.java).setup()
        ShadowChoreographer.setPaused(true)
        ShadowChoreographer.setFrameDelay(Duration.ofMillis(16))
        window.windowFocusChanged(true)
        settle("the start") { model.startupFinished && model.tree.value.isNotEmpty() }
        model.showDestination("notes")
        model.showText.value = true
        open("Klein.md")
    }

    private fun open(path: String) {
        model.openPath(path)
        settle("$path open") { model.open.value?.path == path && editor().text.toString().trim() == model.markdown.value.trim() }
        idle(300)
    }

    @After
    fun close() {
        if (::window.isInitialized) window.pause().stop().destroy()
        idle()
    }

    @Test
    fun picturesOfALargeNoteAreLookedForBesideTheMainThread() {
        start()
        val searched = ConcurrentLinkedQueue<Pair<Int, Boolean>>()
        model.imageSearch = { searched += it.length to (Looper.myLooper() == Looper.getMainLooper()) }
        open("Gross.md")
        settle("the search") { searched.any { it.first > 100_000 } }
        // A key: the text goes on with it at once, and the last text is searched too.
        editor().text.insert(editor().length(), "ende")
        assertTrue(model.markdown.value.endsWith("ende"))
        settle("the search after the key") { searched.any { it.first == model.markdown.value.length } }
        assertEquals("searched on the main thread", emptyList<Pair<Int, Boolean>>(), searched.filter { it.first > 100_000 && it.second })
        // A picture added to the large note is still found: its source is asked for.
        assertEquals(listOf("bild.png"), ch.fasrv.fanotes.text.paperImageSources(model.markdown.value))
    }

    @Test
    fun androidsOwnSpellCheckerStaysOutOfALargeNote() {
        start()
        assertTrue("in a small note as before", editor().isSuggestionsEnabled)
        open("Gross.md")
        assertFalse(editor().isSuggestionsEnabled)
        open("Klein.md")
        assertTrue(editor().isSuggestionsEnabled)
    }

    /** One block for the whole text means that every frame draws all its lines. */
    @Test
    fun aLargeNoteOpenedAfterAnotherIsDrawnInSmallBlocks() {
        start()
        open("Gross.md")
        val layout = editor().layout
        val blocks = Class.forName("android.text.DynamicLayout").getDeclaredMethod("getNumberOfBlocks").apply { isAccessible = true }.invoke(layout) as Int
        assertTrue("$blocks blocks for ${layout.lineCount} lines", blocks > 50)
        assertEquals("the caret as before: at the end", editor().length(), editor().selectionEnd)
    }

    @Test
    fun theFoldMarksEndWithTheLastHeading() {
        start()
        open("Gross.md")
        val marks = marks()
        assertEquals("lines laid out beside ${editor().lineCount} lines of text", 1, marks.layout.lineCount)
        // The note opens with the caret at its end; the marks are at its start.
        editor().scrollTo(0, 0)
        idle(100)
        assertEquals("the column goes with the text", 0, marks.scrollY)
        // Below the last mark there is nothing to fold; on the mark the heading folds.
        fun touch(y: Float) {
            val now = SystemClock.uptimeMillis()
            for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) marks.dispatchTouchEvent(MotionEvent.obtain(now, now, action, 5f, y, 0))
            idle(300)
        }
        touch(marks.layout.height + 40f)
        assertEquals(emptySet<Int>(), model.foldedHeadings.value)
        touch(marks.layout.height / 2f)
        assertEquals(setOf(1), model.foldedHeadings.value)
    }
}
