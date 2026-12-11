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
        File(folder.parentFile, folder.name + "-swaps").deleteRecursively()
    }

    /** A provider folder holding one target. [rename] false: a provider without rename. */
    private inner class FakeFolder(val name: String, var rename: Boolean = true, var promoteFails: Boolean = false) : StagedDocumentTarget {
        private val staging = File(folder, stagedDocumentName(name, true))
        private val backup = File(folder, stagedDocumentName(name, false))
        val target = File(folder, name)
        var largestWrite = 0

        val journal = StagedSwapJournal(File(folder.parentFile, folder.name + "-swaps"))

        override fun deleteStaging() {
            staging.delete()
        }

        override fun backupExists() = backup.isFile

        override fun deleteBackup() {
            check(target.isFile) { "a backup whose target is missing was deleted" }
            backup.delete()
        }

        override fun swapStarted() = journal.begin("Docs/$name")
        override fun swapFinished() = journal.finish("Docs/$name")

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

    /** The vault walk's sweep as SafVault runs it: paths of this folder, removed by name. */
    private fun sweepFolder(vault: String = "vault-a"): Set<String> =
        StagingDocuments.sweep(vault, folder.listFiles().orEmpty().map { "Docs/${it.name}" }) { path ->
            File(folder, path.substringAfterLast('/')).delete()
        }

    /**
     * Hunt before beta.10: a process killed while a download streamed into its staging document left it in the user's
     * folder for good (no swap was recorded yet, so nothing settled it). The walk's sweep removes it, never one a write
     * is using, and never touches a backup, not even one whose target is missing (#1963).
     */
    @Test
    fun anOrphanedStagingDocumentIsSweptButNeverOneInUseNorABackup() {
        val killed = FakeFolder("Skript.pdf")
        // Killed mid-stream: half a staging document, no swap record.
        File(folder, stagedDocumentName("Skript.pdf", true)).writeBytes(ByteArray(3000) { 1 })
        // A provider that suffixed a taken name.
        val suffixed = stagedDocumentName("Alt.pdf", true).removeSuffix(".tmp") + " (1).tmp"
        File(folder, suffixed).writeBytes(ByteArray(10))
        // A backup whose target is missing (killed between the renames): only recoverStaged may put it back.
        val backup = File(folder, stagedDocumentName("Buch.pdf", false)).apply { writeBytes(ByteArray(500) { 5 }) }
        // A user's own files, also hidden or .tmp ones, are never touched.
        val own = listOf(".fanotes-download-notes.tmp", "Skript.tmp", ".hidden", "Skript.pdf.fanotes-download-0123456789abcdef.tmp")
        for (name in own) File(folder, name).writeText("mine")

        // A write of another file in the same folder is streaming now: its staging document stays.
        val busy = StagingDocuments.begin("vault-a", "Docs", "Gross.pdf")
        val busyStaging = File(folder, stagedDocumentName("Gross.pdf", true)).apply { writeBytes(ByteArray(100)) }
        try {
            val removed = sweepFolder()
            assertEquals(setOf("Docs/${stagedDocumentName("Skript.pdf", true)}", "Docs/$suffixed"), removed)
            assertTrue(busyStaging.isFile, "a staging document in use stays")
            assertTrue(backup.isFile, "a backup whose target is missing is never removed")
            for (name in own) assertTrue(File(folder, name).isFile, name)
            // The same folder name in another vault is not the write in use.
            assertEquals(setOf("Docs/${busyStaging.name}"), sweepFolder(vault = "vault-b").also { busyStaging.writeBytes(ByteArray(100)) })
        } finally {
            StagingDocuments.end(busy)
        }
        // Once that write returned, a leftover of it is an orphan too.
        assertEquals(setOf("Docs/${busyStaging.name}"), sweepFolder())
        // The killed download, tried again, completes normally; the backup is put back by recoverStaged, not the sweep.
        val size = 200_000L
        val (sha, _) = hash(size, 9)
        assertEquals(StagedWrite.WRITTEN, writeStaged(killed, { Generated(size, 9) }, size, sha))
        assertEquals(sha, killed.target.inputStream().use { streamSha256(it) }.first)
        recoverStaged(FakeFolder("Buch.pdf"))
        assertTrue(File(folder, "Buch.pdf").readBytes().contentEquals(ByteArray(500) { 5 }))
    }

    @Test
    fun aStagingDocumentIsInUseFromBeforeItExistsUntilTheWriteReturned() {
        val size = 300_000L
        val (sha, _) = hash(size, 11)
        val target = FakeFolder("Lang.pdf")
        var sweptMidStream: Set<String>? = null
        val inUse = StagingDocuments.begin("vault-a", "Docs", "Lang.pdf")
        try {
            val source = {
                object : InputStream() {
                    val inner = Generated(size, 11)
                    override fun read(): Int = inner.read()
                    override fun read(b: ByteArray, off: Int, len: Int): Int {
                        // Halfway through, a cycle's walk sweeps the folder.
                        if (sweptMidStream == null && File(folder, stagedDocumentName("Lang.pdf", true)).length() > 0) sweptMidStream = sweepFolder()
                        return inner.read(b, off, len)
                    }
                }
            }
            assertEquals(StagedWrite.WRITTEN, writeStaged(target, source, size, sha))
        } finally {
            StagingDocuments.end(inUse)
        }
        assertEquals(emptySet(), sweptMidStream, "nothing was removed while it was written")
        assertEquals(sha, target.target.inputStream().use { streamSha256(it) }.first)
    }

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

    /**
     * Review of #1963: a process killed between the two renames leaves the target missing and its backup beside it.
     * The next write (and the scan, through the journal) renames the backup back; it is never deleted while the
     * target is missing, so the file never looks deleted.
     */
    @Test
    fun aKillBetweenTheRenamesPutsThePreviousFileBack() {
        val previous = ByteArray(7000) { (it % 13).toByte() }
        val target = FakeFolder("Skript.pdf")
        target.target.writeBytes(previous)
        // Killed after "target -> backup", before "staging -> target".
        target.journal.begin("Docs/Skript.pdf")
        assertTrue(target.target.renameTo(File(folder, stagedDocumentName("Skript.pdf", false))))
        File(folder, stagedDocumentName("Skript.pdf", true)).writeBytes(ByteArray(300))
        assertEquals(listOf("Docs/Skript.pdf"), target.journal.pending())
        // The scan's recovery: the previous file is back, byte for byte, and nothing else stays.
        recoverStaged(target)
        assertTrue(previous.contentEquals(target.target.readBytes()))
        assertEquals(emptyList(), target.leftovers())
        assertEquals(emptyList(), target.journal.pending())

        // The same kill, then the next write fails: the previous file is still put back first.
        assertTrue(target.target.renameTo(File(folder, stagedDocumentName("Skript.pdf", false))))
        val size = 100_000L
        val (sha, _) = hash(size, 9)
        assertFailsWith<java.io.IOException> { writeStaged(target, { Generated(size, 9, failAt = 10) }, size, sha) }
        assertTrue(previous.contentEquals(target.target.readBytes()))
        assertEquals(emptyList(), target.leftovers())
        // And a write that goes through replaces it as usual.
        assertTrue(target.target.renameTo(File(folder, stagedDocumentName("Skript.pdf", false))))
        assertEquals(StagedWrite.WRITTEN, writeStaged(target, { Generated(size, 9) }, size, sha))
        assertEquals(sha, target.target.inputStream().use { streamSha256(it) }.first)
        assertEquals(emptyList(), target.leftovers())
    }

    @Test
    fun leftoversOfAKilledWriteAreRemovedByTheNextOne() {
        val target = FakeFolder("Skript.pdf")
        target.target.writeBytes(ByteArray(50))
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
