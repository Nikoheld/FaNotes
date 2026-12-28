package ch.fasrv.fanotes

import ch.fasrv.fanotes.ink.DESKTOP_PDF_COLUMN_DEFAULT
import ch.fasrv.fanotes.ink.DESKTOP_PDF_PAGE_BORDER
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.PDF_INK_LAYOUT_KEY
import ch.fasrv.fanotes.ink.PdfInkLayoutPin
import ch.fasrv.fanotes.ink.PdfNoteInkSetup
import ch.fasrv.fanotes.ink.pdfInkLayoutJson
import ch.fasrv.fanotes.ink.pdfLayoutPin
import ch.fasrv.fanotes.ink.solvedDesktopPdfColumn
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.OpenNote
import ch.fasrv.fanotes.vault.VaultIo
import java.text.Normalizer
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.abs

/**
 * Records in the ink of a PDF note how its pages were laid out (`ink.pdfLayout`), as Kanti+ and the desktop do. It places ink for
 * the other apps, and says that the handwriting is the PDF's and not a text note's of the same name (FANOTE_FORMAT.md 11.3).
 * Only a save that happens anyway takes it along.
 */
internal class PdfLayoutRecord {
    private class Known(val width: Double, val height: Double, val pin: PdfInkLayoutPin)

    /** The layout each PDF note was opened with. The sheet of a PDF keeps its size, so one of another size is another opening's. */
    private val known = ConcurrentHashMap<String, Known>()

    fun opened(path: String, setup: PdfNoteInkSetup) {
        val pin = certainPdfLayout(setup)
        if (pin == null) known.remove(path) else known[path] = Known(setup.document.sourceWidth, setup.document.sourceHeight, pin)
    }

    /** [document] as the save of [note] in [io] writes it. */
    fun saved(io: VaultIo, note: OpenNote, document: InkDocument): InkDocument {
        if (note.kind != NoteKind.PDF || PDF_INK_LAYOUT_KEY in document.extras.fields) return document
        val layout = known[note.path]?.takeIf { it.width == document.sourceWidth && it.height == document.sourceHeight } ?: return document
        // In the file already: it stays, whatever came beside the PDF since.
        if (note.document.pdfLayoutPin() != layout.pin && textNoteOfTheSameName(io, note.path)) return document
        val extras = document.extras.deepCopy() as JsonValue.Obj
        extras.fields[PDF_INK_LAYOUT_KEY] = pdfInkLayoutJson(layout.pin)
        return document.copy(extras = extras)
    }
}

/**
 * The layout the pages of [setup] are shown and written on with, when it is certain: the sheet's height gives the column back, which
 * is what every reader computes without a record, or the ink was just moved into this column. Null when the column is a guess (room
 * for writing was added below the pages): recorded, a guess would move the handwriting in the other apps.
 */
internal fun certainPdfLayout(setup: PdfNoteInkSetup): PdfInkLayoutPin? {
    if (setup.document.pdfLayoutPin() != null) return null
    // The boxes are drawn inside the page's border.
    fun outer(size: Double) = size + 2 * DESKTOP_PDF_PAGE_BORDER
    val shown = outer(setup.pages.firstOrNull()?.width ?: return null)
    val aspects = setup.pages.map { outer(it.height) / outer(it.width) }
    val solved = solvedDesktopPdfColumn(setup.document.sourceWidth, setup.document.sourceHeight, aspects)
    val column = solved ?: DESKTOP_PDF_COLUMN_DEFAULT.takeIf { setup.moved } ?: return null
    return PdfInkLayoutPin(column).takeIf { abs(shown - column) < 0.001 }
}

/** Whether a text note has the name of the PDF note at [path]. A folder that cannot be listed counts as yes. */
private fun textNoteOfTheSameName(io: VaultIo, path: String): Boolean {
    fun name(of: String) = of.trim('/').substringAfterLast('/')
    fun key(leaf: String) = Normalizer.normalize(leaf, Normalizer.Form.NFC).lowercase(Locale.ROOT)
    val own = key(name(path))
    val stem = own.substringBeforeLast('.')
    val texts = setOf("$stem.md", "$stem.markdown", "$stem.fanote")
    val beside = runCatching { io.list(path.trim('/').substringBeforeLast('/', "")) }.getOrNull() ?: return true
    return beside.any { name(it.path) != name(path) && key(name(it.path)) in texts }
}
