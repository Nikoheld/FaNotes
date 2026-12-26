package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A loose `.pdf` note is renamed away (as sync does it) while its editor holds unsaved
 * handwriting, and another PDF takes its name. The refused save must not put the handwriting onto that other PDF, and the
 * handwriting must still be kept somewhere: in the renamed note, a copy with its own PDF or none, or a recovery copy.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class ForeignPdfTest {
    /** The apps a case opened end before the next one: hundreds of them would fill the memory of the whole suite. */
    private val apps = OpenedApps()

    @After fun letGo() = apps.release()

    private val fixture = ReaderFixture()
    private val own = "#220000"

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    @Before fun app() {
        AppLanguage.install(fixture.app)
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(fixture.app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    private fun pdf(mark: String) = "%PDF-1.7\n% $mark\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n".toByteArray()

    private fun draw(editor: NoteEditorController, y: Double) {
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..3) session.addSample(StrokePoint(0.2 + i * 0.02, y, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = own), "2026-12-24T12:00:00.000Z")
        editor.inkChanged()
    }

    /** `OWN`, `OTHER` or null for a note without a PDF. */
    private fun pdfOf(file: File): String? {
        val text = if (file.name.endsWith(".pdf")) file.readText() else
            openFanote(file.readBytes()).use { if ("document.pdf" in it.names) it.read("document.pdf").decodeToString() else null }
        return text?.let { Regex("% ([A-Z]+)").find(it)?.groupValues?.get(1) }
    }

    @Test
    fun theHandwritingOfARenamedScanNeverLandsOnTheScanThatHasItsName() {
        val model = apps.add(fixture.model())
        fixture.writeBytes("Scan.pdf", pdf("OWN"))
        val editor = fixture.open(model, "Scan.pdf")
        draw(editor, 0.2)
        assertTrue("setup: first save ${editor.error}", runBlocking { editor.save() })
        runBlocking { model.graph.store.rename("Scan.pdf", "Weg") }
        fixture.writeBytes("Scan.pdf", pdf("OTHER"))
        draw(editor, 0.4)
        runBlocking { editor.save(urgent = true) }
        repeat(50) { idle(); Thread.sleep(10) }

        val notes = fixture.vault.walkTopDown().onEnter { it.name != ".fanotes" }.filter { it.isFile && (it.extension == "pdf" || it.extension == "fanote") }
            .map { it.relativeTo(fixture.vault).path }.sorted().toList()
        // Every note that holds any of this handwriting, with the number of its strokes and the PDF they lie on.
        val holding = notes.mapNotNull { name ->
            val strokes = model.graph.store.readNote(name).document.strokes.count { it.color == own }
            if (strokes == 0) null else Triple(name, strokes, pdfOf(File(fixture.vault, name)))
        }
        val recovered = model.graph.noteRecovery.list().maxOfOrNull { copy -> model.graph.noteRecovery.read(copy).document.strokes.count { it.color == own } } ?: 0
        assertEquals("handwriting on another PDF: $holding", emptyList<Any>(), holding.filter { it.third == "OTHER" })
        assertTrue("the unsaved stroke is kept nowhere: $holding, recovery copy $recovered", holding.any { it.second == 2 } || recovered == 2)
        assertArrayEquals("the other scan is untouched", pdf("OTHER"), File(fixture.vault, "Scan.pdf").readBytes())
    }

    /** Neither has handwriting, and the PDF is swapped right after opening, maybe before it was read: the first stroke is the first save. */
    @Test
    fun theFirstStrokeNeverLandsOnAScanSwappedRightAfterOpening() {
        val model = apps.add(fixture.model())
        fixture.writeBytes("Scan.pdf", pdf("OWN"))
        val editor = fixture.open(model, "Scan.pdf")
        File(fixture.vault, "Scan.pdf").renameTo(File(fixture.vault, "Weg.pdf"))
        fixture.writeBytes("Scan.pdf", pdf("OTHER"))
        File(fixture.vault, "Scan.pdf").setLastModified(System.currentTimeMillis() + 5_000)
        draw(editor, 0.2)
        runBlocking { editor.save(urgent = true) }
        repeat(50) { idle(); Thread.sleep(10) }

        val holding = fixture.vault.walkTopDown().onEnter { it.name != ".fanotes" }.filter { it.isFile && (it.extension == "pdf" || it.extension == "fanote") }
            .filter { file -> model.graph.store.readNote(file.relativeTo(fixture.vault).path).document.strokes.any { it.color == own } }.toList()
        val recovered = model.graph.noteRecovery.list().maxOfOrNull { copy -> model.graph.noteRecovery.read(copy).document.strokes.count { it.color == own } } ?: 0
        assertEquals("handwriting on another PDF", emptyList<Any>(), holding.filter { pdfOf(it) == "OTHER" }.map { it.name })
        assertTrue("the stroke is kept nowhere: $holding, recovery copy $recovered", holding.isNotEmpty() || recovered == 1)
        assertArrayEquals("the other scan is untouched", pdf("OTHER"), File(fixture.vault, "Scan.pdf").readBytes())
    }
}
