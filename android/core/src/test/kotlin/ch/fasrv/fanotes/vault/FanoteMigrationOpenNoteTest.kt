package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.openFanote
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** A note opened, changed or moved after the conversion asked whether it is open, and before its old files are gone. */
class FanoteMigrationOpenNoteTest {
    private val gate = NoteGate()
    private val open = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    private fun vault(vararg files: Pair<String, String>): Path = Files.createTempDirectory("fanote-open").also { root ->
        for ((path, text) in files) DirectoryVault(root).write(path, text.encodeToByteArray())
    }

    private fun migration(io: VaultIo, hooks: MigrationSyncHooks = object : MigrationSyncHooks {}, at: (MigrationItem) -> Unit = {}) =
        FanoteMigration(io, Files.createTempDirectory("open-work").toFile(), FanoteTestVault.generator, hooks = hooks, inUse = { it in open }, busyWaitMs = 0, gate = gate, checkpoint = at)

    /** Runs [action] once when [path] is copied to the backup: the check is over, its archive is not written yet. */
    private fun whilePacked(root: Path, path: String, action: () -> Unit): VaultIo {
        val inner = DirectoryVault(root)
        var done = false
        return object : VaultIo by inner {
            override fun createVerified(path1: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                val written = inner.createVerified(path1, open, size, sha256)
                if (!done && path1.startsWith(FANOTE_LEGACY_BACKUP_DIR) && path1.endsWith("/$path")) { done = true; action() }
                return written
            }
        }
    }

    private fun names(root: Path) = DirectoryVault(root).walkFiles().map { it.path }.filter { !it.startsWith(".") }.sorted()

    private fun text(root: Path, path: String) = openFanote(Files.readAllBytes(root.resolve(path))).use { it.readText(ENTRY_NOTE_MD) }

    @Test
    fun aNoteOpenedWhileItIsPackedStaysAsItIsAndIsConvertedOnceClosed() {
        val root = vault("A.md" to "# old\n")
        val report = migration(whilePacked(root, "A.md") { open += "A.md" }).run()
        assertEquals(1, report.skipped)
        assertEquals(listOf("A.md"), names(root))
        Files.writeString(root.resolve("A.md"), "# written since\n")
        open.clear()
        assertTrue(migration(DirectoryVault(root)).run().finished)
        assertEquals(listOf("A.fanote"), names(root))
        assertEquals("# written since\n", text(root, "A.fanote"))
    }

    @Test
    fun aNoteHeldWhileItIsReadIsNotConverted() {
        val root = vault("A.md" to "# old\n")
        val hold = gate.hold(setOf("A.md"))
        migration(whilePacked(root, "A.md") { hold.take() }).run()
        assertEquals(listOf("A.md"), names(root))
        hold.release()
        assertTrue(migration(DirectoryVault(root)).run().finished)
        assertEquals(listOf("A.fanote"), names(root))
    }

    /** Opened, saved and closed again within the packing: the archive of the text of before never appears. */
    @Test
    fun aNoteChangedWhileItIsPackedNeverGetsAnArchiveOfTheOldText() {
        val root = vault("A.md" to "# old\n")
        var written = 0
        val io = whilePacked(root, "A.md") { gate.holding("A.md") { Files.writeString(root.resolve("A.md"), "# written since\n") } }
        migration(io, at = { if (it.state == MigrationItemState.WRITTEN) { written += 1; assertEquals("# written since\n", text(root, "A.fanote")) } }).run()
        assertEquals(1, written)
        assertEquals(listOf("A.fanote"), names(root))
    }

    @Test
    fun aFolderRenamedWhileItsNoteIsPackedGetsNoArchiveAtTheOldPlace() {
        val root = vault("Bio/A.md" to "# old\n")
        val folder = gate.hold(setOf("Bio"))
        migration(whilePacked(root, "Bio/A.md") {
            folder.take()
            Files.move(root.resolve("Bio"), root.resolve("Chemie"))
            folder.release()
        }).run()
        assertEquals(listOf("Chemie/A.md"), names(root))
        migration(DirectoryVault(root)).run()
        assertEquals(listOf("Chemie/A.fanote"), names(root))
    }

