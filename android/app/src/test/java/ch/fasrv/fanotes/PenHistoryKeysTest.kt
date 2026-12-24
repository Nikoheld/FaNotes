package ch.fasrv.fanotes

import android.app.Application
import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkTool
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.newInkDocument
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.annotation.Config

/** Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z of a hardware keyboard while the pen is in use, on the page and in the split. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PenHistoryKeysTest {
    private val steps = ArrayList<String>()
    private val activity by lazy { Robolectric.buildActivity(android.app.Activity::class.java).create().start().resume().visible().get() }

    private fun key(view: View, code: Int, shift: Boolean = false, ctrl: Boolean = true) {
        var meta = 0
        if (ctrl) meta = meta or KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON
        if (shift) meta = meta or KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
        for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) view.dispatchKeyEvent(KeyEvent(0, 0, action, code, 0, meta))
    }

    private fun allKeys(view: View) {
        key(view, KeyEvent.KEYCODE_Z)
        key(view, KeyEvent.KEYCODE_Y)
        key(view, KeyEvent.KEYCODE_Z, shift = true)
        key(view, KeyEvent.KEYCODE_Z, ctrl = false)
    }

    private fun pen(action: Int, x: Float, y: Float): MotionEvent {
        val t = SystemClock.uptimeMillis()
        val props = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_STYLUS })
        val coords = arrayOf(MotionEvent.PointerCoords().apply { this.x = x; this.y = y; pressure = 0.6f })
        return MotionEvent.obtain(t, t, action, 1, props, coords, 0, 0, 1f, 1f, 0, 0, 0x4002, 0)
    }

    private fun page(text: Boolean): NotePageView {
        val page = NotePageView(activity)
        page.onUndo = { steps += "undo" }
        page.onRedo = { steps += "redo" }
        page.onStudyUndo = { steps += "study undo" }
        page.onStudyRedo = { steps += "study redo" }
        activity.setContentView(page)
        page.attachSession(InkSession(newInkDocument("T", "plain", isoNow())))
        page.apply("N.md", "Hallo", InkTool.PEN, StrokeStyle(), "dots", false, text, "", false, false, false, false)
        if (!text) page.requestFocus()
        return page
    }

    @Test fun thePageUndoesAndRedoesInkInPenMode() {
        allKeys(page(text = false))
        assertEquals(listOf("undo", "redo", "redo"), steps)
    }

    @Test fun aFocusedTextFieldKeepsItsOwnKeys() {
        val page = page(text = false)
        val field = EditText(activity)
        page.addView(field)
        assertTrue(field.requestFocus())
        allKeys(page)
        assertEquals(emptyList<String>(), steps)
    }

    @Test fun textModeLeavesTheInkAlone() {
        allKeys(page(text = true))
        assertEquals(emptyList<String>(), steps)
    }

    /** The split shows its note in an ink view of its own. */
    @Test fun theSplitUndoesItsOwnInk() {
        val ink = InkSurfaceView(activity)
        ink.session = InkSession(newInkDocument("T", "plain", isoNow()))
        ink.onHistoryRequest = { redo -> steps += if (redo) "redo" else "undo" }
        activity.setContentView(LinearLayout(activity).apply { addView(ink, 1000, 1400) })
        assertTrue(ink.requestFocus())
        allKeys(ink)
        assertEquals(listOf("undo", "redo", "redo"), steps)
    }

    @Test fun aKeyDuringAStrokeWaitsForNothingAndChangesNothing() {
        val ink = InkSurfaceView(activity)
        val session = InkSession(newInkDocument("T", "plain", isoNow()))
        ink.session = session
        activity.setContentView(ink)
        ink.measure(View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1400, View.MeasureSpec.EXACTLY))
        ink.layout(0, 0, 1000, 1400)
        fun stroke(y: Float, during: () -> Unit = {}) {
            ink.dispatchTouchEvent(pen(MotionEvent.ACTION_DOWN, 300f, y))
            for (i in 1..6) ink.dispatchTouchEvent(pen(MotionEvent.ACTION_MOVE, 300f + i * 20f, y + i))
            during()
            for (i in 7..12) ink.dispatchTouchEvent(pen(MotionEvent.ACTION_MOVE, 300f + i * 20f, y + i))
            ink.dispatchTouchEvent(pen(MotionEvent.ACTION_UP, 540f, y + 12f))
        }
        stroke(400f)
        ink.requestFocus()
        stroke(600f) { key(ink, KeyEvent.KEYCODE_Z) }
        assertEquals(2, session.document.strokes.size)
        key(ink, KeyEvent.KEYCODE_Z)
        assertEquals(1, session.document.strokes.size)
        key(ink, KeyEvent.KEYCODE_Y)
        assertEquals(2, session.document.strokes.size)
    }
}
