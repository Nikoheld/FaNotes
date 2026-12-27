package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.desk.writeNoteTextFieldsAndTombstones
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.newPdfFanote
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import kotlin.system.measureTimeMillis
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A recovery copy says which note it was, so that opening it from the list never puts the handwriting on the PDF of
 * another note that has the old name by then. The PDF's hash follows the copy in the background. Made-up data only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class RecoveryMarkTest {
    private var fixture = ReaderFixture()
    private var model = fixture.model()
    private val graph get() = model.graph
    private val held = ArrayList<CountDownLatch>()

    private val created = "2026-12-10T08:00:00.000Z"
    private val otherDate = "2026-12-01T08:00:00.000Z"
    private val box = NoteTextField("tf-eins", 1, 0.2, 0.1, 0.4, "Kasten", 16)

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun settle(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 30_000) { idle(); Thread.sleep(5) }
        idle()
        assertTrue("timed out: $what", done())
    }

    @Before fun language() { AppLanguage.install(fixture.app); AppLanguage.choose("en") }

    @After fun letGo() = held.forEach { it.countDown() }

    private fun pdf(mark: String, size: Int = 0): ByteArray {
        val head = "%PDF-1.7\n% $mark\n1 0 obj<<>>endobj\n".toByteArray()
        val tail = "\ntrailer<<>>\n%%EOF\n".toByteArray()
        val fill = ByteArray((size - head.size - tail.size).coerceAtLeast(0)) { ('a'.code + it % 23).toByte() }
        return head + fill + tail
    }

    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun pdfNote(path: String, content: ByteArray, at: String = created) =
        fixture.writeBytes(path, newPdfFanote("Zelle", content, FanoteGenerator("Kanti+", "1.0", "android"), at))

    private fun draw(editor: NoteEditorController, y: Double) {
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..3) session.addSample(StrokePoint(0.2 + i * 0.02, y, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#202333"), "2026-12-24T12:00:00.000Z")
        editor.inkChanged()
    }

    private fun save(editor: NoteEditorController, urgent: Boolean = false) = runBlocking { editor.save(urgent) }

    private fun open(path: String): NoteEditorController = fixture.open(model, path).also { assertTrue("open: ${it.error}", it.session != null) }

    /** A text box the note has from the start: a PDF's pages are not drawn here, so none can be placed on them. */
    private fun giveBox(path: String) {
        val note = graph.store.readNote(path)
        graph.store.save(note, note.document, note.markdown, payloadPatch = { payload ->
            val written = writeNoteTextFieldsAndTombstones(payload, listOf(box), emptyList())
            payload.put("textFields", written.fields["textFields"])
        })
    }

    private fun fullDisk(editor: NoteEditorController) { editor.beforeSave = { throw IOException("synthetic: no space") } }

    private fun hold(editor: NoteEditorController): CountDownLatch {
        val latch = CountDownLatch(1).also { held += it }
        editor.beforePdfHash = { latch.await() }
        return latch
    }

    /** Opening a loose PDF reads its hash in the background, sooner or later: here it is as if that was still to come. */
    private fun hashStillToCome(editor: NoteEditorController) {
        val opened = editor.note!!.pdf!!
        settle("hash of the opening") { opened.hash != null }
        opened.javaClass.getDeclaredField("hash").apply { isAccessible = true }.set(opened, null)
    }

    private fun hashed(editor: NoteEditorController) = runBlocking { withTimeout(30_000) { editor.pdfHashJob?.join() } }

    private fun copies(): List<File> = File(fixture.app.filesDir, "note-recovery").listFiles().orEmpty().sortedBy { it.name }

    private fun fields(copy: File) = parseJson(copy.readText()) as JsonValue.Obj
    private fun noted(copy: File) = fields(copy).string("noteCreated")
    private fun hash(copy: File) = fields(copy).string("pdfSha256")?.trim()

    /** The app is killed and started again. */
    private fun restart() {
        fixture = ReaderFixture(fixture.app)
        model = fixture.model()
        runBlocking { graph.fanoteWorkspace.recover(); graph.packFanotes() }
    }

    private class Restored(val path: String, val page: String, val strokes: Int, val boxes: List<String>, val incomplete: Boolean, val text: String)

    /** Opens the one copy from the list and reads the note it made. */
    private fun restore(): Restored {
        val list = model.recovery
        list.refresh()
        settle("list") { list.loaded && list.items.isNotEmpty() }
        val before = notes()
        list.open(list.items.single())
        settle("restored") { list.opening == null }
        val made = (notes() - before).single()
        val note = graph.store.readNote(made)
        val page = if (!made.endsWith(".fanote")) File(fixture.vault, made).takeIf { made.endsWith(".pdf") }?.readText() else
            openFanote(File(fixture.vault, made).readBytes()).use { if ("document.pdf" in it.names) it.read("document.pdf").decodeToString() else null }
        return Restored(
            made, page?.let { Regex("% ([A-Z-]+)").find(it)?.groupValues?.get(1) } ?: "NONE", note.document.strokes.size,
            parseNoteTextFields(note.payload.array("textFields")).map { it.text }, list.problem != null, note.markdown,
        )
    }

    private fun notes(): Set<String> = fixture.vault.walkTopDown().onEnter { it.name != ".fanotes" }
        .filter { it.isFile && (it.extension == "fanote" || it.extension == "md" || it.extension == "pdf") }
        .map { it.relativeTo(fixture.vault).path }.toSet()

    /** The note goes to [to] and another one, a PDF of its own made at another time, takes its name. */
    private fun replace(path: String, to: String = "Weg") {
        runBlocking {
            graph.store.rename(path, to)
            pdfNote("Alt.fanote", pdf("OTHER"), otherDate)
            graph.store.rename("Alt.fanote", path.substringBeforeLast('.'))
        }
    }

    /** A PDF note with a box and a saved stroke, then a stroke that a full disk keeps in the recovery copy. */
    private fun failedOnPdf(path: String = "Zelle.fanote", held: Boolean = false): NoteEditorController {
        pdfNote(path, pdf("OWN"))
        giveBox(path)
        val editor = open(path)
        draw(editor, 0.2)
        assertTrue("${editor.error}", save(editor))
        if (held) hold(editor)
        fullDisk(editor)
        draw(editor, 0.4)
        assertFalse(save(editor))
        return editor
    }

    @Test
    fun theCopyNamesItsNoteAndTheHashFollowsWithoutChangingSizeOrTime() {
        pdfNote("Zelle.fanote", pdf("OWN"))
        val editor = open("Zelle.fanote")
        val latch = hold(editor)
        fullDisk(editor)
        draw(editor, 0.2)
        assertFalse(save(editor))
        val copy = copies().single()
        assertEquals(created, noted(copy))
        assertEquals("", hash(copy))
        assertTrue(copy.setLastModified(1_798_000_000_000L))
        val size = copy.length()
        latch.countDown()
        hashed(editor)
        assertEquals(sha(pdf("OWN")), hash(copy))
        assertEquals(size, copy.length())
        assertEquals(1_798_000_000_000L, copy.lastModified())
    }

    @Test
    fun aLooseScanIsNamedByItsHashAndFoundAfterARename() {
        fixture.writeBytes("Scan.pdf", pdf("OWN"))
        val editor = open("Scan.pdf")
        draw(editor, 0.2)
        assertTrue("${editor.error}", save(editor))
        val path = editor.path
        fullDisk(editor)
        draw(editor, 0.4)
        assertFalse(save(editor))
        hashed(editor)
        assertEquals(sha(pdf("OWN")), hash(copies().single()))
        runBlocking {
            graph.store.rename(path, "Weg")
            pdfNote("Alt.fanote", pdf("OTHER"), otherDate)
            graph.store.rename("Alt.fanote", "Scan")
        }
        restart()
        val restored = restore()
        assertEquals("OWN", restored.page)
        assertEquals(2, restored.strokes)
        assertFalse(restored.incomplete)
    }

    @Test
    fun aRenamedNoteIsFoundAndItsPdfUsedNotTheOneThatHasItsName() {
        val editor = failedOnPdf()
        hashed(editor)
        replace("Zelle.fanote")
        restart()
        val restored = restore()
        assertEquals("OWN", restored.page)
        assertEquals(2, restored.strokes)
        assertEquals(listOf("Kasten"), restored.boxes)
        assertFalse(restored.incomplete)
    }

    @Test
    fun aDeletedNoteLeavesHandwritingAndBoxesWithoutAPdfAndSaysSo() {
        val editor = failedOnPdf()
        hashed(editor)
        replace("Zelle.fanote")
        assertTrue(File(fixture.vault, "Weg.fanote").delete())
        restart()
        val restored = restore()
        assertEquals("NONE", restored.page)
        assertEquals(2, restored.strokes)
        assertEquals(listOf("Kasten"), restored.boxes)
        assertTrue(restored.incomplete)
        assertEquals(t(R.string.recovery_missing_attachment, restored.path.substringBeforeLast('.')), model.recovery.problem!!.second)
    }

    @Test
    fun aKillBeforeTheHashIsInTheCopyStillFindsTheNoteByItsDate() {
        failedOnPdf(held = true)
        assertEquals("", hash(copies().single()))
        replace("Zelle.fanote")
        restart()
        val restored = restore()
        assertEquals("OWN", restored.page)
        assertFalse(restored.incomplete)
    }

    @Test
    fun theSameNoteWithAnEditedPdfIsAcceptedByItsDate() {
        val editor = failedOnPdf()
        hashed(editor)
        pdfNote("Zelle.fanote", pdf("EDITED"))
        restart()
        val restored = restore()
        assertEquals("EDITED", restored.page)
        assertFalse(restored.incomplete)
    }

    @Test
    fun aCopyOfAnOlderVersionIsStillOpened() {
        pdfNote("Zelle.fanote", pdf("OWN"))
        val editor = open("Zelle.fanote")
        draw(editor, 0.2)
        graph.noteRecovery.write("Zelle.fanote", "Kept\n", editor.document!!, "2026-12-24T12:00:00.000Z", target = graph.noteRecovery.newFile("Zelle.fanote"))
        assertEquals(null, noted(copies().single()))
        restart()
        val restored = restore()
        assertEquals("OWN", restored.page)
        assertEquals(1, restored.strokes)
    }

    @Test
    fun aMarkdownNoteComesBackWithInkTextAndBoxes() {
        fixture.writeBytes("Heft.fanote", newMarkdownFanote("Heft", "# Heft\n".toByteArray(), FanoteGenerator("Kanti+", "1.0", "android"), created))
        giveBox("Heft.fanote")
        val editor = open("Heft.fanote")
        fullDisk(editor)
        draw(editor, 0.2)
        editor.editText(editor.markdown + "\nUnsaved words\n")
        assertFalse(save(editor))
        assertEquals(created, noted(copies().single()))
        assertEquals(null, hash(copies().single()))
        assertEquals(null, editor.pdfHashJob)
        restart()
        val restored = restore()
        assertEquals(1, restored.strokes)
        assertEquals(listOf("Kasten"), restored.boxes)
        assertTrue("Unsaved words" in restored.text)
        assertFalse(restored.incomplete)
    }

    @Test
    fun theNextCopyOfTheReadingHasTheHashAtOnceAndANewReadingStartsWithout() {
        val editor = failedOnPdf()
        hashed(editor)
        val first = copies().single()
        // Anything that would hash again is held: the hash of the next copy can only come from the reading.
        hold(editor)
        draw(editor, 0.6)
        assertFalse(save(editor, urgent = true))
        assertEquals(sha(pdf("OWN")), hash(first))

        editor.beforeSave = {}
        editor.load()
        settle("read again") { !editor.loading }
        val latch = hold(editor)
        fullDisk(editor)
        draw(editor, 0.7)
        assertFalse(save(editor))
        val second = copies().single { it != first }
        assertEquals("", hash(second))
        latch.countDown()
        hashed(editor)
        assertEquals(sha(pdf("OWN")), hash(second))
    }

    @Test
    fun aCopyTheSaveHasDroppedIsNotBroughtBack() {
        val editor = failedOnPdf(held = true)
        val latch = held.last()
        assertEquals(1, copies().size)
        editor.beforeSave = {}
        assertTrue("${editor.error}", save(editor))
        assertEquals(emptyList<File>(), copies())
        latch.countDown()
        hashed(editor)
        assertEquals(emptyList<File>(), copies())
    }

    @Test
    fun aCopyTheUserDeletedIsNotBroughtBack() {
        val editor = failedOnPdf(held = true)
        val latch = held.last()
        // Another screen of the app, where the note is not open.
        restart()
        val list = model.recovery
        list.refresh()
        settle("list") { list.loaded && list.items.isNotEmpty() }
        list.ask(list.items.single())
        list.delete()
        settle("deleted") { copies().isEmpty() }
        latch.countDown()
        hashed(editor)
        assertEquals(emptyList<File>(), copies())
    }

    @Test
    fun neitherSaveNorPenNorCloseWaitsForTheHashOfALargeScan() {
        val large = pdf("OWN", 30_000_000)
        fixture.writeBytes("Scan.pdf", large)
        val editor = open("Scan.pdf")
        draw(editor, 0.2)
        assertTrue("${editor.error}", save(editor))

        // Held for as long as the test likes: all of this has to happen with the hash still to come.
        hashStillToCome(editor)
        val latch = hold(editor)
        fullDisk(editor)
        draw(editor, 0.4)
        val kept = measureTimeMillis { assertFalse(save(editor)) }
        val pen = measureTimeMillis { draw(editor, 0.5) }
        val again = measureTimeMillis { assertFalse(save(editor, urgent = true)) }
        val refusedClose = measureTimeMillis { assertFalse(runBlocking { editor.close() }) }
        val copy = copies().single()
        assertEquals("", hash(copy))
        val job = editor.pdfHashJob!!
        assertTrue(job.isActive)
        val hashing = measureTimeMillis { latch.countDown(); hashed(editor) }
        assertEquals(sha(large), hash(copy))
        assertNotEquals(true, job.isActive)

        hold(editor)
        editor.beforeSave = {}
        draw(editor, 0.6)
        val closed = measureTimeMillis { assertTrue(runBlocking { editor.close() }) }
        println("recovery mark, 30 MB PDF, ms: failed save with copy $kept, stroke $pen, next failed save $again, refused close $refusedClose, close $closed, hash in the background $hashing")
    }
}
