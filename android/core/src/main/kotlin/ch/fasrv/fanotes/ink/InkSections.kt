package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import java.util.UUID

/*
 * Collapsible handwriting sections, the Android port of desktop `fanotes/src/lib/inkSections.ts` (format and
 * operations) and of the section handlers of `DrawingBoard.tsx` (the page grow and shrink around each operation).
 *
 * A section is a band on the ink sheet: a header (typed title or handwriting) and a body down to the next header.
 * A subsection is the same band one level inside a section. Collapsing lifts the body ink (and parked subsections and
 * placed pictures) off the sheet and pulls everything below up; expanding puts it back. `left` and `width` are the
 * band's left and right edges (0–1 of the sheet), shared by every band; changing them moves no ink.
 *
 * Every operation here takes an [InkDocument] and returns a new one; nothing is mutated. The `…WithPictures` variants
 * also move placed pictures and text boxes (note text fields) like ink and report where they went (see
 * [SectionPicturesEdit]): a picture or box whose top lies in a header or body moves with that band, and one whose top
 * lies in a body folds away with it and comes back on unfold.
 *
 * Nothing stored is dropped: unknown fields of a section and of its hidden box are written back as they were, and a
 * stored section this client cannot use (bad edges, a subsection without its section) stays in the file verbatim.
 */

/** Height of the title band in sheet px. Desktop `SECTION_HEADER_PX`. */
const val SECTION_HEADER_PX = 72.0
/** A subsection header is shorter so it reads as nested. Desktop `SUBSECTION_HEADER_PX`. */
const val SUBSECTION_HEADER_PX = 48.0
/** Room kept below the lowest stroke of a body. Desktop `SECTION_BODY_MARGIN_PX` (= `WRITE_MARGIN_X`). */
const val SECTION_BODY_MARGIN_PX = WRITE_MARGIN_X
/** Least body height under a new header when another header follows. Desktop `SECTION_MIN_BODY_PX`. */
const val SECTION_MIN_BODY_PX = 144.0
/** Shortest body the height bar can be dragged to. Desktop `SECTION_RESIZE_MIN_BODY_PX`. */
const val SECTION_RESIZE_MIN_BODY_PX = 32.0
/** Shortest body kept when a subsection is inserted against the next header. Desktop `SUBSECTION_MIN_BODY_PX`. */
const val SUBSECTION_MIN_BODY_PX = 96.0
/** Narrowest band, as a fraction of the sheet (right edge minus left edge). Desktop `SUBSECTION_WIDTH_MIN`. */
const val SUBSECTION_WIDTH_MIN = 0.28
const val SUBSECTION_WIDTH_MAX = 1.0
/** Typed title length in UTF-16 units. Desktop `SECTION_TITLE_MAX`. */
const val SECTION_TITLE_MAX = 120
/** The page never shrinks below this (desktop `WRITE_SLACK_HEIGHT`) and never grows past [WRITE_CAP_HEIGHT]. */
const val SECTION_SHEET_MIN_HEIGHT = WRITE_MARGIN_Y

const val SECTION_PLACE_HINT = "Auf das Blatt tippen, wo der Abschnitt beginnen soll · Esc bricht ab."
const val SECTION_PLACE_BLOCKED = "Hier ist bereits ein Abschnittstitel."
const val SECTION_PLACE_DONE = "Abschnitt eingefügt · Titel in die Kopfzeile schreiben, Pfeil klappt den Inhalt ein."
const val SECTION_PLACE_CANCELLED = "Abschnitt nicht eingefügt."
const val SECTION_GUIDE_LABEL = "Neuer Abschnitt"

/** A placed picture folded away with a body: worksheet id and top edge, 0–1 of the hidden box height. */
data class HiddenSectionPicture(
    val id: String,
    val y: Double,
    /** Other fields of the stored entry, written back unchanged. */
    val extra: JsonValue.Obj? = null,
)

/**
 * A text box (note text field) folded away with a body: its id and top edge, 0–1 of the hidden box height. The box
 * itself, with its text, stays in the note's `textFields`; only its place while folded is kept here (`hidden.textFields`).
 */
data class HiddenSectionTextBox(
    val id: String,
    val y: Double,
    /** Other fields of the stored entry, written back unchanged. */
    val extra: JsonValue.Obj? = null,
)

data class HiddenSectionInk(
    /** Sheet px the hidden strokes are normalised against. */
    val widthPx: Double,
    val heightPx: Double,
    /** Body ink, x 0–1 of [widthPx], y 0–1 of [heightPx] from the body top. */
    val strokes: List<InkStroke>,
    /** Stored strokes that did not parse. Kept verbatim so a re-save never drops ink we could not read. */
    val rawStrokes: List<JsonValue> = emptyList(),
    /** Fields of the stored hidden object this client does not know, written back unchanged. */
    val extra: JsonValue.Obj? = null,
    /** Subsections parked in this body; their `top`/`bodyTop` are 0–1 of this box, not of the sheet. */
    val sections: List<InkSection> = emptyList(),
    /** Placed pictures folded away with this body. */
    val pictures: List<HiddenSectionPicture> = emptyList(),
    /** Parked entries that could not be read; written back while the body stays folded. */
    val rawSections: List<JsonValue> = emptyList(),
    /** Picture entries that could not be read; written back while the body stays folded. */
    val rawPictures: List<JsonValue> = emptyList(),
    /** Text boxes folded away with this body (stored as `textFields`). */
    val textBoxes: List<HiddenSectionTextBox> = emptyList(),
    /** Text box entries that could not be read; written back while the body stays folded. */
    val rawTextBoxes: List<JsonValue> = emptyList(),
)

