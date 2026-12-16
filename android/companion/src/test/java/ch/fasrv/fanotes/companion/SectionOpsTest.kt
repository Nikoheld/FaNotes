package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.companion.SectionFixtures.decorate
import ch.fasrv.fanotes.desk.PlacedSheet
import ch.fasrv.fanotes.desk.SheetImagePlacement
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.withSections
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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
            SectionOps.toggle(doc, "a", emptyList()),
            SectionOps.setTitle(doc, "a", "Zellen"),
            SectionOps.setEdges(doc, "a", 0.1, 0.6),
        )
        results.forEach { assertNotNull(it) }
        results.forEach { assertEquals(expected, others(it!!.document)) }
    }

    @Test
    fun insertAndFoldKeepTheTitleEdgesAndParentOfEverySection() {
        var doc = SectionFixtures.twoSections()
        doc = decorate(doc, "a", title = "Zellteilung", left = 0.1, width = 0.8)
        doc = decorate(doc, "b", title = "Mitose", parentId = "a")
        val inserted = SectionOps.insert(doc, 0.3, emptyList())!!.document
        val folded = SectionOps.toggle(inserted, "a", emptyList())
        // "a" has a subsection: core cannot fold it yet, so nothing happens (and nothing is lost).
        assertNull(folded)
        val bands = sectionBands(inserted).associateBy { it.id }
        assertEquals("Zellteilung", bands.getValue("a").title)
        assertEquals(0.1, bands.getValue("a").left, 1e-9)
        assertEquals(0.7, bands.getValue("a").width, 1e-9)
        assertEquals("Mitose", bands.getValue("b").title)
        assertEquals("a", bands.getValue("b").parentId)
        assertEquals(3, bands.size)
        // A section without children folds and unfolds with its title and edges intact.
        val plain = decorate(SectionFixtures.twoSections(), "b", title = "Bilanz", left = 0.2, width = 0.9)
        val down = SectionOps.toggle(plain, "b", emptyList())!!.document
        assertTrue(sectionBands(down).first { it.id == "b" }.collapsed)
        assertEquals("Bilanz", sectionBands(down).first { it.id == "b" }.title)
        val up = SectionOps.toggle(down, "b", emptyList())!!.document
        val back = sectionBands(up).first { it.id == "b" }
        assertFalse(back.collapsed)
        assertEquals("Bilanz", back.title)
        assertEquals(0.2, back.left, 1e-9)
        assertEquals(0.7, back.width, 1e-9)
        assertEquals(plain.strokes.size, up.strokes.size)
    }

    @Test
    fun aBlockedInsertAndAnUnknownIdChangeNothing() {
        val doc = SectionFixtures.twoSections()
        // 0.06 lies in the header of "a".
        assertTrue(SectionOps.insertBlocked(doc, 0.06))
        assertNull(SectionOps.insert(doc, 0.06, emptyList()))
        assertNull(SectionOps.toggle(doc, "nope", emptyList()))
        assertNull(SectionOps.setTitle(doc, "nope", "x"))
        assertNull(SectionOps.setEdges(doc, "nope", 0.1, 0.5))
    }

    @Test
    fun titleAndEdgesWriteOnlyTheStoredEntryAndNeverMoveInk() {
        val doc = SectionFixtures.twoSections()
        val titled = SectionOps.setTitle(doc, "a", "  Ein Titel  ")!!
        assertTrue(titled.extrasOnly)
        assertTrue(titled.document.strokes === doc.strokes)
        assertEquals(doc.sourceHeight, titled.document.sourceHeight, 0.0)
        assertEquals("Ein Titel", sectionBands(titled.document).first { it.id == "a" }.title)
        // The same title again, or clearing an empty title, is no edit.
        assertNull(SectionOps.setTitle(titled.document, "a", "Ein Titel"))
        assertNull(SectionOps.setTitle(doc, "a", ""))
        val cleared = SectionOps.setTitle(titled.document, "a", "")!!.document
        val entry = (cleared.extras["sections"] as JsonValue.Arr).items.map { it as JsonValue.Obj }.first { it.string("id") == "a" }
        assertNull(entry["title"])
        // Edges: every section takes them, stored as desktop does (left when above 0, width = right edge when below 1).
        val edged = SectionOps.setEdges(doc, "a", 0.1, 0.6)!!
        assertTrue(edged.document.strokes === doc.strokes)
        val raw = (edged.document.extras["sections"] as JsonValue.Arr).items.map { it as JsonValue.Obj }
        assertTrue(raw.all { it.double("left") == 0.1 && Math.abs(it.double("width")!! - 0.7) < 1e-9 })
        // Back to the full sheet removes both keys, as the desktop's serializer leaves them out.
        val full = SectionOps.setEdges(edged.document, "a", 0.0, 1.0)!!.document
        val rawFull = (full.extras["sections"] as JsonValue.Arr).items.map { it as JsonValue.Obj }
        assertTrue(rawFull.all { it["left"] == null && it["width"] == null })
        assertNull(SectionOps.setEdges(full, "a", 0.0, 1.0))
    }

    @Test
    fun aFoldIsRefusedWhereCoreCouldLoseSubsections() {
        val parked = SectionFixtures.collapsedWithInk().let { doc ->
            val extras = JsonValue.Obj(LinkedHashMap(doc.extras.fields))
            val entry = (extras["sections"] as JsonValue.Arr).items.single() as JsonValue.Obj
            val hidden = entry.obj("hidden")!!
            hidden.put("sections", JsonValue.Arr(mutableListOf(JsonValue.Obj().also { it.put("id", jsonString("child")) })))
            doc.copy(extras = extras)
        }
        assertNull(SectionOps.toggle(parked, "c", emptyList()))
    }

    @Test
    fun theStubsSayNotAvailableByReturningNull() {
        val doc = SectionFixtures.twoSections()
        assertNull(SectionOps.insertSubsection(doc, 0.2, emptyList()))
        assertNull(SectionOps.resizeBody(doc, "a", 900.0, emptyList()))
        assertNull(SectionOps.merge(doc, listOf("a", "b"), emptyList()))
        assertNull(SectionOps.drag(doc, "b", 100.0, emptyList()))
        assertNull(SectionOps.remove(doc, "a", emptyList()))
        assertNull(SectionOps.bodyRoom(doc, SectionFixtures.stroke(0.4), emptyList()))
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
        waitFor("picture written") { editor.sectionWorkIdle }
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
}
