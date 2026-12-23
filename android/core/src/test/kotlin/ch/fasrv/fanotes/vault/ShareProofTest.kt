package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.share.SHARE_INK_CUT
import ch.fasrv.fanotes.share.SHARE_TEXT_CUT
import ch.fasrv.fanotes.share.ShareException
import ch.fasrv.fanotes.share.ShareLinkRecord
import ch.fasrv.fanotes.share.ShareMode
import ch.fasrv.fanotes.share.ShareNote
import ch.fasrv.fanotes.share.ShareInk
import ch.fasrv.fanotes.share.ShareInkStroke
import ch.fasrv.fanotes.share.ShareTextField
import ch.fasrv.fanotes.share.ShareTransport
import ch.fasrv.fanotes.share.publishShare
import ch.fasrv.fanotes.share.shareCutMessages
import ch.fasrv.fanotes.share.shareNoteFrom
import ch.fasrv.fanotes.share.shareNoteJson
import ch.fasrv.fanotes.share.tellsNoteApart
import ch.fasrv.fanotes.sync.FanoteRunOutcome
import ch.fasrv.fanotes.sync.fanoteRunOutcome
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What proves that an archive came from a note's files, and what a link says when it shows only a part. */
class ShareProofTest {
    private val io = DirectoryVault(Files.createTempDirectory("share-proof"))
    private val store = NoteStore(io)

    private fun convert() = FanoteMigration(io, Files.createTempDirectory("share-proof-work").toFile(), FanoteTestVault.generator).run()

    private fun proofOf(main: String) = assertNotNull(looseContentProof(io, looseContentFiles(io, main)))

