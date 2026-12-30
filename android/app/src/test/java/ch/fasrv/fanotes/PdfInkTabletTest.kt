package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteLinkPoint
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.study.StudyImage
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The tablet's own model on a text note beside an inked PDF: a box, a link and a picture stay, and go when they are removed. Made-up data. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class PdfInkTabletTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private lateinit var model: FaNotesViewModel

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 30_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idle()
            if (runCatching(until).getOrDefault(false)) return
            Thread.sleep(10)
        }
        assertTrue("timed out: $what; open=${model.open.value?.path} phase=${model.savePhase.value} message=${model.message.value}", until())
    }

    private fun file(path: String) = File(graph.defaultRoot, path).also { it.parentFile?.mkdirs() }

    /** Opens the note [path], also when the conversion gave it an archive of its name. */
    private fun show(path: String) {
        val stem = path.substringBeforeLast('.')
        model.openPath(path)
        settle("open $path") { model.open.value?.path?.substringBeforeLast('.')?.removeSuffix(" (2)") == stem && model.openJob?.isCompleted == true }
    }

    private fun reopen(path: String) {
        model.saveInBackground()
        settle("saved") { !model.unsaved.value && model.savePhase.value == "saved" }
        show("Offen.md")
        show(path)
    }

    private fun shown() = Triple(
        model.noteTextFields.value.map { it.id to it.x }, model.noteLinks.value.map { it.style.toString() },
        model.studyAnnotations.value.filterIsInstance<StudyImage>().map { it.id to it.x },
    )

    private fun pdfInk(layout: Boolean): ByteArray {
        val now = "2026-12-28T08:00:00.000Z"
        val pin = if (layout) ""","pdfLayout":{"column":760,"top":20,"gap":14,"border":1}""" else ""
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson("""{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now"$pin,"strokes":[{"id":"p1","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}]}""")
        return serializeFamd("<!-- fanotes-ink:ink-p -->\n", payload).encodeToByteArray()
    }

    @Test
    fun aBoxALinkAndAPictureStayAndGoWhenTheyAreRemoved() {
        graph.fanoteBusyWaitMs = 0
        graph.fanoteQuietMs = 0
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        file("Offen.md").writeText("# Offen\n")
        // Converted before: a note that is open holds a run up, and the next run would only go on with that one.
        kotlinx.coroutines.runBlocking { graph.runFanoteRollout() }
        model = FaNotesViewModel(app)
        settle("start") { model.startupFinished && model.openJob?.isCompleted != false }
        for (layout in listOf(true, false)) {
            val folder = "Blatt$layout"
            val before = pdfInk(layout)
            file("$folder/X.md").writeText("# Text\n")
            file("$folder/X.pdf").writeText("%PDF-1.4\n%%EOF\n")
            file("$folder/X.famd").writeBytes(before)
            fun copies() = file(folder).listFiles()!!.filter { it.name.startsWith("X (Konflikt ") }

            // One thing for each opening: every one of them is the only change of its save.
            show("$folder/X.md")
            model.storePlacedTextField(NoteTextField(id = "box-1", page = 1, x = 0.1, y = 0.4, width = 0.3, text = "Kern", fontSize = 16))
            reopen("$folder/X.md")
            assertEquals("a box, layout $layout", listOf("box-1" to 0.1), shown().first)
            model.placeNoteLink(1, 0.2, 0.2, "text")
            settle("the link") { model.noteLinks.value.size == 1 }
            reopen("$folder/X.md")
            model.commitStudy(model.studyAnnotations.value, model.studyAnnotations.value + StudyImage("pic-1", 1, 0.1, 0.1, 0.2, 1.0, 1.0, false, "data:image/png;base64,iVBORw0KGgo="))
            reopen("$folder/X.md")
            model.moveNoteTextField("box-1", NoteLinkPoint(1, 0.5, 0.4), null)
            model.commitStudy(model.studyAnnotations.value, model.studyAnnotations.value.map { if (it is StudyImage) it.copy(x = 0.6) else it })
            reopen("$folder/X.md")
            val all = Triple(listOf("box-1" to 0.5), listOf("text"), listOf("pic-1" to 0.6))
            assertEquals("layout $layout", all, shown())
            assertArrayEquals("what the PDF had, once", before, copies().single().readBytes())

            // The conversion: a file that says it was made on the PDF waits, the other one is the note's by now.
            show("Offen.md")
            settle("the note was left") { "$folder/X.md" !in graph.openNotes && "$folder/X.md" !in graph.busy }
            graph.fanoteRolloutStatus.value = null
            kotlinx.coroutines.runBlocking { graph.runFanoteRollout() }
            show("$folder/X.md")
            assertEquals("layout $layout, ${graph.fanoteRolloutStatus.value}", if (layout) "$folder/X.md" else "$folder/X.fanote", model.open.value?.path)
            assertEquals("converted, layout $layout", all, shown())

            model.removeNoteTextField("box-1")
            model.removePlacedNoteLink(model.noteLinks.value.single().id)
            model.commitStudy(model.studyAnnotations.value, emptyList())
            reopen("$folder/X.md")
            assertEquals("removed, layout $layout", Triple(emptyList<Any>(), emptyList<Any>(), emptyList<Any>()), shown())
            assertEquals("still one copy", 1, copies().size)
        }
    }

    /** The first change is the removal of what lay in the PDF's file: it is gone from the note, and the copy still has it. */
    @Test
    fun aBoxOfThePdfsFileCanBeMovedAndRemovedInTheNote() {
        file("Offen.md").writeText("# Offen\n")
        model = FaNotesViewModel(app)
        settle("start") { model.startupFinished && model.openJob?.isCompleted != false }
        for (remove in listOf(true, false)) {
            val folder = "Weg$remove"
            val payload = ch.fasrv.fanotes.famd.parseFamd(pdfInk(true).decodeToString()).payload!!
            payload.put("textFields", parseJson("""[{"id":"box-1","page":1,"x":0.1,"y":0.4,"width":0.3,"text":"Kern","fontSize":16}]"""))
            val before = serializeFamd("<!-- fanotes-ink:ink-p -->\n", payload).encodeToByteArray()
            file("$folder/X.md").writeText("# Text\n")
            file("$folder/X.pdf").writeText("%PDF-1.4\n%%EOF\n")
            file("$folder/X.famd").writeBytes(before)
            show("$folder/X.md")
            assertEquals(listOf("box-1" to 0.1), shown().first)
            if (remove) model.removeNoteTextField("box-1") else model.moveNoteTextField("box-1", NoteLinkPoint(1, 0.5, 0.4), null)
            reopen("$folder/X.md")
            assertEquals(if (remove) emptyList<Any>() else listOf("box-1" to 0.5), shown().first)
            assertArrayEquals(before, file(folder).listFiles()!!.single { it.name.startsWith("X (Konflikt ") }.readBytes())
        }
    }
}
