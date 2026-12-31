package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.RecoveredWork
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.PDF_INK_LAYOUT_KEY
import ch.fasrv.fanotes.ink.PdfInkEditSetup
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.pdfLayoutPin
import ch.fasrv.fanotes.ink.pdfNoteInkPages
import ch.fasrv.fanotes.ink.preparePdfInkEdit
import ch.fasrv.fanotes.json.JsonValue
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import java.text.Normalizer
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull

/** The `.famd` of a PDF as an app before `ink.pdfLayout`, or one that kept the record out beside a note, wrote it. */
internal fun withoutLayoutRecord(famd: ByteArray): ByteArray {
    val read = parseFamd(famd.decodeToString())
    val payload = read.payload!!
    check((payload.fields["ink"] as JsonValue.Obj).fields.remove(PDF_INK_LAYOUT_KEY) != null) { "no record" }
    return serializeFamd(read.markdown, payload).encodeToByteArray()
}

/**
 * `ink.pdfLayout` says that a `.famd` is the PDF's (FANOTE_FORMAT.md 11.3, step 9), so a save writes it anew only when
 * the column is certain and no text note has the name of the PDF. With or without it the pages are where they were.
 * Synthetic data only.
 */
class PdfLayoutRecordTest {
    private val pages = listOf(PdfRenderedPage(595.0, 842.0), PdfRenderedPage(595.0, 842.0))
    private val aspects = pages.map { it.height / it.width }

    private fun vault(vararg names: String): Path = Files.createTempDirectory("pdf-record").also { root ->
        for (name in names) Files.write(root.resolve(name), if (name.endsWith(".pdf")) FanoteTestVault.pdfBytes else "# Made-up text\n".encodeToByteArray())
    }

    private fun stroke(y: Double) = InkStroke(listOf(StrokePoint(0.2, y, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.3, y, 8.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, "#111111")

    /** Opens [path], lays it out as the phone editor does, adds a stroke and saves; returns what the editor held. */
    private fun draw(store: NoteStore, path: String = "X.pdf", y: Double = 0.2): PdfInkEditSetup {
        val note = store.readNote(path)
        val setup = preparePdfInkEdit(note.document, note.payload, pages)
        store.save(note, setup.document.copy(strokes = setup.document.strokes + stroke(y)), note.markdown, guardDisk = true)
        return setup
    }

    /** The record the file holds, after checking that its strokes lie on the pages the editor drew them on. */
    private fun record(store: NoteStore, setup: PdfInkEditSetup, path: String = "X.pdf"): Double? {
        val stored = store.readNote(path).document
        assertEquals(setup.pages, pdfNoteInkPages(stored, aspects), "the pages are where they were")
        assertEquals(setup.document.sourceWidth, stored.sourceWidth)
        assertEquals(setup.document.sourceHeight, stored.sourceHeight)
        return stored.pdfLayoutPin()?.column
    }

    private fun store(root: Path) = NoteStore(DirectoryVault(root))

    @Test
    fun aPdfAloneRecordsItsColumn() {
        val store = store(vault("X.pdf"))
        val setup = draw(store)
        assertEquals(820.0, record(store, setup))
    }

    @Test
    fun besideATextNoteOfTheNameNothingIsTaken() {
        val twins = listOf(
            "X.pdf" to "X.md", "X.pdf" to "X.markdown", "X.pdf" to "X.fanote", "X.pdf" to "x.MD",
            "Übung.pdf" to Normalizer.normalize("übung.md", Normalizer.Form.NFD),
        )
        for ((pdf, note) in twins) {
            val root = vault(pdf, note)
            val store = store(root)
            assertEquals(PdfInkHeld.NAME_TAKEN.sentence, assertFailsWith<IllegalStateException>(note) { draw(store, pdf) }.message, note)
            assertEquals(setOf(pdf, note), root.toFile().list()!!.toSet(), "nothing is made")
            assertEquals("# Made-up text\n", Files.readString(root.resolve(note)), note)
        }
    }

    @Test
    fun aNoteOfAnotherNameOrFolderDoesNotCount() {
        val root = vault("X.pdf", "X2.md", "Y.md")
        Files.createDirectories(root.resolve("Sub"))
        Files.write(root.resolve("Sub/X.md"), "# Made-up text\n".encodeToByteArray())
        val store = store(root)
        assertEquals(820.0, record(store, draw(store)))
    }

    @Test
    fun olderInkGetsTheColumnItsSheetGivesBackUnlessANoteHasTheName() {
        for (beside in listOf(false, true)) {
            val root = vault("X.pdf")
            val store = store(root)
            draw(store)
            val famd = root.resolve("X.famd")
            Files.write(famd, withoutLayoutRecord(Files.readAllBytes(famd)))
            if (beside) {
                Files.write(root.resolve("X.md"), "# Made-up text\n".encodeToByteArray())
                val before = Files.readAllBytes(famd)
                assertEquals(PdfInkHeld.MAYBE_HIDDEN.sentence, assertFailsWith<IllegalStateException> { draw(store, y = 0.3) }.message)
                assertContentEquals(before, Files.readAllBytes(famd))
            } else assertEquals(820.0, record(store, draw(store, y = 0.3)))
        }
    }

    @Test
    fun aRecordInTheFileStaysWhenANoteComesLater() {
        val root = vault("X.pdf")
        val store = store(root)
        draw(store)
        Files.write(root.resolve("X.md"), "# Made-up text\n".encodeToByteArray())
        assertEquals(820.0, record(store, draw(store, y = 0.3)))
    }

    /** The note comes between the layout on open and the save: the save itself looks. */
    @Test
    fun theSaveLooksNotTheOpening() {
        val root = vault("X.pdf")
        val store = store(root)
        val note = store.readNote("X.pdf")
        val setup = preparePdfInkEdit(note.document, note.payload, pages)
        Files.write(root.resolve("X.md"), "# Made-up text\n".encodeToByteArray())
        val changed = assertFailsWith<NoteChangedOnDiskException> {
            store.save(note, setup.document.copy(strokes = listOf(stroke(0.2))), note.markdown, guardDisk = true)
        }
        // Not beside the note, where the file would be nobody's: in a copy that is a PDF note of its own.
        assertFalse(Files.exists(root.resolve("X.famd")))
        assertEquals(820.0, record(store, setup, changed.conflictPath))
        assertEquals(1, store.readNote(changed.conflictPath).document.strokes.size)
    }

    @Test
    fun aFolderThatCannotBeListedGetsNoRecord() {
        val root = vault("X.pdf")
        var listable = true
        val inner = DirectoryVault(root)
        val store = NoteStore(object : VaultIo by inner {
            override fun list(path: String): List<VaultEntry> = if (listable) inner.list(path) else throw java.io.IOException("made-up listing fault")
        })
        val note = store.readNote("X.pdf")
        val setup = preparePdfInkEdit(note.document, note.payload, pages)
        listable = false
        store.save(note, setup.document.copy(strokes = listOf(stroke(0.2))), note.markdown, guardDisk = true)
        listable = true
        assertNull(record(store, setup))
    }

    /** A PDF that is an archive: its own file is no text note, a loose one of its name is. */
    @Test
    fun aPdfArchiveDoesNotCountItself() {
        for (beside in listOf(false, true)) {
            val root = vault()
            val workspace = FanoteWorkspace(
                DirectoryVault(root), Files.createTempDirectory("pdf-record-work").toFile(),
                FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }),
            )
            val store = NoteStore(DirectoryVault(root), fanote = workspace, newArchiveGenerator = { FanoteTestVault.generator })
            val path = store.importPdf("", "X.pdf", FanoteTestVault.pdfBytes)
            assertEquals("X.fanote", path)
            if (beside) Files.write(root.resolve("X.md"), "# Made-up text\n".encodeToByteArray())
            val setup = draw(store, path)
            assertEquals(if (beside) null else 820.0, record(store, setup, path))
        }
    }

