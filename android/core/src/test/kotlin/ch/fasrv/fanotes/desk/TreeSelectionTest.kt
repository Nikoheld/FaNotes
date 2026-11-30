package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class TreeSelectionTest {
    @Test
    fun toggleAddsAndRemoves() {
        val one = toggleTreeSelection(emptySet(), "a.md")
        assertEquals(setOf("a.md"), one)
        assertEquals(emptySet(), toggleTreeSelection(one, "a.md"))
    }

    @Test
    fun rangeCoversRowsBetweenAnchorAndTargetEitherWay() {
        val visible = listOf("a", "b", "c", "d", "e")
        assertEquals(setOf("b", "c", "d"), rangeTreeSelection(visible, emptySet(), "b", "d"))
        assertEquals(setOf("b", "c", "d"), rangeTreeSelection(visible, emptySet(), "d", "b"))
        assertEquals(setOf("x", "c"), rangeTreeSelection(visible, setOf("x"), null, "c"))
        assertEquals(setOf("x"), rangeTreeSelection(visible, setOf("x"), "a", "missing"))
    }

    @Test
    fun pruneDropsGonePaths() {
        assertEquals(setOf("a"), pruneTreeSelection(setOf("a", "b"), setOf("a", "c")))
    }

    @Test
    fun rootsSkipEntriesInsideSelectedFolders() {
        val roots = treeSelectionRoots(setOf("Maths/a.md", "Maths", "Bio/b.md", "Mathsy"))
        assertEquals(listOf("Bio/b.md", "Maths", "Mathsy"), roots)
    }

    @Test
    fun targetsExcludeSelectedFoldersAndTheirChildren() {
        val folders = listOf("Maths", "Maths/Sub", "Bio", "Art")
        val targets = bulkMoveTargets(folders, listOf("Maths", "Bio/b.md"))
        assertEquals(listOf("Bio", "Art"), targets)
    }

    @Test
    fun targetIsHiddenWhenItIsTheParentOfEverything() {
        assertEquals(listOf("Art"), bulkMoveTargets(listOf("Bio", "Art"), listOf("Bio/a.md", "Bio/b.md")))
    }

    @Test
    fun moveNeededOnlyWhenParentDiffers() {
        assertFalse(bulkMoveNeeded("Bio/a.md", "Bio"))
        assertTrue(bulkMoveNeeded("Bio/a.md", ""))
        assertFalse(bulkMoveNeeded("a.md", ""))
    }

    @Test
    fun labelsCountEntries() {
        assertEquals("1 ausgewählt", treeSelectionCount(1, "de"))
        assertEquals("3 selected", treeSelectionCount(3, "en"))
        assertEquals("3 ausgewählt", treeSelectionCount(3, "de"))
        assertEquals("1 Eintrag verschoben.", bulkMoveNotice(1, "de"))
    }
}
