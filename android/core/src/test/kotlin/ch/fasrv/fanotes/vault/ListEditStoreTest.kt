package ch.fasrv.fanotes.vault

import org.junit.jupiter.api.io.TempDir
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class ListEditStoreTest {
    @TempDir lateinit var dir: File

    @Test
    fun anEditIsKeptForItsVaultAndListUntilItIsDone() {
        val store = ListEditStore(File(dir, "list-edits"))
        assertEquals(0, store.waiting("a", "Kalender.md").size)
        val first = store.keep("a", "Kalender.md", "alt \"1\"\n", "neu ä\n")
        store.keep("a", "Hausaufgaben.md", null, "Liste\n")
        // A new object, as after the app was ended.
        val later = ListEditStore(File(dir, "list-edits"))
        val edit = later.waiting("a", "Kalender.md").single()
        assertEquals("alt \"1\"\n" to "neu ä\n", edit.base to edit.text)
        assertNull(later.waiting("a", "Hausaufgaben.md").single().base)
        assertEquals(0, later.waiting("b", "Kalender.md").size, "another folder's list")
        later.done(first)
        assertEquals(0, later.waiting("a", "Kalender.md").size)
        assertEquals(1, later.waiting("a", "Hausaufgaben.md").size)
    }

    @Test
    fun aDamagedFileIsLeftAndHidesNoOther() {
        val store = ListEditStore(dir)
        val damaged = store.keep("a", "Kalender.md", null, "eins").apply { writeText("{") }
        store.keep("a", "Kalender.md", null, "zwei")
        assertEquals(listOf("zwei"), store.waiting("a", "Kalender.md").map { it.text })
        assertEquals("{", damaged.readText())
    }
}
