package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.ink.SUBSECTION_WIDTH_MIN
import ch.fasrv.fanotes.ink.clampSectionLeft
import ch.fasrv.fanotes.ink.clampSectionWidth
import kotlin.math.max
import kotlin.math.min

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

/** Fixed sizes of the chrome in dp; they do not scale with the zoom. */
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
}

/** Where every part of one band's chrome sits on screen. A part that does not apply is null. */
class SectionChrome(
    val band: SectionBand,
    /** The header on screen (band width, header height). */
    val header: SectionBox,
    /** Screen y of the body's bottom edge; the header's bottom for a collapsed band. */
    val bodyEndY: Float,
    val arrow: SectionBox,
    val grip: SectionBox,
    val menu: SectionBox,
    val pick: SectionBox?,
    val title: SectionBox?,
    /** The height bar's hit box; null when the band is collapsed or nothing follows its body. */
    val heightBar: SectionBox?,
    val leftEdge: SectionBox,
    val rightEdge: SectionBox,
)

fun sectionChrome(band: SectionBand, view: SectionView, mergePicking: Boolean = false): SectionChrome {
    val d = view.density
    val left = view.screenX(band.left * view.sheetWidth)
    val right = view.screenX(band.right * view.sheetWidth)
    val top = view.screenY(band.top)
    val bodyTop = view.screenY(band.bodyTop)
    val header = SectionBox(left, top, right, bodyTop)
    val cy = header.centerY
    fun square(x: Float, size: Float) = SectionBox(x, cy - size * d / 2f, x + size * d, cy + size * d / 2f)
    val arrow = square(left + SectionDp.ARROW_INSET * d, SectionDp.ARROW)
    val grip = square(arrow.right + SectionDp.GRIP_GAP * d, SectionDp.GRIP)
    val menu = square(right - (SectionDp.MENU_INSET + SectionDp.MENU) * d, SectionDp.MENU)
    val pick = if (mergePicking) square(right - SectionDp.PICK_FROM_RIGHT * d - SectionDp.PICK * d, SectionDp.PICK) else null
    val titleLeft = grip.right + SectionDp.TITLE_GAP * d
    val titleRight = (pick?.left ?: menu.left) - SectionDp.TITLE_GAP * d
    val title = if (titleRight > titleLeft) SectionBox(titleLeft, top, titleRight, bodyTop) else null
    val endY = if (band.collapsed) bodyTop else view.screenY(band.bodyEnd)
    // A bar needs an open body with a header below it (core's height bar).
    val resizable = !band.collapsed && band.resizable
    val centre = (left + right) / 2f
    val heightBar = if (resizable) SectionBox(centre - SectionDp.HEIGHT_W * d / 2f, endY - SectionDp.HEIGHT_H * d / 2f, centre + SectionDp.HEIGHT_W * d / 2f, endY + SectionDp.HEIGHT_H * d / 2f) else null
    // The edge strips sit on the header (as the desktop's handles do), so ink beside a body is never taken by them.
    val half = SectionDp.EDGE_HIT * d / 2f
    val stripTop = min(top, cy - SectionDp.EDGE_PILL_H * d / 2f)
    val stripBottom = max(bodyTop, cy + SectionDp.EDGE_PILL_H * d / 2f)
    return SectionChrome(band, header, endY, arrow, grip, menu, pick, title, heightBar,
        SectionBox(left - half, stripTop, left + half, stripBottom), SectionBox(right - half, stripTop, right + half, stripBottom))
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
 * Taps are padded to 40 dp (kept inside their header); drags use their visible size. Where boxes meet, the earlier kind wins.
 */
fun hitSection(bands: List<SectionBand>, x: Float, y: Float, view: SectionView, mergePicking: Boolean = false, placing: Boolean = false): SectionChromeHit? {
    if (placing || bands.isEmpty()) return null
    val geos = visibleSectionGeometries(bands, view, mergePicking)
    val min = SectionDp.MIN_HIT * view.density
    // Taps (arrow, menu, pick, title) get a 40 dp pad but never reach out of their header; drags (height bar, grip,
    // width edges) keep their visible size so ink and pans beside them are not taken.
    fun first(box: (SectionChrome) -> SectionBox?, make: (String) -> SectionChromeHit, padded: Boolean): SectionChromeHit? {
        for (geo in geos) {
            val raw = box(geo) ?: continue
            val hit = if (padded) raw.paddedTo(min).let { it.copy(top = maxOf(it.top, geo.header.top), bottom = minOf(it.bottom, geo.header.bottom)) } else raw
            if (hit.contains(x, y)) return make(geo.band.id)
        }
        return null
    }
    return first({ it.pick }, SectionChromeHit::Pick, true)
        ?: first({ it.arrow }, SectionChromeHit::Arrow, true)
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
