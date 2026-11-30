package ch.fasrv.fanotes.vault

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertSame

class TreeSortTest {
    private fun note(name: String, at: Long) = VaultNode(name, name, NoteKind.MARKDOWN, at)

    private val tree = listOf(
        VaultNode("Alt", "Alt", NoteKind.FOLDER, 1, listOf(note("a.md", 10))),
        VaultNode("Neu", "Neu", NoteKind.FOLDER, 1, listOf(note("b.md", 30), note("c.md", 20))),
        note("Anker.md", 5),
        note("Zeta.md", 50),
    )

    @Test
    fun nameModeKeepsTheLoadedOrder() {
        assertSame(tree, sortVaultTree(tree, "name"))
        assertEquals("name", treeSortMode(null))
        assertEquals("name", treeSortMode("anything"))
        assertEquals(TREE_SORT_MODIFIED, treeSortMode("modified"))
    }

    @Test
    fun modifiedModeSortsNewestFirstAtEveryLevelKeepingFoldersFirst() {
        val sorted = sortVaultTree(tree, TREE_SORT_MODIFIED)
        assertEquals(listOf("Neu", "Alt", "Zeta.md", "Anker.md"), sorted.map { it.name })
        assertEquals(listOf("b.md", "c.md"), sorted[0].children.map { it.name })
    }

    @Test
    fun emptyFolderUsesItsOwnTimeAndTiesFallBackToTheName() {
        val nodes = listOf(
            VaultNode("Leer", "Leer", NoteKind.FOLDER, 7),
            VaultNode("Voll", "Voll", NoteKind.FOLDER, 1, listOf(note("x.md", 7))),
            note("b.md", 3),
            note("a.md", 3),
        )
        assertEquals(7L, nodeRecency(nodes[0]))
        assertEquals(listOf("Leer", "Voll", "a.md", "b.md"), sortVaultTree(nodes, TREE_SORT_MODIFIED).map { it.name })
    }
}
