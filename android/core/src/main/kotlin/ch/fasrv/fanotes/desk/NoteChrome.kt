package ch.fasrv.fanotes.desk

/**
 * Layout rules of the compact note chrome (Android tablet): one slim top bar, no permanent side panels
 * while a note is open, a floating pen toolbar and a focus mode that hides everything. Pure logic, so it
 * is unit tested here and the Compose/View code only applies the numbers.
 */

/**
 * Height of the single top row in a note: title, pen tools and actions share it. The large touch layer keeps
 * the same height (every target is already 48 dp; the drawn icons stay smaller). The system status bar is an inset on top of it.
 */
const val NOTE_TOP_BAR_DP = 48
const val NOTE_TOP_BAR_TOUCH_DP = 48

/** The pen tools sit in the top row as a pill of the same height; its icon buttons are 40-48 dp wide, 48 dp tall. */
const val TOOLBAR_PILL_DP = 48

/** Gap between the top row and the top edge of the page when a note opens (8-12 dp). */
const val PAGE_TOP_GAP_DP = 12

/**
 * Where the page top sits in the view (px): below the top row that is drawn over the view plus the gap. A restored or
 * rotated camera never leaves the page lower than this, so no empty band opens between the row and the paper.
 */
fun pageTopStart(rowPx: Int, gapPx: Float): Float = rowPx + gapPx

fun clampPageTop(pageTop: Float, rowPx: Int, gapPx: Float): Float = minOf(pageTop, pageTopStart(rowPx, gapPx))

/**
 * Page top (px) that centres page fraction [y] (0..1) in a view of [viewHeight]; a hit at the very top (a PDF's first
 * page, a search hit on line 1) would leave the page half a screen low, so it is clamped like every other camera.
 */
fun revealPageTop(y: Double, viewHeight: Int, sessionHeight: Double, scale: Float, rowPx: Int, gapPx: Float): Float =
    clampPageTop(viewHeight / 2f - (y.coerceIn(0.0, 1.0) * sessionHeight * scale).toFloat(), rowPx, gapPx)

/**
 * Page top after the host's top row changed from [oldStart] to [newStart] (see [pageTopStart]). A page at its start, or
 * a camera just restored relative to the start ([followStart]), follows the row; one the user scrolled stays put.
 */
fun pageTopAfterInset(pageTop: Float, oldStart: Float, newStart: Float, followStart: Boolean): Float =
    if (followStart || kotlin.math.abs(pageTop - oldStart) < 1f) pageTop + (newStart - oldStart) else pageTop

/** The pen pill needs at least this much room in the top row (grip, collapse, mode switch and "...") to sit between the islands. */
const val PEN_PILL_MIN_SLOT_DP = 264

/** True when the slot between the title and action islands is wide enough for the pill; otherwise it docks under the row. */
fun penPillFitsRow(slotWidthPx: Int, minPx: Int): Boolean = slotWidthPx >= minPx

/** Width of the pen pill: its content, but never wider than the room [freePx] (no floor, so it cannot overlap a neighbour). */
fun penPillWidth(wantedPx: Int, freePx: Int): Int = minOf(wantedPx, freePx).coerceAtLeast(0)

/** Gap between the pen pill and the title / action islands of the top row. */
const val TOOLBAR_SLOT_GAP_DP = 6

/** The most chrome a note may keep at the top of the window; the owner asked for about 56 dp. */
const val NOTE_CHROME_TOP_MAX_DP = 56

fun noteTopBarDp(touchLarge: Boolean, focus: Boolean): Int = when {
    focus -> 0
    touchLarge -> NOTE_TOP_BAR_TOUCH_DP
    else -> NOTE_TOP_BAR_DP
}

/** Where a panel over the page (find bar, tags, "Mehr") starts: below the pills of the top row, or below the button that ends focus mode. */
fun pagePanelTopDp(focus: Boolean): Int = if (focus) FOCUS_RESTORE_BOTTOM_DP else NOTE_TOP_BAR_DP

/** The 48 dp button that ends focus mode sits 10 dp from the top. */
const val FOCUS_RESTORE_BOTTOM_DP = 58

/** What the window keeps around the note canvas. All values are permanent layout space in dp (floating parts do not count). */
data class ChromeBudget(val topDp: Int, val leftDp: Int, val rightDp: Int, val bottomDp: Int) {
    val verticalDp: Int get() = topDp + bottomDp
    val horizontalDp: Int get() = leftDp + rightDp
}

