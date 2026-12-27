package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.noteTextFieldTopPx
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.HiddenSectionInk
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.withSections
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Dissolving and merging sections in Kanti+ never loses a typed title: each is one undo step that brings the bands back,
 * and every title that goes stays in its place as a text box (as in FaNotes). Synthetic notes only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SectionTitleTest {
    private val apps = OpenedApps()
    private lateinit var fixture: ReaderFixture
    private lateinit var model: CompanionModel

    @After fun release() = apps.release()

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun open(name: String, doc: InkDocument? = null, boxes: List<NoteTextField> = emptyList(), picture: Double? = null): NoteEditorController {
        if (doc != null) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            AppLanguage.install(app)
            fixture = ReaderFixture(app)
            fixture.writeInkNote(name, if (picture == null) "Text\n" else "Text\n\n<!-- fanotes-worksheet:pic1 -->\n", doc, boxes)
            if (picture != null) fixture.write(
                ".fanotes/worksheets/pic1.json",
                """{"id":"pic1","kind":"image","sourceRelativePath":".fanotes/worksheets/pic1.png","placement":{"x":0.1,"y":$picture,"width":0.5},"aspect":0.75,"updatedAt":"2026-12-01T08:00:00.000Z"}""",
            )
            model = apps.add(fixture.model())
        }
        val editor = fixture.open(model, "$name.md")
        val start = System.currentTimeMillis()
        while (!editor.sectionWorkIdle && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(10) }
        assertTrue(editor.sectionsEnabled)
        return editor
    }

    private fun reopen(editor: NoteEditorController, name: String): NoteEditorController {
        assertTrue(runBlocking { editor.close() })
        idle()
        return open(name)
    }

    // Sheet 900 × 1800. Section a: header 90–162 px; b: header 900–972.
    private fun titled(a: String = "Zellen", b: String = "Teilung") = withSections(
        SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3), SectionFixtures.strokeOf(0.7, 5))),
        listOf(InkSection("a", 0.05, 0.09, title = a, left = 0.1, width = 0.8), InkSection("b", 0.5, 0.54, title = b, left = 0.1, width = 0.8)),
    )

    private fun withSubsection() = withSections(
        SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3), SectionFixtures.strokeOf(0.45, 4), SectionFixtures.strokeOf(0.8, 5))),
        listOf(
            InkSection("a", 0.05, 0.09, title = "Eins"),
            InkSection("b", 0.3, 0.34, title = "Zwei"),
            InkSection("s", 0.5, 0.53, parentId = "b", title = "Unter"),
            InkSection("c", 0.65, 0.69, title = "Drei"),
        ),
    )

    private fun folded() = withSections(
        SectionFixtures.base(listOf(SectionFixtures.stroke(0.8))),
        listOf(InkSection("c", 0.2, 0.24, title = "Alt", collapsed = true, hidden = HiddenSectionInk(900.0, 300.0, listOf(SectionFixtures.stroke(0.1), SectionFixtures.stroke(0.5))))),
    )

    private fun box(id: String, y: Double, text: String) = NoteTextField(id, 0, 0.3, y, 0.3, text, 16, updatedAt = 1_780_000_000_000L, aspect = 2.0)

    private fun NoteEditorController.doc() = session!!.document
    private fun NoteEditorController.ids() = sectionsOf(doc()).map { it.id }
    private fun round(value: Double) = Math.round(value * 1000)
    /** Every band as it lies on the paper: title, edges, parent, fold and header place in sheet px. */
    private fun NoteEditorController.bands() = doc().let { doc ->
        sectionsOf(doc).map { listOf(it.id, it.title, it.left, it.width, it.parentId, it.collapsed, round(it.top * doc.sourceHeight), round(it.bodyTop * doc.sourceHeight), it.hidden?.strokes?.size) }
    }
    private fun NoteEditorController.ink() = doc().let { doc ->
        doc.strokes.map { s -> (0 until s.pointCount).map { round(s.x(it) * doc.sourceWidth) to round(s.y(it) * doc.sourceHeight) } }
    }
    private fun NoteEditorController.boxTexts() = textFields.map { it.text }.sorted()
    private fun NoteEditorController.field(text: String) = textFields.single { it.text == text }
    private fun NoteEditorController.leftPx(text: String) = field(text).x * doc().sourceWidth
    private fun NoteEditorController.topPx(text: String) = noteTextFieldTopPx(field(text), doc().sourceWidth, doc().sourceHeight)

    private fun NoteEditorController.draw(y: Double) {
        val ink = session!!
        ink.beginStroke()
        for (i in 0..6) ink.addSample(StrokePoint(0.3 + i * 0.02, y + i * 0.001, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        ink.endStroke(StrokeStyle(color = "#202333", baseWidth = 3.0, pressureEnabled = false), isoNow())
        inkChanged()
    }

    private fun NoteEditorController.merge(vararg ids: String) {
        beginSectionMerge()
        ids.forEach(::toggleMergePick)
        commitSectionMerge()
    }

    @Test fun dissolvingAnOpenSectionIsOneUndoStepAndTheTitleStaysAsABox() {
        val editor = open("Open", titled(), listOf(box("own", 0.3, "Mine")))
        val bands = editor.bands()
        val ink = editor.ink()
        val own = editor.field("Mine")
        editor.removeSection("a")
        assertEquals(listOf("b"), editor.ids())
        assertEquals(listOf("Mine", "Zellen"), editor.boxTexts())
        val title = editor.field("Zellen")
        assertTrue(title.bold)
        assertEquals(20, title.fontSize)
        // Beside the arrow, in the middle of the header that went.
        assertEquals(0.1 * 900 + 78, editor.leftPx("Zellen"), 0.01)
        assertEquals(126.0 - 18, editor.topPx("Zellen"), 0.01)
        val after = editor.bands()
        repeat(3) {
            editor.undo()
            assertEquals(bands, editor.bands())
            assertEquals(listOf(own), editor.textFields)
            assertEquals(ink, editor.ink())
            assertFalse(editor.canUndo)
            editor.redo()
            assertEquals(after, editor.bands())
            assertEquals(listOf("Mine", "Zellen"), editor.boxTexts())
            assertEquals(own, editor.field("Mine"))
            assertEquals(ink, editor.ink())
            assertFalse(editor.canRedo)
        }
    }

    @Test fun undoWalksThroughStrokesBeforeAndAfterTheDissolve() {
        val editor = open("Strokes", titled())
        editor.draw(0.3)
        val bands = editor.bands()
        editor.removeSection("a")
        editor.draw(0.35)
        val all = editor.ink()
        repeat(2) {
            editor.undo()
            assertEquals(all.dropLast(1), editor.ink())
            assertEquals(listOf("b"), editor.ids())
            assertEquals(listOf("Zellen"), editor.boxTexts())
            editor.undo()
            assertEquals(all.dropLast(1), editor.ink())
            assertEquals(bands, editor.bands())
            assertEquals(emptyList<String>(), editor.boxTexts())
            editor.undo()
            assertEquals(all.dropLast(2), editor.ink())
            assertEquals(bands, editor.bands())
            editor.redo(); editor.redo(); editor.redo()
            assertEquals(all, editor.ink())
            assertEquals(listOf("b"), editor.ids())
            assertEquals(listOf("Zellen"), editor.boxTexts())
        }
    }

    @Test fun anUntitledSectionIsAnUndoStepOfItsOwnAndMakesNoBox() {
        val editor = open("Empty", titled(a = ""))
        editor.draw(0.3)
        val bands = editor.bands()
        val ink = editor.ink()
        editor.removeSection("a")
        assertEquals(emptyList<String>(), editor.boxTexts())
        // The undo takes back the dissolve, not the stroke drawn before it.
        editor.undo()
        assertEquals(bands, editor.bands())
        assertEquals(ink, editor.ink())
        editor.redo()
        assertEquals(listOf("b"), editor.ids())
        assertEquals(emptyList<String>(), editor.boxTexts())
    }

    @Test fun aFoldedSectionComesBackFoldedAndItsTitleStaysWhenItsInkIsShown() {
        val editor = open("Folded", folded())
        val bands = editor.bands()
        val ink = editor.ink()
        editor.removeSection("c")
        assertEquals(emptyList<String>(), editor.ids())
        assertEquals(3, editor.doc().strokes.size)
        assertEquals(listOf("Alt"), editor.boxTexts())
        assertEquals(396.0 - 18, editor.topPx("Alt"), 0.5)
        val open = editor.ink()
        repeat(2) {
            editor.undo()
            assertEquals(bands, editor.bands())
            assertEquals(ink, editor.ink())
            assertEquals(emptyList<String>(), editor.boxTexts())
            editor.redo()
            assertEquals(open, editor.ink())
            assertEquals(listOf("Alt"), editor.boxTexts())
            assertEquals(396.0 - 18, editor.topPx("Alt"), 0.5)
        }
    }

    @Test fun aFoldedParentKeepsTheTitleOfTheSubsectionInsideIt() {
        val editor = open("Parent", SectionOps.toggle(withSubsection(), "b", emptyList())!!.document)
        val bands = editor.bands()
        editor.removeSection("b")
        assertEquals(listOf("a", "c"), editor.ids())
        assertEquals(listOf("Unter", "Zwei"), editor.boxTexts())
        assertEquals((540.0 + 612) / 2 - 18, editor.topPx("Zwei"), 1.0)
        assertEquals((900.0 + 954) / 2 - 18, editor.topPx("Unter"), 1.0)
        editor.undo()
        assertEquals(bands, editor.bands())
        assertEquals(emptyList<String>(), editor.boxTexts())
    }

    @Test fun mergingThreeWithASubsectionIsOneStepAndKeepsEveryTitleThatGoes() {
        val editor = open("Merge", withSubsection())
        val bands = editor.bands()
        val ink = editor.ink()
        editor.merge("a", "b", "c")
        assertEquals(listOf("a"), editor.ids())
        // "a" stays and keeps its title on its band.
        assertEquals(listOf("Drei", "Unter", "Zwei"), editor.boxTexts())
        assertEquals((540.0 + 612) / 2 - 18, editor.topPx("Zwei"), 1.0)
        assertEquals((900.0 + 954) / 2 - 18, editor.topPx("Unter"), 1.0)
        assertEquals((1170.0 + 1242) / 2 - 18, editor.topPx("Drei"), 1.0)
        assertEquals(ink, editor.ink())
        val after = editor.bands()
        repeat(3) {
            editor.undo()
            assertEquals(bands, editor.bands())
            assertEquals(emptyList<String>(), editor.boxTexts())
            editor.redo()
            assertEquals(after, editor.bands())
            assertEquals(listOf("Drei", "Unter", "Zwei"), editor.boxTexts())
            assertEquals(ink, editor.ink())
        }
    }

    @Test fun theBoxAndNotTheBandIsThereAfterReopening() {
        val editor = open("Reopen", titled())
        val ink = editor.ink()
        editor.removeSection("a")
        val again = reopen(editor, "Reopen")
        assertEquals(listOf("b"), again.ids())
        assertEquals(listOf("Zellen"), again.boxTexts())
        assertEquals(ink, again.ink())
    }

    @Test fun anUndoAfterASaveLeavesTheFileWithTheTitleAtEveryMoment() {
        val editor = open("Saved", titled())
        val bands = editor.bands()
        editor.removeSection("a")
        assertTrue(runBlocking { editor.save() })
        editor.undo()
        // Until the next save the file holds the box; that save brings the band and takes the box in one write.
        val stored = model.graph.store.readNote("Saved.md")
        assertEquals(listOf("b"), sectionsOf(stored.document).map { it.id })
        assertTrue(stored.payload.array("textFields")!!.items.size == 1)
        val again = reopen(editor, "Saved")
        assertEquals(bands, again.bands())
        assertEquals(emptyList<String>(), again.boxTexts())

        again.removeSection("a")
        assertTrue(runBlocking { again.save() })
        again.undo()
        again.redo()
        val third = reopen(again, "Saved")
        assertEquals(listOf("b"), third.ids())
        assertEquals(listOf("Zellen"), third.boxTexts())
    }

    @Test fun withAPictureThatMovesThereIsNoUndoAndTheTitleStillStays() {
        val editor = open("Picture", folded(), picture = 1.0)
        editor.removeSection("c")
        assertEquals(emptyList<String>(), editor.ids())
        assertFalse(editor.canUndo)
        assertEquals(listOf("Alt"), editor.boxTexts())
        assertEquals(396.0 - 18, editor.topPx("Alt"), 0.5)
        val again = reopen(editor, "Picture")
        assertEquals(listOf("Alt"), again.boxTexts())
    }

    @Test fun withAPictureThatStaysTheDissolveIsUndone() {
        val editor = open("Still", titled(), picture = 1.5)
        val bands = editor.bands()
        editor.removeSection("a")
        assertEquals(listOf("Zellen"), editor.boxTexts())
        editor.undo()
        assertEquals(bands, editor.bands())
        assertEquals(emptyList<String>(), editor.boxTexts())
    }

    @Test fun atTheBoxLimitATitledSectionIsNotDissolved() {
        val editor = open("Full", titled(b = ""), List(200) { box("tf-$it", 0.9, "n$it") })
        val bands = editor.bands()
        editor.removeSection("a")
        assertEquals(bands, editor.bands())
        assertEquals(200, editor.textFields.size)
        assertFalse(editor.canUndo)
        assertTrue(editor.sectionNotice.orEmpty(), "200" in editor.sectionNotice.orEmpty())
        // Without a title nothing needs a box.
        editor.removeSection("b")
        assertEquals(listOf("a"), editor.ids())
    }

    @Test fun aMergeThatNeedsMoreBoxesThanAreFreeChangesNothing() {
        val editor = open("Nearly", withSubsection(), List(198) { box("tf-$it", 0.9, "n$it") })
        val bands = editor.bands()
        editor.merge("a", "b", "c")
        assertEquals(bands, editor.bands())
        assertEquals(198, editor.textFields.size)
        assertEquals(listOf("a", "b", "c"), editor.sectionMergePicks)
        assertTrue("200" in editor.sectionNotice.orEmpty())
    }

    @Test fun aRedoWithoutRoomForTheBoxKeepsTheBandAndItsTitle() {
        val editor = open("RedoFull", titled(), List(199) { box("tf-$it", 0.9, "n$it") })
        editor.removeSection("a")
        editor.undo()
        editor.placeTextField(300.0, 1600.0)
        editor.setTextFieldText(editor.selectedTextField!!, "the two hundredth")
        val bands = editor.bands()
        editor.redo()
        assertEquals(bands, editor.bands())
        assertEquals(200, editor.textFields.size)
        assertTrue("200" in editor.sectionNotice.orEmpty())
        // With room again the redo goes through.
        editor.deleteTextField(editor.field("n0").id)
        editor.redo()
        assertEquals(listOf("b"), editor.ids())
        editor.field("Zellen")
    }

    @Test fun aBoxWithAChangedTextStaysWhenTheDissolveIsUndone() {
        val editor = open("Typed", titled())
        editor.removeSection("a")
        editor.setTextFieldText(editor.field("Zellen").id, "Zellen und Gewebe")
        editor.undo()
        assertEquals("Zellen", sectionsOf(editor.doc()).first { it.id == "a" }.title)
        assertEquals(listOf("Zellen und Gewebe"), editor.boxTexts())
        editor.redo()
        assertEquals(listOf("Zellen", "Zellen und Gewebe"), editor.boxTexts())
    }

    @Test fun titlesAndEdgesTypedAfterwardsSurviveUndoAndRedo() {
        val editor = open("Later", titled())
        editor.removeSection("a")
        editor.setSectionTitle("b", "Teilung 2")
        editor.setSectionEdges("b", 0.2, 0.7)
        repeat(2) {
            editor.undo()
            val bands = sectionsOf(editor.doc())
            assertEquals(listOf("a", "b"), bands.map { it.id })
            assertEquals("Teilung 2", bands[1].title)
            // All bands share their edges: the one that comes back takes those dragged since.
            assertEquals(listOf(0.2, 0.2), bands.map { it.left })
            assertEquals(listOf(0.7, 0.7), bands.map { it.width })
            editor.redo()
            assertEquals("Teilung 2", sectionsOf(editor.doc()).single().title)
            assertEquals(0.2, sectionsOf(editor.doc()).single().left, 1e-9)
        }
        editor.undo()
        editor.setSectionTitle("a", "Gewebe")
        editor.redo()
        assertEquals(listOf("Gewebe"), editor.boxTexts())
        editor.undo()
        assertEquals("Gewebe", sectionsOf(editor.doc()).first { it.id == "a" }.title)
        assertEquals(emptyList<String>(), editor.boxTexts())
    }

    @Test fun aPageThatGrewSinceGoesBackWithItsBoxesWhenTheDissolveIsUndone() {
        val editor = open("Grown", titled(), listOf(box("own", 0.3, "Mine")))
        fun at() = listOf(
            round(editor.doc().sourceWidth), round(editor.leftPx("Mine") - editor.doc().originX),
            round(editor.topPx("Mine") - editor.doc().originY), round(editor.field("Mine").width * editor.doc().sourceWidth),
        )
        fun past(from: Double, step: Double) {
            val ink = editor.session!!
            ink.beginStroke()
            for (i in 0..4) ink.addSample(StrokePoint(from + i * step, 0.2 + i * 0.001, i * 8.0, 0.5, 0.0, 0.0, "pen"))
            ink.endStroke(StrokeStyle(color = "#202333", baseWidth = 3.0, pressureEnabled = false), isoNow())
            editor.inkChanged()
        }
        val before = at()
        editor.removeSection("a")
        past(0.96, 0.02)
        past(0.04, -0.02)
        // Beyond about 2.5 times the width a box is held at its narrowest there, which this test stays under.
        assertTrue("grown to the right and the left: ${editor.doc().sourceWidth}", editor.doc().sourceWidth in 901.0..2200.0 && editor.doc().originX > 0)
        val grown = at()
        // The page stays grown while the strokes are undone; the dissolve brings the smaller one back.
        repeat(3) { editor.undo() }
        assertEquals(900.0, editor.doc().sourceWidth, 0.0)
        assertEquals(before, at())
        repeat(3) { editor.redo() }
        assertEquals(grown, at())
    }
}
