package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import java.io.IOException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.FileTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The moment the old files go: what happens between the last look and the delete, and before a run that goes on there. */
class FanoteMigrationRemovalTest {
    private val time = FileTime.fromMillis(1_760_000_000_000L)

    private fun put(root: Path, path: String, bytes: ByteArray) {
        Files.write(root.resolve(path), bytes)
        Files.setLastModifiedTime(root.resolve(path), time)
    }

    private fun vault(vararg files: Pair<String, ByteArray>): Path =
        Files.createTempDirectory("fanote-removal").also { root -> for ((path, bytes) in files) put(root, path, bytes) }

    private fun migration(io: VaultIo, hooks: MigrationSyncHooks = object : MigrationSyncHooks {}, at: (MigrationItem) -> Unit = {}) =
        FanoteMigration(io, Files.createTempDirectory("removal-work").toFile(), FanoteTestVault.generator, now = { 1_765_000_000_000L }, hooks = hooks, busyWaitMs = 0, checkpoint = at)

    /** Runs [action] once, while the sync is told that [path] goes. */
    private fun whileTold(path: String, action: () -> Unit) = object : MigrationSyncHooks {
        var done = false
        override fun legacyRemoved(legacy: String, archive: String) { if (legacy == path && !done) { done = true; action() } }
    }

    private fun names(root: Path) = DirectoryVault(root).walkFiles().map { it.path }.filter { !it.startsWith(".") }.sorted()

    private fun texts(root: Path) = names(root).filter(::isFanotePath).mapNotNull { path ->
        runCatching { openFanote(Files.readAllBytes(root.resolve(path))).use { it.readText(ENTRY_NOTE_MD) } }.getOrNull()
    }

    @Test
    fun aTextSavedWhileTheSyncIsToldIsNotDeleted() {
        val root = vault("A.md" to "# old\n".encodeToByteArray())
        val io = DirectoryVault(root)
        migration(io, whileTold("A.md") { put(root, "A.md", "# newer\n".encodeToByteArray()) }).run()
        migration(io).run()
        assertEquals(listOf("A.fanote"), names(root))
        assertEquals(listOf("# newer\n"), texts(root))
    }

    @Test
    fun inkSavedWhileItsPdfGoesStaysWithIt() {
        val root = vault("Skript.pdf" to FanoteTestVault.pdfBytes)
        val io = DirectoryVault(root)
        val ink = serializeFamd("", JsonValue.Obj(linkedMapOf("pdfFrame" to jsonNumber(2.0)))).encodeToByteArray()
        migration(io, whileTold("Skript.pdf") { put(root, "Skript.famd", ink) }).run()
        migration(io).run()
        assertEquals(listOf("Skript.fanote"), names(root))
        val entries = openFanote(Files.readAllBytes(root.resolve("Skript.fanote"))).use { it.names.toSet() }
        assertTrue(ENTRY_DOCUMENT_PDF in entries && ENTRY_NOTE_FAMD in entries, "$entries")
    }

    /** The archive is written and checked, then `A.md` cannot be read for the rest of the run: both files are there. */
    private fun stopped(): Path {
        val root = vault("A.md" to "# text\n".encodeToByteArray())
        val inner = DirectoryVault(root)
        var broken = false
        val io = object : VaultIo by inner {
            override fun openInput(path: String) = if (broken && path == "A.md") throw IOException("the drive does not answer") else inner.openInput(path)
        }
        migration(io, at = { if (it.state == MigrationItemState.VERIFIED) broken = true }).run()
        assertEquals(listOf("A.fanote", "A.md"), names(root))
        return root
    }

    @Test
    fun anOldFileWhoseArchiveIsGoneIsConvertedAgain() {
        val root = stopped()
        // The user sees the note twice and deletes one.
        Files.delete(root.resolve("A.fanote"))
        repeat(2) { migration(DirectoryVault(root)).run() }
        assertEquals(listOf("# text\n"), texts(root), "${names(root)}")
    }

    @Test
    fun anOldFileWhoseArchiveIsDamagedIsConvertedAgain() {
        val root = stopped()
        val bytes = Files.readAllBytes(root.resolve("A.fanote"))
        put(root, "A.fanote", bytes.copyOf(bytes.size / 2))
        repeat(2) { migration(DirectoryVault(root)).run() }
        assertEquals(listOf("# text\n"), texts(root), "${names(root)}")
    }

