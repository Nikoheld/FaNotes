package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.withSections
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A fold leaves a long stroke on the page, also through undo, redo, save and open. Synthetic note only. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SectionFoldPageTest {
    private val apps = OpenedApps()
    private lateinit var fixture: ReaderFixture
    private lateinit var model: CompanionModel

    @After fun release() = apps.release()

    private fun ready(editor: NoteEditorController): NoteEditorController {
        val end = System.currentTimeMillis() + 20_000
        while ((editor.loading || !editor.sectionWorkIdle) && System.currentTimeMillis() < end) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
        assertTrue(editor.sectionsEnabled)
        return editor
    }

    /** A margin line beside an empty section on a 900 × 1144 page: folding it takes 320 away. */
    private fun margin(): InkDocument {
        val line = InkStroke(
            listOf(StrokePoint(130.0 / 900, 10.0 / 1144, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(130.0 / 900, 1000.0 / 1144, 8.0, 0.5, 0.0, 0.0, "pen")),
            3.0, true, "#202333",
        )
        return withSections(
            SectionFixtures.base(listOf(line)).copy(sourceHeight = 1144.0),
            listOf(InkSection("a", 100.0 / 1144, 180.0 / 1144), InkSection("b", 500.0 / 1144, 580.0 / 1144)),
        )
    }

    /** The page's height and the ends of its one stroke, in page units. */
    private fun NoteEditorController.page(): Triple<Long, Long, Long> {
        val document = session!!.document
        val box = document.strokes.single().bounds()
        return Triple(Math.round(document.sourceHeight), Math.round(box[1] * document.sourceHeight), Math.round(box[3] * document.sourceHeight))
    }

    @Test fun aFoldKeepsTheMarginLineOnThePageThroughUndoSaveAndOpen() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        fixture = ReaderFixture(app)
        fixture.writeInkNote("Rand", "Text\n", margin(), emptyList())
        model = apps.add(fixture.model())
        var editor = ready(fixture.open(model, "Rand.md"))
        val whole = Triple(1144L, 10L, 1000L)
        assertEquals(whole, editor.page())
        editor.toggleSection("a")
        ready(editor)
        assertEquals(whole, editor.page())
        editor.undo()
        assertEquals(whole, editor.page())
        editor.redo()
        assertEquals(whole, editor.page())

        assertTrue(runBlocking { editor.close() })
        shadowOf(Looper.getMainLooper()).idle()
        editor = ready(fixture.open(model, "Rand.md"))
        assertEquals(whole, editor.page())
        // Unfolding gives the 320 back under the line, and folding again takes just those.
        editor.toggleSection("a")
        ready(editor)
        assertEquals(Triple(1464L, 10L, 1000L), editor.page())
        editor.toggleSection("a")
        ready(editor)
        assertEquals(whole, editor.page())
    }
}
