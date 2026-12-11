package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import java.util.UUID

/** Header band height on the 900-wide sheet. Matches `SECTION_HEADER_PX`. */
const val SECTION_HEADER_PX = 72.0
const val SECTION_PLACE_HINT = "Auf das Blatt tippen, wo der Abschnitt beginnen soll · Esc bricht ab."
const val SECTION_PLACE_BLOCKED = "Hier ist bereits ein Abschnittstitel."
const val SECTION_PLACE_DONE = "Abschnitt eingefügt · Titel in die Kopfzeile schreiben, Pfeil klappt den Inhalt ein."
const val SECTION_PLACE_CANCELLED = "Abschnitt nicht eingefügt."
const val SECTION_GUIDE_LABEL = "Neuer Abschnitt"
const val SECTION_BODY_MARGIN_PX = 108.0
/** Least body height under a new header when another header follows. Matches `SECTION_MIN_BODY_PX`. */
const val SECTION_MIN_BODY_PX = 144.0

data class HiddenSectionInk(
    val widthPx: Double,
    val heightPx: Double,
    val strokes: List<InkStroke>,
    /** Stored strokes that did not parse. Kept verbatim so a re-save never drops ink we could not read. */
    val rawStrokes: List<JsonValue> = emptyList(),
    /**
     * Fields of the stored hidden object this app does not read, written back unchanged: desktop `pictures`
     * (placed pictures folded away with the body, `{id, y}`) and `sections` (parked subsections). Expanding
     * drops them with the box, as desktop does after it put them back; a picture then shows where it was saved.
     */
    val extra: JsonValue.Obj? = null,
)

data class InkSection(
    val id: String,
    val top: Double,
    val bodyTop: Double,
    val collapsed: Boolean = false,
    val hidden: HiddenSectionInk? = null,
    /** The stored `hidden` object when it could not be read (bad width or height); written back unchanged. */
    val rawHidden: JsonValue? = null,
)

fun sectionsOf(document: InkDocument): List<InkSection> {
    val raw = document.extras["sections"] ?: return emptyList()
    return parseSections(raw)
}

fun withSections(document: InkDocument, sections: List<InkSection>): InkDocument {
    val extras = document.extras.deepCopy() as JsonValue.Obj
    // Entries we cannot read (no top, bad body, not an object) stay in the file as they are.
    val unreadable = (document.extras["sections"] as? JsonValue.Arr)?.items.orEmpty()
        .filter { parseSection(it) == null }.map { it.deepCopy() }
    if (sections.isEmpty() && unreadable.isEmpty()) extras.fields.remove("sections")
    else extras.put("sections", JsonValue.Arr((sections.map { it.toJson() } + unreadable).toMutableList()))
    return document.copy(extras = extras)
}

/** Done when a header was added, blocked when the tap landed on an existing title. */
fun sectionInsertNotice(before: InkDocument, after: InkDocument): String =
    if (sectionsOf(after).size == sectionsOf(before).size) SECTION_PLACE_BLOCKED else SECTION_PLACE_DONE

fun insertSection(document: InkDocument, y: Double): InkDocument {
    val sections = sectionsOf(document).toMutableList()
    if (sections.any { y >= it.top && y < it.bodyTop }) return document
    // Same as desktop planInsertSection/insertSection: the page grows by the header (plus room so the new body is not
    // squeezed against a header right below), every mark keeps its paper pixel (y * scale), and what lies at or below
    // the new header then moves down by the grow.
    val height = document.sourceHeight
    val yPx = y * height
    var growPx = SECTION_HEADER_PX
    val nextPx = sections.map { it.top * height }.filter { it >= yPx }.minOrNull()
    if (nextPx != null && nextPx - yPx < SECTION_MIN_BODY_PX) growPx += SECTION_MIN_BODY_PX - (nextPx - yPx)
    val newHeight = height + growPx
    val scale = height / newHeight
    val shift = growPx / newHeight
    val boundary = y * scale
    val grown = document.copy(sourceHeight = newHeight)
    val shifted = grown.copy(
        strokes = grown.strokes.map { stroke ->
            val below = strokeTop(stroke) * scale >= boundary
            stroke.copy(points = stroke.points.map { it.copy(y = it.y * scale + if (below) shift else 0.0) })
        },
    )
    val moved = sections.map { existing ->
        existing.copy(
            top = existing.top * scale + if (existing.top * scale >= boundary) shift else 0.0,
            bodyTop = existing.bodyTop * scale + if (existing.bodyTop * scale >= boundary) shift else 0.0,
        )
    }
    val section = InkSection(
        id = "section-${UUID.randomUUID().toString().take(8)}",
        top = boundary,
        bodyTop = (yPx + SECTION_HEADER_PX) / newHeight,
    )
    return withSections(shifted, moved + section)
}

