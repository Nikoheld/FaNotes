package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import kotlinx.coroutines.runBlocking
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The section edits (SectionOps) keep everything they do not own, and the editor writes the pictures it moves. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SectionOpsTest {
    private fun withUnknownExtras() = SectionFixtures.twoSections().let { doc ->
        val extras = JsonValue.Obj(LinkedHashMap(doc.extras.fields))
        extras.put("futureThing", JsonValue.Obj().also { it.put("kept", jsonString("yes")) })
        extras.put("transcript", JsonValue.Arr(mutableListOf(jsonString("word"))))
        doc.copy(extras = extras)
    }

    private fun others(doc: ch.fasrv.fanotes.ink.InkDocument) = SectionFixtures.extrasWithout(doc, "sections")

    @Test
    fun everyOpKeepsTheExtrasItDoesNotOwn() {
        val doc = withUnknownExtras()
        val expected = others(doc)
        val results = listOf(
            SectionOps.insert(doc, 0.3, emptyList()),
            SectionOps.insertSubsection(doc, 0.3, emptyList()),
            SectionOps.toggle(doc, "a", emptyList()),
            SectionOps.setTitle(doc, "a", "Zellen"),
            SectionOps.setEdges(doc, "a", 0.1, 0.7),
            SectionOps.resizeBody(doc, "a", 0.6, emptyList()),
            SectionOps.drag(doc, "b", 0.0, 0.0, emptyList()),
            SectionOps.merge(doc, listOf("a", "b"), emptyList()),
            SectionOps.remove(doc, "a", emptyList()),
        )
        results.forEachIndexed { index, edit -> assertNotNull("op $index changed nothing", edit) }
        results.forEach { assertEquals(expected, others(it!!.document)) }
    }

    @Test
    fun nothingToDoIsNullNotAnEmptyEdit() {
        val doc = SectionFixtures.twoSections()
        // 0.06 lies in the header of "a": blocked.
        assertTrue(SectionOps.insertBlocked(doc, 0.06))
        assertNull(SectionOps.insert(doc, 0.06, emptyList()))
        assertNull(SectionOps.toggle(doc, "nope", emptyList()))
        assertNull(SectionOps.setTitle(doc, "nope", "x"))
        assertNull(SectionOps.setEdges(doc, "nope", 0.1, 0.5))
        // A subsection needs the body of an open section: above the first header it has none.
        assertNull(SectionOps.insertSubsection(doc, 0.01, emptyList()))
        // The same title or edges again change nothing.
        val titled = SectionOps.setTitle(doc, "a", "Ein Titel")!!.document
        assertNull(SectionOps.setTitle(titled, "a", "Ein Titel"))
        assertNull(SectionOps.setEdges(doc, "a", 0.0, 1.0))
    }

    @Test
    fun titleAndEdgesChangeNoInkAndFoldKeepsThemBoth() {
        val doc = SectionFixtures.twoSections()
        val titled = SectionOps.setTitle(doc, "a", "  Ein Titel  ")!!
        assertTrue(titled.moves.isEmpty())
        assertEquals(doc.strokes, titled.document.strokes)
        assertEquals(doc.sourceHeight, titled.document.sourceHeight, 0.0)
        assertEquals("Ein Titel", sectionBands(titled.document).first { it.id == "a" }.title)
        val edged = SectionOps.setEdges(titled.document, "a", 0.1, 0.7)!!
        assertEquals(doc.strokes, edged.document.strokes)
        // Edges are shared by every section (desktop applySharedSectionEdges).
        assertTrue(sectionBands(edged.document).all { it.left == 0.1 && it.right == 0.7 })
        val down = SectionOps.toggle(edged.document, "b", emptyList())!!.document
        val up = SectionOps.toggle(down, "b", emptyList())!!.document
        val b = sectionBands(up).first { it.id == "b" }
        assertFalse(b.collapsed)
        assertEquals(0.1, b.left, 1e-9)
        assertEquals(0.7, b.right, 1e-9)
        assertEquals("Ein Titel", sectionBands(up).first { it.id == "a" }.title)
        assertEquals(doc.strokes.size, up.strokes.size)
    }

    // ---- pictures through the editor ------------------------------------------------------------------------------

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun waitFor(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(10) }
        idle()
        assertTrue("timed out: $what", done())
    }

    private fun pictureRecord(y: Double): String =
        """{"id":"pic1","kind":"image","sourceRelativePath":".fanotes/worksheets/pic1.png","placement":{"x":0.1,"y":$y,"width":0.5},"aspect":0.75,"textBoxes":[{"id":"t1","text":"keep me"}],"futureField":{"nested":[1,2,3]},"updatedAt":"2026-12-01T08:00:00.000Z"}"""

    @Test
    fun aPictureBelowTheInsertPointMovesLikeTheInkAndTheRestOfItsRecordStays() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        val fixture = ReaderFixture(app)
        // One stroke above the insert point, one below; the picture's top is at 1.0 paper widths = 900 px (0.5 of 1800).
        val ink = SectionFixtures.base(listOf(SectionFixtures.stroke(0.1), SectionFixtures.stroke(0.7)))
        fixture.writeInkNote("Sections", "Text\n\n<!-- fanotes-worksheet:pic1 -->\n", ink)
        fixture.write(".fanotes/worksheets/pic1.json", pictureRecord(1.0))
        val before = parseJson(pictureRecord(1.0)) as JsonValue.Obj
        val model = fixture.model()
        val editor = fixture.open(model, "Sections.md")
        assertFalse(editor.readOnly)
        waitFor("pictures loaded") { editor.sectionWorkIdle }
        val oldHeight = editor.session!!.document.sourceHeight
        val belowBefore = editor.session!!.document.strokes[1].let { it.y(0) * oldHeight }
        val aboveBefore = editor.session!!.document.strokes[0].let { it.y(0) * oldHeight }

        editor.placeSection(0.3, false)
        val recordFile = File(fixture.vault, ".fanotes/worksheets/pic1.json")
        // The record is untouched until the ink itself is saved.
        assertEquals(pictureRecord(1.0), recordFile.readText())
        assertTrue(runBlocking { editor.save() })
        val doc = editor.session!!.document
        assertEquals(1, sectionsOf(doc).size)
        val belowAfter = doc.strokes[1].y(0) * doc.sourceHeight
        val aboveAfter = doc.strokes[0].y(0) * doc.sourceHeight
        // The ink above stays on its paper pixel, the ink below moved down by the grow.
        assertEquals(aboveBefore, aboveAfter, 1e-6)
        val moved = belowAfter - belowBefore
        assertTrue(moved > 0.0)

        val stored = parseJson(File(fixture.vault, ".fanotes/worksheets/pic1.json").readText()) as JsonValue.Obj
        val placement = stored.obj("placement")!!
        // The picture moved by the same amount as the ink below it, in paper widths.
        assertEquals(1.0 + moved / doc.sourceWidth, placement.double("y")!!, 1e-6)
        assertEquals(0.1, placement.double("x")!!, 0.0)
        assertEquals(0.5, placement.double("width")!!, 0.0)
        // Every other field of the record is as it was (only placement.y and updatedAt change).
        for ((key, value) in before.fields) {
            if (key == "placement" || key == "updatedAt") continue
            assertEquals("field $key", value.stringify(), stored[key]!!.stringify())
        }
        assertEquals(before.fields.keys, stored.fields.keys)
        assertTrue(stored.string("updatedAt") != before.string("updatedAt"))
        // With a picture the edit is no undo step (the picture file could not be put back by an ink undo).
        assertFalse(editor.canUndo)
    }

    @Test
    fun aNoteWithoutPicturesKeepsOneUndoStepAndANeverWrittenSectionStaysAbsent() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        val fixture = ReaderFixture(app)
        fixture.writeInkNote("Plain", "Text\n", SectionFixtures.base(listOf(SectionFixtures.stroke(0.1), SectionFixtures.stroke(0.7))))
        val model = fixture.model()
        val editor = fixture.open(model, "Plain.md")
        waitFor("ready") { editor.sectionWorkIdle }
        // Opening wrote nothing and a plain note has no sections.
        assertFalse(editor.dirty)
        assertTrue(sectionsOf(editor.session!!.document).isEmpty())
        editor.placeSection(0.3, false)
        assertEquals(1, sectionsOf(editor.session!!.document).size)
        assertTrue(editor.canUndo)
        editor.undo()
        assertTrue(sectionsOf(editor.session!!.document).isEmpty())
        // The stubs say so and leave the page alone.
        editor.placeSection(0.3, true)
        assertTrue(sectionsOf(editor.session!!.document).isEmpty())
    }

    @Test
    fun aSaveConflictLeavesThePictureRecordsAlone() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        val fixture = ReaderFixture(app)
        val ink = SectionFixtures.base(listOf(SectionFixtures.stroke(0.1), SectionFixtures.stroke(0.7)))
        fixture.writeInkNote("Clash", "Text\n\n<!-- fanotes-worksheet:pic1 -->\n", ink)
        fixture.write(".fanotes/worksheets/pic1.json", pictureRecord(1.0))
        val model = fixture.model()
        val editor = fixture.open(model, "Clash.md")
        waitFor("pictures loaded") { editor.sectionWorkIdle }
        editor.placeSection(0.3, false)
        // Another device writes the note meanwhile.
        val store = model.graph.store
        val theirs = store.readNote("Clash.md")
        store.save(theirs, theirs.document.copy(strokes = theirs.document.strokes + SectionFixtures.stroke(0.4)), theirs.markdown)
        assertFalse(runBlocking { editor.save() })
        assertEquals(pictureRecord(1.0), File(fixture.vault, ".fanotes/worksheets/pic1.json").readText())
    }

    @Test
    fun theNotesPictureRecordsAreProtectedFromTheStart() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        val fixture = ReaderFixture(app)
        fixture.writeInkNote("Guard", "Text\n\n<!-- fanotes-worksheet:pic1 -->\n", SectionFixtures.base(listOf(SectionFixtures.stroke(0.1))))
        fixture.write(".fanotes/worksheets/pic1.json", pictureRecord(1.0))
        val model = fixture.model()
        val editor = fixture.open(model, "Guard.md")
        waitFor("pictures loaded") { editor.sectionWorkIdle }
        assertTrue(".fanotes/worksheets/pic1.json" in model.graph.busy)
    }

    @Test
    fun anEditThatLeavesThePicturesAloneStaysAnUndoStep() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        val fixture = ReaderFixture(app)
        // The picture sits near the top, the new section goes far below it.
        fixture.writeInkNote("Undo", "Text\n\n<!-- fanotes-worksheet:pic1 -->\n", SectionFixtures.base(listOf(SectionFixtures.stroke(0.1))))
        fixture.write(".fanotes/worksheets/pic1.json", pictureRecord(0.1))
        val model = fixture.model()
        val editor = fixture.open(model, "Undo.md")
        waitFor("pictures loaded") { editor.sectionWorkIdle }
        editor.placeSection(0.9, false)
        assertEquals(1, sectionsOf(editor.session!!.document).size)
        assertTrue(editor.canUndo)
        editor.undo()
        assertTrue(sectionsOf(editor.session!!.document).isEmpty())
    }
}
