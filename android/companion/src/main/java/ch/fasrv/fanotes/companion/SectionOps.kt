package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.PlacedSheet
import ch.fasrv.fanotes.desk.sectionPictureSpans
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.SectionEdit
import ch.fasrv.fanotes.ink.SheetTextBoxSpan
import ch.fasrv.fanotes.ink.dragSectionWithPictures
import ch.fasrv.fanotes.ink.growSectionRoomWithPictures
import ch.fasrv.fanotes.ink.insertSectionWithPictures
import ch.fasrv.fanotes.ink.insertSubsectionWithPictures
import ch.fasrv.fanotes.ink.mergeSectionsWithPictures
import ch.fasrv.fanotes.ink.removeSectionWithPictures
import ch.fasrv.fanotes.ink.resizeSectionBodyToWithPictures
import ch.fasrv.fanotes.ink.sectionBodyResizeTarget
import ch.fasrv.fanotes.ink.sectionDragTarget
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.setSectionEdges
import ch.fasrv.fanotes.ink.setSectionTitle
import ch.fasrv.fanotes.ink.toggleSectionWithPictures
import ch.fasrv.fanotes.ink.readSectionTitle

/**
 * The ONE place where a section changes a document: thin calls into core's section engine (the desktop's
 * `inkSections.ts`). The editor never edits sections any other way. Every function returns null when core did nothing
 * (`!changed`: blocked, nothing to change, unknown id) and the document then stays as it is. Placed [pictures] and the
 * sheet's text boxes ([boxes], see `NoteEditorController.sectionBoxSpans`) move and fold like ink; the edit says where
 * (`moves`, `textBoxMoves`) and which ones a fold holds (`hidden`, `hiddenTextBoxes`).
 */
object SectionOps {
    private fun SectionEdit.orNull(): SectionEdit? = takeIf { it.changed }

    /** True when a tap at normalized y [y] lands on an existing header (an insert there is blocked, not "unavailable"). */
    fun insertBlocked(document: InkDocument, y: Double): Boolean = sectionsOf(document).any { y >= it.top && y < it.bodyTop }

    /** A header at normalized sheet y [y]; null where a title already is. Placed [pictures] move like ink. */
    fun insert(document: InkDocument, y: Double, pictures: List<PlacedSheet>, boxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit? =
        insertSectionWithPictures(document, y, sectionPictureSpans(pictures), textBoxes = boxes).orNull()

    /** A subsection at [y]; null unless [y] lies in the body of an open top-level section. */
    fun insertSubsection(document: InkDocument, y: Double, pictures: List<PlacedSheet>, boxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit? =
        insertSubsectionWithPictures(document, y, sectionPictureSpans(pictures), textBoxes = boxes).orNull()

    /** Folds or unfolds [id]. */
    fun toggle(document: InkDocument, id: String, pictures: List<PlacedSheet>, boxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit? =
        toggleSectionWithPictures(document, id, sectionPictureSpans(pictures), textBoxes = boxes).orNull()

    /** The typed title of [id] (empty clears it). No ink moves. */
    fun setTitle(document: InkDocument, id: String, title: String): SectionEdit? =
        setSectionTitle(document, id, readSectionTitle(title)).orNull()

    /** The edges of [id] (0-1 of the sheet; [right] is the stored `width`), copied onto every section. No ink moves. */
    fun setEdges(document: InkDocument, id: String, left: Double, right: Double): SectionEdit? =
        if (left.isFinite() && right.isFinite()) setSectionEdges(document, id, left, right).orNull() else null

    /** The body of [id] ends at normalized [endY]: the next header and everything below move; it stops at the ink. */
    fun resizeBody(document: InkDocument, id: String, endY: Double, pictures: List<PlacedSheet>, boxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit? =
        if (endY.isFinite()) resizeSectionBodyToWithPictures(document, id, endY, sectionPictureSpans(pictures), textBoxes = boxes).orNull() else null

    /** Where the body would really end for a drag to [endY] (0-1 of the sheet), or null (no bar). */
    fun resizeGuide(document: InkDocument, id: String, endY: Double, pictures: List<PlacedSheet>, boxes: List<SheetTextBoxSpan> = emptyList()): Double? =
        if (endY.isFinite()) sectionBodyResizeTarget(document, id, endY, sectionPictureSpans(pictures), textBoxes = boxes)?.guideY else null

    /** Merges the picked sections into the topmost; the ink stays where it is. */
    fun merge(document: InkDocument, ids: List<String>, pictures: List<PlacedSheet>, boxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit? =
        mergeSectionsWithPictures(document, ids, sectionPictureSpans(pictures), textBoxes = boxes).orNull()

    /** A header drag dropped at [pointerY] with its top at [topY] (0-1): reorders among siblings or raises into free room. */
    fun drag(document: InkDocument, id: String, pointerY: Double, topY: Double, pictures: List<PlacedSheet>, boxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit? =
        if (pointerY.isFinite() && topY.isFinite()) dragSectionWithPictures(document, id, pointerY, topY, sectionPictureSpans(pictures), textBoxes = boxes).orNull() else null

    /** Where a header drop would land (0-1 of the sheet), or null when there is no guide. */
    fun dragGuide(document: InkDocument, id: String, pointerY: Double, topY: Double): Double? =
        if (pointerY.isFinite() && topY.isFinite()) sectionDragTarget(document, id, pointerY, topY)?.markY else null

    /** Dissolves [id] ("Abschnitt auflösen"): the header goes, every stroke stays on the page. */
    fun remove(document: InkDocument, id: String, pictures: List<PlacedSheet>, boxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit? =
        removeSectionWithPictures(document, id, sectionPictureSpans(pictures), textBoxes = boxes).orNull()

    /** After the pen wrote the stroke at [strokeIndex]: a body written past its end grows by what is missing. */
    fun bodyRoom(document: InkDocument, strokeIndex: Int, pictures: List<PlacedSheet>, boxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit? =
        if (strokeIndex in document.strokes.indices) growSectionRoomWithPictures(document, strokeIndex, sectionPictureSpans(pictures), textBoxes = boxes).orNull() else null
}
