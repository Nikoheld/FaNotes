package ch.fasrv.fanotes.companion

/** What a tap on the sheet places while the editor waits for it: a section or a subsection. */
enum class SectionPlacing { TOP, SUB }

/**
 * The editor's side of the section chrome on the ink view (implemented by [NoteEditorController]). The view only
 * reports what the user did; every document change happens behind these calls, in [SectionOps].
 */
interface SectionHost {
    /** False on a PDF note, a read-only note and before the note has loaded: the view then shows no section UI at all. */
    val sectionsEnabled: Boolean
    /** A tap at normalized sheet y [y] (0-1) while placing; [nested] for a subsection. */
    fun placeSection(y: Double, nested: Boolean)
    fun toggleSection(id: String)
    fun openSectionMenu(id: String)
    fun editSectionTitle(id: String)
    fun toggleMergePick(id: String)
    /** The height bar of [id] was dropped so the body ends at [endY] (0-1 of the sheet height: the pointer minus where it grabbed). */
    fun resizeSectionBody(id: String, endY: Double)
    /** Where the body of [id] would really end for a drag to [endY] (it stops at its ink), 0-1 of the sheet; null: no guide. */
    fun sectionResizeGuide(id: String, endY: Double): Double?
    /** The edges of [id] were dragged to [left] and [right] (0-1 of the sheet width; [right] is the stored `width`). */
    fun setSectionEdges(id: String, left: Double, right: Double)
    /** The header of [id] was dropped: [pointerY] is the pointer, [topY] where the header top would land (0-1 of the sheet height). */
    fun dragSection(id: String, pointerY: Double, topY: Double)
    /** Where the drop of [id] would land (0-1 of the sheet height), or null when there is no guide. */
    fun sectionDragGuide(id: String, pointerY: Double, topY: Double): Double?
}
