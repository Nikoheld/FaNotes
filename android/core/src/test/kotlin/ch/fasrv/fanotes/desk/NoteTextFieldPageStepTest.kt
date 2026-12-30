package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.insertSection
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.toggleSectionWithPictures
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.sync.mergeNoteStrict
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** [NoteTextFieldEditor.withBoxes] and [NoteTextFieldEditor.putBack]: what an undo or redo of a page step does to text boxes. Made-up boxes. */
class NoteTextFieldPageStepTest {
    private fun box(id: String, y: Double, text: String = id) = NoteTextField(id, 1, 0.3, y, 0.3, text, 16, updatedAt = 1_780_000_000_000L, aspect = 1.4)
    private fun payload(boxes: List<NoteTextField>) = writeNoteTextFields(emptyFamdPayload(isoNow(0)), boxes)
    private fun editor(vararg boxes: NoteTextField) = NoteTextFieldEditor(payload(boxes.toList()))

    @Test fun onlyThePlaceIsTakenAndNoBoxComesOrGoes() {
        val side = box("side", 0.4).copy(side = true)
        val editor = editor(box("a", 0.1), box("b", 0.2), side)
        val moved = editor.withBoxes(listOf(
            box("a", 0.5, "old text").copy(page = 2, x = 0.1, width = 0.5, aspect = 2.0, fontSize = 40, color = "#c62f4a", bold = true, updatedAt = 5L),
            box("unknown", 0.7), side.copy(y = 0.9),
        ))
        assertTrue(moved)
        assertEquals(listOf(box("a", 0.5).copy(page = 2, x = 0.1, width = 0.5, aspect = 2.0), box("b", 0.2), side), editor.fields)
        assertFalse(editor.withBoxes(emptyList()))
        assertFalse(editor.withBoxes(editor.fields))
        assertEquals(3, editor.fields.size)
    }

    @Test fun aPlaceThatIsNoneLeavesTheBox() {
        val editor = editor(box("a", 0.1))
        for (bad in listOf(box("a", Double.NaN), box("a", 1.2), box("a", -0.1), box("a", 0.2).copy(x = Double.POSITIVE_INFINITY), box("a", 0.2).copy(width = 0.0), box("a", 0.2).copy(aspect = 0.0), box("a", 0.2).copy(page = 0)))
            assertFalse(editor.withBoxes(listOf(bad)), "$bad")
        assertEquals(listOf(box("a", 0.1)), editor.fields)
    }

    @Test fun aBoxPutBackIsTheSameAndNewerThanItsDelete() {
        val editor = editor(box("a", 0.1), box("b", 0.2))
        assertFalse(editor.putBack(box("a", 0.5)), "it is there")
        assertTrue(editor.delete("a", now = 1_790_000_000_000L))
        val dead = editor.tombstones.single().deletedAt
        // The clock of the device went back since.
        assertTrue(editor.putBack(box("a", 0.1), now = 1_000L))
        assertEquals(box("a", 0.1), editor.field("a")!!.copy(updatedAt = 1_780_000_000_000L))
        assertTrue(editor.field("a")!!.updatedAt!! > dead)
        assertEquals(emptyList(), editor.tombstones)
    }

    @Test fun aFullNoteTakesNoBoxBackAndSaysSo() {
        val editor = editor(*Array(NOTE_TEXT_FIELD_LIMIT) { box("t$it", 0.5) })
        val gone = editor.field("t7")!!
        assertTrue(editor.delete("t7"))
        val placed = editor.place(NoteTextFieldSurface.sheet(900.0, 1260.0), 10.0, 10.0, 16)!!
        val tombstones = editor.tombstones
        assertFalse(editor.putBack(gone))
        assertEquals(NOTE_TEXT_FIELD_LIMIT, editor.fields.size)
        assertEquals(tombstones, editor.tombstones, "still deleted for every other device")
        editor.delete(placed.id)
        assertTrue(editor.putBack(gone))
    }

    // ---- two devices -----------------------------------------------------------------------------------------------------------

