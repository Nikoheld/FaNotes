package ch.fasrv.fanotes.desk

import kotlin.math.abs
import kotlin.math.max

/** Which part of a selected placed picture a finger touched. */
enum class SheetImageGrab { NONE, BODY, CORNER }

/**
 * Hit test in page units. The bottom-right corner handle wins over the body so a small picture can still be
 * resized. [handleRadius] is the touch radius around the corner (a finger-sized circle).
 */
fun hitSheetImage(frame: WorksheetPlacement, x: Double, y: Double, handleRadius: Double): SheetImageGrab {
    val right = frame.left + frame.width
    val bottom = frame.top + frame.height
    if (abs(x - right) <= handleRadius && abs(y - bottom) <= handleRadius) return SheetImageGrab.CORNER
    return if (x >= frame.left && x <= right && y >= frame.top && y <= bottom) SheetImageGrab.BODY else SheetImageGrab.NONE
}

/** Picture under the point, topmost (last drawn) first, ignoring full-width blocks. */
fun sheetImageAt(frames: List<WorksheetPlacement>, floating: Set<String>, x: Double, y: Double): WorksheetPlacement? =
    frames.lastOrNull { it.id in floating && hitSheetImage(it, x, y, 0.0) == SheetImageGrab.BODY }

/**
 * The placement while a finger drags from [start] by ([dxPage], [dyPage]) page units. A body drag moves, a corner
 * drag resizes with the aspect kept (the larger of the horizontal and the aspect-corrected vertical pull wins,
 * so either direction of the diagonal works). The result is clamped like every stored placement.
 */
fun draggedSheetPlacement(
    start: SheetImagePlacement,
    grab: SheetImageGrab,
    dxPage: Double,
    dyPage: Double,
    pageWidth: Double,
    aspect: Double?,
): SheetImagePlacement {
    if (pageWidth <= 0.0 || !pageWidth.isFinite()) return clampSheetPlacement(start)
    val dx = dxPage / pageWidth
    val dy = dyPage / pageWidth
    return when (grab) {
        SheetImageGrab.BODY -> movedSheetPlacement(start, dx, dy)
        SheetImageGrab.CORNER -> {
            val a = clampSheetAspect(aspect)
            val fromX = dx
            val fromY = dy / a
            val pull = if (abs(fromX) >= abs(fromY)) fromX else fromY
            resizedSheetPlacement(start, start.width + pull)
        }
        SheetImageGrab.NONE -> clampSheetPlacement(start)
    }
}

/** True when the move is large enough in page units to be worth saving (avoids writing for a tap). */
fun sheetPlacementChanged(a: SheetImagePlacement, b: SheetImagePlacement): Boolean =
    max(abs(a.x - b.x), max(abs(a.y - b.y), abs(a.width - b.width))) > 0.002
