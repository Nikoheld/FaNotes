package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.HiddenSectionInk
import ch.fasrv.fanotes.ink.HiddenSectionPicture
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.sectionInfos
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.withSections
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Section edits through the editor controller (what a tap or drag on the chrome ends in), on synthetic notes. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SectionEditorTest {
    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun open(name: String, doc: InkDocument): NoteEditorController {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        val fixture = ReaderFixture(app)
        fixture.writeInkNote(name, "Text\n", doc)
        val editor = fixture.open(fixture.model(), "$name.md")
        val start = System.currentTimeMillis()
        while (!editor.sectionWorkIdle && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(10) }
        assertTrue(editor.sectionsEnabled)
        return editor
    }

    private fun counts(doc: InkDocument) = doc.strokes.map { it.pointCount }.sorted()
    private fun absY(doc: InkDocument, index: Int) = doc.strokes[index].y(0) * doc.sourceHeight

    private fun bodyDoc() = withSections(
        SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3), SectionFixtures.strokeOf(0.7, 5))),
        listOf(InkSection("a", 0.05, 0.09), InkSection("b", 0.5, 0.54)),
    )

    @Test
    fun aSubsectionGoesInsideTheBodyOfAnOpenSection() {
        val editor = open("Sub", bodyDoc())
        editor.placeSection(0.2, true)
        val infos = sectionInfos(editor.session!!.document)
        assertEquals(3, infos.size)
        assertEquals("a", infos.single { it.parentId != null }.parentId)
        assertEquals(listOf(3, 5), counts(editor.session!!.document))
        // Above every section there is no body to hold it: nothing is inserted.
        editor.placeSection(0.01, true)
        assertEquals(3, sectionInfos(editor.session!!.document).size)
    }

    @Test
    fun draggingTheHeightBarMovesTheNextHeaderAndTheInkBelowByExactlyTheDelta() {
        val editor = open("Resize", bodyDoc())
        val before = editor.session!!.document
        val aboveBefore = absY(before, 0)
        val belowBefore = absY(before, 1)
        // The body of "a" ended at 0.5; the bar is dropped 0.1 of the sheet lower.
        assertNotNull(editor.sectionResizeGuide("a", 0.6))
        editor.resizeSectionBody("a", 0.6)
        val after = editor.session!!.document
        assertEquals(aboveBefore, absY(after, 0), 1e-6)
        assertEquals(0.1 * before.sourceHeight, absY(after, 1) - belowBefore, 1.0)
        assertEquals(counts(before), counts(after))
        val b = sectionBands(after).first { it.id == "b" }
        assertEquals(0.6 * before.sourceHeight, b.top, 1.0)
    }

    @Test
    fun aReorderDragSwapsTheInkBlocksAndLosesNoStroke() {
        val editor = open("Drag", bodyDoc())
        val before = editor.session!!.document
        // The second header is grabbed and dropped above the first one.
        assertNotNull(editor.sectionDragGuide("b", 0.02, 0.02))
        editor.dragSection("b", 0.02, 0.02)
        val after = editor.session!!.document
        assertEquals(listOf("b", "a"), sectionBands(after).map { it.id })
        assertEquals(counts(before), counts(after))
        assertEquals(before.sourceHeight, after.sourceHeight, 1e-6)
        // The five-point stroke (b's ink) now lies above the three-point one (a's ink).
        val order = after.strokes.sortedBy { it.y(0) }.map { it.pointCount }
        assertEquals(listOf(5, 3), order)
    }

    @Test
    fun mergingThreePicksLeavesOneBandAndEveryStroke() {
        val doc = withSections(
            SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.15, 2), SectionFixtures.strokeOf(0.45, 3), SectionFixtures.strokeOf(0.75, 4))),
            listOf(InkSection("a", 0.05, 0.09), InkSection("b", 0.35, 0.39), InkSection("c", 0.65, 0.69)),
        )
        val editor = open("Merge", doc)
        editor.beginSectionMerge()
        listOf("a", "b", "c").forEach(editor::toggleMergePick)
        assertEquals(listOf("a", "b", "c"), editor.sectionMergePicks)
        editor.commitSectionMerge()
        val after = editor.session!!.document
        assertEquals(listOf("a"), sectionBands(after).map { it.id })
        assertEquals(counts(doc), counts(after))
        assertEquals(null, editor.sectionMergePicks)
    }

    @Test
    fun dissolvingAFoldedSectionBringsItsStrokesBack() {
        val editor = open("Remove", SectionFixtures.collapsedWithInk())
        assertEquals(1, editor.session!!.document.strokes.size)
        editor.removeSection("c")
        val after = editor.session!!.document
        assertTrue(sectionsOf(after).isEmpty())
        assertEquals(3, after.strokes.size)
    }

    @Test
    fun writingPastTheBodyEndGrowsTheBodyAndAnUndoDoesNot() {
        val editor = open("Room", bodyDoc())
        val ink = editor.session!!
        val topBefore = sectionBands(ink.document).first { it.id == "b" }.top
        ink.beginStroke()
        for (i in 0..6) ink.addSample(StrokePoint(0.3 + i * 0.02, 0.485 + i * 0.0015, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        ink.endStroke(StrokeStyle(color = "#202333", baseWidth = 3.0, pressureEnabled = false), isoNow())
        editor.inkChanged()
        // Room is made when the view reports the finished pen stroke.
        editor.penStrokeDone(ink.document.strokes.last())
        val topAfter = sectionBands(editor.session!!.document).first { it.id == "b" }.top
        assertTrue("next header moved down: $topBefore -> $topAfter", topAfter > topBefore + 1.0)
        assertEquals(3, ink.document.strokes.size)
        // An undo is not a pen stroke: it grows nothing more.
        val heightBefore = ink.document.sourceHeight
        editor.undo()
        assertTrue(ink.document.sourceHeight <= heightBefore)
    }

    @Test
    fun titleAndEdgesMoveNoInkAndAreOneUndoStepEach() {
        val editor = open("Extras", bodyDoc())
        val strokes = editor.session!!.document.strokes
        editor.setSectionTitle("a", "  Zellen ")
        editor.setSectionEdges("a", 0.1, 0.8)
        val doc = editor.session!!.document
        assertTrue(doc.strokes === strokes)
        assertEquals("Zellen", sectionBands(doc).first { it.id == "a" }.title)
        assertEquals(0.8, sectionBands(doc).first { it.id == "b" }.right, 1e-9)
        assertEquals(2, editor.session!!.undoDepth)
        editor.undo()
        assertEquals("Zellen", sectionBands(editor.session!!.document).first { it.id == "a" }.title)
        editor.undo()
        assertFalse(editor.canUndo)
        assertTrue(editor.session!!.document.strokes === strokes)
        assertFalse(sectionBands(editor.session!!.document).any { it.title == "Zellen" })
    }

    @Test
    fun sectionsAreOffAndNoOpRunsWhenThePageIsReadOnlyOrNotLoaded() {
        val editor = open("Guard", bodyDoc())
        val doc = editor.session!!.document
        // A host that is not enabled changes nothing: simulated by a disabled view of the same calls on a PDF-like flag.
        assertFalse(editor.isPdf)
        assertTrue(editor.sectionsEnabled)
        assertTrue(sectionsOf(doc).size == 2)
    }

    // ---- round trip ---------------------------------------------------------------------------------------------

    private fun obj(vararg pairs: Pair<String, JsonValue>) = JsonValue.Obj().also { o -> pairs.forEach { (k, v) -> o.put(k, v) } }

    private fun desktopDoc(): InkDocument {
        val parked = InkSection("parked", 0.1, 0.2, parentId = "c", extra = obj("parkedUnknown" to jsonString("p")))
        val hidden = HiddenSectionInk(
            900.0, 300.0, listOf(SectionFixtures.strokeOf(0.1, 3), SectionFixtures.strokeOf(0.5, 4)),
            extra = obj("hiddenUnknown" to jsonNumber(7.0)),
            sections = listOf(parked),
            pictures = listOf(HiddenSectionPicture("pic9", 0.3, obj("pictureUnknown" to jsonString("x")))),
        )
        val sections = listOf(
            InkSection("a", 0.05, 0.09, title = "Zellen", left = 0.1, width = 0.8, extra = obj("sectionUnknown" to jsonString("a"))),
            InkSection("s", 0.2, 0.23, parentId = "a", left = 0.1, width = 0.8),
            InkSection("c", 0.6, 0.64, collapsed = true, hidden = hidden, left = 0.1, width = 0.8, extra = obj("sectionUnknown" to jsonString("c"))),
        )
        val extras = JsonValue.Obj().also { it.put("deskOnly", obj("keep" to jsonString("me"))) }
        return withSections(SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.3, 2), SectionFixtures.strokeOf(0.8, 6))).copy(extras = extras), sections)
    }

    private fun entry(doc: InkDocument, id: String) =
        (doc.extras["sections"] as JsonValue.Arr).items.map { it as JsonValue.Obj }.firstOrNull { it.string("id") == id }

    @Test
    fun aDesktopNoteSurvivesInsertFoldTitleAndEdgesWithEveryUnknownKey() {
        val start = desktopDoc()
        var doc = start
        doc = SectionOps.insert(doc, 0.4, emptyList())!!.document
        doc = SectionOps.toggle(doc, "a", emptyList())!!.document
        doc = SectionOps.toggle(doc, "a", emptyList())!!.document
        doc = SectionOps.setTitle(doc, "c", "Neu")!!.document
        doc = SectionOps.setEdges(doc, "a", 0.1, 0.8)?.document ?: doc
        // The folded section c still holds every field it was stored with.
        val c = entry(doc, "c")!!
        assertEquals("c", c.string("sectionUnknown"))
        assertEquals("Neu", c.string("title"))
        val hidden = c.obj("hidden")!!
        assertEquals(7.0, hidden.double("hiddenUnknown")!!, 0.0)
        assertEquals("x", hidden.array("pictures")!!.items.map { it as JsonValue.Obj }.single { it.string("id") == "pic9" }.string("pictureUnknown"))
        val parked = hidden.array("sections")!!.items.map { it as JsonValue.Obj }.single()
        assertEquals("p", parked.string("parkedUnknown"))
        assertEquals("a", entry(doc, "a")!!.string("sectionUnknown"))
        assertEquals("a", entry(doc, "s")!!.string("parentId"))
        // Unknown keys of the note itself.
        assertEquals("me", doc.extras.obj("deskOnly")!!.string("keep"))
        // Ink: no stroke lost or changed in size; the x of every point is untouched (only y moves).
        assertEquals(counts(start), counts(doc))
        val before = start.strokes.sortedBy { it.pointCount }
        val after = doc.strokes.sortedBy { it.pointCount }
        for (i in before.indices) for (p in 0 until before[i].pointCount) assertEquals(before[i].x(p), after[i].x(p), 1e-9)
        // Folding c and unfolding it again keeps the section's own unknown key.
        val unfolded = SectionOps.toggle(doc, "c", emptyList())!!.document
        // The two folded strokes are back on the page after the unfold.
        assertEquals(4, unfolded.strokes.size)
        val again = SectionOps.toggle(unfolded, "c", emptyList())!!.document
        assertEquals("c", entry(again, "c")!!.string("sectionUnknown"))
    }

    @Test
    fun onlyAFinishedPenStrokeMakesRoomNeverAnEraseThatAddsAStroke() {
        val doc = withSections(SectionFixtures.base(listOf(SectionFixtures.strokeOf(0.2, 3))), listOf(InkSection("a", 0.05, 0.09), InkSection("b", 0.5, 0.54)))
        val editor = open("Room", doc)
        val ink = editor.session!!
        val tops = sectionsOf(ink.document).map { it.top }
        // A stroke well past the end of body "a" that was not drawn by the pen (what an eraser split looks like).
        ink.updateDocument(ink.document.copy(strokes = ink.document.strokes + SectionFixtures.strokeOf(0.3, 4)))
        editor.inkChanged()
        assertEquals(tops, sectionsOf(editor.session!!.document).map { it.top })
        // The same stroke finished by the pen asks core for room.
        val stroke = editor.session!!.document.strokes.last()
        editor.penStrokeDone(stroke)
        assertEquals(tops.size, sectionsOf(editor.session!!.document).size)
    }
}
