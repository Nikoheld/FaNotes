package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/*
 * The section operations, ported line by line from desktop `inkSections.ts` and the section handlers of
 * `DrawingBoard.tsx`. The desktop mutates points in place and grows or shrinks the page around each step
 * (`setPageExtent` remaps every tracked point y' = y * prev / next). [SectionWork] is that board for one operation:
 * a mutable copy of the strokes, picture and text box stand-ins and sections, the same steps in the same order, then [finish]
 * builds the new immutable document. Keep the order of the steps as on the desktop: the parity fixtures
 * (`fanotes/scripts/generate-android-section-fixtures.mjs`) compare the results to 1e-9.
 */

private const val PICTURE_MARK = "sheet-picture:"
private const val TEXT_BOX_MARK = "sheet-text-field:"

/** Keys of a usable hidden box: a stored `hidden` with any of them is more than what an expand leaves behind. */
private val BOX_FIELDS = setOf("widthPx", "heightPx", "strokes", "sections")

/** JavaScript `Math.round`: halves go up. */
private fun jsRound(value: Double): Double = floor(value + 0.5)

internal fun pictureIdOf(stroke: InkStroke): String? =
    if (stroke.color.startsWith(PICTURE_MARK)) stroke.color.removePrefix(PICTURE_MARK) else null

internal fun textBoxIdOf(stroke: InkStroke): String? =
    if (stroke.color.startsWith(TEXT_BOX_MARK)) stroke.color.removePrefix(TEXT_BOX_MARK) else null

/** A picture or text box stand-in: never saved, never counted as ink. */
internal fun placedIdOf(stroke: InkStroke): String? = pictureIdOf(stroke) ?: textBoxIdOf(stroke)

private fun standIn(mark: String, id: String, top: Double, bottom: Double) = InkStroke(
    listOf(
        StrokePoint(0.5, top, 0.0, 0.0, 0.0, 0.0, "section"),
        StrokePoint(0.5, max(top, bottom), 0.0, 0.0, 0.0, 0.0, "section"),
    ),
    0.0, false, mark + id,
)

/** A picture is a two-point stroke (top and bottom edge) while an edit runs, like the desktop stand-in. */
private fun pictureStandIn(id: String, top: Double, bottom: Double) = standIn(PICTURE_MARK, id, top, bottom)

/** A text box likewise (desktop `textFieldStandIn`). */
private fun textBoxStandIn(id: String, top: Double, bottom: Double) = standIn(TEXT_BOX_MARK, id, top, bottom)

/** Desktop `strokeTop`: the smallest y; non-finite samples do not count. */
internal fun sectionStrokeTop(stroke: InkStroke): Double {
    val bounds = stroke.bounds()
    if (!bounds[1].isNaN()) return bounds[1]
    var top = Double.POSITIVE_INFINITY
    for (point in stroke.points) if (point.y < top) top = point.y
    return top
}

internal fun sectionStrokeBottom(stroke: InkStroke): Double {
    val bounds = stroke.bounds()
    if (!bounds[3].isNaN()) return bounds[3]
    var bottom = Double.NEGATIVE_INFINITY
    for (point in stroke.points) if (point.y > bottom) bottom = point.y
    return bottom
}

/** A stroke during an operation: the moves since the start are recorded and applied once at the end. */
private class WStroke(val base: InkStroke, val picture: String?, val textBox: String? = null) {
    val placed: Boolean get() = picture != null || textBox != null

    var top = sectionStrokeTop(base)
    var bottom = sectionStrokeBottom(base)
    /** Each entry: [delta] for a shift, [prev, next] for a page remap. */
    private val ops = ArrayList<DoubleArray>(0)
    private var shifted = false

    fun shift(delta: Double) {
        top += delta
        bottom += delta
        ops += doubleArrayOf(delta)
        shifted = true
    }

    fun remap(prev: Double, next: Double) {
        top = keepMarkOnPage(top, prev, next)
        bottom = keepMarkOnPage(bottom, prev, next)
        ops += doubleArrayOf(prev, next)
    }

    fun points(): List<StrokePoint> {
        if (ops.isEmpty()) return base.points
        return base.points.map { point ->
            var y = point.y
            for (op in ops) y = if (op.size == 1) y + op[0] else keepMarkOnPage(y, op[0], op[1])
            point.copy(y = y)
        }
    }

    fun result(): InkStroke = when {
        ops.isEmpty() -> base
        // Page grows only: read through frames, like every other grow (no point is rewritten, the stroke keeps its id).
        !shifted -> base.reframed(ops.map { FrameOp(1.0, 1.0, 0.0, it[0], it[1], 0.0) })
        else -> base.copy(points = points())
    }
}