data class InkSection(
    val id: String,
    /** Header top edge, 0–1 of the sheet (of the parent's hidden box while parked). */
    val top: Double,
    /** Header bottom edge = body top. */
    val bodyTop: Double,
    val collapsed: Boolean = false,
    val hidden: HiddenSectionInk? = null,
    /** The stored `hidden` value when it could not be used (bad box, or on an open section); written back unchanged. */
    val rawHidden: JsonValue? = null,
    /** Null for a section; a subsection names its section (one level only). */
    val parentId: String? = null,
    /** Left edge of the band, 0–1 of the sheet. */
    val left: Double = 0.0,
    /** Right edge of the band, 0–1 of the sheet (the desktop calls it `width`). */
    val width: Double = 1.0,
    /** Typed title; empty when there is none (the header may still hold handwriting, see [sectionHeaderStrokeIndexes]). */
    val title: String = "",
    /** Fields of the stored section this client does not know, written back unchanged. */
    val extra: JsonValue.Obj? = null,
) {
    val isSubsection: Boolean get() = parentId != null
}

/**
 * The result of a section operation: the new [document], the new top edge (paper widths, the unit of a worksheet's
 * `placement.y`) of every picture on show whose place the edit decided ([moves]), and the worksheet ids folded away in
 * collapsed bodies afterwards ([hidden]). [changed] is false when the operation did nothing (then [document] is the
 * input). [sectionId] names the section an insert created. [textBoxMoves] and [hiddenTextBoxes] are the same for the
 * text boxes given as [SheetTextBoxSpan]s (top edge in paper widths; apply them with `noteTextFieldsAfterSectionEdit`).
 * [turns] is what the operation did to the paper, for the undo and redo of what lies on it.
 */
data class SectionPicturesEdit(
    val document: InkDocument,
    val moves: Map<String, Double>,
    val hidden: Set<String>,
    val changed: Boolean = true,
    val sectionId: String? = null,
    val textBoxMoves: Map<String, Double> = emptyMap(),
    val hiddenTextBoxes: Set<String> = emptySet(),
    val turns: SectionTurns = SectionTurns.NONE,
)

typealias SectionEdit = SectionPicturesEdit

/**
 * A placed picture (worksheet record) as the section edit sees it: top and bottom edge in paper widths, the unit of
 * its `placement.y`. One paper width is the sheet width ([InkDocument.sourceWidth]).
 */
data class SheetPictureSpan(val id: String, val top: Double, val bottom: Double)

/**
 * A text box (note text field) on a handwriting sheet as the section edit sees it: [id] is the field id, [top] and
 * [bottom] its edges in paper widths from the sheet top (the field's `y * aspect`, see `sectionTextBoxSpans`), like a
 * picture. One paper width is the sheet width. Boxes on a PDF page are never given.
 */
data class SheetTextBoxSpan(val id: String, val top: Double, val bottom: Double)

// ── Reading and writing ─────────────────────────────────────────────────────────────────────────────────────────────

/** The usable sections, sorted by `top` (stable). Desktop `deserializeSections`. */
fun sectionsOf(document: InkDocument): List<InkSection> {
    val raw = document.extras["sections"] as? JsonValue.Arr ?: return emptyList()
    return readSectionArray(raw.items).accepted
}

/** Writes [sections] (sorted by top, desktop `serializeSections`) plus every stored entry this client could not use. */
fun withSections(document: InkDocument, sections: List<InkSection>): InkDocument = withSections(document, sections, emptyList())

/** [withSections] that also keeps [moreUnreadable] (stored entries an edit took out of a folded body) verbatim. */
internal fun withSections(document: InkDocument, sections: List<InkSection>, moreUnreadable: List<JsonValue>): InkDocument {
    val extras = document.extras.deepCopy() as JsonValue.Obj
    val unreadable = ((document.extras["sections"] as? JsonValue.Arr)?.items?.let { readSectionArray(it).rejected }.orEmpty() + moreUnreadable)
        .map { it.deepCopy() }
    if (sections.isEmpty() && unreadable.isEmpty()) extras.fields.remove("sections")
    else extras.put("sections", JsonValue.Arr((sections.sortedBy { it.top }.map { it.toJson() } + unreadable).toMutableList()))
    return document.copy(extras = extras)
}

/** Keeps a right edge inside the limits; anything not finite is the sheet's right edge. Desktop `clampSectionWidth`. */
fun clampSectionWidth(value: Double): Double =
    if (!value.isFinite()) 1.0 else minOf(SUBSECTION_WIDTH_MAX, maxOf(SUBSECTION_WIDTH_MIN, value))

