package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.documentHasMarks
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteSource
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.JsonValue
import java.nio.file.Files
import java.text.Normalizer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * `X.pdf` is an archive already and `X.md` still loose: a loose `X.famd` that can be the PDF's drawing stays out of the note's link
 * (11.3, "Handwriting beside a converted PDF", rule 1), as in the computer and web app (`check-share-wrong-note.mjs`). Made-up notes.
 */
class ShareConvertedPdfTest {
    private val data = famdOwnerCases()
    private val now = "2026-01-01T00:00:00.000Z"

    private val pdfArchive = newPdfFanote("X", FanoteTestVault.pdfBytes, FanoteTestVault.generator, now)
    private fun typedArchive(text: String) = newMarkdownFanote("X", text.toByteArray(), FanoteTestVault.generator, now)
    private fun pageArchive() = writeFanote(
        FanoteWriteInput(
            kind = "famd", title = "X", created = now, modified = now, generator = FanoteTestVault.generator,
            entries = mapOf(ENTRY_NOTE_FAMD to drawn(), ENTRY_PREVIEW_PDF to "%PDF-1.4 made up".toByteArray()),
            preview = FanotePreviewInput.Source(UNRENDERED_PREVIEW_SOURCE),
        ),
    ).bytes

    /** A sidecar with [text] in front; by default one stroke, the drawing of a PDF without any sign of it. */
    private fun drawn(text: String = "", holds: String = "\"ink\"", inkId: String? = null): ByteArray {
        val famd = parseJson("""{"holds": [$holds]}""") as JsonValue.Obj
        famd.fields["text"] = jsonString(text)
        inkId?.let { famd.fields["inkId"] = jsonString(it) }
        return caseFamdText(data, famd).toByteArray()
    }

    private val note = "X.md" to "Getippt\n".toByteArray()

    private fun folder(vararg files: Pair<String, ByteArray>): DirectoryVault {
        val root = Files.createTempDirectory("share-converted")
        for ((name, bytes) in files) root.resolve(name).let { Files.createDirectories(it.parent); Files.write(it, bytes) }
        return DirectoryVault(root)
    }

    /** Counts what is opened as an archive and how often a folder is listed. */
    private class Counted(private val disk: VaultIo) : VaultIo by disk {
        val opened = ArrayList<String>()
        var listed = 0
        override fun openSource(path: String): FanoteSource? = disk.openSource(path).also { opened += path }
        override fun list(directory: String): List<VaultEntry> = disk.list(directory).also { listed++ }
    }

    private fun assertStays(io: VaultIo, what: String, main: String = "X.md", hint: Boolean = true) {
        val taken = shareFilesOf(io, main)
        assertEquals(null, taken.files[ENTRY_NOTE_FAMD], what)
        assertEquals(hint, taken.inkLeftOut, what)
        assertTrue(taken.famdStays, what)
        assertEquals(null, taken.sidecar(main), what)
        assertFalse(documentHasMarks(NoteStore(io).peekExactNote(main, taken.sidecar(main)).document), what)
        assertTrue(stillTaken(io, main, taken), "$what: nothing changed")
    }

    private fun assertGoes(io: VaultIo, what: String, main: String = "X.md", famd: String = "X.famd") {
        val taken = shareFilesOf(io, main)
        assertEquals(famd, taken.files[ENTRY_NOTE_FAMD], what)
        assertFalse(taken.inkLeftOut, what)
        assertFalse(taken.famdStays, what)
        assertTrue(stillTaken(io, main, taken), "$what: nothing changed")
    }

    private val conversionNames = listOf("X", "X (PDF)", "X (PDF 2)", "X (PDF 12)", "X (2)", "X (37)", "x (pdf)", "X (Pdf)")

