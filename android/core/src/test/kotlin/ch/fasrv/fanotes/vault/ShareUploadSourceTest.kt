package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ByteArrayFanoteSource
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteSource
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.writeFanote
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FilterInputStream
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** What the conversion and the lists must hold for uploads that happen on their own. */
class ShareUploadSourceTest {
    private fun put(root: Path, path: String, text: String) {
        Files.createDirectories(root.resolve(path).parent)
        Files.writeString(root.resolve(path), text)
    }

    /** `S/Plan.md` beside another `S/Plan.fanote`, and one plain note whose archive keeps its name. */
    private fun vault(): Path {
        val root = Files.createTempDirectory("share-source")
        put(root, "S/Plan.md", "MY NOTE\n")
        put(root, "S/Text.md", "TEXT\n")
        Files.write(root.resolve("S/Plan.fanote"), newMarkdownFanote("Plan", "OTHER NOTE\n".toByteArray(), FanoteTestVault.generator, "2026-01-01T00:00:00.000Z"))
        return root
    }

    private fun migration(
        io: VaultIo,
        hooks: MigrationSyncHooks = object : MigrationSyncHooks {},
        checkpoint: (MigrationItem) -> Unit = {},
    ) = FanoteMigration(io, Files.createTempDirectory("share-work").toFile(), FanoteTestVault.generator, deviceName = { "Test" }, hooks = hooks, checkpoint = checkpoint)

    private val moved = mapOf("S/Plan.md" to "S/Plan (2).fanote", "S/Text.md" to "S/Text.fanote")

    @Test
    fun everyAliasIsOnDiskBeforeItsOldFileGoes() {
        val io = DirectoryVault(vault())
        val seen = LinkedHashMap<String, String?>()
        val hooks = object : MigrationSyncHooks {
            override fun legacyRemoved(legacy: String, archive: String) {
                assertTrue(io.exists(legacy), "asked before the removal")
                seen[legacy] = noteAliases(io)[legacy]
            }
        }
        assertTrue(migration(io, hooks).run().finished)
        assertEquals<Map<String, String?>>(moved, seen)
    }

    @Test
    fun aKillRightAfterARemovalLeavesTheAlias() {
        for ((legacy, archive) in moved) {
            val io = DirectoryVault(vault())
            assertFailsWith<MigrationKilled> {
                migration(io, checkpoint = { if (it.main == legacy && it.state == MigrationItemState.REMOVED) throw MigrationKilled() }).run()
            }
            assertTrue(!io.exists(legacy))
            assertEquals(archive, noteAliases(io)[legacy], legacy)
            assertEquals(archive, noteFileOf(io, legacy), legacy)
        }
    }

    @Test
    fun anOldNameStaysWithTheNoteThatHadItFirst() {
        val io = DirectoryVault(vault())
        assertTrue(migration(io).run().finished)
        // An old device brings another S/Text.md: it gets a number, and the old name stays where it led.
        io.write("S/Text.md", "A SECOND NOTE\n".toByteArray())
        assertTrue(migration(io).run().finished)
        assertTrue(io.exists("S/Text (2).fanote"))
        assertEquals("S/Text.fanote", noteAliases(io)["S/Text.md"])
        // The note that had an old name is gone: the name is free for the one that has it now.
        io.delete("S/Plan (2).fanote")
        io.delete("S/Plan.fanote")
        io.write("S/Plan.md", "A NEW PLAN\n".toByteArray())
        assertTrue(migration(io).run().finished)
        assertEquals("S/Plan.fanote", noteAliases(io)["S/Plan.md"])
    }

    /** A run of the version before wrote its aliases only at the very end: stopped before that, it wrote none. */
    @Test
    fun aResumedRunOfAnEarlierVersionNamesOnlyArchivesThatStillHoldTheNote() {
        val io = DirectoryVault(vault())
        assertTrue(migration(io).run().finished)
        val journal = migration(io).readJournal()!!
        fun resumeWithoutAliases(): Map<String, String> {
            io.delete(FANOTE_ALIASES_PATH)
            io.write(FANOTE_MIGRATION_JOURNAL, journal.copy(finishedAt = null).toJson().encodeToByteArray())
            assertTrue(migration(io).run().finished)
            return noteAliases(io)
        }
        assertEquals(moved, resumeWithoutAliases())
        // Another note has the name by now.
        io.write("S/Text.fanote", newMarkdownFanote("Text", "SOMETHING ELSE\n".toByteArray(), FanoteTestVault.generator, "2026-12-02T00:00:00.000Z"))
        assertEquals(mapOf("S/Plan.md" to "S/Plan (2).fanote"), resumeWithoutAliases())
    }

    private fun files(io: VaultIo) = io.walkFiles().map { it.path }.sorted()

