package ch.fasrv.fanotes

import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteLinkPoint
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.PageFrame
import ch.fasrv.fanotes.desk.TEXT_FIELD_MAX_CHARS
import ch.fasrv.fanotes.desk.patchNoteTextField
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A text box on the sheet is edited by the note's own editor, and what is typed in it always reaches the note. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = android.app.Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NoteBoxEditorTest {
    private val table = "| Kopf | B |\n| --- | --- |\n| eins | zwei |"

    private inner class Page(vararg boxes: Pair<String, String>) {
        val activity = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        val view = NotePageView(activity)
        var fields = boxes.map { (id, text) -> NoteTextField(id = id, page = 1, x = 0.1, y = 0.2, width = 0.5, text = text, fontSize = 16) }
        var closed = 0

        init {
            view.onNoteTextFieldText = { id, text ->
                fields = fields.map { if (it.id == id) it.copy(text = text) else it }
                view.ink.noteTextFields = fields
            }
            view.onNoteTextFieldClosed = { closed += 1 }
            view.ink.noteTextFields = fields
            // As large as the tests lay it out: a window of another size would resize the page in between, as a keyboard does.
            activity.setContentView(view, FrameLayout.LayoutParams(1200, 1600))
            layout()
        }

        fun layout() {
            view.measure(View.MeasureSpec.makeMeasureSpec(1200, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1600, View.MeasureSpec.EXACTLY))
            view.layout(0, 0, 1200, 1600)
            shadowOf(android.os.Looper.getMainLooper()).idle()
        }

        fun open(id: String) {
            view.syncNoteTextField(id)
            layout()
        }

        fun text(id: String) = fields.first { it.id == id }.text
        val host get() = (0 until view.childCount).map { view.getChildAt(it) }.filterIsInstance<SplitEditorHost>().single()
        val editor get() = host.editor
        val cell get() = (0 until host.childCount).map { host.getChildAt(it) }.filterIsInstance<CellEditText>().single()
    }

    private fun key(view: View, code: Int, meta: Int = 0) {
        view.dispatchKeyEventPreIme(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, code, 0, meta)) ||
            view.dispatchKeyEvent(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, code, 0, meta))
        view.dispatchKeyEventPreIme(KeyEvent(0, 0, KeyEvent.ACTION_UP, code, 0, meta)) ||
            view.dispatchKeyEvent(KeyEvent(0, 0, KeyEvent.ACTION_UP, code, 0, meta))
    }

    private val ctrl = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON

    @Test
    fun aListGoesOnAndUndoIsTheBoxesOwn() {
        val page = Page("a" to "- eins", "b" to "anders")
        page.open("a")
        page.editor.text!!.append("\n")
        assertEquals("- eins\n- ", page.text("a"))
        page.open("b")
        assertEquals("anders", page.editor.text.toString())
        key(page.editor, KeyEvent.KEYCODE_Z, ctrl)
        assertEquals("anders", page.text("b"))
        assertEquals("- eins\n- ", page.text("a"))
    }

    @Test
    fun ctrlBMakesTheSelectedWordBold() {
        val page = Page("a" to "eins zwei")
        page.open("a")
        page.editor.setSelection(5, 9)
        key(page.editor, KeyEvent.KEYCODE_B, ctrl)
        assertEquals("eins **zwei**", page.text("a"))
        assertFalse(page.fields.single().bold)
    }

    @Test
    fun aTableCellIsTypedInAndTabAddsARowAndUndoTakesItBack() {
        val page = Page("a" to table)
        page.open("a")
        assertTrue(page.host.tables.openCell(0, 1, 1))
        page.cell.setText("neu")
        assertEquals("| Kopf | B |\n| --- | --- |\n| eins | neu |", page.text("a"))
        key(page.cell, KeyEvent.KEYCODE_TAB)
        assertEquals("| Kopf | B |\n| --- | --- |\n| eins | neu |\n|  |  |", page.text("a"))
        key(page.cell, KeyEvent.KEYCODE_Z, ctrl)
        assertEquals("| Kopf | B |\n| --- | --- |\n| eins | neu |", page.text("a"))
        assertEquals("the cell keeps the box open", 0, page.closed)
    }

    @Test
    fun theTableToolsStandOnThePageAndReplaceTheStyleBar() {
        val page = Page("a" to table)
        page.open("a")
        val style = (0 until page.view.childCount).map { page.view.getChildAt(it) }.filterIsInstance<NoteTextFieldBar>().single()
        assertEquals(View.VISIBLE, style.visibility)
        page.host.tables.openCell(0, 1, 0)
        assertEquals(View.GONE, style.visibility)
        val tools = (0 until page.view.childCount).map { page.view.getChildAt(it) }.single { it.contentDescription == "Tabelle bearbeiten" }
        assertEquals(View.VISIBLE, tools.visibility)
        page.host.tables.close()
        assertEquals(View.VISIBLE, style.visibility)
    }

    @Test
    fun escapeClosesButFirstDropsASelection() {
        val page = Page("a" to "eins zwei")
        page.open("a")
        page.editor.setSelection(0, 4)
        key(page.editor, KeyEvent.KEYCODE_ESCAPE)
        assertEquals(0, page.closed)
        key(page.editor, KeyEvent.KEYCODE_ESCAPE)
        assertEquals(1, page.closed)
    }

    @Test
    fun textFromTheOtherDeviceShowsAndIsNotOverwrittenByTheNextKey() {
        val page = Page("a" to "eins")
        page.open("a")
        page.editor.text!!.append(" zwei")
        page.fields = page.fields.map { it.copy(text = "oben\neins zwei") }
        page.view.ink.noteTextFields = page.fields
        page.layout()
        assertEquals("oben\neins zwei", page.editor.text.toString())
        page.editor.text!!.append("!")
        assertEquals("oben\neins zwei!", page.text("a"))
    }

    @Test
    fun anEchoOfAnOlderKeyDoesNotTakeLettersBack() {
        val page = Page("a" to "")
        page.view.onNoteTextFieldText = { _, _ -> }
        page.open("a")
        page.editor.text!!.append("a")
        page.editor.text!!.append("b")
        page.view.ink.noteTextFields = page.fields.map { it.copy(text = "a") }
        page.layout()
        assertEquals("ab", page.editor.text.toString())
    }

    @Test
    fun aFullBoxStopsAtTheLimitWithoutLosingItsEnd() {
        val page = Page("a" to ("- " + "x".repeat(TEXT_FIELD_MAX_CHARS - 4) + "y"))
        page.open("a")
        page.editor.text!!.append("\n")
        assertTrue(page.text("a").length <= TEXT_FIELD_MAX_CHARS)
        assertTrue(page.text("a").trimEnd().endsWith("y"))
        assertEquals(page.editor.text.toString(), page.text("a"))
    }

    @Test
    fun theBoxIsAsTallAsItsTextAndNeverScrolls() {
        val page = Page("a" to "eins")
        page.open("a")
        val before = page.host.height
        page.editor.text!!.append("\nzwei\ndrei\nvier\nfünf")
        page.layout()
        assertTrue("${page.host.height} > $before", page.host.height > before)
        key(page.editor, KeyEvent.KEYCODE_MOVE_END, ctrl)
        assertEquals(0, page.editor.scrollY)
        assertTrue(page.editor.layout.height + page.editor.paddingTop <= page.host.height)
    }

    @Test
    fun anOpenTableGrowsWithTheSheet() {
        val page = Page("a" to "$table\n\nnach")
        page.open("a")
        fun rowHeight(): Float {
            page.view.draw(android.graphics.Canvas(android.graphics.Bitmap.createBitmap(1200, 1600, android.graphics.Bitmap.Config.ARGB_8888)))
            val text = page.editor.text!!
            return text.getSpans(0, text.length, TableBlockSpan::class.java).single().geometry!!.rowHeight
        }
        val before = rowHeight()
        val size = page.editor.textSize
        page.view.ink.setCameraZoom(3f)
        page.layout()
        assertTrue("the text grew: $size -> ${page.editor.textSize}", page.editor.textSize > size * 1.2f)
        assertEquals("the rows grew with it", before * page.editor.textSize / size, rowHeight(), 1f)
    }

    private fun Page.handle(moves: Boolean) = (0 until view.childCount).map { view.getChildAt(it) }.filterIsInstance<NoteTextBoxHandle>().single { it.moves == moves }

    /** A finger on a handle: down, over [steps] (screen px from where it began), and up (or taken away by the system). */
    private fun Page.drag(moves: Boolean, vararg steps: Pair<Float, Float>, last: Int = MotionEvent.ACTION_UP) {
        val handle = handle(moves)
        val x = handle.left + handle.width / 2f
        val y = handle.top + handle.height / 2f
        fun touch(action: Int, dx: Float, dy: Float) {
            val event = MotionEvent.obtain(0L, 0L, action, x + dx, y + dy, 0)
            handle.onTouchEvent(event)
            event.recycle()
        }
        touch(MotionEvent.ACTION_DOWN, 0f, 0f)
        for ((dx, dy) in steps) touch(MotionEvent.ACTION_MOVE, dx, dy)
        val (dx, dy) = steps.lastOrNull() ?: (0f to 0f)
        touch(last, dx, dy)
        layout()
    }

    private class Moves(page: Page) {
        val moved = ArrayList<Pair<NoteLinkPoint, Double?>>()
        val widths = ArrayList<Double>()

        init {
            page.view.onNoteTextFieldMove = { id, point, sheetAspect ->
                moved += point to sheetAspect
                page.fields = patchNoteTextField(page.fields, id, page = point.page, x = point.x, y = point.y, sheetAspect = sheetAspect)
                page.view.ink.noteTextFields = page.fields
            }
            page.view.onNoteTextFieldWidth = { id, width ->
                widths += width
                page.fields = patchNoteTextField(page.fields, id, width = width)
                page.view.ink.noteTextFields = page.fields
            }
        }
    }

    private fun Page.place() = view.ink.noteTextFieldScreenRect("a", contentHeightPx = 60f)!!

    @Test
    fun theOpenBoxIsMovedByItsLeftHandleAndTheNoteGetsItOnce() {
        val page = Page("a" to "eins")
        val got = Moves(page)
        page.open("a")
        val before = page.place()
        page.drag(moves = true, 30f to 40f, 90f to 160f)
        val after = page.place()
        assertEquals(before.left + 90f, after.left, 1f)
        assertEquals(before.top + 160f, after.top, 1f)
        assertEquals(1, got.moved.size)
        assertTrue("the sheet it was placed on is stored with it", got.moved.single().second!! > 0)
        assertEquals("the editor went along", after.left.toInt(), page.host.left)
        page.editor.text!!.append(" zwei")
        assertEquals("the box stays open and typed in", "eins zwei", page.text("a"))
        assertEquals(0, page.closed)
    }

    @Test
    fun theRightHandleMakesTheBoxWiderAndNarrowerWithinThePage() {
        val page = Page("a" to "eins")
        val got = Moves(page)
        page.open("a")
        val before = page.place()
        page.drag(moves = false, 60f to 5f)
        assertEquals(before.width + 60f, page.place().width, 1f)
        assertEquals(before.left, page.place().left, 0.5f)
        page.drag(moves = false, 5000f to 0f)
        assertEquals("it ends before the edge of the page", 0.88, got.widths.last(), 1e-9)
        page.drag(moves = false, -5000f to 0f)
        assertEquals(0.12, got.widths.last(), 1e-9)
        assertEquals(3, got.widths.size)
        assertTrue(got.moved.isEmpty())
    }

    @Test
    fun theMoveHandleOfABoxAtTheLeftEdgeDoesNotCoverItsWords() {
        val page = Page("a" to "am Rand")
        val got = Moves(page)
        page.fields = page.fields.map { it.copy(x = 0.0) }
        page.view.ink.noteTextFields = page.fields
        page.open("a")
        val handle = page.handle(moves = true)
        val host = page.host
        assertTrue("box at ${host.left}", host.left < 30)
        assertTrue("on screen: ${handle.left}", handle.left >= 0)
        assertTrue("beside its lines: ${handle.top}..${handle.bottom}, box ${host.top}..${host.bottom}", handle.top >= host.bottom || handle.bottom <= host.top)
        page.drag(moves = true, 50f to 0f)
        assertEquals(1, got.moved.size)
    }

    @Test
    fun aTapOnAHandleOrATakenAwayDragChangesNothing() {
        val page = Page("a" to "eins")
        val got = Moves(page)
        page.open("a")
        val before = page.place()
        page.drag(moves = true)
        page.drag(moves = true, 2f to 1f)
        page.drag(moves = false)
        page.drag(moves = true, 200f to 200f, last = MotionEvent.ACTION_CANCEL)
        assertEquals(before, page.place())
        assertTrue(got.moved.isEmpty() && got.widths.isEmpty())
    }

    @Test
    fun aBoxOnASheetThatHasGrownMovesFromWhereItIsDrawn() {
        val page = Page("a" to "eins")
        val got = Moves(page)
        // Written on a sheet as high as wide; this one is taller.
        page.fields = page.fields.map { it.copy(y = 0.4, aspect = 1.0) }
        page.view.ink.noteTextFields = page.fields
        page.open("a")
        val before = page.place()
        page.drag(moves = true, 60f to 80f)
        assertEquals(before.top + 80f, page.place().top, 1f)
        assertTrue(got.moved.single().second!! != 1.0)
    }

    @Test
    fun aBoxOfAPdfNoteGoesToThePageItIsDraggedOver() {
        val page = Page("a" to "eins")
        val got = Moves(page)
        page.view.ink.pageFrames = listOf(PageFrame(1, 0.0, 400.0, 900.0), PageFrame(2, 420.0, 400.0, 900.0))
        page.open("a")
        val before = page.place()
        val down = page.view.ink.noteTextFieldScreenRect("a", contentHeightPx = 60f)!!.width / 0.5f * (420f / 900f)
        page.drag(moves = true, 0f to down)
        assertEquals(2, got.moved.single().first.page)
        assertEquals("the same place of the next page", 0.2, got.moved.single().first.y, 0.01)
        assertEquals("a PDF page has no sheet height to store", null, got.moved.single().second)
        assertEquals(before.top + down, page.place().top, 2f)
    }
}
