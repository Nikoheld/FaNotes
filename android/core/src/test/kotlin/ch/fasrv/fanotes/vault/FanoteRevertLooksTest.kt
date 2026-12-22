package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import java.io.IOException
import java.nio.file.Files
import java.nio.file.Path
import java.util.stream.Collectors
import java.util.stream.IntStream
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** "Convert back" while one look at a file fails or does not show it: nothing is decided from such a look. */
class FanoteRevertLooksTest {
    private enum class Miss { ERROR, ABSENT }

    /** [inner], where the look number [at] at [path] (0: every look) fails or does not show the file. */
    private class Flaky(private val inner: VaultIo, private val path: String, private val at: Int, private val how: Miss) : VaultIo by inner {
        var looks = 0
        private fun missed(): Boolean {
            looks += 1
            if (at != 0 && looks != at) return false
            if (how == Miss.ERROR) throw IOException("the drive does not answer")
            return true
        }
        private fun <T> file(asked: String, absent: T, read: () -> T): T = if (asked == path && missed()) absent else read()
        private fun listing(read: List<VaultEntry>) = if (read.any { it.path == path } && missed()) read.filter { it.path != path } else read
        override fun exists(path: String) = file(path, false) { inner.exists(path) }
        override fun size(path: String) = file(path, -1L) { inner.size(path) }
        override fun read(path: String) = file(path, null) { inner.read(path) }
        override fun openInput(path: String) = file(path, null) { inner.openInput(path) }
        override fun openSource(path: String) = file(path, null) { inner.openSource(path) }
        override fun list(directory: String) = listing(inner.list(directory))
        override fun walkFiles() = listing(inner.walkFiles())
    }

    private val picture = FanoteTestVault.WORKSHEET_ID
    private val taken = "1${picture.drop(1)}"

    private fun put(root: Path, path: String, bytes: ByteArray) {
        Files.createDirectories(root.resolve(path).parent)
        Files.write(root.resolve(path), bytes)
    }

    private fun migration(io: VaultIo) =
        FanoteMigration(io, Files.createTempDirectory("revert-work").toFile(), FanoteTestVault.generator, now = { 1_765_000_000_000L }, busyWaitMs = 0)

    /** The files of the user: without the journal, the backup and the list of old names. */
    private fun files(root: Path) = DirectoryVault(root).walkFiles().map { it.path }
        .filter { !it.startsWith(FANOTE_LEGACY_BACKUP_DIR) && it != FANOTE_MIGRATION_JOURNAL && it != FANOTE_ALIASES_PATH }
        .sorted().associateWith { streamSha256(Files.newInputStream(root.resolve(it))).first }

    private val ink = serializeFamd("", JsonValue.Obj(linkedMapOf("pdfFrame" to jsonNumber(2.0)))).encodeToByteArray()

