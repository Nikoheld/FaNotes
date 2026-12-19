package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.vault.newMarkdownFanote
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** What worked with `.md` notes works with the same notes after their conversion: links, cards, shared folders, linked notes of a story. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ConvertedNotesEverywhereTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idle()
            if (runCatching(until).getOrDefault(false)) return
            Thread.sleep(10)
        }
        assertTrue("timed out waiting for $what", until())
    }

    private fun converted(path: String, text: String) {
        val file = java.io.File(graph.defaultRoot, path)
        file.parentFile?.mkdirs()
        file.writeBytes(newMarkdownFanote(path.substringAfterLast('/').removeSuffix(".fanote"), text.toByteArray(), generator, "2026-12-01T08:00:00.000Z"))
    }

    private fun started(): FaNotesViewModel {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        converted("Mathe/Algebra.fanote", "# Algebra\n\nx + 1\n")
        converted("Mathe/Aufgaben.fanote", "# Aufgaben\n\nSiehe [[Algebra]] und [[Mathe/Algebra.md]].\n\n## Lernfragen\n<details><summary>2 + 2?</summary>4</details>\n")
        return FaNotesViewModel(app).also { model -> settle("tree") { model.tree.value.isNotEmpty() } }
    }

    @Test
    fun aLinkOpensTheConvertedNoteAndTheNoteShowsItsBacklink() {
        val model = started()
        for (target in listOf("Algebra", "Algebra.md", "Mathe/Algebra.famd", "Algebra.fanote")) {
            model.openPath("Mathe/Aufgaben.fanote")
            settle("the note with the link") { model.open.value?.path == "Mathe/Aufgaben.fanote" }
            model.openWikiTarget(target)
            settle("[[$target]]") { model.open.value?.path == "Mathe/Algebra.fanote" }
        }
        settle("the backlink, read out of the archive") { model.backlinks.value.map { it.title } == listOf("Aufgaben") }
    }

    @Test
    fun theCardsOfAConvertedNoteAreInTheQueue() {
        val model = started()
        model.loadDeck()
        settle("cards") { model.deck.value.loaded }
        assertEquals(listOf("Mathe/Aufgaben.fanote"), model.deck.value.cards.map { it.path })
    }

    @Test
    fun aSharedFolderHoldsItsConvertedNotesAsText() {
        started()
        java.io.File(graph.defaultRoot, "Mathe/Alt.md").writeText("# Alt\n")
        java.io.File(graph.defaultRoot, "Mathe/Algebra.md").writeText("# ein alter Stand\n")
        val notes = shareNotesOf(graph.vault, graph.store, "Mathe", isFolder = true)
        assertEquals(listOf("Mathe/Algebra.md", "Mathe/Alt.md", "Mathe/Aufgaben.md"), notes.map { it.path })
        assertEquals("# Algebra\n\nx + 1\n", notes.first().content)
    }

    @Test
    fun theWritingModeListsAndReadsConvertedNotes() {
        started()
        val bridge = StoryBridge(graph.vault, onSaved = {}, onClose = {})
        val listed = JSONObject(bridge.listNotes()).getJSONArray("value")
        assertEquals(setOf("Mathe/Algebra.md" to "Algebra", "Mathe/Aufgaben.md" to "Aufgaben"),
            (0 until listed.length()).map { listed.getJSONObject(it).getString("path") to listed.getJSONObject(it).getString("name") }.filter { it.first.startsWith("Mathe/") }.toSet())
        assertEquals("# Algebra\n\nx + 1\n", JSONObject(bridge.readFile("Mathe/Algebra.md")).getString("value"))
    }
}
