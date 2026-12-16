package ch.fasrv.fanotes.ink

/*
 * Where the parts of a section band are drawn and grabbed, from the desktop band styles (`DrawingBoard.tsx`,
 * `.lw-ink-section-*`). The desktop lays the bands out in % of the sheet and its controls in CSS px inside the zoomed
 * sheet, so at 100 % zoom one control px is one sheet px. The sizes below are sheet px; rectangles come back as 0–1
 * of the sheet, like strokes.
 */

/** Fold arrow: 30 × 30, 14 px in from the band's left edge, centred in the header. */
const val SECTION_TOGGLE_INSET_PX = 14.0
const val SECTION_TOGGLE_PX = 30.0
/** Move grip: 22 × 22 at 48 px from the band's left edge. */
const val SECTION_MOVE_INSET_PX = 48.0
const val SECTION_MOVE_PX = 22.0
/** Dissolve button: 22 × 22, 14 px in from the band's right edge. */
const val SECTION_REMOVE_INSET_PX = 14.0
const val SECTION_REMOVE_PX = 22.0
/** Typed title field: from 78 px after the left edge to 44 px before the right edge; 34 px tall (28 in a subsection). */
const val SECTION_TITLE_INSET_LEFT_PX = 78.0
const val SECTION_TITLE_INSET_RIGHT_PX = 44.0
const val SECTION_TITLE_HEIGHT_PX = 34.0
const val SUBSECTION_TITLE_HEIGHT_PX = 28.0
/** Width grips: 14 px wide over the full header height, reaching 6 px outside the band (desktop `right:-6px`). */
const val SECTION_WIDTH_GRIP_PX = 14.0
const val SECTION_WIDTH_GRIP_OUTSIDE_PX = 6.0
/** Body height bar: 96 × 16, centred on the band, its bottom on the next header's top. */
const val SECTION_HEIGHT_BAR_WIDTH_PX = 96.0
const val SECTION_HEIGHT_BAR_PX = 16.0
/** The body rail sits 28 px (40 px in a subsection) right of the band's left edge. */
const val SECTION_RAIL_INSET_PX = 28.0
const val SUBSECTION_RAIL_INSET_PX = 40.0

/** A rectangle, 0–1 of the sheet. */
data class SectionRect(val left: Double, val top: Double, val right: Double, val bottom: Double) {
    fun contains(x: Double, y: Double): Boolean = x >= left && x < right && y >= top && y < bottom

    /** Grown by [x] and [y] (0–1 of the sheet) on every side. */
    fun inflate(x: Double, y: Double) = SectionRect(left - x, top - y, right + x, bottom + y)
}

/** Every drawn and grabbable part of one band. */
data class SectionGeometry(
    val id: String,
    val parentId: String?,
    val collapsed: Boolean,
    /** Typed title (may be empty). */
    val title: String,
    /** Left and right edge of the band (clamped like the desktop draws them). */
    val left: Double,
    val right: Double,
    /** The header band. */
    val header: SectionRect,
    /** The open body down to the next header (or the page end); null when collapsed or empty. */
    val body: SectionRect?,
    val toggle: SectionRect,
    val move: SectionRect,
    val remove: SectionRect,
    /** The typed title field. */
    val titleField: SectionRect,
    val leftGrip: SectionRect,
    val rightGrip: SectionRect,
    /** Null when the body has no header below it (or is collapsed): then there is no bar. */
    val heightBar: SectionRect?,
    /** x of the body rail, 0–1 of the sheet. */
    val railX: Double,
)

enum class SectionHitPart { HEIGHT_BAR, LEFT_EDGE, RIGHT_EDGE, TOGGLE, REMOVE, MOVE, TITLE, HEADER, BODY }

data class SectionHit(val sectionId: String, val part: SectionHitPart)

