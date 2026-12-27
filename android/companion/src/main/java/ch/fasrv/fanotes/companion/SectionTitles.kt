package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_LIMIT
import ch.fasrv.fanotes.desk.NoteLinkPoint
import ch.fasrv.fanotes.desk.NoteTextFieldEditor
import ch.fasrv.fanotes.desk.NoteTextFieldSurface
import ch.fasrv.fanotes.desk.PlacedSheet
import ch.fasrv.fanotes.desk.noteTextFieldTopPx
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.SheetTextBoxSpan
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.withSections

/** A typed title whose band goes, with the top-left corner of its text box in px of the sheet. */
data class SectionTitle(val text: String, val x: Double, val y: Double)

/** The bands a dissolve or merge takes off: their ids, and the typed titles among them. */
data class TakenBands(val ids: Set<String>, val titles: List<SectionTitle>)

/** What dissolving and merging sections do beyond core's edit: the typed titles that go are kept. */
object SectionTitles {
    // Where and how the desktop places the box of a title (FaNotes `sectionTitleToTextBox`).
    private const val LEFT_PX = 78.0
    private const val ABOVE_MIDDLE_PX = 18.0
    private const val FONT = 20

    /**
     * What [after] no longer has of [before]. A folded band that goes (or a merge's folded keeper) is opened first, as
     * the edit itself does: that is where its header lies then, and which subsections are inside it.
     */
    fun taken(before: InkDocument, after: InkDocument, pictures: List<PlacedSheet>, boxes: List<SheetTextBoxSpan>): TakenBands {
        val left = sectionsOf(after).associateBy { it.id }
        var open = before
        while (true) {
            val folded = sectionsOf(open).firstOrNull { it.collapsed && left[it.id]?.collapsed != true } ?: break
            open = SectionOps.toggle(open, folded.id, pictures, boxes)?.document ?: break
        }
        val gone = sectionsOf(open).filter { it.id !in left }
        val titles = gone.mapNotNull { section ->
            val text = section.title.trim()
            if (text.isEmpty()) null
            else SectionTitle(text, section.left * open.sourceWidth + LEFT_PX, (section.top + section.bodyTop) / 2 * open.sourceHeight - ABOVE_MIDDLE_PX)
        }
        return TakenBands(gone.mapTo(HashSet()) { it.id }, titles)
    }

    fun fits(editor: NoteTextFieldEditor, titles: List<SectionTitle>): Boolean = editor.fields.size + titles.size <= NOTE_TEXT_FIELD_LIMIT

    /** Puts each title in a text box on [sheet]; returns the boxes' ids with the text they hold. Only where [fits]. */
    fun place(editor: NoteTextFieldEditor, sheet: InkDocument, titles: List<SectionTitle>): Map<String, String> {
        val surface = NoteTextFieldSurface.sheet(sheet.sourceWidth, sheet.sourceHeight)
        val placed = LinkedHashMap<String, String>()
        for (title in titles) {
            val y = title.y.coerceIn(0.0, sheet.sourceHeight - 1)
            val field = editor.place(surface, title.x.coerceIn(0.0, sheet.sourceWidth - 1), y, FONT) ?: continue
            // A new box is kept off the last rows of the sheet; a title's box goes where its header was.
            if (y / sheet.sourceHeight > field.y) editor.move(field.id, NoteLinkPoint(1, field.x, y / sheet.sourceHeight), surface)
            editor.setText(field.id, title.text)
            editor.restyle(field.id, bold = true)
            placed[field.id] = editor.field(field.id)?.text ?: continue
        }
        return placed
    }

    /**
     * A page that grew at a side or the top since the step stays grown while the strokes are undone. The step then
     * brings the smaller [page] back, and the boxes go back with it. [placed] already have their place of then.
     */
    fun backOnto(editor: NoteTextFieldEditor, grown: InkDocument, page: InkDocument, placed: Set<String>): Boolean {
        val dx = grown.originX - page.originX
        val dy = grown.originY - page.originY
        if (dx == 0.0 && dy == 0.0 && grown.sourceWidth == page.sourceWidth) return false
        val surface = NoteTextFieldSurface.sheet(page.sourceWidth, page.sourceHeight)
        var moved = false
        for (field in editor.fields.filter { !it.side }) {
            val top = if (field.id in placed) noteTextFieldTopPx(field, page.sourceWidth, page.sourceHeight)
                else noteTextFieldTopPx(field, grown.sourceWidth, grown.sourceHeight) - dy
            val x = field.x * grown.sourceWidth - dx
            moved = editor.move(field.id, NoteLinkPoint(1, x / page.sourceWidth, top / page.sourceHeight), surface) || moved
            moved = editor.resize(field.id, field.width * grown.sourceWidth / page.sourceWidth) || moved
        }
        return moved
    }

    /**
     * The page after an undo or redo of a dissolve or merge. The step swaps the whole page, but titles and edges are no
     * step of their own: what was typed or dragged since it stays. [now] is the page just before, [swapped] the one the
     * undo or redo brought, [ids] the bands the step takes off.
     */
    fun keptSince(now: InkDocument, swapped: InkDocument, ids: Set<String>, undone: Boolean): InkDocument {
        val live = sectionsOf(now)
        val brought = sectionsOf(swapped)
        val since = live.associateBy { it.id }
        val edges = live.firstOrNull()
        // All bands share their edges.
        fun InkSection.edged() = if (edges == null) this else copy(left = edges.left, width = edges.width)
        val nothingMoved = now.sourceWidth == swapped.sourceWidth && now.sourceHeight == swapped.sourceHeight && now.strokes == swapped.strokes &&
            brought.none { since[it.id]?.let { kept -> kept.collapsed != it.collapsed } == true }
        val next = if (nothingMoved) {
            // The bands on the page stay exactly as they are, and only the step's own come or go.
            if (undone) live + brought.filter { it.id in ids && it.id !in since }.map { it.edged() } else live.filter { it.id !in ids }
        } else {
            // A folded band was opened for the step: the places are those of the page brought.
            brought.map { section -> since[section.id]?.let { section.copy(title = it.title, left = it.left, width = it.width) } ?: section.edged() }
        }
        return withSections(swapped, next)
    }
}

/**
 * The dissolve and merge steps of one loaded page, by their ink undo step (like core's `SectionTextBoxHistory`): which
 * bands each took off, and the boxes that hold their titles meanwhile.
 */
class SectionBandSteps {
    class Step(val stamp: Long, val ids: Set<String>, var boxes: Map<String, String>)

    private val undo = ArrayDeque<Step>()
    private val redo = ArrayDeque<Step>()

    var key: String? = null
        private set

    fun reset(key: String?) {
        this.key = key
        undo.clear()
        redo.clear()
    }

    fun record(stamp: Long, ids: Set<String>, boxes: Map<String, String>) {
        redo.clear()
        undo.addLast(Step(stamp, ids, boxes))
    }

    /** The step about to be undone (the session's undo stamp right before), if it is one of these. */
    fun undo(stamp: Long): Step? = undo.lastOrNull()?.takeIf { it.stamp == stamp }?.also { undo.removeLast(); redo.addLast(it) }

    /** The step a redo brought back (the session's undo stamp right after), if it is one of these; [redone] takes it. */
    fun redoing(stamp: Long): Step? = redo.lastOrNull()?.takeIf { it.stamp == stamp }

    fun redone(step: Step) {
        if (redo.remove(step)) undo.addLast(step)
    }
}
