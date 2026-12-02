package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertSame
import kotlin.test.assertTrue

/**
 * The PDF pages of a note are drawn on demand now (app: PdfPageStore) and every page of a long PDF is shown, not only
 * the first 40. The ink must not notice: these tests open an ink-heavy PDF note the way the tablet does (read, place
 * the pages in the desktop frame, save), with more pages than the old cap, and check that no stroke moves, changes or
 * goes missing, and that a save without an edit writes the same strokes back.
 */
class PdfNoteInkPersistenceTest {
    private val pages = 60
    private val letter = PdfRenderedPage(612.0, 792.0)
    private val rendered = List(pages) { letter }

    /** A note in the desktop frame with [perPage] strokes on every page, as the desktop or an earlier save wrote it. */
    private fun inkDocument(perPage: Int): InkDocument {
        val (width, height) = canonicalPdfInkSheet(pdfFrameAspects(rendered, PdfInkFrame.PAGE))
        val boxes = pdfNoteInkPages(newInkDocument("Skript", "blank", "2026-12-01T00:00:00Z").copy(sourceWidth = width, sourceHeight = height), pdfFrameAspects(rendered, PdfInkFrame.PAGE))
        val strokes = ArrayList<InkStroke>()
        for (box in boxes) for (n in 0 until perPage) {
            val x0 = (box.left + 40 + (n % 8) * 90) / width
            val y0 = (box.top + 60 + (n / 8) * 50) / height
            val points = List(24) { i ->
                StrokePoint(x0 + i * 3.0 / width, y0 + kotlin.math.sin(i * 0.5 + n) * 8.0 / height, i * 4.0, 0.3 + 0.02 * i, 0.0, 0.0, "pen")
            }
            strokes += InkStroke(points, 3.5, true, if (n % 3 == 0) "#1f5fbf" else "#202333", brush = if (n % 7 == 0) "pencil" else null)
        }
        return newInkDocument("Skript", "blank", "2026-12-01T00:00:00Z").copy(sourceWidth = width, sourceHeight = height, strokes = strokes)
    }

    private fun famd(document: InkDocument): String {
        val payload = emptyFamdPayload("2026-12-01T00:00:00Z")
        payload.put("ink", document.toJson())
        payload.put("pdfFrame", jsonNumber(2.0))
        payload.put("paperStyle", ch.fasrv.fanotes.json.jsonString("blank"))
        return serializeFamd("", payload)
    }

    @Test
    fun openingALongInkedPdfMovesNoStrokeAndLaysOutEveryPage() {
        val root = Files.createTempDirectory("fanotes-pdf-ink")
        val vault = DirectoryVault(root)
        val written = inkDocument(perPage = 40)
        vault.write("Kurs/Skript.pdf", "%PDF-1.4 synthetic".encodeToByteArray())
        vault.write("Kurs/Skript.famd", famd(written).encodeToByteArray())
        val store = NoteStore(vault)
        val note = store.readNote("Kurs/Skript.pdf")
        assertEquals(written.strokes.size, note.document.strokes.size)

        val setup = preparePdfNoteInk(note.document, note.payload, rendered, sidePagesExist = false, now = "2026-12-01T01:00:00Z")
        // The note is already in the desktop frame: opening it keeps the very same document, nothing is moved.
        assertSame(note.document, setup.document)
        assertTrue(!setup.moved)
        // Every page has its box, also those past the 40 the tablet used to draw; each stroke sits on its own page.
        assertEquals(pages, setup.pages.size)
        val height = setup.document.sourceHeight
        for ((index, stroke) in setup.document.strokes.withIndex()) {
            val page = setup.pages[index / 40]
            val y = stroke.point(0).y * height
            assertTrue(y >= page.top && y <= page.top + page.height, "stroke $index left its page ${page.index}")
        }
    }

    @Test
    fun aSaveWithoutAnEditWritesTheSameStrokesBack() {
        val root = Files.createTempDirectory("fanotes-pdf-ink-save")
        val vault = DirectoryVault(root)
        val written = inkDocument(perPage = 12)
        vault.write("Skript.pdf", "%PDF-1.4 synthetic".encodeToByteArray())
        vault.write("Skript.famd", famd(written).encodeToByteArray())
        val store = NoteStore(vault)
        val note = store.readNote("Skript.pdf")
        val setup = preparePdfNoteInk(note.document, note.payload, rendered, sidePagesExist = false, now = "2026-12-01T01:00:00Z")
        store.save(note, setup.document, note.markdown, now = "2026-12-01T02:00:00Z", guardDisk = true)

        val again = store.readNote("Skript.pdf")
        assertEquals(written.strokes.size, again.document.strokes.size)
        for (i in written.strokes.indices) {
            val a = written.strokes[i]
            val b = again.document.strokes[i]
            assertEquals(a.pointCount, b.pointCount, "stroke $i")
            assertEquals(a.color, b.color)
            assertEquals(a.brush, b.brush)
            for (p in 0 until a.pointCount) {
                assertEquals(a.point(p).x, b.point(p).x, 1e-9)
                assertEquals(a.point(p).y, b.point(p).y, 1e-9)
                assertEquals(a.point(p).pressure, b.point(p).pressure, 1e-9)
            }
        }
        assertEquals(written.sourceWidth, again.document.sourceWidth)
        assertEquals(written.sourceHeight, again.document.sourceHeight)
        assertEquals(2.0, parseFamd(vault.read("Skript.famd")!!.decodeToString()).payload!!.double("pdfFrame"))
    }
}
