package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.noteHistoryStamps
import ch.fasrv.fanotes.vault.recordNoteHistoryBytes
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Another note has the name of a gone one: that one's versions are a group of their own and open as a new note only. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class OtherNoteVersionsTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private lateinit var model: FaNotesViewModel
    private val gone = "2026-01-02T08:00:00.000Z"
    private val here = "2026-11-02T08:00:00.000Z"
    private val file get() = File(graph.defaultRoot, "A.fanote")

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(20))
            if (until()) return
            Thread.sleep(5)
        }
        assertTrue("timed out waiting for $what", until())
    }

    private fun version(at: String, id: String, text: String, created: String) =
        recordNoteHistoryBytes(graph.vault, "A.md", text.toByteArray(), at, id, noteCreated = created, must = true)

    private fun start() {
        graph.defaultRoot.mkdirs()
        file.writeBytes(newMarkdownFanote("A", "# A\n\nThe note here\n".toByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), here))
        version("2026-01-03T08:00:00.000Z", "a1", "# A\n\nGone, week\n", gone)
        version("2026-01-03T20:00:00.000Z", "a2", "# A\n\nGone, last\n", gone)
        version("2026-11-03T08:00:00.000Z", "b1", "# A\n\nHere, week\n", here)
        version("2026-11-03T20:00:00.000Z", "b2", "# A\n\nHere, half a day\n", here)
        version("2026-11-04T20:00:00.000Z", "b3", "# A\n\nHere, last\n", here)
        graph.writeDesk(graph.readDesk() + mapOf("last-open" to "A.fanote", "fanote-format" to "on"))
        model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
        settle("the start") { model.open.value?.path == "A.fanote" && model.startupFinished && model.openJob?.isCompleted != false }
    }

    private fun shown() = model.noteHistory.value.map { it.id.takeLast(2) } to model.otherNoteHistory.value.map { it.id.takeLast(2) }

    @Test
    fun theVersionsOfAGoneNoteAreAGroupOfTheirOwnAndOpenAsANewNote() {
        start()
        model.refreshNoteHistory()
        settle("the history") { !model.historyBusy.value && model.otherNoteHistory.value.isNotEmpty() }
        assertEquals(listOf("b3", "b1") to listOf("a2", "a1"), shown())
        val before = file.readBytes()

        model.openVersionAsNote(model.otherNoteHistory.value.first().id)
        settle("the new note") { model.open.value?.path != "A.fanote" && model.openJob?.isCompleted != false }
        assertTrue(model.markdown.value, "Gone, last" in model.markdown.value)
        val created = model.open.value!!.created
        assertTrue(created != null && created != gone && created != here)
        assertArrayEquals(before, file.readBytes())
        assertEquals(4, noteHistoryStamps(graph.vault, "A.md").size)
    }

    @Test
    fun nothingGoesWhileTheNoteIsNotThere() {
        start()
        // As at the start: the list was not looked at since the versions came.
        val all = noteHistoryStamps(graph.vault, "A.md").size
        assertNotEquals(0, all)
        assertTrue(file.delete())
        model.refreshNoteHistory()
        settle("the history") { !model.historyBusy.value && model.noteHistory.value.isNotEmpty() }
        assertEquals(all, noteHistoryStamps(graph.vault, "A.md").size)
        assertEquals(all, model.noteHistory.value.size)
        assertEquals(0, model.otherNoteHistory.value.size)
    }
}
