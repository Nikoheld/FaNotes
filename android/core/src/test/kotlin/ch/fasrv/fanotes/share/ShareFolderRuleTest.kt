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
    fun anIdentityThatIsNotOneNotesAloneCountsAtItsOwnPlaceOnly() {
        for (name in listOf("a", "b", "c", "x", "y")) created["$name.fanote"] = "t"
        val batch = remembered("a.fanote", "b.fanote", "c.fanote")
        assertEquals(ShareFolderStep.SEND, judge(batch, "a.fanote", "b.fanote", "c.fanote").step)
        assertEquals(ShareFolderStep.ASK, judge(batch, "x.fanote", "y.fanote").step)
        created["d.fanote"] = "d"
        created["e.fanote"] = "e"
        val two = remembered("d.fanote", "e.fanote")
        created["u/d.fanote"] = "d"
        created["v/d.fanote"] = "d"
        created["u/e.fanote"] = "e"
        assertEquals(ShareFolderStep.SEND, judge(two, "u/d.fanote", "u/e.fanote").step)
        assertEquals(ShareFolderStep.ASK, judge(two, "u/d.fanote", "v/d.fanote").step)
    }

    /** One note with one of the dates, and nothing else of the folder: a date alone does not tell whose it is. */
    @Test
    fun aSingleDateAtAnotherPlaceDoesNotTellAFolderOfOneOrTwoNotes() {
        for (names in listOf(listOf("a"), listOf("a", "b"))) {
            for (name in names) created["$name.fanote"] = name
            val known = remembered(*names.map { "$it.fanote" }.toTypedArray())
            val page = names.map { note("$it.fanote") }
            created["Privat.fanote"] = "a"
            val private = note("Privat.fanote", "PRIVATE")
            assertEquals(ShareFolderStep.ASK, answer(known, page, private).step)
            assertEquals(ShareFolderStep.ASK, answer(known, page, private, after = 61 * minute).step)
        }
        // Beside one that stayed where it was, the other one may have moved.
        val known = remembered("a.fanote", "b.fanote")
        created["u/b.fanote"] = "b"
        assertEquals(ShareFolderStep.SEND, judge(known, "a.fanote", "u/b.fanote").step)
    }

    private fun note(path: String, text: String = "Text $path") = ShareNote(path = "Bio/$path", title = path, content = "# $path\n$text")

    private fun answer(known: ShareFolderMemory, page: List<ShareNote>?, vararg sent: ShareNote, after: Long = 0): ShareFolderVerdict {
        val paths = sent.map { it.path.removePrefix("Bio/") }
        return judgeShareFolder(known, paths, { created[it] }, start + after).answered(paths.zip(sent), page, start + after)
    }

    @Test
    fun belowHalfOnlyAFolderWithNothingNewGoesOutAndTheMemoryStays() {
        for (name in listOf("a", "b", "c")) created["$name.fanote"] = name
        val known = remembered("a.fanote", "b.fanote", "c.fanote")
        val edited = note("a.fanote", "edited")
        val first = answer(known, null, edited)
        assertEquals(ShareFolderStep.WAIT, first.step)
        val later = answer(first.memory, null, edited, after = minute)
        assertEquals(ShareFolderStep.SEND, later.step)
        assertEquals(known.held, later.memory.held)
        created["p.fanote"] = "p"
        assertEquals(ShareFolderStep.ASK, answer(later.memory, null, edited, note("p.fanote"), after = 61 * minute).step)
        // The page it left behind holds that one note, which is not most of the folder.
        assertEquals(ShareFolderStep.ASK, answer(later.memory, listOf(edited), edited, note("p.fanote"), after = 61 * minute).step)
    }

    @Test
    fun belowHalfARememberedArchiveCountsOnlyAtItsOwnPlace() {
        val names = listOf("a", "b", "c", "d", "e")
        for (name in names) created["$name.fanote"] = name
        val known = remembered(*names.map { "$it.fanote" }.toTypedArray())
        val page = names.map { note("$it.fanote") }
        // Another folder, with one private note that happens to carry one of the dates.
        created["Tagebuch.fanote"] = "a"
        val private = note("Tagebuch.fanote", "PRIVATE")
        assertEquals(ShareFolderStep.ASK, answer(known, page, private).step)
        assertEquals(ShareFolderStep.ASK, answer(known, page, private, after = 61 * minute).step)
        // The one that stayed where it was goes on, edited or not.
        val since = answer(known, page, note("a.fanote", "edited")).memory
        assertEquals(ShareFolderStep.SEND, answer(since, page, note("a.fanote", "edited"), after = minute).step)
    }

    @Test
    fun belowHalfALooseNoteCountsAsNothingNewOnlyAsThePageShowsIt() {
        val known = remembered("a.md", "b.md")
        val page = listOf(note("a.md"), note("b.md"))
        val since = answer(known, page, note("a.md")).memory
        assertEquals(ShareFolderStep.SEND, answer(since, page, note("a.md"), after = minute).step)
        assertEquals(ShareFolderStep.ASK, answer(since, page, note("a.md", "edited"), after = minute).step)
        assertEquals(ShareFolderStep.ASK, answer(since, null, note("a.md"), after = minute).step)
    }

    @Test
    fun theFirstLineSaysWhichNoteItIs() {
        fun line(content: String) = shareFirstLine(ShareNote(path = "a.md", title = "a", content = content))
        assertEquals("Tagebuch", line("\n## Tagebuch\nText\n"))
        assertEquals("Milch holen", line("---\ntags: x\n---\n![Bild](b.png)\n- [ ] **Milch** holen\n"))
        assertEquals("siehe hier", line("***\n> siehe [hier](https://example.org)"))
        assertEquals("x".repeat(80) + "…", line("x".repeat(200)))
        assertEquals(null, line("<!-- fanotes-ink:a -->\n\n---\n"))
    }

    /** A pack that finds its note gone keeps the edits in a copy with the note's date, also in another folder of the name. */
    @Test
    fun aConflictCopyNeverCountsForTheNoteItIsACopyOf() {
        for (name in listOf("a", "b", "c")) created["$name.fanote"] = name
        val copies = listOf("a", "b", "c").associateWith { "$it (Konflikt Tablet 2026-12-22 06-24).fanote" }
        for ((name, copy) in copies) created[copy] = name
        created["q.fanote"] = "q"
        val two = remembered("a.fanote", "b.fanote")
        assertEquals(ShareFolderStep.ASK, judge(two, copies.getValue("a"), copies.getValue("b"), "q.fanote").step)
        val three = remembered("a.fanote", "b.fanote", "c.fanote")
        assertEquals(ShareFolderStep.ASK, judge(three, "a.fanote", copies.getValue("b"), copies.getValue("c"), "q.fanote").step)
        // Beside enough that stayed it changes nothing, and a copy that was shared counts where it was.
        assertEquals(ShareFolderStep.SEND, judge(two, "a.fanote", "b.fanote", copies.getValue("a")).step)
        val kept = remembered("a.fanote", copies.getValue("a"))
        assertEquals(ShareFolderStep.SEND, judge(kept, "a.fanote", copies.getValue("a")).step)
    }

    /** The mark of an archive the app wrote back comes after a line break (`folderIdentity`). */
    @Test
    fun aWrittenBackArchiveIsNotTheRememberedOneAndItsTextProvesNothing() {
        created["a.fanote"] = "a"
        val known = remembered("a.fanote")
        val page = listOf(note("a.fanote"))
        created["a.fanote"] = "a\n0123456789abcdef"
        created["q.fanote"] = "q"
        val private = note("q.fanote", "PRIVATE")
        assertEquals(ShareFolderStep.ASK, answer(known, page, note("a.fanote"), private).step)
        assertEquals(ShareFolderStep.ASK, answer(known, page, note("a.fanote"), private, after = 61 * minute).step)
        // At its own place and nothing new beside it: that may go on, as for any remembered one.
        val since = answer(known, page, note("a.fanote")).memory
        assertEquals(ShareFolderStep.SEND, answer(since, page, note("a.fanote"), after = minute).step)
        // Once remembered as what it is, it counts like any other, also where it was moved.
        val renewed = remembered("a.fanote")
        created["u/a.fanote"] = created.getValue("a.fanote")
        created["u/b.fanote"] = "b"
        val two = remembered("a.fanote", "b.fanote".also { created[it] = "b" })
        assertEquals(ShareFolderStep.SEND, judge(renewed, "a.fanote").step)
        assertEquals(ShareFolderStep.SEND, judge(two, "u/a.fanote", "u/b.fanote").step)
    }

    @Test
    fun onlyWhatIsThereAsItIsRememberedIsTakenAlong() {
        created["a.fanote"] = "a"
        created["b.fanote"] = "b"
        val known = remembered("a.fanote", "b.fanote", "c.md")
        // Other notes at the places of the shared ones: deleting or renaming them leaves the memory.
        val other = mapOf("Bio/a.fanote" to "x", "Bio/b.fanote" to "y\nfedcba9876543210")
        assertEquals(known.held, known.follow("Bio", mapOf("Bio/a.fanote" to null, "Bio/b.fanote" to "Bio/z.fanote"), other::get).held)
        // One the app wrote back is renamed like the note it is; deleting it or moving it out empties nothing.
        val back = mapOf("Bio/b.fanote" to "b\nfedcba9876543210")
        assertEquals(known.held, known.follow("Bio", mapOf("Bio/b.fanote" to null), back::get).held)
        assertEquals(known.held, known.follow("Bio", mapOf("Bio/b.fanote" to "Anderswo/b.fanote"), back::get).held)
        created["z.fanote"] = "b"
        val renamed = known.follow("Bio", mapOf("Bio/b.fanote" to "Bio/z.fanote"), back::get)
        assertEquals(remembered("a.fanote", "z.fanote", "c.md").held.toSet(), renamed.held.toSet())
        val own = mapOf("Bio/a.fanote" to "a", "Bio/b.fanote" to "b")
        val followed = known.follow("Bio", mapOf("Bio/a.fanote" to null, "Bio/b.fanote" to "Bio/z.fanote", "Bio/c.md" to null), own::get)
        assertEquals(remembered("z.fanote").held, followed.held)
    }

    @Test
    fun aConversionIsTakenAlongOnlyInTheSharedFolder() {
        fun stands(memory: ShareFolderMemory, vararg notes: String) = memory.standsAtItsPlaces(notes.toList(), { created[it] }, "a.md")
        val two = remembered("a.md", "b.md")
        created["a.fanote"] = "a"
        assertEquals(false, stands(two, "a.fanote", "q.md"))
        assertEquals(true, stands(two, "a.fanote", "b.md"))
        assertEquals(true, stands(remembered("a.md"), "a.fanote"))
        created["b.fanote"] = "b"
        assertEquals(true, stands(remembered("a.md", "b.fanote"), "a.fanote", "b.fanote"))
        created["b.fanote"] = "x"
        assertEquals(true, stands(remembered("a.md", "b.md", "c.md"), "a.fanote", "b.md", "q.md"))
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
