package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.sync.sha256Hex
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Handwriting on a PDF note could not be saved and is in a recovery copy. By the time it is restored the note has another
 * name, and another PDF note may have its old one: the handwriting comes back on its own pages or on none, never on those of
 * another note.
 */
class RecoveryNoteTest {
    private val roots = ArrayList<File>()
    private fun folder(name: String) = Files.createTempDirectory(name).toFile().also { roots += it }

    @AfterTest
    fun clean() { roots.forEach { it.deleteRecursively() } }

    private val root = folder("fanotes-recovery-note")
    private val disk = DirectoryVault(root.toPath())
    private val workspace = FanoteWorkspace(disk, folder("fanotes-recovery-work"), FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }))
    private val io = FanoteOverlayIo(disk) { workspace }
    private val store = NoteStore(io, fanote = workspace, newArchiveGenerator = { FanoteTestVault.generator })
    private val recovery = NoteRecovery(folder("fanotes-recovery-copies"))
    private val path = "Bio/Zelle.fanote"
    private val made = "2026-11-02T10:00:00.000Z"
    private val saved = "2026-12-05T08:00:00.000Z"
    private val own = pdf(1)
    private val foreign = pdf(2)

    private fun pdf(seed: Int): ByteArray = ByteArray(20_000) { (it * 31 % 251 + seed).toByte() }.also { "%PDF-1.7\n".toByteArray().copyInto(it) }

    private fun place(at: String, bytes: ByteArray, created: String) =
        disk.write(at, newPdfFanote(titleOf(at), bytes, FanoteTestVault.generator, created))

    private fun drawn(document: InkDocument, count: Int = 3) = document.copy(strokes = List(count) { index ->
        InkStroke(listOf(StrokePoint(0.2, 0.1 + index * 0.1, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.6, 0.1 + index * 0.1, 9.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, "#ff0000")
    })

    private val box = parseJson("""{"textFields":[{"id":"tf-1","text":"Feld","x":0.1,"y":0.2,"page":1,"width":0.3,"fontSize":18}]}""") as JsonValue.Obj

    /** The copy as the editor writes it: with the note's mark, and its hash afterwards. */
    private fun copyOf(note: OpenNote, hash: Boolean = true): RecoveryCopy {
        val payload = JsonValue.Obj(LinkedHashMap(note.payload.fields)).also { it.fields.putAll(box.fields) }
        val file = recovery.write(note.path, note.markdown, drawn(note.document), saved, payload, recovery.newFile(note.path), NoteMark.of(note))
        if (hash) assertTrue(recovery.addPdfHash(file, assertNotNull(notePdfHash(io, note))))
        return recovery.list().single { it.file == file }
    }

    private fun oldCopyOf(note: OpenNote): RecoveryCopy {
        val file = recovery.write(note.path, note.markdown, drawn(note.document), saved, note.payload, recovery.newFile(note.path))
        return recovery.list().single { it.file == file }
    }

    private fun restore(copy: RecoveryCopy) = restoreRecoveredWork(store, io, recovery.read(copy), "(wiederhergestellt)", "Unbekannte Notiz")

    private fun pdfIn(at: String): ByteArray? = openVaultFanote(disk, at)!!.use { if (it.has("document.pdf")) it.read("document.pdf") else null }

    /** The restored note holds the work, on [pages] or on none. */
    private fun assertRestored(restored: RestoredCopy, pages: ByteArray?, message: String = "") {
        val note = store.readNote(restored.path)
        assertEquals(3, note.document.strokes.size, message)
        workspace.packAll()
        if (pages == null) assertNull(pdfIn(restored.path), message) else assertContentEquals(pages, pdfIn(restored.path), message)
        assertEquals(pages != null, restored.complete, message)
    }

    private fun close() = workspace.openPaths().forEach { workspace.close(it) }

    @Test
    fun aNoteRenamedAwayIsFoundUnderItsNewName() {
        for (hash in listOf(true, false)) for (older in listOf(true, false)) {
            val case = "hash $hash, the other note ${if (older) "older" else "newer"}"
            place(path, own, made)
            val copy = copyOf(store.readNote(path), hash)
            close()
            disk.move(path, "Bio/Anders.fanote")
            place(path, foreign, if (older) "2026-10-01T10:00:00.000Z" else "2026-11-20T10:00:00.000Z")
            val before = disk.read(path)
            val restored = restore(copy)
            assertRestored(restored, own, case)
            assertEquals(listOf("Feld"), parseNoteTextFields(store.readNote(restored.path).payload.array("textFields")).map { it.text }, case)
            assertContentEquals(before, disk.read(path), "the other note, byte for byte, $case")
            close()
            for (file in disk.walkFiles()) disk.delete(file.path)
        }
    }

    @Test
    fun aNoteWrittenOverBeforeTheCopyWasWrittenIsStillFound() {
        place(path, own, made)
        val note = store.readNote(path)
        disk.move(path, "Bio/Anders.fanote")
        place(path, foreign, "2026-10-01T10:00:00.000Z")
        // The hash of the other note's PDF is not taken for this one's.
        assertNull(notePdfHash(io, note))
        assertRestored(restore(copyOf(note, hash = false)), own)
    }

    @Test
    fun aNoteBackFromTheTrashIsFoundUnderItsNewName() {
        place(path, own, made)
        val copy = copyOf(store.readNote(path))
        close()
        store.trashEntry(path, "weg", "2026-12-06T08:00:00.000Z")
        place(path, foreign, "2026-10-01T10:00:00.000Z")
        val back = store.restoreTrash("weg")
        assertNotEquals(path, back)
        assertRestored(restore(copy), own)
    }

    @Test
    fun aNoteMovedToAnotherFolderIsFound() {
        for (taken in listOf(false, true)) {
            place(path, own, made)
            val copy = copyOf(store.readNote(path))
            close()
            disk.move(path, "Chemie/Tief/Zelle.fanote")
            if (taken) place(path, foreign, "2026-10-01T10:00:00.000Z")
            assertRestored(restore(copy), own, "name taken: $taken")
            close()
            for (file in disk.walkFiles()) disk.delete(file.path)
        }
    }

    @Test
    fun withoutItsNoteTheWorkComesBackOnNoPages() {
        place(path, own, made)
        val copy = copyOf(store.readNote(path))
        close()
        disk.delete(path)
        assertRestored(restore(copy), null, "nothing there")
        place(path, foreign, "2026-10-01T10:00:00.000Z")
        assertRestored(restore(copy), null, "another note there")
    }

    @Test
    fun severalNotesOfOneDateAreToldApartByThePdfOnly() {
        for (hash in listOf(true, false)) {
            place(path, own, made)
            val copy = copyOf(store.readNote(path), hash)
            close()
            disk.move(path, "Bio/Z.fanote")
            place("Bio/A.fanote", foreign, made)
            assertRestored(restore(copy), if (hash) own else null, "hash $hash")
            close()
            for (file in disk.walkFiles()) disk.delete(file.path)
        }
    }

    @Test
    fun aDateThatCannotBeReadProvesNothing() {
        place(path, own, "irgendwann")
        val copy = copyOf(store.readNote(path), hash = false)
        close()
        place(path, foreign, "irgendwann")
        assertRestored(restore(copy), null)
    }

    @Test
    fun theSameNoteWithAChangedPdfIsUsed() {
        place(path, own, made)
        val copy = copyOf(store.readNote(path))
        close()
        place(path, foreign, made)
        assertRestored(restore(copy), foreign)
    }

    @Test
    fun aCopyOfAnOlderVersionTakesThePdfUnlessSomethingContradicts() {
        place(path, own, made)
        val copy = oldCopyOf(store.readNote(path))
        assertRestored(restore(copy), own, "the same note")
        close()
        place(path, foreign, "2026-12-06T10:00:00.000Z")
        assertRestored(restore(copy), null, "made after the copy")
        close()
        // Older than the copy, but with handwriting that was begun at another time.
        place(path, foreign, "2026-10-01T10:00:00.000Z")
        val other = store.readNote(path)
        store.save(other, drawn(other.document.copy(createdAt = "2026-10-01T11:00:00.000Z"), 1), other.markdown, "2026-10-01T11:00:00.000Z")
        close()
        assertRestored(restore(copy), null, "other handwriting")
    }

    @Test
    fun aCopyOfAnOlderVersionKeepsThePdfOfItsNoteWithHandwriting() {
        place(path, own, made)
        val first = store.readNote(path)
        store.save(first, drawn(first.document, 1), first.markdown, made)
        close()
        val copy = oldCopyOf(store.readNote(path))
        close()
        assertRestored(restore(copy), own)
    }

    @Test
    fun aLoosePdfIsFoundByItsHash() {
        disk.write("Bio/Skript.pdf", own)
        val empty = store.readNote("Bio/Skript.pdf")
        // The hash is of the PDF the note was opened with ([OpenedPdf]), whatever lies at the path later.
        assertEquals(sha256Hex(own), notePdfHash(io, empty), "the PDF of the opening, also without handwriting")
        store.save(empty, drawn(empty.document, 1), empty.markdown, made)
        val note = store.readNote("Bio/Skript.pdf")
        val copy = copyOf(note)
        disk.move("Bio/Skript.pdf", "Bio/Neu.pdf")
        disk.move("Bio/Skript.famd", "Bio/Neu.famd")
        disk.write("Bio/Skript.pdf", foreign)
        assertEquals(sha256Hex(own), notePdfHash(io, note), "never the other PDF that has its name now")
        val restored = restore(copy)
        assertRestored(restored, own)
        // Converted meanwhile: the archive holds the same PDF.
        close()
        disk.delete(restored.path)
        disk.delete("Bio/Neu.pdf")
        place("Bio/Neu.fanote", own, "2026-12-07T10:00:00.000Z")
        assertRestored(restore(copy), own)
    }

    @Test
    fun aTextNoteNeverGetsThePdfUnderItsName() {
        disk.write(path, newMarkdownFanote("Zelle", "Text\n".toByteArray(), FanoteTestVault.generator, made))
        val copy = copyOf(store.readNote(path), hash = false)
        close()
        disk.delete(path)
        place(path, foreign, "2026-10-01T10:00:00.000Z")
        val restored = restore(copy)
        assertTrue(restored.complete)
        workspace.packAll()
        assertNull(pdfIn(restored.path))
    }

    /** The pictures of an archive are inside it, so its note must be found too. */
    @Test
    fun theWorksheetsOfARenamedNoteComeBack() {
        val png = byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3)
        disk.write(path, newMarkdownFanote("Zelle", "Text\n".toByteArray(), FanoteTestVault.generator, made))
        val sheet = workspace.editing(path) { it.store.storeWorksheet("Blatt.png", png, "image/png") }
        val note = store.readNote(path)
        store.save(note, note.document, "Text\n\n<!-- fanotes-worksheet:${sheet.id} -->\n", made)
        workspace.packAll()
        val copy = copyOf(store.readNote(path), hash = false)
        close()
        disk.move(path, "Bio/Anders.fanote")
        disk.write(path, newMarkdownFanote("Zelle", "Fremd\n".toByteArray(), FanoteTestVault.generator, "2026-10-01T10:00:00.000Z"))
        val restored = restore(copy)
        assertTrue(restored.complete)
        val id = worksheetIdsFromMarkdown(store.readNote(restored.path).markdown).single()
        assertNotEquals(sheet.id, id)
        assertContentEquals(png, io.read(".fanotes/worksheets/$id.png"))
        assertFalse("Fremd" in store.readNote(restored.path).markdown)
    }
}
