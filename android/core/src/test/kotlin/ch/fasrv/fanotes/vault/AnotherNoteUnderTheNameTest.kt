package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/**
 * A note is open in the editor while another one gets its name (the sync, another app). What the editor still holds goes
 * into a conflict copy of the old note; the new one is never touched, also when the editor knows nothing of it yet.
 */
class AnotherNoteUnderTheNameTest {
    private val root = Files.createTempDirectory("fanote-another")
    private val work = Files.createTempDirectory("fanote-another-work").toFile()
    private val path = "Bio/Zelle.fanote"
    private val disk = DirectoryVault(root)
    private var full = false
    private val io = object : VaultIo by disk {
        override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) {
            if (full) throw java.io.IOException("no space")
            disk.writeVerified(path, open, size, sha256)
        }
    }
    private val old = "2026-12-01T10:00:00.000Z"
    private val template = "# Zelle\n\n## Thema\n"
    private var workspace = workspace()
    private var store = NoteStore(io, deviceName = { "Tablet" }, fanote = workspace)

    private fun workspace() = FanoteWorkspace(io, work, FanoteWorkspaceOptions(FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }))
    private fun archive(text: String, created: String) = newMarkdownFanote("Zelle", text.encodeToByteArray(), FanoteTestVault.generator, created)
    private fun pdf(mark: String, created: String) = writeFanote(
        FanoteWriteInput(
            kind = FanoteKind.PDF.id, title = "Zelle", created = created, modified = created, generator = FanoteTestVault.generator,
            entries = mapOf(ENTRY_DOCUMENT_PDF to (placeholderPreviewPdf() + "\n%$mark\n".toByteArray()), ENTRY_PREVIEW_PDF to placeholderPreviewPdf()),
            preview = FanotePreviewInput.Source(UNRENDERED_PREVIEW_SOURCE),
        ),
    ).bytes

    private val another = archive(template, "2026-12-20T10:00:00.000Z")

    @AfterTest
    fun clean() { root.toFile().deleteRecursively(); work.deleteRecursively() }

    private fun text(at: String) = openFanote(disk.read(at)!!).read(ENTRY_NOTE_MD).decodeToString()
    private fun copies() = disk.list("Bio").map { it.path }.filter { "(Konflikt " in it }
    private fun drawn(note: OpenNote) = note.document.copy(
        strokes = note.document.strokes + InkStroke(listOf(StrokePoint(0.2, 0.2, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.6, 0.4, 0.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, "#ff0000"),
    )

    private fun refused(note: OpenNote, text: String): String =
        assertFailsWith<NoteChangedOnDiskException> { store.save(note, drawn(note), text, guardDisk = true) }.conflictPath

    private fun check(copy: String, text: String, new: ByteArray = another) {
        assertContentEquals(new, disk.read(path), "the new note, byte for byte")
        assertTrue(text(copy).contains(text), text(copy))
        assertEquals(old, openFanote(disk.read(copy)!!).manifest.created)
        assertTrue(FANOTE_WRITTEN_BACK in openFanote(disk.read(copy)!!).manifest.unknownKeys)
        assertEquals(1, store.readNote(copy).document.strokes.size)
        // The page then shows the new note as it is, and a pack changes nothing.
        assertEquals(template.trim(), store.readNote(path).markdown.trim())
        workspace.packAll()
        assertContentEquals(new, disk.read(path))
    }

    @Test
    fun aLateSaveGoesIntoACopyOfTheOldNote() {
        disk.write(path, archive("alt\n", old))
        val note = store.readNote(path)
        disk.write(path, another)
        // Something else has read the new note already: its working copy is the open one.
        store.readNote(path)
        val copy = refused(note, "alt\nspät\n")
        check(copy, "alt\nspät")
        assertEquals(listOf(copy), copies())
    }

    /** Both come from one template, so the files say nothing of a change: only the date tells them apart. */
    @Test
    fun aLateSaveIsRefusedAlsoWhenTheNewNoteHasTheSameText() {
        disk.write(path, archive(template, old))
        val note = store.readNote(path)
        disk.write(path, another)
        store.readNote(path)
        check(refused(note, template + "spät\n"), "spät")
        assertEquals(1, copies().size)
    }

    @Test
    fun whatWasSavedAndNotPackedAndTheLateSaveAreOneCopy() {
        disk.write(path, archive("alt\n", old))
        val note = store.readNote(path)
        val saved = store.save(note, note.document, "alt\nmehr\n", guardDisk = true)
        disk.write(path, another)
        val copy = refused(saved, "alt\nmehr\nspät\n")
        check(copy, "alt\nmehr\nspät")
        assertEquals(listOf(copy), copies())
    }

    /** The timer packed the old note's edits already; strokes made since still find their way. */
    @Test
    fun aSaveAfterThePackIsNotLostEither() {
        disk.write(path, archive("alt\n", old))
        val note = store.readNote(path)
        val saved = store.save(note, note.document, "alt\nmehr\n", guardDisk = true)
        disk.write(path, another)
        workspace.pack(path)
        assertEquals(1, copies().size)
        check(refused(saved, "alt\nmehr\nspät\n"), "alt\nmehr\nspät")
        check(refused(saved, "alt\nmehr\nspäter\n"), "alt\nmehr\nspäter")
        assertEquals(3, copies().size)
    }

    @Test
    fun withNothingUnsavedThereIsNoCopy() {
        disk.write(path, archive("alt\n", old))
        store.readNote(path)
        disk.write(path, another)
        assertEquals(template.trim(), store.readNote(path).markdown.trim())
        workspace.packAll()
        assertEquals(emptyList(), copies())
        assertContentEquals(another, disk.read(path))
    }

    @Test
    fun whenTheCopyCannotBeWrittenTheEditorKeepsTheEditAndTriesAgain() {
        disk.write(path, archive("alt\n", old))
        val note = store.readNote(path)
        disk.write(path, another)
        full = true
        val failure = assertFailsWith<Exception> { store.save(note, drawn(note), "alt\nspät\n", guardDisk = true) }
        assertTrue(failure !is NoteChangedOnDiskException, "$failure")
        assertEquals(emptyList(), copies())
        assertContentEquals(another, disk.read(path))
        full = false
        check(refused(note, "alt\nspät\n"), "alt\nspät")
    }

    /** The app is killed after the edit reached the old working copy and before its conflict copy was written. */
    @Test
    fun whatTheOldWorkingCopyStillHoldsIsKeptAtTheNextStart() {
        disk.write(path, archive("alt\n", old))
        val note = store.readNote(path)
        disk.write(path, another)
        full = true
        assertFailsWith<Exception> { store.save(note, drawn(note), "alt\nspät\n", guardDisk = true) }
        full = false
        workspace = workspace()
        store = NoteStore(io, deviceName = { "Tablet" }, fanote = workspace)
        workspace.recover()
        check(copies().single(), "alt\nspät")
        workspace.recover()
        assertEquals(1, copies().size)
    }

    /** Two swaps: the old note's working copy from the first one still holds an edit when the second one moves aside. */
    @Test
    fun anEarlierOldWorkingCopyWithEditsIsKeptBesideTheNextOne() {
        val first = archive("alt\n", old)
        disk.write(path, first)
        val note = store.readNote(path)
        disk.write(path, another)
        full = true
        assertFailsWith<Exception> { store.save(note, drawn(note), "alt\neins\n", guardDisk = true) }
        full = false
        // The old note is back under its name and is worked on, then the other one comes again.
        disk.write(path, first)
        val again = store.readNote(path)
        val saved = store.save(again, again.document, "alt\nzwei\n", guardDisk = true)
        disk.write(path, another)
        val copy = refused(saved, "alt\nzwei\nspät\n")
        assertEquals(listOf(copy), copies())
        assertTrue("alt\nzwei\nspät" in text(copy) && "eins" !in text(copy), text(copy))
        // The next start brings the first edit into a copy of its own.
        workspace = workspace()
        store = NoteStore(io, deviceName = { "Tablet" }, fanote = workspace)
        workspace.recover()
        assertEquals(2, copies().size)
        assertTrue("alt\neins" in text(copies().single { it != copy }))
        assertContentEquals(another, disk.read(path))
    }

    @Test
    fun strokesOnAPdfStayWithThatPdf() {
        disk.write(path, pdf("first", old))
        val note = store.readNote(path)
        val new = pdf("another", "2026-12-20T10:00:00.000Z")
        disk.write(path, new)
        store.readNote(path)
        val copy = refused(note, note.markdown)
        assertContentEquals(new, disk.read(path))
        assertTrue(openFanote(disk.read(copy)!!).read(ENTRY_DOCUMENT_PDF).decodeToString().contains("%first"))
        assertEquals(1, store.readNote(copy).document.strokes.size)
        assertEquals(0, store.readNote(path).document.strokes.size)
    }

    @Test
    fun withoutTheOldWorkingCopyTheSaveIsRefusedAndNothingChanges() {
        disk.write(path, archive("alt\n", old))
        val note = store.readNote(path)
        workspace.close(path)
        disk.write(path, another)
        val failure = assertFailsWith<IllegalStateException> { store.save(note, drawn(note), "alt\nspät\n", guardDisk = true) }
        assertEquals(FANOTE_OTHER_NOTE_MESSAGE, failure.message)
        assertContentEquals(another, disk.read(path))
        assertEquals(emptyList(), copies())
    }
}
