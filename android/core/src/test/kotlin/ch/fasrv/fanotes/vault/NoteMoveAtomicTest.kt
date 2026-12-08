package ch.fasrv.fanotes.vault

import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** A rename or move must never leave the ink (.famd) under the old name while the prose has gone to the new one. */
class NoteMoveAtomicTest {
    private class FailingMove(private val inner: VaultIo, private val failOnNth: Int) : VaultIo by inner {
        var moves = 0
        override fun move(from: String, to: String) {
            moves += 1
            if (moves == failOnNth) throw java.io.IOException("disk error")
            inner.move(from, to)
        }
    }

    private fun vault() = DirectoryVault(Files.createTempDirectory("fanotes-move"))

    @Test
    fun aFailingCompanionMoveRestoresTheOldNames() {
        val inner = vault()
        inner.write("a.md", "prose".encodeToByteArray())
        inner.write("a.famd", "ink".encodeToByteArray())
        val store = NoteStore(FailingMove(inner, failOnNth = 2))
        assertFailsWith<java.io.IOException> { store.rename("a.md", "b") }
        assertTrue(inner.exists("a.md") && inner.exists("a.famd"))
        assertFalse(inner.exists("b.md") || inner.exists("b.famd"))
    }

    @Test
    fun aTakenMarkdownCompanionIsRefusedBeforeAnythingMoves() {
        val inner = vault()
        inner.mkdir("dest")
        inner.write("a.famd", "ink".encodeToByteArray())
        inner.write("a.md", "prose".encodeToByteArray())
        inner.write("dest/a.markdown", "other".encodeToByteArray())
        val store = NoteStore(inner)
        // dest/a.markdown is the prose of another note: the ink must not attach to it, so the move picks a free name.
        val moved = store.moveEntry("a.famd", "dest")
        assertEquals("dest/a 2.famd", moved)
        assertEquals("other", inner.read("dest/a.markdown")!!.decodeToString())
        assertTrue(inner.exists(moved))
        assertTrue(inner.exists(moved.removeSuffix(".famd") + ".md"))
        assertFalse(inner.exists("a.famd") || inner.exists("a.md"))
    }

    @Test
    fun renameOntoATakenMarkdownCompanionLeavesEverythingInPlace() {
        val inner = vault()
        inner.write("a.famd", "ink".encodeToByteArray())
        inner.write("a.md", "prose".encodeToByteArray())
        inner.write("b.markdown", "other".encodeToByteArray())
        val store = NoteStore(inner)
        assertFailsWith<IllegalArgumentException> { store.rename("a.famd", "b") }
        assertTrue(inner.exists("a.famd") && inner.exists("a.md") && inner.exists("b.markdown"))
        assertFalse(inner.exists("b.famd"))
    }
}