private class WHidden(
    var widthPx: Double,
    var heightPx: Double,
    var strokes: MutableList<InkStroke>,
    val rawStrokes: List<JsonValue>,
    val extra: JsonValue.Obj?,
    var sections: MutableList<WSection>,
    var pictures: MutableList<HiddenSectionPicture>?,
    var rawSections: List<JsonValue>,
    var rawPictures: List<JsonValue>,
    var textBoxes: MutableList<HiddenSectionTextBox>? = null,
    var rawTextBoxes: List<JsonValue> = emptyList(),
) {
    fun toHidden(): HiddenSectionInk = HiddenSectionInk(
        widthPx, heightPx, strokes.toList(), rawStrokes, extra, sections.map { it.toSection() }, pictures.orEmpty().toList(), rawSections, rawPictures,
        textBoxes.orEmpty().toList(), rawTextBoxes,
    )

    companion object {
        fun of(hidden: HiddenSectionInk): WHidden = WHidden(
            hidden.widthPx, hidden.heightPx, hidden.strokes.toMutableList(), hidden.rawStrokes, hidden.extra,
            hidden.sections.mapTo(ArrayList()) { WSection.of(it) }, hidden.pictures.toMutableList().takeIf { it.isNotEmpty() },
            hidden.rawSections, hidden.rawPictures, hidden.textBoxes.toMutableList().takeIf { it.isNotEmpty() }, hidden.rawTextBoxes,
        )
    }
}

private class WSection(
    val id: String,
    var parentId: String?,
    var left: Double,
    var width: Double,
    var top: Double,
    var bodyTop: Double,
    var collapsed: Boolean,
    var title: String,
    var hidden: WHidden?,
    var rawHidden: JsonValue?,
    val extra: JsonValue.Obj?,
) {
    fun toSection(): InkSection = InkSection(id, top, bodyTop, collapsed, hidden?.toHidden(), rawHidden, parentId, left, width, title, extra)

    companion object {
        fun of(section: InkSection): WSection = WSection(
            section.id, section.parentId, section.left, section.width, section.top, section.bodyTop, section.collapsed,
            section.title, section.hidden?.let { WHidden.of(it) }, section.rawHidden, section.extra,
        )
    }
}

private class ResizePlan(val deltaPx: Double, val next: WSection)
private class Span(val start: Double, val end: Double)

