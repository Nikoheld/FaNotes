package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.ink.HiddenSectionInk
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.withSections
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.stringify

/** Synthetic section fixtures: nothing here comes from a real note. */
object SectionFixtures {
    const val W = 900.0
    const val H = 1800.0

    fun stroke(y: Double, x: Double = 0.3, color: String = "#202333") =
        InkStroke(listOf(StrokePoint(x, y, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(x + 0.1, y + 0.01, 8.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, color)

    fun base(strokes: List<InkStroke> = emptyList()): InkDocument =
        newInkDocument("Synthetic", "blank", "2026-12-01T08:00:00.000Z").copy(sourceWidth = W, sourceHeight = H, strokes = strokes)

    /** Sets the desktop-only fields (title, edges, parent) of the stored entry [id]. */
    fun decorate(doc: InkDocument, id: String, title: String? = null, left: Double? = null, width: Double? = null, parentId: String? = null): InkDocument {
        val extras = JsonValue.Obj(LinkedHashMap(doc.extras.fields))
        val list = (extras["sections"] as JsonValue.Arr).items.map { item ->
            val entry = item as JsonValue.Obj
            if (entry.string("id") != id) return@map item
            val copy = JsonValue.Obj(LinkedHashMap(entry.fields))
            title?.let { copy.put("title", jsonString(it)) }
            left?.let { copy.put("left", jsonNumber(it)) }
            width?.let { copy.put("width", jsonNumber(it)) }
            parentId?.let { copy.put("parentId", jsonString(it)) }
            copy
        }
        extras.put("sections", JsonValue.Arr(list.toMutableList()))
        return doc.copy(extras = extras)
    }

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
