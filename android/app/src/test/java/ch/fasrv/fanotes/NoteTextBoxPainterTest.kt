package ch.fasrv.fanotes

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Typeface
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.FollowedLink
import ch.fasrv.fanotes.desk.NoteTextField
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.roundToInt

/** What a tap on a box at rest finds, and that a box has one height at rest and open. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = android.app.Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NoteTextBoxPainterTest {
    private val painter = NoteTextBoxPainter()

    private fun box(text: String) = NoteTextField(id = "a", page = 1, x = 0.0, y = 0.0, width = 0.5, text = text, fontSize = 16)

    private fun lay(text: String, width: Float = 600f) = painter.layout(box(text), width, 32f, 0f, Typeface.DEFAULT, 40f).also {
        painter.draw(Canvas(Bitmap.createBitmap(700, 1600, Bitmap.Config.ARGB_8888)), it, box(text), 0f, 0f, 2f, "", 32f)
    }

    @Test
    fun tasksAreTickedByTheirLine() {
        val layout = lay("Kopf\n- [ ] eins\n- [x] zwei")
        val tasks = layout.hits.filter { it.taskLine > 0 }.sortedBy { it.rect.top }
        assertEquals(listOf(2, 3), tasks.map { it.taskLine })
        for (task in tasks) assertEquals(task.taskLine, painter.hitAt(layout, task.rect.centerX(), task.rect.centerY())!!.taskLine)
    }

    @Test
    fun linksToTheWebAndToNotesOpenAlsoWithoutMarkdownAround() {
        val links = lay("[FaNotes](https://fanotes.fasrv.ch/) und https://example.org/a. und [[Notiz]]").hits.mapNotNull { it.link }
        assertTrue("$links", FollowedLink("https://fanotes.fasrv.ch/", true) in links)
        assertTrue("$links", FollowedLink("https://example.org/a", true) in links)
        assertTrue("$links", links.any { !it.web && it.target.startsWith("Notiz") })
        assertEquals(3, links.size)
    }

    @Test
    fun aBlockThatFoldsIsFoundByItsHeader() {
        val text = "vor\n\n<details>\n<summary>Titel</summary>\n\nInhalt\n\n</details>"
        assertEquals(listOf(text.indexOf("<details>")), lay(text).hits.filter { it.foldAt >= 0 }.map { it.foldAt })
    }

    @Test
    fun aTapOnADrawnTableFindsItsCell() {
        val layout = lay("oben\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nunten")
        val table = (layout.text.text as android.text.Spanned).getSpans(0, layout.text.text.length, TableBlockSpan::class.java).single().geometry!!
        val rect = table.cellRect(1, 1)!!
        assertEquals(NoteTextBoxPainter.Cell(0, 1, 1), layout.cellAt(rect.centerX() + layout.padX, rect.centerY() + layout.padY))
        assertNull(layout.cellAt(rect.centerX(), 2f))
    }

    @Test
    fun aBoxIsAsTallAtRestAsOpen() {
        val texts = listOf(
            "eins",
            "# Titel\nEin Satz mit **fett** und \$x^2\$.\n\n| Kopf | Wert |\n| --- | --- |\n| eins | 1 |\n\n- [ ] offen\n- Punkt\n\nEnde",
            "Ein langer Satz, der in einem schmalen Kasten mehrmals umbricht und viel Platz braucht.\n\n\n1. eins\n2. zwei\n\n> Zitat\n\nEnde",
        )
        for (text in texts) {
            val rest = lay(text)
            val editor = SplitEditorView(androidx.test.core.app.ApplicationProvider.getApplicationContext(), embedded = true)
            editor.typeface = Typeface.DEFAULT
            editor.includeFontPadding = false
            editor.minHeight = 0
            editor.minimumHeight = 0
            editor.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, 32f)
            val gap = NoteTextBoxPainter.lineGapPx(editor.paint, 32f)
            editor.setLineSpacing(gap, 1f)
            editor.setPadding(NoteTextBoxPainter.padXPx(32f), NoteTextBoxPainter.padYPx(32f), NoteTextBoxPainter.padXPx(32f), NoteTextBoxPainter.padYPx(32f) + gap.roundToInt())
            editor.show(text)
            editor.setSelection(text.length)
            editor.measure(
                android.view.View.MeasureSpec.makeMeasureSpec(600, android.view.View.MeasureSpec.EXACTLY),
                android.view.View.MeasureSpec.makeMeasureSpec(0, android.view.View.MeasureSpec.UNSPECIFIED),
            )
            assertEquals(text, rest.height, editor.measuredHeight.toFloat(), 2f)
            // Every line stands where it stands at rest, not only the bottom edge.
            for (line in 0 until editor.layout.lineCount) assertEquals("$text: line $line", rest.text.getLineTop(line).toFloat(), editor.layout.getLineTop(line).toFloat(), 2f)
        }
    }

    @Test
    fun aFormulaIsDrawnNotItsSource() {
        val text = lay("Wert \$x^2\$ hier").text.text as android.text.Spanned
        assertNotNull(text.getSpans(0, text.length, PaperInlineMathSpan::class.java).singleOrNull())
    }
}
