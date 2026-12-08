package ch.fasrv.fanotes.vault

import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class NoteTrashIndexTest {
    @Test
    fun aDamagedIndexIsKeptWhenTheNextEntryIsTrashed() {
        val vault = DirectoryVault(Files.createTempDirectory("fanotes-trash-index"))
        run {
            val store = NoteStore(vault)
            val first = store.createMarkdown("", "Eins")
            store.trashEntry(first, "n-1", "2026-10-16T12:00:00.000Z")
            val damaged = "{\"items\": [{\"id\":\"n-1\",\"pa".encodeToByteArray()
            vault.write(TRASH_INDEX, damaged)
            val second = store.createMarkdown("", "Zwei")
            store.trashEntry(second, "n-2", "2026-10-16T12:05:00.000Z")
            assertEquals(listOf("n-2"), store.listTrash().map { it.id })
            assertTrue(damaged.contentEquals(vault.read(TRASH_INDEX_UNREADABLE)))
            assertTrue(vault.exists(".fanotes/trash/n-1"))
        }
    }
}
