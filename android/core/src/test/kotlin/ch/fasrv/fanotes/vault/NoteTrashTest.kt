package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.NoteLinkMark
import ch.fasrv.fanotes.desk.dropFolderColors
import ch.fasrv.fanotes.desk.noteLinksJson
import ch.fasrv.fanotes.desk.parseNoteLinkMarks
import ch.fasrv.fanotes.famd.safeWorksheetSource
import ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.ink.StrokePoint
import java.nio.file.Files
import java.time.LocalDate
import java.time.LocalTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class NoteTrashTest {
    @Test
    fun trashingANoteHidesItAndRestoreBringsTheInkBack() {
        val (vault, store) = vault("fanotes-trash")
        val path = store.createMarkdown("Math", "Algebra")
        val note = store.readNote(path)
        val session = ch.fasrv.fanotes.ink.InkSession(note.document)
        session.beginStroke()
        session.addSample(StrokePoint(0.2, 0.3, 1.0, 0.8, 0.0, 0.0, "pen"))
        session.endStroke(ch.fasrv.fanotes.ink.StrokeStyle(color = "#2457d6"), "2026-10-16T12:00:00.000Z")
        store.save(note, session.document, "Eine Zeile\n")
        val inkId = store.readNote(path).inkId
        val item = store.trashEntry(path, "note-1", "2026-10-16T12:00:00.000Z")
        assertEquals("Algebra", item.name)
        assertEquals(listOf("note-1"), store.listTrash().map { it.id })
        assertFalse(vault.exists(path))
        // The ink asset stays, another note may need it; the trash has a copy.
        assertTrue(vault.exists(".fanotes/assets/$inkId.json"))
        assertTrue(vault.exists(".fanotes/trash/note-1/.fanotes/assets/$inkId.json"))
        assertTrue(vault.exists(".fanotes/trash/note-1/$path"))
        assertTrue(noteNames(store).none { it == "Algebra" })
        val restored = store.restoreTrash("note-1")
        assertEquals(path, restored)
        val again = store.readNote(restored)
        assertTrue(again.markdown.contains("Eine Zeile"))
        assertEquals(inkId, again.inkId)
        assertEquals("#2457d6", again.document.strokes.single().color)
        assertTrue(vault.exists(".fanotes/assets/$inkId.json"))
        assertTrue(store.listTrash().isEmpty())
    }

    @Test
    fun aTakenNameComesBackBesideTheNewNote() {
        val (_, store) = vault("fanotes-trash-clash")
        val path = store.createMarkdown("", "Lecture")
        store.trashEntry(path, "note-2", "2026-10-16T12:00:00.000Z")
        store.createMarkdown("", "Lecture")
        val restored = store.restoreTrash("note-2")
        assertEquals("Lecture 2.md", restored)
        assertEquals(listOf("Lecture", "Lecture 2"), store.tree().map { it.name }.sorted())
    }

    @Test
    fun aFolderRoundTripsAndEmptyingRemovesIt() {
        val (vault, store) = vault("fanotes-trash-folder")
        store.createFolder("", "Schule")
        store.createMarkdown("Schule", "Aufgabe")
        store.trashEntry("Schule", "folder-1", "2026-10-16T12:00:00.000Z")
        assertTrue(store.tree().none { it.name == "Schule" })
        assertFalse(vault.exists("Schule/Aufgabe.md"))
        store.restoreTrash("folder-1")
        assertEquals(listOf("Aufgabe"), store.tree().single { it.name == "Schule" }.children.map { it.name })
        store.trashEntry("Schule", "folder-2", "2026-10-16T12:05:00.000Z")
        store.emptyTrash()
        assertTrue(store.listTrash().isEmpty())
        assertTrue(store.tree().none { it.name == "Schule" })
        assertFalse(vault.exists("Schule/Aufgabe.md"))
        store.purgeTrash("missing")
        assertFailsWith<IllegalArgumentException> { store.restoreTrash("folder-2") }
    }

    @Test
    fun restoringADottedFolderKeepsTheClashSuffix() {
        val (vault, store) = vault("fanotes-trash-dotted")
        store.createFolder("", "2026.10")
        val path = store.createInkNote("2026.10", "Aufgabe")
        val note = store.readNote(path)
        store.save(note, note.document, "Original\n")
        store.trashEntry("2026.10", "folder-dot", "2026-10-16T12:00:00.000Z")
        store.createFolder("", "2026.10")
        val fresh = store.createInkNote("2026.10", "Aufgabe")
        val freshNote = store.readNote(fresh)
        store.save(freshNote, freshNote.document, "Neu\n")
        val restored = store.restoreTrash("folder-dot")
        assertEquals("2026.10 2", restored)
        assertTrue(store.readNote("2026.10 2/Aufgabe.md").markdown.contains("Original"))
        assertTrue(store.readNote("2026.10/Aufgabe.md").markdown.contains("Neu"))
        assertTrue(vault.exists("2026.10 2/Aufgabe.famd"))
        assertFalse(vault.exists(".fanotes/trash/folder-dot"))
    }

    @Test
    fun aCopyKeepsTheTextAndGetsItsOwnInkAndWorksheet() {
        val (vault, store) = vault("fanotes-copy")
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
        val path = store.importWorksheetNote("", "Blatt.png", png, "image/png")
        val note = store.readNote(path)
        val session = ch.fasrv.fanotes.ink.InkSession(note.document)
        session.beginStroke()
        session.addSample(StrokePoint(0.1, 0.2, 1.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(ch.fasrv.fanotes.ink.StrokeStyle(), "2026-10-16T12:00:00.000Z")
        store.save(note, session.document, note.markdown)
        val original = store.readNote(path)
        val sheet = worksheetIdsFromMarkdown(original.markdown).single()
        val copy = store.duplicateNote(path)
        val second = store.duplicateNote(path)
        val copied = store.readNote(copy)
        assertEquals("Blatt Kopie.md", copy)
        assertEquals("Blatt Kopie 2.md", second)
        assertTrue(copied.markdown.contains("Blatt"))
        assertTrue(copied.inkId != original.inkId)
        assertEquals(1, copied.document.strokes.size)
        val copiedSheet = worksheetIdsFromMarkdown(copied.markdown).single()
        assertTrue(copiedSheet != sheet)
        assertTrue(vault.exists(".fanotes/worksheets/$sheet.png"))
        assertTrue(vault.exists(".fanotes/worksheets/$copiedSheet.png"))
        assertTrue(vault.exists(".fanotes/assets/${original.inkId}.json"))
        assertTrue(vault.exists(".fanotes/assets/${copied.inkId}.json"))
        assertFailsWith<IllegalArgumentException> { store.duplicateNote("Fehlt.md") }
        val linked = store.readNote(path)
        val payload = (linked.payload.deepCopy() as JsonValue.Obj).also {
            it.put("noteLinks", noteLinksJson(listOf(NoteLinkMark("nl-old", path, "Andere.md", 0.2, 0.4))))
        }
        store.save(linked.copy(payload = payload), linked.document, linked.markdown)
        val again = store.duplicateNote(path)
        val marks = parseNoteLinkMarks(store.readNote(again).payload)
        assertEquals("Andere.md", marks.single().targetPath)
        assertEquals(again, marks.single().sourcePath)
        assertTrue(marks.single().id != "nl-old")
        val pdf = store.importPdf("", "Buch.pdf", byteArrayOf(0x25, 0x50, 0x44, 0x46))
        val refused = assertFailsWith<IllegalArgumentException> { store.duplicateNote(pdf) }
        assertEquals(PDF_DUPLICATE_REFUSED, refused.message)
    }

    @Test
    fun namesStampsAndFolderColoursFollowTheComfortRules() {
        assertEquals("Algebra Kopie", duplicatePreferredStem("Algebra"))
        assertEquals("Algebra Kopie", duplicatePreferredStem("Algebra Kopie"))
        assertEquals("Algebra Kopie", duplicatePreferredStem("Algebra Kopie 2"))
        assertEquals("Algebra Kopie", duplicatePreferredStem("Algebra Copy"))
        assertEquals("[[Algebra]]", wikiLinkForNote("Math/Algebra.md"))
        assertEquals("[[A B]]", wikiLinkForNote("A[|]B.md"))
        assertEquals("[[Notiz]]", wikiLinkForNote(".md"))
        assertEquals("[[Blatt]]", wikiLinkForNote("Notes/Blatt.pdf"))
        assertEquals("Wiki-Link kopiert.", WIKI_LINK_COPIED)
        assertEquals(" 2026-10-16 16:19", stampToInsert("Wort", "2026-10-16 16:19"))
        assertEquals("2026-10-16 16:19", stampToInsert("Wort\n", "2026-10-16 16:19"))
        assertEquals(listOf("b.md"), recentNotePaths(listOf("a.md", "b.md", "a.md"), { true }, skip = "a.md"))
        assertEquals(emptySet(), nextExpandedFolders(setOf("Math"), listOf("Math", "Physik")))
        assertEquals(setOf("Math"), nextExpandedFolders(emptySet(), listOf("Math")))
        assertEquals("Lecture 2.md", restoredVaultPath("Lecture.md", folder = false) { it == "Lecture.md" })
        assertEquals("Math/Algebra.md", restoredVaultPath("Math/Algebra.md", folder = false) { false })
        assertEquals("2026.10 2", restoredVaultPath("2026.10", folder = true) { it == "2026.10" })
        assertEquals("2026-10-16 16:19", noteDateStamp(LocalDate.parse("2026-10-16"), LocalTime.of(16, 19), "YYYY-MM-DD"))
        assertEquals("16.10.2026 16:19", noteDateStamp(LocalDate.parse("2026-10-16"), LocalTime.of(16, 19), "DD.MM.YYYY"))
        assertEquals("Heute\n\n2026-10-16 16:19\n", insertNoteStamp("Heute\n", "2026-10-16 16:19"))
        assertEquals("2026-10-16 16:19\n", insertNoteStamp("", "2026-10-16 16:19"))
        assertEquals(mapOf("Physik" to "#112233"), dropFolderColors(mapOf("Schule" to "#abcdef", "Schule/Mathe" to "#445566", "Physik" to "#112233"), "Schule"))
        assertEquals("2 Einträge endgültig löschen?", trashEmptyMessage(2))
        for (language in listOf("en", "fr", "it")) {
            val catalog = ch.fasrv.fanotes.desk.loadCatalogResource(language)
            val text = trashEmptyMessage(2, 1) { ch.fasrv.fanotes.desk.translateChrome(it, language, catalog) }
            assertTrue("2" in text && "Einträge" !in text && "{1}" !in text, text)
        }
    }

    @Test
    fun duplicatingANoteKeepsWorksheetBytesWhenTheIdIsAlsoInThePath() {
        val (vault, store) = vault("fanotes-copy-worksheet-id")
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
        val card = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 1, 2, 3, 4)
        val card2 = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 5, 6, 7, 8)
        writeWorksheet(vault, "png", "Bild", png)
        writeWorksheet(vault, "card", "Karte", card)
        writeWorksheet(vault, "card-2", "Karte 2", card2)
        vault.write(
            "Tafel.md",
            """
            # Tafel

            <!-- fanotes-worksheet:png -->

            <!-- fanotes-worksheet:card -->
            <!-- fanotes-worksheet:card-2 -->
            """.trimIndent().plus("\n").encodeToByteArray(),
        )
        val copy = store.duplicateNote("Tafel.md")
        val copied = store.readNote(copy)
        val ids = worksheetIdsFromMarkdown(copied.markdown)
        assertEquals(listOf("png", "card", "card-2").size, ids.size)
        assertEquals(png.toList(), worksheetBytes(vault, ids[0]))
        assertEquals(card.toList(), worksheetBytes(vault, ids[1]))
        assertEquals(card2.toList(), worksheetBytes(vault, ids[2]))
        assertEquals(png.toList(), vault.read(".fanotes/worksheets/png.png")!!.toList())
        assertTrue(ids.none { it == "png" || it == "card" || it == "card-2" })
    }

    private fun writeWorksheet(vault: DirectoryVault, id: String, title: String, bytes: ByteArray) {
        val source = ".fanotes/worksheets/$id.png"
        val record = ".fanotes/worksheets/$id.json"
        vault.write(source, bytes)
        vault.write(
            record,
            """
            {"schemaVersion":1,"id":"$id","title":"$title","kind":"image","mimeType":"image/png","sourceRelativePath":"$source","dataRelativePath":"$record","createdAt":"2026-10-16T12:00:00.000Z","updatedAt":"2026-10-16T12:00:00.000Z","textBoxes":[],"highlights":[]}
            """.trimIndent().encodeToByteArray(),
        )
    }

    private fun worksheetBytes(vault: DirectoryVault, id: String): List<Byte> {
        val record = parseJson(vault.read(".fanotes/worksheets/$id.json")!!.decodeToString()) as JsonValue.Obj
        val source = safeWorksheetSource(id, record.string("sourceRelativePath"))
        assertTrue(source != null, id)
        return vault.read(source!!)!!.toList()
    }

    @Test
    fun aTrashThatFailsHalfWayPutsEverythingBack() {
        val directory = DirectoryVault(Files.createTempDirectory("fanotes-trash-half"))
        val plain = NoteStore(directory)
        val path = plain.createMarkdown("", "Halb")
        // The index cannot be written (full disk): the note must not be left in a bundle nobody lists.
        val failing = object : VaultIo by directory {
            override fun write(path: String, bytes: ByteArray) {
                if (path == TRASH_INDEX) throw java.io.IOException("Test: disk full")
                directory.write(path, bytes)
            }
        }
        val store = NoteStore(failing)
        assertFailsWith<java.io.IOException> { store.trashEntry(path, "half-1", "2026-12-19T10:00:00.000Z") }
        assertTrue(directory.exists(path), "the note is back where it was")
        assertFalse(directory.exists(".fanotes/trash/half-1"), "no orphan bundle")
        assertTrue(plain.listTrash().isEmpty())
        assertTrue(noteNames(plain).contains("Halb"))
    }

    private fun noteWithInk(store: NoteStore, title: String): String {
        val path = store.createMarkdown("", title)
        val note = store.readNote(path)
        val session = ch.fasrv.fanotes.ink.InkSession(note.document)
        session.beginStroke()
        session.addSample(StrokePoint(0.2, 0.3, 1.0, 0.8, 0.0, 0.0, "pen"))
        session.endStroke(ch.fasrv.fanotes.ink.StrokeStyle(color = "#2457d6"), "2026-12-19T12:00:00.000Z")
        store.save(note, session.document, "Wichtig\n")
        return path
    }

    @Test
    fun aRollbackThatCannotMoveBackNeverDeletesTheOnlyCopy() {
        val directory = DirectoryVault(Files.createTempDirectory("fanotes-trash-noback"))
        val path = noteWithInk(NoteStore(directory), "Einzig")
        var moves = 0
        // The first move works, the second (the ink asset) fails, and so does every move back.
        val failing = object : VaultIo by directory {
            override fun move(from: String, to: String) {
                moves += 1
                if (moves >= 2) throw java.io.IOException("Test: provider gone")
                directory.move(from, to)
            }
        }
        assertFailsWith<java.io.IOException> { NoteStore(failing).trashEntry(path, "stay-1", "2026-12-19T10:00:00.000Z") }
        val plain = NoteStore(directory)
        assertEquals(listOf("stay-1"), plain.listTrash().map { it.id }, "the note is listed in the trash")
        assertTrue(directory.exists(".fanotes/trash/stay-1/$path"), "the only copy is still in the bundle")
        val restored = plain.restoreTrash("stay-1")
        assertTrue(plain.readNote(restored).markdown.contains("Wichtig"))
    }

    @Test
    fun aTrashKilledBetweenTheMovesAndTheIndexIsListedAgain() {
        val directory = DirectoryVault(Files.createTempDirectory("fanotes-trash-kill"))
        val path = noteWithInk(NoteStore(directory), "Abgebrochen")
        var moves = 0
        // The process dies after the moves: no index entry, no rollback.
        val killed = object : VaultIo by directory {
            override fun write(path: String, bytes: ByteArray) {
                if (path == TRASH_INDEX) throw java.io.IOException("Test: killed")
                directory.write(path, bytes)
            }
            override fun move(from: String, to: String) {
                if (moves >= 0 && directory.exists(TRASH_ROOT) && moves++ >= 2) throw java.io.IOException("Test: killed")
                directory.move(from, to)
            }
        }
        assertFailsWith<java.io.IOException> { NoteStore(killed).trashEntry(path, "kill-1", "2026-12-19T10:00:00.000Z") }
        assertFalse(directory.exists(TRASH_INDEX), "the index was never written")
        val next = NoteStore(directory)
        assertEquals(listOf("kill-1"), next.listTrash().map { it.id })
        assertEquals(path, next.listTrash().single().path)
        val restored = next.restoreTrash("kill-1")
        assertTrue(next.readNote(restored).markdown.contains("Wichtig"))
        assertTrue(next.listTrash().isEmpty())
    }

    @Test
    fun anInterruptedRestoreGoesOnWhereItWasGoing() {
        val directory = DirectoryVault(Files.createTempDirectory("fanotes-trash-resume"))
        val plain = NoteStore(directory)
        val path = noteWithInk(plain, "Algebra")
        directory.write("Algebra.famd", "ink".encodeToByteArray())
        val item = plain.trashEntry(path, "res-1", "2026-12-21T10:00:00.000Z")
        var moves = 0
        // The restore dies after the .famd (the process is killed): the note itself is still in the trash.
        val dying = object : VaultIo by directory {
            override fun move(from: String, to: String) {
                if (moves++ >= 1) throw java.io.IOException("Test: killed")
                directory.move(from, to)
            }
        }
        assertFailsWith<java.io.IOException> { NoteStore(dying).restoreTrash("res-1") }
        assertTrue(directory.exists("Algebra.famd") && !directory.exists("Algebra.md"), "half restored")
        val restored = NoteStore(directory).restoreTrash("res-1")
        assertEquals(item.path, restored, "the restore resumes under its own name, not as a second note")
        assertFalse(directory.walkFiles().any { it.path.contains("Algebra 2") }, "no split note")
        assertTrue(directory.exists("Algebra.md") && directory.exists("Algebra.famd"))
        assertTrue(NoteStore(directory).listTrash().isEmpty())
    }

    @Test
    fun aNoteWhoseTrashWasKilledBeforeItsHandwritingMovedComesBackBesideIt() {
        val directory = DirectoryVault(Files.createTempDirectory("fanotes-trash-split"))
        val path = noteWithInk(NoteStore(directory), "Algebra")
        assertTrue(directory.exists("Algebra.famd"))
        var moves = 0
        // The text moves, then the process dies: the .famd stays at its place.
        val dying = object : VaultIo by directory {
            override fun move(from: String, to: String) {
                if (moves++ >= 1) throw java.io.IOException("Test: killed")
                directory.move(from, to)
            }
        }
        assertFailsWith<java.io.IOException> { NoteStore(dying).trashEntry(path, "split-1", "2026-12-21T10:00:00.000Z") }
        assertFalse(directory.exists(path))
        assertEquals(path, NoteStore(directory).restoreTrash("split-1"), "back beside its own handwriting, not as Algebra 2")
        assertTrue(directory.exists("Algebra.famd"))
        assertTrue(NoteStore(directory).listTrash().isEmpty())
    }

    @Test
    fun aNewNoteOfTheSameNameStillKeepsTheOldOneApart() {
        val directory = DirectoryVault(Files.createTempDirectory("fanotes-trash-other"))
        val path = noteWithInk(NoteStore(directory), "Algebra")
        var moves = 0
        val dying = object : VaultIo by directory {
            override fun move(from: String, to: String) {
                if (moves++ >= 1) throw java.io.IOException("Test: killed")
                directory.move(from, to)
            }
        }
        assertFailsWith<java.io.IOException> { NoteStore(dying).trashEntry(path, "other-1", "2026-12-21T10:00:00.000Z") }
        // The handwriting left behind was replaced by another note's: another ink id.
        directory.write("Algebra.famd", "<!-- fanotes-ink:another -->\n".encodeToByteArray())
        assertEquals("Algebra 2.md", NoteStore(directory).restoreTrash("other-1"))
    }

    @Test
    fun aNoteOnStorageThatIsNotThereCannotBeTrashed() {
        // The drive is gone and an empty folder stays at its place: the trash fails, so no delete is ever recorded for sync.
        val empty = NoteStore(DirectoryVault(Files.createTempDirectory("fanotes-trash-unplugged")))
        for (path in listOf("Notiz.md", "Schule/Notiz.md", "Schule")) {
            assertFailsWith<IllegalArgumentException> { empty.trashEntry(path, "gone-1", "2026-12-21T10:00:00.000Z") }
        }
        assertTrue(empty.listTrash().isEmpty())
    }

    @Test
    fun anEmptyFolderThatCannotGoBackStaysInTheTrash() {
        val directory = DirectoryVault(Files.createTempDirectory("fanotes-trash-empty"))
        val plain = NoteStore(directory)
        directory.mkdir("Leer") // no file in it at all (createFolder writes a .keep)
        var moves = 0
        val failing = object : VaultIo by directory {
            override fun write(path: String, bytes: ByteArray) {
                if (path == TRASH_INDEX) throw java.io.IOException("Test: killed before the index")
                directory.write(path, bytes)
            }
            override fun move(from: String, to: String) {
                if (moves++ >= 1) throw java.io.IOException("Test: provider gone")
                directory.move(from, to)
            }
        }
        assertFailsWith<java.io.IOException> { NoteStore(failing).trashEntry("Leer", "empty-1", "2026-12-21T10:00:00.000Z") }
        val next = NoteStore(directory)
        assertEquals(listOf("empty-1"), next.listTrash().map { it.id }, "the folder is still listed in the trash")
        assertEquals("Leer", next.restoreTrash("empty-1"))
        assertTrue(directory.exists("Leer"))
    }

    @Test
    fun aMoveThatTookEffectBeforeItFailedIsPutBackToo() {
        val directory = DirectoryVault(Files.createTempDirectory("fanotes-trash-after"))
        NoteStore(directory).createFolder("", "Leer")
        val failing = object : VaultIo by directory {
            override fun move(from: String, to: String) {
                directory.move(from, to)
                if (!from.startsWith(".fanotes/trash/")) throw java.io.IOException("Test: reported a failure after the move")
            }
        }
        assertFailsWith<java.io.IOException> { NoteStore(failing).trashEntry("Leer", "after-1", "2026-12-21T10:00:00.000Z") }
        assertTrue(directory.exists("Leer"), "the empty folder is back where it was")
        assertTrue(NoteStore(directory).listTrash().isEmpty())
    }

    @Test
    fun aPdfSidePageIsNeverDroppedWhenItsPlaceIsTaken() {
        val directory = DirectoryVault(Files.createTempDirectory("fanotes-trash-side"))
        val store = NoteStore(directory)
        val side = ".fanotes/pdf-side/Math/Doc.pdf.famd"
        directory.mkdir("Math")
        directory.write("Math/Doc.pdf", "%PDF-1.4".encodeToByteArray())
        directory.mkdir(".fanotes/pdf-side/Math")
        directory.write(side, "OLD-MARKS".encodeToByteArray())
        store.trashEntry("Math/Doc.pdf", "side-1", "2026-12-21T10:00:00.000Z")
        // Something else wrote a side page of the same name meanwhile.
        directory.mkdir(".fanotes/pdf-side/Math")
        directory.write(side, "OTHER".encodeToByteArray())
        val restored = store.restoreTrash("side-1")
        assertEquals("OTHER", directory.read(side)!!.decodeToString(), "what is there is not overwritten")
        assertEquals("Math/Doc 2.pdf", restored, "the whole note takes a free name")
        assertEquals("OLD-MARKS", directory.read(".fanotes/pdf-side/$restored.famd")!!.decodeToString())
        assertTrue(store.listTrash().isEmpty())
    }

    private fun vault(name: String): Pair<DirectoryVault, NoteStore> {
        val directory = DirectoryVault(Files.createTempDirectory(name))
        return directory to NoteStore(directory)
    }

    private fun noteNames(store: NoteStore): List<String> {
        val names = mutableListOf<String>()
        fun walk(nodes: List<VaultNode>) {
            for (node in nodes) {
                if (node.kind == NoteKind.FOLDER) walk(node.children) else names += node.name
            }
        }
        walk(store.tree())
        return names
    }
}