    @Test
    fun besideAPdfArchiveOfEveryConversionNameTheDrawingStaysOut() {
        for (name in conversionNames) for (main in listOf("X.md", "X.markdown")) {
            assertStays(folder(main to note.second, "X.famd" to drawn(), "$name.fanote" to pdfArchive), "$main beside $name.fanote", main)
        }
        assertStays(folder(note, "X.famd" to drawn(), "X (PDF).FANOTE" to pdfArchive), "the ending in capitals")
        assertStays(folder("Bio/X.md" to note.second, "Bio/X.famd" to drawn(), "Bio/X (PDF).fanote" to pdfArchive), "in a folder", "Bio/X.md")
        assertStays(folder(note, "X.famd" to drawn(holds = "\"textFields\""), "X.fanote" to pdfArchive), "text boxes only")
        assertStays(folder(note, "X.famd" to drawn("<!-- fanotes-ink:other-1 -->\n", holds = ""), "X.fanote" to pdfArchive), "a line that names a drawing")
        assertStays(folder(note, "X.famd" to drawn("<!-- fanotes-pdf-frame-1 -->\n"), "X.fanote" to pdfArchive), "only lines of the app, no typed text")
    }

    @Test
    fun anotherNameIsNoMatch() {
        for (name in listOf("X (Notiz)", "X2", "XY", "X (2) Kopie", "X (PDF) 2", "X(PDF)", "X (PDF2)", "X (PDF )", "X ()", "X (PDF) (2)", "Y (PDF)")) {
            val io = Counted(folder(note, "X.famd" to drawn(), "$name.fanote" to pdfArchive))
            assertGoes(io, "$name.fanote")
            assertEquals(emptyList(), io.opened, "$name.fanote is not opened")
        }
        assertGoes(folder(note, "X.famd" to drawn(), "Bio/X (PDF).fanote" to pdfArchive), "in another folder")
    }

    @Test
    fun onlyAnArchiveOfAPdfCounts() {
        for (name in listOf("X", "X (PDF)", "X (PDF 2)", "X (2)")) {
            assertStays(folder(note, "X.famd" to drawn(), "$name.fanote" to pdfArchive), "$name is a PDF")
            assertGoes(folder(note, "X.famd" to drawn(), "$name.fanote" to typedArchive("Archiv\n")), "$name is a note")
            assertGoes(folder(note, "X.famd" to drawn(), "$name.fanote" to pageArchive()), "$name is a page")
        }
        assertStays(folder(note, "X.famd" to drawn(), "X.fanote" to typedArchive("Archiv\n"), "X (PDF).fanote" to pdfArchive), "a note and the PDF")
    }

    private val broken = linkedMapOf(
        "empty" to ByteArray(0), "zeros" to ByteArray(4096), "no archive" to "Text".toByteArray(),
        "cut off" to pdfArchive.copyOf(pdfArchive.size / 2), "the end cut off" to pdfArchive.copyOf(pdfArchive.size - 30),
    )

    @Test
    fun whileAnArchiveCannotBeReadNothingIsSent() {
        for ((what, bytes) in broken) for (name in listOf("X", "X (PDF)", "X (PDF 2)", "X (2)")) {
            assertFailsWith<java.io.IOException>("$name.fanote, $what") { shareFilesOf(folder(note, "X.famd" to drawn(), "$name.fanote" to bytes), "X.md") }
        }
        val cut = broken.getValue("cut off")
        // In the computer app's order, the order of the names: the first PDF settles it, what cannot be read before it may be the PDF.
        assertStays(folder(note, "X.famd" to drawn(), "X (2).fanote" to pdfArchive, "X (PDF).fanote" to cut), "the PDF comes first")
        assertFailsWith<java.io.IOException> { shareFilesOf(folder(note, "X.famd" to drawn(), "X (2).fanote" to cut, "X (PDF).fanote" to pdfArchive), "X.md") }
        // The name's own archive may be a note that claims the file: it is read too.
        assertFailsWith<java.io.IOException> { shareFilesOf(folder(note, "X.famd" to drawn(), "X (PDF).fanote" to pdfArchive, "X.fanote" to cut), "X.md") }
    }