    @Test
    fun anAliasListThatCannotBeReadEndsTheRunBeforeAnythingIsWritten() {
        val inner = DirectoryVault(vault())
        inner.write(FANOTE_ALIASES_PATH, """{"v":1,"aliases":{"Alt.md":"Alt (2).fanote"}}""".toByteArray())
        val before = files(inner)
        for (offline in listOf(
            object : VaultIo by inner { override fun read(path: String) = if (path == FANOTE_ALIASES_PATH) null else inner.read(path) },
            object : VaultIo by inner { override fun read(path: String) = if (path == FANOTE_ALIASES_PATH) throw java.io.IOException("offline") else inner.read(path) },
        )) {
            val report = migration(offline).run()
            assertTrue(!report.finished && report.converted == 0 && report.failed.isEmpty(), report.toString())
            assertEquals(before, files(inner), "no archive, no journal")
        }
        // Readable again: each note gets one archive, not a second one beside a left-over of the failed run.
        assertTrue(migration(inner).run().finished)
        assertEquals(listOf("S/Plan (2).fanote", "S/Plan.fanote", "S/Text.fanote"), files(inner).filter { isFanotePath(it) && !it.startsWith(".") })
        assertEquals(moved + ("Alt.md" to "Alt (2).fanote"), noteAliases(inner))
    }

    @Test
    fun anAliasListThatFailsInTheMiddleStopsTheRunAndTheNextOneGoesOn() {
        for (failFrom in listOf(1, 2)) {
            val inner = DirectoryVault(vault())
            var writes = 0
            val failing = object : VaultIo by inner {
                override fun write(path: String, bytes: ByteArray) {
                    if (path == FANOTE_ALIASES_PATH && ++writes >= failFrom) throw java.io.IOException("full")
                    inner.write(path, bytes)
                }
            }
            val report = migration(failing).run()
            assertTrue(!report.finished && report.failed.isEmpty(), report.toString())
            assertTrue(inner.exists("S/Text.md"), "without an alias the old file stays")
            assertTrue(migration(inner).run().finished)
            assertEquals(listOf("S/Plan (2).fanote", "S/Plan.fanote", "S/Text.fanote"), files(inner).filter { isFanotePath(it) && !it.startsWith(".") })
            assertEquals(moved, noteAliases(inner))
        }
    }

    @Test
    fun aDamagedAliasListIsKeptBesideTheNewOne() {
        val io = DirectoryVault(vault())
        val damaged = """{"v":1,"aliases":{"Alt.md":"Alt (2).fanote",""".toByteArray()
        io.write(FANOTE_ALIASES_PATH, damaged)
        assertTrue(migration(io).run().finished)
        assertEquals(moved, noteAliases(io))
        assertTrue(io.read(FANOTE_ALIASES_UNREADABLE_PATH)!!.contentEquals(damaged))
        // A second damaged list does not replace the first one's text.
        val again = "[1".toByteArray()
        io.write(FANOTE_ALIASES_PATH, again)
        io.write("S/Neu.md", "neu\n".toByteArray())
        assertTrue(migration(io).run().finished)
        assertTrue(io.read(FANOTE_ALIASES_UNREADABLE_PATH)!!.contentEquals(damaged))
        val kept = io.list(".fanotes").map { it.path }.filter { it.startsWith(".fanotes/fanote-aliases.unreadable-") }
        assertTrue(kept.size == 1 && io.read(kept.single())!!.contentEquals(again), kept.toString())
    }

    /** The record of a link learns the archive only when the old file is really gone. */
    @Test
    fun aFileThatStaysIsNeverAnnouncedAsGone() {
        val io = DirectoryVault(vault())
        val gone = ArrayList<String>()
        val hooks = object : MigrationSyncHooks {
            override fun legacyRemoved(legacy: String, archive: String) {
                if (legacy == "S/Plan.md") throw MigrationKilled()
            }
            override fun legacyGone(legacy: String, archive: String) {
                assertTrue(!io.exists(legacy))
                gone += legacy
            }
        }
        assertFailsWith<MigrationKilled> { migration(io, hooks).run() }
        assertEquals(emptyList<String>(), gone.filter { it == "S/Plan.md" })
    }

    /** One write of the list per converted note, before its file goes: measured for a vault of 400 notes. */
    @Test
    fun theAliasListCostsOneWritePerConvertedNote() {
        val root = Files.createTempDirectory("share-alias-cost")
        for (i in 0 until 400) put(root, "Schule/Fach ${i % 8}/Notiz Nummer $i.md", "text $i\n")
        val inner = DirectoryVault(root)
        var writes = 0
        var bytes = 0L
        var journal = 0L
        val counting = object : VaultIo by inner {
            override fun write(path: String, bytes_: ByteArray) {
                if (path == FANOTE_ALIASES_PATH) { writes++; bytes += bytes_.size }
                if (path == FANOTE_MIGRATION_JOURNAL) journal += bytes_.size
                inner.write(path, bytes_)
            }
        }
        val started = System.nanoTime()
        assertTrue(migration(counting).run().finished)
        println("alias cost, 400 notes: $writes writes, ${bytes / 1024} KiB in all, ${inner.size(FANOTE_ALIASES_PATH) / 1024} KiB at the end; " +
            "journal ${journal / 1024} KiB; conversion ${(System.nanoTime() - started) / 1_000_000} ms")
        assertEquals(400, writes)
        // Every write holds the whole list, so the sum grows with the square of the count: it must stay near what the
        // journal, rewritten after every note as well, costs anyway.
        assertTrue(bytes < journal * 2, "the list costs about what the journal written beside it does: $bytes, $journal")
    }

