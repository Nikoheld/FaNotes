package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.noteTextFieldTopPx
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.hiddenSectionTextBoxIds
import ch.fasrv.fanotes.ink.withSections
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Text boxes on a handwriting sheet move and fold with their section in Kanti+ (#2055 on the desktop and FaNotes app):
 * a fold hides the boxes its body holds, everything below moves up with the ink, an unfold or undo puts every box back
 * on the same paper place, and no text ever changes. Synthetic notes only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SectionTextBoxTest {
    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private lateinit var fixture: ReaderFixture
    private lateinit var model: CompanionModel

    private fun open(name: String, doc: InkDocument? = null, boxes: List<NoteTextField> = emptyList()): NoteEditorController {
        if (doc != null) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            AppLanguage.install(app)
            fixture = ReaderFixture(app)
            fixture.writeInkNote(name, "Text\n", doc, boxes)
            model = fixture.model()
        }
        val editor = fixture.open(model, "$name.md")
        val start = System.currentTimeMillis()
        while (!editor.sectionWorkIdle && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(10) }
        assertTrue(editor.sectionsEnabled)
        return editor
    }

    // Sheet 900 × 1800 (basis 2). Section a: header 90–162 px, body to 900; b: header 900–972, body to the end.
    private fun doc() = withSections(
        SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3), SectionFixtures.strokeOf(0.7, 5))),
        listOf(InkSection("a", 0.05, 0.09), InkSection("b", 0.5, 0.54)),
    )

    private fun box(id: String, y: Double, text: String, aspect: Double? = 2.0) =
        NoteTextField(id, 0, 0.3, y, 0.3, text, 20, updatedAt = 1_780_000_000_000L, aspect = aspect)

    // "top" above every section and without a basis of its own (an older desktop box), "inA" in a's body, "inB" in b's.
    private fun boxes() = listOf(box("top", 0.01, "Head", aspect = null), box("inA", 0.25, "Alpha"), box("inB", 0.75, "Beta"))

    private fun NoteEditorController.doc() = session!!.document
    private fun NoteEditorController.topPx(id: String) = textFields.first { it.id == id }.let { noteTextFieldTopPx(it, doc().sourceWidth, doc().sourceHeight) }
    private fun NoteEditorController.inkY(points: Int) = doc().strokes.first { it.pointCount == points }.y(0) * doc().sourceHeight
    private fun NoteEditorController.ids() = textFields.map { it.id }.toSet()
    private fun NoteEditorController.texts() = textFields.associate { it.id to it.text }

    @Test
    fun aFoldHidesTheBoxesItsBodyHoldsAndMovesTheRestWithTheInk() {
        val editor = open("Fold", doc(), boxes())
        val top = editor.topPx("top"); val inA = editor.topPx("inA"); val inB = editor.topPx("inB"); val inkB = editor.inkY(5)
        editor.toggleSection("a")
        assertEquals(setOf("top", "inB"), editor.ids())
        assertEquals(setOf("inA"), hiddenSectionTextBoxIds(editor.doc()))
        // b's box moves up exactly as far as b's ink; the box above every section keeps its place on the paper.
        val moved = editor.inkY(5) - inkB
        assertTrue("b's ink moved up: $moved", moved < -100.0)
        assertEquals(inB + moved, editor.topPx("inB"), 1.0)
        assertEquals(top, editor.topPx("top"), 0.5)
        assertEquals(mapOf("top" to "Head", "inB" to "Beta"), editor.texts())

        editor.toggleSection("a")
        assertEquals(setOf("top", "inA", "inB"), editor.ids())
        assertEquals(top, editor.topPx("top"), 0.5)
        assertEquals(inA, editor.topPx("inA"), 1.0)
        assertEquals(inB, editor.topPx("inB"), 1.0)
        assertEquals(mapOf("top" to "Head", "inA" to "Alpha", "inB" to "Beta"), editor.texts())
    }

    @Test
    fun undoAndRedoOfAFoldPutTheBoxesBackAndMoveThemAgain() {
        val editor = open("Undo", doc(), boxes())
        val inB = editor.topPx("inB")
        editor.toggleSection("a")
        val folded = editor.topPx("inB")
        editor.undo()
        assertEquals(setOf("top", "inA", "inB"), editor.ids())
        assertEquals(inB, editor.topPx("inB"), 1.0)
        editor.redo()
        assertEquals(setOf("top", "inB"), editor.ids())
        assertEquals(folded, editor.topPx("inB"), 1.0)
        editor.undo()
        assertEquals(inB, editor.topPx("inB"), 1.0)
        assertEquals(mapOf("top" to "Head", "inA" to "Alpha", "inB" to "Beta"), editor.texts())
    }

    @Test
    fun aFoldedBoxIsSavedAndStillFoldedAfterReopeningWithItsText() {
        val editor = open("Reopen", doc(), boxes())
        val inA = editor.topPx("inA")
        editor.toggleSection("a")
        // Typing in another box while a is folded.
        editor.setTextFieldText("inB", "Beta 2")
        assertTrue(runBlocking { editor.close() })
        val again = open("Reopen")
        assertEquals(setOf("top", "inB"), again.ids())
        assertEquals("Beta 2", again.texts()["inB"])
        again.toggleSection("a")
        assertEquals(mapOf("top" to "Head", "inA" to "Alpha", "inB" to "Beta 2"), again.texts())
        assertEquals(inA, again.topPx("inA"), 1.0)
    }

    @Test
    fun aNewHeaderAboveABoxMovesItDownWithTheInk() {
        val editor = open("Insert", doc(), boxes())
        val inB = editor.topPx("inB"); val inkB = editor.inkY(5); val inA = editor.topPx("inA")
        editor.placeSection(0.6, false)
        val moved = editor.inkY(5) - inkB
        assertTrue("b's ink moved down: $moved", moved > 1.0)
        assertEquals(inB + moved, editor.topPx("inB"), 1.0)
        assertEquals(inA, editor.topPx("inA"), 0.5)
        assertEquals(mapOf("top" to "Head", "inA" to "Alpha", "inB" to "Beta"), editor.texts())
    }

    @Test
    fun theBoxBeingEditedClosesWhenItsSectionFoldsAndKeepsItsText() {
        val editor = open("Selected", doc(), boxes())
        editor.selectTextField("inA")
        editor.setTextFieldText("inA", "Alpha typed")
        editor.toggleSection("a")
        assertNull(editor.selectedTextField)
        editor.toggleSection("a")
        assertEquals("Alpha typed", editor.texts()["inA"])
    }
}
