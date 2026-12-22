package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.sha256Hex
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import java.io.File
import java.io.RandomAccessFile
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * A power cut (battery empty, forced restart) while a note is open: what was unpacked but not yet on the disk comes back
 * empty, short, zeroed or not at all, with its old size and time still recorded in session.json. None of that is an
 * edit: the archive keeps its content, and what the user did write is kept too.
 */
class FanotePowerCutTest {
    private enum class Damage { EMPTY, SHORT, ZEROS, HOLE, MISSING }

    private val note = "Alles.fanote"
    private val text = "Text.fanote"
    private val picture = "pictures/${FanoteTestVault.WORKSHEET_ID}.png"
    private val ink = "assets/0f9a1c2e-1111-4222-8333-944455556677.json"
    private val parts = listOf(ENTRY_DOCUMENT_PDF, ink, picture, ENTRY_SIDE_PAGES, ENTRY_NOTE_FAMD)

    private class Fixture(val root: Path, val work: File, val workspace: FanoteWorkspace, val problems: List<String>) {
        val overlay = FanoteOverlayIo(workspace.io) { workspace }
        val store = NoteStore(overlay, deviceName = { "Tablet" }, fanote = workspace)
        fun bytes(path: String): ByteArray = Files.readAllBytes(root.resolve(path))
        fun entries(path: String): Map<String, String> = openFanote(bytes(path)).use { a -> a.names.filter { it != "preview.pdf" }.associateWith { a.sha256Of(it) } }
        fun notes() = root.toFile().listFiles()!!.filter { it.name.endsWith(".fanote") }.map { it.name }.toSet()
        fun treeFile(path: String, entry: String): File = assertNotNull(workspace.sessionIfOpen(path)).treeFile(legacyPathOf(entry, "", path.removeSuffix(".fanote"), null)!!)
    }

    private val master: Path by lazy {
        val source = FanoteTestVault.build()
        check(FanoteMigration(DirectoryVault(source), Files.createTempDirectory("mig").toFile(), FanoteTestVault.generator, now = { 1_765_000_000_000L }).run().finished)
        val pdfNote = openFanote(Files.readAllBytes(source.resolve("Skript.fanote"))).readAll()
        val root = Files.createTempDirectory("fanote-cut")
        val random = java.util.Random(7)
        fun noise(size: Int) = ByteArray(size).also { random.nextBytes(it) }
        val entries = linkedMapOf(
            ENTRY_DOCUMENT_PDF to pdfNote.getValue(ENTRY_DOCUMENT_PDF),
            ENTRY_NOTE_FAMD to pdfNote.getValue(ENTRY_NOTE_FAMD),
            ENTRY_SIDE_PAGES to pdfNote.getValue(ENTRY_SIDE_PAGES),
            picture to noise(20_000),
            ink to """{"schemaVersion":1,"data":"${"ink ".repeat(5_000)}"}""".encodeToByteArray(),
        )
        Files.write(root.resolve(note), write(FanoteKind.PDF, entries))
        Files.write(root.resolve(text), write(FanoteKind.MARKDOWN, linkedMapOf(ENTRY_NOTE_MD to LONG_TEXT.encodeToByteArray(), picture to noise(20_000))))
        root
    }

    private fun write(kind: FanoteKind, entries: Map<String, ByteArray>) =
        writeFanote(FanoteWriteInput(kind = kind.id, title = "x", created = AT, modified = AT, generator = FanoteTestVault.generator, entries = entries)).bytes

