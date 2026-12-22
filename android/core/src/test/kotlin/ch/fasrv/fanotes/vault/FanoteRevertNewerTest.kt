package ch.fasrv.fanotes.vault

import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** "Convert back" beside something newer: what came since the conversion is never written over or deleted. */
class FanoteRevertNewerTest {
    private fun put(root: Path, path: String, bytes: ByteArray) {
        Files.createDirectories(root.resolve(path).parent)
        Files.write(root.resolve(path), bytes)
    }

    private fun migration(io: VaultIo) =
        FanoteMigration(io, Files.createTempDirectory("revert-work").toFile(), FanoteTestVault.generator, busyWaitMs = 0)

    /** The PDF was put in again and has new side pages; their name is not found, while the folder still lists them. */
    @Test
    fun newerSidePagesAreNeverWrittenOver() {
        val root = Files.createTempDirectory("fanote-newer")
        val side = "${PDF_SIDE_DIR}P.pdf.famd"
        put(root, "P.pdf", FanoteTestVault.pdfBytes)
        put(root, side, "old pages".encodeToByteArray())
        val io = DirectoryVault(root)
        assertTrue(migration(io).run().finished)
        put(root, "P.pdf", FanoteTestVault.pdfBytes)
        put(root, side, "newer pages".encodeToByteArray())
        val flaky = object : VaultIo by io {
            override fun exists(path: String) = path != side && io.exists(path)
        }
        migration(flaky).revert()
        assertEquals("newer pages", io.read(side)?.decodeToString())
        assertEquals(emptyList(), migration(io).revert().failed)
        assertEquals("newer pages", io.read(side)?.decodeToString())
        assertEquals("old pages", io.read("${PDF_SIDE_DIR}P (2).pdf.famd")?.decodeToString())
    }

    /** Neither the name nor the folder shows them: only the storage itself can say then that the name is taken. */
    @Test
    fun newerSidePagesNoLookShowsAreNeverWrittenOver() {
        val root = Files.createTempDirectory("fanote-newer")
        val side = "${PDF_SIDE_DIR}P.pdf.famd"
        put(root, "P.pdf", FanoteTestVault.pdfBytes)
        put(root, side, "old pages".encodeToByteArray())
        val io = DirectoryVault(root)
        assertTrue(migration(io).run().finished)
        put(root, side, "newer pages".encodeToByteArray())
        val flaky = object : VaultIo by io {
            override fun exists(path: String) = path != side && io.exists(path)
            override fun list(directory: String) = io.list(directory).filter { it.path != side }
        }
        assertEquals(listOf("P.pdf"), migration(flaky).revert().failed.map { it.first })
        assertEquals("newer pages", io.read(side)?.decodeToString())
        assertTrue(io.exists("P.fanote"))
    }

    /** The picture was this note's alone, so the backup holds it; the archive that shows it is kept as well. */
    @Test
    fun anOwnPictureThatWasReplacedIsKeptInItsArchive() {
        val root = Files.createTempDirectory("fanote-newer")
        val picture = ".fanotes/worksheets/${FanoteTestVault.WORKSHEET_ID}.png"
        put(root, "A.md", "# A\n\n<!-- fanotes-worksheet:${FanoteTestVault.WORKSHEET_ID} -->\n".encodeToByteArray())
        put(root, picture, byteArrayOf(1, 2, 3))
        val io = DirectoryVault(root)
        assertTrue(migration(io).run().finished)
        put(root, picture, byteArrayOf(9))
        assertEquals(emptyList(), migration(io).revert().failed)
        assertContentEquals(byteArrayOf(9), io.read(picture))
        assertEquals(1, io.walkFiles().count { it.path.startsWith(FANOTE_LEGACY_BACKUP_DIR) && isFanotePath(it.path) })
    }