fun toggleSection(document: InkDocument, id: String): InkDocument {
    val sections = sectionsOf(document)
    val section = sections.find { it.id == id } ?: return document
    return if (section.collapsed) expand(document, section) else collapse(document, section)
}

private fun collapse(document: InkDocument, section: InkSection): InkDocument {
    val sections = sectionsOf(document)
    val nextTop = sections.filter { it.top > section.bodyTop }.minOfOrNull { it.top }
    val lowest = document.strokes.filter { strokeTop(it) >= section.bodyTop && (nextTop == null || strokeTop(it) < nextTop) }
        .maxOfOrNull { strokeBottom(it) }
    val bodyEnd = nextTop ?: if (lowest == null || lowest <= section.bodyTop) section.bodyTop else lowest + SECTION_BODY_MARGIN_PX / document.sourceHeight
    val hiddenPx = ((bodyEnd - section.bodyTop) * document.sourceHeight).coerceAtLeast(0.0)
    if (hiddenPx <= 0.0) {
        return withSections(document, sections.map { if (it.id == section.id) it.copy(collapsed = true, hidden = null) else it })
    }
    val hiddenStrokes = document.strokes.filter { strokeTop(it) >= section.bodyTop && strokeTop(it) < bodyEnd }
    val normalized = hiddenStrokes.map { stroke ->
        stroke.copy(points = stroke.points.map { point ->
            // Not clamped: a stroke crossing the next header keeps its tail below 1, like desktop, and expand puts it back.
            point.copy(y = (point.y - section.bodyTop) * document.sourceHeight / hiddenPx)
        })
    }
    val delta = hiddenPx / document.sourceHeight
    val kept = document.strokes.filter { it !in hiddenStrokes }.map { shiftStroke(it, bodyEnd, -delta) }
    val shiftedSections = sections.map { current ->
        val top = if (current.top >= bodyEnd) current.top - delta else current.top
        val body = if (current.id == section.id) current.bodyTop else if (current.bodyTop >= bodyEnd) current.bodyTop - delta else current.bodyTop
        if (current.id == section.id) {
            current.copy(collapsed = true, top = top, bodyTop = body, hidden = HiddenSectionInk(document.sourceWidth, hiddenPx, normalized))
        } else {
            current.copy(top = top, bodyTop = body)
        }
    }
    val shrunkHeight = (document.sourceHeight - hiddenPx).coerceAtLeast(64.0)
    val scale = document.sourceHeight / shrunkHeight
    return withSections(
        document.copy(
            sourceHeight = shrunkHeight,
            strokes = kept.map { stroke -> stroke.copy(points = stroke.points.map { it.copy(y = it.y * scale) }) },
        ),
        shiftedSections.map { it.copy(top = it.top * scale, bodyTop = it.bodyTop * scale) },
    )
}

private fun expand(document: InkDocument, section: InkSection): InkDocument {
    val hidden = section.hidden
    val hiddenPx = hidden?.heightPx ?: 0.0
    val grownHeight = document.sourceHeight + hiddenPx
    val scale = document.sourceHeight / grownHeight
    val delta = if (grownHeight == 0.0) 0.0 else hiddenPx / grownHeight
    val boundary = section.bodyTop * scale
    val moved = document.strokes.map { stroke ->
        val scaled = stroke.copy(points = stroke.points.map { it.copy(y = it.y * scale) })
        if (strokeTop(scaled) < boundary) scaled else shiftStroke(scaled, boundary, delta)
    }
    val restored = hidden?.strokes.orEmpty().map { stroke ->
        stroke.copy(points = stroke.points.map { point ->
            point.copy(
                x = point.x * (hidden?.widthPx ?: document.sourceWidth) / document.sourceWidth,
                y = (section.bodyTop * document.sourceHeight + point.y * hiddenPx) / grownHeight,
            )
        })
    }
    val sections = sectionsOf(document).map { current ->
        val top = if (current.id == section.id) current.top * scale else if (current.top >= section.bodyTop) current.top * scale + delta else current.top * scale
        val body = if (current.id == section.id) current.bodyTop * scale else if (current.bodyTop >= section.bodyTop) current.bodyTop * scale + delta else current.bodyTop * scale
        if (current.id == section.id) current.copy(top = top, bodyTop = body, collapsed = false, hidden = null, rawHidden = null) else current.copy(top = top, bodyTop = body)
    }
    // Hidden ink we could not read has no place on the page, but it stays in the file as an opaque stroke.
    val unreadable = hidden?.rawStrokes.orEmpty() + listOfNotNull(section.rawHidden)
    val opaque = document.opaqueStrokes + unreadable.mapIndexed { offset, raw ->
        OpaqueStroke(moved.size + restored.size + document.opaqueStrokes.size + offset, raw.deepCopy())
    }
    return withSections(document.copy(sourceHeight = grownHeight, strokes = moved + restored, opaqueStrokes = opaque), sections)
}