fun noteChromeBudget(touchLarge: Boolean, focus: Boolean): ChromeBudget =
    ChromeBudget(topDp = noteTopBarDp(touchLarge, focus), leftDp = 0, rightDp = 0, bottomDp = 0)

/** Canvas size left in a window of [windowWidthDp] x [windowHeightDp] (insets already removed). */
fun noteCanvasDp(windowWidthDp: Int, windowHeightDp: Int, touchLarge: Boolean, focus: Boolean): Pair<Int, Int> {
    val budget = noteChromeBudget(touchLarge, focus)
    return (windowWidthDp - budget.horizontalDp).coerceAtLeast(0) to (windowHeightDp - budget.verticalDp).coerceAtLeast(0)
}

/**
 * The file sidebar is a permanent column only on the browse screen (no note open). With a note open
 * it is a drawer on every width, so the canvas keeps the full window width.
 */
fun sidebarPermanent(width: WidthClass, noteOpen: Boolean, destination: String, focus: Boolean): Boolean =
    width == WidthClass.EXPANDED && !noteOpen && !focus && (destination == "notes" || destination == "search")

/** Inspector (outline/info) is always an overlay while a note is open; inline only on the browse screen of an expanded window. */
fun inspectorInline(width: WidthClass, noteOpen: Boolean): Boolean = width == WidthClass.EXPANDED && !noteOpen

/** Focus mode hides the top bar, the floating toolbar and the system bars; only a small round button stays. */
data class FocusChrome(val topBar: Boolean, val toolbar: Boolean, val systemBars: Boolean, val restoreButton: Boolean)

fun focusChrome(focus: Boolean): FocusChrome =
    if (focus) FocusChrome(topBar = false, toolbar = false, systemBars = false, restoreButton = true)
    else FocusChrome(topBar = true, toolbar = true, systemBars = true, restoreButton = false)

/** Width left for the pen pill between the title island (ends at [slotStart]) and the action island ([slotEnd] from the right). */
fun barSlotWidth(windowWidth: Int, slotStart: Int, slotEnd: Int, gap: Int): Int =
    (windowWidth - slotStart - slotEnd - 2 * gap).coerceAtLeast(0)

/** Left edge of a pill of [barWidth] centred in that slot (never left of the slot start). */
fun barSlotOrigin(slotStart: Int, slotWidth: Int, barWidth: Int, gap: Int): Int =
    slotStart + gap + (slotWidth - barWidth).coerceAtLeast(0) / 2

// ---- floating pen toolbar -------------------------------------------------------------------------------

const val TOOLBAR_MARGIN_DP = 8

/** A drop within this distance of a window edge docks the toolbar there. */
const val TOOLBAR_DOCK_SNAP_DP = 64

/**
 * Where the toolbar sits: a dock ([ToolbarPosition.TOP], [ToolbarPosition.SIDE], [ToolbarPosition.SIDE_RIGHT])
 * or a free spot ([ToolbarPosition.FLOAT]). [fx] and [fy] are fractions (0..1) of the free window area.
 */
data class ToolbarPlacement(val position: ToolbarPosition, val fx: Float, val fy: Float)

private fun fraction(value: Float) = if (value.isNaN()) 0.5f else value.coerceIn(0f, 1f)

/** Reads the `toolbar-float` setting ("fx,fy"); anything unreadable gives the top centre. */
fun parseToolbarFloat(raw: String?): Pair<Float, Float> {
    val parts = raw.orEmpty().split(',')
    val x = parts.getOrNull(0)?.trim()?.toFloatOrNull()
    val y = parts.getOrNull(1)?.trim()?.toFloatOrNull()
    if (x == null || y == null) return 0.5f to 0f
    return fraction(x) to fraction(y)
}

fun formatToolbarFloat(fx: Float, fy: Float): String =
    "%.3f,%.3f".format(java.util.Locale.ROOT, fraction(fx), fraction(fy))

/** Top-left corner (px) of a toolbar of [barW] x [barH] for [placement] inside a window of [containerW] x [containerH]. */
fun toolbarOrigin(placement: ToolbarPlacement, containerW: Int, containerH: Int, barW: Int, barH: Int, margin: Int): Pair<Int, Int> {
    val freeW = (containerW - barW - 2 * margin).coerceAtLeast(0)
    val freeH = (containerH - barH - 2 * margin).coerceAtLeast(0)
    return when (placement.position) {
        ToolbarPosition.TOP -> (containerW - barW) / 2 to margin
        ToolbarPosition.SIDE -> margin to margin + (fraction(placement.fy) * freeH).toInt()
        ToolbarPosition.SIDE_RIGHT -> (containerW - barW - margin) to margin + (fraction(placement.fy) * freeH).toInt()
        ToolbarPosition.FLOAT -> margin + (fraction(placement.fx) * freeW).toInt() to margin + (fraction(placement.fy) * freeH).toInt()
    }
}