    /** Edited while a note before it is put back: it comes with the edit. Edited while its own files are: it is left alone. */
    @Test
    fun anArchiveEditedDuringTheUndoIsKept() {
        for (during in listOf("A.md", "Z.md")) {
            val root = Files.createTempDirectory("fanote-newer")
            put(root, "A.md", "# a\n".encodeToByteArray())
            put(root, "Z.md", "# z\n".encodeToByteArray())
            val io = DirectoryVault(root)
            assertTrue(migration(io).run().finished)
            val edited = newMarkdownFanote("Z", "# z edited\n".encodeToByteArray(), FanoteTestVault.generator, "2026-01-01T00:00:00.000Z")
            val live = object : VaultIo by io {
                override fun createVerified(path: String, open: () -> InputStream, size: Long, sha256: String): Boolean {
                    if (path == during) put(root, "Z.fanote", edited)
                    return io.createVerified(path, open, size, sha256)
                }
            }
            val report = migration(live).revert()
            if (during == "A.md") {
                assertEquals(emptyList(), report.failed)
                assertEquals("# z edited\n", io.read("Z.md")?.decodeToString())
                val folder = "$FANOTE_LEGACY_BACKUP_DIR/${migration(io).readJournal()!!.id}"
                assertContentEquals(edited, io.read("$folder/Z.fanote"))
            } else {
                assertEquals(listOf("Z.md"), report.failed.map { it.first })
                assertContentEquals(edited, io.read("Z.fanote"))
            }
            assertEquals(emptyList(), migration(io).revert().failed)
            assertTrue(io.walkFiles().filter { it.path.endsWith(".md") }.any { io.read(it.path)!!.decodeToString() == "# z edited\n" }, during)
        }
    }

    /** A picture two notes show stays in the vault without a backup; by now its id holds another one. */
    @Test
    fun aSharedPictureThatWasReplacedIsKeptInItsArchive() {
        val root = Files.createTempDirectory("fanote-newer")
        val picture = ".fanotes/worksheets/${FanoteTestVault.WORKSHEET_ID}.png"
        for (name in listOf("A", "B")) put(root, "$name.md", "# $name\n\n<!-- fanotes-worksheet:${FanoteTestVault.WORKSHEET_ID} -->\n".encodeToByteArray())
        put(root, picture, byteArrayOf(1, 2, 3))
        val io = DirectoryVault(root)
        assertTrue(migration(io).run().finished)
        put(root, picture, byteArrayOf(9))
        assertEquals(emptyList(), migration(io).revert().failed)
        val parked = io.walkFiles().map { it.path }.filter { it.startsWith(FANOTE_LEGACY_BACKUP_DIR) && isFanotePath(it) }
        assertEquals(2, parked.size)
        assertContentEquals(byteArrayOf(1, 2, 3), openVaultFanote(io, parked[0])!!.use { it.read("pictures/${FanoteTestVault.WORKSHEET_ID}.png") })
    }

    /** The sync is told before an archive goes, and that takes a moment: an edit made then is kept. */
    @Test
    fun anArchiveEditedWhileTheSyncIsToldIsKept() {
        val root = Files.createTempDirectory("fanote-newer")
        put(root, "Z.md", "# z\n".encodeToByteArray())
        val io = DirectoryVault(root)
        assertTrue(migration(io).run().finished)
        val edited = newMarkdownFanote("Z", "# z edited\n".encodeToByteArray(), FanoteTestVault.generator, "2026-01-01T00:00:00.000Z")
        val hooks = object : MigrationSyncHooks {
            override fun archiveRemoved(archive: String) = put(root, archive, edited)
        }
        val report = FanoteMigration(io, Files.createTempDirectory("revert-work").toFile(), FanoteTestVault.generator, hooks = hooks, busyWaitMs = 0).revert()
        assertEquals(listOf("Z.md"), report.failed.map { it.first })
        assertContentEquals(edited, io.read("Z.fanote"))
    }

    /** The app was killed when the archive was written and the list did not say so yet; then the archive was edited. */
    @Test
    fun anArchiveTheListDoesNotKnowOfComesBackToo() {
        val root = Files.createTempDirectory("fanote-newer")
        put(root, "X.md", "# x\n".encodeToByteArray())
        val io = DirectoryVault(root)
        val killed = migration(io)
        killed.checkpoint = { if (it.state == MigrationItemState.WRITTEN) throw MigrationKilled() }
        assertTrue(runCatching { killed.run() }.exceptionOrNull() is MigrationKilled)
        assertTrue(io.exists("X.md") && io.exists("X.fanote"))
        put(root, "X.fanote", newMarkdownFanote("X", "# x edited\n".encodeToByteArray(), FanoteTestVault.generator, "2026-01-01T00:00:00.000Z"))
        assertEquals(emptyList(), migration(io).revert().failed)
        val notes = io.walkFiles().map { it.path }.filter { !it.startsWith(".") }
        assertTrue(notes.none(::isFanotePath), "$notes")
        assertEquals(setOf("# x\n", "# x edited\n"), notes.map { io.read(it)!!.decodeToString() }.toSet())
    }
}