/**
 * Paper inserted on the left ([padX] sheet px) while a section is collapsed: its hidden ink is x 0–1 of the sheet
 * width at collapse, so without this the expand put it back [padX] too far left. Widening the hidden box by the pad
 * and moving its strokes right keeps the stored format (desktop `HiddenSectionInk`) and the ink on its paper.
 */
fun keepHiddenSectionInkOnPage(document: InkDocument, padX: Double): InkDocument {
    if (!(padX > 0.0) || !padX.isFinite()) return document
    val sections = sectionsOf(document)
    if (sections.none { it.hidden != null }) return document
    return withSections(document, sections.map { section ->
        val hidden = section.hidden ?: return@map section
        val width = hidden.widthPx + padX
        section.copy(hidden = hidden.copy(
            widthPx = width,
            strokes = hidden.strokes.map { stroke ->
                stroke.copy(points = stroke.points.map { it.copy(x = (it.x * hidden.widthPx + padX) / width) })
            },
        ))
    })
}

/** Stored bounds when every coordinate is finite (no walk); the walk otherwise, as before. */
private fun strokeTop(stroke: InkStroke) = stroke.bounds()[1].takeUnless { it.isNaN() } ?: stroke.points.minOf { it.y }
private fun strokeBottom(stroke: InkStroke) = stroke.bounds()[3].takeUnless { it.isNaN() } ?: stroke.points.maxOf { it.y }

private fun shiftStroke(stroke: InkStroke, boundary: Double, delta: Double): InkStroke {
    if (strokeTop(stroke) < boundary) return stroke
    return stroke.copy(points = stroke.points.map { it.copy(y = it.y + delta) })
}

private fun InkSection.toJson(): JsonValue.Obj = JsonValue.Obj().also { obj ->
    obj.put("id", jsonString(id))
    obj.put("top", jsonNumber(top))
    obj.put("bodyTop", jsonNumber(bodyTop))
    obj.put("collapsed", jsonBool(collapsed))
    obj.put("hidden", hidden?.toJson() ?: rawHidden?.deepCopy())
}

private val HIDDEN_KNOWN_FIELDS = setOf("widthPx", "heightPx", "strokes")

private fun HiddenSectionInk.toJson(): JsonValue.Obj = JsonValue.Obj().also { obj ->
    obj.put("widthPx", jsonNumber(widthPx))
    obj.put("heightPx", jsonNumber(heightPx))
    obj.put("strokes", JsonValue.Arr((strokes.map { it.toJson() } + rawStrokes.map { it.deepCopy() }).toMutableList()))
    extra?.fields?.forEach { (key, value) -> if (key !in HIDDEN_KNOWN_FIELDS) obj.put(key, value.deepCopy()) }
}

private fun parseSections(value: JsonValue): List<InkSection> {
    val items = (value as? JsonValue.Arr)?.items ?: return emptyList()
    return items.mapNotNull(::parseSection).sortedBy { it.top }
}

