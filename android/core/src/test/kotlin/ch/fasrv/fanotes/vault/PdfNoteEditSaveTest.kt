package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.NoteTextFieldEditor
import ch.fasrv.fanotes.desk.NoteTextFieldSurface
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.famd.FamdWriteStats
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.PDF_INK_LAYOUT_KEY
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.pdfLayoutPin
import ch.fasrv.fanotes.ink.preparePdfInkEdit
import ch.fasrv.fanotes.ink.sheetPoint
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.stringify
import kotlin.test.assertFalse
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * Saving a PDF note edited on the phone: only the `.famd` sidecar is written (never the PDF), existing strokes are
 * copied byte for byte, the frame and layout are recorded as the desktop records them, a version changed elsewhere
 * becomes a conflict copy, and text boxes changed elsewhere are merged box by box.
 */
class PdfNoteEditSaveTest {
    private val now = "2026-12-01T08:00:00.000Z"
    private val pdfBytes = ByteArray(4096) { (it * 31 % 251).toByte() }
    private val pages = List(3) { PdfRenderedPage(595.0, 842.0) }

    private fun vault(): Pair<Path, NoteStore> {
        val root = Files.createTempDirectory("fanotes-pdf-edit")
        Files.write(root.resolve("Skript.pdf"), pdfBytes)
        return root to NoteStore(DirectoryVault(root), deviceName = { "Testhandy" })
    }

