package ch.fasrv.fanotes.fanote

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * Phase 2 of the format core: archives are read by offset (a 50 MB PDF note is never held in memory) and written in two
 * streaming passes that give exactly the bytes of the in-memory writer.
 */
class FanoteStreamingTest {
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "android")

    private fun pdfBytes(size: Int, seed: Int = 7): ByteArray {
        val out = ByteArray(size)
        var x = seed
        for (i in out.indices) {
            x = x xor (x shl 13); x = x xor (x ushr 17); x = x xor (x shl 5)
            out[i] = x.toByte()
        }
        "%PDF-1.7\n".toByteArray().copyInto(out)
        return out
    }

    private fun input(entries: Map<String, ByteArray>, kind: String = "pdf") = FanoteWriteInput(
        kind = kind,
        title = "Zelle",
        created = "2026-11-30T08:15:00.000Z",
        modified = "2026-12-01T17:42:10.500Z",
        generator = generator,
        entries = entries,
        preview = FanotePreviewInput.Current,
    )

    @Test
    fun streamingWriterGivesTheSameBytesAsTheInMemoryWriter() {
        val pdf = pdfBytes(300_000)
        val famd = ("Text\n\n<!-- fanotes-famd:v1 chars=2 -->\n{}").repeat(50).toByteArray()
        val entries = linkedMapOf("document.pdf" to pdf, "note.famd" to famd, "preview.pdf" to pdf, "pictures/a.json" to "{\"a\":1}".toByteArray())
        val expected = writeFanote(input(entries))
        val streamed = entries.mapValues { (name, bytes) ->
            if (name.endsWith(".pdf")) FanoteEntryData.Stream(bytes.size.toLong(), { bytes.inputStream() }) else FanoteEntryData.Bytes(bytes)
        }
        val out = ByteArrayOutputStream()
        val (manifest, size) = writeFanoteTo(
            FanoteStreamInput("pdf", "Zelle", "2026-11-30T08:15:00.000Z", "2026-12-01T17:42:10.500Z", generator, streamed, FanotePreviewInput.Current),
            out,
        )
        assertContentEquals(expected.bytes, out.toByteArray())
        assertEquals(expected.bytes.size.toLong(), size)
        assertEquals(expected.manifest.contentHash, manifest.contentHash)
    }

    @Test
    fun aFileSourceReadsLikeTheByteArrayAndStoredEntriesHaveTheirOffsets() {
        val pdf = pdfBytes(200_000)
        val bytes = writeFanote(input(mapOf("document.pdf" to pdf, "note.famd" to "Hallo".toByteArray(), "preview.pdf" to pdf))).bytes
        val file = Files.createTempFile("fanote", ".fanote").toFile()
        try {
            file.writeBytes(bytes)
            openFanoteFile(file).use { archive ->
                val range = assertNotNull(archive.storedRange("document.pdf"))
                assertContentEquals(pdf, bytes.copyOfRange(range[0].toInt(), (range[0] + range[1]).toInt()))
                assertContentEquals("Hallo".toByteArray(), archive.read("note.famd"))
                val sink = ByteArrayOutputStream()
                assertEquals(sha256Hex(pdf), archive.copyTo("document.pdf", sink))
                assertContentEquals(pdf, sink.toByteArray())
                assertEquals(openFanote(bytes).actualContentHash(), archive.actualContentHash())
            }
        } finally {
            file.delete()
        }
    }

    @Test
    fun aDamagedStoredEntryFailsItsCrcWhenStreamed() {
        val pdf = pdfBytes(100_000)
        val bytes = writeFanote(input(mapOf("document.pdf" to pdf, "note.famd" to "x".toByteArray(), "preview.pdf" to pdf))).bytes
        val archive = openFanote(bytes)
        val at = archive.storedRange("document.pdf")!![0].toInt() + 5000
        bytes[at] = (bytes[at].toInt() xor 0x55).toByte()
        val error = assertFailsWith<FanoteException> { openFanote(bytes).copyTo("document.pdf", ByteArrayOutputStream()) }
        assertEquals(FanoteErrorCode.CRC_MISMATCH, error.code)
    }

    @Test
    fun hostileVectorsAreRefusedWithTheSameCodesFromAFile() {
        val dir = File("../../fanotes/scripts/fixtures/fanote")
        val vectors = ch.fasrv.fanotes.json.parseJson(File(dir, "vectors.json").readText()) as ch.fasrv.fanotes.json.JsonValue.Obj
        val hostile = (vectors["invalid"] as ch.fasrv.fanotes.json.JsonValue.Arr).items.map { it as ch.fasrv.fanotes.json.JsonValue.Obj }
        assertTrue(hostile.size >= 20)
        for (vector in hostile) {
            val file = File(dir, vector.string("file")!!)
            val code = vector.string("error")!!
            val fromBytes = runCatching { openFanote(file.readBytes()).also { it.readAll() } }.exceptionOrNull() as? FanoteException
            val fromFile = runCatching { openFanoteFile(file).use { it.readAll() } }.exceptionOrNull() as? FanoteException
            assertEquals(code, fromBytes?.code?.code, file.name)
            assertEquals(code, fromFile?.code?.code, "${file.name} (file source)")
        }
    }

    /**
     * Measurement (printed, see the PR): open and read the small entries of a note with a 50 MB PDF from a file. Heap
     * growth stays far below the PDF size, because only the directory, the manifest and the small entries are read.
     */
    @Test
    fun aFiftyMegabytePdfNoteOpensWithoutHoldingThePdf() {
        val dir = Files.createTempDirectory("fanote-50mb").toFile()
        try {
            val pdfFile = File(dir, "doc.pdf")
            RandomAccessFile(pdfFile, "rw").use { raf ->
                val chunk = pdfBytes(1024 * 1024)
                repeat(50) { raf.write(chunk) }
            }
            val pdfSize = pdfFile.length()
            val famd = "Notiz\n".repeat(2000).toByteArray()
            val archiveFile = File(dir, "big.fanote")
            val writeStart = System.nanoTime()
            FileOutputStream(archiveFile).use { file ->
                val out = java.io.BufferedOutputStream(file, 256 * 1024)
                writeFanoteTo(
                    FanoteStreamInput(
                        "pdf", "Gross", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z", generator,
                        mapOf(
                            "document.pdf" to FanoteEntryData.Stream(pdfSize, { pdfFile.inputStream() }),
                            "preview.pdf" to FanoteEntryData.Stream(pdfSize, { pdfFile.inputStream() }),
                            "note.famd" to FanoteEntryData.Bytes(famd),
                        ),
                        FanotePreviewInput.Current,
                    ),
                    out,
                )
                out.flush()
            }
            val writeMs = (System.nanoTime() - writeStart) / 1_000_000
            val runtime = Runtime.getRuntime()
            System.gc()
            val before = runtime.totalMemory() - runtime.freeMemory()
            var peak = before
            val openStart = System.nanoTime()
            openFanoteFile(archiveFile).use { archive ->
                assertContentEquals(famd, archive.read("note.famd"))
                peak = maxOf(peak, runtime.totalMemory() - runtime.freeMemory())
                assertEquals(pdfSize, archive.sizeOf("document.pdf"))
                assertNotNull(archive.storedRange("document.pdf"))
            }
            val openMs = (System.nanoTime() - openStart) / 1_000_000
            val growth = peak - before
            // Streaming the PDF out (what the tablet does once to give the renderer a file) holds 64 KiB at a time.
            val copyStart = System.nanoTime()
            val extracted = File(dir, "out.pdf")
            openFanoteFile(archiveFile).use { archive -> FileOutputStream(extracted).use { archive.copyTo("document.pdf", it) } }
            val copyMs = (System.nanoTime() - copyStart) / 1_000_000
            assertEquals(pdfSize, extracted.length())
            println("FANOTE-MEASURE 50MB pdf note: archive=${archiveFile.length()} B, write=${writeMs} ms, open+small entries=${openMs} ms, heap growth=${growth / 1024} KiB, extract document.pdf=${copyMs} ms")
            assertTrue(growth < 16L * 1024 * 1024, "heap grew by $growth bytes")
        } finally {
            dir.deleteRecursively()
        }
    }
}
