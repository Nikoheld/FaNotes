package ch.fasrv.fanotes

import android.view.KeyEvent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** #1923: Shift+Enter in a table cell after a backward Shift+Arrow selection must not crash. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = android.app.Application::class)
class TableCellShiftEnterTest {
    private val context get() = ApplicationProvider.getApplicationContext<android.app.Application>()

    private fun openCell(host: SplitEditorHost, row: Int, column: Int): CellEditText {
        // A tap opens a cell through the drawn grid geometry, which needs a real layout; open it directly instead.
        val open = TableCellEditor::class.java.getDeclaredMethod(
            "open",
            Int::class.javaPrimitiveType,
            Int::class.javaPrimitiveType,
            Int::class.javaPrimitiveType,
            Boolean::class.javaPrimitiveType,
        )
        open.isAccessible = true
        open.invoke(host.tables, 1, row, column, false)
        assertTrue(host.tables.active)
        return (0 until host.childCount).map { host.getChildAt(it) }.filterIsInstance<CellEditText>().single()
    }

    private fun shiftEnter(cell: CellEditText) {
        val meta = KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
        cell.dispatchKeyEvent(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER, 0, meta))
        cell.dispatchKeyEvent(KeyEvent(0, 0, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER, 0, meta))
    }

    @Test
    fun shiftEnterReplacesABackwardSelectionWithABreak() {
        val host = SplitEditorHost(context)
        host.editor.show("| Kopf | B |\n| --- | --- |\n| abcdef | x |\n")
        val cell = openCell(host, 1, 0)
        assertEquals("abcdef", cell.text.toString())
        // Shift+Left from the end: the anchor (start) stays at 5, the caret (end) moves to 1.
        cell.setSelection(5, 1)
        assertTrue(cell.selectionStart > cell.selectionEnd)
        shiftEnter(cell)
        assertEquals("a<br>f", cell.text.toString())
        assertTrue(host.editor.text.toString().contains("| a<br>f |"))
    }

    @Test
    fun shiftEnterAtACaretInsertsABreak() {
        val host = SplitEditorHost(context)
        host.editor.show("| Kopf | B |\n| --- | --- |\n| abcdef | x |\n")
        val cell = openCell(host, 1, 0)
        cell.setSelection(3)
        shiftEnter(cell)
        assertEquals("abc<br>def", cell.text.toString())
    }
}
