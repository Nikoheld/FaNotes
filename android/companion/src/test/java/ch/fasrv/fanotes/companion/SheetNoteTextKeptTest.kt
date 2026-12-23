package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.vault.placeholderPreviewPdf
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

    /** An archive with its ink: with a marker and no ink the note counts as not arrived yet and nothing is saved. */
    private fun archive(name: String, text: String): ByteArray {
        val payload = JsonValue.Obj().also { it.put("ink", syntheticHandwriting().toJson()) }
        val now = "2026-12-01T08:00:00.000Z"
        return writeFanote(FanoteWriteInput(
            kind = "markdown", title = name, created = now, modified = now, generator = FanoteGenerator("FaNotes", "2026.12.3", "linux"),
            entries = mapOf("note.md" to text.toByteArray(), "note.famd" to serializeFamd(text, payload).toByteArray(), "preview.pdf" to placeholderPreviewPdf()),
            preview = FanotePreviewInput.Source("0".repeat(64)),
        )).bytes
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
            fixture.writeBytes("$name.fanote", archive(name, text))
            val model = fixture.model()
            model.graph.setFanoteEnabled(true)
            val editor = fixture.open(model, "$name.fanote")
            val read = editor.note!!.markdown
            assertEquals(text.removeSuffix("\n"), read)
            val strokes = editor.document!!.strokes.size
            for (y in listOf(0.2, 0.3)) {
                stroke(editor, y); save(editor)
                assertEquals(read, model.graph.store.readNote("$name.fanote").markdown)
            }
            assertEquals(strokes + 2, model.graph.store.readNote("$name.fanote").document.strokes.size)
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
