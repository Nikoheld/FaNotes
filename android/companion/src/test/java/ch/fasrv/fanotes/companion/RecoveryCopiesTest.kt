package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.parseNoteTextFieldTombstones
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeFalse
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A save that fails keeps the work in a recovery copy of its own for each reading of the note. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class RecoveryCopiesTest {
    private val fixture = ReaderFixture()
    private val box = NoteTextField("tf-eins", 1, 0.2, 0.1, 0.4, "Alt", 16)
    private val gone = NoteTextField("tf-weg", 1, 0.2, 0.5, 0.4, "Weg", 16)

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun settle(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(5) }
        assertTrue("timed out: $what", done())
    }

    @Before fun language() = AppLanguage.install(fixture.app)

    @After fun writable() { fixture.vault.setWritable(true) }

    private fun open(boxes: List<NoteTextField> = emptyList()): NoteEditorController {
        fixture.writeInkNote("A", "# A\n", SectionFixtures.base(), boxes)
        return fixture.open(fixture.model(), "A.md")
    }

    private fun draw(editor: NoteEditorController, y: Double) {
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..2) session.addSample(StrokePoint(0.3 + i * 0.01, y, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#202333"), "2026-12-24T12:00:00.000Z")
        editor.inkChanged()
    }

    private fun save(editor: NoteEditorController) = runBlocking { editor.save() }

    private fun fullDisk(editor: NoteEditorController) { editor.beforeSave = { throw IOException("synthetic: no space") } }

    private fun copies(): List<File> = File(fixture.app.filesDir, "note-recovery").listFiles().orEmpty().sortedBy { it.name }

    private fun read(copy: File) = parseJson(copy.readText()) as JsonValue.Obj
    private fun strokes(copy: File) = read(copy).obj("ink")!!.array("strokes")!!.items.size
    private fun boxes(copy: File) = parseNoteTextFields(read(copy).obj("payload")!!.array("textFields"))

    @Test
    fun everyReadingThatFailsKeepsACopyOfItsOwn() {
        val editor = open()
        fullDisk(editor)
        draw(editor, 0.2)
        assertFalse(save(editor))
        val first = copies().single()
        val firstBytes = first.readBytes()

        // Read again: what is in memory now is another state of the note.
        editor.load()
        settle("read again") { !editor.loading }
        draw(editor, 0.3)
        assertFalse(save(editor))
        assertEquals(2, copies().size)

        // And another time the app is open.
        val later = fixture.open(fixture.model(), "A.md")
        fullDisk(later)
        draw(later, 0.4)
        assertFalse(save(later))
        assertEquals(3, copies().size)
        assertArrayEquals(firstBytes, first.readBytes())
    }

    @Test
    fun aGoodSaveDropsItsOwnCopyAndNoOther() {
        val editor = open()
        val old = graph().noteRecovery.fileFor("A.md").apply { parentFile!!.mkdirs(); writeText("""{"format":"old"}""") }
        fullDisk(editor)
        draw(editor, 0.2)
        assertFalse(save(editor))
        editor.load()
        settle("read again") { !editor.loading }
        val before = copies().associateWith { it.readText() }
        assertEquals(2, before.size)

        fullDisk(editor)
        draw(editor, 0.3)
        assertFalse(save(editor))
        assertEquals(3, copies().size)
        editor.beforeSave = {}
        assertTrue(save(editor))
        assertEquals("the old one-file copy and the earlier reading's stay", before, copies().associateWith { it.readText() })
        assertTrue(old.isFile)
    }

    @Test
    fun aCopyIsWrittenOnceAHalfMinuteAndWhenTheNoteIsLeft() {
        val editor = open()
        fullDisk(editor)
        draw(editor, 0.2)
        assertFalse(save(editor))
        val copy = copies().single()
        assertEquals(1, strokes(copy))
        draw(editor, 0.3)
        assertFalse(save(editor))
        assertEquals("not rewritten within 30 seconds", 1, strokes(copy))

        assertFalse(runBlocking { editor.close() })
        assertEquals(listOf(copy), copies())
        assertEquals(2, strokes(copy))

        // The app goes to the background, where it may be killed.
        draw(editor, 0.4)
        editor.flush()
        settle("kept at once") { strokes(copy) == 3 }
        assertEquals(listOf(copy), copies())
    }

    /** Leaving while a save that will fail is still running: the strokes drawn meanwhile are kept too. */
    @Test
    fun leavingBehindARunningSaveStillKeepsTheLastStroke() {
        val editor = open()
        val writing = CountDownLatch(1)
        val go = CountDownLatch(1)
        editor.beforeSave = { writing.countDown(); go.await(30, TimeUnit.SECONDS); throw IOException("synthetic: no space") }
        draw(editor, 0.2)
        val running = MainScope().launch { editor.save() }
        settle("the save writes") { writing.count == 0L }
        draw(editor, 0.3)
        editor.flush()
        repeat(20) { idle(); Thread.sleep(5) }
        go.countDown()
        settle("kept both") { running.isCompleted && copies().size == 1 && strokes(copies().single()) == 2 }
    }

    @Test
    fun aCopyHoldsTheTextBoxesAsTheyAreNow() {
        val editor = open(listOf(box, gone))
        fullDisk(editor)
        editor.setTextFieldText("tf-eins", "Neu")
        editor.deleteTextField("tf-weg")
        draw(editor, 0.2)
        assertFalse(save(editor))
        val copy = copies().single()
        assertEquals(listOf("tf-eins" to "Neu"), boxes(copy).map { it.id to it.text })
        assertEquals(listOf("tf-weg"), parseNoteTextFieldTombstones(read(copy).obj("payload")!!.array("textFieldTombstones")).map { it.id })
        assertEquals(1, strokes(copy))
    }

    @Test
    fun aCopyOfAPdfNoteHoldsItsFrameMarker() {
        fixture.writeBytes("Skript.pdf", ByteArray(1024) { (it * 7 % 251).toByte() })
        val editor = fixture.open(fixture.model(), "Skript.pdf")
        editor.preparePdf(listOf(PdfRenderedPage(842.0, 595.0, 90), PdfRenderedPage(595.0, 842.0)), sidePagesExist = false)!!
        fullDisk(editor)
        draw(editor, 0.2)
        assertFalse(save(editor))
        assertEquals(2.0, read(copies().single()).obj("payload")!!.double("pdfFrame")!!, 0.0)
    }

    @Test
    fun runningOutOfMemoryKeepsACopy() {
        val editor = open()
        editor.beforeSave = { throw OutOfMemoryError("synthetic") }
        draw(editor, 0.2)
        assertFalse(save(editor))
        assertEquals(t(R.string.too_large_for_memory), editor.error)
        assertEquals(1, strokes(copies().single()))
    }

    @Test
    fun aVaultThatRefusesTheWriteKeepsACopy() {
        val editor = open()
        fixture.vault.setWritable(false)
        assumeFalse("this user may write anywhere", File(fixture.vault, "probe").let { runCatching { it.createNewFile() }.getOrDefault(false) })
        draw(editor, 0.2)
        assertFalse(save(editor))
        assertTrue(editor.error!!.isNotBlank())
        assertEquals(1, strokes(copies().single()))
    }

    @Test
    fun aPayloadThatCannotBeWrittenNeverCostsTheInk() {
        val editor = open(listOf(box))
        var deep: JsonValue = jsonString("unten")
        repeat(200) { deep = JsonValue.Arr(mutableListOf(deep)) }
        editor.note!!.payload.put("synthetic", deep)
        fullDisk(editor)
        draw(editor, 0.2)
        assertFalse(save(editor))
        val copy = copies().single()
        assertEquals(1, strokes(copy))
        assertEquals(listOf("tf-eins"), boxes(copy).map { it.id })
    }

    @Test
    fun aConflictCopyInTheVaultTakesThePlaceOfTheOwnCopy() {
        val editor = open(listOf(box))
        fullDisk(editor)
        draw(editor, 0.2)
        assertFalse(save(editor))
        editor.load()
        settle("read again") { !editor.loading }
        val earlier = copies().single()
        fullDisk(editor)
        editor.setTextFieldText("tf-eins", "Neu")
        draw(editor, 0.3)
        assertFalse(save(editor))
        assertEquals(2, copies().size)

        // Another device writes the note meanwhile.
        fixture.writeInkNote("A", "# A\n", SectionFixtures.base(listOf(SectionFixtures.stroke(0.9))), listOf(box))
        editor.beforeSave = {}
        assertFalse(save(editor))
        settle("read again") { !editor.loading }
        assertEquals(listOf(earlier), copies())
        val conflict = fixture.vault.list()!!.single { "Konflikt" in it && it.endsWith(".md") }
        val stored = graph().store.readNote(conflict)
        assertEquals(1, stored.document.strokes.size)
        assertEquals("Neu", parseNoteTextFields(stored.payload.array("textFields")).single().text)
    }

    @Test
    fun aNoteRenamedWhileOpenKeepsTheWork() {
        val editor = open()
        fullDisk(editor)
        draw(editor, 0.2)
        assertFalse(save(editor))
        val copy = copies().single()
        val bytes = copy.readBytes()
        graph().store.rename("A.md", "B")
        assertArrayEquals("the copy is not part of the vault: a rename leaves it", bytes, copy.readBytes())

        editor.beforeSave = {}
        assertFalse(save(editor))
        settle("read again") { !editor.loading }
        val conflict = fixture.vault.list()!!.single { "Konflikt" in it && it.endsWith(".md") }
        assertEquals(1, graph().store.readNote(conflict).document.strokes.size)
        assertEquals(emptyList<File>(), copies())
    }

    @Test
    fun aPdfNoteDeletedWhileOpenKeepsItsCopy() {
        fixture.writeBytes("Skript.pdf", ByteArray(1024) { (it * 3 % 251).toByte() })
        val editor = fixture.open(fixture.model(), "Skript.pdf")
        editor.preparePdf(List(2) { PdfRenderedPage(595.0, 842.0) }, false)!!
        draw(editor, 0.2)
        assertTrue(save(editor))
        draw(editor, 0.3)
        graph().store.trashEntry("Skript.pdf", "00000000-0000-4000-8000-000000000002", "2026-12-01T10:00:00.000Z")
        // Without its PDF there is no conflict copy either.
        assertFalse(save(editor))
        assertEquals(2, strokes(copies().single()))
    }

    /** The same vault and app storage as the editor's own graph. */
    private fun graph() = CompanionGraph(fixture.app)
}
