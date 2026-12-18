package ch.fasrv.fanotes

import android.widget.EditText
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.htmlTagCompletion
import ch.fasrv.fanotes.ink.InkTool
import ch.fasrv.fanotes.ink.StrokeStyle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** An accepted HTML tag from the completion list reaches the model like typed text; it must not stay editor-only. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = android.app.Application::class)
class HtmlTagInsertForwardsTest {
    private val context get() = ApplicationProvider.getApplicationContext<android.app.Application>()

    private fun acceptTag(owner: Any, field: String, editor: EditText) {
        val tags = owner.javaClass.getDeclaredField(field).apply { isAccessible = true }.get(owner) as HtmlTagAssist
        val completion = htmlTagCompletion(editor.text.toString(), editor.selectionEnd)!!
        tags.javaClass.getDeclaredField("completion").apply { isAccessible = true }.set(tags, completion)
        tags.javaClass.getDeclaredMethod("accept").apply { isAccessible = true }.invoke(tags)
    }

    @Test
    fun splitForwardsAnAcceptedTag() {
        val view = SplitEditorView(context)
        var model = ""
        view.onVisibleEdit = { _, next -> model = next }
        view.show("<")
        view.setSelection(1)
        acceptTag(view, "tags", view)
        assertTrue(view.text.toString().length > 1)
        assertEquals(view.text.toString(), model)
        // A later show() with the model text keeps the tag.
        view.show(model)
        assertEquals(model, view.text.toString())
    }

    @Test
    fun pageForwardsAnAcceptedTag() {
        val page = NotePageView(context)
        var model = ""
        page.onVisibleMarkdown = { _, next -> model = next }
        page.apply("N.md", "<", InkTool.PEN, StrokeStyle(), "dots", false, true, "", false, false, false, false)
        val editor = page.javaClass.getDeclaredField("editor").apply { isAccessible = true }.get(page) as EditText
        editor.setSelection(1)
        acceptTag(page, "tags", editor)
        assertTrue(editor.text.toString().length > 1)
        assertEquals(editor.text.toString(), model)
    }
}
