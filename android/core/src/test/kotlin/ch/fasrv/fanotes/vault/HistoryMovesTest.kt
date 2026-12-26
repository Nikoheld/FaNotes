package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.VaultStatsLoader
import java.nio.file.Files
import java.time.Instant
import java.time.ZoneId
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking

/** The earlier versions of the notes in a renamed folder: the rename does not wait for them, and none is lost or mixed up meanwhile. */
class HistoryMovesTest {
    private val root = Files.createTempDirectory("fanotes-history-later")
    private val vault = Counting(DirectoryVault(root))
    private val waiting = ArrayDeque<() -> Unit>()
    private val store = NoteStore(vault, deviceName = { "Test" }, afterMove = { waiting += it })
    private val stamp = Instant.now().toString()

    /** Counts what is asked of the vault under the histories: on shared storage every one of these lists the folder of all of them. */
    private class Counting(private val inner: VaultIo) : VaultIo by inner {
        var historyCalls = 0
        var failList: String? = null
        override val historyMoves = HistoryMoves(this)
        private fun count(path: String) { if (path.startsWith(".fanotes/history")) historyCalls += 1 }
        override fun read(path: String): ByteArray? { count(path); return inner.read(path) }
        override fun exists(path: String): Boolean { count(path); return inner.exists(path) }
        override fun write(path: String, bytes: ByteArray) { count(path); inner.write(path, bytes) }
        override fun move(from: String, to: String) { count(from); inner.move(from, to) }
        override fun list(directory: String): List<VaultEntry> {
            count(directory)
            if (directory == failList) throw java.io.IOException("not now")
            return inner.list(directory)
        }
        override fun list(directory: VaultEntry): List<VaultEntry> = list(directory.path)
    }

    @AfterTest
    fun clean() { root.toFile().deleteRecursively() }

    private fun add(vararg paths: String) = paths.forEach {
        vault.write(it, "neu\n".encodeToByteArray())
        recordNoteHistory(vault, it, "alt $it\n", stamp, "aa0001")
    }

    /** Read as the files lie, without bringing anything to its place. */
    private fun kept(path: String): List<String> =
        vault.list(historyDirectory(path)).filter { it.path.endsWith(".md") }.map { vault.read(it.path)!!.decodeToString() }

    private fun versions(path: String) = listNoteHistory(vault, path).map { readNoteHistory(vault, path, it.id).content }

    private fun runLater() { while (waiting.isNotEmpty()) waiting.removeFirst()() }

    @Test
    fun aRenameDoesNotWaitForTheHistoriesAndLooksOnlyAtThoseOfTheFolder() {
        for (number in 1..1_000) vault.write("${historyDirectory("Rest/$number.md")}/index.json", "{}".encodeToByteArray())
        for (number in 1..5) add("Bio/$number.md")
        vault.historyCalls = 0
        assertEquals("Biologie", store.rename("Bio", "Biologie"))
        assertEquals(0, vault.historyCalls, "before the rename is done")
        runLater()
        assertTrue(vault.historyCalls in 1..60, "${vault.historyCalls} calls for five notes among 1,000 histories")
        for (number in 1..5) assertEquals(listOf("alt Bio/$number.md\n"), kept("Biologie/$number.md"))
        assertNotNull(vault.historyMoves.settled)
    }

    @Test
    fun aSaveBeforeTheHistoriesAreMovedKeepsTheOldVersions() {
        add("Bio/Zelle.md", "Bio/Kern.md")
        store.rename("Bio", "Biologie")
        assertNull(vault.historyMoves.settled)
        store.keepInHistory(store.readNote("Biologie/Zelle.md"))
        assertEquals(listOf("neu\n", "alt Bio/Zelle.md\n"), versions("Biologie/Zelle.md"))
        assertEquals(listOf("alt Bio/Kern.md\n"), kept("Bio/Kern.md"), "the other note waits")
        runLater()
        assertEquals(listOf("neu\n", "alt Bio/Zelle.md\n"), versions("Biologie/Zelle.md"))
        assertEquals(listOf("alt Bio/Kern.md\n"), kept("Biologie/Kern.md"))
    }

    @Test
    fun aNewNoteAtTheOldPlaceNeverGetsTheOldHistory() {
        add("Bio/Zelle.md")
        store.rename("Bio", "Biologie")
        add("Bio/Zelle.md")
        store.keepInHistory(store.readNote("Bio/Zelle.md"))
        assertEquals(2, kept("Bio/Zelle.md").size)
        runLater()
        assertEquals(2, kept("Bio/Zelle.md").size)
        assertEquals(listOf("alt Bio/Zelle.md\n"), kept("Biologie/Zelle.md"))
        // Another folder takes the old name while the first one is still on its way.
        add("Chemie/Zelle.md")
        store.rename("Biologie", "Alt")
        store.rename("Chemie", "Biologie")
        assertEquals(listOf("alt Chemie/Zelle.md\n"), versions("Biologie/Zelle.md"))
        runLater()
        assertEquals(listOf("alt Bio/Zelle.md\n"), kept("Alt/Zelle.md"))
        assertEquals(listOf("alt Chemie/Zelle.md\n"), kept("Biologie/Zelle.md"))
    }

