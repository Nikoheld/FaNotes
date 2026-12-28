package ch.fasrv.fanotes

import android.graphics.Bitmap
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.TextView
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.time.Duration
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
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

    // The text of another large note is set as a whole.

    @Test
    fun nothingOfTheNoteBeforeComesIntoALargeNote() {
        start()
        val file = File(graph.defaultRoot, "Gross.md")
        file.setLastModified(1_700_000_000_000)
        val stored = file.readText()
        // Typed, selected, and a word the on-screen keyboard has not finished.
        editor().text.insert(editor().length(), "getippt ")
        val keyboard = editor().onCreateInputConnection(EditorInfo())!!
        keyboard.setComposingText("unfertig", 1)
        editor().setSelection(2, 5)
        open("Gross.md")
        val text = editor().text.toString()
        assertEquals("the caret at the end of the new note", text.length to text.length, editor().selectionStart to editor().selectionEnd)
        val layout = editor().layout
        val caret = layout.getLineForOffset(text.length)
        assertTrue("the caret is in view", layout.getLineTop(caret) >= editor().scrollY && layout.getLineTop(caret) < editor().scrollY + editor().height)
        assertEquals("no unfinished word", -1, BaseInputConnection.getComposingSpanStart(editor().text))
        // Undo and redo, the app's and Android's own.
        assertFalse(page().undoEditor())
        for (id in listOf(android.R.id.undo, android.R.id.redo)) editor().onTextContextMenuItem(id)
        idle(300)
        assertEquals(text, editor().text.toString())
        assertFalse("unfertig" in text || "getippt" in text)
        // Setting the text is no edit: nothing is unsaved, and the file is not written.
        idle(10_000)
        assertFalse(model.unsaved.value)
        assertEquals(1_700_000_000_000, file.lastModified())
        assertEquals(stored, file.readText())
        // The next word of the keyboard goes to the caret once.
        editor().onCreateInputConnection(EditorInfo())!!.apply { setComposingText("neu", 1); finishComposingText() }
        idle()
        assertEquals(text + "neu", editor().text.toString())
        assertTrue(page().undoEditor())
        assertEquals("one step back is the note as it was opened", text, editor().text.toString())
        assertFalse(page().undoEditor())
        settle("the small note keeps its words") { "getippt unfertig" in File(graph.defaultRoot, "Klein.md").readText() }
    }

    // The search for pictures beside the main thread.

    private fun picture(name: String) = File(graph.defaultRoot, name).outputStream().use {
        Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it)
    }
    private fun pictures() = model.paperImages.value.keys

    @Test
    fun picturesOfALargeNoteComeAndGoWithItsText() {
        start()
        picture("bild.png"); picture("zwei.png")
        open("Gross.md")
        settle("the picture of the note") { pictures() == setOf("bild.png") }
        editor().text.insert(editor().length(), "\n\n![Zwei](zwei.png)")
        settle("a picture added") { pictures() == setOf("bild.png", "zwei.png") }
        for (line in listOf("\n\n![Zwei](zwei.png)", "![Bild](bild.png)")) editor().text.toString().indexOf(line).let { editor().text.delete(it, it + line.length) }
        settle("the last one taken out") { pictures().isEmpty() }
    }

    @Test
    fun aLateSearchForPicturesDecidesNothing() {
        start()
        picture("bild.png"); picture("zwei.png")
        File(graph.defaultRoot, "Klein2.md").writeText("# Klein2\n\n![Zwei](zwei.png)\n")
        fun held(): CountDownLatch {
            val go = CountDownLatch(1)
            val first = AtomicBoolean(true)
            model.imageSearch = { if (it.length > 100_000 && first.getAndSet(false)) { held.countDown(); go.await(20, TimeUnit.SECONDS) } }
            held = CountDownLatch(1)
            return go
        }
        // The note is left while its search still runs.
        var go = held()
        open("Gross.md")
        settle("the search runs") { held.count == 0L }
        open("Klein2.md")
        val seen = ConcurrentLinkedQueue<Set<String>>()
        val watch = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined).launch { model.paperImages.collect { seen += it.keys } }
        go.countDown()
        settle("the pictures of the note shown") { pictures() == setOf("zwei.png") }
        idle(500)
        assertEquals("the other note's are never shown", emptyList<Set<String>>(), seen.filter { "bild.png" in it })
        // The picture is taken out while a search for the text with it still runs.
        go = held()
        open("Gross.md")
        settle("the search runs") { held.count == 0L }
        seen.clear()
        "![Bild](bild.png)".let { line -> editor().text.toString().indexOf(line).let { editor().text.delete(it, it + line.length) } }
        idle(300)
        go.countDown()
        settle("no picture") { pictures().isEmpty() }
        Thread.sleep(200)
        idle(500)
        assertEquals(emptySet<String>(), pictures())
        assertEquals("what was typed over is never shown", emptyList<Set<String>>(), seen.filter { "bild.png" in it })
        watch.cancel()
    }
    private var held = CountDownLatch(1)

    @Test
    fun aNoteThatCrossesTheLimitWhileItIsOpenGoesOnAsItWas() {
        start()
        val short = ("# Grenze\n\n$body").take(99_990)
        File(graph.defaultRoot, "Grenze.md").writeText(short + "\n")
        open("Grenze.md")
        assertTrue(editor().isSuggestionsEnabled)
        val at = short.indexOf("Zeile 1700 ") + 10
        editor().requestFocus()
        editor().setSelection(at)
        idle(300)
        val text = editor().text
        val before = text.toString()
        val scroll = editor().scrollY
        val type = editor().inputType
        // One keyboard session over the limit and back: a text set anew would end it.
        val keyboard = editor().onCreateInputConnection(EditorInfo())!!
        val letters = "abcdefghijklmnopqrstuvwxyz".take(20)
        for ((index, letter) in letters.withIndex()) {
            keyboard.commitText(letter.toString(), 1)
            idle()
            assertEquals("the caret behind the letter", at + index + 1, editor().selectionEnd)
        }
        val long = before.substring(0, at) + letters + before.substring(at)
        assertEquals(long, editor().text.toString())
        assertTrue(long.length > 100_000)
        assertFalse(editor().isSuggestionsEnabled)
        settle("the note has it") { model.markdown.value.trimEnd() == long.trimEnd() }
        repeat(20) { keyboard.deleteSurroundingText(1, 0); idle() }
        assertEquals(before, editor().text.toString())
        assertTrue(editor().isSuggestionsEnabled)
        settle("the note has it") { model.markdown.value.trimEnd() == before.trimEnd() }
        assertSame("the same text all the time", text, editor().text)
        assertEquals("no jump", scroll, editor().scrollY)
        assertEquals(type, editor().inputType)
        assertTrue("the focus stays", editor().hasFocus())
    }
}