private fun parseSection(item: JsonValue): InkSection? {
    val obj = item as? JsonValue.Obj ?: return null
    val top = obj.double("top") ?: return null
    val bodyTop = obj.double("bodyTop") ?: return null
    if (bodyTop <= top) return null
    val collapsed = obj.bool("collapsed") == true
    val hiddenValue = obj["hidden"]
    val hiddenObj = obj.obj("hidden")
    var hidden: HiddenSectionInk? = null
    var rawHidden: JsonValue? = null
    if (hiddenObj != null) {
        val width = hiddenObj.double("widthPx")
        val height = hiddenObj.double("heightPx")
        if (collapsed && width != null && height != null) {
            val stored = hiddenObj.array("strokes")?.items.orEmpty()
            val parsed = stored.map { (it as? JsonValue.Obj)?.let(::parseStroke) }
            hidden = HiddenSectionInk(
                width,
                height,
                parsed.filterNotNull(),
                rawStrokes = stored.filterIndexed { index, _ -> parsed[index] == null },
                extra = hiddenObj.fields.filterKeys { it !in HIDDEN_KNOWN_FIELDS }
                    .takeIf { it.isNotEmpty() }
                    ?.let { rest -> JsonValue.Obj(LinkedHashMap(rest.mapValues { (_, value) -> value.deepCopy() })) },
            )
        } else {
            rawHidden = hiddenObj
        }
    } else if (hiddenValue != null && hiddenValue !is JsonValue.Null) {
        rawHidden = hiddenValue
    }
    return InkSection(obj.string("id") ?: "section", top, bodyTop, collapsed, hidden, rawHidden)
}

fun pointInPolygon(x: Double, y: Double, polygon: List<StrokePoint>): Boolean {
    var inside = false
    var previous = polygon.lastOrNull() ?: return false
    for (point in polygon) {
        val intersect = (point.y > y) != (previous.y > y) &&
            x < (previous.x - point.x) * (y - point.y) / ((previous.y - point.y).takeIf { it != 0.0 } ?: 1e-9) + point.x
        if (intersect) inside = !inside
        previous = point
    }
    return inside
}

const val SELECT_DRAG_NOTICE = "Ziehen zum Verschieben. Esc hebt die Auswahl auf."
const val SELECT_EMPTY_NOTICE = "Im gewählten Bereich wurde keine Handschrift gefunden."
const val SELECT_HINT_NOTICE = "Ziehe einen Rahmen um die Handschrift, die du verschieben möchtest."
const val SELECT_CLEARED_NOTICE = "Auswahl aufgehoben."

/** A stroke counts when at least half of its samples sit inside the loop. */
fun lassoHits(strokes: List<InkStroke>, polygon: List<StrokePoint>): Set<Int> {
    if (polygon.size < 3) return emptySet()
    return strokes.mapIndexedNotNull { index, stroke ->
        if (stroke.points.isEmpty()) return@mapIndexedNotNull null
        if (stroke.isFill()) {
            // A fill is picked up by the centre of its box, not by its many outline points.
            val box = stroke.bounds()
            if (box[0].isNaN()) return@mapIndexedNotNull null
            return@mapIndexedNotNull if (pointInPolygon((box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0, polygon)) index else null
        }
        val inside = stroke.points.count { pointInPolygon(it.x, it.y, polygon) }
        if (inside.toDouble() / stroke.points.size >= 0.5) index else null
    }.toSet()
}

/** One lasso edit: delete, nudge, copy, or recolor. Copy and move use the desktop offset. */
fun applyLasso(
    strokes: List<InkStroke>,
    indexes: Set<Int>,
    action: String,
    dx: Double = 0.04,
    dy: Double = 0.04,
    color: String = "#202333",
): List<InkStroke> {
    if (indexes.isEmpty()) return strokes
    return when (action) {
        "delete" -> strokes.filterIndexed { index, _ -> index !in indexes }
        "recolor" -> strokes.mapIndexed { index, stroke -> if (index in indexes) stroke.copy(color = color) else stroke }
        "move" -> strokes.mapIndexed { index, stroke ->
            if (index !in indexes) stroke
            else stroke.copy(points = stroke.points.map { it.copy(x = it.x + dx, y = it.y + dy) })
        }
        "copy" -> strokes + strokes.mapIndexedNotNull { index, stroke ->
            if (index !in indexes) null
            else stroke.copy(points = stroke.points.map { it.copy(x = it.x + dx, y = it.y + dy) })
        }
        else -> strokes
    }
}

fun lassoActionNotice(action: String): String = when (action) {
    "move" -> "Auswahl verschoben."
    "copy" -> "Auswahl kopiert."
    "recolor" -> "Auswahl gefärbt."
    "delete" -> "Auswahl gelöscht."
    else -> ""
}
