package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FamdTooLargeException
import ch.fasrv.fanotes.famd.inkJsonBytes
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.toJson
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Recovery copies are listed without reading them, open as new notes, and never change or replace anything. */
class RecoveryCopiesTest {
    private val now = "2026-12-01T08:00:00.000Z"
    private val dir = Files.createTempDirectory("fanotes-copies").toFile()
    private val recovery = NoteRecovery(dir)
    private val suffix = "(wiederhergestellt)"
    private val payload = parseJson(
        """{"schema":"fanotes-famd-v1","ink":{"strokes":[]},"pageStats":{"a":1},"textFields":[{"id":"tf-1","text":"Feld","x":0.1,"y":0.2,"page":1,"width":0.3,"fontSize":18}],"zukunft":{"x":1}}""",
    ) as JsonValue.Obj

    private fun ink(strokes: Int) = InkSession(newInkDocument("Notiz", "dots", now)).also { session ->
        for (i in 0 until strokes) {
            session.beginStroke()
            for (k in 0..20) session.addSample(StrokePoint(0.1 + k * 0.01, 0.1 + i * 0.02, k * 8.0, 0.6, 1.0, 2.0, "pen"))
            session.endStroke(StrokeStyle(color = "#2457d6"), now)
        }
    }.document

    private fun copyOf(path: String, markdown: String = "# Notiz\n\nText\n", strokes: Int = 5): RecoveryCopy {
        val file = recovery.write(path, markdown, ink(strokes), now, payload, recovery.newFile(path))
        return recovery.list().single { it.file == file }
    }

    /** Every file of the vault with its bytes. */
    private fun files(root: Path): Map<String, List<Byte>> = Files.walk(root).use { all ->
        all.filter { Files.isRegularFile(it) }.toList().associate { root.relativize(it).toString() to Files.readAllBytes(it).toList() }
    }

    private fun restore(store: NoteStore, root: Path, copy: RecoveryCopy) =
        restoreRecoveredWork(store, DirectoryVault(root), recovery.read(copy), suffix, "Unbekannte Notiz")

    @Test
    fun theListNamesEveryCopyOldAndNew() {
        assertEquals(emptyList(), NoteRecovery(File(dir, "fehlt")).list())
        val old = recovery.write("Schule/Notiz.md", "alt", ink(1), now)
        old.setLastModified(1_000_000)
        val own = copyOf("Schule/\"Bio\" ü.fanote")
        File(dir, "anderes.txt").writeText("x")
        val list = recovery.list()
        assertEquals(listOf(own.file, old), list.map { it.file })
        assertEquals(listOf("Schule/\"Bio\" ü.fanote", "Schule/Notiz.md"), list.map { it.path })
        assertTrue(list.all { it.complete && it.savedAt == now && it.size == it.file.length() })
    }

    @Test
    fun aHugeCopyIsListedFromItsStart() {
        // The file is mostly a hole: reading all of it would need 3 GB.
        val file = recovery.write("Gross.md", "Text", ink(1), now)
        java.io.RandomAccessFile(file, "rw").use { out -> out.setLength(3L shl 30); out.seek((3L shl 30) - 2); out.write("}\n".toByteArray()) }
        val copy = recovery.list().single()
        assertEquals("Gross.md", copy.path)
        assertEquals(3L shl 30, copy.size)
        assertTrue(copy.complete)
        assertEquals("3072.0 MB", recoverySizeLabel(copy.size))
        assertFailsWith<OutOfMemoryError> { recovery.read(copy) }
    }

