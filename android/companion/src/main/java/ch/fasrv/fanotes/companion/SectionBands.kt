package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.sectionGeometry
import ch.fasrv.fanotes.ink.sectionInfos

/**
 * One handwriting section as the editor and the reader draw it and as a touch finds it. Read only: it is built from
 * core's read model ([sectionInfos], [sectionGeometry]) and never written back. y values are sheet px (the 0-1 value
 * times [InkDocument.sourceHeight]); the edges are 0-1 of the sheet width.
 */
data class SectionBand(
    val id: String,
    /** Null for a top-level section. */
    val parentId: String?,
    val top: Double,
    val bodyTop: Double,
    /** Where the open body ends (the next header at the same or a higher level, else the sheet's end); [bodyTop] when folded. */
    val bodyEnd: Double,
    /** Left and right edge of the band, 0-1 of the sheet width. The right edge is what the file stores as `width`. */
    val left: Double,
    val right: Double,
    /** The typed title, "" when there is none. */
    val title: String,
    val collapsed: Boolean,
    /** Strokes folded away with a collapsed body. */
    val hiddenStrokes: Int,
    /** Any stroke whose top lies in the header: the handwritten title. */
    val headerInk: Boolean,
    /** An open body with a header below it has a height bar (core's `heightBar`). */
    val resizable: Boolean = false,
) {
    val isSubsection: Boolean get() = parentId != null
    /** Right minus left, 0-1 of the sheet width. */
    val span: Double get() = right - left
}

/** The bands of [doc], top to bottom. Empty for a sheet without sections. */
fun sectionBands(doc: InkDocument): List<SectionBand> {
    if (doc.extras["sections"] == null) return emptyList()
    val infos = sectionInfos(doc)
    if (infos.isEmpty()) return emptyList()
    val geometry = sectionGeometry(doc).associateBy { it.id }
    val height = doc.sourceHeight
    return infos.map { info ->
        val body = geometry[info.id]?.body
        SectionBand(
            id = info.id, parentId = info.parentId,
            top = info.top * height, bodyTop = info.bodyTop * height,
            bodyEnd = if (info.collapsed || body == null) info.bodyTop * height else maxOf(body.bottom, info.bodyTop) * height,
            left = info.left, right = info.right, title = info.title, collapsed = info.collapsed,
            hiddenStrokes = info.hiddenStrokeCount, headerInk = info.headerHasInk,
            resizable = geometry[info.id]?.heightBar != null,
        )
    }
}
