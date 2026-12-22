package ch.fasrv.fanotes.share

import ch.fasrv.fanotes.json.stringify
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What the server's page proves: exactly what would be sent now, and nothing less. */
class SharePageProofTest {
    private fun note(
        content: String = "# Plan\nsame words\n",
        path: String = "S/Plan.md",
        points: List<Pair<Double, Double>> = emptyList(),
        box: String? = null,
        color: String = "#111111",
    ) = ShareNote(
        path = path,
        title = "Plan",
        content = content,
        ink = if (points.isEmpty()) null else ShareInk(900, 1273, listOf(ShareInkStroke(color, 2.0, 1.0, points))),
        textFields = listOfNotNull(box?.let { ShareTextField(1, 0.5, 0.5, 0.3, 16, it) }),
    )

    private fun page(vararg notes: ShareNote): List<ShareNote> {
        val body = """{"id":"x","mode":"live","notes":[${notes.joinToString(",") { shareNoteJson(it).let { json -> json.stringify() } }}]}"""
        return assertNotNull(parseSharePage(body))
    }

    private val line = listOf(0.1 to 0.2, 0.3333 to 0.4)

    @Test
    fun thePageShowsTheNoteItWasMadeFrom() {
        for (mine in listOf(note(), note(points = line), note(box = "a box"), note(content = "", points = line))) {
            assertTrue(pageShows(page(mine), mine), mine.toString())
        }
    }

    @Test
    fun anyOtherTextBoxOrStrokeIsAnotherNote() {
        val shown = page(note(points = line, box = "my box"))
        assertFalse(pageShows(shown, note(content = "# Plan\nsame words!\n", points = line, box = "my box")))
        assertFalse(pageShows(shown, note(points = line, box = "other box")))
        assertFalse(pageShows(shown, note(points = line)))
        assertFalse(pageShows(shown, note(points = listOf(0.1 to 0.2, 0.3334 to 0.4), box = "my box")))
        assertFalse(pageShows(shown, note(points = line, box = "my box", color = "#222222")))
        assertFalse(pageShows(shown, note(box = "my box")))
    }

    @Test
    fun aBlankOrTitleOnlyPageProvesNothing() {
        for (empty in listOf(note(content = ""), note(content = "# Plan\n"), note(content = "Plan\n"))) {
            assertNull(shownPrint(empty))
            assertFalse(pageShows(page(empty), empty))
        }
    }

    @Test
    fun whatIsNoPageIsNoProof() {
        for (body in listOf("", "{}", "[]", "nonsense", """{"notes":[{"path":"a"}]}""", """{"stopped":true,"notes":[]}""")) {
            val shown = parseSharePage(body)
            assertTrue(shown == null || !pageShows(shown, note()), body)
        }
    }

    @Test
    fun aFolderPageNeedsMoreThanHalfOfItsNotesAtTheirPlace() {
        val notes = (1..4).map { note(content = "# $it\nwords $it\n", path = "B/$it.md") }
        val shown = page(*notes.toTypedArray())
        fun prints(vararg of: ShareNote) = of.mapNotNull { shownPrint(it, placed = true) }.toSet()
        assertTrue(pageShowsFolder(shown, prints(notes[0], notes[1], notes[2])))
        assertFalse(pageShowsFolder(shown, prints(notes[0], notes[1])))
        assertFalse(pageShowsFolder(shown, prints(*notes.map { it.copy(path = "B/neu/${it.path.substringAfter('/')}") }.toTypedArray())))
        // The same note under the other ending is the same place.
        assertEquals(shownPrint(notes[0], placed = true), shownPrint(notes[0].copy(path = "B/1.fanote"), placed = true))
        assertFalse(pageShowsFolder(page(note(content = "# leer\n")), emptySet()))
    }

    @Test
    fun aFolderStaysWhileMoreThanHalfOfWhatItHeldIsThere() {
        val holds = listOf(ShareHeld("@a"), ShareHeld("#b"), ShareHeld("~blank"), ShareHeld("@c"))
        assertTrue(stillHolds(holds, setOf("@a", "@c")))
        assertTrue(stillHolds(holds, setOf("@a")) { it == "#b" })
        assertFalse(stillHolds(holds, setOf("@a", "~blank")))
        // Blank notes only: every one of the very files.
        assertTrue(stillHolds(listOf(ShareHeld("~a"), ShareHeld("~b")), setOf("~a", "~b", "#new")))
        assertFalse(stillHolds(listOf(ShareHeld("~a"), ShareHeld("~b")), setOf("~a", "#new")))
        assertFalse(stillHolds(emptyList(), setOf("@a")))
    }
}