    private fun fixture(root: Path = FanoteTestVault.copy(master), work: File = Files.createTempDirectory("fanote-work").toFile(), io: VaultIo = DirectoryVault(root)): Fixture {
        val problems = ArrayList<String>()
        val workspace = FanoteWorkspace(io, work, FanoteWorkspaceOptions(FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }, onProblem = { p, _ -> problems.add(p) }))
        return Fixture(root, work, workspace, problems)
    }

    /** The app starts again after the cut: a new process over the same folders. */
    private fun restart(before: Fixture) = fixture(before.root, before.work)

    /** Leaves [file] as a power cut does: the inode's time stays what it was when the file was written. */
    private fun damage(file: File, how: Damage) {
        val time = file.lastModified()
        when (how) {
            Damage.MISSING -> { assertTrue(file.delete()); return }
            Damage.EMPTY -> RandomAccessFile(file, "rw").use { it.setLength(0) }
            Damage.SHORT -> RandomAccessFile(file, "rw").use { it.setLength(it.length() / 3) }
            Damage.ZEROS -> file.length().toInt().let { size -> RandomAccessFile(file, "rw").use { it.write(ByteArray(size)) } }
            Damage.HOLE -> RandomAccessFile(file, "rw").use { raw ->
                val from = raw.length() / 8192 * 4096
                raw.seek(from)
                raw.write(ByteArray((raw.length() - from).toInt()))
            }
        }
        assertTrue(file.setLastModified(time))
    }

    private fun drawInk(f: Fixture) {
        val open = f.store.readNote(note)
        val session = InkSession(open.document).apply { fixedSheet = true }
        session.beginStroke()
        session.addSample(StrokePoint(0.4, 0.4, 1.0, 0.5, 0.0, 0.0, "pen"))
        session.addSample(StrokePoint(0.5, 0.5, 9.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#123456"), AT)
        f.store.save(open, session.document, open.markdown, AT, guardDisk = true)
    }

    private fun check(name: String, failures: MutableList<String>, body: () -> Unit) {
        try { body() } catch (error: Throwable) { failures.add("$name: ${error.message?.lineSequence()?.first()}") }
    }

    @Test
    fun anUneditedNoteKeepsItsArchiveWhateverThePowerCutLeft() {
        val failures = ArrayList<String>()
        for (part in parts) for (how in Damage.entries) check("$part $how", failures) {
            val first = fixture()
            first.workspace.open(note)
            val before = first.bytes(note)
            damage(first.treeFile(note, part), how)
            val second = restart(first)
            second.workspace.recover()
            assertContentEquals(before, second.bytes(note), "the archive was rewritten")
            assertEquals(setOf(note, text), second.notes())
            assertEquals(0, second.work.listFiles()!!.size)
        }
        assertEquals(emptyList(), failures)
    }

    @Test
    fun anEditedNoteKeepsTheEditAndGetsTheDamagedPartsBack() {
        val failures = ArrayList<String>()
        for (part in parts) for (how in Damage.entries) check("$part $how", failures) {
            val first = fixture()
            val original = first.entries(note)
            val edited = if (part == ENTRY_NOTE_FAMD) {
                // note.famd itself is damaged, the edit is in another file of the note.
                val side = ".fanotes/pdf-side/$note.famd"
                first.overlay.write(side, first.overlay.read(side)!! + "\n".encodeToByteArray())
                ENTRY_SIDE_PAGES
            } else {
                drawInk(first)
                ENTRY_NOTE_FAMD
            }
            val session = assertNotNull(first.workspace.sessionIfOpen(note))
            assertTrue(session.dirty)
            val editHash = sha256Hex(first.treeFile(note, edited).readBytes())
            assertTrue(editHash != original[edited])
            damage(first.treeFile(note, part), how)
            val second = restart(first)
            second.workspace.recover()
            val after = second.entries(note)
            assertEquals(original[part], after[part], "the damaged part went into the archive")
            assertEquals(editHash, after[edited], "the edit is missing")
            for (other in parts - part - edited) assertEquals(original[other], after[other], other)
            assertEquals(setOf(note, text), second.notes())
            assertEquals(0, second.work.listFiles()!!.size)
        }
        assertEquals(emptyList(), failures)
    }

    @Test
    fun openingTheNoteBeforeTheRecoveryShowsAndKeepsTheContentToo() {
        val failures = ArrayList<String>()
        for (how in Damage.entries) check("$how", failures) {
            val first = fixture()
            val original = first.entries(note)
            drawInk(first)
            damage(first.treeFile(note, ENTRY_DOCUMENT_PDF), how)
            val second = restart(first)
            second.workspace.open(note)
            assertEquals(original[ENTRY_DOCUMENT_PDF], sha256Hex(second.treeFile(note, ENTRY_DOCUMENT_PDF).readBytes()))
            assertIs<FanotePackResult.Written>(second.workspace.pack(note))
            assertEquals(original[ENTRY_DOCUMENT_PDF], second.entries(note)[ENTRY_DOCUMENT_PDF])
        }
        assertEquals(emptyList(), failures)
    }

    @Test
    fun aDamagedPartDoesNotGoOverANewerVersionFromSync() {
        val first = fixture()
        drawInk(first)
        val drawn = sha256Hex(first.treeFile(note, ENTRY_NOTE_FAMD).readBytes())
        // Sync put a version with another picture in place; the picture and the PDF of the working copy were lost.
        val newer = openFanote(first.bytes(note)).readAll().filterKeys { it != "preview.pdf" } + (picture to ByteArray(9_000) { 5 })
        first.workspace.io.write(note, write(FanoteKind.PDF, newer))
        damage(first.treeFile(note, picture), Damage.EMPTY)
        damage(first.treeFile(note, ENTRY_DOCUMENT_PDF), Damage.EMPTY)
        val second = restart(first)
        second.workspace.recover()
        val after = second.entries(note)
        assertEquals(sha256Hex(newer.getValue(picture)), after[picture])
        assertEquals(sha256Hex(newer.getValue(ENTRY_DOCUMENT_PDF)), after[ENTRY_DOCUMENT_PDF])
        assertEquals(drawn, after[ENTRY_NOTE_FAMD])
        assertEquals(setOf(note, text), second.notes())
    }

    @Test
    fun whatTheUserDeletedStaysDeleted() {
        // A picture.
        val first = fixture()
        first.workspace.open(note)
        first.overlay.delete(".fanotes/worksheets/${FanoteTestVault.WORKSHEET_ID}.png")
        val second = restart(first)
        second.workspace.recover()
        assertFalse(picture in second.entries(note))
        // All the text, and the end of the text.
        for (left in listOf("", LONG_TEXT.take(5_000))) {
            val typed = fixture()
            val open = typed.store.readNote(text)
            typed.store.save(open, open.document, left, AT, guardDisk = true)
            val after = restart(typed)
            after.workspace.recover()
            assertEquals(left.trim(), openFanote(after.bytes(text)).readText(ENTRY_NOTE_MD).trim())
            assertEquals(setOf(note, text), after.notes())
        }
    }

    @Test
    fun anEditSavedJustBeforeTheCutIsKeptEvenWithoutItsMark() {
        // The save reached the disk, the mark in session.json did not.
        val first = fixture()
        first.workspace.open(text)
        val record = File(assertNotNull(first.workspace.sessionIfOpen(text)).dir, "session.json")
        val clean = record.readBytes()
        val open = first.store.readNote(text)
        Thread.sleep(20)
        first.store.save(open, open.document, "Neu geschrieben", AT, guardDisk = true)
        record.writeBytes(clean)
        val second = restart(first)
        second.workspace.recover()
        assertTrue(openFanote(second.bytes(text)).readText(ENTRY_NOTE_MD).contains("Neu geschrieben"))
        assertEquals(setOf(note, text), second.notes())
    }

    /**
     * Normal saves, then the app is killed (every file is whole) around each write of session.json. A save replaces the
     * file whatever it has in common with the one before: never a conflict copy, never a lost edit.
     */
    @Test
    fun aKillAroundTheRecordOfANormalSaveKeepsTheSaveAndMakesNoCopy() {
        val contents = openFanote(Files.readAllBytes(master.resolve(note))).readAll()
        val old = contents.getValue(picture)
        val saves = mapOf<String, Map<String, ByteArray?>>(
            "only the end of the file" to mapOf(ENTRY_SIDE_PAGES to contents.getValue(ENTRY_SIDE_PAGES) + "\n".encodeToByteArray()),
            "a picture with blocks of zeros" to mapOf(picture to old.copyOf().also { it.fill(0, 4_096, 12_288) }),
            "the beginning of the one before" to mapOf(picture to old.copyOf(4_096), ink to contents.getValue(ink).copyOf(5_000)),
            "a new picture" to mapOf("pictures/0f9a1c2e-1111-4222-8333-944455550000.png" to ByteArray(3) { 1 }),
            "a removed picture" to mapOf(picture to null),
        )
        val failures = ArrayList<String>()
        for ((what, change) in saves) for (kill in listOf("before the mark", "after the mark", "before the next mark", "before the record of a pack", "after a pack")) {
            check("$what, $kill", failures) {
                val first = fixture()
                val original = first.entries(note)
                first.workspace.open(note)
                val session = assertNotNull(first.workspace.sessionIfOpen(note))
                val record = File(session.dir, "session.json")
                fun save(values: Map<String, ByteArray?>) = values.forEach { (entry, bytes) ->
                    val target = legacyPathOf(entry, "", "Alles", null)!!
                    if (bytes == null) session.treeIo.delete(target) else session.treeIo.write(target, bytes)
                }
                Thread.sleep(5)
                var left = record.readBytes()
                if (kill == "before the next mark") {
                    save(mapOf(picture to ByteArray(9_000) { 3 }))
                    first.workspace.markEdited(session)
                    left = record.readBytes()
                    Thread.sleep(5)
                }
                save(change)
                // A removal writes the record itself, before the file goes; nothing else has to follow.
                if (null in change.values) left = record.readBytes()
                if (kill != "before the mark" && kill != "before the next mark") {
                    first.workspace.markEdited(session)
                    left = record.readBytes()
                }
                if (kill.endsWith("a pack")) assertIs<FanotePackResult.Written>(first.workspace.pack(note))
                if (kill == "after a pack") left = record.readBytes()
                record.writeBytes(left)
                val second = restart(first)
                second.workspace.recover()
                assertEquals(setOf(note, text), second.notes())
                val wanted = original + (if (kill == "before the next mark") mapOf(picture to ByteArray(9_000) { 3 }) + change else change).mapValues { it.value?.let(::sha256Hex) }
                assertEquals(wanted.filterValues { it != null }, second.entries(note).toMap<String, String?>())
                assertEquals(0, second.work.listFiles()!!.size)
            }
        }
        assertEquals(emptyList(), failures)
    }

    @Test
    fun aRemovalIsWrittenDownBeforeTheFileGoes() {
        val root = FanoteTestVault.copy(master)
        val id = FanoteTestVault.WORKSHEET_ID
        val sheet = "pictures/$id.json"
        // A worksheet as the app stores it: the picture and the record that names it.
        val entries = openFanote(Files.readAllBytes(root.resolve(note))).use { it.readAll() } - "preview.pdf" +
            (sheet to """{"schemaVersion":1,"kind":"image","id":"$id","sourceRelativePath":".fanotes/worksheets/$id.png"}""".encodeToByteArray())
        Files.write(root.resolve(note), write(FanoteKind.PDF, entries))
        val first = fixture(root)
        first.workspace.open(note)
        val session = assertNotNull(first.workspace.sessionIfOpen(note))
        assertTrue(first.treeFile(note, picture).exists())
        // The editor's own way: the worksheet is deleted through the store of the working copy, with no save after it.
        session.store.deleteWorksheet(id)
        assertFalse(first.treeFile(note, picture).exists())
        val second = restart(first)
        second.workspace.recover()
        assertEquals(entries.keys - picture - sheet, second.entries(note).keys)
        assertEquals(setOf(note, text), second.notes())
        assertEquals(0, second.work.listFiles()!!.size)
    }

    @Test
    fun contentNobodyCanExplainIsKeptBesideTheNote() {
        val first = fixture()
        first.workspace.open(note)
        val before = first.bytes(note)
        val file = first.treeFile(note, picture)
        val time = file.lastModified()
        file.writeBytes(ByteArray(20_000) { 9 })
        file.setLastModified(time)
        val second = restart(first)
        assertIs<FanotePackResult.Conflict>(second.workspace.recover()[note])
        assertContentEquals(before, second.bytes(note))
        val copy = (second.notes() - setOf(note, text)).single()
        assertEquals(sha256Hex(ByteArray(20_000) { 9 }), second.entries(copy)[picture])
        assertEquals(0, second.work.listFiles()!!.size)
    }

    @Test
    fun aDamagedPartWithoutAnArchiveKeepsTheWorkingCopy() {
        val first = fixture()
        drawInk(first)
        val dir = assertNotNull(first.workspace.sessionIfOpen(note)).dir
        damage(first.treeFile(note, ENTRY_DOCUMENT_PDF), Damage.EMPTY)
        Files.delete(first.root.resolve(note))
        val second = restart(first)
        second.workspace.recover()
        assertEquals(setOf(text), second.notes(), "no blank note is written")
        assertTrue(File(dir, "session.json").isFile)
        assertEquals(listOf(note), second.problems)
    }

    @Test
    fun aCrashWhileTheArchiveIsWrittenLeavesTheOldOne() {
        val root = FanoteTestVault.copy(master)
        val io = DirectoryVault(root)
        val first = fixture(root, io = io)
        val before = first.bytes(note)
        drawInk(first)
        io.afterTempWrite = { if (it.parent == root) throw java.io.IOException("cut") }
        assertTrue(runCatching { first.workspace.pack(note) }.isFailure)
        assertContentEquals(before, first.bytes(note))
        // A temp file that did not reach the disk whole is never moved over the note.
        io.afterTempWrite = { if (it.parent == root) RandomAccessFile(it.toFile(), "rw").use { raw -> raw.setLength(100) } }
        assertTrue(runCatching { first.workspace.pack(note) }.isFailure)
        assertContentEquals(before, first.bytes(note))
        io.afterTempWrite = null
        val second = restart(first)
        assertIs<FanotePackResult.Written>(second.workspace.recover()[note])
    }

    private companion object {
        const val AT = "2026-12-01T08:00:00.000Z"
        val LONG_TEXT = (1..1_000).joinToString("\n") { "Zeile $it" }
    }
}
