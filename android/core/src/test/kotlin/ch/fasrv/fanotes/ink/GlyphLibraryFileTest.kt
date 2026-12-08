package ch.fasrv.fanotes.ink

import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class GlyphLibraryFileTest {
    private fun dir(): File = Files.createTempDirectory("glyph-lib").toFile()

    @Test
    fun missingOrBlankFileIsAnEmptyLibraryWithoutAsideCopy() {
        val root = dir()
        val file = File(root, "glyph-samples.json")
        assertEquals(GlyphLibraryLoad(emptyList()), loadGlyphLibraryFile(file))
        file.writeText("  ")
        assertNull(loadGlyphLibraryFile(file).keptAside)
        assertTrue(file.exists())
        root.deleteRecursively()
    }

    @Test
    fun truncatedFileIsMovedAsideNotTreatedAsEmptyInPlace() {
        val root = dir()
        val file = File(root, "glyph-samples.json")
        file.writeText("{\"samples\":[{\"id\":\"a\",\"label\":")
        val load = loadGlyphLibraryFile(file, now = 42)
        assertTrue(load.samples.isEmpty())
        val aside = assertNotNull(load.keptAside)
        assertEquals("{\"samples\":[{\"id\":\"a\",\"label\":", aside.readText())
        assertFalse(file.exists())
        root.deleteRecursively()
    }

    @Test
    fun wrongShapeIsMovedAside() {
        val root = dir()
        val file = File(root, "glyph-samples.json")
        file.writeText("[1,2,3]")
        assertNotNull(loadGlyphLibraryFile(file).keptAside)
        assertFalse(file.exists())
        root.deleteRecursively()
    }

    @Test
    fun goodLibraryLoadsUntouched() {
        val root = dir()
        val file = File(root, "glyph-samples.json")
        file.writeText("{\"samples\":[]}")
        val load = loadGlyphLibraryFile(file)
        assertNull(load.keptAside)
        assertTrue(file.exists())
        assertEquals(listOf("glyph-samples.json"), root.list()!!.toList())
        root.deleteRecursively()
    }

    @Test
    fun entriesThatDoNotDecodeAreKeptInACopyAndTheGoodOnesUsed() {
        val root = dir()
        val file = File(root, "glyph-samples.json")
        file.writeText("{\"samples\":[{\"broken\":true}]}")
        val load = loadGlyphLibraryFile(file)
        assertTrue(load.samples.isEmpty())
        assertNotNull(load.keptAside)
        assertTrue(file.exists())
        root.deleteRecursively()
    }
}