class PdfSideFollowTest {
    private val side = "pdf-side-body"

    private fun setup(): Pair<DirectoryVault, NoteStore> {
        val vault = DirectoryVault(Files.createTempDirectory("fanotes-pdfside-follow"))
        vault.write("Bio/Blatt.pdf", "%PDF-1.4\n%%EOF\n".encodeToByteArray())
        vault.write(".fanotes/pdf-side/Bio/Blatt.pdf.famd", side.encodeToByteArray())
        return vault to NoteStore(vault)
    }

    @Test
    fun renameAndMoveCarryTheSidePages() {
        val (vault, store) = setup()
        val renamed = store.rename("Bio/Blatt.pdf", "Neu")
        assertEquals("Bio/Neu.pdf", renamed)
        assertFalse(vault.exists(".fanotes/pdf-side/Bio/Blatt.pdf.famd"))
        assertEquals(side, vault.read(".fanotes/pdf-side/Bio/Neu.pdf.famd")!!.decodeToString())
        vault.mkdir("Chemie")
        val moved = store.moveEntry(renamed, "Chemie")
        assertEquals("Chemie/Neu.pdf", moved)
        assertFalse(vault.exists(".fanotes/pdf-side/Bio/Neu.pdf.famd"))
        assertEquals(side, vault.read(".fanotes/pdf-side/Chemie/Neu.pdf.famd")!!.decodeToString())
    }