    @Test
    fun aListThatIsNotThereForAMomentIsNotStartedAnew() {
        val root = vault("A.md" to "# a\n".encodeToByteArray(), "B.md" to "# b\n".encodeToByteArray())
        val inner = DirectoryVault(root)
        runCatching { migration(inner, at = { if (it.main == "B.md" && it.state == MigrationItemState.WRITTEN) throw MigrationKilled() }).run() }
        assertEquals(listOf("A.fanote", "B.fanote", "B.md"), names(root))
        val id = migration(inner).readJournal()!!.id
        var missed = false
        val io = object : VaultIo by inner {
            override fun read(path: String) = if (path == FANOTE_MIGRATION_JOURNAL && !missed) { missed = true; null } else inner.read(path)
        }
        runCatching { migration(io).run() }
        assertTrue(missed)
        migration(inner).run()
        assertEquals(listOf("A.fanote", "B.fanote"), names(root))
        assertEquals(id, migration(inner).readJournal()!!.id, "the list of the run, and with it the undo, is kept")
        assertFalse(migration(inner).revert().restored != 2, "both notes can be converted back")
    }

    private fun famd(text: String, tag: String, vararg fields: Pair<String, JsonValue>) =
        serializeFamd(text, JsonValue.Obj(linkedMapOf("tag" to jsonString(tag), *fields))).encodeToByteArray()