/** Keeps a left edge on the sheet and the minimum span away from [right]. Desktop `clampSectionLeft`. */
fun clampSectionLeft(value: Double, right: Double): Double {
    val edge = if (right.isFinite()) right else SUBSECTION_WIDTH_MAX
    val maxLeft = maxOf(0.0, edge - SUBSECTION_WIDTH_MIN)
    if (!value.isFinite()) return 0.0
    return minOf(maxLeft, maxOf(0.0, value))
}

/**
 * Keeps a band at least the minimum span wide by moving its right edge out (the left edge stays on its ink); when
 * that would pass the sheet's right edge the band is the last minimum span of the sheet. Returns (left, right).
 * Desktop `fitSectionRight`.
 */
fun fitSectionEdges(left: Double, right: Double): Pair<Double, Double> {
    val minRight = left + SUBSECTION_WIDTH_MIN
    if (minRight >= SUBSECTION_WIDTH_MAX) return (SUBSECTION_WIDTH_MAX - SUBSECTION_WIDTH_MIN) to SUBSECTION_WIDTH_MAX
    val width = maxOf(clampSectionWidth(right), minRight)
    // `width - MIN` is how a reload clamps the left edge: taking it here keeps a save, load and save bit-identical.
    return minOf(left, width - SUBSECTION_WIDTH_MIN) to width
}

private val TITLE_CONTROL = Regex("[\\u0000-\\u001f\\u007f]")

/** Cuts to [SECTION_TITLE_MAX] UTF-16 units without leaving half a surrogate pair at the cut. */
internal fun clipSectionTitle(title: String): String {
    val clipped = if (title.length > SECTION_TITLE_MAX) title.substring(0, SECTION_TITLE_MAX) else title
    return if (clipped.isNotEmpty() && clipped.last().isHighSurrogate()) clipped.dropLast(1) else clipped
}

/** A saved or pasted title: no control characters, no surrounding space, capped. Desktop `readSectionTitle`. */
fun readSectionTitle(value: String?): String = if (value == null) "" else clipSectionTitle(value.replace(TITLE_CONTROL, "").trim())

/** A title as typed (desktop `setSectionTitle`): control characters out, capped, not trimmed (the save trims). */
fun typedSectionTitle(value: String): String = clipSectionTitle(value.replace(TITLE_CONTROL, ""))

private val SECTION_KNOWN_FIELDS = setOf("id", "top", "bodyTop", "collapsed", "parentId", "left", "width", "title", "hidden")
private val HIDDEN_KNOWN_FIELDS = setOf("widthPx", "heightPx", "strokes", "sections", "pictures", "textFields")
private val PICTURE_ID = Regex("^[a-zA-Z0-9_-]{1,96}$")
/** Desktop `readHiddenTextFields`: the ids `noteTextField.ts` allows. */
private val TEXT_BOX_ID = Regex("^[a-zA-Z0-9._-]{1,96}$")

/** JavaScript `Number(value)` for the values a section field can hold; a missing field is NaN. */
private fun jsNumberOf(value: JsonValue?): Double = when (value) {
    null -> Double.NaN
    is JsonValue.Num -> value.value
    is JsonValue.Null -> 0.0
    is JsonValue.Bool -> if (value.value) 1.0 else 0.0
    is JsonValue.Str -> value.value.trim().let { if (it.isEmpty()) 0.0 else it.toDoubleOrNull() ?: Double.NaN }
    else -> Double.NaN
}

private class ReadSections(val accepted: List<InkSection>, val rejected: List<JsonValue>)
private class ReadEntry(val section: InkSection, val hadParent: Boolean, val raw: JsonValue)

private fun readSectionArray(items: List<JsonValue>): ReadSections {
    val (parsed, rejected) = readSectionList(items, allowNested = true)
    val topLevel = parsed.filter { it.section.parentId == null && !it.hadParent }.mapTo(HashSet()) { it.section.id }
    val accepted = ArrayList<InkSection>()
    val dropped = ArrayList(rejected)
    for (entry in parsed) {
        val keep = if (entry.section.parentId == null) !entry.hadParent else entry.section.parentId in topLevel
        if (keep) accepted += entry.section else dropped += entry.raw
    }
    return ReadSections(accepted.sortedBy { it.top }, dropped)
}

/**
 * The edges of a section as every reader takes them (desktop `readSectionEdges`; the cases of all are in
 * `fanotes/scripts/fixtures/section-read-cases.json`). A head above the page is read as one at its top, however far
 * above: raising a section used to round to whole px and could leave it there, and a reader that skipped the section
 * lost the handwriting folded away in it. When the whole head is above the page it keeps its height. Null: these are no
 * edges, and the entry is kept as it is stored.
 */
internal fun readSectionEdges(top: Double, bodyTop: Double): Pair<Double, Double>? {
    if (!top.isFinite() || !bodyTop.isFinite() || bodyTop <= top) return null
    val head = if (top < 0) 0.0 else top
    val body = if (top < 0 && !(bodyTop > 0)) bodyTop - top else bodyTop
    return if (body > 1.5) null else head to body
}

