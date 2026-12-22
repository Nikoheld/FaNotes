package ch.fasrv.fanotes.vault

import kotlin.test.assertFailsWith
import ch.fasrv.fanotes.desk.InsertNote
import ch.fasrv.fanotes.desk.InsertedNote
import ch.fasrv.fanotes.desk.insertNote
import ch.fasrv.fanotes.desk.withInsertedNoteAgain
import ch.fasrv.fanotes.desk.withoutInsertedNote
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.vault.PendingInserts.Repaired
import java.io.File
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * The app is killed at every single write of an insertion, its undo and its redo: after the next start the note is
 * exactly what it was before, or complete. The disk is copied before each write; each copy is one kill.
 */
class PendingInsertsTest {
    private val base = Files.createTempDirectory("pending").toFile()
    private val root = File(base, "vault")
    private val work = File(base, "work")
    private val records = File(base, "records")
    private val states = ArrayList<File>()
    private var watching = false

    @AfterTest
    fun clean() {
        base.deleteRecursively()
        states.forEach(File::deleteRecursively)
    }

    private fun photograph() {
        if (watching) states += Files.createTempDirectory("state").toFile().also { base.copyRecursively(it, overwrite = true) }
    }

    private inner class Watched(private val inner: VaultIo) : VaultIo by inner {
        override fun write(path: String, bytes: ByteArray) { photograph(); inner.write(path, bytes); photograph() }
        override fun delete(path: String) { photograph(); inner.delete(path); photograph() }
        override fun move(from: String, to: String) { photograph(); inner.move(from, to); photograph() }
    }