    /** A chosen folder (SAF) as [DocumentTree] sees it, every provider call counted. */
    private class ChosenFolder(root: File, private val seekable: Boolean) {
        var listings = 0
        var read = 0L
        private val tree = DocumentTree(object : DocumentSource {
            override fun children(directoryId: String): List<DocumentChild> {
                listings++
                return File(directoryId).listFiles()!!.map { DocumentChild(it.path, it.name, it.isDirectory, it.isFile, it.length(), it.lastModified()) }
            }
            override fun open(documentId: String): InputStream = object : FilterInputStream(File(documentId).inputStream()) {
                override fun read(b: ByteArray, off: Int, len: Int): Int = `in`.read(b, off, len).also { if (it > 0) read += it }
            }
        }, root.path)
        private fun sourceAt(id: String): FanoteSource? {
            if (!seekable) return null
            val inner = ByteArrayFanoteSource(File(id).readBytes())
            return object : FanoteSource by inner {
                override fun readFully(position: Long, target: ByteArray, offset: Int, length: Int) {
                    read += length
                    inner.readFully(position, target, offset, length)
                }
            }
        }
        val io: VaultIo = object : VaultIo by DirectoryVault(root.toPath()) {
            override fun list(directory: String) = tree.list(directory)
            override fun list(directory: VaultEntry) = tree.list(directory)
            override fun walkFiles() = tree.walkFiles()
            override fun exists(path: String) = tree.find(path) != null
            override fun size(path: String) = tree.find(path)?.size ?: -1L
            override fun mtime(path: String) = tree.find(path)?.mtimeMs ?: 0L
            override fun read(path: String) = tree.read(path)
            override fun openInput(path: String) = tree.openInput(path)
            override fun readHead(path: String, maxBytes: Int) = tree.readHead(path, maxBytes)
            override fun readHead(entry: VaultEntry, maxBytes: Int) = tree.readHead(entry, maxBytes)
            override fun openSource(path: String) = tree.documentIdOf(path)?.let(::sourceAt)
            override fun openSource(entry: VaultEntry) = tree.documentIdOf(entry)?.let(::sourceAt)
        }
    }

    /** The same archive as another zip tool writes it, the manifest last: the first 16 KiB do not tell the kind. */
    private fun manifestLast(archive: ByteArray): ByteArray {
        val from = ZipInputStream(ByteArrayInputStream(archive))
        val entries = generateSequence { from.nextEntry?.let { it.name to from.readBytes() } }.toList()
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zip ->
            for ((name, bytes) in entries.sortedBy { it.first == "manifest.json" }) {
                zip.putNextEntry(ZipEntry(name)); zip.write(bytes); zip.closeEntry()
            }
        }
        return out.toByteArray()
    }

    @Test
    fun aListOfAChosenFolderLooksNoArchiveUpAgain() {
        val pdf = FanoteTestVault.pdfBytes
        val archive = manifestLast(
            writeFanote(
                FanoteWriteInput("pdf", "T", "2026-12-01T08:00:00.000Z", "2026-12-01T08:00:00.000Z", FanoteTestVault.generator,
                    mapOf(ENTRY_DOCUMENT_PDF to pdf, ENTRY_PREVIEW_PDF to placeholderPreviewPdf()), FanotePreviewInput.Source(UNRENDERED_PREVIEW_SOURCE)),
            ).bytes,
        )
        for (seekable in listOf(true, false)) {
            // A folder of its own each time: the kinds are remembered by path, size and time.
            val root = Files.createTempDirectory("share-cost-$seekable").toFile()
            for (i in 0 until 400) File(root, "f${i % 20}/n$i.fanote").apply { parentFile.mkdirs(); writeBytes(archive) }
            val folder = ChosenFolder(root, seekable)
            val started = System.nanoTime()
            val listed = NoteStore(folder.io).tree().sumOf { it.children.size }
            println("list of 400 PDF notes of ${archive.size / 1024} KiB, manifest last, provider ${if (seekable) "seeks" else "cannot seek"}: " +
                "${folder.listings} folder listings, ${folder.read / 1024} KiB read, ${(System.nanoTime() - started) / 1_000_000} ms")
            assertEquals(400, listed)
            assertTrue(folder.listings <= 41, "one listing per folder and level, none per note: ${folder.listings}")
            root.deleteRecursively()
        }
    }
}