    /** A recovery copy of the ink of a PDF note with its record, on a sheet [height] tall. */
    private fun recovered(height: Double): RecoveredWork {
        val note = store(vault("X.pdf")).readNote("X.pdf")
        val laid = preparePdfInkEdit(note.document, note.payload, pages).document
        assertEquals(820.0, laid.pdfLayoutPin()?.column)
        return RecoveredWork("X.pdf", null, "", laid.copy(sourceHeight = height, strokes = listOf(stroke(0.2))), note.payload, true)
    }

    private fun restored(root: Path, work: RecoveredWork): Pair<String, ch.fasrv.fanotes.ink.InkDocument> {
        val store = store(root)
        val path = restoreRecoveredWork(store, DirectoryVault(root), work, "(wiederhergestellt)", "Unbekannte Notiz").path
        return path to store.readNote(path).document
    }

    @Test
    fun aPdfNoteRestoredAsATextNoteHasNoRecordAndTheSameSheet() {
        val work = recovered(2000.0)
        val (path, document) = restored(vault(), work)
        assertEquals("X (wiederhergestellt).md", path)
        assertNull(document.pdfLayoutPin())
        assertEquals(work.document.sourceWidth, document.sourceWidth)
        assertEquals(work.document.sourceHeight, document.sourceHeight)
        assertEquals(1, document.strokes.size)
        for ((drawn, stored) in work.document.strokes[0].points.zip(document.strokes[0].points)) {
            assertEquals(drawn.x, stored.x, 0.001)
            assertEquals(drawn.y, stored.y, 0.001)
        }
    }

    @Test
    fun aSheetTallerThanTheDesktopsWritingPageKeepsTheRecord() {
        val (path, document) = restored(vault(), recovered(60_000.0))
        assertEquals("X (wiederhergestellt).md", path)
        assertEquals(820.0, document.pdfLayoutPin()?.column, "the desktop would move the strokes without it")
    }

    @Test
    fun aRecoveryCopyRestoredAsAPdfNoteKeepsItsRecord() {
        val (path, document) = restored(vault("X.pdf"), recovered(2000.0))
        assertEquals("X (wiederhergestellt).pdf", path)
        assertEquals(820.0, document.pdfLayoutPin()?.column)
    }
}
