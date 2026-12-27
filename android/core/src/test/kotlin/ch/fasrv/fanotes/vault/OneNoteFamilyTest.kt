package ch.fasrv.fanotes.vault

import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** A PDF nobody has written on yet has no `.famd`. A note that takes its name would put its ink on the pages of the PDF. */
class OneNoteFamilyTest {
    private val pdf = "%PDF-".encodeToByteArray()
    private val files = DirectoryVault(Files.createTempDirectory("fanotes-one-family"))
    private val store = NoteStore(files)

    private fun strokesOn(path: String) = store.readNote(path).document.strokes.size

    @Test
    fun aNewNoteDoesNotTakeTheNameOfAPdf() {
        files.write("Blatt.pdf", pdf)
        assertFailsWith<IllegalStateException> { store.createMarkdown("", "Blatt") }
        assertFalse(files.exists("Blatt.md"))
        assertFalse(files.exists("Blatt.famd"))
        files.write("Alt.markdown", "a\n".encodeToByteArray())
        assertFailsWith<IllegalStateException> { store.createMarkdown("", "Alt") }
    }

    @Test
    fun aRenamedNoteDoesNotPutItsInkOnAPdf() {
        files.write("Blatt.pdf", pdf)
        store.createInkNote("", "Notiz")
        assertFailsWith<IllegalArgumentException> { store.rename("Notiz.md", "Blatt") }
        assertEquals(0, strokesOn("Blatt.pdf"))
        assertEquals(1, strokesOn("Notiz.md"))
    }

    @Test
    fun aMovedNoteDoesNotPutItsInkOnAPdf() {
        files.mkdir("Schule")
        files.write("Schule/Blatt.pdf", pdf)
        store.createInkNote("", "Blatt")
        val moved = store.moveEntry("Blatt.md", "Schule")
        assertEquals(0, strokesOn("Schule/Blatt.pdf"), "strokes of the note on the PDF")
        assertEquals("Schule/Blatt 2.md", moved)
        assertEquals(1, strokesOn("Schule/Blatt 2.md"))
    }

    @Test
    fun handwritingOnItsOwnDoesNotBecomeTheInkOfAPdf() {
        files.mkdir("Schule")
        files.write("Schule/Blatt.pdf", pdf)
        store.createInkNote("", "Blatt")
        files.delete("Blatt.md")
        assertEquals("Schule/Blatt 2.famd", store.moveEntry("Blatt.famd", "Schule"))
        assertEquals(0, strokesOn("Schule/Blatt.pdf"))
        files.write("Schule/Heft.pdf", pdf)
        assertFailsWith<IllegalArgumentException> { store.rename("Schule/Blatt 2.famd", "Heft") }
        assertTrue(files.exists("Schule/Blatt 2.famd"))
    }

    @Test
    fun aPdfDoesNotTakeTheNameOfANote() {
        files.mkdir("Schule")
        files.write("Schule/Blatt.markdown", "a\n".encodeToByteArray())
        files.write("Blatt.pdf", pdf)
        assertEquals("Schule/Blatt 2.pdf", store.moveEntry("Blatt.pdf", "Schule"))
        assertFailsWith<IllegalArgumentException> { store.rename("Schule/Blatt 2.pdf", "Blatt") }
    }

    @Test
    fun aNumberIsAddedAtEveryOtherDoor() {
        files.write("Blatt.pdf", pdf)
        assertEquals("Blatt 2.md", store.createUniqueMarkdown("", "Blatt"))
        assertEquals("Blatt 3.md", store.importMarkdownNote("", "Blatt.md", "a\n"))
        assertEquals("Blatt 4.md", store.importFile("", "Blatt.md", "a\n".byteInputStream(), 100))
        files.write("Heft Kopie.pdf", pdf)
        store.createInkNote("", "Heft")
        val copy = store.duplicateNote("Heft.md")
        assertEquals("Heft Kopie 2.md", copy)
        assertEquals(1, strokesOn(copy))
        assertEquals(0, strokesOn("Blatt.pdf") + strokesOn("Heft Kopie.pdf"))
    }

    @Test
    fun anImportedPdfDoesNotShowTheInkOfANote() {
        store.createInkNote("", "Blatt")
        val before = files.read("Blatt.famd")!!
        assertEquals("Blatt 2.pdf", store.importUniquePdf("", "Blatt.pdf", pdf))
        assertEquals("Blatt 3.pdf", store.importFile("", "Blatt.pdf", pdf.inputStream(), 100))
        assertContentEquals(before, files.read("Blatt.famd"))
        assertEquals(0, strokesOn("Blatt 2.pdf") + strokesOn("Blatt 3.pdf"))
    }

    @Test
    fun aNoteFromTheTrashDoesNotPutItsInkOnThePdfThatHasItsName() {
        for ((name, taken) in listOf("Blatt" to "Blatt.pdf", "Heft" to "heft.pdf", "\u00dcbung" to "U\u0308bung.pdf")) {
            store.createInkNote("", name)
            val item = store.trashEntry("$name.md", "id-$name".replace("\u00dc", "u"), "2026-12-26T10:00:00.000Z")
            files.write(taken, pdf)
            val back = store.restoreTrash(item.id)
            assertEquals(0, strokesOn(taken), "strokes of the note on the PDF")
            assertEquals("$name 2.md", back)
            assertEquals(1, strokesOn(back))
        }
    }

    @Test
    fun capitalsAndTheTwoWaysToWriteAnUmlautMakeNoOtherName() {
        files.write("BLATT.PDF", pdf)
        files.write("U\u0308bung.pdf", pdf)
        assertFailsWith<IllegalStateException> { store.createMarkdown("", "Blatt") }
        assertFailsWith<IllegalStateException> { store.createMarkdown("", "\u00dcbung") }
        assertEquals("\u00fcbung 2.md", store.createUniqueMarkdown("", "\u00fcbung"))
        store.createInkNote("", "Notiz")
        assertFailsWith<IllegalArgumentException> { store.rename("Notiz.md", "blatt") }
        assertFailsWith<IllegalArgumentException> { store.rename("Notiz.md", "\u00dcbung") }
        assertEquals(1, strokesOn("Notiz.md"))
    }

    /** The rule keeps other notes away, not the note itself and not files that hold no ink. */
    @Test
    fun aNoteCanChangeItsOwnCapitalsAndAPictureMayHaveItsName() {
        store.createInkNote("", "blatt")
        assertEquals("Blatt.md", store.rename("blatt.md", "Blatt"))
        assertEquals(1, strokesOn("Blatt.md"))
        assertFalse(files.exists("blatt.famd"))
        files.write("Bild.png", byteArrayOf(1))
        assertEquals("Blatt.png", store.rename("Bild.png", "Blatt"))
        store.createMarkdown("Neu", "Erste")
        assertTrue(files.exists("Neu/Erste.md"))
    }

    @Test
    fun aPdfAndANoteThatShareInkAlreadyStayAsTheyAre() {
        store.createInkNote("", "Blatt")
        files.write("Blatt.pdf", pdf)
        val before = files.walkFiles().associate { it.path to files.read(it.path)!!.toList() }
        store.readNote("Blatt.pdf")
        store.readNote("Blatt.md")
        assertEquals(before, files.walkFiles().associate { it.path to files.read(it.path)!!.toList() })
        // The way out by hand: the note takes its ink along, the PDF stays without.
        store.rename("Blatt.md", "Notiz")
        assertEquals(1, strokesOn("Notiz.md"))
        assertEquals(0, strokesOn("Blatt.pdf"))
    }
}