/** Desktop `readSectionList`: entries with unusable edges are returned as rejected (kept verbatim by the caller). */
private fun readSectionList(items: List<JsonValue>, allowNested: Boolean): Pair<List<ReadEntry>, List<JsonValue>> {
    val out = ArrayList<ReadEntry>()
    val rejected = ArrayList<JsonValue>()
    for (item in items) {
        val obj = item as? JsonValue.Obj
        if (obj == null) { rejected += item; continue }
        val edges = readSectionEdges(jsNumberOf(obj["top"]), jsNumberOf(obj["bodyTop"]))
        if (edges == null) { rejected += item; continue }
        val (top, bodyTop) = edges
        val rawId = (obj["id"] as? JsonValue.Str)?.value
        val id = if (rawId != null && rawId.length <= 64) rawId else "section-${out.size + 1}"
        val rawParent = (obj["parentId"] as? JsonValue.Str)?.value
        val hadParent = !rawParent.isNullOrEmpty()
        val parentId = if (hadParent && rawParent!!.length <= 64 && rawParent != id) rawParent else null
        val width = clampSectionWidth(jsNumberOf(obj["width"]))
        val left = clampSectionLeft(jsNumberOf(obj["left"]), width)
        val collapsed = (obj["collapsed"] as? JsonValue.Bool)?.value == true
        val hiddenValue = obj["hidden"]
        val hidden = (hiddenValue as? JsonValue.Obj)?.let { readHidden(it, id, allowNested) }
        val used = if (collapsed) hidden else null
        val rawHidden = if (used == null && hiddenValue != null && hiddenValue !is JsonValue.Null) hiddenValue.deepCopy() else null
        val extra = obj.fields.filterKeys { it !in SECTION_KNOWN_FIELDS }.takeIf { it.isNotEmpty() }
            ?.let { rest -> JsonValue.Obj(LinkedHashMap(rest.mapValues { (_, value) -> value.deepCopy() })) }
        out += ReadEntry(
            InkSection(
                id = id,
                top = top,
                bodyTop = bodyTop,
                collapsed = collapsed,
                hidden = used,
                rawHidden = rawHidden,
                parentId = parentId,
                left = left,
                width = width,
                title = readSectionTitle((obj["title"] as? JsonValue.Str)?.value),
                extra = extra,
            ),
            hadParent,
            item,
        )
    }
    return out to rejected
}

private fun readHidden(obj: JsonValue.Obj, ownerId: String, allowNested: Boolean): HiddenSectionInk? {
    val widthPx = jsNumberOf(obj["widthPx"])
    val heightPx = jsNumberOf(obj["heightPx"])
    if (!widthPx.isFinite() || widthPx <= 0 || !heightPx.isFinite() || heightPx <= 0) return null
    val stored = (obj["strokes"] as? JsonValue.Arr)?.items.orEmpty()
    val parsed = stored.map { (it as? JsonValue.Obj)?.let(::parseStroke) }
    val nested = if (allowNested) readSectionList((obj["sections"] as? JsonValue.Arr)?.items.orEmpty(), allowNested = false) else null
    // A subsection's own box has no parked bands (one level only); a stored `sections` there stays as an unknown field.
    val known = if (allowNested) HIDDEN_KNOWN_FIELDS else HIDDEN_KNOWN_FIELDS - "sections"
    val (pictures, rawPictures) = readHiddenPictures(obj["pictures"])
    val (textPlaces, rawTextBoxes) = readHiddenPlaces(obj["textFields"], TEXT_BOX_ID)
    return HiddenSectionInk(
        widthPx = widthPx,
        heightPx = heightPx,
        strokes = parsed.filterNotNull(),
        rawStrokes = stored.filterIndexed { index, _ -> parsed[index] == null }.map { it.deepCopy() } + misplaced(obj["strokes"]),
        extra = obj.fields.filterKeys { it !in known }.takeIf { it.isNotEmpty() }
            ?.let { rest -> JsonValue.Obj(LinkedHashMap(rest.mapValues { (_, value) -> value.deepCopy() })) },
        sections = nested?.first.orEmpty().map { entry ->
            val width = clampSectionWidth(entry.section.width)
            entry.section.copy(parentId = ownerId, width = width, left = clampSectionLeft(entry.section.left, width))
        },
        pictures = pictures,
        rawSections = nested?.second.orEmpty().map { it.deepCopy() } + (if (allowNested) misplaced(obj["sections"]) else emptyList()),
        rawPictures = rawPictures + misplaced(obj["pictures"]),
        textBoxes = textPlaces.map { (id, y, extra) -> HiddenSectionTextBox(id, y, extra) },
        rawTextBoxes = rawTextBoxes + misplaced(obj["textFields"]),
    )
}

/**
 * A list field of a hidden box holding something other than a list: no client reads it, but it is kept as one
 * opaque entry of that list so a later save does not drop it.
 */
private fun misplaced(value: JsonValue?): List<JsonValue> =
    if (value == null || value is JsonValue.Arr || value is JsonValue.Null) emptyList() else listOf(value.deepCopy())

/** Desktop `readHiddenPictures`; entries it would drop are returned second, to be kept verbatim while folded. */
private fun readHiddenPictures(value: JsonValue?): Pair<List<HiddenSectionPicture>, List<JsonValue>> {
    val (places, raw) = readHiddenPlaces(value, PICTURE_ID)
    return places.map { (id, y, extra) -> HiddenSectionPicture(id, y, extra) } to raw
}

private data class HiddenPlace(val id: String, val y: Double, val extra: JsonValue.Obj?)

