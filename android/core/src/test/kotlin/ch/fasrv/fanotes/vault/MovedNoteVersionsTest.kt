package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** A note moves to a name under which the versions of a gone note lie: neither note loses a version, and each keeps its own. */
class MovedNoteVersionsTest {
    private val roots = ArrayList<File>()
    private fun folder(name: String) = Files.createTempDirectory(name).toFile().also { roots += it }

    @AfterTest
    fun clean() { roots.forEach { it.deleteRecursively() } }

    private val disk = DirectoryVault(folder("fanotes-moved-versions").toPath())
    private val workspace = FanoteWorkspace(disk, folder("fanotes-moved-work"), FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }))
    private val io = FanoteOverlayIo(disk) { workspace }
    private val store = NoteStore(io, fanote = workspace, newArchiveGenerator = { FanoteTestVault.generator })
    private val gone = "2026-01-01T08:00:00.000Z"
    private val moved = "2026-02-01T08:00:00.000Z"
    private val third = "2026-03-01T08:00:00.000Z"

    /** The versions under a path: id to the date of their note. */
    private fun versions(path: String): Map<String, String?> =
        disk.read("${historyDirectory(path)}/index.json")?.let { parseJson(it.decodeToString()) as JsonValue.Obj }?.array("snapshots")?.items.orEmpty()
            .map { it as JsonValue.Obj }.associate { it.string("id")!! to it.string("noteCreated") }

    private fun place(path: String, created: String) = disk.write(path, newMarkdownFanote(titleOf(path), "# Start\n".toByteArray(), FanoteTestVault.generator, created))

    private fun edit(path: String, text: String) {
        val note = store.readNote(path)
        store.save(note, note.document, "# Start\n\n$text\n")
        store.keepInHistory(store.readNote(path))
        workspace.packAll()
    }

    @Test
    fun aNoteMovedToTheNameOfAGoneOneLosesNoVersionOfEither() {
        val here = "Alt.fanote"
        val there = "Bio/Alt.fanote"
        place(there, gone)
        edit(there, "of the gone note")
        val goneVersions = versions("Bio/Alt.md")
        assertTrue(goneVersions.isNotEmpty() && goneVersions.values.all { it == gone })
        store.delete(there)
        assertEquals(goneVersions, versions("Bio/Alt.md"))

        place(here, moved)
        edit(here, "before the move")
        val movedVersions = versions("Alt.md")
        assertTrue(movedVersions.isNotEmpty() && movedVersions.values.all { it == moved })
        assertEquals(there, store.moveEntry(here, "Bio"))

        // New versions at the new name are the moved note's own; the gone one's are the separate group.
        edit(there, "after the move")
        val late = System.currentTimeMillis() + 60 * 24 * 3_600_000L
        val note = store.readNote(there)
        assertEquals(moved, note.created)
        val shown = listNoteHistories(io, store.historyPath(note), HistoryNote(note.created), late)
        assertEquals(goneVersions.keys, shown.ofAnother.map { it.id }.toSet())
        assertTrue(shown.versions.isNotEmpty())
        assertTrue(shown.versions.all { it.noteCreated == moved })
        assertTrue(shown.versions.any { "after the move" in readNoteHistory(io, "Bio/Alt.md", it.id).content })

        // Its earlier ones stay at the old name: while nothing is there, and when a third note gets it.
        assertEquals(movedVersions.keys, listNoteHistories(io, "Alt.md", null, late).versions.map { it.id }.toSet())
        assertEquals(movedVersions, versions("Alt.md"))
        place(here, third)
        edit(here, "of the third note")
        val old = listNoteHistories(io, "Alt.md", HistoryNote(third), late)
        assertEquals(movedVersions.keys, old.ofAnother.map { it.id }.toSet())
        for ((path, ids) in listOf("Alt.md" to movedVersions.keys, "Bio/Alt.md" to goneVersions.keys)) for (id in ids) {
            assertTrue(readNoteHistory(io, path, id).content.isNotEmpty())
        }
    }
}
