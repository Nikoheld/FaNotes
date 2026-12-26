package ch.fasrv.fanotes.vault

import java.io.IOException
import java.nio.file.AccessDeniedException
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.nio.file.attribute.PosixFilePermissions
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** A vault listed while notes and folders in it are moved, deleted and written: nothing fails, and nothing is missing. */
class DirectoryLookTest {
    private val names = listOf("A/a.md", "A/sub/b.md", "B/c.md", "B/sub/d.md", "C/e.md", "top.md")

    private fun vault() = DirectoryVault(Files.createTempDirectory("look")).also { io -> for (name in names) io.write(name, name.encodeToByteArray()) }

    private fun paths(io: DirectoryVault) = io.walkFiles().map { it.path }.sorted()

    /** Runs [change] once, at the [at]th step of the next look. Returns whether the look had that many steps. */
    private fun duringLook(io: DirectoryVault, at: Int, change: () -> Unit, look: () -> Unit): Boolean {
        var steps = 0
        var done = false
        io.beforeLook = { if (!done && steps++ == at) { done = true; change() } }
        look()
        io.beforeLook = null
        return done
    }

    /** Every move at every step of the walk, in both directions: the folders are read in an order nobody chooses. */
    @Test
    fun whatIsMovedDuringTheWalkIsInTheList() {
        val moves = listOf("A/a.md" to "B/a.md", "B/c.md" to "A/c.md", "A/sub" to "C/sub", "B" to "A/B", "A" to "C/A", "top.md" to "B/sub/top.md", "C/e.md" to "C/f.md", "C" to "D")
        for ((from, to) in moves) {
            var at = 0
            while (true) {
                val io = vault()
                var seen = emptyList<String>()
                val moved = duringLook(io, at, { io.move(from, to) }) { seen = paths(io) }
                if (!moved) break
                val expected = names.map { if (it == from || it.startsWith("$from/")) to + it.removePrefix(from) else it }.sorted()
                assertEquals(expected, seen, "$from to $to at step $at")
                at += 1
            }
            assertTrue(at > names.size, "$at steps")
        }
    }

    @Test
    fun whatIsDeletedDuringTheWalkIsNotInTheListAndFailsNothing() {
        for (gone in listOf("A/a.md", "A", "B/sub", "top.md")) for (at in 0 until names.size) {
            val io = vault()
            var seen = emptyList<String>()
            duringLook(io, at, { io.delete(gone) }) { seen = paths(io) }
            assertEquals(names.filterNot { it == gone || it.startsWith("$gone/") }.sorted(), seen, "$gone at step $at")
        }
    }

    /** One folder listed while a note in it is renamed: the note is there under one of its names. */
    @Test
    fun aNoteRenamedWhileItsFolderIsListedIsInTheList() {
        for (at in 0..3) {
            val io = vault()
            io.write("A/z.md", ByteArray(3))
            var seen = emptyList<String>()
            assertTrue(duringLook(io, at, { io.move("A/a.md", "A/new.md") }) { seen = io.list("A").map { it.path }.sorted() })
            assertEquals(listOf("A/new.md", "A/sub", "A/z.md"), seen, "step $at")
        }
        assertEquals(emptyList(), vault().list("not there"))
        assertEquals(emptyList(), vault().list("top.md"))
    }

    /** The temp file of a write that is just finished vanishes in every scan: no reason to look again. */
    @Test
    fun aTempFileOfTheAppThatVanishesCostsNoSecondLook() {
        val io = vault()
        val temp = io.root.resolve("A/.${java.util.UUID.randomUUID()}.tmp")
        Files.write(temp, ByteArray(9))
        var steps = 0
        io.beforeLook = { steps += 1; if (it == temp) Files.delete(temp) }
        assertEquals(names.sorted(), paths(io))
        val once = steps
        io.beforeLook = { steps += 1 }
        steps = 0
        paths(io)
        assertEquals(steps + 1, once)
    }

