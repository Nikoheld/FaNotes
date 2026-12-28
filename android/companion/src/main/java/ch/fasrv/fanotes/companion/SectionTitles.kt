package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_LIMIT
import ch.fasrv.fanotes.desk.NoteLinkPoint
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.NoteTextFieldEditor
import ch.fasrv.fanotes.desk.NoteTextFieldSurface
import ch.fasrv.fanotes.desk.PlacedSheet
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.SheetTextBoxSpan
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.withSections
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.stringify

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

    /** [document] with the bands as [stored] has them (its `sections` entry at another time). No ink moves. */
    fun withStored(document: InkDocument, stored: JsonValue?): InkDocument {
        // A new map with the same values: every edit copies them first, none changes them in place.
        val extras = JsonValue.Obj(LinkedHashMap(document.extras.fields))
        if (stored == null) extras.fields.remove("sections") else extras.fields["sections"] = stored
        return document.copy(extras = extras)
    }

    /**
     * [page], which an undo or redo brought, with the titles typed since on the bands that were [before] too, also on
     * those inside a folded section. The same object when there are none.
     */
    fun retitled(page: InkDocument, before: InkDocument): InkDocument {
        if (page.extras["sections"] === before.extras["sections"]) return page
        val typed = all(sectionsOf(before)).associate { it.id to it.title }
        var changed = false
        fun retitle(list: List<InkSection>): List<InkSection> = list.map { section ->
            val title = typed[section.id].orEmpty().ifEmpty { section.title }
            if (title != section.title) changed = true
            section.copy(title = title, hidden = section.hidden?.let { it.copy(sections = retitle(it.sections)) })
        }
        val next = retitle(sectionsOf(page))
        return if (changed) withSections(page, next) else page
    }

    /** The ids of every band, those inside a folded section included. */
    fun bands(page: InkDocument): Set<String> = all(sectionsOf(page)).mapTo(HashSet()) { it.id }

    private fun all(list: List<InkSection>): List<InkSection> = list.flatMap { listOf(it) + all(it.hidden?.sections.orEmpty()) }
}

/** A text box in everything the user can change (a save may stamp it anew). */
fun NoteTextField.asSeen(): NoteTextField = copy(updatedAt = null)

/** Equal states mean that nothing else has happened: the ink and its history, the bands and every text box. */
data class SectionPageState(
    private val generation: Long,
    private val stamp: Long,
    private val changes: Long,
    private val frame: List<Double>,
    private val strokes: List<InkStroke>,
    private val bands: String?,
    private val boxes: List<NoteTextField>,
) {
    companion object {
        fun of(ink: InkSession, boxes: List<NoteTextField>): SectionPageState {
            val page = ink.document
            return SectionPageState(
                ink.generation, ink.undoStamp, ink.changeCount, listOf(page.sourceWidth, page.sourceHeight, page.originX, page.originY),
                page.strokes, page.extras["sections"]?.stringify(), boxes.map { it.asSeen() },
            )
        }
    }
}

/**
 * A dissolve or merge that moved no ink. It is no ink undo step: it can only be taken back (and then done again) while
 * [state] still holds. [with] and [without] are the page's `sections` entry before and after it.
 */
class OpenBandStep(val with: JsonValue?, val without: JsonValue?, val titles: List<SectionTitle>) {
    var boxes: Map<String, NoteTextField> = emptyMap()
    var state: SectionPageState? = null
    var takenBack = false
}

/** A dissolve or merge that opened a folded band and so is an ink step: the title boxes it made, by their band. */
class FoldedBandStep(var boxes: Map<String, NoteTextField>, var state: SectionPageState)

/** The box [id] was made from [title] on [page]. */
class TitleBox(val id: String, val title: SectionTitle, page: InkDocument) {
    private val originX = page.originX
    private val originY = page.originY
    private val bands = bandsOf(page)

    /** Where the box was made, in px of [page]; null when the bands lie elsewhere now, so that place is another one. */
    fun placeOn(page: InkDocument): Pair<Double, Double>? =
        if (bandsOf(page) != bands) null else title.x - originX + page.originX to title.y - originY + page.originY

    private fun bandsOf(page: InkDocument) = sectionsOf(page).map { Triple(it.id, it.collapsed, Math.round(it.top * page.sourceHeight - page.originY)) }
}

/** What dissolve and merge keep beside the ink history, for one loaded page. */
class SectionBandHistory {
    /** At most one: the newest dissolve or merge without an ink step, while nothing else has happened. */
    var open: OpenBandStep? = null
    /** The ink steps among them, by their undo stamp. */
    val folded = HashMap<Long, FoldedBandStep>()
    /** The box the title of a band was last put in, by the band. */
    val boxes = HashMap<String, TitleBox>()

    var key: String? = null
        private set

    fun reset(key: String?) {
        this.key = key
        open = null
        folded.clear()
        boxes.clear()
    }
}
