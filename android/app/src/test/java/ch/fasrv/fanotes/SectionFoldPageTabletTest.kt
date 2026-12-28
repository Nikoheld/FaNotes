package ch.fasrv.fanotes

import android.os.Looper
import androidx.lifecycle.ViewModelStore
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.withSections
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import java.io.File
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A fold leaves a long stroke on the page, also through undo, redo, save and open. Synthetic note only. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class SectionFoldPageTabletTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private val stores = ArrayList<ViewModelStore>()

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(20))
            if (until()) return
            Thread.sleep(5)
        }
        assertTrue("timed out waiting for $what", until())
    }

    @After fun closeAll() {
        stores.forEach { it.clear() }
        stores.clear()
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun started(): FaNotesViewModel {
        val model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
        stores += ViewModelStore().apply { put("model", model) }
        settle("the start") { model.open.value?.path == "Rand.md" && model.startupFinished && model.openJob?.isCompleted != false && model.session.document.strokes.isNotEmpty() }
        return model
    }

    /** A margin line beside an empty section on a 900 × 1144 page: folding it takes 320 away. */
    private fun write() {
        graph.defaultRoot.mkdirs()
        graph.defaultRoot.listFiles()!!.filter { it.name.endsWith(".md") || it.name.endsWith(".famd") }.forEach(File::delete)
        val now = "2026-12-28T08:00:00.000Z"
        val store = NoteStore(DirectoryVault(graph.defaultRoot.toPath()))
        val path = store.createMarkdown("", "Rand", now)
        val opened = store.readNote(path)
        val line = InkStroke(
            listOf(StrokePoint(130.0 / 900, 10.0 / 1144, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(130.0 / 900, 1000.0 / 1144, 8.0, 0.5, 0.0, 0.0, "pen")),
            3.0, true, "#202333",
        )
        val document = withSections(
            opened.document.copy(sourceWidth = 900.0, sourceHeight = 1144.0, strokes = listOf(line)),
            listOf(InkSection("a", 100.0 / 1144, 180.0 / 1144), InkSection("b", 500.0 / 1144, 580.0 / 1144)),
        )
        store.save(opened, document, opened.markdown, now)
        graph.writeDesk(graph.readDesk() + mapOf("last-open" to path, "fanote-format" to "off"))
    }

    /** The page's height and the ends of its one stroke, in page units. */
    private fun FaNotesViewModel.page(): Triple<Long, Long, Long> {
        val document = session.document
        val box = document.strokes.single().bounds()
        return Triple(Math.round(document.sourceHeight), Math.round(box[1] * document.sourceHeight), Math.round(box[3] * document.sourceHeight))
    }

    private fun FaNotesViewModel.folded() = sectionsOf(session.document).single { it.id == "a" }.collapsed

    @Test fun aFoldKeepsTheMarginLineOnThePageThroughUndoSaveAndOpen() {
        write()
        var model = started()
        val whole = Triple(1144L, 10L, 1000L)
        assertEquals(whole, model.page())
        model.toggleInkSection("a")
        assertTrue(model.folded())
        assertEquals(whole, model.page())
        model.undo()
        assertEquals(false, model.folded())
        assertEquals(whole, model.page())
        model.redo()
        assertTrue(model.folded())
        assertEquals(whole, model.page())
        model.saveInBackground()
        settle("the save") { !model.unsaved.value }

        closeAll()
        model = started()
        assertTrue(model.folded())
        assertEquals(whole, model.page())
        // Unfolding gives the 320 back under the line, and folding again takes just those.
        model.toggleInkSection("a")
        assertEquals(Triple(1464L, 10L, 1000L), model.page())
        model.toggleInkSection("a")
        assertEquals(whole, model.page())
    }
}