/** Desktop `readHiddenPlaces` (pictures and text boxes); entries it would drop are returned second, to be kept verbatim. */
private fun readHiddenPlaces(value: JsonValue?, idPattern: Regex): Pair<List<HiddenPlace>, List<JsonValue>> {
    val items = (value as? JsonValue.Arr)?.items ?: return emptyList<HiddenPlace>() to emptyList()
    val seen = HashSet<String>()
    val places = ArrayList<HiddenPlace>()
    val raw = ArrayList<JsonValue>()
    for (item in items) {
        val entry = item as? JsonValue.Obj
        val id = entry?.string("id")
        val y = entry?.get("y") as? JsonValue.Num
        if (entry == null || id == null || !idPattern.matches(id) || id in seen || y == null || !y.value.isFinite()) {
            raw += item.deepCopy()
            continue
        }
        seen += id
        val extra = entry.fields.filterKeys { it != "id" && it != "y" }.takeIf { it.isNotEmpty() }
            ?.let { rest -> JsonValue.Obj(LinkedHashMap(rest.mapValues { (_, v) -> v.deepCopy() })) }
        places += HiddenPlace(id, y.value.coerceIn(0.0, 1.0), extra)
    }
    return places to raw
}

private fun placeJson(id: String, y: Double, extra: JsonValue.Obj?): JsonValue.Obj = JsonValue.Obj().also { entry ->
    entry.put("id", jsonString(id))
    entry.put("y", jsonNumber(y))
    extra?.fields?.forEach { (key, value) -> if (key != "id" && key != "y") entry.put(key, value.deepCopy()) }
}

/** Desktop `serializeOne`, then the fields this client does not know. */
internal fun InkSection.toJson(): JsonValue.Obj = JsonValue.Obj().also { obj ->
    obj.put("id", jsonString(id))
    // As every reader takes them: older versions leave out a section whose head is above the page.
    val edges = readSectionEdges(top, bodyTop)
    obj.put("top", jsonNumber(edges?.first ?: top))
    obj.put("bodyTop", jsonNumber(edges?.second ?: bodyTop))
    obj.put("collapsed", jsonBool(collapsed))
    if (parentId != null) obj.put("parentId", jsonString(parentId))
    if (left != 0.0 && !left.isNaN()) obj.put("left", jsonNumber(left))
    if (width != 1.0) obj.put("width", jsonNumber(width))
    val typed = title.trim()
    if (typed.isNotEmpty()) obj.put("title", jsonString(clipSectionTitle(typed)))
    obj.put("hidden", hidden?.toJson() ?: rawHidden?.deepCopy() ?: JsonValue.Null)
    extra?.fields?.forEach { (key, value) -> if (key !in SECTION_KNOWN_FIELDS) obj.put(key, value.deepCopy()) }
}

private fun HiddenSectionInk.toJson(): JsonValue.Obj = JsonValue.Obj().also { obj ->
    obj.put("widthPx", jsonNumber(widthPx))
    obj.put("heightPx", jsonNumber(heightPx))
    obj.put("strokes", JsonValue.Arr((strokes.map { it.toJson() } + rawStrokes.map { it.deepCopy() }).toMutableList()))
    if (sections.isNotEmpty() || rawSections.isNotEmpty()) {
        obj.put("sections", JsonValue.Arr((sections.sortedBy { it.top }.map { it.toJson() } + rawSections.map { it.deepCopy() }).toMutableList()))
    }
    if (pictures.isNotEmpty() || rawPictures.isNotEmpty()) {
        obj.put("pictures", JsonValue.Arr((pictures.map { placeJson(it.id, it.y, it.extra) } + rawPictures.map { it.deepCopy() }).toMutableList()))
    }
    if (textBoxes.isNotEmpty() || rawTextBoxes.isNotEmpty()) {
        obj.put("textFields", JsonValue.Arr((textBoxes.map { placeJson(it.id, it.y, it.extra) } + rawTextBoxes.map { it.deepCopy() }).toMutableList()))
    }
    extra?.fields?.forEach { (key, value) -> if (key !in obj.fields) obj.put(key, value.deepCopy()) }
}

// ── Read model ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Sections only (no subsections), sorted by top. The n-th one goes with the n-th markdown heading. */
fun topLevelSections(document: InkDocument): List<InkSection> = sectionsOf(document).filter { it.parentId == null }

/** Index among sections only; a subsection does not take a heading slot. -1 for a subsection or an unknown id. */
fun topLevelSectionIndex(document: InkDocument, id: String): Int = topLevelSections(document).indexOfFirst { it.id == id }

/**
 * Header-ink rule (desktop `isInHeader` / `headerStrokeCount`): a stroke belongs to a section's handwritten title when
 * its top lies in the header band, `top <= strokeTop < bodyTop`, whatever its x. Indexes into [InkDocument.strokes].
 */
fun sectionHeaderStrokeIndexes(document: InkDocument, id: String): List<Int> {
    val section = sectionsOf(document).find { it.id == id } ?: return emptyList()
    return document.strokes.indices.filter { index ->
        val top = sectionStrokeTop(document.strokes[index])
        top >= section.top && top < section.bodyTop
    }
}

