package ch.fasrv.fanotes.desk

import java.io.ByteArrayOutputStream
import java.util.zip.Deflater
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Builds small synthetic PDFs: enough structure for the page tree, no content streams. */
internal object SyntheticPdf {
    /** Objects as "n 0 obj ... endobj" with a classic xref and trailer. [objects] maps number to body. */
    fun classic(objects: Map<Int, String>, root: Int = 1): ByteArray {
        val out = StringBuilder("%PDF-1.7\n%âãÏÓ\n")
        val offsets = sortedMapOf<Int, Int>()
        for ((number, body) in objects.toSortedMap()) {
            offsets[number] = out.length
            out.append("$number 0 obj\n$body\nendobj\n")
        }
        val xref = out.length
        val size = (objects.keys.maxOrNull() ?: 0) + 1
        out.append("xref\n0 $size\n0000000000 65535 f \n")
        for (number in 1 until size) out.append(String.format("%010d 00000 n \n", offsets[number] ?: 0))
        out.append("trailer\n<< /Size $size /Root $root 0 R >>\nstartxref\n$xref\n%%EOF\n")
        return out.toString().toByteArray(Charsets.ISO_8859_1)
    }

    /** Pages [packedObjects] into one compressed object stream (object [streamNumber]); the rest stay direct. */
    fun withObjectStream(direct: Map<Int, String>, packedObjects: Map<Int, String>, streamNumber: Int, root: Int = 1): ByteArray {
        val header = StringBuilder()
        val body = StringBuilder()
        for ((number, text) in packedObjects.toSortedMap()) {
            header.append("$number ${body.length} ")
            body.append(text).append('\n')
        }
        val raw = (header.toString() + body.toString()).toByteArray(Charsets.ISO_8859_1)
        val deflater = Deflater()
        deflater.setInput(raw)
        deflater.finish()
        val compressed = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        while (!deflater.finished()) compressed.write(buffer, 0, deflater.deflate(buffer))
        deflater.end()
        val data = compressed.toByteArray()
        val out = ByteArrayOutputStream()
        out.write("%PDF-1.7\n".toByteArray())
        for ((number, text) in direct.toSortedMap()) out.write("$number 0 obj\n$text\nendobj\n".toByteArray(Charsets.ISO_8859_1))
        out.write("$streamNumber 0 obj\n<< /Type /ObjStm /N ${packedObjects.size} /First ${header.length} /Filter /FlateDecode /Length ${data.size} >>\nstream\n".toByteArray(Charsets.ISO_8859_1))
        out.write(data)
        out.write("\nendstream\nendobj\n".toByteArray(Charsets.ISO_8859_1))
        out.write("99 0 obj\n<< /Type /XRef /Size 100 /Root $root 0 R >>\nstream\n\nendstream\nendobj\nstartxref\n0\n%%EOF\n".toByteArray(Charsets.ISO_8859_1))
        return out.toByteArray()
    }

    /** One A4 page per entry of [turns]; a null turn leaves /Rotate out. */
    fun pages(turns: List<Int?>, inherited: Int? = null): ByteArray {
        val objects = linkedMapOf(1 to "<< /Type /Catalog /Pages 2 0 R >>")
        val kids = turns.indices.joinToString(" ") { "${3 + it} 0 R" }
        objects[2] = "<< /Type /Pages /Kids [$kids] /Count ${turns.size}${inherited?.let { " /Rotate $it" } ?: ""} >>"
        turns.forEachIndexed { index, turn ->
            objects[3 + index] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]${turn?.let { " /Rotate $it" } ?: ""} >>"
        }
        return classic(objects)
    }
}

class PdfPageTurnsTest {
    @Test
    fun readsEveryPageTurnInOrder() {
        assertEquals(listOf(0, 90, 180, 270), pdfPageTurns(SyntheticPdf.pages(listOf(null, 90, 180, 270))))
    }

    @Test
    fun aTurnIsInheritedFromThePagesNodeAndNormalized() {
        assertEquals(listOf(90, 0, 270), pdfPageTurns(SyntheticPdf.pages(listOf(null, 0, -90), inherited = 90)))
        assertEquals(listOf(90), pdfPageTurns(SyntheticPdf.pages(listOf(450))))
    }

    @Test
    fun nestedPageTreesAndIndirectTurnsAreFollowed() {
        val pdf = SyntheticPdf.classic(
            mapOf(
                1 to "<< /Type /Catalog /Pages 2 0 R /PageLabels 9 0 R >>",
                2 to "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 3 >>",
                3 to "<< /Type /Pages /Kids [5 0 R 6 0 R] /Count 2 /Rotate 180 >>",
                4 to "<< /Type /Page /Parent 2 0 R /Rotate 7 0 R >>",
                5 to "<< /Type /Page /Parent 3 0 R >>",
                6 to "<< /Type /Page /Parent 3 0 R /Rotate 0 /Resources << /Font << /F1 8 0 R >> >> >>",
                7 to "270",
                8 to "<< /Type /Font >>",
                9 to "<< /Nums [0 << /S /D >>] >>",
            ),
        )
        assertEquals(listOf(180, 0, 270), pdfPageTurns(pdf))
    }

    @Test
    fun pagesInsideACompressedObjectStreamAreRead() {
        val pdf = SyntheticPdf.withObjectStream(
            direct = mapOf(1 to "<< /Type /Catalog /Pages 2 0 R >>"),
            packedObjects = mapOf(
                2 to "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
                3 to "<< /Type /Page /Parent 2 0 R /Rotate 90 >>",
                4 to "<< /Type /Page /Parent 2 0 R >>",
            ),
            streamNumber = 10,
        )
        assertEquals(listOf(90, 0), pdfPageTurns(pdf))
    }

    @Test
    fun aLaterIncrementalUpdateWins() {
        val first = String(SyntheticPdf.pages(listOf(null, null)), Charsets.ISO_8859_1)
        val update = "4 0 obj\n<< /Type /Page /Parent 2 0 R /Rotate 90 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"
        assertEquals(listOf(0, 90), pdfPageTurns((first + update).toByteArray(Charsets.ISO_8859_1)))
    }

    @Test
    fun damagedFilesGiveNull() {
        assertNull(pdfPageTurns(ByteArray(0)))
        assertNull(pdfPageTurns("not a pdf".toByteArray()))
        assertNull(pdfPageTurns(SyntheticPdf.classic(mapOf(1 to "<< /Type /Catalog /Pages 2 0 R >>"))))
        // A cycle in the page tree must end.
        assertNull(pdfPageTurns(SyntheticPdf.classic(mapOf(1 to "<< /Type /Catalog /Pages 2 0 R >>", 2 to "<< /Type /Pages /Kids [2 0 R] >>"))))
    }

    @Test
    fun ownTurnOnlyWhenAPageIsTurned() {
        assertFalse(pdfHasOwnTurn(listOf(0, 0)))
        assertFalse(pdfHasOwnTurn(null))
        assertTrue(pdfHasOwnTurn(listOf(0, 270)))
    }
}