    /** A vault that never holds still: the look fails, it does not return what it happened to see. */
    @Test
    fun aFolderThatKeepsChangingFailsTheLook() {
        val io = vault()
        var here = "A/a.md"
        io.beforeLook = {
            if (it.fileName.toString() == here.substringAfterLast('/')) {
                val next = if (here == "A/a.md") "A/b.md" else "A/a.md"
                Files.move(io.root.resolve(here), io.root.resolve(next))
                here = next
            }
        }
        assertFailsWith<IOException> { io.walkFiles() }
        assertFailsWith<IOException> { io.list("A") }
        io.beforeLook = null
        assertEquals(names.size, io.walkFiles().size)
    }

    @Test
    fun aFolderThatCannotBeReadFailsTheLook() {
        val io = vault()
        val locked = io.root.resolve("B/sub")
        for (rights in listOf("---------", "r--------")) {
            Files.setPosixFilePermissions(locked, PosixFilePermissions.fromString(rights))
            try {
                // The administrator may read everything: then the refusal is made here.
                if (Files.isReadable(locked) && rights == "---------") io.beforeLook = { if (it == locked) throw AccessDeniedException(it.toString()) }
                if (rights == "r--------" && Files.isExecutable(locked)) io.beforeLook = { if (it.parent == locked) throw AccessDeniedException(it.toString()) }
                assertFailsWith<AccessDeniedException>(rights) { io.walkFiles() }
                assertFailsWith<AccessDeniedException>(rights) { io.list("B/sub") }
            } finally {
                io.beforeLook = null
                Files.setPosixFilePermissions(locked, PosixFilePermissions.fromString("rwx------"))
            }
        }
        assertFailsWith<NoSuchFileException> { DirectoryVault(io.root.resolve("gone")).walkFiles() }
    }

    /** Real threads (a note may be seen under its old and its new name, as in any list, but never under none): folders move to and fro, notes are written, while the vault is listed again and again. */
    @Test
    fun aBusyVaultIsListedCompletelyOrNotAtAll() {
        val io = vault()
        val stop = AtomicBoolean()
        val mover = thread { var there = false; while (!stop.get()) { io.move(if (there) "C/sub" else "A/sub", if (there) "A/sub" else "C/sub"); there = !there; Thread.sleep(3) } }
        val writer = thread { var n = 0; while (!stop.get()) { io.write("top.md", "$n".encodeToByteArray()); n += 1; Thread.sleep(1) } }
        var complete = 0
        try {
            val end = System.nanoTime() + 2_000_000_000L
            while (System.nanoTime() < end) {
                val seen = try { io.walkFiles() } catch (_: IOException) { continue }
                assertEquals(names.map { it.substringAfterLast('/') }.sorted(), seen.map { it.path.substringAfterLast('/') }.filter { it.endsWith(".md") }.distinct().sorted())
                complete += 1
            }
        } finally {
            stop.set(true)
            mover.join()
            writer.join()
        }
        assertTrue(complete > 0)
    }

    /** Deleting a folder whose content goes at the same time (a sync, the trash) ends with the folder gone. */
    @Test
    fun aFolderEmptiedWhileItIsDeletedIsGone() {
        repeat(50) {
            val io = DirectoryVault(Files.createTempDirectory("look"))
            repeat(20) { n -> io.write("F/$n.md", ByteArray(1)) }
            val other = thread { repeat(20) { n -> Files.deleteIfExists(io.root.resolve("F/${19 - n}.md")) } }
            io.delete("F")
            other.join()
            assertFalse(io.exists("F"))
        }
    }

    /** A link is deleted, what it leads to stays. */
    @Test
    fun aLinkedFolderIsNotEmptied() {
        val io = vault()
        val outside: Path = Files.createTempDirectory("outside")
        Files.write(outside.resolve("keep.md"), ByteArray(1))
        Files.createSymbolicLink(io.root.resolve("A/link"), outside)
        assertEquals(names.sorted(), paths(io))
        io.delete("A")
        assertTrue(Files.exists(outside.resolve("keep.md")))
    }
}
