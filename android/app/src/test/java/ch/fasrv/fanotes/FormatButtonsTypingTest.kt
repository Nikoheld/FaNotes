package ch.fasrv.fanotes

import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkTool
import ch.fasrv.fanotes.ink.StrokeStyle
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** Heading and list buttons of the text bar, then typing on at once: the button selected the line, and the first key replaced it. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = android.app.Application::class)
class FormatButtonsTypingTest {
    private val page = NotePageView(ApplicationProvider.getApplicationContext<android.app.Application>())
    private var shown = ""
    private val editor get() = page.javaClass.getDeclaredField("editor").apply { isAccessible = true }.get(page) as EditText

    private fun open(text: String, from: Int, to: Int = from) {
        page.onVisibleMarkdown = { _, next -> shown = next }
        page.apply("N.md", text, InkTool.PEN, StrokeStyle(), "dots", false, true, "", false, false, false, false)
        editor.setSelection(from, to)
    }

    private fun find(root: View, description: String): View? {
        if (root.contentDescription?.toString() == description) return root
        if (root is ViewGroup) for (index in 0 until root.childCount) find(root.getChildAt(index), description)?.let { return it }
        return null
    }

    private fun press(button: String) { find(page, button)!!.performClick() }

    /** As the keyboard of the tablet does it. */
    private fun type(text: String) {
        val keyboard = editor.onCreateInputConnection(EditorInfo())!!
        for (letter in text) keyboard.commitText(letter.toString(), 1)
    }

    @Test
    fun typingGoesOnAfterTheButton() {
        for ((button, mark) in listOf("Überschrift 1" to "# ", "Überschrift 2" to "## ", "Liste" to "- ", "Aufgabe" to "- [ ] ", "Zitat" to "> ")) {
            open("Mathe", 5)
            press(button)
            type(" heute")
            assertEquals("${mark}Mathe heute", shown)
        }
    }

    @Test
    fun undoTakesBackTheTypingAndThenTheButton() {
        open("Mathe", 5)
        press("Liste")
        type("s")
        repeat(4) { if (shown != "Mathe") press("Rückgängig") }
        assertEquals("Mathe", shown)
        assertEquals("Mathe", editor.text.toString())
    }

    @Test
    fun theSameButtonTwiceGivesTheOldText() {
        open("Eins\nZwei\nDrei", 0, 14)
        press("Liste")
        assertEquals("- Eins\n- Zwei\n- Drei", shown)
        press("Liste")
        assertEquals("Eins\nZwei\nDrei", shown)
    }

    @Test
    fun aListInAListStaysOne() {
        open("- a\n  - b", 9)
        press("Aufgabe")
        type("c")
        assertEquals("- a\n  - [ ] bc", shown)
    }
}
