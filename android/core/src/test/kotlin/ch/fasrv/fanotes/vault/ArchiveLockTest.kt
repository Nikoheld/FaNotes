package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.sync.sha256Hex
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The sync puts another device's version in place (or deletes the note) while this device packs the working copy of the
 * same `.fanote`. Whoever comes second has to see what the first one wrote: neither text may be gone.
 */
class ArchiveLockTest {
    private val root = Files.createTempDirectory("fanote-lock")
    private val work = Files.createTempDirectory("fanote-lock-work").toFile()
    private val path = "Bio/Zelle.fanote"
    private val disk = DirectoryVault(root)
    private var beforeWrite: () -> Unit = {}
    private var afterWrite: () -> Unit = {}

    private var fullReads = 0

    /** The vault the pack writes to, with a moment before and after its write of the note. */
    private val io = object : VaultIo by disk {
        override fun openInput(path: String): java.io.InputStream? {
            if (path == this@ArchiveLockTest.path) fullReads += 1
            return disk.openInput(path)
        }

        override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) {
            if (path != this@ArchiveLockTest.path) return disk.writeVerified(path, open, size, sha256)
            beforeWrite().also { beforeWrite = {} }
            disk.writeVerified(path, open, size, sha256)
            afterWrite().also { afterWrite = {} }
        }
    }
    private val workspace = FanoteWorkspace(io, work, FanoteWorkspaceOptions(FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }))
    private val store = NoteStore(io, deviceName = { "Tablet" }, fanote = workspace)

    private fun archive(text: String) = newMarkdownFanote("Zelle", text.encodeToByteArray(), FanoteTestVault.generator, "2026-12-01T10:00:00.000Z")
    private val remote = archive("vom Laptop\n")
    private val first: String

    init {
        disk.write(path, archive("alt\n"))
        first = sha256Hex(disk.read(path)!!)
    }

    @AfterTest
    fun clean() { root.toFile().deleteRecursively(); work.deleteRecursively() }

    private fun edit(text: String) { store.readNote(path).let { store.save(it, it.document, text) } }

    private fun <T : Any> sync(expected: String?, change: () -> T): T? = ifFileUnchanged(io, workspace, path, expected, change)

    /** Every text the vault holds for the note, in the note itself or in a conflict copy. */
    private fun texts() = disk.list("Bio").filter { isFanotePath(it.path) }.map { openFanote(disk.read(it.path)!!).read(ENTRY_NOTE_MD).decodeToString().trim() }.toSet()

    /** The sync's step on its own thread; what it returned, once it is through. */
    private fun apart(step: () -> Any?): Pair<Thread, () -> Any?> {
        var result: Any? = "not done"
        return thread { result = step() } to { result }
    }

    /** A big note in a linked folder must not be read whole every few seconds: once after each pack, then its time is enough. */
    @Test
    fun aPackCostsOneFullReadOfTheNoteAndNoMore() {
        for (text in listOf("eins\n", "zwei\n")) {
            edit(text)
            assertIs<FanotePackResult.Written>(workspace.pack(path))
            fullReads = 0
            workspace.open(path)
            assertEquals(1, fullReads, "the first look after the pack compares the content")
            repeat(5) { workspace.open(path) }
            store.readNote(path)
            workspace.packAll()
            assertEquals(1, fullReads, "every later look")
        }
        // The time is kept with the working copy, also for the next start.
        val next = FanoteWorkspace(io, work, FanoteWorkspaceOptions(FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }))
        next.open(path)
        assertEquals(1, fullReads, "the look after a new start")
    }

    private fun duringThePack(place: (() -> Unit) -> Unit, step: () -> Any?): Any? {
        edit("vom Tablet\n")
        lateinit var sync: Pair<Thread, () -> Any?>
        place { sync = apart(step); sync.first.join(700) }
        assertIs<FanotePackResult.Written>(workspace.pack(path))
        sync.first.join(10_000)
        assertFalse(sync.first.isAlive, "no deadlock")
        return sync.second()
    }

    @Test
    fun aVersionThatArrivesBeforeThePackWritesIsNotWrittenOver() {
        assertNull(duringThePack({ beforeWrite = it }) { sync(first) { disk.write(path, remote) } }, "refused, the engine looks again")
        assertEquals(setOf("vom Tablet"), texts())
    }

    @Test
    fun aVersionThatArrivesRightAfterThePackWroteIsNotWrittenOver() {
        assertNull(duringThePack({ afterWrite = it }) { sync(first) { disk.write(path, remote) } })
        // The engine merges or keeps a copy, now from what the pack wrote.
        assertNotNull(sync(sha256Hex(disk.read(path)!!)) { disk.write(path, remote) })
        edit("vom Tablet, weiter\n")
        workspace.pack(path)
        assertTrue("vom Laptop" in texts(), texts().toString())
        assertTrue(texts().any { it.startsWith("vom Tablet, weiter") }, texts().toString())
    }

    /** Another app, in a shared folder, knows no lock: what it wrote right after the pack is still seen as a change. */
    @Test
    fun thePackRemembersWhatItWroteAndNotWhatLiesThere() {
        edit("vom Tablet\n")
        afterWrite = { disk.write(path, remote) }
        workspace.pack(path)
        assertEquals(setOf("vom Laptop"), texts())
        val session = assertNotNull(workspace.sessionIfOpen(path))
        session.store.save(session.store.readNote(session.mainTreePath).let { it.copy() }, session.store.readNote(session.mainTreePath).document, "vom Tablet, weiter\n")
        workspace.pack(path)
        assertTrue("vom Laptop" in texts(), texts().toString())
        assertTrue(texts().any { it.startsWith("vom Tablet, weiter") }, texts().toString())
    }

    @Test
    fun aPackDuringTheSyncsWriteWaitsAndThenKeepsBoth() {
        edit("vom Tablet\n")
        val looked = CountDownLatch(1)
        val pack = thread { looked.await(); workspace.pack(path) }
        assertNotNull(sync(first) {
            looked.countDown()
            pack.join(700)
            disk.write(path, remote)
        })
        pack.join(10_000)
        assertFalse(pack.isAlive, "no deadlock")
        assertEquals(setOf("vom Laptop", "vom Tablet"), texts())
    }

    @Test
    fun aDeleteFromElsewhereNeverTakesWhatThePackJustWrote() {
        assertNull(duringThePack({ beforeWrite = it }) { sync(first) { disk.delete(path) } })
        assertEquals(setOf("vom Tablet"), texts())
        assertNull(duringThePackAgain { sync(first) { disk.delete(path) } })
        assertEquals(setOf("vom Tablet, weiter"), texts())
    }

    private fun duringThePackAgain(step: () -> Any?): Any? {
        edit("vom Tablet, weiter\n")
        lateinit var sync: Pair<Thread, () -> Any?>
        afterWrite = { sync = apart(step); sync.first.join(700) }
        workspace.pack(path)
        sync.first.join(10_000)
        return sync.second()
    }

    @Test
    fun aPackDuringTheSyncsDeleteDoesNotBringTheNoteBackButKeepsTheEdit() {
        edit("vom Tablet\n")
        val looked = CountDownLatch(1)
        val pack = thread { looked.await(); workspace.pack(path) }
        assertNotNull(sync(first) {
            looked.countDown()
            pack.join(700)
            disk.delete(path)
        })
        pack.join(10_000)
        assertFalse(disk.exists(path), "the note stays deleted")
        assertEquals(setOf("vom Tablet"), texts(), "the edit is in a conflict copy")
    }

    /** A resolved conflict writes the whole archive through the app's view of the vault. */
    @Test
    fun aWholeArchiveWrittenByTheAppWaitsForThePack() {
        val overlay = FanoteOverlayIo(io) { workspace }
        edit("vom Tablet\n")
        val begun = CountDownLatch(1)
        lateinit var app: Thread
        beforeWrite = { app = thread { begun.countDown(); overlay.write(path, remote) }; begun.await(5, TimeUnit.SECONDS); app.join(700) }
        workspace.pack(path)
        app.join(10_000)
        assertEquals(setOf("vom Laptop"), texts(), "the choice made last counts, the pack did not write over it")
    }

    /** The lists before the conversion are plain files: their writer and the sync share the lock of the name they will have. */
    @Test
    fun theListsUnderTheirOldNamesAreLockedToo() {
        for (list in listOf("Kalender.md", "Hausaufgaben.md")) {
            disk.write(list, "alt\n".encodeToByteArray())
            val expected = sha256Hex(disk.read(list)!!)
            lateinit var sync: Pair<Thread, () -> Any?>
            workspace.locked(fanoteTwinOf(list)) {
                sync = apart { ifFileUnchanged(io, workspace, list, expected) { disk.delete(list) } }
                sync.first.join(500)
                assertTrue(sync.first.isAlive, "$list: the sync waits")
                disk.write(list, "neu\n".encodeToByteArray())
            }
            sync.first.join(10_000)
            assertNull(sync.second(), "the edit wins over the delete")
            assertEquals("neu\n", disk.read(list)!!.decodeToString())
        }
    }

    @Test
    fun aFileThatIsNotAsExpectedIsNotTouched() {
        assertNull(sync(null) { disk.write(path, remote) })
        assertNull(sync("0".repeat(64)) { disk.write(path, remote) })
        assertNotNull(sync(first) { disk.delete(path) })
        assertNull(sync(first) { disk.write(path, remote) })
        assertNotNull(sync(null) { disk.write(path, remote) })
    }
}