    @Test
    fun damagedAndUnfinishedCopiesAreListedAsSuch() {
        val whole = copyOf("Schule/Notiz.md").file.readBytes()
        val cut = File(dir, "cut.json").also { it.writeBytes(whole.copyOf(whole.size / 2)) }
        val empty = File(dir, "empty.json").also { it.writeBytes(ByteArray(0)) }
        val zeros = File(dir, "zeros.json").also { it.writeBytes(ByteArray(5000)) }
        val headless = File(dir, "headless.json").also { it.writeBytes(ByteArray(40) + whole.copyOfRange(40, whole.size)) }
        val interrupted = File(dir, "a.json.tmp").also { it.writeBytes(whole.copyOf(whole.size - 9)); it.setLastModified(1_000_000) }
        val running = File(dir, "b.json.tmp").also { it.writeBytes(whole.copyOf(300)) }
        val byName = recovery.list().associateBy { it.file }
        assertEquals(6, byName.size)
        assertFalse(running in byName)
        for (file in listOf(cut, empty, zeros, headless, interrupted)) assertFalse(byName.getValue(file).complete, file.name)
        assertEquals("Schule/Notiz.md", byName.getValue(cut).path)
        assertNull(byName.getValue(headless).path)
        assertNull(byName.getValue(zeros).path)
    }

    @Test
    fun aCopyComesBackWholeAsANewNote() = inBothFormats { root, store ->
        val copy = copyOf("Schule/Notiz.md", "# Notiz\n\nText\n<!-- fanotes-ink:0f9a1c2e-1111-4222-8333-944455556666 -->\n")
        store.createMarkdown("Schule", "Notiz")
        store.createMarkdown("Schule", "Notiz $suffix")
        val before = files(root)
        val bytes = copy.file.readBytes()
        val restored = restore(store, root, copy)
        assertTrue(restored.complete)
        assertEquals("Notiz $suffix 2", titleOf(restored.path))
        assertTrue(restored.path.startsWith("Schule/"))
        val note = store.readNote(restored.path)
        assertSameStrokes(ink(5).strokes, note.document.strokes)
        assertTrue("Text" in note.markdown)
        assertNotEquals("0f9a1c2e-1111-4222-8333-944455556666", noteInkId(note.markdown))
        assertEquals("Feld", (note.payload.array("textFields")!!.items.single() as JsonValue.Obj).string("text"))
        assertNotNull(note.payload.obj("zukunft"))
        // Nothing that was there changed, and the copy stays.
        val after = files(root)
        for ((name, content) in before) assertEquals(content, after[name], name)
        assertContentEquals(bytes, copy.file.readBytes())
    }

    /** Its handwriting is only in the library record its ink line names; the copy holds that page plus what was drawn since. */
    @Test
    fun aCopyOfALibraryOnlyNoteGetsItsOwnInkIdAndTheRecordStays() = inBothFormats { root, store ->
        val id = "heft-1"
        val body = "# Heft\n\nText\n\n<!-- fanotes-ink:$id -->\n"
        val record = root.resolve(".fanotes/assets/$id.json")
        Files.createDirectories(record.parent)
        Files.write(record, inkJsonBytes(ink(3)))
        Files.write(root.resolve("Heft.md"), body.encodeToByteArray())
        assertEquals(3, store.readNote("Heft.md").document.strokes.size)
        val copy = copyOf("Heft.md", body)
        val before = files(root)
        val restored = restore(store, root, copy)
        assertTrue(restored.complete)
        assertSameStrokes(ink(5).strokes, store.readNote(restored.path).document.strokes)
        // As the app reads it after a restart: from the archive, not from the working copy of this run.
        if (isFanotePath(restored.path)) store.fanote!!.pack(restored.path)
        val note = NoteStore(DirectoryVault(root), fanote = workspace(DirectoryVault(root))).readNote(restored.path)
        assertSameStrokes(ink(5).strokes, note.document.strokes)
        val own = noteInkId(note.markdown)
        assertNotNull(own)
        assertEquals(own, note.inkId)
        assertFalse(own == id || own == ownInkId("Heft.md", id) || own == ownInkId(restored.path, id), own)
        // A further save of the new note does not go to the old record either.
        store.save(store.readNote(restored.path), ink(1), note.markdown, now)
        val after = files(root)
        for ((name, content) in before) assertEquals(content, after[name], name)
        assertEquals(3, store.readNote("Heft.md").document.strokes.size)
    }

    @Test
    fun aCopyOfAGoneFolderComesBackAtTheTop() = inBothFormats { root, store ->
        val restored = restore(store, root, copyOf("Weg/Tief/Notiz.md"))
        assertEquals("Notiz $suffix", titleOf(restored.path))
        assertFalse('/' in restored.path)
        assertFalse(Files.exists(root.resolve("Weg")))
    }