    /** Draws a short stroke at page-local (u, v) of page [index], as the phone editor does. */
    private fun draw(session: InkSession, setup: ch.fasrv.fanotes.ink.PdfInkEditSetup, index: Int, u: Double, v: Double) {
        val (x, y) = setup.pages[index].sheetPoint(u, v)
        val doc = session.document
        session.beginStroke()
        session.addSample(StrokePoint(x / doc.sourceWidth, y / doc.sourceHeight, 1.0, 0.5, 0.0, 0.0, "pen"))
        session.addSample(StrokePoint((x + 20) / doc.sourceWidth, (y + 4) / doc.sourceHeight, 9.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#c62f4a"), now)
    }

    private fun edit(store: NoteStore): Triple<OpenNote, ch.fasrv.fanotes.ink.PdfInkEditSetup, InkSession> {
        val note = store.readNote("Skript.pdf")
        val setup = preparePdfInkEdit(note.document, note.payload, pages)
        return Triple(note, setup, InkSession(setup.document).apply { fixedSheet = true })
    }

    @Test
    fun aStrokeOnAPdfNoteKeepsThePdfAndEveryOtherStrokeByteForByte() {
        val (root, store) = vault()
        // First save: the blank note gets the desktop sheet and its layout.
        val (blank, firstSetup, firstSession) = edit(store)
        repeat(5) { draw(firstSession, firstSetup, it % 3, 0.1 + it * 0.1, 0.2) }
        val saved = store.save(blank, firstSession.document, blank.markdown, now, guardDisk = true)
        assertEquals(1114.0, saved.document.sourceWidth)
        assertEquals(820.0, saved.document.pdfLayoutPin()?.column)
        assertContentEquals(pdfBytes, Files.readAllBytes(root.resolve("Skript.pdf")))
        val famdPath = root.resolve(companionPath("Skript.pdf", ".famd"))
        val before = Files.readAllBytes(famdPath)

        // Second session: one more stroke. The five strokes are copied from the file, not encoded again.
        val (note, setup, session) = edit(store)
        assertEquals(note.document.sourceWidth, setup.document.sourceWidth)
        assertEquals(note.document.sourceHeight, setup.document.sourceHeight)
        val spans = note.document.strokes.map { stroke ->
            val origin = assertNotNull(stroke.origin)
            before.copyOfRange(origin.start, origin.end)
        }
        draw(session, setup, 2, 0.5, 0.9)
        store.save(note, session.document, note.markdown, now, guardDisk = true)
        assertEquals(5, FamdWriteStats.copiedStrokes)
        val after = Files.readAllBytes(famdPath)
        val text = String(after, Charsets.ISO_8859_1)
        for (span in spans) assertTrue(text.contains(String(span, Charsets.ISO_8859_1)), "an existing stroke changed its bytes")
        assertContentEquals(pdfBytes, Files.readAllBytes(root.resolve("Skript.pdf")))
        val reread = store.readNote("Skript.pdf")
        assertEquals(6, reread.document.strokes.size)
        assertEquals(note.document.sourceHeight, reread.document.sourceHeight)
        assertNotNull(reread.document.extras.obj(PDF_INK_LAYOUT_KEY))
    }

    @Test
    fun aPdfNoteChangedElsewhereBecomesAConflictCopyAndTheOriginalStays() {
        val (root, store) = vault()
        val (blank, setup0, session0) = edit(store)
        draw(session0, setup0, 0, 0.2, 0.2)
        store.save(blank, session0.document, blank.markdown, now)
        val (mine, setup, session) = edit(store)
        // Another device writes the note meanwhile.
        val (theirs, theirSetup, theirSession) = edit(store)
        draw(theirSession, theirSetup, 1, 0.4, 0.4)
        store.save(theirs, theirSession.document, theirs.markdown, now)
        val famdPath = root.resolve(companionPath("Skript.pdf", ".famd"))
        val onDisk = Files.readAllBytes(famdPath)

        draw(session, setup, 2, 0.6, 0.6)
        val conflict = assertFailsWith<NoteChangedOnDiskException> {
            store.save(mine, session.document, mine.markdown, now, guardDisk = true, payloadPatch = { it.put("pdfFrame", jsonNumber(2.0)) })
        }
        assertContentEquals(onDisk, Files.readAllBytes(famdPath))
        assertContentEquals(pdfBytes, Files.readAllBytes(root.resolve("Skript.pdf")))
        assertTrue(conflict.conflictPath.endsWith(".pdf"))
        assertContentEquals(pdfBytes, Files.readAllBytes(root.resolve(conflict.conflictPath)))
        val copy = store.readNote(conflict.conflictPath)
        assertEquals(2, copy.document.strokes.size)
        assertEquals(2.0, copy.payload.double("pdfFrame"))
        assertEquals(2, store.readNote("Skript.pdf").document.strokes.size)
    }

    @Test
    fun textBoxesChangedElsewhereAreMergedNotOverwritten() {
        val (_, store) = vault()
        val (blank, setup0, session0) = edit(store)
        draw(session0, setup0, 0, 0.2, 0.2)
        store.save(blank, session0.document, blank.markdown, now)

        val (mine, setup, session) = edit(store)
        val (theirs, theirSetup, _) = edit(store)
        val surface = { s: ch.fasrv.fanotes.ink.PdfInkEditSetup -> NoteTextFieldSurface.pdf(s.pages, s.document.sourceWidth, s.document.sourceHeight, s.border) }
        val theirBoxes = NoteTextFieldEditor(theirs.payload)
        val theirBox = assertNotNull(theirBoxes.place(surface(theirSetup), 300.0, 100.0, 16))
        theirBoxes.setText(theirBox.id, "von dort")
        store.save(theirs, theirs.document, theirs.markdown, now, textFieldBase = theirBoxes.base, guardDisk = true, payloadPatch = theirBoxes::writeInto)

        val myBoxes = NoteTextFieldEditor(mine.payload)
        val myBox = assertNotNull(myBoxes.place(surface(setup), 400.0, 1400.0, 24))
        myBoxes.setText(myBox.id, "von hier")
        assertEquals(2, myBox.page)
        val saved = store.save(mine, session.document, mine.markdown, now, textFieldBase = myBoxes.base, guardDisk = true, payloadPatch = myBoxes::writeInto)
        val stored = parseNoteTextFields(saved.payload.array("textFields"))
        assertEquals(setOf("von dort", "von hier"), stored.map { it.text }.toSet())
        assertEquals(stored, parseNoteTextFields(store.readNote("Skript.pdf").payload.array("textFields")))
    }

    @Test
    fun aSaveAfterEditingOtherBoxesKeepsSidePageBoxesByteForByte() {
        val (_, store) = vault()
        // The desktop wrote a box on a blank side page, with a key this client does not know.
        val sideJson = """{"id":"tf-side","page":2,"x":0.125,"y":0.5,"width":0.3,"fontSize":18,"text":"Zusatz","updatedAt":1700000000000,"side":true,"futureKey":{"a":[1,2]}}"""
        val (blank, setup0, session0) = edit(store)
        draw(session0, setup0, 0, 0.2, 0.2)
        store.save(blank, session0.document, blank.markdown, now, payloadPatch = { it.put("textFields", ch.fasrv.fanotes.json.parseJson("[$sideJson]")) })
        fun storedSide(): String = store.readNote("Skript.pdf").payload.array("textFields")!!.items
            .first { (it as ch.fasrv.fanotes.json.JsonValue.Obj).string("id") == "tf-side" }.stringify()
        val before = storedSide()
        assertTrue(before.contains("futureKey"))

        // Kanti+ adds, types into and restyles another box, and saves twice (the second save merges with the disk).
        val (note, setup, session) = edit(store)
        val boxes = NoteTextFieldEditor(note.payload)
        val surface = NoteTextFieldSurface.pdf(setup.pages, setup.document.sourceWidth, setup.document.sourceHeight, setup.border)
        val mine = assertNotNull(boxes.place(surface, 400.0, 1400.0, 16))
        boxes.setText(mine.id, "Neu")
        boxes.restyle(mine.id, fontSize = 24, bold = true)
        assertFalse(boxes.move("tf-side", ch.fasrv.fanotes.desk.NoteLinkPoint(2, 0.5, 0.5), surface))
        val saved = store.save(note, session.document, note.markdown, now, textFieldBase = boxes.base, guardDisk = true, payloadPatch = boxes::writeInto)
        boxes.saved(boxes.fields, saved.payload)
        assertEquals(before, storedSide())

        val (other, _, _) = edit(store)
        val theirs = NoteTextFieldEditor(other.payload)
        theirs.setText(mine.id, "Neu von dort")
        store.save(other, other.document, other.markdown, now, textFieldBase = theirs.base, guardDisk = true, payloadPatch = theirs::writeInto)
        boxes.setText(mine.id, "Neu von hier")
        store.save(saved, session.document, saved.markdown, now, textFieldBase = boxes.base, guardDisk = true, payloadPatch = boxes::writeInto)
        assertEquals(before, storedSide())
    }
}