    @Test
    fun severalMovesInARowEndAtTheLastPlace() {
        add("A/eins.md", "A/Tief/zwei.md", "A/Tief/drei.md")
        store.rename("A", "B")
        assertEquals(listOf("alt A/Tief/drei.md\n"), versions("B/Tief/drei.md"))
        val out = store.moveEntry("B/Tief", "")
        store.rename("B", "C")
        val single = store.rename("$out/zwei.md", "neu")
        vault.mkdir("Ziel")
        val last = store.moveEntry("C", "Ziel")
        runLater()
        assertEquals(listOf("alt A/eins.md\n"), kept("$last/eins.md"))
        assertEquals(listOf("alt A/Tief/zwei.md\n"), kept(single))
        assertEquals(listOf("alt A/Tief/drei.md\n"), kept("$out/drei.md"))
        assertEquals(3, vault.list(".fanotes/history").size)
        // There and back again, half of it done in between.
        store.rename(out, "X")
        assertEquals(1, versions("X/drei.md").size)
        store.rename("X", out)
        runLater()
        assertEquals(listOf("alt A/Tief/drei.md\n"), kept("$out/drei.md"))
        assertEquals(listOf("alt A/Tief/zwei.md\n"), kept(single))
    }

    @Test
    fun aRenameDuringTheWorkIsFollowed() {
        val names = (1..6).map { "A/$it.md" }.toTypedArray()
        add(*names)
        store.rename("A", "B")
        // The first history is on its way when the folder is renamed again.
        var again = true
        val watched = object : VaultIo by vault {
            override val historyMoves = HistoryMoves(this)
            override fun move(from: String, to: String) {
                vault.move(from, to)
                if (from.startsWith(".fanotes/history") && again) { again = false; vault.move("B", "C"); historyMoves.moved("B", "C") }
            }
        }
        watched.historyMoves.moved("A", "B")
        watched.historyMoves.finish()
        for (name in names) assertEquals(listOf("alt $name\n"), kept("C" + name.removePrefix("A")))
    }

    @Test
    fun aFolderThatCannotBeReadNowIsTriedAgain() {
        add("Bio/Zelle.md")
        store.rename("Bio", "Biologie")
        vault.failList = "Biologie"
        runLater()
        assertNull(vault.historyMoves.settled)
        vault.failList = null
        add("Rest/x.md")
        store.rename("Rest", "Mehr")
        runLater()
        assertEquals(listOf("alt Bio/Zelle.md\n"), kept("Biologie/Zelle.md"))
        assertNotNull(vault.historyMoves.settled)
    }

    @Test
    fun whatIsTrashedMeanwhileHasItsHistoryWhenItComesBack() {
        add("Bio/Zelle.md", "Bio/Tief/Kern.md")
        store.rename("Bio", "Biologie")
        store.trashEntry("Biologie/Zelle.md", "t1", stamp)
        store.trashEntry("Biologie/Tief", "t2", stamp)
        runLater()
        assertEquals(listOf("alt Bio/Zelle.md\n"), kept(store.restoreTrash("t1")))
        assertEquals(listOf("alt Bio/Tief/Kern.md\n"), kept(store.restoreTrash("t2") + "/Kern.md"))
    }

    /** An open archive edits a working copy, whose versions go to the vault: also they find the history of the renamed folder. */
    @Test
    fun anArchiveEditedBeforeTheEndKeepsItsHistory() {
        val work = Files.createTempDirectory("fanotes-history-later-work").toFile()
        val archives = NoteStore(vault, deviceName = { "Test" }, afterMove = { waiting += it }, fanote = FanoteWorkspace(vault, work, FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true })))
        for (name in listOf("Zelle", "Kern")) {
            vault.write("Bio/$name.fanote", newMarkdownFanote(name, "neu\n".encodeToByteArray(), FanoteTestVault.generator, "2026-12-01T10:00:00.000Z"))
            recordNoteHistory(vault, "Bio/$name.md", "alt $name\n", stamp, "aa0001")
        }
        archives.rename("Bio", "Biologie")
        archives.keepInHistory(archives.readNote("Biologie/Zelle.fanote"))
        assertEquals(2, kept("Biologie/Zelle.md").size)
        assertTrue("alt Zelle\n" in kept("Biologie/Zelle.md"))
        runLater()
        assertEquals(listOf("alt Kern\n"), kept("Biologie/Kern.md"))
        work.deleteRecursively()
    }

    /** The statistics remember the times of the versions: not those read while the histories are on their way. */
    @Test
    fun theStatisticsDoNotRememberAHistoryThatIsStillOnItsWay() = runBlocking {
        vault.write("Bio/Zelle.md", "neu\n".encodeToByteArray())
        val old = Instant.now().minusSeconds(5 * 86_400)
        recordNoteHistory(vault, "Bio/Zelle.md", "alt\n", old.toString(), "aa0001")
        val day = old.toString().take(10)
        val loader = VaultStatsLoader(vault, ZoneId.of("UTC"))
        store.rename("Bio", "Biologie")
        assertFalse(loader.load { _, _ -> }.activity.cells.any { it.date == day && it.count > 0 })
        runLater()
        assertTrue(loader.load { _, _ -> }.activity.cells.any { it.date == day && it.count > 0 })
    }
}
