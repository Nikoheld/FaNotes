package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.ink.InkFrameGolden
import ch.fasrv.fanotes.ink.PdfInkPage
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Text boxes placed, edited, moved, resized, restyled and deleted from the phone, with the desktop's rules. */
class NoteTextFieldEditorTest {
    private val now = 1_780_000_000_000L

    private fun payload(): JsonValue.Obj = parseJson(
        """{"schema":"fanotes-famd-v1","noteLinks":[{"id":"l1","x":0.1}],"annotations":[{"kind":"terms","list":["a"]}],
           |"futureKey":{"keep":true},"textFields":[{"id":"tf-old","page":2,"x":0.1,"y":0.2,"width":0.3,"fontSize":14,"text":"alt","updatedAt":1700000000000}]}""".trimMargin(),
    ) as JsonValue.Obj

    /** Two A4 pages in the desktop column of a 1114 px sheet. */
    private val pdfPages = listOf(
        PdfInkPage(0, 19.0, 818.0, 818.0 * 842 / 595 - 2, 148.0),
        PdfInkPage(1, 19.0 + 820.0 * 842 / 595 + 16, 818.0, 818.0 * 842 / 595 - 2, 148.0),
    )

    @Test
    fun boxesSitWhereTheGoldenFixtureSaysOnBothSheetKinds() {
        for (case in InkFrameGolden.cases.filter { it.string("kind") == "textbox" }) {
            val ink = case.obj("ink")!!
            val width = ink.double("sourceWidth")!!
            val height = ink.double("sourceHeight")!!
            val frames = case.array("frames")!!.items.map { it as JsonValue.Obj }
            val surface = if (frames.isEmpty()) NoteTextFieldSurface.sheet(width, height) else NoteTextFieldSurface.pdf(
                frames.map { PdfInkPage(it.double("page")!!.toInt() - 1, it.double("top")!!, it.double("width")!!, it.double("height")!!, it.double("left")!!) },
                width, height, 1.0,
            )
            val field = parseNoteTextFields(JsonValue.Arr(mutableListOf(case.obj("field")!!))).single()
            val box = assertNotNull(surface.box(field))
            val expect = case.obj("expect")!!
            assertEquals(expect.double("xPx")!!, box.left, 1e-6, case.string("id"))
            assertEquals(expect.double("yPx")!!, box.top, 1e-6, case.string("id"))
        }
    }

    @Test
    fun fontAndWidthFollowTheDesktopScaling() {
        val field = NoteTextField("tf-a", 1, 0.25, 0.5, 0.05, "x", 20)
        // A PDF page element 560 px wide (column 560): font 20 * 560 / 820, width at least 96 px.
        val narrow = NoteTextFieldSurface.pdf(listOf(PdfInkPage(0, 19.0, 558.0, 700.0, 528.0)), 1614.0, 3915.0, 1.0)
        val box = assertNotNull(narrow.box(field))
        assertEquals(20.0 * 560 / 820, box.fontPx, 1e-9)
        assertEquals(96.0, box.width, 1e-9)
        assertEquals(560.0, box.pageWidth, 1e-9)
        assertEquals(528.0 + 0.25 * 558, box.left, 1e-9)
        // A Markdown sheet: font in sheet px, width a fraction of the sheet.
        val sheet = NoteTextFieldSurface.sheet(900.0, 1800.0)
        val wide = assertNotNull(sheet.box(field.copy(width = 0.4)))
        assertEquals(20.0, wide.fontPx)
        assertEquals(360.0, wide.width, 1e-9)
        // A box on a page that is not laid out is not shown.
        assertNull(narrow.box(field.copy(page = 7)))
    }

