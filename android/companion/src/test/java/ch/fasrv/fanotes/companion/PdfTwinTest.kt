package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.PdfInkFrame
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.canonicalPdfInkSheet
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.vault.FamdSide
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.VaultNode
import ch.fasrv.fanotes.vault.famdOwner
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A loose PDF and a text note of one name in Kanti+ (FANOTE_FORMAT.md 11.3 and 11.6): a save on the PDF records no layout,
 * which would say the shared `.famd` is the PDF's, and an operation on one of the two leaves the other its handwriting.
 * Made-up data only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PdfTwinTest {
    private val apps = OpenedApps()
    @After fun letGo() = apps.release()

    private val fixture = ReaderFixture()
    private val model by lazy { apps.add(fixture.model()) }
    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    @Before fun app() {
        AppLanguage.install(fixture.app)
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(fixture.app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    private val pdfBytes = "%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n".toByteArray()
    private val upright = listOf(PdfRenderedPage(595.0, 842.0))
    private val turned = listOf(PdfRenderedPage(842.0, 595.0, 90))
    private val typedNote = "Unrelated made-up text\n"

    private fun file(path: String) = File(fixture.vault, path)
    private fun payload() = parseFamd(file("Blatt.famd").readText()).payload!!
    private fun layout() = payload().obj("ink")!!.obj("pdfLayout")
    private fun stored() = ch.fasrv.fanotes.famd.readFamdForEdit(file("Blatt.famd").readBytes(), "Blatt", null).document
    private fun owner() = famdOwner(DirectoryVault(fixture.vault.toPath()), "Blatt.pdf").owner

    /** A `.famd` with one stroke on the desktop's sheet, which says neither whose it is nor in which layout. */
    private fun strayHandwriting() {
        val (width, height) = canonicalPdfInkSheet(upright.map { it.height / it.width })
        val stroke = InkStroke(listOf(StrokePoint(0.2, 0.1, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.3, 0.1, 8.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, "#111111")
        val ink = newInkDocument("Blatt", "blank", "2026-12-11T08:00:00.000Z").copy(sourceWidth = width, sourceHeight = height, strokes = listOf(stroke))
        fixture.write("Blatt.famd", serializeFamd("", JsonValue.Obj().also { it.put("ink", ink.toJson()) }))
    }

    private fun drawAndSave(editor: NoteEditorController, y: Double) {
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..3) session.addSample(StrokePoint(0.2 + i * 0.02, y, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#cc0000"), "2026-12-28T12:00:00.000Z")
        editor.inkChanged()
        assertTrue("save: ${editor.error}", runBlocking { editor.save(urgent = true) })
        repeat(20) { idle(); Thread.sleep(10) }
    }

    private fun openPdf(pages: List<PdfRenderedPage> = upright): Pair<NoteEditorController, ch.fasrv.fanotes.ink.PdfInkEditSetup> {
        val editor = fixture.open(model, "Blatt.pdf")
        return editor to editor.preparePdf(pages, false)!!
    }

    @Test
    fun aSaveOnThePdfRecordsNoLayoutInAFileThatMayBeTheNotes() {
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        fixture.write("Blatt.md", typedNote)
        strayHandwriting()
        assertEquals(FamdSide.UNCLEAR, owner())
        val (editor, setup) = openPdf()
        drawAndSave(editor, 0.4)
        assertNull("ink.pdfLayout", layout())
        drawAndSave(editor, 0.5)
        assertNull("ink.pdfLayout after the second save", layout())
        assertEquals(3, stored().strokes.size)
        assertEquals("the answer stays", FamdSide.UNCLEAR, owner())
        assertEquals(typedNote, file("Blatt.md").readText())
        // The strokes are read back on the same page boxes without the record.
        val (again, reread) = openPdf()
        assertEquals(setup.pages, reread.pages)
        assertEquals(3, again.document!!.strokes.size)
    }

    @Test
    fun theFirstStrokeOnAPdfBesideATypedNoteRecordsNoLayout() {
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        fixture.write("Blatt.md", typedNote)
        val (editor, setup) = openPdf()
        drawAndSave(editor, 0.4)
        assertNull("ink.pdfLayout", layout())
        assertEquals(1, stored().strokes.size)
        assertEquals(setup.pages, openPdf().second.pages)
    }

    @Test
    fun aPdfOnItsOwnStillRecordsItsLayout() {
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        val (editor, _) = openPdf()
        drawAndSave(editor, 0.4)
        assertNotNull(layout())
        assertNull("no pdfFrame on a PDF without a turned page", payload().double("pdfFrame"))
    }

    @Test
    fun theFirstStrokeOnATurnedPageStillRecordsItsFrame() {
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        fixture.write("Blatt.md", typedNote)
        val (editor, _) = openPdf(turned)
        drawAndSave(editor, 0.4)
        assertEquals(2.0, payload().double("pdfFrame")!!, 0.0)
        assertNull("ink.pdfLayout", layout())
        assertEquals(PdfInkFrame.PAGE, openPdf(turned).second.frame)
    }

    private fun node(path: String): VaultNode = model.graph.store.tree().first { it.path == path }
    private val state by lazy { ch.fasrv.fanotes.vault.syncStateFile(File(fixture.app.filesDir, "sync-state"), model.graph.vaultId) }
    private fun marks(): List<String> =
        ((parseJson(state.readText()) as JsonValue.Obj).array("pendingDeletes")!!.items).map { (it as JsonValue.Str).value }

    private fun settle(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(5) }
        assertTrue("timed out: $what", done())
    }

    @Test
    fun trashingThePdfLeavesTheNoteItsHandwriting() {
        model
        fixture.writeInkNote("Blatt", "Made-up note\n<!-- fanotes-ink:11111111-2222-3333-4444-555555555555 -->\n", syntheticHandwriting())
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        // Signed in before, nothing else known: what goes is marked for the next sign-in.
        state.writeText("""{"version":1,"accountId":"made-up","cursor":0,"files":{},"pendingDeletes":[]}""")
        val famd = file("Blatt.famd").readBytes()
        model.trashNote(node("Blatt.pdf"))
        settle("the PDF is in the trash") { !file("Blatt.pdf").exists() && marks().isNotEmpty() }
        assertEquals(listOf("Blatt.pdf"), marks())
        assertArrayEquals(famd, file("Blatt.famd").readBytes())
        assertEquals(syntheticHandwriting().strokes.size, fixture.open(model, "Blatt.md").document!!.strokes.size)
    }
}
