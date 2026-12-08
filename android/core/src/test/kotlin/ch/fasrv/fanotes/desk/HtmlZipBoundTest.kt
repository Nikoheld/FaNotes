package ch.fasrv.fanotes.desk

import java.io.ByteArrayOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.test.Test
import kotlin.test.assertEquals

class HtmlZipBoundTest {
    private fun zip(vararg entries: Pair<String, ByteArray>): ByteArray {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zip ->
            for ((name, bytes) in entries) {
                zip.putNextEntry(ZipEntry(name))
                zip.write(bytes)
                zip.closeEntry()
            }
        }
        return out.toByteArray()
    }

    @Test
    fun anEntryThatInflatesPastTheCapIsSkippedAndTheRestStillImports() {
        val huge = ByteArray(HTML_ZIP_ENTRY_MAX_BYTES + 1) { 'a'.code.toByte() }
        val pages = htmlPages(zip("big.html" to huge, "ok.html" to "<html><title>Seite A</title></html>".toByteArray()))
        assertEquals(listOf("Seite A"), pages.map { it.title })
    }
}