    @Test
    fun placeEditMoveResizeStyleDeleteKeepEverythingElseInThePayload() {
        val start = payload()
        val editor = NoteTextFieldEditor(start)
        val surface = NoteTextFieldSurface.pdf(pdfPages, 1114.0, 2400.0, 1.0)
        val placed = assertNotNull(editor.place(surface, 148.0 + 0.5 * 818, 19.0 + 100.0, fontSize = 20, now = now))
        assertEquals(1, placed.page)
        assertEquals(0.5, placed.x, 1e-9)
        assertNull(placed.aspect)
        assertEquals(20, placed.fontSize)
        assertEquals(now, placed.updatedAt)
        assertTrue(editor.setText(placed.id, "Hallo **Welt**", now + 1))
        // Dragged by its middle onto page 2.
        val box = assertNotNull(surface.box(editor.field(placed.id)!!))
        val grab = assertNotNull(surface.grab(editor.field(placed.id)!!, box.left + 10, box.top + 5))
        val target = assertNotNull(surface.moveTarget(grab, 148.0 + 0.2 * 818 + 10, pdfPages[1].top + 0.3 * pdfPages[1].height + 5))
        assertTrue(editor.move(placed.id, target, surface, now + 2))
        val moved = editor.field(placed.id)!!
        assertEquals(2, moved.page)
        assertEquals(0.2, moved.x, 1e-6)
        assertEquals(0.3, moved.y, 1e-6)
        assertNull(moved.aspect)
        val width = surface.resizedWidth(moved, moved.width, 0.9 * 820)
        assertEquals(0.98 - moved.x, width, 1e-9)
        assertTrue(editor.resize(placed.id, width, now + 3))
        assertEquals(0.78, editor.field(placed.id)!!.width, 1e-9)
        assertTrue(editor.restyle(placed.id, fontSize = 32, setColor = true, color = "#2563C9", bold = true, now = now + 4))
        val styled = editor.field(placed.id)!!
        assertEquals(32, styled.fontSize)
        assertEquals("#2563c9", styled.color)
        assertTrue(styled.bold)
        assertEquals(now + 4, styled.updatedAt)

        val written = start.deepCopyObj()
        editor.writeInto(written)
        val reread = parseNoteTextFields(written.array("textFields"))
        assertEquals(editor.fields, reread)
        for (key in listOf("noteLinks", "annotations", "futureKey", "schema")) assertEquals(start.fields[key]!!.stringify(), written.fields[key]!!.stringify(), key)

        assertTrue(editor.delete(placed.id, now + 5))
        assertNull(editor.field(placed.id))
        editor.writeInto(written)
        val tombstones = parseNoteTextFieldTombstones(written.array("textFieldTombstones"))
        assertEquals(placed.id, tombstones.single().id)
        assertEquals(now + 5, tombstones.single().deletedAt)
        assertEquals(listOf("tf-old"), parseNoteTextFields(written.array("textFields")).map { it.id })
    }

    @Test
    fun everyDesktopSizeColourAndBoldSurvivesTheFile() {
        val editor = NoteTextFieldEditor(JsonValue.Obj())
        val surface = NoteTextFieldSurface.sheet(900.0, 1800.0)
        val field = assertNotNull(editor.place(surface, 90.0, 360.0, NOTE_TEXT_FIELD_FONT, now))
        assertEquals(1800.0 / 900.0, field.aspect)
        var stamp = now
        for (size in NOTE_TEXT_FIELD_FONT_SIZES) for (color in NOTE_TEXT_FIELD_COLORS) for (bold in listOf(true, false)) {
            stamp += 1
            editor.restyle(field.id, fontSize = size, setColor = true, color = color.value, bold = bold, now = stamp)
            val written = JsonValue.Obj()
            editor.writeInto(written)
            val back = parseNoteTextFields(written.array("textFields")).single()
            assertEquals(size, back.fontSize)
            assertEquals(color.value, back.color)
            assertEquals(bold, back.bold)
        }
        // Moving on a Markdown sheet records the sheet's basis; a task box ticks.
        val grab = assertNotNull(surface.grab(editor.field(field.id)!!, 100.0, 370.0))
        assertTrue(editor.move(field.id, assertNotNull(surface.moveTarget(grab, 460.0, 910.0)), surface, stamp + 1))
        assertEquals(2.0, editor.field(field.id)!!.aspect)
        editor.setText(field.id, "- [ ] lernen", stamp + 2)
        assertTrue(editor.toggleTask(field.id, 1, stamp + 3))
        assertEquals("- [x] lernen", editor.field(field.id)!!.text)
    }