    @Test
    fun everyCutOffCopyGivesWhatStandsBeforeTheCut() {
        val whole = copyOf("Notiz.md").file.readBytes()
        val file = File(dir, "cut.json")
        var last = 0
        for (length in 0 until whole.size - 1 step 97) {
            file.writeBytes(whole.copyOf(length))
            val work = recovery.read(recovery.list().single { it.file == file })
            assertFalse(work.complete, "cut at $length")
            assertTrue(work.document.strokes.size >= last, "cut at $length")
            last = work.document.strokes.size
            for ((index, stroke) in work.document.strokes.withIndex()) assertEquals(ink(5).strokes[index].toJson().stringify(), stroke.toJson().stringify())
        }
        assertEquals(5, last)
    }

    @Test
    fun aDamagedCopyIsRestoredInPartAndSaysSo() = inBothFormats { root, store ->
        val copy = copyOf("Notiz.md")
        val bytes = copy.file.readBytes()
        // Damage inside the fourth stroke: the start and the end look fine.
        val at = Regex("\"points\"").findAll(bytes.toString(Charsets.ISO_8859_1)).elementAt(3).range.first
        copy.file.writeBytes(bytes.also { for (i in at until at + 30) it[i] = 0 })
        val restored = restore(store, root, recovery.list().single { it.file == copy.file })
        assertFalse(restored.complete)
        assertEquals(3, store.readNote(restored.path).document.strokes.size)
        copy.file.delete()
    }

    @Test
    fun aCopyWithNothingInItMakesNoNote() {
        val root = Files.createTempDirectory("fanotes-restore")
        val file = File(dir, "zeros.json").also { it.writeBytes(ByteArray(5000)) }
        assertFailsWith<NothingToRestoreException> { restore(NoteStore(DirectoryVault(root)), root, recovery.list().single()) }
        assertEquals(emptyMap(), files(root))
        assertTrue(file.exists())
    }

    @Test
    fun aCopyTooLargeForANoteLeavesNoHalfNote() {
        val root = Files.createTempDirectory("fanotes-restore")
        val document = ink(1).let { it.copy(extras = JsonValue.Obj(LinkedHashMap(it.extras.fields)).put("viel", jsonString("a".repeat(33 * 1024 * 1024)))) }
        recovery.write("Notiz.md", "Text", document, now)
        val copy = recovery.list().single()
        assertFailsWith<FamdTooLargeException> { restore(NoteStore(DirectoryVault(root)), root, copy) }
        assertEquals(emptyList(), files(root).keys.filter { !it.startsWith(".fanotes/history") })
        assertTrue(copy.file.exists())
    }

    @Test
    fun aPdfNoteComesBackWithItsPages() {
        val root = Files.createTempDirectory("fanotes-restore")
        val store = NoteStore(DirectoryVault(root))
        store.importPdf("", "Skript.pdf", FanoteTestVault.pdfBytes)
        val restored = restore(store, root, copyOf("Skript.pdf", ""))
        assertTrue(restored.complete)
        assertEquals("Skript $suffix.pdf", restored.path)
        assertContentEquals(FanoteTestVault.pdfBytes, Files.readAllBytes(root.resolve(restored.path)))
        assertEquals(5, store.readNote(restored.path).document.strokes.size)
        // Its PDF is gone: the ink still comes back, and the user hears that something is missing.
        val gone = restore(store, root, copyOf("Fort.pdf", ""))
        assertFalse(gone.complete)
        assertEquals(5, store.readNote(gone.path).document.strokes.size)
    }

