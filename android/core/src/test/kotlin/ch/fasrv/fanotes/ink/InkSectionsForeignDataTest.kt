package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Section data another writer stored in a shape no client reads: no edit may drop it. */
class InkSectionsForeignDataTest {
    private val stroke = """{"points":[{"x":0.1,"y":0.5,"t":0,"pressure":0.5}],"baseWidth":3,"pressureEnabled":false,"color":"#123456"}"""

    private fun documentWith(sectionsJson: String): InkDocument {
        val base = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(sourceWidth = 900.0, sourceHeight = 2000.0)
        val extras = base.extras.deepCopy() as JsonValue.Obj
        extras.put("sections", parseJson(sectionsJson))
        return base.copy(extras = extras)
    }

    private fun stored(document: InkDocument): List<JsonValue.Obj> =
        (document.extras["sections"] as JsonValue.Arr).items.map { it as JsonValue.Obj }

    /** The whole note written and read back. */
    private fun saved(document: InkDocument): InkDocument =
        parseInkDocument(parseJson(document.toJson().stringify()) as JsonValue.Obj, "Seite", "dots", "2026-01-01T00:00:00.000Z")

    @Test
    fun unfoldingKeepsUnreadableParkedEntriesBoxFieldsAndPictureEntries() {
        val doc = documentWith(
            """[{"id":"a","top":0.1,"bodyTop":0.136,"collapsed":true,"hidden":{"widthPx":900,"heightPx":300,"hiddenExtra":1,"strokes":[],""" +
                """"sections":[{"id":"bad","top":0.5,"bodyTop":0.4,"hidden":{"widthPx":900,"heightPx":100,"strokes":[$stroke]}}],""" +
                """"pictures":[{"id":"not a picture id","y":0.5}]}}]""",
        )
        val open = saved(toggleSection(doc, "a"))
        val text = open.toJson().stringify()
        // The parked entry no client reads is a section entry again, with its ink, exactly as stored.
        val bad = stored(open).single { it.string("id") == "bad" }
        assertEquals(0.5, (bad["top"] as JsonValue.Num).value)
        assertTrue("#123456" in bad.stringify(), bad.stringify())
        // The box's unknown field and the unreadable picture entry stay on the open section.
        val a = sectionsOf(open).single()
        assertNull(a.hidden)
        assertEquals("""{"hiddenExtra":1,"pictures":[{"id":"not a picture id","y":0.5}]}""", a.rawHidden!!.stringify())
        assertTrue("hiddenExtra" in text && "not a picture id" in text, text)
        // Folding again takes them into the new box; the parked entry stays in the list.
        val folded = saved(toggleSection(open, "a"))
        val box = sectionsOf(folded).single().hidden!!
        assertEquals("""{"hiddenExtra":1}""", box.extra!!.stringify())
        assertEquals(listOf("""{"id":"not a picture id","y":0.5}"""), box.rawPictures.map { it.stringify() })
        assertTrue("#123456" in folded.toJson().stringify())
    }

    @Test
    fun foldingAnOpenSectionWithStoredHiddenInkKeepsThatInk() {
        val doc = documentWith(
            """[{"id":"a","top":0.1,"bodyTop":0.136,"collapsed":false,"hidden":{"widthPx":900,"heightPx":300,"strokes":[$stroke],"note":"foreign"}},""" +
                """{"id":"b","top":0.5,"bodyTop":0.536,"collapsed":false,"hidden":null}]""",
        )
        assertNotNull(sectionsOf(doc).first().rawHidden)
        val folded = saved(toggleSection(doc, "a"))
        val text = folded.toJson().stringify()
        assertTrue("#123456" in text && "\"note\":\"foreign\"" in text, text)
        assertEquals(0, folded.opaqueStrokes.size)
        assertEquals(1, stored(folded).count { it["top"] == null && "#123456" in it.stringify() })
        // And unfolding again still keeps it.
        val open = saved(toggleSection(folded, "a"))
        assertTrue("#123456" in open.toJson().stringify())
    }

    @Test
    fun removingAnOpenSectionWithStoredHiddenInkKeepsThatInk() {
        val doc = documentWith(
            """[{"id":"a","top":0.1,"bodyTop":0.136,"collapsed":false,"hidden":{"widthPx":900,"heightPx":300,"strokes":[$stroke]}},""" +
                """{"id":"b","top":0.5,"bodyTop":0.536,"collapsed":false,"hidden":[1,2]}]""",
        )
        val removed = saved(removeSection(doc, "a"))
        assertTrue("#123456" in removed.toJson().stringify())
        val merged = saved(mergeSections(documentWith((doc.extras["sections"] as JsonValue).stringify()), listOf("a", "b")))
        assertTrue("[1,2]" in merged.toJson().stringify(), merged.toJson().stringify())
    }

