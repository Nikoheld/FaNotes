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
    /** The body of [id] was dragged to end at sheet px [bodyEndPx]. */
    fun resizeSectionBody(id: String, bodyEndPx: Double)
    /** The edges of [id] were dragged to [left] and [width], the span (0-1 of the sheet width); the right edge is left + width. */
    fun setSectionEdges(id: String, left: Double, width: Double)
    /** The header of [id] was dropped at sheet px [yPx]. */
    fun dragSection(id: String, yPx: Double)
}
