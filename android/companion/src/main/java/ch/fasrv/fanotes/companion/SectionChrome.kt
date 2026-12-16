package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.ink.SUBSECTION_WIDTH_MIN
import ch.fasrv.fanotes.ink.clampSectionLeft
import ch.fasrv.fanotes.ink.clampSectionWidth
import kotlin.math.max

/** A screen rectangle in view px. Plain floats so the geometry runs in unit tests without Android. */
data class SectionBox(val left: Float, val top: Float, val right: Float, val bottom: Float) {
    val width: Float get() = right - left
    val height: Float get() = bottom - top
    val centerX: Float get() = (left + right) / 2f
    val centerY: Float get() = (top + bottom) / 2f
    fun contains(x: Float, y: Float) = x >= left && x <= right && y >= top && y <= bottom
    /** Grown around its centre to at least [minSize] in each direction. */
    fun paddedTo(minSize: Float): SectionBox {
        val growX = max(0f, (minSize - width) / 2f)
        val growY = max(0f, (minSize - height) / 2f)
        return SectionBox(left - growX, top - growY, right + growX, bottom + growY)
    }
}

/** How the sheet is on screen: screen px per sheet px, the camera and the view. */
class SectionView(
    val scale: Float,
    val pageX: Float,
    val pageY: Float,
    val density: Float,
    /** Sheet size in sheet px. */
    val sheetWidth: Double,
    val sheetHeight: Double,
    val viewWidth: Float,
    val viewHeight: Float,
) {
    fun screenX(sheetX: Double): Float = ((sheetX - pageX) * scale).toFloat()
    fun screenY(sheetY: Double): Float = ((sheetY - pageY) * scale).toFloat()
    fun sheetX(screenX: Float): Double = pageX + screenX / scale.toDouble().coerceAtLeast(1e-6)
    fun sheetY(screenY: Float): Double = pageY + screenY / scale.toDouble().coerceAtLeast(1e-6)
    fun dp(value: Float): Float = value * density
}

/** What a touch on a band's chrome found. */
sealed interface SectionChromeHit {
    val id: String
    data class Arrow(override val id: String) : SectionChromeHit
    data class Grip(override val id: String) : SectionChromeHit
    data class Menu(override val id: String) : SectionChromeHit
    data class Pick(override val id: String) : SectionChromeHit
    data class HeightBar(override val id: String) : SectionChromeHit
    data class LeftEdge(override val id: String) : SectionChromeHit
    data class RightEdge(override val id: String) : SectionChromeHit
    data class Title(override val id: String) : SectionChromeHit
}

/** A finger that only navigates must rest this long on a height bar, grip or width edge before it drags; moving sooner pans. */
const val SECTION_HOLD_MS = 300L

/**
 * Sizes of the chrome in dp at full size. A header shorter on screen than [FULL_HEADER] shrinks its chrome with it, so
 * the chrome of one band never reaches into the next one; below [COMPACT_BELOW] only the arrow is left.
 */
object SectionDp {
    const val ARROW = 32f
    const val ARROW_INSET = 6f
    const val GRIP = 28f
    const val GRIP_GAP = 4f
    const val MENU = 32f
    const val MENU_INSET = 6f
    const val PICK = 28f
    const val PICK_FROM_RIGHT = 40f
    const val TITLE_GAP = 8f
    /** The height bar's hit box: exactly this, 8 dp above and below the body end, so ink beside it is never taken. */
    const val HEIGHT_W = 48f
    const val HEIGHT_H = 16f
    const val HEIGHT_PILL_W = 40f
    const val HEIGHT_PILL_H = 4f
    const val EDGE_HIT = 20f
    const val EDGE_PILL_W = 3f
    const val EDGE_PILL_H = 32f
    /** Hits under 44 dp are padded to this. */
    const val MIN_HIT = 40f
    /** A header at least this tall on screen shows the chrome at full size. */
    const val FULL_HEADER = 40f
    /** A header shorter than this on screen is compact: the arrow only; a tap on the rest of it opens the menu. */
    const val COMPACT_BELOW = 20f
    /** The arrow's tap zone in a compact header, from the band's left edge. */
    const val COMPACT_ARROW_ZONE = 44f
}

