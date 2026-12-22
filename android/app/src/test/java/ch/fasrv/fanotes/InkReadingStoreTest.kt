package ch.fasrv.fanotes

import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The readings of this device: a cache named by the ink, limited in size, that may vanish at any time. */
class InkReadingStoreTest {
    private val directory: File = Files.createTempDirectory("ink-readings").toFile()
    private fun key(at: Int) = at.toString().padStart(64, '0')

    @After fun clean() { directory.deleteRecursively() }

    @Test
    fun aReadingIsFoundByItsInkAlsoAfterARestart() {
        val store = InkReadingStore(directory)
        assertTrue(store.isEmpty)
        store.save(key(1), "0.2500\tHallo")
        assertEquals("0.2500\tHallo", InkReadingStore(directory).read(key(1)))
        assertNull(store.read(key(2)))
        assertThrows(IllegalArgumentException::class.java) { store.save("../outside", "x") }
    }

    @Test
    fun theOldestReadingsGoFirst() {
        val store = InkReadingStore(directory, maxEntries = 3)
        for (at in 1..4) store.save(key(at), "x")
        assertFalse(store.has(key(1)))
        assertEquals(3, directory.listFiles()!!.size)
        val small = InkReadingStore(File(directory, "small"), maxBytes = 25)
        for (at in 1..4) small.save(key(at), "0123456789")
        assertEquals(listOf(false, false, true, true), (1..4).map { small.has(key(it)) })
    }

    @Test
    fun onlyTheReadingsInUseStay() {
        val store = InkReadingStore(directory)
        for (at in 1..4) store.save(key(at), "x")
        store.keepOnly(setOf(key(2), key(9)))
        assertEquals(listOf(key(2)), directory.list()!!.toList())
        assertEquals(listOf(false, true, false), (1..3).map { store.has(key(it)) })
    }

    @Test
    fun aReadingThatCouldNotBeWrittenIsSaidToBe() {
        val blocked = File(directory, "file").apply { writeText("no folder") }
        val store = InkReadingStore(blocked)
        assertFalse(store.save(key(1), "x"))
        assertFalse(store.has(key(1)))
        assertTrue(InkReadingStore(directory).save(key(1), "x"))
    }

    @Test
    fun deletedReadingsAreJustMissing() {
        val store = InkReadingStore(directory)
        store.save(key(1), "0.2500\tHallo")
        directory.deleteRecursively()
        assertNull(store.read(key(1)))
        store.save(key(1), "0.2500\tHallo")
        assertEquals("0.2500\tHallo", store.read(key(1)))
    }
}