    /** One run of the app over the folders. */
    private inner class App {
        val vault = Watched(DirectoryVault(root.toPath()))
        val pending = PendingInserts(records.also { it.mkdirs() }, Watched(DirectoryVault(records.toPath())))
        val workspace = FanoteWorkspace(vault, work, FanoteWorkspaceOptions(FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }, onProblem = { _, error -> throw error }))
        val store = NoteStore(FanoteOverlayIo(vault) { workspace }, deviceName = { "Tablet" }, fanote = workspace, pendingInserts = pending)
    }

    private fun setUp(target: String) {
        FanoteTestVault.build().toFile().copyRecursively(root)
        // The target has a box of its own, the source ink and a picture.
        val app = App()
        val id = FanoteTestVault.WORKSHEET_ID
        File(root, ".fanotes/worksheets/$id.json").writeText("""{"schemaVersion":1,"kind":"image","id":"$id","sourceRelativePath":".fanotes/worksheets/$id.png"}""")
        app.store.readNote("Bio/Zelle.md").let { app.store.save(it, it.document, "# Quelle\n\nText\n\n<!-- fanotes-worksheet:$id -->\n" + it.markdown) }
        if (isFanotePath(target)) File(root, target).writeBytes(newMarkdownFanote("Ziel", "# Ziel\n".toByteArray(), FanoteTestVault.generator, "2026-12-01T10:00:00.000Z"))
    }

    /** What the user would find in the note: its text, its ink, and that every picture it names is there. */
    private fun note(path: String): String {
        val app = App()
        app.workspace.recover()
        val note = app.store.readNote(path)
        val io = FanoteOverlayIo(app.vault) { app.workspace }
        assertTrue(note.worksheets.all { io.exists(".fanotes/worksheets/$it.json") && io.exists(".fanotes/worksheets/$it.png") }, "a picture of the note is missing")
        return "${note.markdown}\n${note.document.strokes.size} ${note.payload.array("textFields")?.items?.size ?: 0}"
    }

    private fun pictures() = File(root, ".fanotes/worksheets").list()!!.toSet()
    private fun restore(state: File) { base.deleteRecursively(); state.copyRecursively(base) }
    private fun keep(): File = Files.createTempDirectory("kept").toFile().also { base.copyRecursively(it, overwrite = true); states += it }

    /** Runs [step], then looks at every moment of it: without the repair at least one is neither before nor after. */
    private fun killedEverywhere(path: String, step: () -> Unit) {
        val start = keep()
        val before = note(path)
        val picturesBefore = pictures()
        restore(start)
        states.clear()
        watching = true
        step()
        watching = false
        val end = keep()
        states.remove(end)
        val after = note(path)
        val moments = states.toList()
        states.clear()
        var torn = 0
        val seen = HashMap<Repaired, Int>()
        for (moment in moments) {
            restore(moment)
            if (runCatching { note(path) }.getOrNull().let { it != before && it != after }) torn += 1
            restore(moment)
            App().pending.repair(DirectoryVault(root.toPath())).values.forEach { seen.merge(it, 1, Int::plus) }
            assertTrue(records.list()!!.none { it.endsWith(".json") }, "the record is gone")
            val now = note(path)
            assertTrue(now == before || now == after, "neither before nor after:\n$now")
            if (now == before && before != after) assertEquals(picturesBefore, pictures(), "a picture of the insertion stayed")
            // Killed again while it repairs: the next start finishes it.
            restore(moment)
            watching = true
            App().let { it.pending.repair(it.vault) }
            watching = false
            val repairs = states.toList()
            states.clear()
            for (again in repairs) {
                restore(again)
                App().pending.repair(DirectoryVault(root.toPath()))
                assertTrue(note(path).let { it == before || it == after })
                again.deleteRecursively()
            }
            moment.deleteRecursively()
        }
        assertTrue(moments.size >= 4, "only ${moments.size} moments")
        if (!isFanotePath(path)) assertTrue(torn > 0, "no kill tore the note: the test proves nothing")
        assertTrue(Repaired.FAILED !in seen && Repaired.UNREADABLE !in seen && Repaired.NEWER !in seen, "$seen")
        restore(end)
    }

    private fun walk(path: String) {
        setUp(path)
        lateinit var result: InsertedNote
        lateinit var before: InkDocument
        lateinit var bare: Pair<String, JsonValue.Obj>
        killedEverywhere(path) {
            val app = App()
            val open = app.store.readNote(path)
            before = open.document
            readInsertSource(app.store, app.vault, "Bio/Zelle.md", path, emptyList()).use { source ->
                result = insertNote(InsertNote(open.markdown, open.document, open.payload, emptyList()), source.note, { text -> text.split('\n').size * 27.5 })
                source.writeFiles(app.vault, result.worksheets) { app.pending.expect(path, it) }
            }
            app.pending.expect(path)
            app.store.save(open.copy(payload = result.payload), result.document, result.markdown, guardDisk = true)
        }
        killedEverywhere(path) {
            val app = App()
            val open = app.store.readNote(path)
            // The editor's text: a save adds the ink marker to the file only.
            bare = withoutInsertedNote(result.markdown, open.payload, result.placed)
            app.pending.expect(path)
            app.store.save(open.copy(payload = bare.second), before, bare.first, guardDisk = true)
        }
        killedEverywhere(path) {
            val app = App()
            val open = app.store.readNote(path)
            val again = withInsertedNoteAgain(bare.first, open.payload, result.placed)
            app.pending.expect(path)
            app.store.save(open.copy(payload = again.second), result.document, again.first, guardDisk = true)
        }
    }

    @Test fun aNoteInTheVault() = walk("Chemie/Säuren.md")
    @Test fun aNoteInAnArchive() = walk("Ziel.fanote")

    /** Stops a loose save between the ink and the text. */
    private fun torn(path: String): Pair<ByteArray, ByteArray> {
        setUp(path)
        val app = App()
        val open = app.store.readNote(path)
        val text = File(root, path).readBytes()
        app.pending.expect(path, listOf(".fanotes/worksheets/neu.png"))
        File(root, ".fanotes/worksheets/neu.png").writeText("neu")
        val ink = File(root, path.replace(".md", ".famd"))
        app.pending.saving(path, null, listOf(NoteFileChange(path.replace(".md", ".famd"), ink.takeIf { it.exists() }?.readBytes(), "neue Tinte".toByteArray()), NoteFileChange(path, text, "neuer Text".toByteArray())))
        ink.writeText("neue Tinte")
        assertEquals(path, open.path)
        return text to "neuer Text".toByteArray()
    }

    @Test
    fun aNewerEditIsNeverTouched() {
        val path = "Chemie/Säuren.md"
        torn(path)
        File(root, path).writeText("von einem anderen Gerät")
        assertEquals(mapOf(path to Repaired.NEWER), App().pending.repair(DirectoryVault(root.toPath())))
        assertEquals("von einem anderen Gerät", File(root, path).readText())
        assertEquals("neue Tinte", File(root, "Chemie/Säuren.famd").readText())
        assertTrue(File(root, ".fanotes/worksheets/neu.png").exists())
        assertEquals(0, records.list()!!.size)
    }

    @Test
    fun aLostCopyOrAnUnreadableRecordTouchesNothing() {
        val path = "Chemie/Säuren.md"
        val (text) = torn(path)
        records.listFiles()!!.first { ".1-" in it.name }.writeText("neuer Te")
        assertEquals(Repaired.UNREADABLE, App().pending.repair(DirectoryVault(root.toPath())).values.single())
        assertTrue(text.contentEquals(File(root, path).readBytes()))
        File(records, "kaputt.json").writeText("{")
        assertEquals(Repaired.UNREADABLE, App().pending.repair(DirectoryVault(root.toPath())).values.single())
        assertEquals(0, records.list()!!.size)
    }

    @Test
    fun whatCannotBeWrittenNowWaitsForTheNextStart() {
        val path = "Chemie/Säuren.md"
        torn(path)
        val full = object : VaultIo by DirectoryVault(root.toPath()) {
            override fun write(path: String, bytes: ByteArray): Unit = throw java.io.IOException("full")
        }
        assertEquals(Repaired.FAILED, App().pending.repair(full).values.single())
        assertEquals(Repaired.COMPLETED, App().pending.repair(DirectoryVault(root.toPath())).values.single())
        assertEquals("neuer Text", File(root, path).readText())
    }

    @Test
    fun aSaveThatFailedInTheMiddleAndWasTriedAgainIsCompleted() {
        val path = "Chemie/Säuren.md"
        val (text) = torn(path)
        val ink = "neue Tinte".toByteArray()
        val app = App()
        app.pending.expect(path)
        // The ink is there since the first try; the second is killed before its first file.
        app.pending.saving(path, null, listOf(NoteFileChange("Chemie/Säuren.famd", ink, "noch neuere Tinte".toByteArray()), NoteFileChange(path, text, "neuer Text".toByteArray())))
        assertEquals(Repaired.COMPLETED, App().pending.repair(DirectoryVault(root.toPath())).values.single())
        assertEquals("neuer Text", File(root, path).readText())
        assertEquals("noch neuere Tinte", File(root, "Chemie/Säuren.famd").readText())
        assertTrue(File(root, ".fanotes/worksheets/neu.png").exists())
    }

    @Test
    fun picturesStayWhenTheNoteWasRenamedOrItsEditIsInARecoveryCopy() {
        setUp("Alt.md")
        val picture = File(root, ".fanotes/worksheets/neu.png")
        fun left() { App().pending.expect("Alt.md", listOf(".fanotes/worksheets/neu.png")); picture.writeText("neu") }
        left()
        App().pending.repair(DirectoryVault(root.toPath())) { it == "Alt.md" }
        assertTrue(picture.exists())
        left()
        App().pending.repair(DirectoryVault(root.toPath()))
        assertFalse(picture.exists())
        left()
        File(root, "Alt.md").renameTo(File(root, "Neu.md"))
        App().pending.repair(DirectoryVault(root.toPath()))
        assertTrue(picture.exists())
    }

    @Test
    fun aSaveThatBeganBeforeTheUndoDoesNotEndItsProtection() {
        setUp("Alt.md")
        val pending = App().pending
        pending.expect("Alt.md")
        val first = pending.expected("Alt.md")
        pending.expect("Alt.md")
        pending.settled("Alt.md", first)
        assertTrue(pending.expected("Alt.md") != null)
        pending.settled("Alt.md", pending.expected("Alt.md"))
        assertTrue(pending.expected("Alt.md") == null)
    }

    /** A disk that takes [left] more files and then none, for the note and the journal alike. */
    private class Disk(var left: Int = Int.MAX_VALUE)
    private class Filling(private val inner: VaultIo, private val disk: Disk) : VaultIo by inner {
        override fun write(path: String, bytes: ByteArray) {
            if (disk.left-- <= 0) throw java.io.IOException("No space left on device")
            inner.write(path, bytes)
        }
    }

    /** The insertion's save on a disk that is full after [writes] files; [then] gets the app and the way to try again. */
    private fun fullAfter(path: String, writes: Int, then: (Disk, NoteStore, PendingInserts, () -> Unit) -> Unit): Boolean {
        base.deleteRecursively()
        setUp(path)
        val disk = Disk()
        val vault = Filling(DirectoryVault(root.toPath()), disk)
        val pending = PendingInserts(records.also { it.mkdirs() }, Filling(DirectoryVault(records.toPath()), disk))
        val workspace = FanoteWorkspace(vault, work, FanoteWorkspaceOptions(FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }))
        val io = FanoteOverlayIo(vault) { workspace }
        val store = NoteStore(io, deviceName = { "Tablet" }, fanote = workspace, pendingInserts = pending)
        val open = store.readNote(path)
        lateinit var result: InsertedNote
        readInsertSource(store, io, "Bio/Zelle.md", path, emptyList()).use { source ->
            result = insertNote(InsertNote(open.markdown, open.document, open.payload, emptyList()), source.note, { text -> text.split('\n').size * 27.5 })
            source.writeFiles(io, result.worksheets) { pending.expect(path, it) }
        }
        pending.expect(path)
        val save = { store.save(open.copy(payload = result.payload), result.document, result.markdown, guardDisk = true); Unit }
        disk.left = writes
        val failed = runCatching(save).isFailure
        if (failed) then(disk, store, pending, save)
        return failed
    }

    private fun assertWhole(path: String) {
        val now = note(path)
        assertTrue("# Quelle" in now && "# Ziel" in now || "# Quelle" in now && path.startsWith("Chemie"), now)
        assertEquals(1, File(root, path).parentFile!!.list()!!.count { it.startsWith(File(path).nameWithoutExtension) && it.endsWith(if (isFanotePath(path)) ".fanote" else ".md") }, "no conflict copy")
    }

    private fun aFullDisk(path: String) {
        var failures = 0
        for (writes in 0..40) {
            // Room again, and the autosave tries once more.
            val failed = fullAfter(path, writes) { disk, _, _, save ->
                disk.left = Int.MAX_VALUE
                save()
                assertWhole(path)
                assertTrue(records.list()!!.isEmpty())
            }
            if (!failed) break
            failures += 1
            // Room for only a little at a time: tries that fail again, then the app is killed.
            for (more in 0..6) fullAfter(path, writes) { disk, _, _, save ->
                disk.left = more
                if (runCatching(save).isFailure) {
                    disk.left = Int.MAX_VALUE
                    val kept = note(path)
                    App().pending.repair(DirectoryVault(root.toPath()))
                    val now = note(path)
                    assertTrue(now == kept || "# Quelle" in now, "after $writes+$more:\n$now")
                    // Whole, or no trace of it: never its ink without its text.
                    if ("# Quelle" in now) assertWhole(path) else assertTrue(now.endsWith("\n0 0"), now)
                }
            }
        }
        assertTrue(failures > 0)
    }

    @Test fun aSaveOnAFullDiskIsFinishedByTheNextTryInTheVault() = aFullDisk("Chemie/Säuren.md")
    @Test fun aSaveOnAFullDiskIsFinishedByTheNextTryInAnArchive() = aFullDisk("Ziel.fanote")

    @Test
    fun afterAFailedTryAnEditFromElsewhereStillBecomesAConflictCopy() {
        val path = "Chemie/Säuren.md"
        var writes = 0
        // The first number of files at which the ink is written and the text is not.
        var torn = false
        while (!torn && writes < 20) {
            fullAfter(path, writes++) { disk, _, _, save ->
                if ("neuer" !in File(root, path).readText() && "# Quelle" in File(root, "Chemie/Säuren.famd").takeIf { it.exists() }?.readText().orEmpty() && "# Quelle" !in File(root, path).readText()) {
                    torn = true
                    disk.left = Int.MAX_VALUE
                    File(root, path).writeText("von einem anderen Gerät")
                    assertFailsWith<NoteChangedOnDiskException> { save() }
                    assertEquals("von einem anderen Gerät", File(root, path).readText())
                }
            }
        }
        assertTrue(torn)
    }

    @Test
    fun aPictureThatAnotherNoteShowsIsNeverDeleted() {
        setUp("Alt.md")
        val linked = ".fanotes/assets/inserted/${ch.fasrv.fanotes.sync.sha256Hex(byteArrayOf(1, 2, 3))}.png"
        val cut = ".fanotes/assets/inserted/${"b".repeat(64)}.png"
        val named = ".fanotes/worksheets/0f9a1c2e-named.png"
        val archived = ".fanotes/worksheets/0f9a1c2e-archived.png"
        val unused = ".fanotes/worksheets/0f9a1c2e-unused.png"
        val app = App()
        app.pending.expect("Alt.md", listOf(linked, cut, named, archived, unused))
        for (path in listOf(linked, cut, named, archived, unused)) File(root, path).apply { parentFile.mkdirs() }.writeBytes(byteArrayOf(1, 2, 3))
        // Meanwhile: a note from a sync shows the linked picture, a conflict copy and an archive name sheets.
        File(root, "Vom Desktop.md").writeText("![x](/$linked)\n")
        File(root, "Alt (Konflikt).md").writeText("<!-- fanotes-worksheet:0f9a1c2e-named -->\n")
        File(root, "Alt (Konflikt Desktop 2026-12-01 10-00).fanote").writeBytes(newMarkdownFanote("Alt", "<!-- fanotes-worksheet:0f9a1c2e-archived -->\n".toByteArray(), FanoteTestVault.generator, "2026-12-01T10:00:00.000Z"))
        App().pending.repair(DirectoryVault(root.toPath()))
        assertTrue(File(root, linked).exists() && File(root, named).exists() && File(root, archived).exists())
        assertFalse(File(root, cut).exists(), "half a picture nobody can use")
        assertFalse(File(root, unused).exists())
        // A note that cannot be read may show any of them.
        App().pending.expect("Alt.md", listOf(unused))
        File(root, unused).writeBytes(byteArrayOf(1))
        File(root, "Alt (Konflikt Desktop 2026-12-01 10-01).fanote").writeBytes(byteArrayOf(1))
        App().pending.repair(DirectoryVault(root.toPath()))
        assertTrue(File(root, unused).exists())
        // Taking back an insertion that did not happen leaves a shared picture too.
        deleteInserted(DirectoryVault(root.toPath()), listOf(linked))
        assertTrue(File(root, linked).exists())
    }

    @Test
    fun theSearchForAUserOfThePicturesStaysInTheNotesFolder() {
        setUp("Alt.md")
        File(root, "Fach").mkdirs()
        repeat(20) { File(root, "Fach/N$it.md").writeText("Text\n") }
        val long = "Ein sehr langer Name ".repeat(12).trim()
        File(root, "Fach/$long.md").writeText("Text\n")
        val named = ".fanotes/worksheets/0f9a1c2e-named.png"
        val unused = ".fanotes/worksheets/0f9a1c2e-unused.png"
        App().pending.expect("Fach/$long.md", listOf(named, unused))
        for (path in listOf(named, unused)) File(root, path).apply { parentFile.mkdirs() }.writeBytes(byteArrayOf(1))
        val copy = ch.fasrv.fanotes.sync.conflictCopyPath("Fach/$long.md", "Tablet", java.time.Instant.parse("2026-12-01T10:00:00Z"))
        File(root, copy).writeText("<!-- fanotes-worksheet:0f9a1c2e-named -->\n")
        val read = ArrayList<String>()
        val inner = DirectoryVault(root.toPath())
        App().pending.repair(object : VaultIo by inner {
            override fun read(path: String): ByteArray? { read += path; return inner.read(path) }
            override fun walkFiles(): List<VaultEntry> = error("the whole vault is not walked")
        })
        assertTrue(File(root, named).exists())
        assertFalse(File(root, unused).exists())
        assertTrue(read.none { it.startsWith("Fach/N") }, read.toString())
    }
}