    /** A note as its file, and the device that has it open. */
    private class Device(bytes: ByteArray) {
        val note = parseFamd(bytes.decodeToString())
        val ink = InkSession(parseInkDocument(note.payload!!.obj("ink")!!, "Page", "blank", isoNow(0)))
        val boxes = NoteTextFieldEditor(note.payload!!)
        fun save(): ByteArray {
            val payload = JsonValue.Obj(LinkedHashMap(note.payload!!.fields))
            payload.put("ink", ink.document.toJson())
            boxes.writeInto(payload)
            return serializeFamd(note.markdown, payload).encodeToByteArray()
        }
        fun px(id: String) = boxes.field(id)!!.let { Math.round(noteTextFieldTopPx(it, ink.document.sourceWidth, ink.document.sourceHeight)) }
    }

    private fun start(): ByteArray {
        val stroke = { y: Double -> InkStroke((0..4).map { StrokePoint(0.3 + it * 0.01, y, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 3.0, true, "#202333") }
        val doc = insertSection(insertSection(newInkDocument("Page", "blank", isoNow(0)).copy(strokes = listOf(stroke(0.2), stroke(0.8))), 0.6), 0.1)
        return serializeFamd("Text\n", payload(listOf(box("low", 0.9, "Zellen"), box("in", 0.3, "drin"))).also { it.put("ink", doc.toJson()) }).encodeToByteArray()
    }

    /** A folds and it is synced; B types in a box; A takes the fold back; synced both ways round. */
    @Test fun thePlacesAfterTheUndoWinOnBothDevicesAndTheTextTypedMeanwhileStays() {
        val first = start()
        val a = Device(first)
        val places = listOf("low", "in").associateWith(a::px)
        val before = a.boxes.fields
        val doc = a.ink.document
        val fold = toggleSectionWithPictures(doc, sectionsOf(doc).first().id, textBoxes = sectionTextBoxSpans(before, doc.sourceWidth, doc.sourceHeight))
        a.ink.pageStep(fold.document)
        assertTrue(a.boxes.afterSectionMoves(fold.textBoxMoves, fold.document.sourceWidth, fold.document.sourceHeight))
        assertTrue(a.px("low") < places["low"]!!)
        val folded = a.save()

        val b = Device(folded)
        assertTrue(b.boxes.setText("low", "Zellen und Gewebe", now = 1_795_000_000_000L))
        val typed = b.save()

        assertTrue(a.ink.undo())
        assertTrue(a.boxes.withBoxes(before))
        assertEquals("Zellen", a.boxes.field("low")!!.text)
        val undone = a.save()

        for ((mine, theirs) in listOf(undone to typed, typed to undone)) {
            val merged = Device(mergeNoteStrict(folded, mine, theirs)!!)
            assertEquals("Zellen und Gewebe", merged.boxes.field("low")!!.text)
            assertEquals(places, listOf("low", "in").associateWith(merged::px))
            assertEquals(listOf(false, false), sectionsOf(merged.ink.document).map { it.collapsed })
            assertEquals(2, merged.ink.document.strokes.size)
        }
    }

    /** The undo of a dissolve deletes its title's box, the redo brings it back: also past the tombstone the sync has spread. */
    @Test fun aBoxPutBackComesBackOnTheOtherDeviceToo() {
        val first = start()
        val a = Device(first)
        val gone = a.boxes.field("in")!!
        assertTrue(a.boxes.delete("in"))
        val deleted = a.save()
        assertEquals(null, Device(mergeNoteStrict(first, first, deleted)!!).boxes.field("in"))
        val again = Device(deleted)
        assertTrue(again.boxes.putBack(gone))
        val back = again.save()
        val other = Device(deleted).also { it.boxes.setText("low", "getippt") }.save()
        for ((mine, theirs) in listOf(back to other, other to back)) {
            val merged = Device(mergeNoteStrict(deleted, mine, theirs)!!)
            assertEquals("drin", merged.boxes.field("in")!!.text)
            assertEquals("getippt", merged.boxes.field("low")!!.text)
        }
    }
}