    @Test
    fun theLimitHoldsAndAGrowKeepsBoxesOnThePaper() {
        val many = JsonValue.Arr((1..NOTE_TEXT_FIELD_LIMIT).map {
            parseJson("""{"id":"tf-$it","page":1,"x":0.1,"y":0.1,"width":0.3,"fontSize":16,"text":"$it"}""")
        }.toMutableList())
        val full = NoteTextFieldEditor(JsonValue.Obj().also { it.put("textFields", many) })
        assertTrue(full.full)
        assertNull(full.place(NoteTextFieldSurface.sheet(900.0, 1800.0), 10.0, 10.0, 16, now))

        val editor = NoteTextFieldEditor(JsonValue.Obj())
        val surface = NoteTextFieldSurface.sheet(900.0, 1800.0)
        val box = assertNotNull(editor.place(surface, 90.0, 360.0, 16, now))
        val before = assertNotNull(surface.box(box))
        // The sheet grew by 144 px at the top and 200 px at the left: the box stays on the same paper.
        assertTrue(editor.afterGrow(900.0, 1800.0, 1100.0, 1944.0, 200.0, 144.0))
        val after = assertNotNull(NoteTextFieldSurface.sheet(1100.0, 1944.0).box(editor.field(box.id)!!))
        assertEquals(before.left + 200, after.left, 1e-6)
        assertEquals(before.top + 144, after.top, 1e-2)
        assertFalse(editor.afterGrow(1100.0, 1944.0, 1100.0, 1944.0, 0.0, 0.0))
    }

    @Test
    fun editsMadeWhileASaveRanSurviveTheMergedResult() {
        val editor = NoteTextFieldEditor(payload())
        val surface = NoteTextFieldSurface.sheet(900.0, 1800.0)
        val mine = assertNotNull(editor.place(surface, 90.0, 90.0, 16, now))
        editor.setText(mine.id, "eins", now + 1)
        val sent = editor.fields
        val savedPayload = JsonValue.Obj()
        editor.writeInto(savedPayload)
        // Another device's box arrived with the merge; meanwhile this device typed on.
        val theirs = NoteTextField("tf-theirs", 1, 0.5, 0.5, 0.3, "zwei", 16, updatedAt = now)
        savedPayload.put("textFields", noteTextFieldsJson(sent + theirs))
        editor.setText(mine.id, "eins und mehr", now + 2)
        editor.saved(sent, savedPayload)
        assertEquals(setOf("tf-old", mine.id, "tf-theirs"), editor.fields.map { it.id }.toSet())
        assertEquals("eins und mehr", editor.field(mine.id)!!.text)
        assertEquals("zwei", editor.field("tf-theirs")!!.text)
        assertEquals(sent + theirs, editor.base)
    }

    private fun JsonValue.Obj.deepCopyObj(): JsonValue.Obj = parseJson(stringify()) as JsonValue.Obj

    @Test
    fun boxesOnDesktopSidePagesAreNeitherShownNorChanged() {
        val side = NoteTextField("tf-side", 1, 0.2, 0.3, 0.4, "neben dem PDF", 18, updatedAt = 1_700_000_000_000L, side = true)
        val payload = JsonValue.Obj().also { it.put("textFields", noteTextFieldsJson(listOf(side))) }
        val editor = NoteTextFieldEditor(payload)
        val pdf = NoteTextFieldSurface.pdf(pdfPages, 1114.0, 2400.0, 1.0)
        assertNull(pdf.box(side))
        assertNull(NoteTextFieldSurface.sheet(900.0, 1800.0).box(side))
        assertNull(pdf.grab(side, 300.0, 300.0))
        assertFalse(editor.setText(side.id, "anders", now))
        assertFalse(editor.move(side.id, NoteLinkPoint(2, 0.5, 0.5), pdf, now))
        assertFalse(editor.resize(side.id, 0.6, now))
        assertFalse(editor.restyle(side.id, fontSize = 32, setColor = true, color = "#c62f4a", bold = true, now = now))
        assertFalse(editor.toggleTask(side.id, 1, now))
        assertFalse(editor.delete(side.id, now))
        assertFalse(editor.afterGrow(900.0, 1800.0, 1100.0, 1944.0, 200.0, 144.0))
        assertEquals(listOf(side), editor.fields)
        assertTrue(editor.tombstones.isEmpty())
        assertEquals(1, noteTextFieldsOnSidePages(editor.fields))
    }

    @Test
    fun aBoxOnASheetThatHasGrownIsDraggedFromWhereItIsDrawn() {
        // Written on a sheet as high as wide; the sheet is three times as high now.
        val field = NoteTextField(id = "a", page = 1, x = 0.1, y = 0.6, width = 0.3, text = "Text", fontSize = 16, aspect = 1.0)
        val surface = NoteTextFieldSurface.sheet(1000.0, 3000.0)
        val box = assertNotNull(surface.box(field))
        assertEquals(600.0, box.top, 1e-6)
        val target = assertNotNull(surface.moveTarget(assertNotNull(surface.grab(field, 110.0, 605.0)), 210.0, 655.0))
        assertEquals(200.0, target.x * 1000, 1e-6)
        assertEquals(650.0, target.y * 3000, 1e-6)
    }
}