    /** As ever, and no archive is opened: a broken one beside them does no harm. */
    @Test
    fun whereTheFileIsNotInQuestionNoArchiveIsOpened() {
        val line = "<!-- fanotes-ink:abc-1 -->\n"
        val sheet = "<!-- fanotes-worksheet:0f9a1c2e-1111-4222-8333-944455556666 -->\n"
        val cases = linkedMapOf(
            "it mirrors the note" to listOf("X.md" to sheet.toByteArray(), "X.famd" to drawn(sheet)),
            "the note names its drawing" to listOf("X.md" to "${line}Getippt\n".toByteArray(), "X.famd" to drawn(inkId = "abc-1")),
            "the note has its line" to listOf("X.md" to "${line}Neuer Text\n".toByteArray(), "X.famd" to drawn(line)),
            "the other loose text claims it" to listOf(note, "X.markdown" to "${line}Alt\n".toByteArray(), "X.famd" to drawn(inkId = "abc-1")),
            "typed text of the note" to listOf(note, "X.famd" to drawn("Getippt\n")),
            "other typed text" to listOf(note, "X.famd" to drawn("Anderes\n")),
            "nothing drawn" to listOf(note, "X.famd" to drawn(holds = "")),
            "empty" to listOf(note, "X.famd" to ByteArray(0)),
        )
        for ((what, files) in cases) {
            val io = Counted(folder(*files.toTypedArray(), "X (PDF).fanote" to pdfArchive, "X.fanote" to broken.getValue("cut off")))
            val taken = shareFilesOf(io, "X.md")
            assertEquals("X.famd", taken.files[ENTRY_NOTE_FAMD], what)
            assertFalse(taken.inkLeftOut || taken.famdStays, what)
            assertTrue(stillTaken(io, "X.md", taken), what)
            assertEquals(emptyList(), io.opened, what)
        }
    }

    /** A damaged file is sent by nobody (11.6), with a converted PDF or without: the link keeps the last good state. */
    @Test
    fun aDamagedFileIsNotSent() {
        val whole = drawn()
        for ((what, bytes) in mapOf("cut in the payload" to whole.copyOf(whole.size - 40), "only zeros" to ByteArray(512))) {
            for (beside in listOf(emptyList(), listOf("X (PDF).fanote" to pdfArchive))) {
                val io = folder(note, "X.famd" to bytes, *beside.toTypedArray())
                val error = assertFailsWith<java.io.IOException>(what) { shareFilesOf(io, "X.md") }
                assertEquals(FAMD_DAMAGED_SHARE_MESSAGE, error.message, what)
            }
        }
    }

    /** The name's own `X.fanote` is a note that claims the file: it is that one's, so it stays out, and nothing is said of a PDF. */
    @Test
    fun aClaimOfTheTypedArchiveKeepsTheFileFromTheLooseNote() {
        val line = "<!-- fanotes-ink:abc-1 -->\n"
        val files = arrayOf(note, "X.famd" to drawn(inkId = "abc-1"), "X.fanote" to typedArchive("${line}Archiv\n"))
        assertStays(folder(*files, "X (PDF).fanote" to pdfArchive), "claimed by X.fanote", hint = false)
        assertGoes(folder(*files), "without a PDF archive as ever")
    }

    @Test
    fun capitalsAndUnicodeFormsDoNotTellNamesApart() {
        fun nfc(name: String) = Normalizer.normalize(name, Normalizer.Form.NFC)
        fun nfd(name: String) = Normalizer.normalize(name, Normalizer.Form.NFD)
        for ((noteName, archiveName) in listOf(nfc("Übung") to nfd("Übung"), nfd("Übung") to nfc("Übung"), "übung" to "ÜBUNG")) {
            val io = folder("$noteName.md" to note.second, "$noteName.famd" to drawn(), "$archiveName (pdf 3).fanote" to pdfArchive)
            assertStays(io, "$noteName.md beside $archiveName", "$noteName.md")
        }
    }

