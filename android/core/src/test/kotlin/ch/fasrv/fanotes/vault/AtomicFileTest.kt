package ch.fasrv.fanotes.vault

import java.io.File
import java.io.IOException
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class AtomicFileTest {
    private fun dir(): File = Files.createTempDirectory("atomic-file").toFile()

    @Test
    fun createsMissingParentsAndWritesBytes() {
        val root = dir()
        val file = File(root, "a/b/state.json")
        writeFileAtomically(file, "hello".toByteArray())
        assertEquals("hello", file.readText())
        assertEquals(listOf("state.json"), file.parentFile.list()!!.toList())
        root.deleteRecursively()
    }

    @Test
    fun replacesExistingContentWhole() {
        val root = dir()
        val file = File(root, "x.json").apply { writeText("a long previous version of the content") }
        writeFileAtomically(file, "short".toByteArray())
        assertEquals("short", file.readText())
        root.deleteRecursively()
    }

    /** A crash or an exception mid-write used to leave the target truncated (writeText truncates first). */
    @Test
    fun failureMidWriteKeepsPreviousContentAndLeavesNoTempFile() {
        val root = dir()
        val file = File(root, "glyphs.json").apply { writeText("previous") }
        assertFailsWith<IOException> {
            writeFileAtomically(file) { out ->
                out.write("partial".toByteArray())
                throw IOException("disk full")
            }
        }
        assertContentEquals("previous".toByteArray(), file.readBytes())
        assertEquals(listOf("glyphs.json"), root.list()!!.toList())
        root.deleteRecursively()
    }

    @Test
    fun unicodeAndLargePayloadsSurvive() {
        val root = dir()
        val file = File(root, "u.json")
        val text = "Ärger ✏ " + "x".repeat(2_000_000)
        writeFileAtomically(file, text.toByteArray())
        assertTrue(file.readText() == text)
        root.deleteRecursively()
    }
}
