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
import kotlin.test.assertFailsWith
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
    private var clock = 1_766_000_000_000L
    /** Every version of the note has the same size and the same time, as two written in one step of the file system's clock can. */
    private var sameStamp = false
    /** A network folder: its clock is hours behind ours and its times are rounded down to 2 s. */
    private var networkFolder = false
    private var folderTime = 0L
    /** The size of the last pack: with [sameStamp] or [networkFolder] every later version has it too. */
    private var packedSize: Long? = null
    /** Runs once, after the first bytes of the note were read. */
    private var duringRead: (() -> Unit)? = null

    /** The vault the pack writes to, with a moment before and after its write of the note. */
    private val io = object : VaultIo by disk {
        override fun openInput(path: String): java.io.InputStream? {
            if (path == this@ArchiveLockTest.path) fullReads += 1
            val step = duringRead?.takeIf { path == this@ArchiveLockTest.path } ?: return disk.openInput(path)
            duringRead = null
            return disk.read(path)!!.inputStream().also { step() }
        }

        override fun size(path: String): Long =
            if ((sameStamp || networkFolder) && path == this@ArchiveLockTest.path && disk.exists(path)) packedSize ?: disk.size(path) else disk.size(path)
        override fun mtime(path: String): Long = when {
            path != this@ArchiveLockTest.path || !disk.exists(path) -> disk.mtime(path)
            sameStamp -> 1_765_000_000_000L
            networkFolder -> folderTime
            else -> disk.mtime(path)
        }

        override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) {
            if (path != this@ArchiveLockTest.path) return disk.writeVerified(path, open, size, sha256)
            beforeWrite().also { beforeWrite = {} }
            disk.writeVerified(path, open, size, sha256)
            packedSize = size
            stampFolder()
            afterWrite().also { afterWrite = {} }
        }
    }
    private val workspace = FanoteWorkspace(io, work, FanoteWorkspaceOptions(FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }, now = { clock }))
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

    private fun stampFolder() { folderTime = (clock - 5 * 3_600_000L) / 2_000 * 2_000 }

    /** Another app writes the note into the folder; it knows no lock. */
    private fun place(bytes: ByteArray) { disk.write(path, bytes); stampFolder() }

    private fun <T : Any> sync(expected: String?, change: () -> T): T? = ifFileUnchanged(io, workspace, path, expected, change)

    /** Every text the vault holds for the note, in the note itself or in a conflict copy. */
    private fun texts() = disk.list("Bio").filter { isFanotePath(it.path) }.map { openFanote(disk.read(it.path)!!).read(ENTRY_NOTE_MD).decodeToString().trim() }.toSet()

    /** The sync's step on its own thread; what it returned, once it is through. */
    private fun apart(step: () -> Any?): Pair<Thread, () -> Any?> {
        var result: Any? = "not done"
        return thread { result = step() } to { result }
    }

    /** Size and time say nothing of the change, whoever made it: the edit of the page that has not seen it goes into a copy or is merged. */
    private fun aVersionWithTheSameSizeAndTime(place: () -> Unit) {
        sameStamp = true
        edit("vom Tablet\n")
        assertIs<FanotePackResult.Written>(workspace.pack(path))
        val open = store.readNote(path)
        place()
        runCatching { store.save(open, open.document, "vom Tablet, weiter\n") }
        workspace.pack(path)
        assertTrue("vom Laptop" in texts(), texts().toString())
        assertTrue(texts().any { it.startsWith("vom Tablet, weiter") }, texts().toString())
    }

    @Test
    fun aVersionOfTheSyncWithTheSameSizeAndTimeIsNotWrittenOver() =
        aVersionWithTheSameSizeAndTime { assertNotNull(sync(sha256Hex(disk.read(path)!!)) { disk.write(path, remote) }) }

    /** The time is trusted by now, so nothing but the sync's own word says that the file is another one. */
    @Test
    fun aVersionOfTheSyncIsSeenAtOnceAlthoughTheTimeWasTrusted() {
        sameStamp = true
        edit("vom Tablet\n")
        workspace.pack(path)
        clock += 3_000
        workspace.settleTimes()
        assertEquals(0L, assertNotNull(workspace.sessionIfOpen(path)).meta.archiveSeenAt)
        val open = store.readNote(path)
        assertNotNull(sync(sha256Hex(disk.read(path)!!)) { disk.write(path, remote) })
        assertEquals("vom Laptop", store.readNote(path).markdown.trim())
        assertFailsWith<NoteChangedOnDiskException> { store.save(open, open.document, "vom Tablet, weiter\n") }
    }

    @Test
    fun aVersionOfAnotherAppWithTheSameSizeAndTimeIsNotWrittenOver() = aVersionWithTheSameSizeAndTime { disk.write(path, remote) }

    /** Nobody edits: the page may show the old version for a moment, but not for good. */
    @Test
    fun aVersionOfAnotherAppWithTheSameSizeAndTimeIsShownSoon() {
        sameStamp = true
        edit("vom Tablet\n")
        workspace.pack(path)
        store.readNote(path)
        disk.write(path, remote)
        clock += 3_000
        workspace.settleTimes()
        assertEquals("vom Laptop", store.readNote(path).markdown.trim())
    }

    /**
     * Two versions of the same size within one 2 s step of a folder whose clock is hours off. What counts is the time the
     * folder reports after our write.
     */
    @Test
    fun aFolderThatRoundsItsTimesToTwoSecondsHidesNoVersion() {
        networkFolder = true
        clock = clock / 2_000 * 2_000 + 100
        edit("vom Tablet\n")
        assertIs<FanotePackResult.Written>(workspace.pack(path))
        val own = io.mtime(path)
        val size = io.size(path)
        clock += 1_500
        place(remote)
        assertEquals(own, io.mtime(path))
        assertEquals(size, io.size(path))
        clock += 1_600
        workspace.settleTimes()
        assertEquals("vom Laptop", store.readNote(path).markdown.trim())
        // Its own packs are known by the folder's time: no look reads the note for them.
        edit("wieder vom Tablet\n")
        assertIs<FanotePackResult.Written>(workspace.pack(path))
        fullReads = 0
        store.readNote(path)
        assertEquals(0, fullReads)
    }

    /** A big note takes long to read: a save and a pack go through meanwhile, and what was read of the old file counts for nothing. */
    @Test
    fun aSaveAndAPackDoNotWaitForTheSecondCompare() {
        edit("eins\n")
        workspace.pack(path)
        clock += 3_000
        val reading = CountDownLatch(1)
        val goOn = CountDownLatch(1)
        duringRead = { reading.countDown(); goOn.await(20, TimeUnit.SECONDS) }
        val settling = thread { workspace.settleTimes() }
        assertTrue(reading.await(10, TimeUnit.SECONDS), "the compare reads")
        val saving = thread { edit("zwei\n"); workspace.pack(path) }
        saving.join(10_000)
        val waited = saving.isAlive
        goOn.countDown()
        saving.join(10_000)
        settling.join(10_000)
        assertFalse(waited, "the save waited for the compare")
        assertEquals(setOf("zwei"), texts())
        // The new time is compared on its own, 3 s after it was seen.
        assertTrue(assertNotNull(workspace.sessionIfOpen(path)).meta.archiveSeenAt != 0L)
        assertEquals("zwei", store.readNote(path).markdown.trim())
    }

    /** The old bytes were read, then another app wrote: the old result must not make the new file trusted, nor hide it. */
    @Test
    fun aFileThatChangesDuringTheSecondCompareIsNotTrusted() {
        networkFolder = true
        edit("vom Tablet\n")
        workspace.pack(path)
        clock += 3_000
        duringRead = { place(remote) }
        workspace.settleTimes()
        assertTrue(assertNotNull(workspace.sessionIfOpen(path)).meta.archiveSeenAt != 0L, "the result counted")
        assertEquals("vom Laptop", store.readNote(path).markdown.trim())
    }

    /**
     * A big note in a linked folder must not be read whole every few seconds: once after each pack, 3 s later, and then its
     * time is enough. A pack before that reads it once more, before it writes. A pause without packs reads nothing.
     */
    @Test
    fun aPackCostsOneFullReadOfTheNoteAndAPauseNone() {
        for (text in listOf("eins\n", "zwei\n")) {
            edit(text)
            assertIs<FanotePackResult.Written>(workspace.pack(path))
            fullReads = 0
            repeat(5) { workspace.open(path); workspace.settleTimes() }
            assertEquals(0, fullReads, "the time is the one the folder gave our own write")
            clock += 3_000
            repeat(5) { workspace.open(path); workspace.settleTimes() }
            assertEquals(1, fullReads, "once when the file's time can no longer be that of another version")
            repeat(20) { clock += 5_000; workspace.open(path); workspace.settleTimes() }
            store.readNote(path)
            workspace.packAll()
            assertEquals(1, fullReads, "a pause without packs")
        }
        // This is kept with the working copy, also for the next start.
        val next = FanoteWorkspace(io, work, FanoteWorkspaceOptions(FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }, now = { clock }))
        next.open(path)
        next.settleTimes()
        assertEquals(1, fullReads, "the look after a new start")
    }

    /** The app is killed before the second compare: the next start does not trust the time either, and a pack compares first. */
    @Test
    fun aTimeNotYetTrustedStaysSoAfterAKill() {
        sameStamp = true
        edit("vom Tablet\n")
        assertIs<FanotePackResult.Written>(workspace.pack(path))
        clock += 1_000
        disk.write(path, remote)
        // Nothing is closed: the next start finds the working copy as the killed app left it.
        val next = FanoteWorkspace(io, work, FanoteWorkspaceOptions(FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }, now = { clock }))
        val nextStore = NoteStore(io, deviceName = { "Tablet" }, fanote = next)
        val open = nextStore.readNote(path)
        assertEquals("vom Tablet", open.markdown.trim())
        assertTrue(assertNotNull(next.sessionIfOpen(path)).meta.archiveSeenAt != 0L)
        nextStore.save(open, open.document, "vom Tablet, weiter\n")
        next.pack(path)
        assertTrue("vom Laptop" in texts(), texts().toString())
        assertTrue(texts().any { it.startsWith("vom Tablet, weiter") }, texts().toString())
    }

    @Test
    fun aPackWithinThreeSecondsReadsTheNoteOnceMore() {
        for (text in listOf("eins\n", "zwei\n", "drei\n")) {
            edit(text)
            fullReads = 0
            assertIs<FanotePackResult.Written>(workspace.pack(path))
            assertEquals(1, fullReads, text)
            clock += 1_000
            workspace.settleTimes()
        }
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
        val open = store.readNote(path)
        assertEquals("vom Tablet", open.markdown.trim())
        assertNotNull(sync(sha256Hex(disk.read(path)!!)) { disk.write(path, remote) })
        // The page still shows what was read before the other version came: the user has not seen that one.
        assertFailsWith<NoteChangedOnDiskException> { store.save(open, open.document, "vom Tablet, weiter\n") }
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