/**
 * Where a toolbar dropped with the pointer at ([pointerX], [pointerY]) ends up: near the top edge it docks on top,
 * near the left or right edge it docks as a side rail, anywhere else it floats there.
 * The side edges win over the top edge so a drop in a corner behaves the same on every size.
 */
fun toolbarDrop(
    pointerX: Float,
    pointerY: Float,
    containerW: Int,
    containerH: Int,
    snapPx: Int,
    marginPx: Int,
    barW: Int = 0,
    barH: Int = 0,
    originX: Float = pointerX,
    originY: Float = pointerY,
): ToolbarPlacement {
    // The fractions invert [toolbarOrigin] (free area = window minus the bar minus both margins), measured at the bar's
    // top-left corner, so the bar stays where it was dropped instead of jumping.
    val freeW = (containerW - barW - 2 * marginPx).coerceAtLeast(1)
    val freeH = (containerH - barH - 2 * marginPx).coerceAtLeast(1)
    val fx = fraction((originX - marginPx) / freeW)
    val fy = fraction((originY - marginPx) / freeH)
    val position = when {
        pointerX <= snapPx -> ToolbarPosition.SIDE
        pointerX >= containerW - snapPx -> ToolbarPosition.SIDE_RIGHT
        pointerY <= snapPx -> ToolbarPosition.TOP
        else -> ToolbarPosition.FLOAT
    }
    return ToolbarPlacement(position, fx, fy)
}

/** The setting values a placement is stored as (`toolbar-position`, `toolbar-float`). */
fun toolbarSettings(placement: ToolbarPlacement): Pair<String, String> =
    placement.position.id to formatToolbarFloat(placement.fx, placement.fy)

/** Keeps a dragged toolbar fully inside the window, [marginPx] from every edge. */
fun clampToolbarOrigin(x: Int, y: Int, containerW: Int, containerH: Int, barW: Int, barH: Int, marginPx: Int): Pair<Int, Int> =
    x.coerceIn(marginPx, (containerW - barW - marginPx).coerceAtLeast(marginPx)) to
        y.coerceIn(marginPx, (containerH - barH - marginPx).coerceAtLeast(marginPx))

// ---- shape scale ----------------------------------------------------------------------------------------

/** App-wide corner scale (dp): small 12, medium 20, large and sheets 28; pills use [PILL_DP]. */
const val SHAPE_SMALL_DP = 12
const val SHAPE_MEDIUM_DP = 20
const val SHAPE_LARGE_DP = 28
const val PILL_DP = 999

/**
 * Maps an old desktop corner radius to the rounder tablet scale. Hairline marks (<= 3 dp) and pills stay as they are,
 * so a 2 dp progress bar or a 999 dp pill is not changed.
 */
fun roundedDp(radiusDp: Int): Int = when {
    radiusDp <= 3 -> radiusDp
    radiusDp <= 7 -> SHAPE_SMALL_DP
    radiusDp <= 11 -> 16
    radiusDp <= 15 -> SHAPE_MEDIUM_DP
    radiusDp < 24 -> 24
    radiusDp < SHAPE_LARGE_DP -> SHAPE_LARGE_DP
    else -> radiusDp
}

/** A moved picture only needs its own backdrop slice patched when it is a placed image whose placement really changed. */
fun canPatchSheetPlacement(before: SheetImagePlacement?, after: SheetImagePlacement): Boolean =
    before != null && sheetPlacementChanged(before, after)

/**
 * [offset] of the page's near edge (px) kept so that at least [margin] px of a page [pageExtent] long stay inside a view
 * [viewExtent] long, on one axis. An offset already inside the range, or a view too small for the margin, is returned as is.
 */
fun clampPanOffset(offset: Float, viewExtent: Float, pageExtent: Float, margin: Float): Float {
    val low = margin - pageExtent
    val high = viewExtent - margin
    if (!offset.isFinite() || low > high) return offset
    return offset.coerceIn(low, high)
}
