package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory

/**
 * A note is open with work that is not in its file yet. It goes away, and a note that was made EARLIER gets its name: renamed
 * onto it, or restored from the trash. Both come from one template and neither had ink, so only their dates tell them apart.
 * The work stays with its own note, in a conflict copy, and the older note stays byte for byte as it is.
 */
class OlderNoteUnderTheNameTest {
    private val roots = ArrayList<java.io.File>()

    @AfterTest
    fun clean() { roots.forEach { it.deleteRecursively() } }

    private val template = "# Zelle\n\n## Thema\n"
    private val path = "Bio/Zelle.fanote"

    private fun case(restore: Boolean, ink: Boolean, savedBefore: Boolean) {
        val root = Files.createTempDirectory("fanote-older").also { roots += it.toFile() }
        val disk = DirectoryVault(root)
        val workspace = FanoteWorkspace(disk, Files.createTempDirectory("fanote-older-work").toFile().also { roots += it }, FanoteWorkspaceOptions(FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }))
        val store = NoteStore(disk, deviceName = { "Tablet" }, fanote = workspace)
        val older = newMarkdownFanote("Zelle", template.encodeToByteArray(), FanoteTestVault.generator, "2026-11-02T10:00:00.000Z")
        val open = newMarkdownFanote("Zelle", template.encodeToByteArray(), FanoteTestVault.generator, "2026-12-01T10:00:00.000Z")
        if (restore) {
            disk.write(path, older)
            store.trashEntry(path, "alt", "2026-12-01T09:00:00.000Z")
        } else disk.write("Bio/Alt.fanote", older)
        disk.write(path, open)

        val note = store.readNote(path)
        val stroke = InkStroke(listOf(StrokePoint(0.2, 0.2, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.6, 0.4, 0.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, "#ff0000")
        fun save() = store.save(note, if (ink) note.document.copy(strokes = listOf(stroke)) else note.document, if (ink) note.markdown else template + "meins\n", guardDisk = true)
        if (savedBefore) save()
        // Renamed by another app or by the sync.
        disk.move(path, "Bio/Anders.fanote")
        if (restore) store.restoreTrash("alt") else store.rename("Bio/Alt.fanote", "Zelle")
        if (!savedBefore) runCatching { save() }
        workspace.packAll()

        assertContentEquals(older, disk.read(path), "the older note, byte for byte")
        val copies = disk.list("Bio").map { it.path }.filter { "(Konflikt " in it }
        assertEquals(1, copies.size, "$copies")
        val kept = openFanote(disk.read(copies.single())!!)
        assertEquals("2026-12-01T10:00:00.000Z", kept.manifest.created)
        if (ink) assertEquals(1, store.readNote(copies.single()).document.strokes.size)
        else assertEquals(true, "meins" in kept.read(ENTRY_NOTE_MD).decodeToString())
        assertEquals(0, store.readNote(path).document.strokes.size)
    }

    @TestFactory
    fun theWorkStaysWithItsOwnNote(): List<DynamicTest> = listOf(false, true).flatMap { restore ->
        listOf(true, false).flatMap { ink ->
            listOf(true, false).map { before ->
                DynamicTest.dynamicTest("${if (restore) "restored" else "renamed"}, ${if (ink) "ink" else "text"}, saved ${if (before) "before, packed after" else "after"}") { case(restore, ink, before) }
            }
        }
    }
}
