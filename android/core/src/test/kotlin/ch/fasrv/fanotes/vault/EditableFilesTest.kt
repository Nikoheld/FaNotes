package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_SCHEMA
import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class EditableFilesTest {
    private fun vault() = DirectoryVault(Files.createTempDirectory("fanotes-edit"))

    @Test
    fun textFilesAreRecognisedByExtensionAndContent() {
        assertTrue(isTextFileName("daten.CSV"))
        assertTrue(isTextFileName("Main.kt"))
        assertFalse(isTextFileName("foto.png"))
        assertFalse(isTextFileName("archiv.zip"))
        assertTrue(sniffText("Grüße, 日本語\n".toByteArray()))
        assertTrue(sniffText(ByteArray(0)))
        assertFalse(sniffText(byteArrayOf(0x50, 0x4B, 0x03, 0x04, 0x00, 0x01)))
        // Latin-1 bytes are not valid UTF-8.
        assertFalse(sniffText(byteArrayOf(0x4D, 0xFC.toByte(), 0x6C, 0x6C, 0x65, 0x72)))
        // A head cut inside a multi-byte character is still text, a whole broken file is not.
        val cut = "aä".toByteArray().copyOf(2)
        assertTrue(sniffText(cut, truncated = true))
        assertFalse(sniffText(cut, truncated = false))
        assertFalse(sniffText(ByteArray(200) { 1 }))
    }

    @Test
    fun saveKeepsLineEndingsBomAndTrailingNewline() {
        for ((original, ending) in listOf("a\r\nb\r\n" to LineEnding.CRLF, "a\nb\n" to LineEnding.LF, "a\rb" to LineEnding.CR, "a\r\nb" to LineEnding.CRLF)) {
            val io = vault()
            io.write("x.txt", original.toByteArray())
            val (state, content) = readTextFile(io, "x.txt")!!
            assertEquals(TextFileState.Editable, state)
            assertEquals(ending, content!!.lineEnding)
            assertFalse(content.text.contains('\r'))
            writeTextFile(io, "x.txt", content)
            assertContentEquals(original.toByteArray(), io.read("x.txt"))
        }
        val io = vault()
        io.write("bom.txt", byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + "hi\r\n".toByteArray())
        val content = readTextFile(io, "bom.txt")!!.second!!
        assertEquals("hi\n", content.text)
        writeTextFile(io, "bom.txt", content.copy(text = "hi there\n"))
        assertContentEquals(byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + "hi there\r\n".toByteArray(), io.read("bom.txt"))
    }

    @Test
    fun aBigOrBinaryFileIsNotEditable() {
        val io = vault()
        io.write("big.txt", ByteArray(100) { 'a'.code.toByte() })
        assertEquals(TextFileState.TooLarge, readTextFile(io, "big.txt", maxBytes = 50)!!.first)
        io.write("bin.txt", byteArrayOf(0, 1, 2, 3))
        assertEquals(TextFileState.NotText, readTextFile(io, "bin.txt")!!.first)
        io.write("bigbin.txt", ByteArray(100))
        assertEquals(TextFileState.NotText, readTextFile(io, "bigbin.txt", maxBytes = 50)!!.first)
        assertNull(readTextFile(io, "missing.txt"))
    }

    @Test
    fun aFileWithMixedLineEndingsIsNeverRewritten() {
        val io = vault()
        val original = "a\r\nb\nc\rd\n".toByteArray()
        io.write("mix.txt", original)
        val (state, content) = readTextFile(io, "mix.txt")!!
        assertEquals(TextFileState.Mixed, state)
        assertNull(content)
        assertContentEquals(original, io.read("mix.txt"))
    }

    @Test
    fun aSaveRefusesAFileThatChangedOnDiskOrGrewPastTheCap() {
        val io = vault()
        io.write("x.txt", "eins\n".toByteArray())
        val content = readTextFile(io, "x.txt")!!.second!!
        // Someone else (sync) replaced the file after it was read.
        io.write("x.txt", "fremd, länger\n".toByteArray())
        assertFailsWith<TextFileChangedException> { writeTextFile(io, "x.txt", content.copy(text = "zwei\n")) }
        assertContentEquals("fremd, länger\n".toByteArray(), io.read("x.txt"))
        // The file deleted meanwhile is not recreated from a stale copy either.
        io.delete("x.txt")
        assertFailsWith<TextFileChangedException> { writeTextFile(io, "x.txt", content) }
        assertFalse(io.exists("x.txt"))
        // A text over the cap is refused and the file stays.
        io.write("y.txt", "ok".toByteArray())
        val y = readTextFile(io, "y.txt")!!.second!!
        assertFailsWith<FileTooLargeException> { writeTextFile(io, "y.txt", y.copy(text = "x".repeat(100)), maxBytes = 50) }
        assertContentEquals("ok".toByteArray(), io.read("y.txt"))
    }

    @Test
    fun consecutiveSavesWorkAndLeaveNoTemporaryFile() {
        val root = Files.createTempDirectory("fanotes-edit")
        val io = DirectoryVault(root)
        io.write("n.txt", "a\r\n".toByteArray())
        var content = readTextFile(io, "n.txt")!!.second!!
        content = writeTextFile(io, "n.txt", content.copy(text = "ab\n"))
        content = writeTextFile(io, "n.txt", content.copy(text = "abc\n"))
        assertContentEquals("abc\r\n".toByteArray(), io.read("n.txt"))
        assertEquals(listOf("n.txt"), Files.list(root).use { it.map { p -> p.fileName.toString() }.toList() })
    }

    @Test
    fun notUtf8FilesAreLeftAlone() {
        val io = vault()
        val latin = byteArrayOf(0x4D, 0xFC.toByte(), 0x6C, 0x6C, 0x65, 0x72, 0x0A)
        io.write("alt.txt", latin)
        assertEquals(TextFileState.NotText, readTextFile(io, "alt.txt")!!.first)
        assertContentEquals(latin, io.read("alt.txt"))
    }

    @Test
    fun anImageBecomesAWorksheetNoteAndTheImageStays() {
        val root = Files.createTempDirectory("fanotes-img")
        val io = DirectoryVault(root)
        val store = NoteStore(io)
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0)
        io.write("Bilder/Skizze.png", png)
        val first = store.importUniqueImageWorksheet("Bilder", "Skizze.png", png, "image/png")
        assertEquals("Bilder/Skizze.md", first)
        val second = store.importUniqueImageWorksheet("Bilder", "Skizze.png", png, "image/png")
        assertEquals("Bilder/Skizze 2.md", second)
        assertContentEquals(png, io.read("Bilder/Skizze.png"))
        assertTrue(store.readNote(first).markdown.contains("fanotes-worksheet:"))
        // The worksheet files stay hidden: the tree shows the picture and the notes only.
        val names = store.tree(includeFiles = true).single { it.name == "Bilder" }.children.map { it.path }.sorted()
        assertEquals(listOf("Bilder/Skizze 2.md", "Bilder/Skizze.md", "Bilder/Skizze.png"), names)
        assertTrue(store.tree(includeFiles = true).none { it.path.startsWith(".") })
        assertTrue(isImageEditable("a.HEIC"))
        assertFalse(isImageEditable("a.svg"))
    }

    private fun convertedPdf(io: VaultIo, pdf: String, source: String?, convertedAt: String = "2026-01-01T00:00:00.000Z") {
        io.write(pdf, "%PDF-1.4 sample".toByteArray())
        val payload = emptyFamdPayload("2026-01-01T00:00:00.000Z")
        if (source != null) payload.put("officeSource", jsonObject("path" to jsonString(source), "size" to jsonNumber(10.0), "mtimeMs" to jsonNumber(5.0), "engine" to jsonString("builtin"), "convertedAt" to jsonString(convertedAt)))
        io.write(pdf.removeSuffix(".pdf") + ".famd", serializeFamd("", payload).toByteArray())
    }

    @Test
    fun theConvertedPdfIsFoundByItsOfficeSource() {
        val io = vault()
        io.write("Schule/Bericht.docx", byteArrayOf(1, 2, 3))
        assertNull(findConvertedOfficePdf(io, "Schule/Bericht.docx"))
        // A PDF of the same name that was not converted from this file is not it.
        convertedPdf(io, "Schule/Bericht.pdf", null)
        assertNull(findConvertedOfficePdf(io, "Schule/Bericht.docx"))
        convertedPdf(io, "Schule/Bericht (Word).pdf", "Schule/Bericht.docx")
        assertEquals("Schule/Bericht (Word).pdf", findConvertedOfficePdf(io, "Schule/Bericht.docx"))
        convertedPdf(io, "Schule/Bericht (Word 2).pdf", "Schule/Bericht.docx", "2026-02-01T00:00:00.000Z")
        assertEquals("Schule/Bericht (Word 2).pdf", findConvertedOfficePdf(io, "Schule/Bericht.docx"))
        assertNull(findConvertedOfficePdf(io, "Bericht.docx"))
        assertNull(findConvertedOfficePdf(io, "Schule/Bericht.txt"))
        assertEquals(listOf("Folien.pdf", "Folien (PowerPoint).pdf", "Folien (PowerPoint 2).pdf"), officePdfCandidates("Folien.pptx").take(3))
    }

    @Test
    fun savingAPdfsHandwritingKeepsItsOfficeSource() {
        val payload = emptyFamdPayload(isoNow())
        payload.put("officeSource", jsonObject("path" to jsonString("A.docx"), "size" to jsonNumber(1.0), "mtimeMs" to jsonNumber(1.0)))
        val text = serializeFamd("", payload)
        val parsed = ch.fasrv.fanotes.famd.parseFamd(text).payload!!
        assertEquals("A.docx", parsed.obj("officeSource")?.string("path"))
        assertEquals(FAMD_SCHEMA, parsed.string("schema"))
        assertNotNull(parsed.obj("officeSource"))
        assertTrue(parsed.obj("officeSource") is JsonValue.Obj)
    }
}
