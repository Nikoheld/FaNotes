package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_LIMIT
import ch.fasrv.fanotes.desk.NoteLinkPoint
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.NoteTextFieldEditor
import ch.fasrv.fanotes.desk.NoteTextFieldSurface
import ch.fasrv.fanotes.desk.PlacedSheet
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.SheetTextBoxSpan
import ch.fasrv.fanotes.ink.sectionsOf

/** The typed title of the band [band] that goes, with the top-left corner of its text box in px of the sheet. */
data class SectionTitle(val band: String, val text: String, val x: Double, val y: Double)

/** What dissolving and merging sections do beyond core's edit: the typed titles that go are kept. */
object SectionTitles {
    // Where and how the desktop places the box of a title (FaNotes `sectionTitleToTextBox`).
    private const val LEFT_PX = 78.0
    private const val ABOVE_MIDDLE_PX = 18.0
    private const val FONT = 20

    /**
     * The typed titles [after] no longer has of [before]. A folded band that goes (or a merge's folded keeper) is opened
     * first, as the edit itself does: that is where its header lies then, and which subsections are inside it.
     */
    fun taken(before: InkDocument, after: InkDocument, pictures: List<PlacedSheet>, boxes: List<SheetTextBoxSpan>): List<SectionTitle> {
        val left = sectionsOf(after).associateBy { it.id }
        var open = before
        while (true) {
            val folded = sectionsOf(open).firstOrNull { it.collapsed && left[it.id]?.collapsed != true } ?: break
            open = SectionOps.toggle(open, folded.id, pictures, boxes)?.document ?: break
        }
        return sectionsOf(open).filter { it.id !in left }.mapNotNull { section ->
            val text = section.title.trim()
            if (text.isEmpty()) null
            else SectionTitle(section.id, text, section.left * open.sourceWidth + LEFT_PX, (section.top + section.bodyTop) / 2 * open.sourceHeight - ABOVE_MIDDLE_PX)
        }
    }

    fun fits(editor: NoteTextFieldEditor, titles: List<SectionTitle>): Boolean = editor.fields.size + titles.size <= NOTE_TEXT_FIELD_LIMIT

    /** Puts each title in a text box on [sheet]; returns the boxes as created, by their band. Only where [fits]. */
    fun place(editor: NoteTextFieldEditor, sheet: InkDocument, titles: List<SectionTitle>): Map<String, NoteTextField> {
        val surface = NoteTextFieldSurface.sheet(sheet.sourceWidth, sheet.sourceHeight)
        val placed = LinkedHashMap<String, NoteTextField>()
        for (title in titles) {
            val y = title.y.coerceIn(0.0, sheet.sourceHeight - 1)
            val field = editor.place(surface, title.x.coerceIn(0.0, sheet.sourceWidth - 1), y, FONT) ?: continue
            // A new box is kept off the last rows of the sheet; a title's box goes where its header was.
            if (y / sheet.sourceHeight > field.y) editor.move(field.id, NoteLinkPoint(1, field.x, y / sheet.sourceHeight), surface)
            editor.setText(field.id, title.text)
            editor.restyle(field.id, bold = true)
            placed[title.band] = editor.field(field.id) ?: continue
        }
        return placed
    }
}
