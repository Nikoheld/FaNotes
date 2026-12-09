package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.stringify
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

class NoteLinksTest {
    @Test
    fun symbolAndTextStayDistinctAndPdfPageStaysLocal() {
        assertTrue(NOTE_LINK_STYLES.map { it.id }.containsAll(listOf("symbol", "text", "symbol-text")))
        assertNotEquals(noteLinkAppearanceToken("symbol"), noteLinkAppearanceToken("text"))
        val symbol = placeNewNoteLink(
            sourcePath = "Faecher/Skript.pdf",
            targetPath = "Faecher/Skript · Notiz.md",
            page = 2,
            x = 0.4,
            y = 0.5,
            style = "symbol",
            id = "nl-style-symbol",
        )
        val text = restyleNoteLink(symbol.copy(id = "nl-style-text"), "text")
        assertEquals("symbol", symbol.style)
        assertEquals("text", text.style)
        assertEquals("symbol", noteLinkAppearanceToken(symbol.style))
        assertEquals("text", noteLinkAppearanceToken(text.style))

        val frames = listOf(
            PageFrame(1, 0.0, 1130.0, 800.0),
            PageFrame(3, 2480.0, 1130.0, 800.0),
        )
        val sheetY = (2480.0 + 0.17 * 1130.0) / 3700.0
        val hit = noteLinkPointOnSheet(0.81, sheetY, frames, 800.0, 3700.0)
        assertEquals(3, hit.page)
        assertEquals(0.81, hit.x, 1e-9)
        assertEquals(0.17, hit.y, 1e-9)
        val markdown = noteLinkPointOnSheet(0.22, 0.41, emptyList(), 800.0, 3700.0)
        assertEquals(1, markdown.page)
        val placed = placeNewNoteLink("Faecher/Mechanik.md", "Faecher/Mechanik · Notiz.md", markdown.page, markdown.x, markdown.y, "symbol", id = "nl-md-place")
        assertEquals(1, placed.page)
        assertEquals("Faecher/Mechanik · Notiz.md", activateNoteLink(placed))
    }

    @Test
    fun removingOneLinkKeepsTheOther() {
        val keep = placeNewNoteLink("Faecher/Skript.pdf", "Faecher/Skript · Notiz.md", 1, 0.2, 0.3, "symbol", id = "nl-keep")
        val drop = placeNewNoteLink("Faecher/Skript.pdf", "Faecher/Skript · Notiz-2.md", 2, 0.8, 0.4, "text", id = "nl-drop")
        val remaining = removeNoteLink(listOf(keep, drop), drop.id)
        assertEquals(listOf("nl-keep"), remaining.map { it.id })
        assertEquals(emptyList(), removeNoteLink(remaining, keep.id))
        assertFailsWith<NoteLinkException> { removeNoteLink(listOf(keep), "nl-missing") }
        assertFailsWith<NoteLinkException> { removeNoteLink(listOf(keep), "") }
        assertTrue(noteLinkDeleteKey(pressed = true, textEntryFocused = false, linkSelected = true))
        assertFalse(noteLinkDeleteKey(pressed = true, textEntryFocused = true, linkSelected = true))
        assertFalse(noteLinkDeleteKey(pressed = false, textEntryFocused = false, linkSelected = true))
        assertFalse(noteLinkDeleteKey(pressed = true, textEntryFocused = false, linkSelected = false))
    }

    /**
     * Desktop writes an additive sheet basis (`aspect`) on links of typed notes. This build must read such a
     * note, and a plain famd round trip (saving the note for anything else) keeps the field as it is. Moving,
     * placing or deleting a link here writes the list again from [NoteLinkMark], which has no basis: the links
     * then read their y against the current sheet, as before the basis existed.
     */
    @Test
    fun aLinkWithADesktopSheetBasisStillReads() {
        val json = """[{"id":"nl-basis","sourcePath":"Lang.famd","targetPath":"Anfang.md","page":1,"x":0.8,"y":0.06,"style":"symbol","label":"Zum Anfang","aspect":4.991334,"appearance":"symbol"}]"""
        val links = parseNoteLinks(ch.fasrv.fanotes.json.parseJson(json) as ch.fasrv.fanotes.json.JsonValue.Arr)
        assertEquals(1, links.size)
        assertEquals("nl-basis", links[0].id)
        assertEquals(0.8, links[0].x, 1e-12)
        assertEquals(0.06, links[0].y, 1e-12)
        assertFalse(noteLinksJson(links).stringify().contains("aspect"))

        val payload = ch.fasrv.fanotes.famd.emptyFamdPayload("2026-12-01T00:00:00.000Z")
        payload.put("noteLinks", ch.fasrv.fanotes.json.parseJson(json))
        val text = ch.fasrv.fanotes.famd.serializeFamd("# Lang\n", payload)
        val reread = ch.fasrv.fanotes.famd.parseFamd(text).payload
        assertTrue(reread?.array("noteLinks")?.stringify()?.contains("\"aspect\":4.991334") == true)
        assertEquals(1, parseNoteLinkMarks(reread).size)
    }

    @Test
    fun aSecondLinkedNoteFromTheSameSourceGetsANumberedNameInsteadOfThrowing() {
        val root = java.nio.file.Files.createTempDirectory("fanotes-linked")
        val store = ch.fasrv.fanotes.vault.NoteStore(ch.fasrv.fanotes.vault.DirectoryVault(root))
        val first = createLinkedNote(store, "Faecher/Skript.pdf")
        val second = createLinkedNote(store, "Faecher/Skript.pdf")
        assertEquals("Faecher/Skript · Notiz.md", first)
        assertEquals("Faecher/Skript · Notiz 2.md", second)
    }
}
