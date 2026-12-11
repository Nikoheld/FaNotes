package ch.fasrv.fanotes.vault

import java.io.File
import java.io.InputStream
import java.io.OutputStream
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/**
 * [writeStaged], the SAF write of a large sync download, against a fake folder (files in a temp directory) that
 * refuses any single write over [WRITE_CAP]: the old path (`writeStream` -> `readBounded` -> one `write(bytes)`)
 * handed the whole file over at once, which on a phone was 142-426 MB in memory.
 */
class StagedDocumentWriteTest {
    private val folder = kotlin.io.path.createTempDirectory("staged-write").toFile()

    @AfterTest
    fun cleanUp() {
        folder.deleteRecursively()
    }

    /** A provider folder holding one target. [rename] false: a provider without rename. */
    private inner class FakeFolder(val name: String, var rename: Boolean = true, var promoteFails: Boolean = false) : StagedDocumentTarget {
        private val staging = File(folder, stagedDocumentName(name, true))
        private val backup = File(folder, stagedDocumentName(name, false))
        val target = File(folder, name)
        var largestWrite = 0

        override fun clearLeftovers() {
            staging.delete()
            backup.delete()
        }

        override fun openStaging(): OutputStream {
            val out = staging.outputStream()
            return object : OutputStream() {
                override fun write(b: Int) = out.write(b)
                override fun write(b: ByteArray, off: Int, len: Int) {
                    check(len <= WRITE_CAP) { "the whole file was handed over at once ($len bytes)" }
                    largestWrite = maxOf(largestWrite, len)
                    out.write(b, off, len)
                }
                override fun flush() = out.flush()
                override fun close() = out.close()
            }
        }

        override fun readStaging(): InputStream = staging.inputStream()
        override fun targetExists() = target.isFile
        override fun moveTargetToBackup() = rename && target.renameTo(backup)
        override fun restoreBackup() = backup.renameTo(target)
        override fun promoteStaging() = rename && !promoteFails && staging.renameTo(target)

        fun leftovers() = folder.listFiles().orEmpty().map { it.name }.filter { it != name }
    }

    /** [size] synthetic bytes made as they are read, never held whole; [failAt] cuts the stream off there. */
    private class Generated(private val size: Long, private val seed: Int, private val failAt: Long = Long.MAX_VALUE) : InputStream() {
        private var at = 0L
        override fun read(): Int {
            if (at >= size) return -1
            if (at >= failAt) throw java.io.IOException("synthetic: storage gone")
            return byteAt(at++)
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (at >= size) return -1
            if (at >= failAt) throw java.io.IOException("synthetic: storage gone")
            val count = minOf(len.toLong(), size - at, failAt - at).toInt()
            for (i in 0 until count) b[off + i] = byteAt(at + i).toByte()
            at += count
            return count
        }

        private fun byteAt(index: Long) = ((index * 31 + seed) % 251).toInt()
    }

    private fun hash(size: Long, seed: Int) = streamSha256(Generated(size, seed))

    @Test
    fun aLargeDownloadIsStreamedIntoANewDocumentNeverWholeInMemory() {
        val size = 48L * 1024 * 1024
        val (sha, _) = hash(size, 1)
        val target = FakeFolder("Skript.pdf")
        assertEquals(StagedWrite.WRITTEN, writeStaged(target, { Generated(size, 1) }, size, sha))
        assertEquals(sha, target.target.inputStream().use { streamSha256(it) }.first)
        assertTrue(target.largestWrite <= WRITE_CAP)
        assertEquals(emptyList(), target.leftovers(), "no staging or backup document stays")
    }

    @Test
    fun anExistingFileIsReplacedOnlyByTheCheckedBytes() {
        val target = FakeFolder("Buch.pdf")
        target.target.writeBytes(ByteArray(1000) { 7 })
        val size = 3L * 1024 * 1024
        val (sha, _) = hash(size, 2)
        assertEquals(StagedWrite.WRITTEN, writeStaged(target, { Generated(size, 2) }, size, sha))
        assertEquals(sha, target.target.inputStream().use { streamSha256(it) }.first)
        assertEquals(emptyList(), target.leftovers())
    }

    @Test
    fun wrongBytesOrACutOffSourceLeaveThePreviousFile() {
        val target = FakeFolder("Buch.pdf")
        val previous = ByteArray(5000) { 3 }
        target.target.writeBytes(previous)
        val size = 2L * 1024 * 1024
        val (sha, _) = hash(size, 3)
        assertFailsWith<java.io.IOException> { writeStaged(target, { Generated(size, 4) }, size, sha) }
        assertTrue(previous.contentEquals(target.target.readBytes()))
        assertFailsWith<java.io.IOException> { writeStaged(target, { Generated(size, 3, failAt = size / 2) }, size, sha) }
        assertTrue(previous.contentEquals(target.target.readBytes()))
        assertEquals(emptyList(), target.leftovers())
        // A new file that fails is not there at all (never short).
        val fresh = FakeFolder("Neu.pdf")
        assertFailsWith<java.io.IOException> { writeStaged(fresh, { Generated(size, 3, failAt = 1000) }, size, sha) }
        assertTrue(!fresh.target.exists())
    }

    @Test
    fun aProviderWithoutRenameChangesNothing() {
        val size = 1L * 1024 * 1024
        val (sha, _) = hash(size, 5)
        val target = FakeFolder("Buch.pdf", rename = false)
        val previous = ByteArray(4000) { 9 }
        target.target.writeBytes(previous)
        assertEquals(StagedWrite.UNSUPPORTED, writeStaged(target, { Generated(size, 5) }, size, sha))
        assertTrue(previous.contentEquals(target.target.readBytes()))
        assertEquals(emptyList(), target.leftovers())
        // A swap that fails half way puts the previous file back.
        val half = FakeFolder("Buch.pdf", promoteFails = true)
        assertEquals(StagedWrite.UNSUPPORTED, writeStaged(half, { Generated(size, 5) }, size, sha))
        assertTrue(previous.contentEquals(half.target.readBytes()))
        assertEquals(emptyList(), half.leftovers())
    }

    @Test
    fun leftoversOfAKilledWriteAreRemovedByTheNextOne() {
        val target = FakeFolder("Skript.pdf")
        File(folder, stagedDocumentName("Skript.pdf", true)).writeBytes(ByteArray(100))
        File(folder, stagedDocumentName("Skript.pdf", false)).writeBytes(ByteArray(100))
        val size = 200_000L
        val (sha, _) = hash(size, 6)
        assertEquals(StagedWrite.WRITTEN, writeStaged(target, { Generated(size, 6) }, size, sha))
        assertEquals(emptyList(), target.leftovers())
        // The staging names stay out of the sync.
        assertTrue(!ch.fasrv.fanotes.sync.isSyncablePath("Docs/" + stagedDocumentName("Skript.pdf", true)))
        assertTrue(!ch.fasrv.fanotes.sync.isSyncablePath("Docs/" + stagedDocumentName("Skript.pdf", false)))
    }

    private companion object {
        const val WRITE_CAP = 1024 * 1024
    }
}
