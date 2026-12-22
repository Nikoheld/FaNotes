package ch.fasrv.fanotes.share

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

/** The desktop's rule for a shared folder (`judgeFolder`). */
class ShareFolderRuleTest {
    private val created = HashMap<String, String>()
    private val start = 1_000_000_000L
    private val minute = 60_000L

    private fun judge(known: ShareFolderMemory, vararg notes: String, after: Long = 0) =
        judgeShareFolder(known, notes.toList(), { created[it] }, start + after)

    private fun remembered(vararg notes: String) = judge(ShareFolderMemory(), *notes).memory

    @Test
    fun archivesAreKnownByIdentityWhereverTheyAre() {
        created["a.fanote"] = "a"
        created["b.fanote"] = "b"
        val known = remembered("a.fanote", "b.fanote", "c.md")
        created["Alt/a.fanote"] = "a"
        created["Alt/b.fanote"] = "b"
        assertEquals(ShareFolderStep.SEND, judge(known, "Alt/a.fanote", "Alt/b.fanote", "c.md").step)
        // Other notes under the old names are not them.
        created["a.fanote"] = "x"
        created["b.fanote"] = "y"
        assertEquals(ShareFolderStep.ASK, judge(known, "a.fanote", "b.fanote", "c.md").step)
    }

    @Test
    fun halfIsEnoughOnlyWithAnArchiveAmongThem() {
        assertEquals(ShareFolderStep.ASK, judge(remembered("a.md", "b.md"), "a.md", "x.md").step)
        created["a.fanote"] = "a"
        val known = remembered("a.fanote", "b.md")
        val first = judge(known, "a.fanote", "x.md")
        assertEquals(ShareFolderStep.WAIT, first.step)
        assertEquals(ShareFolderStep.SEND, judge(first.memory, "a.fanote", "x.md", after = minute).step)
    }

    @Test
    fun whatWentAwayCountsForAnHourSoNothingTakesAFolderOverStepByStep() {
        val known = remembered("a.md", "b.md", "c.md")
        val first = judge(known, "a.md", "b.md", "x.md")
        assertEquals(ShareFolderStep.WAIT, first.step)
        assertEquals(known.held, first.memory.held)
        val later = judge(first.memory, "a.md", "b.md", "x.md", after = minute)
        assertEquals(ShareFolderStep.SEND, later.step)
        assertEquals(known.held, later.memory.held)
        assertEquals(ShareFolderStep.ASK, judge(later.memory, "a.md", "x.md", "y.md", after = 2 * minute).step)
        val forgotten = judge(later.memory, "a.md", "b.md", "x.md", after = 61 * minute)
        assertEquals(ShareFolderStep.SEND, forgotten.step)
        assertNotEquals(known.held, forgotten.memory.held)
    }

    @Test
    fun ownRenamesDeletionsAndConversionsAreFollowed() {
        val known = remembered("a.md", "b.md", "c.md")
        val moved = known.follow("Bio", mapOf("Bio/a.md" to "Bio/Neu/z.md", "Bio/b.md" to null))
        assertEquals(2, moved.held.size)
        assertEquals(ShareFolderStep.SEND, judge(moved, "Neu/z.md", "c.md").step)
        created["c.fanote"] = "c1"
        val converted = moved.converted("Bio", "Bio/c.md", "Bio/c.fanote", "c1")
        assertEquals(remembered("Neu/z.md", "c.fanote").held.toSet(), converted.held.toSet())
    }

    @Test
    fun theNotesOfAFolderAreListedAsTheDesktopListsThem() {
        val entries = listOf("a.md", "a.famd", "Seite.famd", ".x/b.md", "Roman.story/story.json", "bild.png", "u/c.pdf").map { it to false }
        assertEquals(listOf("a.md", "Seite.famd", "Roman.story", "u/c.pdf"), shareFolderNotes(entries))
    }
}
