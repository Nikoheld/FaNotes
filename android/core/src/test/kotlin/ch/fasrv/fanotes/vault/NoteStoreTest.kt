package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.sync.conflictCopyPath
import java.nio.file.Files
import java.time.Instant
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class NoteStoreTest {
    @Test
    fun untitledNotesAndFoldersGetTheDesktopNumber() {
        val root = Files.createTempDirectory("fanotes-unique")
        val store = NoteStore(DirectoryVault(root))
        val first = store.createUniqueMarkdown("Schule")
        val second = store.createUniqueMarkdown("Schule")
        assertEquals("Schule/Unbenannte Notiz.md", first)
        assertEquals("Schule/Unbenannte Notiz 2.md", second)
        assertTrue(store.readNote(first).markdown.startsWith("# Unbenannte Notiz\n"))
        store.createUniqueFolder("Schule")
        store.createUniqueFolder("Schule")
        val names = store.tree().single { it.name == "Schule" }.children.map { it.name }
        assertEquals(listOf("Neuer Ordner", "Neuer Ordner 2", "Unbenannte Notiz", "Unbenannte Notiz 2"), names.sorted())
        assertEquals("Schule/Buch.pdf", store.importUniquePdf("Schule", "Buch.pdf", byteArrayOf(0x25, 0x50, 0x44, 0x46)))
        assertEquals("Schule/Buch 2.pdf", store.importUniquePdf("Schule", "Buch.pdf", byteArrayOf(0x25, 0x50, 0x44, 0x46)))
        assertEquals("Unbenannte Notiz", displayNoteTitle("Untitled note", "Unbenannte Notiz"))
        assertEquals("Unbenannte Notiz 2", displayNoteTitle("Untitled note 2", "Unbenannte Notiz"))
        assertEquals("Mathematik", displayNoteTitle("Mathematik", "Unbenannte Notiz"))
        val stored = conflictCopyPath("Schule/Untitled note.md", "Pixel", Instant.parse("2026-11-07T11:05:00Z"), ZoneId.of("Europe/Zurich"))
        assertTrue(stored.contains("2026-11-07 12-05"))
        assertEquals("Unbenannte Notiz (Konflikt Pixel 7.11.2026 12:05)", displayNoteTitle(titleOf(stored), "Unbenannte Notiz"))
        assertTrue(stored.contains("2026-11-07 12-05"))
    }

    @Test
    fun aNoteWhoseHandwritingHasNotArrivedIsPendingAndCannotBeSaved() {
        val root = Files.createTempDirectory("fanotes-ink-pending")
        val vault = DirectoryVault(root)
        val store = NoteStore(vault)
        // The desktop's small .md arrived; its large .famd did not (yet).
        vault.write("Chemie/Heft.md", "<!-- fanotes-ink:synthetic-ink -->\n".encodeToByteArray())
        val opened = store.readNote("Chemie/Heft.md")
        assertTrue(opened.inkPending)
        val failure = kotlin.test.assertFailsWith<IllegalStateException> { store.save(opened, opened.document, "Typed on the phone") }
        assertEquals(INK_PENDING_MESSAGE, failure.message)
        assertFalse(vault.exists("Chemie/Heft.famd"))
        assertEquals("<!-- fanotes-ink:synthetic-ink -->\n", vault.read("Chemie/Heft.md")!!.decodeToString())
        // Once sync has brought the sidecar, the note is normal again.
        val withInk = store.save(store.readNote("Chemie/Neu.md").copy(markdown = ""), opened.document, "Fresh")
        assertFalse(store.readNote(withInk.path).inkPending)
        // A plain note without a marker is never pending.
        vault.write("Chemie/Plain.md", "Just text\n".encodeToByteArray())
        assertFalse(store.readNote("Chemie/Plain.md").inkPending)
    }

    @Test
    fun markdownAndInkSurviveAReload() {
        val root = Files.createTempDirectory("fanotes-vault")
        val vault = DirectoryVault(root)
        val store = NoteStore(vault)
        val path = store.createMarkdown("", "Lecture")
        val note = store.readNote(path)
        val session = ch.fasrv.fanotes.ink.InkSession(note.document)
        session.beginStroke()
        session.addSample(StrokePoint(0.2, 0.3, 1.0, 0.8, 1.0, 2.0, "pen"))
        session.addSample(StrokePoint(0.4, 0.35, 20.0, 0.4, 0.0, 0.0, "pen"))
        session.endStroke(ch.fasrv.fanotes.ink.StrokeStyle(color = "#2457d6"), "2026-04-01T00:00:00.000Z")
        store.save(note, session.document, "A line of text\n")
        val again = store.readNote(path)
        assertTrue(again.markdown.trim().startsWith("A line of text"))
        assertEquals(again.inkId, noteInkId(again.markdown))
        assertEquals(1, again.document.strokes.size)
        assertEquals("#2457d6", again.document.strokes[0].color)
        assertEquals(0.8, again.document.strokes[0].points[0].pressure)
        val famd = parseFamd(vault.read(path.replace(".md", ".famd"))!!.decodeToString())
        assertTrue(famd.markdown.trim().startsWith("A line of text"))
        assertTrue(vault.exists(".fanotes/assets/${again.inkId}.json"))
        val tree = store.tree()
        assertEquals(listOf("Lecture"), tree.map { it.name })
    }

    @Test
    fun deleteWorksheetRemovesItsImageAndRefusesAPathOutsideTheFolder() {
        val root = Files.createTempDirectory("fanotes-sheets")
        val vault = DirectoryVault(root)
        val store = NoteStore(vault)
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
        val kept = store.storeImageWorksheet("Bleibt.png", png, "image/png")
        val dropped = store.storeImageWorksheet("Weg.png", png, "image/png")
        val record = ".fanotes/worksheets/${dropped.id}.json"
        val escaped = vault.read(record)!!.decodeToString().replace(
            ".fanotes/worksheets/${dropped.id}.png",
            "../keep.txt",
        )
        vault.write(record, escaped.encodeToByteArray())
        vault.write("keep.txt", byteArrayOf(9))
        store.deleteWorksheet(dropped.id)
        assertFalse(vault.exists(record))
        assertTrue(vault.exists(".fanotes/worksheets/${dropped.id}.png"))
        assertTrue(vault.exists("keep.txt"))
        assertTrue(vault.exists(".fanotes/worksheets/${kept.id}.png"))
        store.deleteWorksheet(kept.id)
        assertFalse(vault.exists(".fanotes/worksheets/${kept.id}.json"))
        assertFalse(vault.exists(".fanotes/worksheets/${kept.id}.png"))
    }

    @Test
    fun aPdfWorksheetNoteStoresTheDesktopPdfRecord() {
        val root = Files.createTempDirectory("fanotes-pdf-sheet")
        val store = NoteStore(DirectoryVault(root))
        val path = store.importWorksheetNote("", "Blatt.pdf", "%PDF-1.4".encodeToByteArray(), "application/pdf", "lines")
        val note = store.readNote(path)
        assertEquals("Blatt", note.title)
        assertEquals(listOf(note.worksheets.single()), note.worksheets)
        val record = DirectoryVault(root).read(".fanotes/worksheets/${note.worksheets.single()}.json")!!.decodeToString()
        assertTrue(record.contains("\"kind\":\"pdf\"") || record.contains("\"kind\": \"pdf\""))
        assertTrue(record.contains(".pdf"))
        assertEquals("lines", note.document.paperStyle)
    }

    @Test
    fun aFileNamedPdfThatIsNotAPdfIsRefusedAndLeavesNothingBehind() {
        val root = Files.createTempDirectory("fanotes-notpdf")
        val io = DirectoryVault(root)
        val store = NoteStore(io)
        for (bytes in listOf(ByteArray(0), "fake pdf text".toByteArray(), "%PD".toByteArray())) {
            val failure = kotlin.test.assertFailsWith<IllegalArgumentException> { store.importUniquePdf("Schule", "fake.pdf", bytes) }
            assertEquals(NOT_A_PDF_MESSAGE, failure.message)
        }
        assertTrue(io.walkFiles().isEmpty(), "no note, no pdf: ${io.walkFiles().map { it.path }}")
        assertTrue(looksLikePdf("%PDF-1.7\n".toByteArray()))
        assertTrue(looksLikePdf(ByteArray(300) + "%PDF-1.4".toByteArray()))
    }
}
