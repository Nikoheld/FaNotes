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
import ch.fasrv.fanotes.vault.PdfInkHeld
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
 * A loose PDF and a text note of one name in Kanti+ (FANOTE_FORMAT.md 11.3 and 11.6): the PDF shows and takes only handwriting
 * that is its own, and an operation on one of the two leaves the other its handwriting.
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

    private fun famd() = file("Blatt.famd").takeIf { it.exists() }?.readBytes()?.toList()
    private fun copies() = fixture.vault.list()!!.filter { "(Konflikt" in it }

    /** The handwriting is the note's or nobody can say whose: the PDF shows none, says so, and takes none (11.6). */
    @Test
    fun aPdfShowsAndTakesNothingWhileANoteHasItsName() {
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        fixture.write("Blatt.md", typedNote)
        assertEquals(PdfInkHeld.NAME_TAKEN, fixture.open(model, "Blatt.pdf").note!!.inkHeld)
        strayHandwriting()
        assertEquals(FamdSide.UNCLEAR, owner())
        val before = famd()
        val editor = fixture.open(model, "Blatt.pdf")
        assertEquals(PdfInkHeld.MAYBE_HIDDEN, editor.note!!.inkHeld)
        assertTrue(editor.readOnly)
        assertEquals(0, editor.document!!.strokes.size)
        // The pen is not offered; a stroke that comes all the same is in no file, and the page can be left.
        editor.preparePdf(upright, false)
        editor.placeTextField(0.2, 0.2)
        assertEquals(emptyList<Any>(), editor.textFields)
        drawAndSave(editor, 0.4)
        assertTrue(runBlocking { editor.close() })
        assertEquals(before, famd())
        assertEquals(emptyList<String>(), copies())
        assertEquals(t(R.string.pdf_ink_maybe_hidden), shownText(PdfInkHeld.MAYBE_HIDDEN.sentence))
        assertEquals(t(R.string.pdf_name_taken), shownText(PdfInkHeld.NAME_TAKEN.sentence))
    }

    /** The row in the library and the search follow the page, also when only the note changed. */
    @Test
    fun theLibraryRowFollowsThePage() {
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        strayHandwriting()
        fun row() = runBlocking { model.loadPreview(node("Blatt.pdf")) }.ink.strokes.size
        assertEquals(1, row())
        fixture.write("Blatt.md", typedNote)
        model.reload()
        settle("without handwriting") { row() == 0 }
        file("Blatt.md").delete()
        model.reload()
        settle("with handwriting again") { row() == 1 }
    }

    /** The note goes, the PDF is open: its handwriting appears by itself. A note comes: the strokes go into one copy, then the page takes none. */
    @Test
    fun theOpenPageFollowsTheAnswer() {
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        fixture.write("Blatt.md", typedNote)
        strayHandwriting()
        val editor = fixture.open(model, "Blatt.pdf")
        assertEquals(PdfInkHeld.MAYBE_HIDDEN, editor.note!!.inkHeld)
        file("Blatt.md").delete()
        settle("the handwriting is back") { model.graph.vaultChanges.tryEmit(Unit); editor.note?.inkHeld == null && editor.document?.strokes?.size == 1 }
        fixture.write("Blatt.md", typedNote)
        val before = famd()
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..3) session.addSample(StrokePoint(0.2 + i * 0.02, 0.5, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#cc0000"), "2026-12-28T12:00:00.000Z")
        editor.inkChanged()
        runBlocking { editor.save(urgent = true) }
        settle("the page is read again") { editor.note?.inkHeld == PdfInkHeld.MAYBE_HIDDEN }
        assertEquals(before, famd())
        assertEquals("one PDF with its handwriting", 2, copies().size)
        val copy = copies().single { it.endsWith(".pdf") }
        assertEquals(2, model.graph.store.readNote(copy).document.strokes.size)
        assertEquals(0, editor.document!!.strokes.size)
        editor.undo()
        assertEquals("undo does not bring the old page back", 0, editor.document!!.strokes.size)
        assertTrue(runBlocking { editor.close() })
        assertEquals(2, copies().size)
        assertEquals(before, famd())
    }

    /** "Give the PDF its own name": the page goes on under the new name and takes strokes; the note keeps its handwriting. */
    @Test
    fun theButtonGivesThePdfItsOwnName() {
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        fixture.write("Blatt.md", typedNote)
        strayHandwriting()
        val before = famd()
        model.openNote("Blatt.pdf")
        settle("the page") { model.editor?.note?.inkHeld != null }
        model.givePdfItsOwnName(model.editor!!)
        settle("the page under its new name") { model.editor?.path == "Blatt (PDF).pdf" && model.editor?.note != null }
        assertNull(model.editor!!.note!!.inkHeld)
        assertTrue(!model.editor!!.readOnly)
        assertTrue(!file("Blatt.pdf").exists() && file("Blatt (PDF).pdf").exists())
        assertEquals(before, famd())
    }

    /** Nothing is drawn yet: the sentence is there before the first stroke, and after the button that stroke has the PDF's own file. */
    @Test
    fun theFirstStrokeBesideANoteWaitsForThePdfsOwnName() {
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        // The page was open before the note came.
        val open = fixture.open(model, "Blatt.pdf")
        assertNull(open.note!!.inkHeld)
        fixture.write("Blatt.md", typedNote)
        settle("the sentence") { model.graph.vaultChanges.tryEmit(Unit); open.note?.inkHeld == PdfInkHeld.NAME_TAKEN }
        assertTrue(open.readOnly)
        assertTrue(runBlocking { open.close() })
        model.openNote("Blatt.pdf")
        settle("the page") { model.editor?.note != null }
        assertEquals(PdfInkHeld.NAME_TAKEN, model.editor!!.note!!.inkHeld)
        drawAndSave(model.editor!!, 0.4)
        assertNull("no file for a stroke that is not taken", famd())
        assertEquals(emptyList<String>(), copies())
        model.givePdfItsOwnName(model.editor!!)
        settle("the page under its new name") { model.editor?.path == "Blatt (PDF).pdf" && model.editor?.note != null }
        model.editor!!.preparePdf(upright, false)
        drawAndSave(model.editor!!, 0.4)
        assertTrue(runBlocking { model.editor!!.close() })
        assertTrue("\"pdfLayout\"" in file("Blatt (PDF).famd").readText())
        assertNull(famd())
        assertEquals(1, model.graph.store.readNote("Blatt (PDF).pdf").document.strokes.size)
    }

    /** A note of the name is on its way: the page waits, goes on once the files are here, and has a way out when they never come. */
    @Test
    fun aNoteOnItsWayKeepsThePageWaitingAndLeavesAWayOut() {
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        strayHandwriting()
        val before = famd()
        val engine = model.graph.engine
        @Suppress("UNCHECKED_CAST")
        val waiting = engine.javaClass.getDeclaredField("waitingPaths").apply { isAccessible = true }.get(engine) as MutableMap<String, String>
        waiting["made-up"] = "Blatt.md"
        model.openNote("Blatt.pdf")
        settle("the page") { model.editor?.note != null }
        assertEquals(PdfInkHeld.ARRIVING, model.editor!!.note!!.inkHeld)
        assertTrue(model.editor!!.readOnly && model.editor!!.document!!.strokes.isEmpty())
        // The sync is still at other files.
        waiting.clear()
        val state = engine.javaClass.declaredFields.map { it.isAccessible = true; it.get(engine) }.filterIsInstance<kotlinx.coroutines.flow.MutableStateFlow<*>>().first { it.value is ch.fasrv.fanotes.sync.SyncPublicState }
        @Suppress("UNCHECKED_CAST")
        (state as kotlinx.coroutines.flow.MutableStateFlow<ch.fasrv.fanotes.sync.SyncPublicState>).let { it.value = it.value.copy(progress = ch.fasrv.fanotes.sync.SyncProgress("pull", 3, 900)) }
        settle("the handwriting") { shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(100)); model.editor?.note?.inkHeld == null && model.editor?.document?.strokes?.size == 1 }
        waiting["made-up"] = "Blatt.md"
        model.openNote("Blatt.pdf")
        settle("the page waits again") { model.editor?.note?.inkHeld == PdfInkHeld.ARRIVING }
        model.givePdfItsOwnName(model.editor!!)
        settle("the page under its new name") { model.editor?.path == "Blatt (PDF).pdf" && model.editor?.note != null }
        assertNull(model.editor!!.note!!.inkHeld)
        assertTrue(!model.editor!!.readOnly)
        assertEquals(before, famd())
        assertEquals(before, file(copies().single()).readBytes().toList())
    }

    @Suppress("UNCHECKED_CAST")
    private fun engineField(pick: (Any?) -> Boolean) = model.graph.engine.let { engine -> engine.javaClass.declaredFields.onEach { it.isAccessible = true }.map { it.get(engine) }.first(pick) }
    @Suppress("UNCHECKED_CAST")
    private fun waiting() = model.graph.engine.let { it.javaClass.getDeclaredField("waitingPaths").apply { isAccessible = true }.get(it) as MutableMap<String, String> }
    @Suppress("UNCHECKED_CAST")
    private fun sync(status: ch.fasrv.fanotes.sync.SyncStatus) =
        (engineField { it is kotlinx.coroutines.flow.MutableStateFlow<*> && it.value is ch.fasrv.fanotes.sync.SyncPublicState } as kotlinx.coroutines.flow.MutableStateFlow<ch.fasrv.fanotes.sync.SyncPublicState>)
            .let { it.value = it.value.copy(status = status) }

    /**
     * A note of the name is on its way while the PDF is open: every stroke is saved, once, whether the note comes, the sync fails, or the
     * app is closed and started again meanwhile (with the note listed again, or not yet).
     */
    @Test
    fun strokesWhileANoteIsOnItsWayAreSavedOnceEach() {
        for (how in listOf("comes", "fails", "closed", "closed, not listed yet")) {
            for (name in listOf("Blatt.md", "Blatt.famd", "Blatt.pdf")) file(name).delete()
            fixture.writeBytes("Blatt.pdf", pdfBytes)
            var editor = openPdf().first
            drawAndSave(editor, 0.1)
            assertNotNull("the file says that it is the PDF's", layout())
            sync(ch.fasrv.fanotes.sync.SyncStatus.SYNCING)
            waiting()["made-up"] = "Blatt.md"
            for (i in 2..4) { drawAndSave(editor, i * 0.1); assertEquals(how, i, stored().strokes.size) }
            if (how.startsWith("closed")) {
                assertTrue(runBlocking { editor.close() })
                if (how != "closed") waiting().clear()
                editor = openPdf().first
                assertEquals(how, if (how == "closed") PdfInkHeld.ARRIVING else null, editor.note!!.inkHeld)
                assertEquals(how, emptyList<String>(), copies())
                assertEquals(how, emptyList<Any>(), model.graph.noteRecovery.list())
            }
            if (how != "fails") fixture.write("Blatt.md", typedNote)
            waiting().clear()
            sync(if (how == "fails") ch.fasrv.fanotes.sync.SyncStatus.ERROR else ch.fasrv.fanotes.sync.SyncStatus.IDLE)
            settle("$how: the handwriting") { model.graph.vaultChanges.tryEmit(Unit); editor.note?.inkHeld == null && editor.document?.strokes?.size == 4 }
            editor.preparePdf(upright, false)
            drawAndSave(editor, 0.5)
            assertEquals(how, 5, stored().strokes.map { Math.round(it.points.first().y * 1000) }.toSet().size)
            assertEquals(how, 5, stored().strokes.size)
            assertEquals(how, emptyList<String>(), copies())
            assertTrue(runBlocking { editor.close() })
        }
    }

    /** The app names the copy that a change kept. */
    @Test
    fun theKeptCopyIsNamed() {
        fixture.writeBytes("Blatt.pdf", pdfBytes)
        fixture.write("Blatt.md", typedNote)
        strayHandwriting()
        model.reload()
        settle("the list") { model.graph.store.tree().any { it.path == "Blatt.md" } }
        model.trashNote(node("Blatt.md"))
        settle("the notice") { copies().size == 1 && model.message?.contains(copies().single().removeSuffix(".famd")) == true }
        assertEquals(emptyList<String>(), model.graph.store.takeKeptCopies())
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
        val (editor, _) = openPdf(turned)
        drawAndSave(editor, 0.4)
        assertEquals(2.0, payload().double("pdfFrame")!!, 0.0)
        assertEquals(PdfInkFrame.PAGE, openPdf(turned).second.frame)
        // The frame says whose it is: a note of the name that comes now takes nothing away.
        fixture.write("Blatt.md", typedNote)
        assertNull(openPdf(turned).first.note!!.inkHeld)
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
