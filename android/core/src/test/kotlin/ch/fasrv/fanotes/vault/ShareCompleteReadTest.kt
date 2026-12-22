package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

/** An upload gets a note whole or not at all: [NoteStore.peekExactNote]. */
class ShareCompleteReadTest {
    private val io = DirectoryVault(Files.createTempDirectory("share-complete"))
    private val roomy = NoteStore(io, noteReadLimit = { 64L shl 20 })
    private val tight = NoteStore(io, noteReadLimit = { 4096L })

    private fun refused(path: String, store: NoteStore = roomy) {
        assertFailsWith<java.io.IOException>(path) { store.peekExactNote(path) }
    }

    /** `Ink.md` with a `.famd` of six strokes, far over the tight limit. */
    private fun inkNote() {
        io.write("Ink.md", "# Ink\n".toByteArray())
        val opened = roomy.readNote("Ink.md")
        val strokes = (0 until 6).map { n -> InkStroke((0 until 120).map { StrokePoint(it / 130.0, n / 10.0 + it * 0.00007, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 2.0, true, "#111111") }
        roomy.save(opened, opened.document.copy(strokes = strokes), "# Ink\n")
    }

    private fun convert() = check(FanoteMigration(io, Files.createTempDirectory("share-complete-work").toFile(), FanoteTestVault.generator).run().finished)

    private fun archive(text: String, famd: ByteArray?) = writeFanote(
        FanoteWriteInput(
            "markdown", "T", "2026-12-01T08:00:00.000Z", "2026-12-01T08:00:00.000Z", FanoteTestVault.generator,
            buildMap {
                put(ENTRY_NOTE_MD, text.toByteArray())
                if (famd != null) put(ENTRY_NOTE_FAMD, famd)
                put(ENTRY_PREVIEW_PDF, placeholderPreviewPdf())
            },
            FanotePreviewInput.Source(UNRENDERED_PREVIEW_SOURCE),
        ),
    ).bytes

    @Test
    fun aTextCutAtTheReadLimitIsRefused() {
        val long = "漢".repeat(3000) + "\n"
        io.write("Lang.md", long.toByteArray())
        io.write("Archiv.fanote", archive(long, null))
        for (path in listOf("Lang.md", "Archiv.fanote")) {
            assertEquals(3000, roomy.peekExactNote(path).markdown.trim().length, path)
            refused(path, tight)
        }
    }

    @Test
    fun handwritingThatIsTooLargeNotHereOrDamagedIsRefused() {
        inkNote()
        assertEquals(6, roomy.peekExactNote("Ink.md").document.strokes.size)
        refused("Ink.md", tight)
        val famd = io.read("Ink.famd")!!
        io.delete("Ink.famd")
        refused("Ink.md")
        // A sidecar that holds no handwriting although the text says there is some.
        for (damaged in listOf(ByteArray(0), "garbage".toByteArray())) {
            io.write("Ink.famd", damaged)
            refused("Ink.md")
        }
        io.write("Ink.famd", famd)
        assertEquals(6, roomy.peekExactNote("Ink.md").document.strokes.size)
    }

    @Test
    fun theSameInAnArchive() {
        inkNote()
        convert()
        assertEquals(6, roomy.peekExactNote("Ink.fanote").document.strokes.size)
        refused("Ink.fanote", tight)
        val bytes = io.read("Ink.fanote")!!
        val entry = openFanote(bytes).directory.byName.getValue(ENTRY_NOTE_FAMD)
        val flipped = bytes.copyOf().also { it[entry.dataOffset.toInt() + 20] = (it[entry.dataOffset.toInt() + 20] + 1).toByte() }
        io.write("Kaputt.fanote", flipped)
        refused("Kaputt.fanote")
        val text = openFanote(bytes).readText(ENTRY_NOTE_MD)
        io.write("Leer.fanote", archive(text, "garbage".toByteArray()))
        io.write("Fehlt.fanote", archive(text, null))
        refused("Leer.fanote")
        refused("Fehlt.fanote")
        // The same through a working copy, as the app reads a note that is open.
        val workspace = FanoteWorkspace(io, Files.createTempDirectory("share-complete-open").toFile(), FanoteWorkspaceOptions(generator = FanoteTestVault.generator, writable = { true }))
        val app = NoteStore(io, fanote = workspace)
        assertEquals(6, app.peekExactNote("Ink.fanote").document.strokes.size)
        for (path in listOf("Leer.fanote", "Fehlt.fanote")) refused(path, app)
    }

    @Test
    fun aNoteWithoutHandwritingNeedsNoSidecar() {
        io.write("Plain.md", "text\n".toByteArray())
        io.write("Plain.fanote", archive("text\n", null))
        for (path in listOf("Plain.md", "Plain.fanote")) assertEquals("text", tight.peekExactNote(path).markdown.trim(), path)
    }
}
