package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.PdfNoteInkSetup
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.desktopPdfInkPages
import ch.fasrv.fanotes.ink.pdfLayoutPin
import ch.fasrv.fanotes.ink.preparePdfNoteInk
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.OpenNote
import java.io.File
import java.text.Normalizer
import java.time.Duration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * `ink.pdfLayout` as the tablet records it. The files of [theFilesTheDesktopReads] are read by the desktop's own reader in
 * `fanotes/scripts/check-tablet-pdf-layout.mjs`: every point is on the same place of its page. Made-up notes.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class PdfLayoutRecordTest {
    private val now = "2026-12-28T10:00:00.000Z"
    private val root = java.nio.file.Files.createTempDirectory("pdf-layout").toFile()
    private val vault = DirectoryVault(root.toPath())
    private val store = NoteStore(vault)

    /** A page of the PDF: its size without its turn, in points. PdfRenderer tells whole points, turned. */
    private class Page(val width: Double, val height: Double, val turn: Int = 0) {
        fun rendered() = Math.round(width).toDouble().let { w -> Math.round(height).toDouble().let { h -> if (turn % 180 != 0) PdfRenderedPage(h, w, turn) else PdfRenderedPage(w, h, turn) } }
    }
    private val a4 = Page(595.276, 841.89)
    private val several = listOf(a4, Page(841.89, 595.276), Page(612.0, 792.0))
    private val turned = listOf(a4, Page(595.276, 841.89, 90), a4)

    private fun prepared(note: OpenNote, pages: List<Page>) = preparePdfNoteInk(note.document, note.payload, pages.map { it.rendered() }, false, now)

    /** A pen line at three places of every page. */
    private fun drawn(document: InkDocument, setup: PdfNoteInkSetup, at: Double) = document.copy(createdAt = now, strokes = document.strokes + setup.pages.map { page ->
        InkStroke(listOf(0.1 to at, 0.5 to at + 0.3, 0.9 to at + 0.35).mapIndexed { index, (u, v) ->
            StrokePoint((page.left + u * page.width) / document.sourceWidth, (page.top + v * page.height) / document.sourceHeight, index * 8.0, 0.5, 0.0, 0.0, "pen")
        }, 3.5, true, "#202333")
    })

    private fun write(path: String, document: InkDocument, frame: Int? = null) {
        vault.write(path, "%PDF-1.4 made up".encodeToByteArray())
        val note = store.readNote(path)
        store.save(note.copy(inkId = "11111111-2222-3333-4444-555555555555"), document, "", now) { payload -> frame?.let { payload.put("pdfFrame", jsonNumber(it.toDouble())) } }
    }

    private fun famd(path: String) = File(root, path.substringBeforeLast('.') + ".famd").readText()

    /** Opens [path], draws on every page, saves as the app does. */
    private fun drawAndSave(path: String, pages: List<Page>): OpenNote {
        val note = store.readNote(path)
        val setup = prepared(note, pages)
        val record = PdfLayoutRecord().apply { opened(path, setup) }
        store.save(note.copy(inkId = "11111111-2222-3333-4444-555555555555"), record.saved(vault, note, drawn(setup.document, setup, 0.2)), "", now) { payload ->
            setup.markerToRecord?.let { payload.put("pdfFrame", jsonNumber(it.toDouble())) }
        }
        return store.readNote(path)
    }

    /** Ink of an older app: a desktop sheet with a page column of [column], and [room] for writing below the pages. No layout. */
    private fun older(path: String, pages: List<Page>, column: Double, room: Double, frame: Int? = null) {
        val legacy = frame == 1
        val aspects = pages.map { if (it.turn % 180 != 0 && !legacy) it.width / it.height else it.height / it.width }
        val height = Math.round(18 + aspects.sumOf { column * it } + 16 * (pages.size - 1) + 36 + room).toDouble()
        val sheet = ch.fasrv.fanotes.ink.newInkDocument("Alt", "blank", now).copy(sourceWidth = 1114.0, sourceHeight = height)
        val boxes = desktopPdfInkPages(1114.0, height, aspects, ch.fasrv.fanotes.ink.PdfInkLayoutPin(column))
        write(path, drawn(sheet, PdfNoteInkSetup(sheet, boxes, ch.fasrv.fanotes.ink.PdfInkFrame.PAGE, emptyList(), false, null), 0.4), frame)
    }

    @Test
    fun theFilesTheDesktopReads() {
        val cases = JsonValue.Arr()
        fun case(id: String, pages: List<Page>, column: Double?, prepare: ((String) -> Unit)? = null) {
            val path = "$id.pdf"
            if (prepare != null) prepare(path) else vault.write(path, "%PDF-1.4 made up".encodeToByteArray())
            val before = if (prepare != null) famd(path) else null
            val had = store.readNote(path).document
            val saved = drawAndSave(path, pages).document
            assertEquals(id, column, saved.pdfLayoutPin()?.column)
            assertEquals("$id: the sheet stays", if (before != null) had.sourceWidth to had.sourceHeight else saved.sourceWidth to saved.sourceHeight, saved.sourceWidth to saved.sourceHeight)
            assertEquals("$id: the older strokes", had.strokes.map { it.points.map { p -> p.x to p.y } }, saved.strokes.take(had.strokes.size).map { it.points.map { p -> p.x to p.y } })
            cases.items += jsonObject(
                "id" to jsonString(id),
                "pages" to JsonValue.Arr(pages.mapTo(mutableListOf()) { JsonValue.Arr(mutableListOf(jsonNumber(it.width), jsonNumber(it.height), jsonNumber(it.turn.toDouble()))) }),
                "column" to (column?.let(::jsonNumber) ?: JsonValue.Null),
                "before" to (before?.let(::jsonString) ?: JsonValue.Null),
                "famd" to jsonString(famd(path)),
            )
        }
        case("one-page", listOf(a4), 820.0)
        case("several-pages", several, 820.0)
        case("turned-page", turned, 820.0)
        case("older-ink-column-700", several, 700.0) { older(it, several, 700.0, 0.0) }
        case("older-ink-turned-page", turned, 820.0) { older(it, turned, 820.0, 0.0, frame = 1) }
        // Room for writing below the pages: the height does not say the column any more, so nothing is recorded.
        case("older-ink-with-room-below", several, null) { older(it, several, 820.0, 337.0) }
        val text = jsonObject("cases" to cases).stringify() + "\n"
        val fixture = File("../../fanotes/scripts/fixtures/tablet-pdf-layout.json")
        System.getenv("FANOTES_WRITE_FIXTURES")?.let { fixture.writeText(text) }
        assertEquals("the fixture is what the app writes (FANOTES_WRITE_FIXTURES=1 writes it anew)", fixture.readText(), text)
    }

    /** The PDF shows no handwriting there and takes none: a stroke is refused with its sentence and no file is made. */
    private fun refused(what: String, path: String) {
        assertTrue(what, runCatching { drawAndSave(path, listOf(a4)) }.exceptionOrNull()?.message.orEmpty().startsWith("Es gibt auch eine Notiz mit diesem Namen."))
        assertFalse(what, vault.exists(path.substringBeforeLast('.') + ".famd"))
    }

    @Test
    fun besideATextNoteOfTheSameNameNothingIsTaken() {
        for ((index, name) in listOf("Skript.md", "Skript.markdown", "Skript.fanote", "SKRIPT.MD", "skript.Fanote").withIndex()) {
            vault.write("$index/Skript.pdf", "%PDF-1.4 made up".encodeToByteArray())
            vault.write("$index/$name", "x\n".encodeToByteArray())
            refused(name, "$index/Skript.pdf")
        }
        vault.write("u/Übung.pdf".let { Normalizer.normalize(it, Normalizer.Form.NFC) }, "%PDF-1.4 made up".encodeToByteArray())
        vault.write("u/Übung.md".let { Normalizer.normalize(it, Normalizer.Form.NFD) }, "x\n".encodeToByteArray())
        refused("the other way to write an umlaut", Normalizer.normalize("u/Übung.pdf", Normalizer.Form.NFC))
        // Other names, and the same name in another folder, are no reason.
        vault.write("n/Skript.pdf", "%PDF-1.4 made up".encodeToByteArray())
        for (other in listOf("n/Skript 2.md", "n/Skript.txt", "Skript.md")) vault.write(other, "x\n".encodeToByteArray())
        assertEquals(820.0, drawAndSave("n/Skript.pdf", listOf(a4)).document.pdfLayoutPin()?.column)
    }

    @Test
    fun aFolderThatCannotBeListedCountsAsATextNote() {
        vault.write("Skript.pdf", "%PDF-1.4 made up".encodeToByteArray())
        val note = store.readNote("Skript.pdf")
        val setup = prepared(note, listOf(a4))
        val record = PdfLayoutRecord().apply { opened("Skript.pdf", setup) }
        val silent = object : ch.fasrv.fanotes.vault.VaultIo by vault { override fun list(directory: String) = throw java.io.IOException("gone") }
        assertNull(record.saved(silent, note, setup.document).pdfLayoutPin())
        assertEquals(820.0, record.saved(vault, note, setup.document).pdfLayoutPin()?.column)
        // Another sheet than the one it was opened with, and a typed note, take nothing.
        assertNull(record.saved(vault, note, setup.document.copy(sourceHeight = setup.document.sourceHeight + 144)).pdfLayoutPin())
        assertNull(record.saved(vault, note.copy(kind = ch.fasrv.fanotes.vault.NoteKind.MARKDOWN), setup.document).pdfLayoutPin())
    }

    /** The archive is the PDF note itself; a text beside it is another one. */
    @Test
    fun aPdfInAnArchiveIsRecordedToo() {
        vault.write("Skript.pdf", "%PDF-1.4 made up".encodeToByteArray())
        val loose = store.readNote("Skript.pdf")
        val setup = prepared(loose, listOf(a4))
        vault.delete("Skript.pdf")
        vault.write("Skript.fanote", "archive".encodeToByteArray())
        val note = loose.copy(path = "Skript.fanote")
        val record = PdfLayoutRecord().apply { opened("Skript.fanote", setup) }
        assertEquals(820.0, record.saved(vault, note, setup.document).pdfLayoutPin()?.column)
        vault.write("Skript.md", "x\n".encodeToByteArray())
        assertNull(record.saved(vault, note, setup.document).pdfLayoutPin())
        // Once it is in the file it stays, also when a text comes later.
        val recorded = note.copy(document = setup.document.copy(extras = ch.fasrv.fanotes.json.jsonObject("pdfLayout" to ch.fasrv.fanotes.ink.pdfInkLayoutJson(ch.fasrv.fanotes.ink.PdfInkLayoutPin(820.0)))))
        assertEquals(820.0, record.saved(vault, recorded, setup.document).pdfLayoutPin()?.column)
    }

    /** The look for a text note is the save's own: one that came after the PDF was opened counts. */
    @Test
    fun aTextNoteThatCameWhileThePdfWasOpenCounts() {
        vault.write("Skript.pdf", "%PDF-1.4 made up".encodeToByteArray())
        val note = store.readNote("Skript.pdf")
        val setup = prepared(note, listOf(a4))
        val record = PdfLayoutRecord().apply { opened("Skript.pdf", setup) }
        assertEquals(820.0, record.saved(vault, note, setup.document).pdfLayoutPin()?.column)
        vault.write("Skript.md", "x\n".encodeToByteArray())
        assertNull(record.saved(vault, note, setup.document).pdfLayoutPin())
    }

    /** A PDF's handwriting put into a typed note, also into an empty one: the record of its pages stays behind. */
    @Test
    fun handwritingPutIntoATypedNoteLeavesTheRecordBehind() {
        vault.write("Skript.pdf", "%PDF-1.4 made up".encodeToByteArray())
        val scan = drawAndSave("Skript.pdf", listOf(a4))
        assertEquals("there is a record to bring", 820.0, scan.document.pdfLayoutPin()?.column)
        val source = insertNoteOf("", scan.document, scan.payload)
        for (text in listOf("", "# Notiz\n\nText\n")) {
            vault.write("Notiz.md", text.encodeToByteArray())
            val typed = store.readNote("Notiz.md")
            val result = ch.fasrv.fanotes.desk.insertNote(insertNoteOf(typed.markdown, typed.document, typed.payload), source, { part -> part.split('\n').size * 27.5 })
            assertEquals("the strokes came along", scan.document.strokes.size, result.document.strokes.size)
            store.save(typed, result.document, result.markdown, now)
            assertEquals(false, "pdfLayout" in famd("Notiz.md"))
            vault.delete("Notiz.md"); vault.delete("Notiz.famd")
        }
    }

    /**
     * The PDF is gone and its recovery copy becomes a text note: the record comes along, and the note's ink line carries the id of
     * its `.famd`, so the note claims it before the record is asked (FANOTE_FORMAT.md 11.3, step 3).
     */
    @Test
    fun aRestoredTextNoteClaimsItsHandwriting() {
        vault.write("Skript.pdf", "%PDF-1.4 made up".encodeToByteArray())
        val scan = drawAndSave("Skript.pdf", listOf(a4))
        vault.delete("Skript.pdf")
        val work = ch.fasrv.fanotes.famd.RecoveredWork("Skript.pdf", now, "", scan.document, scan.payload, true)
        val made = ch.fasrv.fanotes.vault.restoreRecoveredWork(store, vault, work, "(wiederhergestellt)", "Notiz").path
        assertEquals("Skript (wiederhergestellt).md", made)
        val line = Regex("<!--\\s*fanotes-ink:([0-9A-Za-z-]+)\\s*-->")
        val id = line.find(File(root, made).readText())!!.groupValues[1]
        assertEquals("the .famd names the same id", listOf(id), line.findAll(famd(made)).map { it.groupValues[1] }.toList())
        assertEquals(scan.document.strokes.size, store.readNote(made).document.strokes.size)
    }

    // The app itself, with a loose PDF in the main view.

    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()

    private fun idle(ms: Long = 20) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) { idle(); if (until()) return; Thread.sleep(10) }
        assertTrue("timed out: $what", until())
    }

    @Test
    fun theAppRecordsItWithASaveThatHappensAnyway() {
        val graph = app.graph
        val folder = java.nio.file.Files.createTempDirectory("pdf-layout-app").toFile()
        File(folder, "Eins.md").writeText("# Eins\n")
        File(folder, "Scan.pdf").writeBytes("%PDF-1.4\n% own\n%%EOF\n".toByteArray())
        graph.useDirectory(folder)
        graph.writeDesk(mapOf("last-open" to "Eins.md", "welcomed" to "yes"))
        val model = FaNotesViewModel(app)
        settle("the start") { model.startupFinished && model.open.value?.path == "Eins.md" && model.openJob?.isCompleted == true }
        model.openPath("Scan.pdf")
        settle("the scan") { model.open.value?.path == "Scan.pdf" && model.openJob?.isCompleted == true }
        val note = model.open.value!!
        // Robolectric has no pages of a PDF: what the app reads from them is given here.
        model.settlePdfInk(note, prepared(note, listOf(a4)), listOf(a4.rendered()), false)
        idle(3_000)
        assertEquals("opening writes nothing", false, File(folder, "Scan.famd").exists())
        model.session.beginStroke()
        for (i in 0..5) model.session.addSample(StrokePoint(0.3 + i * 0.01, 0.4, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        model.session.endStroke(model.style.value, now)
        model.inkEdited()
        settle("saved") { !model.unsaved.value && File(folder, "Scan.famd").exists() }
        val saved = NoteStore(DirectoryVault(folder.toPath())).readNote("Scan.pdf").document
        assertEquals(1, saved.strokes.size)
        assertEquals(820.0, saved.pdfLayoutPin()?.column)
    }
}
