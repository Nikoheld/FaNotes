package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class NoteSearchPanelTest {
    @Test
    fun statusLabel() {
        assertEquals("", noteSearchStatus("  ", 0, 0))
        assertEquals("Keine Treffer", noteSearchStatus("abc", 0, 0))
        assertEquals("3 / 12", noteSearchStatus("abc", 12, 2))
    }

    @Test
    fun excerptWindowFollowsTheCurrentHit() {
        assertEquals(0, noteSearchExcerptStart(0, 10))
        assertEquals(0, noteSearchExcerptStart(1, 10))
        assertEquals(3, noteSearchExcerptStart(5, 10))
        assertEquals(0, noteSearchExcerptStart(0, 0))
        assertEquals(0, noteSearchExcerptStart(7, 0))
    }

    @Test
    fun onlyTheTextFindBarDropsThePanelHeader() {
        assertFalse(editorMenuHasHeader("search", pdf = false))
        assertFalse(editorMenuHasHeader("search", pdf = true))
        assertFalse(editorMenuHasHeader("pdf-search", pdf = true))
        assertTrue(editorMenuHasHeader("tags", pdf = false))
        assertTrue(editorMenuHasHeader(null, pdf = false))
    }
}