    @Test
    fun aHiddenArrayIsKeptLikeTheDesktopReadsIt() {
        // The desktop takes any object (arrays too) but an array has no box size, so it is no box: none on the page.
        val doc = documentWith(
            """[{"id":"a","top":0.1,"bodyTop":0.136,"collapsed":true,"hidden":[{"x":1},"y"]},""" +
                """{"id":"b","top":0.5,"bodyTop":0.536,"collapsed":false,"hidden":null}]""",
        )
        assertNull(sectionsOf(doc).first().hidden)
        val other = saved(toggleSection(doc, "b"))
        assertEquals("""[{"x":1},"y"]""", stored(other).first()["hidden"]!!.stringify())
        // Unfolding it has nothing to put on the page; the stored value stays in the file.
        val open = saved(toggleSection(other, "a"))
        assertTrue("""[{"x":1},"y"]""" in open.toJson().stringify(), open.toJson().stringify())
    }

    @Test
    fun boxListsHoldingSomethingElseAreKept() {
        val doc = documentWith(
            """[{"id":"a","top":0.1,"bodyTop":0.136,"collapsed":true,"hidden":{"widthPx":900,"heightPx":300,"strokes":{"odd":1},""" +
                """"sections":"parked?","pictures":{"id":"p"}}},{"id":"b","top":0.5,"bodyTop":0.536,"collapsed":false,"hidden":null}]""",
        )
        val other = saved(toggleSection(toggleSection(doc, "b"), "b"))
        val text = other.toJson().stringify()
        assertTrue("\"odd\":1" in text && "parked?" in text && "{\"id\":\"p\"}" in text, text)
        val open = saved(toggleSection(other, "a"))
        val after = open.toJson().stringify()
        assertTrue("\"odd\":1" in after && "parked?" in after && "{\"id\":\"p\"}" in after, after)
    }
    @Test
    fun textBoxPlacesKeepTheirUnknownFieldsAndUnreadableEntries() {
        val doc = documentWith(
            """[{"id":"a","top":0.1,"bodyTop":0.136,"collapsed":true,"hidden":{"widthPx":900,"heightPx":300,"strokes":[],""" +
                """"textFields":[{"id":"tf-1.a","y":0.25,"futureNote":"kept"},{"id":"not a box id","y":0.5},{"id":"tf-2","y":"x"}]}},""" +
                """{"id":"b","top":0.5,"bodyTop":0.536,"collapsed":false,"hidden":null}]""",
        )
        val box = sectionsOf(doc).first().hidden!!
        assertEquals(listOf("tf-1.a"), box.textBoxes.map { it.id })
        assertEquals(setOf("tf-1.a"), hiddenSectionTextBoxIds(doc))
        // A fold elsewhere writes the folded box place back with its unknown field, and the unreadable entries.
        val other = saved(toggleSection(doc, "b"))
        val places = stored(other).first().obj("hidden")!!.array("textFields")!!.items.map { it.stringify() }
        assertEquals(listOf("""{"id":"tf-1.a","y":0.25,"futureNote":"kept"}""", """{"id":"not a box id","y":0.5}""", """{"id":"tf-2","y":"x"}"""), places)
        // Unfolding brings the box back (a move for it) and keeps what no client reads on the open section.
        val edit = toggleSectionWithPictures(other, "a", textBoxes = listOf(SheetTextBoxSpan("tf-1.a", 5.0, 5.1)))
        assertTrue("tf-1.a" in edit.textBoxMoves, edit.textBoxMoves.toString())
        assertTrue(edit.hiddenTextBoxes.isEmpty())
        val open = saved(edit.document)
        assertEquals("""{"textFields":[{"id":"not a box id","y":0.5},{"id":"tf-2","y":"x"}]}""", sectionsOf(open).first().rawHidden!!.stringify())
        // Folding again takes them into the new box.
        val folded = saved(toggleSection(open, "a"))
        assertEquals(2, sectionsOf(folded).first().hidden!!.rawTextBoxes.size)
    }

    @Test
    fun aTextBoxListHoldingSomethingElseIsKept() {
        val doc = documentWith(
            """[{"id":"a","top":0.1,"bodyTop":0.136,"collapsed":true,"hidden":{"widthPx":900,"heightPx":300,"strokes":[],"textFields":{"id":"t"}}},""" +
                """{"id":"b","top":0.5,"bodyTop":0.536,"collapsed":false,"hidden":null}]""",
        )
        val other = saved(toggleSection(toggleSection(doc, "b"), "b"))
        assertTrue("{\"id\":\"t\"}" in other.toJson().stringify(), other.toJson().stringify())
        val open = saved(toggleSection(other, "a"))
        assertTrue("{\"id\":\"t\"}" in open.toJson().stringify(), open.toJson().stringify())
    }
}