    @Test
    fun renamingAFolderCarriesTheSideTree() {
        val (vault, store) = setup()
        val renamed = store.rename("Bio", "Biologie")
        assertEquals("Biologie", renamed)
        assertFalse(vault.exists(".fanotes/pdf-side/Bio"))
        assertEquals(side, vault.read(".fanotes/pdf-side/Biologie/Blatt.pdf.famd")!!.decodeToString())
    }

    @Test
    fun deleteRemovesTheSidePagesSoALaterPdfDoesNotInheritThem() {
        val (vault, store) = setup()
        store.delete("Bio/Blatt.pdf")
        assertFalse(vault.exists(".fanotes/pdf-side/Bio/Blatt.pdf.famd"))
        val (vault2, store2) = setup()
        store2.delete("Bio")
        assertFalse(vault2.exists(".fanotes/pdf-side/Bio"))
    }

    @Test
    fun trashTakesTheSidePagesAndRestoreBringsThemBack() {
        val (vault, store) = setup()
        store.trashEntry("Bio/Blatt.pdf", "t-1", "2026-11-30T10:00:00.000Z")
        assertFalse(vault.exists(".fanotes/pdf-side/Bio/Blatt.pdf.famd"))
        // The name is taken by another PDF meanwhile: the restore gets `Blatt 2` and its side pages follow.
        vault.write("Bio/Blatt.pdf", "%PDF-1.4\n%%EOF\n".encodeToByteArray())
        val restored = store.restoreTrash("t-1")
        assertTrue(restored != "Bio/Blatt.pdf", restored)
        assertEquals(side, vault.read(".fanotes/pdf-side/$restored.famd")!!.decodeToString())
        assertFalse(vault.exists(".fanotes/pdf-side/Bio/Blatt.pdf.famd"))
    }

    @Test
    fun trashingAFolderTakesTheSideTreeAndRestoresIt() {
        val (vault, store) = setup()
        store.trashEntry("Bio", "t-2", "2026-11-30T10:00:00.000Z")
        assertFalse(vault.exists(".fanotes/pdf-side/Bio"))
        val restored = store.restoreTrash("t-2")
        assertEquals("Bio", restored)
        assertEquals(side, vault.read(".fanotes/pdf-side/Bio/Blatt.pdf.famd")!!.decodeToString())
    }
}
