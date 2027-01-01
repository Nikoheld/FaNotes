package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.vault.NoteChangedOnDiskException
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.historyDirectory
import ch.fasrv.fanotes.vault.historyTimestamp
import ch.fasrv.fanotes.vault.listNoteHistory
import ch.fasrv.fanotes.vault.readNoteHistory
import ch.fasrv.fanotes.vault.recordNoteHistoryBytes
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.TestInstance
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * An old `X.md` with its handwriting in the text file itself (the block, FANOTE_FORMAT.md 11.7, point 4): before a version that
 * lacks something of it takes its place, the one here goes into the history of the note. With the real server. Made-up data.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class BlockKeptBeforeSyncTest {
    private var driver: DesktopDriver? = null
    private lateinit var temp: Path
    private val opened = mutableListOf<AutoCloseable>()
    private val counter = AtomicInteger()
    private val password = "korrektes Pferd Batterie Äpfel"
    private val now = "2026-12-28T08:00:00.000Z"
    private val old = "# Zellen\n\nDie Zelle hat einen Kern.\n"
    private val new = "# Zellen\n\nDie Zelle hat einen Kern und eine Wand.\n"

    @BeforeAll
    fun startDriver() {
        val missing = DesktopDriver.unavailableReason()
        if (missing != null && System.getenv("FANOTES_CROSS_SYNC") == "required") throw AssertionError("cannot run: $missing")
        assumeTrue(missing == null, "skipped: $missing")
        temp = Files.createTempDirectory("fanotes-block-kept-")
        driver = DesktopDriver.start()
    }

    @AfterEach
    fun closeDevices() {
        opened.asReversed().forEach { runCatching { it.close() } }
        opened.clear()
    }

    @AfterAll
    fun stopDriver() {
        driver?.close()
        if (::temp.isInitialized) temp.toFile().deleteRecursively()
    }

    private fun unique(prefix: String) = "$prefix${counter.incrementAndGet()}${System.nanoTime() % 100_000}"

    private fun stroke(id: String) = """{"id":"$id","tool":"pen","color":"#2457d6","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5},{"x":0.3,"y":0.22,"t":8,"p":0.5}]}"""
    private fun ink(vararg ids: String) =
        """"ink":{"version":1,"title":"Zellen","paperStyle":"blank","sourceWidth":900,"sourceHeight":1273,"createdAt":"$now","updatedAt":"$now","strokes":[${ids.joinToString(",") { stroke(it) }}]}"""
    private val box = """"textFields":[{"id":"box-1","page":1,"x":0.1,"y":0.4,"width":0.3,"text":"Kern","fontSize":16}]"""
    private val link = """"noteLinks":[{"id":"link-1","sourcePath":"X.md","targetPath":"Y.md","page":1,"x":0.1,"y":0.1}]"""
    private val stats = """"pageStats":{"createdAt":"$now","modifiedAt":"$now"}"""
    private fun md(text: String, vararg fields: String, encoding: String = "v2"): ByteArray = serializeFamd(
        text, emptyFamdPayload(now).also { it.fields.putAll((parseJson("{${fields.joinToString(",")}}") as JsonValue.Obj).fields) }, encoding,
    ).encodeToByteArray()
    private fun newer(text: String) = (text + "\n<!-- fanotes-famd:v3 chars=40 -->\n{\"schema\":\"fanotes-famd-v3\",\"ink\":\"new\"}\n").encodeToByteArray()
    private fun cut(file: ByteArray) = file.copyOf(file.size - 20)

    private inner class Two(path: String = "X.md", here: ByteArray) {
        val name = path
        val a: AndroidDevice
        val b: AndroidDevice
        init {
            val user = unique("ada.")
            Desktop(driver!!, unique("Laptop"), "linux").also { it.createAccount(user, password); it.setVaultSync(true) }
            fun device(name: String) = AndroidDevice(driver!!.origin, unique(name), "android", temp.resolve(unique("d")), mergeBases = true).also { opened += it; it.login(user, password) }
            a = device("A")
            b = device("B")
            a.put(path, here)
            a.sync()
            b.sync()
            assertContentEquals(here, b.bytes(path))
            assertEquals(emptyList(), kept())
        }
        fun arrives(next: ByteArray, sync: Boolean = true) { a.put(name, next); a.sync(); if (sync) b.sync() }
        /** The versions of the note on B, newest first. */
        fun kept(nowMs: Long = System.currentTimeMillis()): List<String> = listNoteHistory(b.vault, name, nowMs).map { readNoteHistory(b.vault, name, it.id).content }
        fun copies() = b.files().filter { "Konflikt" in it }
    }

    private fun keeps(here: ByteArray, next: ByteArray, path: String = "X.md") {
        val two = Two(path, here)
        two.arrives(next)
        assertContentEquals(next, two.b.bytes(path))
        assertEquals(listOf(here.decodeToString()), two.kept())
        assertEquals(emptyList(), two.copies())
    }

    private fun keepsNothing(here: ByteArray, next: ByteArray) {
        val two = Two(here = here)
        two.arrives(next)
        assertContentEquals(next, two.b.bytes("X.md"))
        assertEquals(emptyList(), two.kept())
    }

    @Test fun lessStrokes() = keeps(md(old, ink("a", "b")), md(new, ink("b")))
    @Test fun noBlock() = keeps(md(old, ink("a")), new.encodeToByteArray())
    @Test fun noBlockInAMarkdownFile() = keeps(md(old, ink("a"), encoding = "v1"), new.encodeToByteArray(), "Fach/X.markdown")
    @Test fun aTextBoxOnly() = keeps(md(old, box), new.encodeToByteArray())
    @Test fun aLinkOnly() = keeps(md(old, link), new.encodeToByteArray())
    @Test fun theBoxGoesAndTheStrokesStay() = keeps(md(old, ink("a"), box), md(new, ink("a")))
    @Test fun aNewerBlockHere() = keeps(newer(old), new.encodeToByteArray())
    @Test fun aNewerBlockArrives() = keeps(md(old, ink("a")), newer(new))
    @Test fun everythingAndMoreArrives() = keepsNothing(md(old, ink("a")), md(new, ink("a", "b")))

    /** Statistics never leave a device, and are no edit there. */
    @Test
    fun statisticsOnly() {
        val two = Two(here = md(old))
        two.b.put("X.md", md(old, stats))
        two.b.sync()
        assertTrue("pageStats" in two.b.text("X.md")!!)
        two.arrives(new.encodeToByteArray())
        assertEquals(new, two.b.text("X.md"))
        assertEquals(emptyList(), two.kept())
        assertEquals(emptyList(), two.copies())
    }

    /** The pace of the history says nothing here: one version was kept a moment ago. */
    @Test
    fun alsoRightAfterAnotherVersion() {
        val first = md(old, ink("a", "b"))
        val second = md(new, ink("b"))
        val two = Two(here = first)
        two.arrives(second)
        two.arrives(new.encodeToByteArray())
        assertEquals(listOf(second, first).map { it.decodeToString() }, two.kept())
    }

    /** What only the history has left does not go after two days, whatever was kept before and after it. */
    @Test
    fun theVersionsStay() {
        val versions = listOf(md(old, ink("a", "b", "c")), md(old, ink("b", "c")), md(old, ink("c")))
        val two = Two(here = versions[0])
        // There for a short time already, after a weekly one.
        val before = System.currentTimeMillis() - 60_000
        two.b.vault.let { vault ->
            recordNoteHistoryBytes(vault, "X.md", "# Früher\n".encodeToByteArray(), historyTimestamp(before - 1000), must = true)
            recordNoteHistoryBytes(vault, "X.md", versions[0], historyTimestamp(before), must = true)
        }
        assertEquals(listOf("short", "week"), listNoteHistory(two.b.vault, "X.md").map { it.tier })
        for (next in versions.drop(1)) two.arrives(next)
        two.arrives("\n".encodeToByteArray().also { two.a.engine.markCleared("X.md") })
        assertEquals("\n", two.b.text("X.md"))
        recordNoteHistoryBytes(two.b.vault, "X.md", new.encodeToByteArray(), must = true)
        val later = two.kept(System.currentTimeMillis() + 3 * 24 * 3_600_000L)
        assertEquals(versions.reversed().map { it.decodeToString() }, later.filter { "fanotes-famd" in it })
    }

    /** A note emptied elsewhere goes to the trash here as before, and into the history. */
    @Test
    fun aBlankVersionArrives() {
        val here = md(old, ink("a"))
        val two = Two(here = here)
        two.a.engine.markCleared("X.md")
        two.arrives("\n".encodeToByteArray())
        assertContentEquals("\n".encodeToByteArray(), two.b.bytes("X.md"))
        assertEquals(listOf(here.decodeToString()), two.kept())
    }

    /** Damaged here counts as changed here: the conflict copy is made as ever, and is all there is. */
    @Test
    fun aDamagedBlockHereBecomesTheConflictCopyAsEver() {
        val two = Two(here = md(old, ink("a")))
        val damaged = cut(md(old, ink("a")))
        two.b.put("X.md", damaged)
        two.arrives(new.encodeToByteArray())
        assertContentEquals(new.encodeToByteArray(), two.b.bytes("X.md"))
        assertContentEquals(damaged, two.b.bytes(two.copies().single()))
        assertEquals(emptyList(), two.kept())
    }

    /** What each side changed cannot be put together: a copy, and no version because of the block. */
    @Test
    fun aConflictCopyStaysAsItIs() {
        val two = Two(here = md(old, ink("a")))
        val mine = md("# Ganz anderes\n", ink("a", "c"))
        two.b.put("X.md", mine)
        two.arrives("# Noch etwas\n".encodeToByteArray())
        assertContentEquals(mine, two.b.bytes(two.copies().single()))
        assertEquals(emptyList(), two.kept())
    }

    @Test
    fun withoutABlockNothingMoreIsRead() {
        val two = Two(here = old.encodeToByteArray())
        two.a.put("X.md", new)
        two.a.sync()
        two.b.reads.clear()
        two.b.sync()
        assertEquals(new, two.b.text("X.md"))
        // The look at the file, and the check right before it is replaced.
        assertEquals(2, two.b.reads.count { it == "X.md" })
        assertFalse(two.b.vault.exists(historyDirectory("X.md")))
    }

    @Test
    fun withoutRoomInTheHistoryNothingIsReplacedAndItIsTriedAgain() {
        val here = md(old, ink("a"))
        val two = Two(here = here)
        // The folder of the versions cannot be made: a file has its name.
        two.b.vault.write(historyDirectory("X.md"), "x".encodeToByteArray())
        two.a.put("Andere.md", "# Andere\n")
        two.arrives(new.encodeToByteArray(), sync = false)
        two.a.put("Später.md", "# Später\n")
        two.a.sync()
        val before = two.b.downloads.get()
        two.b.sync()
        assertEquals(before + 3, two.b.downloads.get(), "asked once in a cycle, not in a loop")
        repeat(2) {
            two.b.sync()
            assertContentEquals(here, two.b.bytes("X.md"))
            assertEquals("# Andere\n", two.b.text("Andere.md"))
            assertEquals("# Später\n", two.b.text("Später.md"))
            assertEquals(emptyList(), two.copies())
        }
        assertEquals(1, two.b.log().lines().count { "history" in it }, two.b.log())
        // Nothing of it went up either.
        two.a.sync()
        assertEquals(new, two.a.text("X.md"))
        two.b.restart()
        two.b.vault.delete(historyDirectory("X.md"))
        two.b.sync()
        assertEquals(new, two.b.text("X.md"))
        assertEquals(listOf(here.decodeToString()), two.kept())
    }

    @Test
    fun theAppEndsBetweenKeepingAndReplacing() {
        val here = md(old, ink("a"))
        val two = Two(here = here)
        two.arrives(new.encodeToByteArray(), sync = false)
        var ended = 0
        two.b.whileKept = { ended += 1; two.b.endAfter = 0 }
        repeat(3) {
            two.b.trySync()
            two.b.restart()
            assertContentEquals(here, two.b.bytes("X.md"))
            assertEquals(listOf(here.decodeToString()), two.kept())
        }
        assertEquals(3, ended)
        two.b.whileKept = null
        two.b.sync()
        assertEquals(new, two.b.text("X.md"))
        assertEquals(listOf(here.decodeToString()), two.kept())
    }

    /** The save waits until the version is kept and the file replaced, sees another file than it had read, and makes its copy. */
    @Test
    fun aSaveAtTheSameMomentWaits() {
        val here = md(old, ink("a"))
        val two = Two(here = here)
        two.arrives(new.encodeToByteArray(), sync = false)
        val store = NoteStore(two.b.vault)
        val note = store.readNote("X.md")
        var saved: Result<Any>? = null
        var saving: Thread? = null
        two.b.whileKept = {
            two.b.whileKept = null
            saving = thread { saved = runCatching { store.save(note, note.document, "# Hier getippt\n", guardDisk = true) } }
            saving!!.join(700)
            assertTrue(saving!!.isAlive, "the save did not wait")
        }
        two.b.sync()
        assertNotNull(saving).join(20_000)
        assertTrue(saved!!.exceptionOrNull() is NoteChangedOnDiskException, "$saved")
        assertEquals(new, two.b.text("X.md"))
        assertEquals(1, two.kept().count { it == here.decodeToString() })
        assertTrue(two.copies().any { "Hier getippt" in two.b.text(it)!! }, "${two.b.files()}")
    }

    /** Saved after the sync looked: it is never replaced without a trace, and no version is made of what the sync had seen before. */
    @Test
    fun aSaveDuringTheDownloadStays() {
        val here = md(old, ink("a"))
        val two = Two(here = here)
        two.arrives(new.encodeToByteArray(), sync = false)
        val typed = md(old + "\nHier getippt.\n", ink("a", "c"))
        two.b.duringDownload = { two.b.vault.write("X.md", typed) }
        two.b.sync()
        val files = two.b.files().filter { it.startsWith("X") }.map { two.b.text(it)!! }
        assertTrue(typed.decodeToString() in files + two.kept(), "$files")
        assertTrue(files.any { "Hier getippt" in it }, "$files")
        assertFalse(here.decodeToString() in two.kept())
    }

    /** The two lists are put together task by task; the text around them is the one that was changed, without the block. */
    @Test
    fun aMergedListKeepsTheBlockInTheHistory() {
        fun list(vararg ids: String) = serializeHomeworkMarkdown(HomeworkDocument(ids.map { HomeworkTask(it, "Aufgabe $it", createdAt = now, updatedAt = now) }))
        val two = Two(HOMEWORK_NOTE_PATH, md(list("1"), ink("a")))
        val mine = md(list("1", "2"), ink("a"))
        two.b.put(HOMEWORK_NOTE_PATH, mine)
        two.arrives((list("1", "3") + "\nEigener Satz.\n").encodeToByteArray())
        val merged = two.b.text(HOMEWORK_NOTE_PATH)!!
        assertTrue("Aufgabe 2" in merged && "Aufgabe 3" in merged, merged)
        assertFalse("fanotes-famd" in merged, merged)
        assertEquals(listOf(mine.decodeToString()), two.kept())
    }
}
