package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/** Android merges the raw JSON of a box, so a field of a newer app version reaches the merge (the desktop drops it). */
class NoteTextFieldPartsTest {
    private fun box(at: Int, text: String = "hello", x: Double = 0.1, extra: String = ""): JsonValue.Obj =
        parseJson("""{"id":"a","page":1,"x":$x,"y":0.2,"width":0.32,"fontSize":16,"text":"$text","updatedAt":$at$extra}""") as JsonValue.Obj

    @Test
    fun unknownFieldChangedOnTheOlderSideWithTypingOnTheNewerRefuses() {
        val base = box(100, extra = ""","link":"one"""")
        val older = box(200, extra = ""","link":"two"""")
        val newer = box(300, text = "hello world", extra = ""","link":"one"""")
        assertNull(mergeNoteTextFieldParts(base, older, newer))
        assertNull(mergeNoteTextFieldParts(base, newer, older))
    }

    @Test
    fun unknownFieldChangedOnTheNewerSideWithAMoveOnTheOlderRefuses() {
        val base = box(100)
        val older = box(200, x = 0.4)
        val newer = box(300, extra = ""","pin":true""")
        assertNull(mergeNoteTextFieldParts(base, older, newer))
        assertNull(mergeNoteTextFieldParts(base, newer, older))
    }

    @Test
    fun theSameUnknownFieldOnAllSidesMergesAndStays() {
        val extra = ""","link":{"b":2,"a":[1]}"""
        val base = box(100, extra = extra)
        val moved = box(200, x = 0.4, extra = ""","link":{"a":[1],"b":2}""")
        val typed = box(300, text = "hello world", extra = extra)
        val merged = assertNotNull(mergeNoteTextFieldParts(base, moved, typed))
        assertEquals("hello world", (merged.fields["text"] as JsonValue.Str).value)
        assertEquals(0.4, (merged.fields["x"] as JsonValue.Num).value)
        assertEquals(stable(parseJson("""{"b":2,"a":[1]}""")), stable(merged.fields["link"]))
    }

    private fun form(extra: String = "") = ""","form":{"kind":"line","x":0.1,"y":0.2,"w":0.3,"h":0.05,"size":12,"baseline":0.8$extra}"""

    @Test
    fun unknownKeyInsideFormChangedOnOneSideRefusesInBothOrders() {
        val base = box(100, extra = form(""","extra":1"""))
        val older = box(200, extra = form(""","extra":2"""))
        val newer = box(300, text = "hello world", extra = form(""","extra":1"""))
        assertNull(mergeNoteTextFieldParts(base, older, newer))
        assertNull(mergeNoteTextFieldParts(base, newer, older))
    }

    @Test
    fun sameUnknownKeyInsideFormMergesAndStays() {
        val base = box(100, extra = form(""","extra":{"b":1,"a":2}"""))
        val moved = box(200, x = 0.4, extra = form(""","extra":{"a":2,"b":1}"""))
        val typed = box(300, text = "hello world", extra = form(""","extra":{"b":1,"a":2}"""))
        for ((l, r) in listOf(moved to typed, typed to moved)) {
            val merged = assertNotNull(mergeNoteTextFieldParts(base, l, r))
            assertEquals("hello world", (merged.fields["text"] as JsonValue.Str).value)
            assertEquals(0.4, (merged.fields["x"] as JsonValue.Num).value)
            assertEquals(stable(parseJson("""{"a":2,"b":1}""")), stable((merged.fields["form"] as JsonValue.Obj).fields["extra"]))
        }
    }

    @Test
    fun formThatIsNoObjectAndDiffersRefuses() {
        val base = box(100, extra = ""","form":"a"""")
        val older = box(200, extra = ""","form":"b"""")
        val newer = box(300, text = "hello world", extra = ""","form":"a"""")
        assertNull(mergeNoteTextFieldParts(base, older, newer))
        assertNull(mergeNoteTextFieldParts(base, newer, older))
    }

    private fun both(base: JsonValue.Obj, a: JsonValue.Obj, b: JsonValue.Obj) =
        listOf(mergeNoteTextFieldParts(base, a, b), mergeNoteTextFieldParts(base, b, a))

    @Test
    fun formRemovedWhileTheOtherChangesAnUnknownKeyInsideItRefuses() {
        val base = box(100, extra = form(""","extra":1"""))
        val changed = box(200, extra = form(""","extra":2"""))
        val removedAndTyped = box(300, text = "hello world")
        val removedOnly = box(300)
        val nulled = box(300, extra = ""","form":null""")
        for (removed in listOf(removedAndTyped, removedOnly, nulled)) both(base, changed, removed).forEach { assertNull(it) }
    }

    @Test
    fun formRemovedWhileTheOtherAddsAnUnknownKeyRefuses() {
        val base = box(100, extra = form())
        val added = box(200, extra = form(""","extra":1"""))
        both(base, added, box(300)).forEach { assertNull(it) }
    }

    @Test
    fun formRemovedWhileTheOtherOnlyTypesMerges() {
        val base = box(100, extra = form(""","extra":1"""))
        val typed = box(200, text = "hello world", extra = form(""","extra":1"""))
        both(base, typed, box(300)).forEach { merged ->
            val m = assertNotNull(merged)
            assertEquals("hello world", (m.fields["text"] as JsonValue.Str).value)
            assertNull(m.fields["form"])
        }
    }

    @Test
    fun formAddedWithAnUnknownKeyWhileTheOtherTypesMerges() {
        val base = box(100)
        val added = box(200, extra = form(""","extra":1"""))
        val typed = box(300, text = "hello world")
        both(base, added, typed).forEach { merged ->
            val m = assertNotNull(merged)
            assertEquals("hello world", (m.fields["text"] as JsonValue.Str).value)
            assertNotNull((m.fields["form"] as JsonValue.Obj).fields["extra"])
        }
    }
}
