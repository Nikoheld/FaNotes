package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class OneNoteListingTest {
    private fun listing(vararg entries: String) = "Path = x.onepkg\nType = zip\n\n----------\n" + entries.joinToString("\n\n")

    private fun entry(path: String, size: Long = 10, attributes: String = "A_ -rw-r--r--") = "Path = $path\nFolder = -\nSize = $size\nAttributes = $attributes"

    @Test
    fun anOrdinaryArchivePasses() {
        assertListingSafe(listing(entry("Notebook/Section.one", 5_000_000), entry("Notebook/Open Notebook.onetoc2")))
    }

    @Test
    fun aZipBombByUnpackedSizeOrEntryCountIsRefusedBeforeExtraction() {
        val huge = assertFailsWith<Exception> { assertListingSafe(listing(entry("a.one", 600L * 1024 * 1024), entry("b.one", 600L * 1024 * 1024))) }
        assertTrue(huge.message.orEmpty().contains("zu gross"), huge.message)
        val many = listing(*Array(ONE_NOTE_MAX_ENTRIES + 1) { entry("f$it.one") })
        assertFailsWith<Exception> { assertListingSafe(many) }
    }

    @Test
    fun symlinksAndEscapingPathsAreRefused() {
        assertFailsWith<Exception> { assertListingSafe(listing(entry("link.one", 3, "A_ lrwxrwxrwx"))) }
        assertFailsWith<Exception> { assertListingSafe(listing(entry("../evil.one"))) }
    }

    @Test
    fun onlyOldImportTempDataIsSwept() {
        val hour = 60L * 60 * 1000
        assertTrue(isStaleImportTemp("fanotes-onenote-123", 2 * hour))
        assertTrue(isStaleImportTemp("fanotes-tool-out-9.log", 2 * hour))
        assertTrue(!isStaleImportTemp("fanotes-onenote-123", hour / 2), "a running import is not touched")
        assertTrue(!isStaleImportTemp("incoming", 100 * hour))
    }

    @Test
    fun aListingOverTheTailSizeIsValidatedInFull() {
        // The unsafe entry comes first and the listing is far over 256 KiB: a tail-only read would never see it.
        val filler = Array(3000) { entry("Notebook/section-with-a-long-name-padding-padding-padding-$it.one") }
        val text = listing(entry("../evil.one"), *filler)
        val file = java.nio.file.Files.createTempFile("fanotes-listing-test-", ".log")
        try {
            java.nio.file.Files.write(file, text.toByteArray())
            assertTrue(java.nio.file.Files.size(file) > 256 * 1024)
            val read = readListing(file)
            assertTrue(read == text, "the whole listing is returned")
            assertFailsWith<Exception> { assertListingSafe(read) }
            val tooBig = assertFailsWith<Exception> { readListing(file, cap = 1024) }
            assertTrue(tooBig.message.orEmpty().contains("zu gross"), tooBig.message)
        } finally {
            java.nio.file.Files.deleteIfExists(file)
        }
    }
}
