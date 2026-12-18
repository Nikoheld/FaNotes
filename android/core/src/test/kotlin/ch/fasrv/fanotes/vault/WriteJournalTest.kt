package ch.fasrv.fanotes.vault

import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * N1-AS5: a SAF document is written by truncating it first ("wt"). A provider stand-in that can be cut off after
 * any number of bytes shows that a journaled write never leaves a short note behind for good.
 */
class WriteJournalTest {
    private val dir = Files.createTempDirectory("fanotes-write-journal").toFile()

    @AfterTest
    fun cleanUp() {
        dir.deleteRecursively()
    }

    /** The provider: a map of documents with a modification time, and a "wt" write that can stop half way. */
    private class Provider {
        val documents = linkedMapOf<String, Pair<ByteArray, Long>>()
        var clock = 1_000L
        var cutAfter: Int? = null

        fun previous(path: String) = documents[path]?.let { WriteJournal.Previous(it.first.size.toLong(), it.second) }

        fun truncateAndWrite(path: String, bytes: ByteArray) {
            clock += 1
            documents[path] = ByteArray(0) to clock
            val cut = cutAfter
            if (cut != null) {
                documents[path] = bytes.copyOf(minOf(cut, bytes.size)) to clock
                cutAfter = null
                throw IllegalStateException("killed mid-write")
            }
            documents[path] = bytes to clock
        }

        /** What SafVault.write does. */
        fun journaledWrite(journal: WriteJournal, path: String, bytes: ByteArray) {
            journal.begin(path, bytes, previous(path))
            truncateAndWrite(path, bytes)
            if (documents[path]!!.first.size != bytes.size) error("short")
            journal.finish(path)
        }

        fun recover(journal: WriteJournal) = journal.recover(
            current = { documents[it]?.first },
            stat = { previous(it) },
            write = { path, bytes -> truncateAndWrite(path, bytes) },
        )
    }

    @Test
    fun aWriteCutOffAtAnyByteIsCompletedAfterARestart() {
        val old = "# Notiz\n\nalter Stand mit viel Text\n".repeat(20).encodeToByteArray()
        val new = "# Notiz\n\nneuer Stand\n".repeat(30).encodeToByteArray()
        for (cut in listOf(0, 1, 17, new.size / 2, new.size - 1)) {
            dir.listFiles()?.forEach { it.delete() }
            val provider = Provider()
            provider.documents["Notiz.md"] = old to 1L
            val journal = WriteJournal(dir)
            provider.cutAfter = cut
            runCatching { provider.journaledWrite(journal, "Notiz.md", new) }
            assertTrue(journal.isPending("Notiz.md"), "cut after $cut: the note counts as unfinished")
            // The app starts again: a new journal reads the record back.
            val restarted = WriteJournal(dir)
            assertTrue(restarted.isPending("Notiz.md"))
            provider.recover(restarted)
            assertTrue(provider.documents["Notiz.md"]!!.first.contentEquals(new), "cut after $cut: completed from the journal")
            assertFalse(restarted.isPending("Notiz.md"))
            assertFalse(WriteJournal(dir).isPending("Notiz.md"), "and the record is gone")
        }
    }

    @Test
    fun aNewerWriteStartedDuringRecoveryIsNeverOverwrittenWithOlderBytes() {
        val provider = Provider()
        val journal = WriteJournal(dir)
        val first = "erste Fassung\n".encodeToByteArray()
        val second = "zweite, neuere Fassung\n".encodeToByteArray()
        provider.documents["A.md"] = ByteArray(0) to 5L
        journal.begin("A.md", first, provider.previous("A.md"))
        // Between listing the record and writing, the editor finishes the first save and starts the next (truncated, not yet written).
        journal.recover(
            current = { provider.documents[it]?.first },
            stat = { provider.previous(it) },
            write = { path, bytes -> provider.truncateAndWrite(path, bytes) },
            exclusive = { _, block ->
                provider.documents["A.md"] = first to 6L
                journal.finish("A.md")
                journal.begin("A.md", second, provider.previous("A.md"))
                provider.documents["A.md"] = ByteArray(0) to 7L
                block()
            },
        )
        assertEquals(0, provider.documents["A.md"]!!.first.size, "the stale record must not write")
        assertTrue(journal.isPending("A.md"), "the newer write's record stays")
    }