    private fun draw(path: String, text: String, at: Double) {
        io.write(path, text.toByteArray())
        val opened = store.readNote(path)
        val stroke = InkStroke((0 until 20).map { StrokePoint(it / 30.0, at + it / 400.0, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 2.0, true, "#111111")
        store.save(opened, opened.document.copy(strokes = listOf(stroke)), text)
    }

    @Test
    fun aConversionKeepsTheProofAndAnEditOrOtherHandwritingDoesNot() {
        draw("A.md", "# A\nsame words\n", 0.1)
        draw("B.md", "# A\nsame words\n", 0.6)
        io.write("C.pdf", FanoteTestVault.pdfBytes)
        io.write("D.md", "only text\n".toByteArray())
        assertEquals(setOf("note.md", "note.famd"), looseContentFiles(io, "A.md").keys)
        assertNotEquals(proofOf("A.md"), proofOf("B.md"), "the same words over other handwriting are another note")
        val before = listOf("A.md", "B.md", "C.pdf", "D.md").associateWith(::proofOf)
        check(convert().finished)
        for ((legacy, proof) in before) assertEquals(proof, archiveContentProof(io, fanoteTwinOf(legacy)), legacy)
        writeManagedNote(io, "D.md", "edited\n".toByteArray(), FanoteTestVault.generator, "2026-12-22T08:00:00.000Z")
        assertNotEquals(before.getValue("D.md"), archiveContentProof(io, "D.fanote"))
        assertNull(archiveContentProof(io, "Fehlt.fanote"))
    }

    private fun note(content: String, path: String = "S/Plan.md", ink: ShareInk? = null, fields: List<ShareTextField> = emptyList()) =
        ShareNote(path, "Plan", content, ink, fields)

    @Test
    fun aBlankOrTitleOnlyNoteTellsNothing() {
        for (blank in listOf("", "\n\n", "# Plan\n", "# Another title\n", "Plan\n", "# Plan\n<!-- fanotes-ink:abc -->\n")) {
            assertFalse(tellsNoteApart(note(blank)), blank)
        }
        assertFalse(tellsNoteApart(note("# Plan\n", ink = ShareInk(900, 1273, emptyList()))), "sheet without a stroke")
        for (told in listOf("SHARED\n", "# Plan\nMonday\n", "# Plan\n## Monday\n", "Monday\n")) assertTrue(tellsNoteApart(note(told)), told)
        val stroke = ShareInkStroke("#111111", 2.0, 1.0, listOf(0.1 to 0.1))
        assertTrue(tellsNoteApart(note("# Plan\n", ink = ShareInk(900, 1273, listOf(stroke)))))
        assertTrue(tellsNoteApart(note("# Plan\n", fields = listOf(ShareTextField(1, 0.5, 0.5, 0.3, 16, "typed")))))
    }

    private fun boxes(count: Int, length: Int = 3) = JsonValue.Obj().apply {
        put("textFields", JsonValue.Arr(MutableList(count) { JsonValue.Obj().apply { put("text", jsonString("x".repeat(length))) } }))
    }

    @Test
    fun aLinkThatLeavesSomethingOutSaysSo() {
        val opened = run { io.write("E.md", "e\n".toByteArray()); store.readNote("E.md") }
        fun strokes(count: Int, points: Int) = opened.document.copy(
            strokes = (0 until count).map { n -> InkStroke((0 until points).map { StrokePoint(it / 600.0, n / 3000.0, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 2.0, true, "#111111") },
        )
        assertFalse(shareNoteFrom("E.md", "e\n", strokes(20_000, 2), null).inkCut, "20,000 strokes fit")
        assertTrue(shareNoteFrom("E.md", "e\n", strokes(20_001, 2), null).inkCut)
        assertFalse(shareNoteFrom("E.md", "e\n", null, boxes(200)).textCut)
        assertTrue(shareNoteFrom("E.md", "e\n", null, boxes(201)).textCut)
        assertTrue(shareNoteFrom("E.md", "e\n", null, boxes(1, 8001)).textCut)
        // What was left out is this device's to know.
        val json = shareNoteJson(shareNoteFrom("E.md", "e\n", strokes(20_001, 2), boxes(201)))
        assertNull(json.fields["inkCut"])
        assertNull(json.fields["textCut"])
        // Nothing of it goes out.
        for (cut in listOf(shareNoteFrom("E.md", "e\n", strokes(20_001, 2), null), shareNoteFrom("E.md", "e\n", null, boxes(201)), shareNoteFrom("E.md", "e\n", null, boxes(1, 8001)))) {
            val refused = assertFailsWith<ShareException> { publishShare(ShareTransport { error("sent") }, "id", ShareMode.LIVE, "E.md", listOf(cut), "now") }
            assertTrue(refused.tooLarge)
            assertEquals("„E“ ist für einen Link zu gross.", refused.message)
        }
        val record = ShareLinkRecord("id", "l", "T", "E.md", ShareMode.LIVE, "note", "2026-12-05T10:00:00.000Z", inkCut = true, textCut = true)
        assertEquals(listOf(SHARE_INK_CUT, SHARE_TEXT_CUT), shareCutMessages(record))
        assertEquals(emptyList(), shareCutMessages(record.copy(inkCut = false, textCut = false)))
        assertTrue(shareCutMessages(record.copy(kind = "folder")).all { "Ordner" in it })
    }

    @Test
    fun aDamagedPdfIsNotCopiedIntoANoteThatPasses() {
        val whole = writeFanote(
            FanoteWriteInput(
                "pdf", "T", "2026-12-01T08:00:00.000Z", "2026-12-01T08:00:00.000Z", FanoteTestVault.generator,
                mapOf(ENTRY_DOCUMENT_PDF to FanoteTestVault.pdfBytes, ENTRY_PREVIEW_PDF to placeholderPreviewPdf()),
                FanotePreviewInput.Source("ab".repeat(32)),
            ),
        ).bytes
        val at = String(whole, Charsets.ISO_8859_1).indexOf("%PDF")
        io.write("Schaden.fanote", whole.copyOf().also { it[at + 40] = (it[at + 40] + 1).toByte() })
        val error = assertFailsWith<IllegalStateException> { store.duplicateNote("Schaden.fanote") }
        assertEquals(FANOTE_DAMAGED_COPY_MESSAGE, error.message)
        assertEquals(listOf("Schaden.fanote"), io.walkFiles().map { it.path }.filter(::isFanotePath))
    }

    @Test
    fun anUnreadableListOfNamesIsNotReportedAsDone() {
        io.write("A.md", "a\n".toByteArray())
        io.write(FANOTE_ALIASES_PATH, "{}".toByteArray())
        val blocked = object : VaultIo by io { override fun read(path: String) = if (path == FANOTE_ALIASES_PATH) null else io.read(path) }
        val report = FanoteMigration(blocked, Files.createTempDirectory("share-proof-work").toFile(), FanoteTestVault.generator).run()
        assertEquals(FanoteRunOutcome.LIST_UNREADABLE, fanoteRunOutcome(report))
        assertEquals(FanoteRunOutcome.DONE, fanoteRunOutcome(convert()))
        assertEquals(FanoteRunOutcome.UNFINISHED, fanoteRunOutcome(MigrationReport(1, 1, emptyList(), finished = false, aliases = emptyMap())))
        assertEquals(FanoteRunOutcome.FAILED_NOTES, fanoteRunOutcome(MigrationReport(0, 0, listOf("A.md" to "x"), finished = true, aliases = emptyMap())))
    }
}
