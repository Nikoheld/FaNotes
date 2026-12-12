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
import androidx.compose.runtime.setValue
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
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
}
