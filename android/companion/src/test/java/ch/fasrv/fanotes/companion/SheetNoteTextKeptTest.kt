package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.newMarkdownFanote
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Writing in Kanti+ on a note with a worksheet: the lines above the sheet stay, so it stays under its ink on the tablet. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SheetNoteTextKeptTest {
    private val ink = "<!-- fanotes-ink:ink-1 -->"
    private val sheet = "<!-- fanotes-worksheet:ws-1 -->"
    private val app = ApplicationProvider.getApplicationContext<Application>()
    private val fixture by lazy { AppLanguage.install(app); ReaderFixture(app) }
    private fun file(path: String) = File(fixture.vault, path)

    private fun save(editor: NoteEditorController) {
        val done = CoroutineScope(Dispatchers.Default).async { editor.save() }
        val end = System.currentTimeMillis() + 20_000
        while (!done.isCompleted && System.currentTimeMillis() < end) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(5) }
        assertTrue("saved; ${editor.error}", done.isCompleted && done.getCompleted())
    }

    private fun stroke(editor: NoteEditorController, y: Double) {
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..2) session.addSample(StrokePoint(0.2 + i * 0.01, y, i * 9.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#202333"), "2026-12-22T00:00:00.000Z")
        editor.inkChanged()
    }

    private fun open(name: String, text: String, withInk: Boolean = true): NoteEditorController {
        if (withInk) fixture.writeInkNote(name, text, syntheticHandwriting()) else fixture.write("$name.md", text)
        return fixture.open(fixture.model(), "$name.md")
    }

    /** Two strokes, a save after each: the file is byte for byte what it was. */
    private fun keeps(name: String, text: String) {
        val editor = open(name, text)
        for (y in listOf(0.91, 0.93)) {
            stroke(editor, y)
            save(editor)
            assertEquals(text, file("$name.md").readText())
        }
        assertEquals(syntheticHandwriting().strokes.size + 2, fixture.open(fixture.model(), "$name.md").document!!.strokes.size)
    }

    @Test fun aSheetInsertedBelowTheInkMarkerKeepsItsLines() = keeps("Zuerst Tinte", "# T\n$ink\n\n$sheet\n")
    @Test fun theOldFormWithBlankLinesKeepsItsLines() = keeps("Alt", "# T\n\n$ink\n\n$sheet\n")
    @Test fun theMarkerBelowTheSheetKeepsItsLines() = keeps("Unten", "# T\n\n$sheet\n\n$ink\n")
    @Test fun anEmptyLastLineStays() = keeps("Leere Zeile", "# T\n$ink\n\n$sheet\n\n")
    @Test fun windowsLineEndingsStay() = keeps("Windows", "# T\r\n$ink\r\n\r\n$sheet\r\n\r\n")

    @Test
    fun theFirstInkAddsTheMarkerOnceAndTheNextSaveNothing() {
        val editor = open("Neu", "# T\n\n$sheet\n", withInk = false)
        stroke(editor, 0.2); save(editor)
        val first = file("Neu.md").readText()
        assertEquals("# T\n\n$sheet\n<!-- fanotes-ink:${editor.note!!.inkId} -->\n", first)
        stroke(editor, 0.3); save(editor)
        assertEquals(first, file("Neu.md").readText())
    }

    @Test
    fun aFanoteKeepsItsText() {
        for ((name, text) in listOf("Archiv" to "# T\n$ink\n\n$sheet\n", "Archiv leer" to "# T\n\n$ink\n\n$sheet\n\n")) {
            fixture.writeBytes("$name.fanote", newMarkdownFanote(name, text.toByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-12-01T08:00:00.000Z"))
            val model = fixture.model()
            model.graph.setFanoteEnabled(true)
            val editor = fixture.open(model, "$name.fanote")
            val read = editor.note!!.markdown
            assertEquals(text.removeSuffix("\n"), read)
            for (y in listOf(0.2, 0.3)) {
                stroke(editor, y); save(editor)
                assertEquals(read, model.graph.store.readNote("$name.fanote").markdown)
            }
        }
    }

    @Test
    fun editedTextKeepsTheMarkerOnItsLine() {
        val editor = open("Text", "# T\n$ink\n\n$sheet\n\n")
        editor.editText(editor.markdown.replace("# T", "# Titel")); save(editor)
        assertEquals("# Titel\n$ink\n\n$sheet\n\n", file("Text.md").readText())
        editor.editText(editor.markdown + "\nDanach"); save(editor)
        assertEquals("# Titel\n$ink\n\n$sheet\nDanach\n\n", file("Text.md").readText())
        // Another save of the same text changes nothing.
        stroke(editor, 0.95); save(editor)
        assertEquals("# Titel\n$ink\n\n$sheet\nDanach\n\n", file("Text.md").readText())
    }

    @Test
    fun textTypedOnTheMarkersLineIsNotHiddenWithIt() {
        val editor = open("Zeile", "# T\n$ink\n\n$sheet\n")
        editor.editText("# T\nHallo\n\n$sheet"); save(editor)
        assertEquals("# T\nHallo\n\n$sheet\n$ink\n", file("Zeile.md").readText())
    }
}