    @Test
    fun aWorksheetIsCopiedForTheNewNote() {
        val root = Files.createTempDirectory("fanotes-restore")
        val store = NoteStore(DirectoryVault(root))
        val png = byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3)
        val sheet = store.storeWorksheet("Blatt.png", png, "image/png")
        val restored = restore(store, root, copyOf("Blatt.md", "# Blatt\n\n<!-- fanotes-worksheet:${sheet.id} -->\n"))
        assertTrue(restored.complete)
        val id = worksheetIdsFromMarkdown(store.readNote(restored.path).markdown).single()
        assertNotEquals(sheet.id, id)
        assertContentEquals(png, Files.readAllBytes(root.resolve(".fanotes/worksheets/$id.png")))
        assertFalse(restore(store, root, copyOf("Blatt.md", "<!-- fanotes-worksheet:weg -->\n")).complete)
    }

    @Test
    fun theHashOfThePdfIsAddedToAWholeCopy() {
        val hash = "0123456789abcdef".repeat(4)
        val path = "Schule/\",\"pdfSha256\":\"x.fanote"
        val file = recovery.write(path, "Text", ink(3), now, payload, recovery.newFile(path), NoteMark("2026-11-02T10:00:00.000Z", ""))
        file.setLastModified(1_700_000_000_000)
        val listed = recovery.list().single()
        assertEquals(now, listed.savedAt)
        assertEquals(path, listed.path)
        val before = recovery.read(listed)
        assertTrue(before.complete)
        assertTrue(before.mark!!.isPdf)
        assertNull(before.mark!!.hash)
        assertFalse(recovery.addPdfHash(file, "kein Hash"))
        assertTrue(recovery.addPdfHash(file, hash))
        assertEquals(listed, recovery.list().single(), "still the copy the user saw")
        val after = recovery.read(listed)
        assertTrue(after.complete)
        assertEquals(hash, after.mark!!.hash)
        assertEquals("2026-11-02T10:00:00.000Z", after.mark!!.created)
        assertEquals("Text", after.markdown)
        assertSameStrokes(before.document.strokes, after.document.strokes)
        // A copy that is gone is not made again, and one of an older version is left alone.
        assertTrue(recovery.delete(listed))
        assertFalse(recovery.addPdfHash(file, hash))
        assertFalse(file.exists())
        val old = copyOf("Alt.pdf")
        val bytes = old.file.readBytes()
        assertFalse(recovery.addPdfHash(old.file, hash))
        assertContentEquals(bytes, old.file.readBytes())
        assertNull(recovery.read(old).mark)
    }

    @Test
    fun onlyTheCopyTheUserSawIsDeleted() {
        val other = copyOf("Andere.md")
        val copy = copyOf("Notiz.md")
        recovery.write("Notiz.md", "neuer und länger", ink(6), now, payload, copy.file)
        assertFalse(recovery.delete(copy))
        assertTrue(copy.file.exists())
        assertTrue(recovery.delete(recovery.list().single { it.file == copy.file }))
        assertFalse(copy.file.exists())
        assertTrue(other.file.exists())
        val outside = Files.createTempFile("fanotes", ".json").toFile()
        assertFalse(recovery.delete(RecoveryCopy(outside, null, null, 0, outside.lastModified(), true)))
        assertTrue(outside.exists())
    }

    private fun style(stroke: InkStroke) = JsonValue.Obj(LinkedHashMap(stroke.toJson().fields).also { it.remove("points") }).stringify()

    /** Every stroke with every point; the .fanote format rounds places to about a hundred-thousandth of the page. */
    private fun assertSameStrokes(expected: List<InkStroke>, actual: List<InkStroke>) {
        assertEquals(expected.map { it.points.size }, actual.map { it.points.size })
        for ((want, got) in expected.zip(actual)) {
            assertEquals(style(want), style(got))
            for ((a, b) in want.points.zip(got.points)) {
                assertEquals(a.x, b.x, 2e-5)
                assertEquals(a.y, b.y, 2e-5)
                assertEquals(a.copy(x = 0.0, y = 0.0), b.copy(x = 0.0, y = 0.0))
            }
        }
    }

    private fun workspace(io: VaultIo) =
        FanoteWorkspace(io, Files.createTempDirectory("fanotes-work").toFile(), FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }))

    private fun inBothFormats(block: (Path, NoteStore) -> Unit) {
        for (archive in listOf(false, true)) {
            val root = Files.createTempDirectory("fanotes-restore")
            val io = DirectoryVault(root)
            block(root, NoteStore(io, fanote = workspace(io), newArchiveGenerator = { if (archive) FanoteTestVault.generator else null }))
        }
    }
}
