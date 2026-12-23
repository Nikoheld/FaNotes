package ch.fasrv.fanotes

import android.text.SpanWatcher
import android.text.Spannable
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.TEXT_FIELD_MAX_CHARS
import ch.fasrv.fanotes.ink.PAGE_START_HEIGHT
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The line that is typed is always seen: in a box taller than its sheet, at the sheet's lower edge, and above the keyboard. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = android.app.Application::class, qualifiers = "w1200dp-h1600dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NoteBoxTallTest {
    private inner class Page(text: String, val y: Double = 0.1, width: Double = 0.5) {
        val activity = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        val view = NotePageView(activity)
        var fields = listOf(NoteTextField(id = "a", page = 1, x = 0.1, y = y, width = width, text = text, fontSize = 16))

        init {
            view.onNoteTextFieldText = { id, typed ->
                fields = fields.map { if (it.id == id) it.copy(text = typed) else it }
                view.ink.noteTextFields = fields
            }
            view.ink.noteTextFields = fields
            activity.setContentView(view, FrameLayout.LayoutParams(1200, 1500))
            layout(1500)
        }

        /** The view as high as the keyboard leaves it. */
        fun layout(height: Int = view.height) {
            view.layoutParams = view.layoutParams.apply { this.height = height }
            view.measure(View.MeasureSpec.makeMeasureSpec(1200, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
            view.layout(0, 0, 1200, height)
            shadowOf(android.os.Looper.getMainLooper()).idle()
        }

        fun open() {
            view.syncNoteTextField("a")
            layout()
        }

        val host get() = (0 until view.childCount).map { view.getChildAt(it) }.filterIsInstance<SplitEditorHost>().single()
        val editor get() = host.editor
        val bar get() = (0 until view.childCount).map { view.getChildAt(it) }.filterIsInstance<NoteTextFieldBar>().single()

        /** Where the closed box is drawn: its place on the sheet through the camera, worked out here on its own. */
        fun restingTop() = view.ink.cameraTop() + (y * PAGE_START_HEIGHT * view.ink.cameraScale()).toFloat()

        /** Upper and lower edge of the caret's line inside the box. */
        fun caret(): Pair<Int, Int> {
            val layout = editor.layout
            val line = layout.getLineForOffset(editor.selectionEnd)
            return layout.getLineTop(line) + editor.paddingTop to layout.getLineBottom(line) + editor.paddingTop
        }

        fun assertCaretSeen(what: String) {
            val (top, bottom) = caret()
            assertTrue("$what: the caret's line ends at $bottom of a box ${host.height} high", bottom <= host.height)
            assertTrue("$what: on the page at ${host.top + top}..${host.top + bottom} of ${view.height}", host.top + top >= 0 && host.top + bottom <= view.height)
            assertTrue(
                "$what: the bar at ${bar.top}..${bar.bottom} covers the caret at ${host.top + top}..${host.top + bottom}",
                bar.bottom <= host.top + top || bar.top >= host.top + bottom,
            )
        }
    }

    private fun list(lines: Int) = (1..lines).joinToString("\n") { "- Punkt $it" }

    @Test
    fun theCaretIsSeenInABoxTallerThanItsSheet() {
        for (lines in listOf(60, 120)) for (zoom in listOf(1f, 3f)) {
            val page = Page(list(lines))
            page.view.ink.setCameraZoom(zoom)
            page.layout()
            page.open()
            val what = "$lines lines at $zoom"
            assertEquals("$what: the open box begins where the closed one does", page.restingTop(), page.host.top.toFloat(), 1f)
            page.assertCaretSeen(what)
            repeat(5) {
                page.editor.text!!.append("\nweiter $it")
                page.layout()
                page.assertCaretSeen("$what, typed line $it")
            }
            page.editor.setSelection(0)
            page.layout()
            page.assertCaretSeen("$what, back at the start")
            page.editor.setSelection(page.editor.text!!.length / 2)
            page.layout()
            page.assertCaretSeen("$what, in the middle")
            assertEquals("$what: still where the closed box is", page.restingTop(), page.host.top.toFloat(), 1f)
        }
    }

    @Test
    fun theCaretStaysAboveTheKeyboard() {
        for (lines in listOf(25, 60, 120)) {
            val page = Page(list(lines))
            page.open()
            page.layout(650)
            page.assertCaretSeen("$lines lines, keyboard open")
            page.editor.text!!.append("\nweiter")
            page.layout()
            page.assertCaretSeen("$lines lines, typed above the keyboard")
            page.layout(1500)
            page.assertCaretSeen("$lines lines, keyboard closed")
        }
    }

    @Test
    fun aBoxAtTheLowerEdgeOfItsSheetStaysThereWhenItOpensAndIsDraggedFromThere() {
        val page = Page("eins\nzwei\ndrei\nvier\nfünf\nsechs\nsieben", y = 0.97)
        page.view.syncNoteTextField("a")
        assertEquals("before the page moves", page.restingTop(), page.host.top.toFloat(), 1f)
        page.layout()
        assertEquals("after it", page.restingTop(), page.host.top.toFloat(), 1f)
        page.assertCaretSeen("lower edge")
        page.view.onNoteTextFieldMove = { _, _, _ -> }
        val before = page.host.top
        val handle = (0 until page.view.childCount).map { page.view.getChildAt(it) }.filterIsInstance<NoteTextBoxHandle>().single { it.moves }
        val x = handle.left + handle.width / 2f
        val y = handle.top + handle.height / 2f
        fun touch(action: Int, dy: Float) {
            val event = MotionEvent.obtain(0L, 0L, action, x, y + dy, 0)
            handle.onTouchEvent(event)
            event.recycle()
        }
        touch(MotionEvent.ACTION_DOWN, 0f)
        touch(MotionEvent.ACTION_MOVE, -120f)
        assertEquals("the box is under the finger that holds it", (before - 120).toFloat(), page.host.top.toFloat(), 2f)
        touch(MotionEvent.ACTION_UP, -120f)
    }

    @Test
    fun theBoxIsAsTallAsItsTextAfterEveryKeyAndStepOfTheCaret() {
        val table = "| Kopf | B |\n| --- | --- |\n| eins | zwei |"
        val page = Page("oben\n\n$table\n\nunten")
        page.open()
        fun check(what: String) {
            page.layout()
            assertEquals(what, page.editor.layout.height + page.editor.paddingTop + page.editor.paddingBottom, page.host.height)
        }
        check("the grid is drawn")
        val drawn = page.host.height
        page.editor.setSelection(8)
        check("the caret in the table shows its source")
        assertTrue("the source is not as tall as the grid", page.host.height != drawn)
        page.editor.setSelection(0)
        check("the grid is back")
        assertEquals(drawn, page.host.height)
        page.editor.text!!.append("\n")
        check("a new line")
        page.editor.text!!.append("Wort")
        check("a word")
        page.editor.text!!.delete(page.editor.text!!.length - 5, page.editor.text!!.length)
        check("both taken away")
        assertEquals(drawn, page.host.height)
    }

    @Test
    fun aPageTheUserScrolledAndTextOfAnotherDeviceDoNotMoveThePage() {
        val page = Page(list(120))
        page.open()
        page.view.ink.revealY(0.0)
        page.layout()
        val top = page.view.ink.cameraTop()
        page.fields = page.fields.map { it.copy(text = "oben\n" + it.text) }
        page.view.ink.noteTextFields = page.fields
        page.layout()
        assertTrue(page.editor.text!!.startsWith("oben\n"))
        assertEquals(top, page.view.ink.cameraTop(), 0f)
        page.editor.text!!.append("!")
        page.layout()
        page.assertCaretSeen("the next key brings the caret back")
    }

    @Test
    fun aKeyDrawsThePreviewOnce() {
        val page = Page("**fett** und mehr\nzweite Zeile")
        page.open()
        var drawn = 0
        val watcher = object : SpanWatcher {
            override fun onSpanAdded(text: Spannable, what: Any, start: Int, end: Int) {
                if (what is StrongSpan) drawn += 1
            }
            override fun onSpanRemoved(text: Spannable, what: Any, start: Int, end: Int) = Unit
            override fun onSpanChanged(text: Spannable, what: Any, ostart: Int, oend: Int, nstart: Int, nend: Int) = Unit
        }
        val text = page.editor.text!!
        text.setSpan(watcher, 0, text.length, Spannable.SPAN_INCLUSIVE_INCLUSIVE)
        text.append("n")
        page.layout()
        assertEquals("one letter", 1, drawn)
        drawn = 0
        page.editor.setSelection(20)
        page.layout()
        assertEquals("one step of the caret", 1, drawn)
    }

    @Test
    fun aTableCellOfAFullBoxShowsOnlyWhatIsStored() {
        val table = "| Kopf | B |\n| --- | --- |\n| eins | zwei |"
        val full = "x".repeat(TEXT_FIELD_MAX_CHARS - table.length - 2) + "\n\n" + table
        val page = Page(full)
        page.open()
        assertTrue(page.host.tables.openCell(0, 1, 1))
        val cell = (0 until page.host.childCount).map { page.host.getChildAt(it) }.filterIsInstance<CellEditText>().single()
        cell.text!!.append("X")
        assertEquals("zwei", cell.text.toString())
        assertEquals(4, cell.selectionEnd)
        cell.text!!.insert(2, "YY")
        assertEquals("zwei", cell.text.toString())
        assertEquals(full, page.fields.single().text)
        cell.text!!.delete(3, 4)
        cell.text!!.append("Z")
        assertEquals("zweZ", cell.text.toString())
        assertTrue(page.fields.single().text.endsWith("| zweZ |"))
    }
}
