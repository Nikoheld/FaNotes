package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import java.nio.file.Files
import java.time.Instant
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The versions of a note stay when the note is gone and another one gets its name, and are never taken for the other one's. */
class NoteVersionsTest {
    private val roots = ArrayList<File>()
    private fun folder(name: String) = Files.createTempDirectory(name).toFile().also { roots += it }

    @AfterTest
    fun clean() { roots.forEach { it.deleteRecursively() } }

    private val root = folder("fanotes-versions")
    private val disk = DirectoryVault(root.toPath())
    private val workspace = FanoteWorkspace(disk, folder("fanotes-versions-work"), FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }))
    private val io = FanoteOverlayIo(disk) { workspace }
    private val store = NoteStore(io, fanote = workspace, newArchiveGenerator = { FanoteTestVault.generator })
    private val old = "2026-01-01T08:00:00.000Z"
    private val new = "2026-03-01T08:00:00.000Z"
    private val cases = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "fanotes/scripts/fixtures/text-version-cases.json") }.first { it.isFile }
        .let { parseJson(it.readText()) as JsonValue.Obj }

    private fun index(path: String) = parseJson(disk.read("${historyDirectory(path)}/index.json")!!.decodeToString()) as JsonValue.Obj
    private fun ids(path: String) = index(path).array("snapshots")!!.items.map { (it as JsonValue.Obj).string("id")!! }

    /** Lays the versions of a case down, each with its file; the index carries a field nobody knows. */
    private fun lay(path: String, versions: List<JsonValue>) {
        for (item in versions) disk.write("${historyDirectory(path)}/${(item as JsonValue.Obj).string("id")}.md", "text of ${item.string("id")}\n".toByteArray())
        val list = JsonValue.Obj().put("format", JsonValue.Str("fanotes-history-v1")).put("snapshots", JsonValue.Arr(versions.toMutableList()))
            .put("path", JsonValue.Str(path)).put("later", JsonValue.Obj().put("x", JsonValue.Bool(true)))
        disk.write("${historyDirectory(path)}/index.json", list.stringify().toByteArray())
    }

    @Test
    fun theSharedCasesOfTheDesktop() {
        val now = Instant.parse(cases.string("now")!!).toEpochMilli()
        val wrong = ArrayList<String>()
        cases.array("cases")!!.items.forEachIndexed { number, item ->
            val case = item as JsonValue.Obj
            val name = case.string("name")!!
            fun strings(key: String) = case.array(key)?.items.orEmpty().map { (it as JsonValue.Str).value }.toSet()
            val versions = case.array("versions")!!.items
            val note = case.obj("note")?.let { HistoryNote(it.string("created")) }
            val path = "Case$number.md"
            lay(path, versions)
            val shown = listNoteHistories(disk, path, note, now)
            if (ids(path).toSet() != strings("kept")) wrong += "$name: kept ${ids(path)}"
            if (shown.ofAnother.map { it.id }.toSet() != strings("elsewhere")) wrong += "$name: elsewhere ${shown.ofAnother.map { it.id }}"
            if (shown.versions.map { it.id }.toSet() != strings("kept") - strings("elsewhere")) wrong += "$name: shown ${shown.versions.map { it.id }}"
            for (entry in index(path).array("snapshots")!!.items.map { it as JsonValue.Obj }) {
                val before = versions.map { it as JsonValue.Obj }.single { it.string("id") == entry.string("id") }
                for ((key, value) in before.fields) if (entry[key]?.stringify() != value.stringify()) wrong += "$name: ${entry.string("id")} lost $key"
                if (disk.read("${historyDirectory(path)}/${entry.string("id")}.md") == null) wrong += "$name: file of ${entry.string("id")} gone"
            }
            if (index(path).obj("later")?.bool("x") != true) wrong += "$name: a field of the list is lost"
            if ("next" in case.fields) {
                recordNoteHistoryBytes(disk, path, "something else\n".toByteArray(), cases.string("now")!!, "aaaaaa", noteCreated = note?.created)
                val added = index(path).array("snapshots")!!.items.map { it as JsonValue.Obj }.singleOrNull { it.string("id")!!.endsWith("-aaaaaa") }
                if (added?.string("tier") != case.string("next")) wrong += "$name: next ${added?.string("tier")}"
                val dated = note?.created?.takeIf { it != "gestern" }
                if (added != null && added.string("noteCreated") != dated) wrong += "$name: noteCreated ${added.string("noteCreated")}"
            }
        }
        assertEquals("", wrong.joinToString("\n"))
    }

    private fun write(path: String, text: String) {
        val note = store.readNote(path)
        store.save(note, note.document, text)
        store.keepInHistory(store.readNote(path))
        workspace.packAll()
    }

    @Test
    fun aGoneNoteKeepsItsVersionsWhenAnotherOneGetsItsName() {
        val path = "Bio/Zelle.fanote"
        disk.write(path, newMarkdownFanote("Zelle", "# Zelle\n".toByteArray(), FanoteTestVault.generator, old))
        write(path, "# Zelle\n\nmy old work\n")
        val history = store.historyPath(store.readNote(path))
        val before = ids(history)
        assertTrue(before.isNotEmpty())
        assertEquals(setOf(old), index(history).array("snapshots")!!.items.map { (it as JsonValue.Obj).string("noteCreated") }.toSet())

        disk.write(path, newMarkdownFanote("Zelle", "# Zelle\n\nanother note\n".toByteArray(), FanoteTestVault.generator, new))
        write(path, "# Zelle\n\nanother note, edited\n")
        val late = System.currentTimeMillis() + 40 * 24 * 3_600_000L
        val shown = listNoteHistories(io, history, HistoryNote(store.readNote(path).created), late)
        assertEquals(before.toSet(), shown.ofAnother.map { it.id }.toSet())
        assertTrue(shown.versions.isNotEmpty() && shown.versions.none { it.id in before })
        assertTrue(ids(history).containsAll(before))

        // Opened again: a new note beside the other one, with a date of its own. Nothing else changes.
        val other = disk.read(path)!!
        val file = shown.ofAnother.map { readNoteHistory(io, history, it.id) }.first { "my old work" in it.content }
        val restored = restoreVersionAsNote(store, io, history, file, "(wiederhergestellt)", "Unbekannte Notiz")
        workspace.packAll()
        val opened = store.readNote(restored.path)
        assertTrue("my old work" in opened.markdown)
        assertTrue(restored.complete)
        assertNotEquals(path, restored.path)
        assertTrue(opened.created != old && opened.created != new && opened.created != null)
        assertContentEquals(other, disk.read(path))
        assertTrue(ids(history).containsAll(before))
        val again = restoreVersionAsNote(store, io, history, file, "(wiederhergestellt)", "Unbekannte Notiz")
        assertNotEquals(restored.path, again.path)
    }

    @Test
    fun theHistoryOfAGoneNoteIsFoundWithoutOpeningIt() {
        disk.write("Weg.fanote", newMarkdownFanote("Weg", "# Weg\n".toByteArray(), FanoteTestVault.generator, old))
        write("Weg.fanote", "# Weg\n\nwork\n")
        val note = store.readNote("Weg.fanote")
        val there = store.historyPath(note)
        workspace.close("Weg.fanote")
        disk.delete("Weg.fanote")
        assertEquals(there, store.historyPath(note))
        assertEquals(ids(there).size, listNoteHistories(io, store.historyPath(note), null).versions.size)
    }

    @Test
    fun aVersionOfAListNeverBecomesAList() {
        for (list in ch.fasrv.fanotes.sync.ManagedKind.entries) {
            val file = HistorySnapshotFile("v", "2026-02-01T10:00:00.000Z", "# old\n", null, old)
            val restored = restoreVersionAsNote(store, io, list.path, file, "(wiederhergestellt)", "Unbekannte Notiz")
            assertNull(ch.fasrv.fanotes.sync.managedKindOfPath(restored.path))
        }
    }

    @Test
    fun aMergeKeepsTheVersionWithTheDateOfItsArchive() {
        val mine = newMarkdownFanote("N", "text\n".toByteArray(), FanoteTestVault.generator, old)
        assertTrue(keepVersionBeforeMerge(disk, "N.fanote", mine, mine))
        assertEquals(old, (index("N.md").array("snapshots")!!.items.single() as JsonValue.Obj).string("noteCreated"))
    }

    @Test
    fun theLimitOfLargeVersionsCountsOnlyTheNotesOwn() {
        val big = "x".repeat(HISTORY_MAX_BYTES + 10)
        fun record(at: String, id: String, created: String) = recordNoteHistoryBytes(disk, "Big.md", (id + big).toByteArray(), at, id, noteCreated = created)
        record("2026-01-02T00:00:00.000Z", "a1", old); record("2026-01-10T00:00:00.000Z", "a2", old)
        record("2026-03-02T00:00:00.000Z", "b1", new); record("2026-03-10T00:00:00.000Z", "b2", new); record("2026-03-18T00:00:00.000Z", "b3", new)
        assertEquals(listOf("a1", "a2", "b2", "b3"), ids("Big.md").map { it.takeLast(2) })
    }
}
