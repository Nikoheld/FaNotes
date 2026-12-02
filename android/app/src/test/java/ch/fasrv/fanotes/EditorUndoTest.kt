package ch.fasrv.fanotes

import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkTool
import ch.fasrv.fanotes.ink.StrokeStyle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** QA A-7, A-8, A-85: text undo from the toolbar, after app-side changes, and across a split pen/text switch. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = android.app.Application::class)
class EditorUndoTest {
    private val context get() = ApplicationProvider.getApplicationContext<android.app.Application>()

    private fun find(root: View, description: String): View? {
        if (root.contentDescription?.toString() == description) return root
        if (root is ViewGroup) for (index in 0 until root.childCount) find(root.getChildAt(index), description)?.let { return it }
        return null
    }

    private fun ctrlZ(view: SplitEditorView) {
        val event = KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_Z, 0, KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON)
        view.onKeyPreIme(KeyEvent.KEYCODE_Z, event)
    }

    @Test
    fun theTextToolbarUndoesAReplaceAll() {
        val page = NotePageView(context)
        var shown = ""
        var inkUndos = 0
        page.onVisibleMarkdown = { _, next -> shown = next }
        page.onUndo = { inkUndos += 1 }
        fun apply(text: String) = page.apply("N.md", text, InkTool.PEN, StrokeStyle(), "dots", false, true, "", false, false, false, false)
        apply("Hallo Welt")
        // "Alle ersetzen" changes the note from the app side.
        apply("Hallo Erde")
        val undo = find(page, "Rückgängig")
        assertNotNull(undo)
        undo!!.performClick()
        assertEquals("Hallo Welt", shown)
        assertEquals(0, inkUndos)
    }

    @Test
    fun theSplitKeepsItsHistoryWhenTheViewIsMadeAgain() {
        val history = ch.fasrv.fanotes.desk.EditorHistory()
        val first = SplitEditorView(context).also { it.history = history }
        var shown = ""
        first.onVisibleEdit = { _, next -> shown = next }
        first.show("Hallo")
        first.setSelection(5)
        first.text!!.insert(5, " Welt")
        assertEquals("Hallo Welt", shown)
        // Pen, then Text again: a new view of the same note.
        val second = SplitEditorView(context).also { it.history = history }
        second.onVisibleEdit = { _, next -> shown = next }
        second.show("Hallo Welt")
        ctrlZ(second)
        assertEquals("Hallo", second.text.toString())
    }

    @Test
    fun anAppSideChangeInTheSplitIsOneUndoStep() {
        val view = SplitEditorView(context)
        view.show("eins")
        view.show("zwei")
        ctrlZ(view)
        assertEquals("eins", view.text.toString())
    }
}