    /** While `X.pdf` is loose, 11.3 decides between the two as before, whatever archives lie beside. */
    @Test
    fun aLoosePdfIsAsBefore() {
        val pdf = "X.pdf" to FanoteTestVault.pdfBytes
        val unclear = folder(note, pdf, "X.famd" to drawn(), "X (PDF).fanote" to pdfArchive)
        assertGoes(unclear, "unclear: the note shows it")
        val alone = shareFilesOf(unclear, "X.pdf")
        assertTrue(alone.pdfAlone && alone.famdStays && ENTRY_NOTE_FAMD !in alone.files, "the PDF does not")
        assertGoes(folder(pdf, "X.famd" to drawn(), "X (PDF).fanote" to pdfArchive), "the PDF alone", "X.pdf")
    }

    @Test
    fun aNoteWithoutAFamdCostsOneListing() {
        val io = Counted(folder(note, "X (PDF).fanote" to pdfArchive, "X.fanote" to broken.getValue("cut off")))
        val taken = shareFilesOf(io, "X.md")
        assertTrue(stillTaken(io, "X.md", taken))
        assertEquals(1, io.listed)
        assertEquals(emptyList(), io.opened)
    }

    /** [change] happens between the list of files and the check after they were read: the upload is not sent. */
    private fun changed(what: String, vararg files: Pair<String, ByteArray>, change: (DirectoryVault) -> Unit) {
        val io = folder(*files)
        val taken = shareFilesOf(io, "X.md")
        assertTrue(stillTaken(io, "X.md", taken), "$what: nothing changed")
        change(io)
        assertFalse(runCatching { stillTaken(io, "X.md", taken) }.getOrDefault(false), what)
    }

    @Test
    fun anArchiveOrFamdThatComesGoesOrChangesMeanwhileIsNoticed() {
        val line = "<!-- fanotes-ink:abc-1 -->\n"
        val named = "X.md" to "${line}Getippt\n".toByteArray()
        val famd = "X.famd" to drawn()
        val archive = "X (PDF).fanote" to pdfArchive
        changed("the archive comes", note, famd) { it.write(archive.first, pdfArchive) }
        changed("the archive goes", note, famd, archive) { it.delete(archive.first) }
        changed("the archive is one of a note now", note, famd, archive) { it.write(archive.first, typedArchive("Archiv\n")) }
        changed("the archive is one of a PDF now", note, famd, "X (PDF).fanote" to typedArchive("Archiv\n")) { it.write(archive.first, pdfArchive) }
        changed("the archive is cut off now", note, famd, archive) { it.write(archive.first, broken.getValue("cut off")) }
        changed("the .famd comes", note, archive) { it.write(famd.first, famd.second) }
        changed("the .famd that stayed goes", note, famd, archive) { it.delete(famd.first) }
        changed("the .famd that stayed is the note's now", note, famd, archive) { it.write(famd.first, drawn("Getippt\n")) }
        changed("the .famd that went goes", named, "X.famd" to drawn(inkId = "abc-1"), archive) { it.delete(famd.first) }
        changed("the .famd that went is the PDF's now", named, "X.famd" to drawn(inkId = "abc-1"), archive) { it.write(famd.first, drawn()) }
        changed("the PDF comes", note, famd, archive) { it.write("X.pdf", FanoteTestVault.pdfBytes) }
    }

    /** A look that fails once takes the file along as ever; the check after the reading sees what it is and nothing is sent. */
    @Test
    fun aFamdThatCouldNotBeReadAtFirstIsAskedAgain() {
        val disk = folder(note, "X.famd" to drawn(), "X (PDF).fanote" to pdfArchive)
        var fail = true
        val io = object : VaultIo by disk {
            override fun read(path: String): ByteArray? = if (fail && path == "X.famd") null else disk.read(path)
        }
        val taken = shareFilesOf(io, "X.md")
        assertEquals("X.famd", taken.files[ENTRY_NOTE_FAMD])
        fail = false
        assertFalse(stillTaken(io, "X.md", taken))
    }
}