    /** The old files are just going: whoever opens the note (or renames its folder) waits, and finds the whole archive. */
    @Test
    fun openingWaitsUntilTheOldFilesAreGone() {
        for (path in listOf("Bio/A.md", "Bio")) {
            val root = vault("Bio/A.md" to "# text\n")
            val asked = CountDownLatch(1)
            val through = CountDownLatch(1)
            var seen: List<String>? = null
            val opener = thread(start = false) {
                val hold = gate.hold(setOf(path))
                asked.countDown()
                hold.take()
                seen = names(root)
                through.countDown()
                hold.release()
            }
            val hooks = object : MigrationSyncHooks {
                override fun legacyRemoved(legacy: String, archive: String) {
                    opener.start()
                    assertTrue(asked.await(10, TimeUnit.SECONDS))
                    assertFalse(through.await(200, TimeUnit.MILLISECONDS), "$path was opened while its files went")
                }
            }
            assertTrue(migration(DirectoryVault(root), hooks).run().finished)
            opener.join(10_000)
            assertEquals(listOf("Bio/A.fanote"), seen)
        }
    }

    /** Killed after each step, with `A` opened while it is packed and written to: every note is there once, as last written. */
    @Test
    fun aKillAtEveryStepKeepsWhatWasWritten() {
        for (killAt in 1..9) {
            open.clear()
            val root = vault("A.md" to "# a\n", "B.md" to "# b\n", "C.md" to "# c\n")
            var steps = 0
            runCatching {
                migration(whilePacked(root, "A.md") { open += "A.md" }, at = { if (++steps == killAt) throw MigrationKilled() }).run()
            }.exceptionOrNull()?.let { assertTrue(it is MigrationKilled, "$it") }
            assertTrue("A.md" in names(root) && "A.fanote" !in names(root), "kill at $killAt: ${names(root)}")
            Files.writeString(root.resolve("A.md"), "# a, more\n")
            open.clear()
            assertTrue(migration(DirectoryVault(root)).run().finished, "kill at $killAt")
            assertEquals(listOf("A.fanote", "B.fanote", "C.fanote"), names(root), "kill at $killAt")
            assertEquals(listOf("# a, more\n", "# b\n", "# c\n"), names(root).map { text(root, it) }, "kill at $killAt")
        }
    }

    @Test
    fun convertBackLeavesAnOpenNoteAndTakesItOnceClosed() {
        val root = vault("A.md" to "# a\n", "B.md" to "# b\n")
        assertTrue(migration(DirectoryVault(root)).run().finished)
        open += "A.fanote"
        val first = migration(DirectoryVault(root)).revert()
        assertEquals(listOf("A.md"), first.failed.map { it.first })
        assertEquals(listOf("A.fanote", "B.md"), names(root))
        open.clear()
        assertEquals(emptyList(), migration(DirectoryVault(root)).revert().failed)
        assertEquals(listOf("A.md", "B.md"), names(root))
    }

    @Test
    fun openingWaitsUntilConvertBackIsThroughWithTheNote() {
        val root = vault("A.md" to "# a\n")
        assertTrue(migration(DirectoryVault(root)).run().finished)
        val through = CountDownLatch(1)
        var seen: List<String>? = null
        val opener = thread(start = false) { gate.holding("A.fanote") { seen = names(root) }; through.countDown() }
        migration(DirectoryVault(root), object : MigrationSyncHooks {
            override fun archiveRemoved(archive: String) {
                opener.start()
                assertFalse(through.await(200, TimeUnit.MILLISECONDS))
            }
        }).revert()
        opener.join(10_000)
        assertEquals(listOf("A.md"), seen)
    }
}
