package ch.fasrv.fanotes

import android.app.Application
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NoteTextBoxHeightTest {
    private fun field(text: String, width: Double = 0.2) = NoteTextField(id = "tf-a", page = 1, x = 0.1, y = 0.1, width = width, text = text, fontSize = 16)

    @Test
    fun aWrappedLongLineIsMeasuredTallerThanOneLine() {
        // The old estimate counted one line per source line: a long line in a narrow box measured 16 * 1.35 + 12.
        val long = "Dies ist ein langer Satz, der in einem schmalen Kasten mehrmals umbricht und viel Platz braucht."
        val painter = NoteTextBoxPainter()
        val oneLineEstimate = 1 * 16 * 1.35 + 12.0
        val wrapped = noteTextBoxHeightPx(painter, field(long), 1000.0)
        assertTrue("wrapped $wrapped vs one-line $oneLineEstimate", wrapped > oneLineEstimate * 2)
    }

    @Test
    fun aWiderBoxWrapsLessAndEmptyTextKeepsTheMinimum() {
        val painter = NoteTextBoxPainter()
        val text = "Dies ist ein langer Satz, der in einem schmalen Kasten mehrmals umbricht."
        val narrow = noteTextBoxHeightPx(painter, field(text, 0.1), 1000.0)
        val wide = noteTextBoxHeightPx(NoteTextBoxPainter(), field(text, 0.8), 1000.0)
        assertTrue("narrow $narrow wide $wide", narrow > wide)
        assertEquals(38.0, noteTextBoxHeightPx(NoteTextBoxPainter(), field(""), 1000.0), 0.01)
    }
}
