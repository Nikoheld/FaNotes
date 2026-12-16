package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.json.JsonValue

/** Shortest band width, in 0-1 of the sheet (desktop `SUBSECTION_WIDTH_MIN`). */
const val SECTION_WIDTH_MIN = 0.28
/** Longest typed title (desktop `SECTION_TITLE_MAX`). */
const val SECTION_TITLE_MAX = 120
/** Header heights on the 900-wide sheet (desktop `SECTION_HEADER_PX`, `SUBSECTION_HEADER_PX`). */
const val SECTION_HEADER_SHEET_PX = 72.0
const val SUBSECTION_HEADER_SHEET_PX = 48.0

/**
 * One handwriting section as the editor and the reader draw it and as a touch finds it. Read only: it is built from
 * the document and never written back. All y values are sheet px (normalized y times [InkDocument.sourceHeight]).
 */
data class SectionBand(
    val id: String,
    /** Null for a top-level section. */
    val parentId: String?,
    val top: Double,
    val bodyTop: Double,
    /** Where the body ends: the next band at the same or a higher level (desktop `nextSpanTop`), else the sheet height. */
    val bodyEnd: Double,
    /**
     * Left edge and span, 0-1 of the sheet width. The file stores the RIGHT edge under `width` (desktop
     * `applySharedSectionEdges`: "width is the right edge"); [width] here is right minus left, so the band is drawn from
     * [left] to [left] + [width].
     */
    val left: Double,
    val width: Double,
    /** The typed title, "" when there is none. */
    val title: String,
    val collapsed: Boolean,
    /** Strokes folded away with a collapsed body. */
    val hiddenStrokes: Int,
    /** Any stroke whose top lies in the header: the handwritten title. */
    val headerInk: Boolean,
) {
    val isSubsection: Boolean get() = parentId != null
}

/** A saved or pasted title: no control characters, no surrounding space, capped (desktop `readSectionTitle`). */
fun readSectionTitle(value: String?): String {
    if (value == null) return ""
    val cleaned = value.filter { it.code > 0x1f && it.code != 0x7f }.trim()
    if (cleaned.length <= SECTION_TITLE_MAX) return cleaned
    var end = SECTION_TITLE_MAX
    // Never cut a surrogate pair (an emoji) in half.
    if (Character.isHighSurrogate(cleaned[end - 1])) end -= 1
    return cleaned.substring(0, end)
}

/** Desktop `clampSectionWidth`: the stored `width`, which is the right edge, kept inside the limits; anything unreadable is the sheet's right edge. */
fun clampSectionWidth(value: Double?): Double =
    if (value == null || !value.isFinite()) 1.0 else value.coerceIn(SECTION_WIDTH_MIN, 1.0)

/** Desktop `clampSectionLeft`: kept on the sheet and at least the minimum span away from [right]. */
fun clampSectionLeft(value: Double?, right: Double): Double {
    val edge = if (right.isFinite()) right else 1.0
    val maxLeft = maxOf(0.0, edge - SECTION_WIDTH_MIN)
    return if (value == null || !value.isFinite()) 0.0 else value.coerceIn(0.0, maxLeft)
}

/** What core does not model yet: the stored title, edges and parent of a section entry (read by id). */
// CORE: replace with core fields (InkSection.title / left / width / parentId) once core carries them.
private class RawSection(val title: String, val left: Double, val right: Double, val parentId: String?)

private fun rawSections(document: InkDocument): Map<String, RawSection> {
    val items = (document.extras["sections"] as? JsonValue.Arr)?.items ?: return emptyMap()
    val out = HashMap<String, RawSection>()
    for (item in items) {
        val obj = item as? JsonValue.Obj ?: continue
        val id = obj.string("id") ?: continue
        if (id in out) continue
        val right = clampSectionWidth(obj.double("width"))
        val parent = obj.string("parentId")?.takeIf { it.isNotEmpty() && it.length <= 64 && it != id }
        out[id] = RawSection(readSectionTitle(obj.string("title")), clampSectionLeft(obj.double("left"), right), right, parent)
    }
    return out
}

/** The bands of [doc], top to bottom. Empty for a sheet without sections. */
fun sectionBands(doc: InkDocument): List<SectionBand> {
    if (doc.extras["sections"] == null) return emptyList()
    val sections = sectionsOf(doc)
    if (sections.isEmpty()) return emptyList()
    val raw = rawSections(doc)
    val height = doc.sourceHeight
    data class Edge(val id: String, val parentId: String?, val top: Double, val bodyTop: Double)
    val edges = sections.map { Edge(it.id, raw[it.id]?.parentId, it.top * height, it.bodyTop * height) }
    // Strokes whose top lies in a header: the handwritten title of that band.
    val headerInk = BooleanArray(sections.size)
    for (stroke in doc.strokes) {
        val bounds = stroke.bounds()
        val y = (bounds[1].takeIf { !it.isNaN() } ?: stroke.points.minOfOrNull { it.y } ?: continue) * height
        for (index in edges.indices) if (y >= edges[index].top && y < edges[index].bodyTop) { headerInk[index] = true; break }
    }
    return sections.mapIndexed { index, section ->
        val edge = edges[index]
        val extra = raw[section.id]
        val end = if (section.collapsed) edge.bodyTop else nextSpanTop(edges.map { Triple(it.id, it.parentId, it.top) }, edge.id, edge.parentId, edge.bodyTop) ?: height
        SectionBand(
            id = section.id, parentId = edge.parentId, top = edge.top, bodyTop = edge.bodyTop, bodyEnd = maxOf(end, edge.bodyTop),
            left = extra?.left ?: 0.0, width = extra?.let { it.right - it.left } ?: 1.0, title = extra?.title.orEmpty(), collapsed = section.collapsed,
            hiddenStrokes = section.hidden?.let { it.strokes.size + it.rawStrokes.size } ?: 0,
            headerInk = headerInk[index],
        )
    }
}

/** Desktop `nextSpanTop`: the next sibling or section, a band's own subsections do not end it. */
private fun nextSpanTop(others: List<Triple<String, String?, Double>>, id: String, parentId: String?, bodyTop: Double): Double? {
    var next: Double? = null
    for ((otherId, otherParent, otherTop) in others) {
        if (otherId == id || otherTop < bodyTop) continue
        if (otherParent == id) continue
        if (parentId == null) {
            if (otherParent != null) continue
        } else if (otherParent != null && otherParent != parentId) continue
        if (next == null || otherTop < next) next = otherTop
    }
    return next
}