    /**
     * A text and a PDF of one name with handwriting and side pages, a note with two pictures (one id has another picture
     * by now) and one that was edited since: converted.
     */
    private fun converted(): Path {
        val root = Files.createTempDirectory("fanote-revert-looks")
        put(root, "S/Mix.md", "# Mix\n".encodeToByteArray())
        put(root, "S/Mix.pdf", FanoteTestVault.pdfBytes)
        put(root, "S/Mix.famd", ink)
        put(root, "${PDF_SIDE_DIR}S/Mix.pdf.famd", ink)
        put(root, "Bild.md", "# Bild\n\n<!-- fanotes-worksheet:$picture -->\n<!-- fanotes-worksheet:$taken -->\n".encodeToByteArray())
        put(root, ".fanotes/worksheets/$picture.png", byteArrayOf(1, 2, 3))
        put(root, ".fanotes/worksheets/$taken.png", byteArrayOf(4, 5, 6))
        put(root, "Neu.md", "# Neu\n".encodeToByteArray())
        val io = DirectoryVault(root)
        assertTrue(migration(io).run().finished)
        val workspace = FanoteWorkspace(io, Files.createTempDirectory("revert-ws").toFile(), FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }))
        workspace.editing("Neu.fanote") { session ->
            session.treeIo.write(session.treeIo.walkFiles().first { it.path.endsWith(".md") }.path, "# Neuer\n".encodeToByteArray())
            workspace.markEdited(session)
        }
        workspace.close("Neu.fanote")
        put(root, ".fanotes/worksheets/$taken.png", byteArrayOf(7, 8, 9))
        return root
    }

    private fun expectSame(how: Miss) {
        val whole = converted()
        assertEquals(emptyList(), migration(DirectoryVault(whole)).revert().failed)
        val expected = files(whole)
        assertEquals(8, expected.size, "${expected.keys}")
        assertTrue(expected.keys.none(::isFanotePath))
        val wrong = ArrayList<String>()
        val archives = listOf("S/Mix.fanote", "S/Mix (2).fanote", "Bild.fanote", "Neu.fanote")
        // The id of a run has a random end: the backup folder is found by name in each vault.
        fun backup(root: Path) = "$FANOTE_LEGACY_BACKUP_DIR/${migration(DirectoryVault(root)).readJournal()!!.id}"
        for (looked in archives + expected.keys + expected.keys.map { "BACKUP/$it" } + FANOTE_MIGRATION_JOURNAL) {
            fun at(root: Path) = if (looked.startsWith("BACKUP/")) backup(root) + looked.removePrefix("BACKUP") else looked
            val looks = converted().let { root -> Flaky(DirectoryVault(root), at(root), -1, how).also { migration(it).revert() }.looks }
            // Also one that fails all the time. (A file no look shows is not there.)
            val always = how == Miss.ERROR && (looked in archives || looked.startsWith("BACKUP/"))
            wrong += IntStream.rangeClosed(if (always) 0 else 1, looks).parallel().mapToObj { number ->
                val root = converted()
                val first = runCatching { migration(Flaky(DirectoryVault(root), at(root), number, how)).revert() }.getOrNull()
                val after = files(root)
                val say = "$looked, look $number of $looks: "
                val problem = when {
                    first != null && first.failed.isEmpty() && after != expected -> "$say reported as done, but ${after.keys}"
                    else -> {
                        val again = migration(DirectoryVault(root)).revert()
                        if (again.failed.isNotEmpty() || files(root) != expected) "$say after another try ${again.failed} ${files(root).keys} (first: ${first?.failed})" else null
                    }
                }
                root.toFile().deleteRecursively()
                problem.orEmpty()
            }.collect(Collectors.toList()).filter { it.isNotEmpty() }
        }
        assertEquals(emptyList(), wrong, "${wrong.size} looks changed the result\n${wrong.joinToString("\n")}\n")
    }

    @Test
    fun aLookThatFailsChangesNothing() = expectSame(Miss.ERROR)

    @Test
    fun aFileThatIsNotThereForAMomentChangesNothing() = expectSame(Miss.ABSENT)

    /** The backup of one file cannot be read all through "convert back": its note keeps the archive until it can. */
    @Test
    fun aNoteWhoseBackupCannotBeReadKeepsItsArchive() {
        val expected = converted().let { migration(DirectoryVault(it)).revert(); files(it) }
        val root = converted()
        val io = DirectoryVault(root)
        val backup = "$FANOTE_LEGACY_BACKUP_DIR/${migration(io).readJournal()!!.id}/Bild.md"
        val archive = io.read("Bild.fanote")
        val report = migration(Flaky(io, backup, 0, Miss.ERROR)).revert()
        // The folder of that file cannot be listed either, so nobody knows whether the edited archive has a free name there.
        assertEquals(listOf("Bild.md", "Neu.md"), report.failed.map { it.first }.sorted())
        assertTrue(io.exists("Neu.fanote"))
        // The report names the file it is about.
        assertEquals("$backup cannot be read right now", report.failed.toMap()["Bild.md"])
        assertEquals(false, migration(io).readJournal()!!.reverted)
        assertTrue(archive.contentEquals(io.read("Bild.fanote")))
        assertEquals(emptyList(), migration(io).revert().failed)
        assertEquals(expected, files(root))
    }

    /** No look shows the backup of a file, so it is gone: the note comes whole from its archive, which goes into the backup. */
    @Test
    fun aNoteWithoutItsBackupComesFromItsArchive() {
        val expected = converted().let { migration(DirectoryVault(it)).revert(); files(it) }
        val root = converted()
        val io = DirectoryVault(root)
        val folder = "$FANOTE_LEGACY_BACKUP_DIR/${migration(io).readJournal()!!.id}"
        val archive = io.read("Bild.fanote")
        assertEquals(emptyList(), migration(Flaky(io, "$folder/Bild.md", 0, Miss.ABSENT)).revert().failed)
        assertEquals(expected, files(root))
        assertTrue(archive.contentEquals(io.read("$folder/Bild.fanote")))
    }

    /** The list of an earlier run is damaged or never answers: that run is reported, and the others are undone. */
    @Test
    fun anEarlierRunWhoseListCannotBeReadStopsNoOtherRun() {
        for (how in listOf("no answer", "not shown", "folder", "damaged")) {
            val root = Files.createTempDirectory("fanote-runs")
            val io = DirectoryVault(root)
            for (name in listOf("Eins", "Zwei", "Drei")) {
                put(root, "$name.md", "# $name\n".encodeToByteArray())
                assertTrue(migration(io).run().finished)
            }
            val list = io.walkFiles().map { it.path }.filter { it.startsWith(FANOTE_LEGACY_BACKUP_DIR) && it.endsWith(".json") }
                .single { "Eins" in io.read(it)!!.decodeToString() }
            val intact = io.read(list)!!
            if (how == "damaged") put(root, list, "{".encodeToByteArray())
            val folder = list.substringBeforeLast('/')
            val flaky = when (how) {
                "no answer" -> Flaky(io, list, 0, Miss.ERROR)
                "damaged" -> io
                else -> object : VaultIo by io {
                    override fun read(path: String) = if (path != list) io.read(path) else null
                    override fun list(directory: String) = if (directory == folder && how == "folder") throw IOException("the drive does not answer") else io.list(directory)
                }
            }
            val report = migration(flaky).revert()
            assertEquals(listOf(list), report.failed.map { it.first }, how)
            assertTrue(list in report.failed.single().second, how)
            assertEquals(setOf("Eins.fanote", "Zwei.md", "Drei.md"), files(root).keys, how)
            put(root, list, intact)
            assertEquals(emptyList(), migration(io).revert().failed, how)
            assertEquals(setOf("Eins.md", "Zwei.md", "Drei.md"), files(root).keys, how)
        }
    }

    /** It holds the pictures of every note, and a chosen folder is slow to list. */
    @Test
    fun thePictureFolderIsListedOnceForAllNotes() {
        val root = Files.createTempDirectory("fanote-pictures")
        for (i in 1..12) {
            val id = "%08x-1111-4222-8333-944455556666".format(i)
            put(root, "N$i.md", "# N$i\n\n<!-- fanotes-worksheet:$id -->\n".encodeToByteArray())
            put(root, "$WORKSHEETS_DIR$id.png", byteArrayOf(i.toByte()))
        }
        val before = files(root)
        val inner = DirectoryVault(root)
        assertTrue(migration(inner).run().finished)
        var listings = 0
        val io = object : VaultIo by inner {
            override fun list(directory: String): List<VaultEntry> {
                if (directory.trim('/') == WORKSHEETS_DIR.trim('/')) listings += 1
                return inner.list(directory)
            }
        }
        assertEquals(12, migration(io).revert().restored)
        assertEquals(before, files(root))
        assertTrue(listings <= 1, "$listings listings")
    }

    /** An archive goes into the backup beside another one of its name, also when that one is not shown for a moment. */
    @Test
    fun aParkedArchiveIsNeverLeftOut() {
        val looks = 6
        for (number in 1..looks) {
            val root = converted()
            val io = DirectoryVault(root)
            val folder = "$FANOTE_LEGACY_BACKUP_DIR/${migration(io).readJournal()!!.id}"
            put(root, "$folder/Neu.fanote", byteArrayOf(9))
            val edited = Files.readAllBytes(root.resolve("Neu.fanote"))
            migration(Flaky(io, "$folder/Neu.fanote", number, Miss.ABSENT)).revert()
            migration(io).revert()
            assertTrue(byteArrayOf(9).contentEquals(io.read("$folder/Neu.fanote")), "look $number")
            assertTrue(edited.contentEquals(io.read("$folder/Neu.fanote.2")), "look $number")
        }
    }

    /** The PDF that came beside a text the storage does not answer for waits for it, and the report says so. */
    @Test
    fun aNewNoteBehindAStuckOneIsReportedAsWaiting() {
        val root = Files.createTempDirectory("fanote-waiting")
        put(root, "Heft.md", "# Heft\n".encodeToByteArray())
        val io = DirectoryVault(root)
        // The old text cannot be deleted: its archive is written, and the note stays begun.
        val stuck = object : VaultIo by io {
            override fun delete(path: String) = if (path == "Heft.md") throw IOException("the drive does not answer") else io.delete(path)
        }
        assertEquals(listOf("Heft.md"), migration(stuck).run().failed.map { it.first })
        put(root, "Heft.pdf", FanoteTestVault.pdfBytes)
        val report = migration(stuck).run()
        assertEquals(listOf("Heft.md", "Heft.pdf"), report.failed.map { it.first }.sorted())
        assertEquals("Heft.pdf waits for Heft.md", report.failed.toMap()["Heft.pdf"])
        // Once the drive answers, the text is done and then the PDF, and nothing waits any more.
        migration(io).run()
        assertEquals(emptyList(), migration(io).run().failed)
        assertEquals(setOf("Heft.fanote", "Heft (2).fanote"), files(root).keys)
    }
}
