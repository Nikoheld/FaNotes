package ch.fasrv.fanotes.vault

import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** "Convert back" that stopped at one note while the list still had an open one, and then the conversion again. */
class FanoteMigrationHalfUndoneTest {
    private val work = Files.createTempDirectory("fanote-work").toFile()

    private fun migration(io: VaultIo, inUse: (String) -> Boolean = { false }) =
        FanoteMigration(io, work, FanoteTestVault.generator, inUse = inUse, busyWaitMs = 0)

    @Test
    fun aNoteThatWasPutBackIsNotRemovedForAnotherArchiveOfItsName() {
        val root = Files.createTempDirectory("fanote-half-undone")
        for (name in listOf("X", "B", "S")) Files.writeString(root.resolve("$name.md"), "# my $name\n")
        val io = DirectoryVault(root)
        migration(io, inUse = { it == "S.md" }).run()
        // B.md cannot be written back: X.md is there again, and the list is not undone.
        val full = object : VaultIo by io {
            override fun createVerified(path: String, open: () -> InputStream, size: Long, sha256: String): Boolean {
                if (path == "B.md") throw IOException("no space left")
                return io.createVerified(path, open, size, sha256)
            }
        }
        assertEquals(listOf("B.md"), migration(full).revert().failed.map { it.first })
        assertTrue(io.exists("X.md"))
        // Another note of this name arrives (a new one, or from another device).
        val foreign = newMarkdownFanote("X", "# another note\n".encodeToByteArray(), FanoteTestVault.generator, "2026-01-01T00:00:00.000Z")
        Files.write(root.resolve("X.fanote"), foreign)

        assertTrue(migration(io).run().finished)

        val texts = io.walkFiles().map { it.path }.filter { !it.startsWith(".") }.map { path ->
            if (isFanotePath(path)) openVaultFanote(io, path)!!.use { it.readText("note.md") } else io.read(path)!!.decodeToString()
        }
        assertEquals(listOf("# another note\n", "# my B\n", "# my S\n", "# my X\n"), texts.sorted())
    }
}
