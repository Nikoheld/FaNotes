package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.ink.HiddenSectionInk
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.withSections
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.stringify

/** Synthetic section fixtures: nothing here comes from a real note. */
object SectionFixtures {
    const val W = 900.0
    const val H = 1800.0

    fun stroke(y: Double, x: Double = 0.3, color: String = "#202333") =
        InkStroke(listOf(StrokePoint(x, y, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(x + 0.1, y + 0.01, 8.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, color)

    fun base(strokes: List<InkStroke> = emptyList()): InkDocument =
        newInkDocument("Synthetic", "blank", "2026-12-01T08:00:00.000Z").copy(sourceWidth = W, sourceHeight = H, strokes = strokes)

    /** Sets the title, edges (right edge = stored `width`) and parent of section [id]. */
    fun decorate(doc: InkDocument, id: String, title: String? = null, left: Double? = null, right: Double? = null, parentId: String? = null): InkDocument =
        withSections(doc, sectionsOf(doc).map { section ->
            if (section.id != id) section else section.copy(
                title = title ?: section.title, left = left ?: section.left, width = right ?: section.width, parentId = parentId ?: section.parentId,
            )
        })

    /** A stroke of [points] samples starting at [y] (0-1), so tests can tell strokes apart by their point count. */
    fun strokeOf(y: Double, points: Int, x: Double = 0.3) =
        InkStroke((0 until points).map { StrokePoint(x + it * 0.01, y + it * 0.001, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 3.0, true, "#202333")

    /** Two top-level sections: "a" at 0.05..0.09 and "b" at 0.5..0.54, with a stroke in each body. */
    fun twoSections(): InkDocument {
        val doc = base(listOf(stroke(0.2), stroke(0.7)))
        return withSections(doc, listOf(InkSection("a", 0.05, 0.09), InkSection("b", 0.5, 0.54)))
    }

    fun collapsedWithInk(): InkDocument {
        val hidden = HiddenSectionInk(W, 300.0, listOf(stroke(0.1), stroke(0.5)))
        return withSections(base(listOf(stroke(0.8))), listOf(InkSection("c", 0.2, 0.24, collapsed = true, hidden = hidden)))
    }

    fun extrasWithout(doc: InkDocument, vararg keys: String): Map<String, String> =
        doc.extras.fields.filterKeys { it !in keys }.mapValues { (_, v) -> v.stringify() }
}
