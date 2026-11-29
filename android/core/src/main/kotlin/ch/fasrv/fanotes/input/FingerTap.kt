package ch.fasrv.fanotes.input

/** What a short multi-finger tap on the page means. */
enum class FingerTapAction { NONE, UNDO, REDO, RESET_ZOOM }

const val FINGER_TAP_MAX_MS = 280L

/**
 * Classifies a finished finger contact: a quick tap with two fingers is undo, with three fingers redo (the
 * iPad convention), with four fingers it puts the zoom back to fit. [maxFingers] is the most fingers down together, [durationMs] first down to last up,
 * [travelPx] the largest distance any finger moved, [slopPx] the touch slop. A pinch, pan, or long press is
 * not a tap.
 */
fun classifyFingerTap(maxFingers: Int, durationMs: Long, travelPx: Float, slopPx: Float): FingerTapAction {
    if (durationMs < 0 || durationMs > FINGER_TAP_MAX_MS) return FingerTapAction.NONE
    if (travelPx > slopPx) return FingerTapAction.NONE
    return when (maxFingers) {
        2 -> FingerTapAction.UNDO
        3 -> FingerTapAction.REDO
        4 -> FingerTapAction.RESET_ZOOM
        else -> FingerTapAction.NONE
    }
}

/** Setting `finger-tap-gestures`: on unless the user turned it off. */
fun fingerTapGesturesEnabled(raw: String?): Boolean = raw != "off"

/** A swipe to the next or previous note needs a one-finger gesture; lifting after a pinch or two-finger pan is not one. */
fun swipeNoteAllowed(peakFingers: Int): Boolean = peakFingers <= 1
