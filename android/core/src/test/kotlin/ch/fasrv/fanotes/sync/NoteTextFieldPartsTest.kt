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
}
