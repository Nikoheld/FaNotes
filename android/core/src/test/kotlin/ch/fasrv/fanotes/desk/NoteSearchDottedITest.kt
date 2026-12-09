package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals

class NoteSearchDottedITest {
    @Test fun replaceAllAfterADottedCapitalIKeepsEveryOffsetAligned() {
        val content = "İstanbul und foo und Foo"
        assertEquals("İstanbul und bar und bar", replaceAllNoteMatches(content, "foo", "bar"))
        assertEquals(listOf(content.indexOf("foo"), content.indexOf("Foo")), searchNoteText(content, "foo").map { it.start })
    }
}