/** The geometry of every band, sorted by top (the desktop's paint order: a later band is on top). */
fun sectionGeometry(document: InkDocument): List<SectionGeometry> {
    val sections = sectionsOf(document)
    if (sections.isEmpty()) return emptyList()
    val sheetW = document.sourceWidth.coerceAtLeast(1.0)
    val sheetH = document.sourceHeight.coerceAtLeast(1.0)
    fun px(x: Double) = x / sheetW
    fun py(y: Double) = y / sheetH
    return sections.map { section ->
        val right = clampSectionWidth(section.width)
        val left = clampSectionLeft(section.left, right)
        val sub = section.parentId != null
        var nextTop: Double? = null
        for (other in sections) {
            if (other === section || other.top < section.bodyTop) continue
            if (nextTop == null || other.top < nextTop) nextTop = other.top
        }
        val bodyEnd = if (section.collapsed) section.bodyTop else nextTop ?: 1.0
        val middle = (section.top + section.bodyTop) / 2
        fun box(x: Double, size: Double) = SectionRect(x, middle - py(size) / 2, x + px(size), middle + py(size) / 2)
        val titleHeight = if (sub) SUBSECTION_TITLE_HEIGHT_PX else SECTION_TITLE_HEIGHT_PX
        val heightBar = if (section.collapsed || nextTop == null) null else {
            val centre = (left + right) / 2
            SectionRect(centre - px(SECTION_HEIGHT_BAR_WIDTH_PX) / 2, nextTop - py(SECTION_HEIGHT_BAR_PX), centre + px(SECTION_HEIGHT_BAR_WIDTH_PX) / 2, nextTop)
        }
        SectionGeometry(
            id = section.id,
            parentId = section.parentId,
            collapsed = section.collapsed,
            title = section.title,
            left = left,
            right = right,
            header = SectionRect(left, section.top, right, section.bodyTop),
            body = if (bodyEnd > section.bodyTop) SectionRect(left, section.bodyTop, right, bodyEnd) else null,
            toggle = box(left + px(SECTION_TOGGLE_INSET_PX), SECTION_TOGGLE_PX),
            move = box(left + px(SECTION_MOVE_INSET_PX), SECTION_MOVE_PX),
            remove = box(right - px(SECTION_REMOVE_INSET_PX + SECTION_REMOVE_PX), SECTION_REMOVE_PX),
            titleField = SectionRect(left + px(SECTION_TITLE_INSET_LEFT_PX), middle - py(titleHeight) / 2, right - px(SECTION_TITLE_INSET_RIGHT_PX), middle + py(titleHeight) / 2),
            leftGrip = SectionRect(left - px(SECTION_WIDTH_GRIP_OUTSIDE_PX), section.top, left - px(SECTION_WIDTH_GRIP_OUTSIDE_PX) + px(SECTION_WIDTH_GRIP_PX), section.bodyTop),
            rightGrip = SectionRect(right + px(SECTION_WIDTH_GRIP_OUTSIDE_PX) - px(SECTION_WIDTH_GRIP_PX), section.top, right + px(SECTION_WIDTH_GRIP_OUTSIDE_PX), section.bodyTop),
            heightBar = heightBar,
            railX = left + px(if (sub) SUBSECTION_RAIL_INSET_PX else SECTION_RAIL_INSET_PX),
        )
    }
}

/**
 * What is under the sheet point ([x], [y], 0–1 of the sheet). Controls first (a later band over an earlier one, and
 * within a band: height bar, width grips, fold arrow, dissolve, move grip, title field), then a header band, then
 * the body of the section the point is in (desktop `sectionIndexAt`: the lowest header at or above [y], subsections
 * included, whatever [x]). [slopPx] grows every control by that many sheet px on each side, for touch targets.
 * Null above the first header.
 */
fun sectionHitAt(document: InkDocument, x: Double, y: Double, slopPx: Double = 0.0): SectionHit? =
    sectionHitAt(sectionGeometry(document), x, y, slopPx / document.sourceWidth.coerceAtLeast(1.0), slopPx / document.sourceHeight.coerceAtLeast(1.0))

/** [sectionHitAt] on geometry the caller already has; [slopX] / [slopY] are 0–1 of the sheet. */
fun sectionHitAt(geometry: List<SectionGeometry>, x: Double, y: Double, slopX: Double = 0.0, slopY: Double = 0.0): SectionHit? {
    if (!x.isFinite() || !y.isFinite()) return null
    for (band in geometry.asReversed()) {
        fun hit(rect: SectionRect?) = rect != null && rect.inflate(slopX, slopY).contains(x, y)
        val part = when {
            hit(band.heightBar) -> SectionHitPart.HEIGHT_BAR
            hit(band.leftGrip) -> SectionHitPart.LEFT_EDGE
            hit(band.rightGrip) -> SectionHitPart.RIGHT_EDGE
            hit(band.toggle) -> SectionHitPart.TOGGLE
            hit(band.remove) -> SectionHitPart.REMOVE
            hit(band.move) -> SectionHitPart.MOVE
            hit(band.titleField) -> SectionHitPart.TITLE
            else -> null
        }
        if (part != null) return SectionHit(band.id, part)
    }
    for (band in geometry.asReversed()) if (band.header.contains(x, y)) return SectionHit(band.id, SectionHitPart.HEADER)
    var found: SectionGeometry? = null
    for (band in geometry) if (y >= band.header.top) found = band
    return found?.takeIf { y >= it.header.bottom }?.let { SectionHit(it.id, SectionHitPart.BODY) }
}

/**
 * The band whose fold arrow is under a touch at ([x], [y]), 0–1 of the sheet. The arrow box is the desktop's;
 * [slopX] / [slopY] (0–1 of the sheet) grow it to a touch target. Only arrows are tested, so a grown box is not
 * shadowed by the edge grips beside it; when grown boxes overlap, the arrow nearest the touch wins.
 */
fun sectionToggleAt(geometry: List<SectionGeometry>, x: Double, y: Double, slopX: Double = 0.0, slopY: Double = 0.0): String? {
    if (!x.isFinite() || !y.isFinite()) return null
    var best: SectionGeometry? = null
    var bestDistance = Double.POSITIVE_INFINITY
    for (band in geometry) {
        val box = band.toggle
        if (!box.inflate(slopX, slopY).contains(x, y)) continue
        val dx = x - (box.left + box.right) / 2.0
        val dy = y - (box.top + box.bottom) / 2.0
        val distance = dx * dx + dy * dy
        if (distance < bestDistance) {
            best = band
            bestDistance = distance
        }
    }
    return best?.id
}