    private fun edit(io: VaultIo, archive: String, text: String) {
        val workspace = FanoteWorkspace(io, Files.createTempDirectory("removal-ws").toFile(), FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }))
        workspace.editing(archive) { session ->
            session.treeIo.write(session.treeIo.walkFiles().first { it.path.endsWith(".md") }.path, text.encodeToByteArray())
            workspace.markEdited(session)
        }
        workspace.close(archive)
    }

    private fun entries(root: Path) = names(root).filter(::isFanotePath).associateWith { path ->
        openFanote(Files.readAllBytes(root.resolve(path))).use { a -> a.names.filter { it != ENTRY_PREVIEW_PDF }.associateWith(a::sha256Of) }
    }

    @Test
    fun anOldFileIsNotDeletedWhenItsArchiveHoldsAnotherText() {
        val root = stopped()
        edit(DirectoryVault(root), "A.fanote", "# edited\n")
        repeat(2) { migration(DirectoryVault(root)).run() }
        assertEquals(setOf("# text\n", "# edited\n"), texts(root).toSet(), "${names(root)}")
    }

    /** `A.md` is not deleted by the first [times] tries. */
    private class Kept(private val inner: VaultIo, private val silent: Boolean, private var times: Int) : VaultIo by inner {
        override fun delete(path: String) {
            if (path == "A.md" && times-- > 0) { if (silent) return else throw IOException("busy") }
            inner.delete(path)
        }
    }

    @Test
    fun aDeleteThatFailsIsTriedAgainAndGivesNoSecondArchive() {
        for (silent in listOf(false, true)) for (times in listOf(1, 1000)) {
            val root = vault("A.md" to "# a\n".encodeToByteArray())
            val told = ArrayList<String>()
            val hooks = object : MigrationSyncHooks {
                override fun legacyRemoved(legacy: String, archive: String) { told += "goes" }
                override fun legacyRestored(legacy: String) { told += "stays" }
                override fun legacyGone(legacy: String, archive: String) { told += "gone" }
            }
            val first = migration(Kept(DirectoryVault(root), silent, times), hooks).run()
            if (times > 1) {
                assertEquals(listOf("A.md"), first.failed.map { it.first }, "reported, silent=$silent")
                assertEquals("stays", told.last(), "the sync may not delete a file that is still here")
                // Another start, with a new note: that one is converted all the same.
                put(root, "B.md", "# b\n".encodeToByteArray())
                assertTrue(migration(Kept(DirectoryVault(root), silent, times)).run().finished)
                assertEquals(listOf("A.fanote", "A.md", "B.fanote"), names(root))
            }
            val last = migration(DirectoryVault(root), hooks).run()
            assertTrue(last.finished && last.failed.isEmpty(), "${last.failed}")
            assertEquals("gone", told.last())
            assertEquals(if (times > 1) listOf("A.fanote", "B.fanote") else listOf("A.fanote"), names(root))
            migration(DirectoryVault(root)).revert()
            assertEquals(if (times > 1) listOf("A.md", "B.md") else listOf("A.md"), names(root), "the undo knows all of them")
        }
    }

    @Test
    fun aBegunNoteThatNeverAnswersDoesNotHoldUpTheOthers() {
        val root = stopped()
        val inner = DirectoryVault(root)
        val io = object : VaultIo by inner { override fun openInput(path: String) = if (path == "A.md") throw IOException("the drive does not answer") else inner.openInput(path) }
        for (name in listOf("B", "C")) {
            put(root, "$name.md", "# $name\n".encodeToByteArray())
            val report = migration(io).run()
            assertTrue(report.finished)
            assertEquals(listOf("A.md"), report.failed.map { it.first })
        }
        assertEquals(listOf("A.fanote", "A.md", "B.fanote", "C.fanote"), names(root))
        // Its name was used before in this run: the backup of the first one is not written over.
        put(root, "B.md", "# another\n".encodeToByteArray())
        assertEquals(setOf("A.md", "B.md"), migration(io).run().failed.map { it.first }.toSet())
        repeat(2) { assertTrue(migration(inner).run().finished) }
        assertEquals(listOf("A.fanote", "B (2).fanote", "B.fanote", "C.fanote"), names(root))
        assertEquals(setOf("# text\n", "# B\n", "# C\n", "# another\n"), texts(root).toSet())
    }

    @Test
    fun aNoteThatCannotBeReadForThePlanIsReported() {
        for (others in listOf(true, false)) {
            val root = vault("A.md" to "# a\n".encodeToByteArray())
            if (others) put(root, "B.md", "# b\n".encodeToByteArray())
            val inner = DirectoryVault(root)
            val io = object : VaultIo by inner { override fun openInput(path: String) = if (path == "A.md") throw IOException("the drive does not answer") else inner.openInput(path) }
            repeat(2) { assertEquals(listOf("A.md"), migration(io).run().failed.map { it.first }) }
            assertEquals(emptyList(), migration(inner).run().failed)
            assertTrue(names(root).all(::isFanotePath))
        }
    }

    @Test
    fun aDamagedListIsKeptAndANewOneMade() {
        val root = vault("A.md" to "# a\n".encodeToByteArray())
        val io = DirectoryVault(root)
        io.write(FANOTE_MIGRATION_JOURNAL, "{\"id\":".encodeToByteArray())
        assertTrue(migration(io).run().finished)
        assertEquals(listOf("A.fanote"), names(root))
        assertEquals("{\"id\":", io.read("$FANOTE_LEGACY_BACKUP_DIR/unreadable-fanote-migration.json")?.decodeToString())
    }

    @Test
    fun theInkOfATextWhoseArchiveWasEditedAfterAKillIsNotGivenToThePdf() {
        val ink = famd("# X\n", "text")
        val root = vault("X.md" to "# X\n".encodeToByteArray(), "X.famd" to ink, "X.pdf" to FanoteTestVault.pdfBytes)
        val io = DirectoryVault(root)
        runCatching { migration(io, object : MigrationSyncHooks { override fun legacyGone(legacy: String, archive: String) { if (legacy == "X.md") throw MigrationKilled() } }).run() }
        // Beside a PDF of its name the .famd goes before the text.
        assertEquals(listOf("X.fanote", "X.pdf"), names(root))
        // An older release removed the text first: it can have left the .famd here.
        io.write("X.famd", ink)
        assertEquals(listOf("X.famd", "X.fanote", "X.pdf"), names(root))
        edit(io, "X.fanote", "# X edited\n")
        repeat(2) { assertTrue(migration(io).run().finished) }
        val notes = entries(root)
        assertEquals(setOf(ENTRY_NOTE_MD, ENTRY_NOTE_FAMD), notes.getValue("X.fanote").keys)
        assertEquals(setOf(ENTRY_DOCUMENT_PDF), notes.getValue("X (2).fanote").keys)
        assertEquals(listOf("# X edited\n"), texts(root))
    }

    @Test
    fun aTextThatArrivesBesideInkPlannedAsAPageLeavesItToItsPdf() {
        val root = vault("X.famd" to famd("", "ink", "pdfFrame" to jsonNumber(2.0)))
        val io = DirectoryVault(root)
        FanoteMigration(io, Files.createTempDirectory("removal-work").toFile(), FanoteTestVault.generator, inUse = { true }, busyWaitMs = 0).run()
        put(root, "X.md", "# X\n".encodeToByteArray())
        repeat(2) { assertTrue(migration(io).run().finished) }
        assertEquals(listOf("X.famd", "X.fanote"), names(root))
        put(root, "X.pdf", FanoteTestVault.pdfBytes)
        assertTrue(migration(io).run().finished)
        assertEquals(setOf(ENTRY_DOCUMENT_PDF, ENTRY_NOTE_FAMD), entries(root).getValue("X (2).fanote").keys)
    }

    private fun ink(tag: String) = famd("", tag, "pdfFrame" to jsonNumber(2.0))

    @Test
    fun inkSavedWhileItsNoteIsPackedGivesNoSecondArchiveAfterAKill() {
        val root = vault("Skript.pdf" to FanoteTestVault.pdfBytes, "Skript.famd" to ink("1"))
        val inner = DirectoryVault(root)
        var saved = false
        val io = object : VaultIo by inner {
            override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) {
                inner.writeVerified(path, open, size, sha256)
                if (path.startsWith(FANOTE_LEGACY_BACKUP_DIR) && path.endsWith("Skript.famd") && !saved) { saved = true; put(root, "Skript.famd", ink("2")) }
            }
        }
        runCatching { migration(io, at = { if (it.state == MigrationItemState.WRITTEN) throw MigrationKilled() }).run() }
        assertTrue(saved && "Skript.fanote" in names(root))
        val last = ink("3")
        put(root, "Skript.famd", last)
        repeat(2) { assertTrue(migration(inner).run().finished) }
        assertEquals(listOf("Skript.fanote"), names(root))
        assertEquals(last.inputStream().use { streamSha256(it).first }, entries(root).getValue("Skript.fanote")[ENTRY_NOTE_FAMD])
    }

    @Test
    fun anArchiveOneListingLacksIsKnownAfterAKillWhenItsInkIsDeletedSince() {
        val root = vault("Skript.pdf" to FanoteTestVault.pdfBytes, "Skript.famd" to ink("1"))
        val inner = DirectoryVault(root)
        runCatching { migration(inner, at = { if (it.state == MigrationItemState.WRITTEN) throw MigrationKilled() }).run() }
        Files.delete(root.resolve("Skript.famd"))
        var missed = false
        val io = object : VaultIo by inner { override fun walkFiles() = inner.walkFiles().filter { missed || it.path != "Skript.fanote" }.also { missed = true } }
        repeat(2) { assertTrue(migration(io).run().finished) }
        assertEquals(listOf("Skript.fanote"), names(root))
    }

    /** [action] runs right before the call number [at] of the storage; [during] is what that call was. */
    private class Before(private val inner: VaultIo, private val at: Int, private val action: () -> Unit) : VaultIo by inner {
        var calls = 0
        var during = ""
        /** What the run deleted after [action]. */
        val deletedLater = HashSet<String>()
        private fun <T> call(what: String, run: () -> T): T { if (++calls == at) { during = what; action() }; return run() }
        override fun exists(path: String) = call("exists $path") { inner.exists(path) }
        override fun size(path: String) = call("size $path") { inner.size(path) }
        override fun read(path: String) = call("read $path") { inner.read(path) }
        override fun readHead(path: String, maxBytes: Int) = call("readHead $path") { inner.readHead(path, maxBytes) }
        override fun openInput(path: String) = call("openInput $path") { inner.openInput(path) }
        override fun list(directory: String) = call("list $directory") { inner.list(directory) }
        override fun walkFiles() = call("walk") { inner.walkFiles() }
        override fun delete(path: String) = call("delete $path") { if (during.isNotEmpty()) deletedLater += path; inner.delete(path) }
    }

    @Test
    fun aSaveBeforeAnyCallOfTheStorageIsNeverLost() {
        val saves = mapOf(
            "S.md" to "# newer\n".encodeToByteArray(), "S.famd" to famd("", "newer", "pdfFrame" to jsonNumber(2.0)),
            ".fanotes/pdf-side/S.pdf.famd" to famd("side", "newer"), "S.pdf" to FanoteTestVault.pdfBytes.copyOf().also { it[500] = 1 },
        )
        for ((path, bytes) in saves) for (inkThere in listOf(true, false)) {
            var calls = 0
            /** False when the run ends before the call number [at]. */
            fun savedBefore(at: Int): Boolean {
                val root = vault("S.md" to "# S\n".encodeToByteArray(), "S.pdf" to FanoteTestVault.pdfBytes)
                Files.createDirectories(root.resolve(".fanotes/pdf-side"))
                if (inkThere) put(root, "S.famd", famd("", "old", "pdfFrame" to jsonNumber(2.0)))
                val io = Before(DirectoryVault(root), at) { put(root, path, bytes) }
                migration(io).run()
                if (io.during.isEmpty()) { calls = io.calls; return false }
                repeat(2) { migration(DirectoryVault(root)).run() }
                val where = "$path saved before call $at (${io.during}), ink there: $inkThere: ${names(root)}"
                // Nothing helps a save that lands inside the delete itself.
                if (io.during != "delete $path") {
                    val hash = bytes.inputStream().use { streamSha256(it).first }
                    val archived = entries(root).values.filter { hash in it.values }
                    val loose = runCatching { Files.readAllBytes(root.resolve(path)).contentEquals(bytes) }.getOrDefault(false)
                    assertTrue(archived.isNotEmpty() || loose, "lost: $where")
                    if (path == "S.md" || path == "S.pdf") assertTrue(archived.isNotEmpty(), "left loose: $where")
                    // While the PDF is still to go, what is made for it goes with it.
                    else if ("S.pdf" in io.deletedLater) assertTrue(archived.any { ENTRY_DOCUMENT_PDF in it }, "not with its PDF: $where")
                }
                root.toFile().deleteRecursively()
                return true
            }
            assertFalse(savedBefore(Int.MAX_VALUE))
            assertTrue(calls > 50, "$calls")
            java.util.stream.IntStream.rangeClosed(1, calls).parallel().forEach { assertTrue(savedBefore(it), "call $it") }
        }
    }
}