/** True when the section's header holds ink (desktop `titledSectionIds`): the placeholder is then not shown. */
fun sectionHasHandwrittenTitle(document: InkDocument, id: String): Boolean = sectionHeaderStrokeIndexes(document, id).isNotEmpty()

/** Strokes folded away in a collapsed section, its parked subsections' folded strokes included (desktop badge count). */
fun hiddenSectionStrokeCount(section: InkSection): Int {
    val hidden = section.hidden ?: return 0
    return hidden.strokes.count { placedIdOf(it) == null } + hidden.sections.sumOf { child -> child.hidden?.strokes?.count { placedIdOf(it) == null } ?: 0 }
}

/** One section as a UI shows it. [right] is the band's right edge (stored as `width`). */
data class SectionInfo(
    val id: String,
    val parentId: String?,
    val title: String,
    val left: Double,
    val right: Double,
    val top: Double,
    val bodyTop: Double,
    val collapsed: Boolean,
    val hiddenStrokeCount: Int,
    val headerHasInk: Boolean,
)

/** The read model per section, sorted by top. */
fun sectionInfos(document: InkDocument): List<SectionInfo> {
    val sections = sectionsOf(document)
    if (sections.isEmpty()) return emptyList()
    val tops = document.strokes.map(::sectionStrokeTop)
    return sections.map { section ->
        val right = clampSectionWidth(section.width)
        SectionInfo(
            id = section.id,
            parentId = section.parentId,
            title = section.title,
            left = clampSectionLeft(section.left, right),
            right = right,
            top = section.top,
            bodyTop = section.bodyTop,
            collapsed = section.collapsed,
            hiddenStrokeCount = hiddenSectionStrokeCount(section),
            headerHasInk = tops.any { it >= section.top && it < section.bodyTop },
        )
    }
}

/** Worksheet ids of every picture folded away in these sections, nested subsections included. Desktop `hiddenSectionPictureIds`. */
fun hiddenSectionPictureIds(document: InkDocument): Set<String> {
    val ids = LinkedHashSet<String>()
    fun walk(list: List<InkSection>) {
        for (section in list) {
            val hidden = section.hidden ?: continue
            hidden.pictures.forEach { ids += it.id }
            walk(hidden.sections)
        }
    }
    walk(sectionsOf(document))
    return ids
}

/** Ids of every text box folded away in these sections, nested subsections included. Desktop `hiddenSectionTextFieldIds`. */
fun hiddenSectionTextBoxIds(document: InkDocument): Set<String> {
    val ids = LinkedHashSet<String>()
    fun walk(list: List<InkSection>) {
        for (section in list) {
            val hidden = section.hidden ?: continue
            hidden.textBoxes.forEach { ids += it.id }
            walk(hidden.sections)
        }
    }
    walk(sectionsOf(document))
    return ids
}

// ── Operations ──────────────────────────────────────────────────────────────────────────────────────────────────────

private fun newSectionId() = "section-${UUID.randomUUID().toString().take(8)}"

/** Done when a header was added, blocked when the tap landed on an existing title. */
fun sectionInsertNotice(before: InkDocument, after: InkDocument): String =
    if (sectionsOf(after).size == sectionsOf(before).size) SECTION_PLACE_BLOCKED else SECTION_PLACE_DONE

/**
 * A section header at [y] (0–1 of the sheet). The page grows by the header (plus room so the new body keeps
 * [SECTION_MIN_BODY_PX] against a header right below) and everything from [y] down moves by that. Unchanged when [y]
 * is inside a header. A section inserted through a body adopts the subsections below it. Desktop `insertSectionAt`.
 */
