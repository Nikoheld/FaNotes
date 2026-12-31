package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.parseJson
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertTrue

/**
 * The guarantees around a shared name (FANOTE_FORMAT.md 11.3, 11.6): the copy comes before the change or there is no
 * change, nothing is written over, a kill at any point loses no stroke and shows none on the PDF that may not be its own,
 * and a note that shares no name costs no read. Synthetic data only.
 */
class FamdOwnerSafetyTest {
    private val now = "2026-12-28T08:00:00.000Z"

    private fun famd(text: String, layout: Boolean = false): ByteArray {
        val payload = emptyFamdPayload(now)
        val pin = if (layout) ""","pdfLayout":{"column":760,"top":20,"gap":14,"border":1}""" else ""
        payload.fields["ink"] = parseJson(
            """{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now"$pin,
              "strokes":[{"id":"s1","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}]}""",
        )
        return serializeFamd(text, payload).encodeToByteArray()
    }

    /** A typed note, a PDF and a file without layout: unclear (step 10). */
    private val unclear = famd("")

    private class Killed : Error()

    /** Lets [allowed] changes of the vault through and fails the one after them; a later call fails too, as a dead process does. */
    private class Dying(val inner: VaultIo, var allowed: Int) : VaultIo by inner {
        var changes = 0
        private fun step() {
            if (changes >= allowed) throw Killed()
            changes += 1
        }
        override fun write(path: String, bytes: ByteArray) { step(); inner.write(path, bytes) }
        override fun writeStream(path: String, input: java.io.InputStream, maxBytes: Long): Long { step(); return inner.writeStream(path, input, maxBytes) }
        override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) { step(); inner.writeVerified(path, open, size, sha256) }
        override fun delete(path: String) { step(); inner.delete(path) }
        override fun move(from: String, to: String) { step(); inner.move(from, to) }
        override fun mkdir(path: String) { step(); inner.mkdir(path) }
    }

    private fun vault(files: Map<String, ByteArray>): Path = Files.createTempDirectory("famd-safety").also { root ->
        for ((name, bytes) in files) Files.write(root.resolve(name), bytes)
    }

    private fun shared(famd: ByteArray = unclear) = vault(mapOf("X.md" to "# Made-up text\n".encodeToByteArray(), "X.pdf" to FanoteTestVault.pdfBytes, "X.famd" to famd))

    private fun DirectoryVault.files() = walkFiles().map { it.path }.sorted()
    private fun DirectoryVault.holds(bytes: ByteArray) = walkFiles().filter { it.path.endsWith(".famd") }.map { it.path }
        .filter { read(it)!!.contentEquals(bytes) }

    private val operations: Map<String, (NoteStore) -> Unit> = linkedMapOf(
        "rename the note" to { it.rename("X.md", "Y"); Unit },
        "move the note" to { it.moveEntry("X.md", "Ziel"); Unit },
        "delete the note" to { it.delete("X.md") },
        "trash the note" to { it.trashEntry("X.md", "t1", now); Unit },
        "rename the PDF" to { it.rename("X.pdf", "Y"); Unit },
        "move the PDF" to { it.moveEntry("X.pdf", "Ziel"); Unit },
    )

    /**
     * Killed before each change in turn: the bytes of the `.famd` are still in a file (the delete the user asked for keeps
     * the copy), and it never stands alone beside the PDF while its note has left, unless the copy is there.
     */
    @Test
    fun aKillAtEveryPointKeepsTheHandwriting() {
        var killed = 0
        for ((name, operation) in operations) {
            for (allowed in 0..40) {
                val root = shared()
                val disk = DirectoryVault(root)
                disk.mkdir("Ziel")
                val dying = Dying(disk, allowed)
                val finished = try {
                    operation(NoteStore(dying))
                    true
                } catch (_: Killed) {
                    false
                }
                val kept = disk.holds(unclear) + listOf(".fanotes/trash/t1/X.famd").filter { disk.exists(it) }
                assertTrue(kept.isNotEmpty(), "$name after $allowed changes: ${disk.files()}")
                // Once anything left its place, the copy of the file as it was is there.
                if (name != "rename the PDF" && name != "move the PDF") {
                    val noteLeft = !disk.exists("X.md")
                    if (noteLeft) assertTrue(disk.files().any { it.startsWith("X (Konflikt ") }, "$name after $allowed: ${disk.files()}")
                }
                root.toFile().deleteRecursively()
                if (finished) break
                killed += 1
                assertTrue(allowed < 40, "$name never finished")
            }
        }
        assertTrue(killed >= 12, "$killed points")
    }

    /** Beside a PDF the file moves before its note or PDF, so a kill between the two never hands it to the other one. */
    @Test
    fun aKillBetweenTheTwoMovesNeverLeavesTheFileToTheOtherOne() {
        // The note's own file (it has its ink line): renaming the note.
        val note = "# Made-up text\n<!-- fanotes-ink:ink-note -->\n"
        val own = famd(note)
        for (allowed in 0..4) {
            val root = vault(mapOf("X.md" to note.encodeToByteArray(), "X.pdf" to FanoteTestVault.pdfBytes, "X.famd" to own))
            val disk = DirectoryVault(root)
            runCatching { NoteStore(Dying(disk, allowed)).rename("X.md", "Y") }.exceptionOrNull()?.let { if (it !is Killed) throw it }
            // X.famd beside X.pdf without X.md would be drawn on the PDF.
            assertTrue(!disk.exists("X.famd") || disk.exists("X.md"), "after $allowed: ${disk.files()}")
            assertEquals(1, disk.holds(own).size, "after $allowed: ${disk.files()}")
            root.toFile().deleteRecursively()
        }
        // The PDF's own file: renaming the PDF.
        val pdfs = famd("", layout = true)
        for (allowed in 0..4) {
            val root = shared(pdfs)
            val disk = DirectoryVault(root)
            runCatching { NoteStore(Dying(disk, allowed)).rename("X.pdf", "Y") }.exceptionOrNull()?.let { if (it !is Killed) throw it }
            // X.famd beside X.md without X.pdf would be the note's.
            assertTrue(!disk.exists("X.famd") || disk.exists("X.pdf"), "after $allowed: ${disk.files()}")
            assertEquals(1, disk.holds(pdfs).size, "after $allowed: ${disk.files()}")
            root.toFile().deleteRecursively()
        }
    }

    /**
     * The sync hears of the change before anything is looked at. What it still replaced until then is what gets copied
     * and moved, not the file of a look before.
     */
    @Test
    fun theCopyIsOfTheBytesThatLeave() {
        val newer = famd("<!-- fanotes-ink:newer -->\n")
        for ((name, operation) in operations.filterKeys { it.endsWith("the note") }) {
            val root = shared()
            val disk = DirectoryVault(root)
            disk.mkdir("Ziel")
            val store = NoteStore(disk, changes = object : NoteChanges {
                override fun going(paths: List<String>) { disk.write("X.famd", newer) }
                override fun gone(paths: List<String>) = Unit
                override fun stayed(paths: List<String>) = Unit
            })
            operation(store)
            val hash = java.security.MessageDigest.getInstance("SHA-256").digest(newer).joinToString("") { "%02x".format(it) }.take(8)
            assertTrue("X (Konflikt $hash).famd" in disk.holds(newer), "$name: ${disk.files()}")
            assertTrue(disk.holds(unclear).isEmpty(), "$name copied what was there before: ${disk.files()}")
        }
    }

    /** An old note keeps its drawing inside the `.md`: a copy of it has it, with and without a `.famd` of the PDF beside. */
    @Test
    fun aCopyOfAnOldNoteKeepsTheDrawingInItsText() {
        val embedded = famd("# Made-up text\n")
        val pdfsFile = famd("<!-- fanotes-ink:pdf -->\n", layout = true)
        for (files in listOf(emptyMap(), mapOf("X.famd" to pdfsFile))) {
            val disk = DirectoryVault(vault(mapOf("X.md" to embedded, "X.pdf" to FanoteTestVault.pdfBytes) + files))
            val store = NoteStore(disk)
            val copy = store.duplicateNote("X.md", now)
            assertEquals(1, store.readNote(copy).document.strokes.size, "beside ${files.keys}: ${disk.files()}")
            if (files.isNotEmpty()) assertTrue(disk.read("X.famd")!!.contentEquals(pdfsFile))
        }
    }

    @Test
    fun withoutItsCopyThereIsNoChange() {
        for ((name, operation) in operations) {
            val root = shared()
            val disk = DirectoryVault(root)
            disk.mkdir("Ziel")
            val before = disk.files()
            val full = object : VaultIo by disk {
                override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Unit =
                    throw java.io.IOException("No space left")
            }
            assertFails(name) { operation(NoteStore(full)) }
            assertEquals(before, disk.files(), name)
            root.toFile().deleteRecursively()
        }
    }

    /** A copy that reads back other than it was written stops the change too. */
    @Test
    fun aCopyThatCameOutShortStopsTheChange() {
        val root = shared()
        val disk = DirectoryVault(root)
        val short = object : VaultIo by disk {
            override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) =
                disk.write(path, open().readBytes().copyOf(10))
        }
        assertFails { NoteStore(short).rename("X.md", "Y") }
        assertTrue(disk.exists("X.md") && disk.read("X.famd")!!.contentEquals(unclear), "${disk.files()}")
        root.toFile().deleteRecursively()
    }

    @Test
    fun aFileOfTheCopysNameWithOtherBytesIsNotWrittenOver() {
        val hash = streamSha256(unclear.inputStream()).first
        val other = "somebody else's".encodeToByteArray()
        val root = shared()
        val disk = DirectoryVault(root)
        disk.write("X (Konflikt ${hash.take(8)}).famd", other)
        NoteStore(disk).rename("X.md", "Y")
        assertTrue(disk.read("X (Konflikt ${hash.take(8)}).famd")!!.contentEquals(other))
        assertTrue(disk.read("X (Konflikt $hash).famd")!!.contentEquals(unclear))
        // The same file kept twice is one copy.
        disk.write("X.famd", unclear)
        disk.delete("Y.famd")
        disk.delete("Y.md")
        disk.write("X.md", "# Made-up text\n".encodeToByteArray())
        NoteStore(disk).rename("X.md", "Y")
        assertEquals(2, disk.files().count { it.startsWith("X (Konflikt ") })
        root.toFile().deleteRecursively()
    }

    /** What is read and written of each file, listings left out. */
    private class Counting(val inner: VaultIo) : VaultIo by inner {
        val reads = ArrayList<String>()
        val writes = ArrayList<String>()
        override fun read(path: String) = inner.read(path).also { reads += path }
        override fun readHead(path: String, maxBytes: Int) = inner.readHead(path, maxBytes).also { reads += path }
        override fun openInput(path: String) = inner.openInput(path).also { reads += path }
        override fun openSource(path: String) = inner.openSource(path).also { reads += path }
        override fun write(path: String, bytes: ByteArray) { writes += path; inner.write(path, bytes) }
        override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) { writes += path; inner.writeVerified(path, open, size, sha256) }
    }

    /** A note that shares its name with no PDF: nothing is read or written that was not before (11.3). */
    @Test
    fun aNoteOfItsOwnIsNotReadForTheQuestion() {
        val text = "# Made-up text\n".encodeToByteArray()
        fun counted(files: Map<String, ByteArray>, operation: (NoteStore, VaultIo) -> Unit): Counting {
            val root = vault(files)
            val disk = DirectoryVault(root)
            disk.mkdir("Ziel")
            val counting = Counting(disk)
            operation(NoteStore(counting), counting)
            root.toFile().deleteRecursively()
            return counting
        }
        for ((name, files) in listOf("without a .famd" to mapOf("X.md" to text), "a PDF alone" to mapOf("X.pdf" to FanoteTestVault.pdfBytes, "X.famd" to unclear))) {
            val path = if ("X.md" in files) "X.md" else "X.pdf"
            for (operation in listOf<(NoteStore) -> Unit>({ it.rename(path, "Y") }, { it.moveEntry(path, "Ziel") }, { it.delete(path) })) {
                val seen = counted(files) { store, _ -> operation(store) }
                assertEquals(emptyList(), seen.reads, "$name $path")
                assertEquals(emptyList(), seen.writes, "$name $path")
            }
            val sharing = counted(files) { _, io -> looseContentFiles(io, path) }
            assertEquals(emptyList(), sharing.reads, "$name share")
        }
        // With a .famd and no PDF, only that file says whether it was made on one: one read of it, for a rename, move or deletion.
        for (operation in listOf<(NoteStore) -> Unit>({ it.rename("X.md", "Y") }, { it.moveEntry("X.md", "Ziel") }, { it.delete("X.md") })) {
            val seen = counted(mapOf("X.md" to text, "X.famd" to unclear)) { store, _ -> operation(store) }
            assertEquals(listOf("X.famd"), seen.reads)
            assertEquals(emptyList(), seen.writes)
        }
        // Opening asks nothing, and a save of a note that names its drawing neither: with and without a PDF of the name, only
        // its own two files are read, and as often as before.
        fun saving(files: Map<String, ByteArray>): Pair<List<String>, List<String>> {
            val seen = counted(files) { store, _ ->
                val note = store.readNote("X.md")
                store.save(note, note.document, "# Other\n" + note.markdown, now)
            }
            return seen.reads.filterNot { it.startsWith(".fanotes/") } to seen.writes.filterNot { it.startsWith(".fanotes/") }
        }
        val named = "# Made-up text\n<!-- fanotes-ink:ink-note -->\n"
        val own = mapOf("X.md" to named.encodeToByteArray(), "X.famd" to famd(named))
        val both = listOf("X.famd", "X.md")
        assertEquals(both + both to both, saving(own))
        assertEquals(both + both to both, saving(own + ("X.pdf" to FanoteTestVault.pdfBytes)))
        // Beside a PDF whose file it may be, the words go into the text file alone (11.6).
        assertEquals(listOf("X.md"), saving(mapOf("X.md" to text, "X.famd" to unclear, "X.pdf" to FanoteTestVault.pdfBytes)).second)
    }

    // ---- the conversion ------------------------------------------------------------------------------------------------

    private fun migration(io: VaultIo, work: Path, checkpoint: (MigrationItem) -> Unit = {}) =
        FanoteMigration(io, work.toFile(), FanoteTestVault.generator, deviceName = { "Test" }).also { it.checkpoint = checkpoint }

    private fun archiveFamd(io: VaultIo, path: String): ByteArray? =
        openVaultFanote(io, path)?.use { if (ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD in it.names) it.read(ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD) else null }

    /** The answer is formed again while converting: planned for the PDF, the note claims the file before it is written. */
    @Test
    fun aFileThatTurnsOutToBeTheNotesWhileConvertingGoesToTheNote() {
        val pdfs = famd("", layout = true)
        val notes = famd("<!-- fanotes-ink:ink-note -->\n")
        val root = shared(pdfs)
        val disk = DirectoryVault(root)
        val work = Files.createTempDirectory("famd-safety-work")
        var edited = false
        val report = migration(disk, work) { item ->
            // Another device's save arrives once the first archive is written: the note now mirrors the file.
            if (!edited && item.state == MigrationItemState.WRITTEN && item.main == "X.pdf") {
                edited = true
                disk.write("X.md", "<!-- fanotes-ink:ink-note -->\n".encodeToByteArray())
                disk.write("X.famd", notes)
            }
        }.run()
        assertTrue(edited)
        assertTrue(report.finished, "$report")
        val archives = disk.files().filter { it.endsWith(".fanote") }
        fun of(kind: ch.fasrv.fanotes.fanote.FanoteKind) = archives.single { path -> openVaultFanote(disk, path)!!.use { it.kind } == kind }
        // The note has the file it claims; the PDF keeps the one that was its own until then, and nothing of the new one.
        assertEquals(2, archives.size, "$archives")
        assertTrue(archiveFamd(disk, of(ch.fasrv.fanotes.fanote.FanoteKind.MARKDOWN)).contentEquals(notes), "${disk.files()}")
        assertTrue(archiveFamd(disk, of(ch.fasrv.fanotes.fanote.FanoteKind.PDF)).contentEquals(pdfs), "${disk.files()}")
        root.toFile().deleteRecursively()
        work.toFile().deleteRecursively()
    }

    /** It becomes unclear between the plan and the conversion: nothing of the name is converted, and it is listed. */
    @Test
    fun aNameThatBecomesUnclearWhileConvertingIsLeftAsItIs() {
        // Without a sign, and with the note's claim against the sign of the PDF.
        for ((text, becomes) in listOf("# Made-up text\n" to unclear, "<!-- fanotes-ink:ink-note -->\n".let { it to famd(it, layout = true) })) {
            val root = shared(famd("", layout = true))
            val disk = DirectoryVault(root)
            disk.write("Z.md", "# Another\n".encodeToByteArray())
            val work = Files.createTempDirectory("famd-safety-work")
            var edited = false
            val report = migration(disk, work) { item ->
                if (!edited && item.main == "X.pdf" && item.state == MigrationItemState.WRITTEN) {
                    edited = true
                    disk.write("X.md", text.encodeToByteArray())
                    disk.write("X.famd", becomes)
                }
            }.run()
            assertTrue(edited)
            assertTrue(disk.read("X.famd")!!.contentEquals(becomes), "${disk.files()}")
            assertTrue(disk.exists("X.md") && disk.exists("X.pdf"), "${disk.files()}")
            assertTrue(report.failed.any { it.first.startsWith("X.") && "not certain" in it.second }, "$report")
            assertTrue(disk.exists("Z.fanote"), "another name does not wait")
            root.toFile().deleteRecursively()
            work.toFile().deleteRecursively()
        }
    }

    @Test
    fun anUnclearNameIsNotPlannedAndTheOthersDoNotWait() {
        val root = shared()
        val disk = DirectoryVault(root)
        disk.write("Z.md", "# Another\n".encodeToByteArray())
        val work = Files.createTempDirectory("famd-safety-work")
        val report = migration(disk, work).run()
        assertTrue(disk.exists("X.md") && disk.exists("X.pdf") && disk.read("X.famd")!!.contentEquals(unclear), "${disk.files()}")
        assertTrue(disk.exists("Z.fanote"))
        assertEquals(listOf("X.md", "X.pdf"), report.failed.map { it.first }.sorted())
        root.toFile().deleteRecursively()
        work.toFile().deleteRecursively()
    }
}