/** Where every part of one band's chrome sits on screen. A part that does not apply (or has no room) is null. */
class SectionChrome(
    val band: SectionBand,
    /** The header on screen (band width, header height). */
    val header: SectionBox,
    /** Screen y of the body's bottom edge; the header's bottom for a collapsed band. */
    val bodyEndY: Float,
    val arrow: SectionBox,
    val grip: SectionBox?,
    val menu: SectionBox?,
    val pick: SectionBox?,
    val title: SectionBox?,
    /** The height bar's hit box; null when the band is collapsed, nothing follows its body or the header is compact. */
    val heightBar: SectionBox?,
    val leftEdge: SectionBox?,
    val rightEdge: SectionBox?,
    /** Chrome size relative to full size (0-1): the header's screen height over [SectionDp.FULL_HEADER]. */
    val unit: Float,
    /** The header is too short for more than the arrow (see [SectionDp.COMPACT_BELOW]). */
    val compact: Boolean,
)

fun sectionChrome(band: SectionBand, view: SectionView, mergePicking: Boolean = false): SectionChrome {
    val d = view.density
    val left = view.screenX(band.left * view.sheetWidth)
    val right = view.screenX(band.right * view.sheetWidth)
    val top = view.screenY(band.top)
    val bodyTop = view.screenY(band.bodyTop)
    val header = SectionBox(left, top, right, bodyTop)
    val unit = (header.height / (SectionDp.FULL_HEADER * d)).coerceIn(0f, 1f)
    val compact = header.height < SectionDp.COMPACT_BELOW * d
    // Every size below is d * unit: the chrome is never taller than the header, so neighbouring bands never overlap.
    val u = d * unit
    val cy = header.centerY
    fun square(x: Float, size: Float) = SectionBox(x, cy - size * u / 2f, x + size * u, cy + size * u / 2f)
    val arrow = square(left + SectionDp.ARROW_INSET * u, SectionDp.ARROW)
    val grip = if (compact) null else square(arrow.right + SectionDp.GRIP_GAP * u, SectionDp.GRIP)
    val menu = if (compact) null else square(right - (SectionDp.MENU_INSET + SectionDp.MENU) * u, SectionDp.MENU)
    val pick = if (mergePicking) square(right - SectionDp.PICK_FROM_RIGHT * u - SectionDp.PICK * u, SectionDp.PICK) else null
    val titleLeft = (grip ?: arrow).right + SectionDp.TITLE_GAP * u
    val titleRight = (pick?.left ?: menu?.left ?: right) - SectionDp.TITLE_GAP * u
    val title = if (titleRight > titleLeft) SectionBox(titleLeft, top, titleRight, bodyTop) else null
    val endY = if (band.collapsed) bodyTop else view.screenY(band.bodyEnd)
    // A bar needs an open body with a header below it (core's height bar) and a header tall enough to work with.
    val resizable = !band.collapsed && band.resizable && !compact
    val centre = (left + right) / 2f
    val heightBar = if (resizable) SectionBox(centre - SectionDp.HEIGHT_W * u / 2f, endY - SectionDp.HEIGHT_H * u / 2f, centre + SectionDp.HEIGHT_W * u / 2f, endY + SectionDp.HEIGHT_H * u / 2f) else null
    // The edge strips sit on the header (as the desktop's handles do), so ink beside a body is never taken by them.
    val half = SectionDp.EDGE_HIT * u / 2f
    val leftEdge = if (compact) null else SectionBox(left - half, top, left + half, bodyTop)
    val rightEdge = if (compact) null else SectionBox(right - half, top, right + half, bodyTop)
    return SectionChrome(band, header, endY, arrow, grip, menu, pick, title, heightBar, leftEdge, rightEdge, unit, compact)
}

/** Bands that have any part on screen: the header, or the height bar at the body's end. */
fun visibleSectionGeometries(bands: List<SectionBand>, view: SectionView, mergePicking: Boolean = false): List<SectionChrome> {
    if (bands.isEmpty()) return emptyList()
    val margin = SectionDp.MIN_HIT * view.density
    val out = ArrayList<SectionChrome>(bands.size)
    for (band in bands) {
        val topY = view.screenY(band.top)
        val endY = view.screenY(max(band.bodyEnd, band.bodyTop))
        if (max(topY, endY) < -margin || topY > view.viewHeight + margin) continue
        out += sectionChrome(band, view, mergePicking)
    }
    return out
}

