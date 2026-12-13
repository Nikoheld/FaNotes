package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollDispatcher
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * "Open a course, scroll down too fast and it goes away again". Material's sheet settles on whatever scroll or fling the
 * content leaves over at its edge (see [sheetScrollGuard]); a quick fling that ran into the top then closed the sheet.
 * Robolectric cannot deliver touches through the sheet's dialog window to its content, so the test stands in for the sheet with
 * a parent that records what reaches it, exactly where the sheet's own connection sits.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
class SheetFastScrollTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private var downScroll = 0f
    private var downFling = 0f
    private var upFling = 0f
    private var shortSheetOpen by mutableStateOf(true)

    private val sheetStandIn = object : NestedScrollConnection {
        override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset { if (available.y > 0f) downScroll += available.y; return Offset.Zero }
        override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
            if (available.y > 0f) downFling += available.y else upFling -= available.y
            return Velocity.Zero
        }
    }

    private fun show(guard: Boolean, lines: Int = 60) {
        rule.setContent {
            Box(Modifier.nestedScroll(sheetStandIn)) {
                Column(Modifier.fillMaxWidth().height(400.dp).then(if (guard) Modifier.sheetScrollGuard() else Modifier)) {
                    Column(Modifier.verticalScroll(rememberScrollState()).testTag("body")) { repeat(lines) { Text("Line $it", Modifier.fillMaxWidth().height(48.dp)) } }
                }
            }
        }
        rule.waitForIdle()
    }

    private fun fast() {
        repeat(2) { rule.onNodeWithTag("body").performTouchInput { swipeUp(durationMillis = 40) }; rule.waitForIdle() }
        // Mid-content into the top, and on at the top.
        repeat(3) { rule.onNodeWithTag("body").performTouchInput { swipeDown(durationMillis = 40) }; rule.waitForIdle() }
        repeat(4) { rule.onNodeWithTag("body").performTouchInput { swipeUp(durationMillis = 40) }; rule.waitForIdle() }   // into the bottom
    }

    /** Without the guard the sheet would get this and settle to hidden: the proof the leftover reaches it. */
    @Test fun withoutTheGuardTheSheetWouldGetTheLeftover() {
        show(guard = false); fast()
        assertTrue("fling $downFling scroll $downScroll", downFling > 0f || downScroll > 0f)
    }

    @Test fun theGuardKeepsDownwardLeftoverAwayFromTheSheet() {
        show(guard = true); fast()
        assertEquals(0f, downScroll, 0f)
        assertEquals(0f, downFling, 0f)
    }

    /** A sheet that has not scrolled is still swiped away anywhere: the sheet gets the whole drag. */
    @Test fun contentThatHasNotScrolledStillMovesTheSheet() {
        show(guard = true)
        rule.onNodeWithTag("body").performTouchInput { swipeDown(durationMillis = 200) }
        rule.waitForIdle()
        assertTrue("scroll $downScroll", downScroll > 0f)
    }

    @Test fun contentTooShortToScrollStillMovesTheSheet() {
        show(guard = true, lines = 3)
        repeat(2) { rule.onNodeWithTag("body").performTouchInput { swipeUp(durationMillis = 40) }; rule.waitForIdle() }
        rule.onNodeWithTag("body").performTouchInput { swipeDown(durationMillis = 200) }
        rule.waitForIdle()
        assertTrue("scroll $downScroll", downScroll > 0f)
    }

    @Test fun anUpwardFlingStillReachesTheSheet() {
        show(guard = true); fast()
        assertTrue("the sheet still gets an upward fling at the bottom edge", upFling > 0f)
    }

    /** The deliberate way to close: a drag on the header of a sheet whose content does not scroll. */
    @Test fun aDragOnTheHeaderStillClosesAShortSheet() {
        var dismissals = 0
        rule.setContent {
            if (shortSheetOpen) CompanionTheme(null, false) {
                KantiSheet(onDismiss = { dismissals++; shortSheetOpen = false }) { Text("Header", Modifier.testTag("header")); Text("Short") }
            }
        }
        rule.waitForIdle()
        rule.onNodeWithTag("header").performTouchInput { swipeDown(startY = centerY, endY = centerY + 1500f, durationMillis = 200) }
        rule.waitUntil(5_000) { !shortSheetOpen }
        assertEquals(1, dismissals)
    }

    /**
     * The owner's recording: a lesson is tapped and the half-open sheet flicked up at once; it vanished from one frame to the
     * next. Material counts a sheet as hidden until its opening animation has ended, so a settle that a second one replaced
     * looked like a finished close. Tried at every moment of the opening.
     */
    @Test fun aFlickUpWhileTheSheetStillOpensNeverClosesIt() {
        assertEquals("closed when flicked after this many frames", emptyList<Int>(), closedByFlick(-12f, -6000f, full = false))
    }

    @Test fun norAFullHeightSheet() {
        assertEquals("closed when flicked after this many frames", emptyList<Int>(), closedByFlick(-12f, -6000f, full = true))
    }

    /** A flick down on the open sheet closes it, once. While it still opens, Material lets it finish opening (as before). */
    @Test fun aFlickDownStillClosesTheOpenSheet() {
        assertEquals(MOMENTS.filter { it >= 40 }, closedByFlick(12f, 6000f, full = false).filter { it >= 40 })
    }

    /** Opens the real sheet, sends a flick ([drag] px, then [speed] px per second) after each of [MOMENTS] frames, returns when it closed. */
    private fun closedByFlick(drag: Float, speed: Float, full: Boolean): List<Int> {
        val closedAt = mutableListOf<Int>()
        var dismissals = 0
        var open by mutableStateOf(false)
        // The scroll signals a flick on the content sends, straight into the real sheet (touches do not reach it here).
        var finger = NestedScrollDispatcher()
        lateinit var scope: CoroutineScope
        rule.mainClock.autoAdvance = false
        rule.setContent {
            scope = rememberCoroutineScope()
            if (open) CompanionTheme(null, false) {
                KantiSheet(onDismiss = { dismissals++; open = false }, full = full) {
                    Column(Modifier.nestedScroll(remember { object : NestedScrollConnection {} }, finger).fillMaxWidth().height(1200.dp)) { Text("Lesson") }
                }
            }
        }
        fun frames(count: Int) = repeat(count) { rule.mainClock.advanceTimeByFrame(); rule.waitForIdle() }
        for (moment in MOMENTS) {
            dismissals = 0
            finger = NestedScrollDispatcher()
            open = true
            frames(moment)
            rule.runOnUiThread {
                val left = Offset(0f, drag) - finger.dispatchPreScroll(Offset(0f, drag), NestedScrollSource.UserInput)
                finger.dispatchPostScroll(Offset.Zero, left, NestedScrollSource.UserInput)
            }
            scope.launch {
                val flick = Velocity(0f, speed)
                val used = finger.dispatchPreFling(flick)
                finger.dispatchPostFling(Velocity.Zero, flick - used)
            }
            frames(60)
            assertTrue("closed more than once", dismissals <= 1)
            if (dismissals > 0) closedAt += moment
            assertEquals("the sheet is open exactly when it was not closed", dismissals == 0, open)
            open = false
            frames(5)
        }
        return closedAt
    }

    /** TalkBack's "dismiss" on the handle takes the same way as a tap outside: hide, then close. */
    @Test fun theDismissActionStillClosesIt() {
        var dismissals = 0
        rule.setContent {
            if (shortSheetOpen) CompanionTheme(null, false) { KantiSheet(onDismiss = { dismissals++; shortSheetOpen = false }) { Text("Short") } }
        }
        rule.waitForIdle()
        rule.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsActions.Dismiss)).onFirst().performSemanticsAction(SemanticsActions.Dismiss)
        rule.waitUntil(5_000) { !shortSheetOpen }
        assertEquals(1, dismissals)
    }

    @Test fun backStillClosesIt() {
        var dismissals = 0
        rule.setContent {
            if (shortSheetOpen) CompanionTheme(null, false) { KantiSheet(onDismiss = { dismissals++; shortSheetOpen = false }) { Text("Short") } }
        }
        rule.waitForIdle()
        val dialog = org.robolectric.shadows.ShadowDialog.getLatestDialog() as androidx.activity.ComponentDialog
        rule.runOnUiThread { dialog.onBackPressedDispatcher.onBackPressed() }
        rule.waitUntil(5_000) { !shortSheetOpen }
        assertEquals(1, dismissals)
    }

    private companion object {
        /** From the first frames the sheet is on screen to well after its opening animation, in frames. */
        val MOMENTS = 8..48 step 4
    }
}