fun insertSectionWithPictures(document: InkDocument, y: Double, pictures: List<SheetPictureSpan> = emptyList(), id: String = newSectionId(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit =
    SectionWork(document, pictures, textBoxes).run { finish(insert(y, id, nested = false)) }

/**
 * A subsection header at [y]: only inside an open section's body (or a subsection's, then it becomes a sibling),
 * [SUBSECTION_HEADER_PX] tall, body kept at least [SUBSECTION_MIN_BODY_PX]. Desktop `insertSubsectionAt`.
 */
fun insertSubsectionWithPictures(document: InkDocument, y: Double, pictures: List<SheetPictureSpan> = emptyList(), id: String = newSectionId(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit =
    SectionWork(document, pictures, textBoxes).run { finish(insert(y, id, nested = true)) }

fun insertSection(document: InkDocument, y: Double): InkDocument = insertSectionWithPictures(document, y).document

fun insertSubsection(document: InkDocument, y: Double): InkDocument = insertSubsectionWithPictures(document, y).document

/**
 * Collapses or expands [id]. A collapse lifts the body ink, the subsections in it and the pictures whose top lies in
 * it into the section and pulls everything below up; the page shrinks by the body. An expand reverses it; parked
 * subsections come back as they were (a collapsed one stays collapsed). Desktop `toggleSection`.
 */
fun toggleSectionWithPictures(document: InkDocument, id: String, pictures: List<SheetPictureSpan> = emptyList(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit =
    SectionWork(document, pictures, textBoxes).run { finish(toggle(id)) }

fun toggleSection(document: InkDocument, id: String): InkDocument = toggleSectionWithPictures(document, id).document

/**
 * Dissolves [id] and its subsections. The ink stays where it is; a collapsed band (or subsection) is expanded first
 * so nothing folded is lost. Desktop `removeSection`.
 */
fun removeSectionWithPictures(document: InkDocument, id: String, pictures: List<SheetPictureSpan> = emptyList(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit =
    SectionWork(document, pictures, textBoxes).run { finish(remove(id)) }

fun removeSection(document: InkDocument, id: String): InkDocument = removeSectionWithPictures(document, id).document

/**
 * Merges the bands [ids]: the topmost stays and covers every band down through the lowest chosen one; those are
 * removed (with their subsections). Collapsed ones are expanded first. Ink stays. Desktop `commitMerge`.
 * Unchanged when fewer than two usable bands are named.
 */
fun mergeSectionsWithPictures(document: InkDocument, ids: List<String>, pictures: List<SheetPictureSpan> = emptyList(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit =
    SectionWork(document, pictures, textBoxes).run { finish(merge(ids)) }

fun mergeSections(document: InkDocument, ids: List<String>): InkDocument = mergeSectionsWithPictures(document, ids).document

/** What a merge of [ids] would do now: the band that stays and the bands removed. Null when nothing would merge. Desktop `planMergeSections`. */
data class SectionMergePlan(val keeperId: String, val removeIds: List<String>)

fun planSectionMerge(document: InkDocument, ids: List<String>): SectionMergePlan? = SectionWork(document, emptyList()).planMerge(ids)

/**
 * Moves the bottom edge of [id]'s body (the next header) by [deltaPx] sheet px; everything below moves with it and
 * the page grows or shrinks. A shrink stops at the body's ink (and pictures) plus the write margin, or at
 * [SECTION_RESIZE_MIN_BODY_PX]. Desktop `resizeSectionBody` (keyboard Alt+arrows use ±48 px, Shift ±192 px).
 */
fun resizeSectionBodyWithPictures(document: InkDocument, id: String, deltaPx: Double, pictures: List<SheetPictureSpan> = emptyList(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit =
    SectionWork(document, pictures, textBoxes).run { finish(shiftSection(id, deltaPx, header = false) != 0.0) }

/** A drag of the height bar: where it would end ([guideY], 0–1 of the sheet) and the px the drop applies. */
data class SectionResizeTarget(val deltaPx: Double, val guideY: Double)

/**
 * The height bar dragged so the body ends at [endY] (0–1 of the sheet, the pointer minus where it grabbed the bar).
 * Desktop `beginBodyResizeDrag` → `targetFor`. Null when [id] has no header below it (no bar).
 */
fun sectionBodyResizeTarget(document: InkDocument, id: String, endY: Double, pictures: List<SheetPictureSpan> = emptyList(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionResizeTarget? =
    SectionWork(document, pictures, textBoxes).bodyResizeTarget(id, endY)

/** Drop of the height bar at [endY]: [sectionBodyResizeTarget], then [resizeSectionBodyWithPictures]. */
fun resizeSectionBodyToWithPictures(document: InkDocument, id: String, endY: Double, pictures: List<SheetPictureSpan> = emptyList(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit {
    val target = sectionBodyResizeTarget(document, id, endY, pictures, textBoxes)
    if (target == null || target.deltaPx == 0.0) return SectionWork(document, pictures, textBoxes).finish(false)
    return resizeSectionBodyWithPictures(document, id, target.deltaPx, pictures, textBoxes)
}

/**
 * Moves [id]'s header by [deltaPx]: up into the free room above it (stops at the ink and minimum body above), or down,
 * which adds room above. Everything from the header down moves with it. Desktop `raiseSection` (Alt+Up ±48/192 px).
 */
fun moveSectionHeaderWithPictures(document: InkDocument, id: String, deltaPx: Double, pictures: List<SheetPictureSpan> = emptyList(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit =
    SectionWork(document, pictures, textBoxes).run { finish(shiftSection(id, deltaPx, header = true) != 0.0) }

/**
 * Moves [id] to [toIndex] among its siblings (0 is the top). Header, body ink, pictures and subsections travel
 * together; the page size does not change. Desktop `moveSectionTo` / `reorderSection` (Up/Down arrows ±1).
 */
fun reorderSectionWithPictures(document: InkDocument, id: String, toIndex: Int, pictures: List<SheetPictureSpan> = emptyList(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit =
    SectionWork(document, pictures, textBoxes).run { finish(reorder(id, toIndex)) }

/** Where a dragged header lands: a sibling slot ([reorderTo]) or a move into the free room above ([raisePx]). */
data class SectionDragTarget(
    /** Sibling index for [reorderSectionWithPictures], or null. */
    val reorderTo: Int?,
    /** Negative px for [moveSectionHeaderWithPictures], or null. */
    val raisePx: Double?,
    /** Where to draw the drop guide, 0–1 of the sheet; null when there is no guide. */
    val markY: Double?,
)

/**
 * A header dragged by its move grip: [pointerY] is the pointer, [topY] where the header top would land (pointer minus
 * the grab offset), both 0–1 of the sheet. Desktop `planSectionDrag` (as `beginSectionReorderDrag` uses it).
 */
fun sectionDragTarget(document: InkDocument, id: String, pointerY: Double, topY: Double): SectionDragTarget? =
    SectionWork(document, emptyList()).dragTarget(id, pointerY, topY)

/** Drops a header drag: [sectionDragTarget], then the reorder or the raise. */
fun dragSectionWithPictures(document: InkDocument, id: String, pointerY: Double, topY: Double, pictures: List<SheetPictureSpan> = emptyList(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit {
    val target = sectionDragTarget(document, id, pointerY, topY)
    return when {
        target?.reorderTo != null -> reorderSectionWithPictures(document, id, target.reorderTo, pictures, textBoxes)
        target?.raisePx != null -> moveSectionHeaderWithPictures(document, id, target.raisePx, pictures, textBoxes)
        else -> SectionWork(document, pictures, textBoxes).finish(false)
    }
}

/**
 * After the pen stroke at [strokeIndex] (in [InkDocument.strokes]) lands in an open body with a header below, the body
 * grows so the pen keeps the write margin before that header. Desktop `ensureSectionRoom` (`planBodyRoom` + `growBodyRoom`).
 */
fun growSectionRoomWithPictures(document: InkDocument, strokeIndex: Int, pictures: List<SheetPictureSpan> = emptyList(), textBoxes: List<SheetTextBoxSpan> = emptyList()): SectionEdit =
    SectionWork(document, pictures, textBoxes).run { finish(bodyRoom(strokeIndex)) }

/**
 * Sets the band edges (0–1 of the sheet) from [id]'s band: [left] and/or [right] (the stored `width`); a missing side
 * keeps [id]'s. The pair is clamped like the desktop (span at least [SUBSECTION_WIDTH_MIN]) and copied onto every
 * section, parked ones included. No ink and no page change. Desktop `applySharedSectionEdges`.
 */
fun setSectionEdges(document: InkDocument, id: String, left: Double? = null, right: Double? = null): SectionEdit =
    SectionWork(document, emptyList()).run { finish(sharedEdges(id, left, right), fit = false) }

/** The typed title of [id] (control characters out, max [SECTION_TITLE_MAX]). No ink moves. Desktop `setSectionTitle`. */
fun setSectionTitle(document: InkDocument, id: String, title: String): SectionEdit =
    SectionWork(document, emptyList()).run { finish(title(id, title), fit = false) }

/**
 * Paper inserted on the left ([padX] sheet px) while a section is collapsed: its hidden ink is x 0–1 of the sheet
 * width at collapse, so without this the expand put it back [padX] too far left. Widening the hidden box by the pad
 * and moving its strokes right keeps the stored format (desktop `keepHiddenSectionInkOnPage`), parked subsections too.
 */
fun keepHiddenSectionInkOnPage(document: InkDocument, padX: Double): InkDocument {
    if (!(padX > 0.0) || !padX.isFinite()) return document
    val sections = sectionsOf(document)
    if (sections.none { it.hidden != null }) return document
    fun visit(list: List<InkSection>): List<InkSection> = list.map { section ->
        val hidden = section.hidden ?: return@map section
        if (!(hidden.widthPx > 0.0)) return@map section
        val width = hidden.widthPx + padX
        section.copy(hidden = hidden.copy(
            widthPx = width,
            strokes = hidden.strokes.map { stroke ->
                stroke.copy(points = stroke.points.map { if (it.x.isFinite()) it.copy(x = (it.x * hidden.widthPx + padX) / width) else it })
            },
            sections = visit(hidden.sections),
        ))
    }
    return withSections(document, visit(sections))
}

/**
 * The page's x axis was remapped (x' = (x * prev + pad) / next, a left pad or a wider sheet): a narrowed band edge is
 * an x fraction of the same sheet and takes the same map. An edge stored exactly at 0 or 1 is the untouched full width
 * and stays on the sheet's edge. The minimum span is then kept ([fitSectionEdges]); parked bands too. Desktop
 * `keepSectionEdgesOnPage`.
 */
fun keepSectionEdgesOnPage(document: InkDocument, prev: Double, next: Double, pad: Double): InkDocument {
    if (!(prev > 0.0) || !(next > 0.0) || !pad.isFinite()) return document
    val sections = sectionsOf(document)
    if (sections.isEmpty()) return document
    fun remap(value: Double) = (value * prev + pad) / next
    var moved = false
    fun visit(list: List<InkSection>): List<InkSection> = list.map { section ->
        val left = if (section.left.isFinite()) section.left else 0.0
        val right = if (section.width.isFinite()) section.width else 1.0
        val (nextLeft, nextRight) = fitSectionEdges(
            if (left == 0.0) 0.0 else maxOf(0.0, remap(left)),
            if (right == 1.0) 1.0 else remap(right),
        )
        if (kotlin.math.abs(nextLeft - left) > 1e-9 || kotlin.math.abs(nextRight - right) > 1e-9) moved = true
        val hidden = section.hidden
        section.copy(left = nextLeft, width = nextRight, hidden = hidden?.copy(sections = visit(hidden.sections)))
    }
    val remapped = visit(sections)
    return if (moved) withSections(document, remapped) else document
}

// ── Lasso ───────────────────────────────────────────────────────────────────────────────────────────────────────────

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