/**
 * The chrome under a touch at ([x], [y]) view px, or null. Order: pick, arrow, grip, menu, height bar, width edges,
 * title. While [mergePicking] a tap anywhere on a header picks it. While [placing] nothing is hit (the tap places).
 * Taps are padded to 40 dp (kept inside their header); drags use their visible size. Where boxes meet, the earlier kind
 * wins. A compact header: its left [SectionDp.COMPACT_ARROW_ZONE] is the arrow, the rest opens the menu.
 */
fun hitSection(bands: List<SectionBand>, x: Float, y: Float, view: SectionView, mergePicking: Boolean = false, placing: Boolean = false): SectionChromeHit? {
    if (placing || bands.isEmpty()) return null
    val geos = visibleSectionGeometries(bands, view, mergePicking)
    val min = SectionDp.MIN_HIT * view.density
    val zone = SectionDp.COMPACT_ARROW_ZONE * view.density
    // Taps (arrow, menu, pick, title) get a 40 dp pad but never reach out of their header; drags (height bar, grip,
    // width edges) keep their visible size so ink and pans beside them are not taken.
    fun first(box: (SectionChrome) -> SectionBox?, make: (String) -> SectionChromeHit, padded: Boolean): SectionChromeHit? {
        for (geo in geos) {
            val raw = box(geo) ?: continue
            // A padded tap stays inside its header and leaves the width edges' strips to the edges.
            val inLeft = geo.header.left + (geo.leftEdge?.width ?: 0f) / 2f
            val inRight = geo.header.right - (geo.rightEdge?.width ?: 0f) / 2f
            val hit = if (padded) raw.paddedTo(min).let {
                it.copy(left = maxOf(it.left, minOf(inLeft, raw.left)), right = minOf(it.right, maxOf(inRight, raw.right)),
                    top = maxOf(it.top, geo.header.top), bottom = minOf(it.bottom, geo.header.bottom))
            } else raw
            if (hit.contains(x, y)) return make(geo.band.id)
        }
        return null
    }
    fun compactArrow(geo: SectionChrome): SectionBox? =
        if (!geo.compact) null else geo.header.copy(right = minOf(geo.header.right, geo.header.left + zone))
    return first({ it.pick }, SectionChromeHit::Pick, true)
        ?: first({ it.arrow }, SectionChromeHit::Arrow, true)
        ?: first(::compactArrow, SectionChromeHit::Arrow, false)
        ?: (if (mergePicking) null else first({ if (it.compact) it.header else null }, SectionChromeHit::Menu, false))
        ?: first({ it.grip }, SectionChromeHit::Grip, false)
        ?: first({ it.menu }, SectionChromeHit::Menu, true)
        ?: first({ it.heightBar }, SectionChromeHit::HeightBar, false)
        ?: first({ it.leftEdge }, SectionChromeHit::LeftEdge, false)
        ?: first({ it.rightEdge }, SectionChromeHit::RightEdge, false)
        ?: if (mergePicking) first({ it.header }, SectionChromeHit::Pick, false) else first({ it.title }, SectionChromeHit::Title, true)
}

/** The (left, right) edges after dragging the left edge of [band] to sheet x [sheetX]: the right edge stays; core's clamps. */
fun draggedLeftEdge(band: SectionBand, sheetX: Double, sheetWidth: Double): Pair<Double, Double> {
    val right = clampSectionWidth(band.right)
    val left = clampSectionLeft(sheetX / sheetWidth, right)
    return left to right
}

/** The (left, right) edges after dragging the right edge of [band] to sheet x [sheetX]: the left edge stays. */
fun draggedRightEdge(band: SectionBand, sheetX: Double, sheetWidth: Double): Pair<Double, Double> {
    val left = band.left
    val right = clampSectionWidth(maxOf(sheetX / sheetWidth, left + SUBSECTION_WIDTH_MIN))
    return left to right
}
