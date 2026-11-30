package ch.fasrv.fanotes.input

import kotlin.test.Test
import kotlin.test.assertEquals

class FingerTapTest {
    @Test
    fun twoFingersUndoThreeRedo() {
        assertEquals(FingerTapAction.UNDO, classifyFingerTap(2, 120, 4f, 16f))
        assertEquals(FingerTapAction.REDO, classifyFingerTap(3, 200, 0f, 16f))
        assertEquals(FingerTapAction.RESET_ZOOM, classifyFingerTap(4, 150, 2f, 16f))
    }

    @Test
    fun slowOrMovingContactsAreNotTaps() {
        assertEquals(FingerTapAction.NONE, classifyFingerTap(2, FINGER_TAP_MAX_MS + 1, 0f, 16f))
        assertEquals(FingerTapAction.NONE, classifyFingerTap(2, 100, 30f, 16f))
        assertEquals(FingerTapAction.NONE, classifyFingerTap(1, 100, 0f, 16f))
        assertEquals(FingerTapAction.NONE, classifyFingerTap(5, 100, 0f, 16f))
        assertEquals(FingerTapAction.NONE, classifyFingerTap(4, 100, 30f, 16f))
    }
}

class FingerTapSettingTest {
    @Test
    fun gesturesAreOnUnlessTurnedOff() {
        assertEquals(true, fingerTapGesturesEnabled(null))
        assertEquals(true, fingerTapGesturesEnabled("on"))
        assertEquals(false, fingerTapGesturesEnabled("off"))
        assertEquals("on", penOnlyToggledValue(null))
        assertEquals("off", penOnlyToggledValue("on"))
    }
}

class SwipeNoteAllowedTest {
    @Test
    fun onlySingleFingerGesturesMaySwipe() {
        assertEquals(true, swipeNoteAllowed(0))
        assertEquals(true, swipeNoteAllowed(1))
        assertEquals(false, swipeNoteAllowed(2))
        assertEquals(false, swipeNoteAllowed(3))
    }
}
