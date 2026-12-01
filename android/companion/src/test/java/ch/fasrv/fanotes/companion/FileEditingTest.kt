package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.MARKDOWN_FORMAT_ACTIONS
import ch.fasrv.fanotes.desk.applyMarkdownFormat
import ch.fasrv.fanotes.vault.NoteKind
import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull

class FileEditingTest {
    @Test
    fun theFormatBarOffersEveryCoreActionOnce() {
        val offered = markdownToolbarActions()
        assertEquals(offered.size, offered.toSet().size)
        assertEquals(MARKDOWN_FORMAT_ACTIONS.toSet(), offered.toSet())
        for (action in offered) assertNotEquals(action, "Wort", applyMarkdownFormat("Wort", 0, 4, action).text)
    }

    @Test
    fun filesGetTheEditThatFitsThem() {
        assertEquals(FileEdit.Text, fileEditFor(NoteKind.FILE, "daten.csv"))
        assertEquals(FileEdit.Text, fileEditFor(NoteKind.FILE, "Main.KT"))
        assertEquals(FileEdit.Office, fileEditFor(NoteKind.FILE, "Bericht.docx"))
        assertEquals(FileEdit.Office, fileEditFor(NoteKind.FILE, "Folien.pptx"))
        assertEquals(FileEdit.Image, fileEditFor(NoteKind.FILE, "IMG_1.heic"))
        assertEquals(FileEdit.Image, fileEditFor(NoteKind.IMAGE, "foto.png"))
        assertNull(fileEditFor(NoteKind.IMAGE, "logo.svg"))
        assertNull(fileEditFor(NoteKind.AUDIO, "lied.mp3"))
        assertNull(fileEditFor(NoteKind.VIDEO, "clip.mp4"))
        assertNull(fileEditFor(NoteKind.FILE, "archiv.zip"))
    }
}
