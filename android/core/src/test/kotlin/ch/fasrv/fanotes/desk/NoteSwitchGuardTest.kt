package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class NoteSwitchGuardTest {
    @Test
    fun routeFollowsTheNoteTheWorkWasStartedFor() {
        assertEquals(NoteEditRoute.OPEN_NOTE, noteEditRoute("A.md", "A.md"))
        assertEquals(NoteEditRoute.DISK, noteEditRoute("B.md", "A.md"))
        assertEquals(NoteEditRoute.DISK, noteEditRoute(null, "A.md"))
        assertEquals(NoteEditRoute.DROP, noteEditRoute("B.md", "A.md", canWriteDisk = false))
        assertTrue(stillOpen("A.md", "A.md"))
        assertFalse(stillOpen("B.md", "A.md"))
    }

    /** N1-AN1: an image import finishing after a note switch must land in note A's file and leave B untouched. */
    @Test
    fun importFinishingAfterANoteSwitchAttachesToTheOriginalNoteOnDisk() {
        val store = NoteStore(DirectoryVault(Files.createTempDirectory("fanotes-switch")))
        val a = store.createMarkdown("", "Alpha")
        val b = store.createMarkdown("", "Beta")
        val openA = store.readNote(a)
        store.save(openA, openA.document, "# Alpha\nText of A\n")
        val openB = store.readNote(b)
        val bText = "# Beta\nText of B\n"
        store.save(openB, openB.document, bText)

        // The import was started on A; the user opens B before the IO finishes.
        val startedFor = a
        val editorPath: String? = b
        val stored = store.storeImageWorksheet("scan.png", byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0), "image/png")
        assertEquals(NoteEditRoute.DISK, noteEditRoute(editorPath, startedFor))
        store.attachWorksheetOnDisk(startedFor, stored.id)

        val savedA = store.readNote(a)
        assertTrue(stored.id in savedA.worksheets, "worksheet is attached to A")
        assertTrue(savedA.markdown.contains("Text of A"))
        assertFalse(savedA.markdown.contains("Text of B"))
        val savedB = store.readNote(b)
        assertEquals(bText, savedB.markdown)
        assertTrue(savedB.worksheets.isEmpty())
    }

    @Test
    fun aWorksheetForTheNoteInTheSplitPaneGoesToTheSplitCopy() {
        assertEquals(NoteEditRoute.SPLIT_NOTE, noteEditRoute("B.md", "A.md", splitPath = "A.md"))
        assertEquals(NoteEditRoute.OPEN_NOTE, noteEditRoute("A.md", "A.md", splitPath = "A.md"))
        assertEquals(NoteEditRoute.DISK, noteEditRoute("B.md", "A.md", splitPath = "C.md"))
        assertEquals(NoteEditRoute.DISK, noteEditRoute("B.md", "A.md", splitPath = null))
    }

    @Test
    fun onlyAReloadAfterAnExternalChangeSkipsTheSaveBeforeOpening() {
        // New note, import, template, restore, split promotion: pending edits of the current note must be written first.
        assertTrue(savesBeforeOpen(replacesChangedFile = false))
        // Sync, conflict resolution and move reloads must never write the editor state over the newer file.
        assertFalse(savesBeforeOpen(replacesChangedFile = true))
    }
}