internal class SectionWork(
    private val document: InkDocument,
    pictures: List<SheetPictureSpan>,
    textBoxes: List<SheetTextBoxSpan> = emptyList(),
) {
    private val width = document.sourceWidth
    private var height = document.sourceHeight
    /** Desktop `strokesRef`: the ink, plus picture stand-ins an expand brought back. */
    private val ink: MutableList<WStroke> = document.strokes.mapTo(ArrayList(document.strokes.size)) { WStroke(it, null) }
    /** Desktop `pictureStandInsRef`: the pictures, then the text boxes, on show when the edit began. */
    private val standIns: MutableList<WStroke>
    /** Desktop `sectionsRef`, in its order (sorted by top at the start of every operation). */
    private val sections: MutableList<WSection> = sectionsOf(document).mapTo(ArrayList()) { WSection.of(it) }
    private val addedRawSections = ArrayList<JsonValue>()
    private var createdId: String? = null
    /** What this operation did to the paper; see [SectionTurns]. */
    private val turns = ArrayList<SectionTurns.Turn>()

    /** px from the paper's origin; a page that grows or shrinks at its bottom keeps them. */
    private fun paperPx(y: Double) = y * height - document.originY

    init {
        val folded = hiddenSectionPictureIds(document)
        val unit = document.sourceWidth / document.sourceHeight.coerceAtLeast(1.0)
        standIns = pictures.filter { it.id !in folded && it.top.isFinite() && it.bottom.isFinite() }
            .distinctBy { it.id }
            .mapTo(ArrayList()) { WStroke(pictureStandIn(it.id, it.top * unit, it.bottom * unit), it.id) }
        val foldedBoxes = hiddenSectionTextBoxIds(document)
        textBoxes.filter { it.id !in foldedBoxes && it.top.isFinite() && it.bottom.isFinite() }
            .distinctBy { it.id }
            .mapTo(standIns) { WStroke(textBoxStandIn(it.id, it.top * unit, it.bottom * unit), null, it.id) }
    }

    /** Every stroke the desktop tracks (`forEachTrackedStroke`); also what `withSectionPictures` hands a plan. */
    private fun tracked(): List<WStroke> = if (standIns.isEmpty()) ink else ink + standIns

    // ── Page extent (DrawingBoard `setPageExtent`, `growSheetBy`) ──

    private fun setPageExtent(target: Double) {
        val next = min(WRITE_CAP_HEIGHT, max(SECTION_SHEET_MIN_HEIGHT, jsRound(target)))
        val prev = height
        if (next == prev) return
        height = next
        if (abs(next - prev) < STAY_PUT_PAD_EPSILON) return
        for (stroke in tracked()) stroke.remap(prev, next)
        for (section in sections) {
            section.top = keepMarkOnPage(section.top, prev, next)
            section.bodyTop = keepMarkOnPage(section.bodyTop, prev, next)
        }
    }

    private fun growSheetBy(px: Double) {
        if (px > 0) setPageExtent(height + px)
    }

    /**
     * The page never ends above the head of a section on it (its `bodyTop`). A fold takes the body off the page, and the
     * body of the last section reaches past the end where the lowest ink is closer to the end than the write margin: the
     * head was then left below the end, and past one and a half pages no client reads the section. Only the height grows,
     * no point moves on the paper. A PDF sheet is its pages and does not grow for it. At the maximum height the page
     * cannot grow either, and the head stays below the end.
     */
    private fun keepHeadsOnPage() {
        if (PDF_INK_LAYOUT_KEY in document.extras.fields) return
        val lowest = sections.maxOfOrNull { it.bodyTop } ?: return
        val px = lowest * height
        // A head at the very end of the page is on it, also on a page whose height is no whole number.
        if (px > height + 1e-3) setPageExtent(ceil(px - 1e-6))
    }

    /**
     * Desktop `fitPageToInk`, which follows every section edit but titles and edges: the page ends no closer than
     * [WRITE_MARGIN_Y] below the lowest stroke on it. It only grows. A fold shrinks the page by what it hid, and a long
     * stroke that stayed (a margin line, a frame) would otherwise hang below the end, unseen and not to be rubbed out.
     * Height only: a section edit moves no ink sideways. A PDF sheet (`ink.pdfLayout`) is left alone, as on the desktop.
     */
    private fun fitPageToInk() {
        if (PDF_INK_LAYOUT_KEY in document.extras.fields) return
        var lowest = 0.0
        for (stroke in ink) if (!stroke.placed && stroke.bottom.isFinite()) lowest = max(lowest, stroke.bottom)
        val target = lowest * height + WRITE_MARGIN_Y
        if (target > height && height < WRITE_CAP_HEIGHT) setPageExtent(target)
    }

    // ── Queries (inkSections.ts) ──

    private fun sorted(list: List<WSection> = sections) = list.sortedBy { it.top }

    private fun isInHeader(section: WSection, y: Double) = y >= section.top && y < section.bodyTop

    private fun sectionIndexAt(y: Double): Int {
        val sorted = sorted()
        var found = -1
        sorted.forEachIndexed { index, section -> if (y >= section.top) found = index }
        return if (found < 0) -1 else sections.indexOfFirst { it === sorted[found] }
    }

    private fun nextSectionTop(section: WSection): Double? {
        var next: Double? = null
        for (other in sections) {
            if (other === section || other.top < section.bodyTop) continue
            if (next == null || other.top < next) next = other.top
        }
        return next
    }

    private fun nextSpanTop(section: WSection): Double? {
        val parentId = section.parentId
        var next: Double? = null
        for (other in sections) {
            if (other === section || other.top < section.bodyTop) continue
            if (other.parentId == section.id) continue
            if (parentId == null) {
                if (other.parentId != null) continue
            } else if (other.parentId != null && other.parentId != parentId) {
                continue
            }
            if (next == null || other.top < next) next = other.top
        }
        return next
    }

    private fun bodyStrokes(strokes: List<WStroke>, section: WSection): List<WStroke> {
        val end = nextSpanTop(section) ?: Double.POSITIVE_INFINITY
        return strokes.filter { it.top >= section.bodyTop && it.top < end }
    }

    private fun collapsibleBodyEnd(strokes: List<WStroke>, section: WSection): Double {
        nextSpanTop(section)?.let { return it }
        var lowest = section.bodyTop
        for (stroke in bodyStrokes(strokes, section)) lowest = max(lowest, stroke.bottom)
        for (other in sections) {
            if (other.parentId != section.id || other.top < section.bodyTop) continue
            lowest = max(lowest, other.bodyTop)
        }
        return if (lowest == section.bodyTop) section.bodyTop else lowest + SECTION_BODY_MARGIN_PX / height
    }

    private fun minBodyHeightPx(strokes: List<WStroke>, section: WSection): Double {
        val next = nextSectionTop(section) ?: return 0.0
        val start = section.bodyTop
        var lowest = start
        for (stroke in strokes) {
            if (stroke.top >= section.top && stroke.top < next) lowest = max(lowest, stroke.bottom)
        }
        val contentPx = if (lowest > start) (lowest - start) * height + SECTION_BODY_MARGIN_PX else 0.0
        return min((next - start) * height, max(contentPx, SECTION_RESIZE_MIN_BODY_PX))
    }

    // ── Moves ──

    /** Desktop `shiftFrom`: strokes whose top is at or below [boundary] and section edges at or below it move by [delta]. */
    private fun shiftFrom(
        boundary: Double,
        delta: Double,
        skipStrokes: Set<WStroke> = emptySet(),
        skipTopOf: WSection? = null,
        skipBodyOf: WSection? = null,
    ) {
        if (delta == 0.0) return
        for (stroke in tracked()) {
            if (stroke in skipStrokes || stroke.top < boundary) continue
            stroke.shift(delta)
        }
        for (section in sections) {
            if (section !== skipTopOf && section.top >= boundary) section.top += delta
            if (section !== skipBodyOf && section.bodyTop >= boundary) section.bodyTop += delta
        }
    }

    // ── Insert (planInsertSection + insertSection, DrawingBoard insertSectionAt / insertSubsectionAt) ──

    fun insert(y: Double, id: String, nested: Boolean): Boolean {
        if (sections.any { isInHeader(it, y) }) return false
        var parentId: String? = null
        var headerPx = SECTION_HEADER_PX
        var minBodyPx = SECTION_MIN_BODY_PX
        if (nested) {
            val index = sectionIndexAt(y)
            val host = if (index < 0) null else sections[index]
            if (host == null) return false
            parentId = host.parentId ?: host.id
            val parent = sections.find { it.id == parentId } ?: return false
            if (parent.parentId != null || parent.collapsed) return false
            if (y < parent.bodyTop) return false
            val spanEnd = nextSpanTop(parent)
            if (spanEnd != null && y >= spanEnd) return false
            headerPx = SUBSECTION_HEADER_PX
            minBodyPx = SUBSECTION_MIN_BODY_PX
        }
        val yPx = y * height
        var growPx = headerPx
        var nextPx: Double? = null
        for (section in sections) {
            val topPx = section.top * height
            if (topPx >= yPx && (nextPx == null || topPx < nextPx)) nextPx = topPx
        }
        if (nextPx != null) {
            val bodyPx = nextPx - yPx
            if (bodyPx < minBodyPx) growPx += minBodyPx - bodyPx
        }
        val adopted = (if (parentId != null) sections.find { it.id == parentId } else null) ?: sections.firstOrNull()
        val right = if (adopted != null) clampSectionWidth(adopted.width) else 1.0
        val left = if (adopted != null) clampSectionLeft(adopted.left, right) else 0.0
        val section = WSection(id, parentId, left, right, y, y + headerPx / height, false, "", null, null, null)
        // Tracked before the grow so the new edges are remapped like every other point.
        sections += section
        growSheetBy(growPx)
        turns += SectionTurns.Shift(paperPx(section.top), growPx)
        shiftFrom(section.top, growPx / height, skipTopOf = section, skipBodyOf = section)
        if (section.parentId == null) {
            // A section inserted through an existing body takes the subsections that landed inside it.
            val spanEnd = nextSpanTop(section)
            for (other in sections) {
                if (other === section || other.parentId == null || other.top < section.bodyTop) continue
                if (spanEnd != null && other.top >= spanEnd) continue
                other.parentId = section.id
            }
        }
        createdId = id
        return true
    }

    // ── Collapse and expand ──

    fun toggle(id: String): Boolean {
        val section = sections.find { it.id == id } ?: return false
        if (section.collapsed) expand(section) else collapse(section)
        return true
    }

    /** Desktop `planCollapse` + `collapseSection` + the page shrink. */
    private fun collapse(section: WSection) {
        // A stored `hidden` this client could not use stays: what is left of an earlier fold (unknown fields and
        // picture entries no client reads) goes into the new box; anything holding ink or a box is kept whole as an
        // entry of its own ([keepApart]).
        val previous = section.rawHidden
        section.rawHidden = null
        var keptExtra: JsonValue.Obj? = null
        var keptPictures: List<JsonValue> = emptyList()
        var keptTextBoxes: List<JsonValue> = emptyList()
        val leftOver = previous is JsonValue.Obj && previous.fields.keys.none { it in BOX_FIELDS } &&
            (previous["pictures"] == null || previous["pictures"] is JsonValue.Arr) &&
            (previous["textFields"] == null || previous["textFields"] is JsonValue.Arr)
        if (leftOver) {
            previous as JsonValue.Obj
            keptExtra = JsonValue.Obj(LinkedHashMap(previous.fields.filterKeys { it != "pictures" && it != "textFields" })).takeIf { it.fields.isNotEmpty() }
            keptPictures = (previous["pictures"] as? JsonValue.Arr)?.items?.toList().orEmpty()
            keptTextBoxes = (previous["textFields"] as? JsonValue.Arr)?.items?.toList().orEmpty()
        } else if (previous != null) {
            keepApart(previous)
        }
        val content = tracked()
        val bodyEnd = collapsibleBodyEnd(content, section)
        val hiddenStrokes = bodyStrokes(content, section)
        val hiddenPx = max(0.0, (bodyEnd - section.bodyTop) * height)
        val hiddenSet: Set<WStroke> = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<WStroke, Boolean>()).also { it.addAll(hiddenStrokes) }
        val boxHeight = max(1.0, hiddenPx)
        val bodyTopPx = section.bodyTop * height
        val parked = ArrayList<WSection>()
        for (index in sections.indices.reversed()) {
            val other = sections[index]
            if (other.parentId != section.id || other.top < section.bodyTop || other.top >= bodyEnd) continue
            parked += other
            sections.removeAt(index)
        }
        parked.reverse()
        for (child in parked) {
            child.top = (child.top * height - bodyTopPx) / boxHeight
            child.bodyTop = (child.bodyTop * height - bodyTopPx) / boxHeight
        }
        section.hidden = WHidden(
            widthPx = width,
            heightPx = boxHeight,
            strokes = hiddenStrokes.mapTo(ArrayList()) { stroke ->
                stroke.base.copy(points = stroke.points().map { it.copy(y = (it.y * height - bodyTopPx) / boxHeight) })
            },
            rawStrokes = emptyList(),
            extra = keptExtra,
            sections = parked,
            pictures = null,
            rawSections = emptyList(),
            rawPictures = keptPictures,
            textBoxes = null,
            rawTextBoxes = keptTextBoxes,
        )
        section.collapsed = true
        // Edges sitting exactly on the body end land exactly on this body top: the expand shifts from that edge.
        val seamTops = sections.filter { it.top == bodyEnd }
        val seamBodies = sections.filter { it !== section && it.bodyTop == bodyEnd }
        if (hiddenPx > 0) turns += SectionTurns.Fold(section.id, paperPx(section.bodyTop), paperPx(bodyEnd), opens = false)
        shiftFrom(bodyEnd, -hiddenPx / height, skipStrokes = hiddenSet)
        for (other in seamTops) other.top = section.bodyTop
        for (other in seamBodies) other.bodyTop = section.bodyTop
        ink.removeAll { it in hiddenSet }
        standIns.removeAll { it in hiddenSet }
        if (hiddenPx > 0) setPageExtent(max(SECTION_SHEET_MIN_HEIGHT, height - hiddenPx))
    }

    /** Desktop `revealSectionPictures` + `growSheetBy` + `expandSection`. */
    private fun expand(section: WSection) {
        val hidden = section.hidden
        // What no client can put back on the page stays in the file. The box's unknown fields and the picture
        // entries no client reads stay on the open section as its `hidden` (the desktop reads an open section's
        // `hidden` as none); a later fold takes them into the new box again.
        val residual = hidden?.let { box ->
            val obj = JsonValue.Obj()
            box.extra?.fields?.forEach { (key, value) -> obj.put(key, value.deepCopy()) }
            if (box.rawPictures.isNotEmpty()) obj.put("pictures", JsonValue.Arr(box.rawPictures.map { it.deepCopy() }.toMutableList()))
            if (box.rawTextBoxes.isNotEmpty()) obj.put("textFields", JsonValue.Arr(box.rawTextBoxes.map { it.deepCopy() }.toMutableList()))
            obj.takeIf { it.fields.isNotEmpty() }
        }
        if (hidden != null) {
            val pictures = hidden.pictures
            if (!pictures.isNullOrEmpty()) hidden.strokes.addAll(pictures.map { pictureStandIn(it.id, it.y, it.y) })
            val boxes = hidden.textBoxes
            if (!boxes.isNullOrEmpty()) hidden.strokes.addAll(boxes.map { textBoxStandIn(it.id, it.y, it.y) })
            hidden.pictures = null
            hidden.rawPictures = emptyList()
            hidden.textBoxes = null
            hidden.rawTextBoxes = emptyList()
        }
        growSheetBy(hidden?.heightPx ?: 0.0)
        section.collapsed = false
        section.hidden = null
        // A box we could not use has no place on the page, but it stays in the file.
        section.rawHidden?.let(::keepApart)
        section.rawHidden = residual
        if (hidden == null) return
        if (hidden.rawStrokes.isNotEmpty()) {
            keepApart(JsonValue.Obj().also { box ->
                box.put("widthPx", jsonNumber(hidden.widthPx))
                box.put("heightPx", jsonNumber(hidden.heightPx))
                box.put("strokes", JsonValue.Arr(hidden.rawStrokes.map { it.deepCopy() }.toMutableList()))
            })
        }
        // Parked entries that could not be read go back to the section list as they are (kept, not shown).
        addedRawSections += hidden.rawSections
        turns += SectionTurns.Fold(section.id, paperPx(section.bodyTop), paperPx(section.bodyTop) + hidden.heightPx, opens = true)
        shiftFrom(section.bodyTop, hidden.heightPx / height, skipBodyOf = section)
        val bodyTopPx = section.bodyTop * height
        for (stroke in hidden.strokes) {
            val restored = stroke.copy(points = stroke.points.map { point ->
                point.copy(x = point.x * hidden.widthPx / width, y = (bodyTopPx + point.y * hidden.heightPx) / height)
            })
            ink += WStroke(restored, pictureIdOf(restored), textBoxIdOf(restored))
        }
        for (child in hidden.sections) {
            fun fromBox(y: Double) = if (hidden.heightPx > 0) (bodyTopPx + y * hidden.heightPx) / height else section.bodyTop
            child.top = fromBox(child.top)
            child.bodyTop = fromBox(child.bodyTop)
            sections += child
        }
    }

    /**
     * What a band held and no client can read gets an entry of the section list without edges, `{"hidden": …}`, which
     * every reader writes back as it is (desktop `serializeSections`). Not the stroke list: the desktop drops what it
     * cannot read there.
     */
    private fun keepApart(hidden: JsonValue) {
        addedRawSections += JsonValue.Obj().also { it.put("hidden", hidden.deepCopy()) }
    }

    /** Takes bands out; a stored `hidden` no client used stays in the file ([keepApart]). */
    private fun dropSections(ids: Set<String>) {
        for (section in sections) if (section.id in ids) section.rawHidden?.let(::keepApart)
        sections.removeAll { it.id in ids }
    }

    private fun release(section: WSection): Boolean {
        if (!section.collapsed) return false
        expand(section)
        return true
    }

    // ── Remove and merge ──

    fun remove(id: String): Boolean {
        val section = sections.find { it.id == id } ?: return false
        release(section)
        for (child in sections.filter { it.parentId == section.id }) release(child)
        val drop = HashSet<String>()
        drop += section.id
        sections.filter { it.parentId == section.id }.forEach { drop += it.id }
        dropSections(drop)
        return true
    }

    fun planMerge(ids: List<String>): SectionMergePlan? {
        val wanted = ids.toSet()
        val selected = sections.filter { it.id in wanted }
        if (selected.size < 2) return null
        var keeper = selected[0]
        var lowest = selected[0]
        for (section in selected) {
            if (section.top < keeper.top) keeper = section
            if (section.top >= lowest.top) lowest = section
        }
        if (keeper === lowest) return null
        val end = nextSpanTop(lowest) ?: Double.POSITIVE_INFINITY
        val removeIds = sections.filter { it !== keeper && it.top > keeper.top && it.top < end }.map { it.id }
        return if (removeIds.isNotEmpty()) SectionMergePlan(keeper.id, removeIds) else null
    }

    fun merge(ids: List<String>): Boolean {
        if (planMerge(ids) == null) return false
        fun expandTree(target: WSection) {
            release(target)
            for (child in sections.filter { it.parentId == target.id }) expandTree(child)
        }
        fun chosen() = ids.filter { id -> sections.any { it.id == id } }
        for (id in chosen()) sections.find { it.id == id }?.let(::expandTree)
        var plan = planMerge(chosen())
        if (plan != null) {
            for (id in plan.removeIds) sections.find { it.id == id }?.let(::expandTree)
            sections.find { it.id == plan!!.keeperId }?.let(::expandTree)
            plan = planMerge(chosen())
        }
        if (plan == null) return true
        // sectionsAfterMerge: children of a dropped band go too.
        val drop = plan.removeIds.toMutableSet()
        var grew = true
        while (grew) {
            grew = false
            for (section in sections) {
                val parent = section.parentId ?: continue
                if (section.id in drop || parent !in drop) continue
                drop += section.id
                grew = true
            }
        }
        dropSections(drop)
        return true
    }

    // ── Body height and header moves (planBodyResize, planSectionRaise, DrawingBoard applySectionShift) ──

    private fun planBodyResize(strokes: List<WStroke>, section: WSection, endY: Double, maxGrowPx: Double, knownMinBodyPx: Double? = null): ResizePlan? {
        if (section.collapsed) return null
        val nextTop = nextSectionTop(section) ?: return null
        val next = sections.find { it !== section && it.top == nextTop } ?: return null
        val bodyPx = (nextTop - section.bodyTop) * height
        val wantedPx = (endY - section.bodyTop) * height
        val targetPx = min(bodyPx + max(0.0, maxGrowPx), max(knownMinBodyPx ?: minBodyHeightPx(strokes, section), wantedPx))
        val deltaPx = jsRound(targetPx - bodyPx)
        return if (deltaPx == 0.0) null else ResizePlan(deltaPx, next)
    }

    private fun sectionRaiseLimit(strokes: List<WStroke>, section: WSection): Double {
        val top = section.top
        var above: WSection? = null
        for (other in sections) {
            if (other.top < top && (above == null || other.top > above.top)) above = other
        }
        if (above != null) {
            if (above.collapsed) return top
            return min(top, above.bodyTop + minBodyHeightPx(strokes, above) / height)
        }
        var lowest: Double? = null
        for (stroke in strokes) {
            if (stroke.top < top) lowest = max(lowest ?: 0.0, stroke.bottom)
        }
        return min(top, if (lowest == null) 0.0 else lowest + SECTION_BODY_MARGIN_PX / height)
    }

    private fun planSectionRaise(strokes: List<WStroke>, section: WSection, topY: Double, knownLimit: Double? = null): ResizePlan? {
        val limit = knownLimit ?: sectionRaiseLimit(strokes, section)
        val targetY = max(limit, topY)
        val topPx = section.top * height
        // Whole px, but the last step ends exactly at the top of the page and never above it.
        val deltaPx = if (targetY <= 0) -topPx else max(-topPx, jsRound(targetY * height - topPx))
        return if (deltaPx < 0) ResizePlan(deltaPx, section) else null
    }

    /** DrawingBoard `applySectionShift`: returns the px really applied (0 when nothing moved). */
    fun shiftSection(id: String, deltaPx: Double, header: Boolean): Double {
        val section = sections.find { it.id == id } ?: return 0.0
        if (!deltaPx.isFinite()) return 0.0
        val edge = if (header) section.top else nextSectionTop(section) ?: return 0.0
        val target = edge + deltaPx / height
        val room = WRITE_CAP_HEIGHT - height
        val content = tracked()
        val plan = when {
            !header -> planBodyResize(content, section, target, room)
            deltaPx < 0 -> planSectionRaise(content, section, target)
            min(deltaPx, room) > 0 -> ResizePlan(min(deltaPx, room), section)
            else -> null
        } ?: return 0.0
        turns += SectionTurns.Shift(paperPx(plan.next.top), plan.deltaPx)
        if (plan.deltaPx > 0) {
            growSheetBy(plan.deltaPx)
            shiftFrom(plan.next.top, plan.deltaPx / height)
        } else {
            shiftFrom(plan.next.top, plan.deltaPx / height)
            // A head raised to the top of the page is exactly there, not a rounding away from it.
            if (header && plan.next.top < 1e-9) plan.next.top = 0.0
            setPageExtent(max(SECTION_SHEET_MIN_HEIGHT, height + plan.deltaPx))
        }
        return plan.deltaPx
    }

    /** DrawingBoard `beginBodyResizeDrag` → `targetFor`: the floor counts pictures, the plan looks at the ink. */
    fun bodyResizeTarget(id: String, endY: Double): SectionResizeTarget? {
        val section = sections.find { it.id == id } ?: return null
        val minBodyPx = minBodyHeightPx(tracked(), section)
        val plan = planBodyResize(ink, section, endY, WRITE_CAP_HEIGHT - height, minBodyPx)
        val nextTop = nextSectionTop(section) ?: return null
        val deltaPx = plan?.deltaPx ?: 0.0
        return SectionResizeTarget(deltaPx, nextTop + deltaPx / height)
    }

    // ── Reorder (sectionMoveLayout, reorderSection, planSectionDrag) ──

    private fun siblingBands(parentId: String?) = sorted().filter { it.parentId == parentId }

    private fun blockSpan(strokes: List<WStroke>, section: WSection, nextTop: Double?): Span {
        val start = section.top
        val end = if (nextTop == null) max(section.bodyTop, collapsibleBodyEnd(strokes, section)) else nextTop
        return Span(start, max(end, section.bodyTop))
    }

    private fun moveLayout(strokes: List<WStroke>, id: String): Pair<Int, List<Span>>? {
        val section = sections.find { it.id == id } ?: return null
        val siblings = siblingBands(section.parentId)
        val fromIndex = siblings.indexOfFirst { it.id == id }
        if (fromIndex < 0) return null
        val spans = siblings.mapIndexed { index, entry -> blockSpan(strokes, entry, siblings.getOrNull(index + 1)?.top) }
        return fromIndex to spans
    }

    fun reorder(id: String, toIndex: Int): Boolean {
        val (fromIndex, spans) = moveLayout(tracked(), id) ?: return false
        if (spans.size < 2) return false
        val target = toIndex.coerceIn(0, spans.size - 1)
        if (target == fromIndex) return false
        for (index in spans.indices) {
            val span = spans[index]
            if (!(span.end > span.start)) return false
            if (index > 0 && span.start < spans[index - 1].end - 1e-6) return false
        }
        val section = sections.first { it.id == id }
        val siblings = siblingBands(section.parentId)
        val order = siblings.indices.toMutableList()
        val moved = order.removeAt(fromIndex)
        order.add(target, moved)
        var cursor = spans[0].start
        val deltas = DoubleArray(spans.size)
        for (index in order) {
            deltas[index] = cursor - spans[index].start
            cursor += spans[index].end - spans[index].start
        }
        turns += SectionTurns.Order(spans.mapIndexed { index, span -> SectionTurns.Band(paperPx(span.start), paperPx(span.end), deltas[index] * height) })
        fun deltaAt(y: Double): Double {
            for (index in spans.indices) if (y >= spans[index].start && y < spans[index].end) return deltas[index]
            return 0.0
        }
        for (stroke in tracked()) {
            val delta = deltaAt(stroke.top)
            if (delta != 0.0) stroke.shift(delta)
        }
        val done = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<WSection, Boolean>())
        for (index in siblings.indices) {
            val delta = deltas[index]
            if (delta == 0.0) continue
            val span = spans[index]
            val root = siblings[index]
            for (entry in sections) {
                if (entry !== root && (entry.top < span.start || entry.top >= span.end)) continue
                if (!done.add(entry)) continue
                entry.top += delta
                entry.bodyTop += delta
            }
        }
        return true
    }

    /** DrawingBoard `beginSectionReorderDrag` → `dropFor` (ink only, as on the desktop). */
    fun dragTarget(id: String, pointerY: Double, topY: Double): SectionDragTarget? {
        val section = sections.find { it.id == id } ?: return null
        val (fromIndex, spans) = moveLayout(ink, id) ?: return null
        var toIndex = 0
        for (cursor in spans.indices) {
            if (cursor == fromIndex) continue
            if (pointerY > (spans[cursor].start + spans[cursor].end) / 2) toIndex += 1
        }
        fun reorderMark(to: Int): Double? {
            if (to == fromIndex || to < 0 || to >= spans.size) return null
            return if (to < fromIndex) spans[to].start else spans[to].end
        }
        if (toIndex > fromIndex) return SectionDragTarget(toIndex, null, reorderMark(toIndex))
        val limit = sectionRaiseLimit(ink, section)
        val plan = planSectionRaise(ink, section, topY, limit)
        // A header height of overshoot still means "as far up as it goes".
        val slack = section.bodyTop - section.top
        if (toIndex < fromIndex && (plan == null || topY < limit - slack)) return SectionDragTarget(toIndex, null, reorderMark(toIndex))
        return plan?.let { SectionDragTarget(null, it.deltaPx, section.top + it.deltaPx / height) }
    }

    // ── Body room after a pen stroke (planBodyRoom + growBodyRoom) ──

    fun bodyRoom(strokeIndex: Int): Boolean {
        val stroke = ink.getOrNull(strokeIndex) ?: return false
        val index = sectionIndexAt(stroke.top)
        if (index < 0) return false
        val section = sections[index]
        if (section.collapsed || stroke.top < section.bodyTop) return false
        val nextTop = nextSectionTop(section) ?: return false
        val next = sections.find { it !== section && it.top == nextTop } ?: return false
        val growPx = ceil(stroke.bottom * height + SECTION_BODY_MARGIN_PX - nextTop * height)
        if (!(growPx > 0)) return false
        turns += SectionTurns.Shift(paperPx(next.top), growPx)
        growSheetBy(growPx)
        shiftFrom(next.top, growPx / height)
        return true
    }

    // ── Edges and titles ──

    fun sharedEdges(id: String, leftPatch: Double?, rightPatch: Double?): Boolean {
        val sample = sections.find { it.id == id } ?: return false
        var left = if (sample.left.isFinite()) sample.left else 0.0
        var right = clampSectionWidth(sample.width)
        if (rightPatch != null) {
            val minRight = left + SUBSECTION_WIDTH_MIN
            if (minRight >= SUBSECTION_WIDTH_MAX) {
                left = SUBSECTION_WIDTH_MAX - SUBSECTION_WIDTH_MIN
                right = SUBSECTION_WIDTH_MAX
            } else {
                right = max(clampSectionWidth(rightPatch), minRight)
            }
        }
        if (leftPatch != null) {
            right = clampSectionWidth(right)
            left = clampSectionLeft(leftPatch, right)
        }
        var changed = false
        fun write(section: WSection) {
            if (section.left != left || section.width != right) changed = true
            section.left = left
            section.width = right
            section.hidden?.sections?.forEach(::write)
        }
        sections.forEach(::write)
        return changed
    }

    fun title(id: String, value: String): Boolean {
        val section = sections.find { it.id == id } ?: return false
        val next = typedSectionTitle(value)
        if (section.title == next) return false
        section.title = next
        return true
    }

    // ── Result (DrawingBoard finishSectionPictures + commitSections) ──

    fun finish(changed: Boolean, fit: Boolean = true): SectionEdit {
        if (!changed) {
            return SectionEdit(document, emptyMap(), hiddenSectionPictureIds(document), changed = false, hiddenTextBoxes = hiddenSectionTextBoxIds(document))
        }
        if (fit) {
            keepHeadsOnPage()
            fitPageToInk()
        }
        fun settle(list: List<WSection>) {
            for (section in list) {
                val hidden = section.hidden ?: continue
                val inside = hidden.strokes.filter { placedIdOf(it) != null }
                if (inside.isNotEmpty()) {
                    hidden.strokes = hidden.strokes.filterTo(ArrayList()) { placedIdOf(it) == null }
                    val places = LinkedHashMap<String, HiddenSectionPicture>()
                    hidden.pictures?.forEach { places[it.id] = it }
                    val boxes = LinkedHashMap<String, HiddenSectionTextBox>()
                    hidden.textBoxes?.forEach { boxes[it.id] = it }
                    for (stroke in inside) {
                        val y = sectionStrokeTop(stroke).coerceIn(0.0, 1.0)
                        val pictureId = pictureIdOf(stroke)
                        if (pictureId != null) places[pictureId] = HiddenSectionPicture(pictureId, y)
                        else textBoxIdOf(stroke)?.let { boxes[it] = HiddenSectionTextBox(it, y) }
                    }
                    if (places.isNotEmpty()) hidden.pictures = places.values.toMutableList()
                    if (boxes.isNotEmpty()) hidden.textBoxes = boxes.values.toMutableList()
                }
                settle(hidden.sections)
            }
        }
        settle(sections)
        val kept = ink.filter { !it.placed }.map { it.result() }
        val next = withSections(
            document.copy(sourceHeight = height, strokes = kept),
            sections.map { it.toSection() },
            addedRawSections,
        )
        val hidden = hiddenSectionPictureIds(next)
        val hiddenBoxes = hiddenSectionTextBoxIds(next)
        val moves = LinkedHashMap<String, Double>()
        val boxMoves = LinkedHashMap<String, Double>()
        for (stroke in standIns + ink.filter { it.placed }) {
            val picture = stroke.picture
            val box = stroke.textBox
            if (picture != null && picture !in hidden && width > 0) moves[picture] = stroke.top * height / width
            if (box != null && box !in hiddenBoxes && width > 0) boxMoves[box] = stroke.top * height / width
        }
        return SectionEdit(next, moves, hidden, changed = true, sectionId = createdId, textBoxMoves = boxMoves, hiddenTextBoxes = hiddenBoxes, turns = SectionTurns(turns))
    }
}