    @Test
    fun aWriteThatNeverStartedIsCompletedToo() {
        // The provider kept the previous version (a pipe that was closed before it replaced the file).
        val provider = Provider()
        val old = "alt\n".encodeToByteArray()
        provider.documents["A.md"] = old to 5L
        val journal = WriteJournal(dir)
        journal.begin("A.md", "neu und laenger\n".encodeToByteArray(), provider.previous("A.md"))
        provider.recover(WriteJournal(dir))
        assertEquals("neu und laenger\n", provider.documents["A.md"]!!.first.decodeToString())
    }

    @Test
    fun aDocumentChangedOutsideTheAppAfterTheCutIsNeverWrittenOver() {
        val provider = Provider()
        provider.documents["A.md"] = "alt\n".encodeToByteArray() to 5L
        val journal = WriteJournal(dir)
        provider.cutAfter = 2
        runCatching { provider.journaledWrite(journal, "A.md", "neuer Text\n".encodeToByteArray()) }
        provider.documents["A.md"] = "von einer anderen App\n".encodeToByteArray() to 99L
        provider.recover(journal)
        assertEquals("von einer anderen App\n", provider.documents["A.md"]!!.first.decodeToString())
        assertTrue(journal.isPending("A.md"), "it stays unfinished, so the sync does not act on it")
        // The next save from the app supersedes it.
        provider.journaledWrite(journal, "A.md", "gespeichert\n".encodeToByteArray())
        assertFalse(journal.isPending("A.md"))
    }

    @Test
    fun aCompletedWriteLeavesNoRecordAndAHalfWrittenRecordIsIgnored() {
        val provider = Provider()
        val journal = WriteJournal(dir)
        provider.journaledWrite(journal, "B.md", "fertig\n".encodeToByteArray())
        assertFalse(journal.isPending("B.md"))
        assertFalse(journal.hasPending())
        // A record cut off before its rename was never in effect, and one with junk is dropped.
        java.io.File(dir, "x.write.tmp").writeText("half")
        java.io.File(dir, "y.write").writeText("junk")
        val restarted = WriteJournal(dir)
        assertFalse(restarted.hasPending())
        assertTrue(dir.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun aFolderDeletedOnPurposeIsNotBroughtBackByAnUnfinishedWrite() {
        val provider = Provider()
        val journal = WriteJournal(dir)
        provider.cutAfter = 1
        runCatching { provider.journaledWrite(journal, "Ordner/C.md", "text\n".encodeToByteArray()) }
        provider.documents.remove("Ordner/C.md")
        journal.forget("Ordner")
        provider.recover(WriteJournal(dir))
        assertTrue("Ordner/C.md" !in provider.documents)
    }

    @Test
    fun aSaveAfterACutOffWriteCompletesTheCutOffRecordBeforeItReplacesIt() {
        val old = "# Notiz\n\nalt\n".repeat(10).encodeToByteArray()
        val interrupted = "# Notiz\n\nneuer Stand mit mehr Text\n".repeat(20).encodeToByteArray()
        val provider = Provider()
        provider.documents["Notiz.md"] = old to 1L
        provider.cutAfter = 25
        runCatching { provider.journaledWrite(WriteJournal(dir), "Notiz.md", interrupted) }
        assertTrue(provider.documents["Notiz.md"]!!.first.size < interrupted.size, "the document is truncated")
        // The app starts again; the editor saves before any scan recovered the record.
        val restarted = WriteJournal(dir)
        val edited = "# Notiz\n\nneuer".encodeToByteArray()
        var documentAtBegin: ByteArray? = null
        restarted.beginSettled("Notiz.md", edited, previous = { documentAtBegin = provider.documents["Notiz.md"]!!.first; provider.previous("Notiz.md") }, settle = { provider.recover(restarted) })
        assertTrue(documentAtBegin!!.contentEquals(interrupted), "the cut-off write was completed first")
        // And the new record is the pending one now.
        provider.truncateAndWrite("Notiz.md", edited)
        restarted.finish("Notiz.md")
        assertFalse(WriteJournal(dir).isPending("Notiz.md"))
    }
}
