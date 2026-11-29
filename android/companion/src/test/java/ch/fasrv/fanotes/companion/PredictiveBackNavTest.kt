package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.SeekableTransitionState
import androidx.compose.animation.core.rememberTransition
import androidx.compose.animation.togetherWith
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue


import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The page-level predictive back host with the same wiring as CompanionRoot: a simulated back gesture shows the
 * previous page underneath, a release pops exactly once, a cancel keeps the page, the root is left to the system.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PredictiveBackNavTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val home = CompanionRoute(Destination.Today)
    private val grades = CompanionRoute(Destination.School, Page.Grades)
    private var route by mutableStateOf(home)
    private var history = emptyList<CompanionRoute>()
    private var pops = 0
    private var loads = mutableListOf<String>()
    private var reduced = false

    private fun pop() { pops++; route = history.last(); history = history.dropLast(1) }

    private fun host() = rule.setContent {
        val gesture = remember { BackGesture() }
        val seek = remember { SeekableTransitionState(route) }
        LaunchedEffect(route) { seek.animateTo(route); gesture.reset() }
        PredictiveBackNav(
            enabled = history.isNotEmpty(), reduced = reduced, gesture = gesture, seek = seek, route = { route },
            isInline = { false }, preview = { history.lastOrNull() }, pop = ::pop, onNavMove = {},
        )
        rememberTransition(seek, "test").AnimatedContent(transitionSpec = { EnterTransition.None togetherWith ExitTransition.None }) { current ->
            val peek = gesture.predictive && current != route
            CompositionLocalProvider(LocalPagePeek provides peek) {
                PageLoadEffect { loads += "${current.destination}:${current.page}" }
                Text("page ${current.page ?: current.destination}")
            }
        }
    }

    private val dispatcher get() = rule.activity.onBackPressedDispatcher
    private fun event(progress: Float) = BackEventCompat(0.1f, 0.5f, progress, BackEventCompat.EDGE_LEFT)
    private fun ui(block: () -> Unit) { rule.runOnUiThread(block); rule.waitForIdle() }
    private fun forward() { history = listOf(route); route = grades }

    @Test fun `a swipe shows the previous page and a release pops once`() {
        host(); ui { forward() }
        rule.onNodeWithText("page Grades").assertExists()
        ui { dispatcher.dispatchOnBackStarted(event(0f)) }
        ui { dispatcher.dispatchOnBackProgressed(event(0.5f)) }
        rule.onNodeWithText("page Grades").assertExists()
        rule.onNodeWithText("page Today").assertExists()
        assertEquals(0, pops)
        ui { dispatcher.onBackPressed() }
        rule.waitUntil(3000) { pops == 1 }
        rule.waitForIdle()
        assertEquals(1, pops)
        assertEquals(home, route)
        rule.onNodeWithText("page Today").assertExists()
        rule.onNodeWithText("page Grades").assertDoesNotExist()
    }

    @Test fun `a cancelled swipe keeps the current page and does not pop`() {
        host(); ui { forward() }
        ui { dispatcher.dispatchOnBackStarted(event(0f)) }
        ui { dispatcher.dispatchOnBackProgressed(event(0.4f)) }
        rule.onNodeWithText("page Today").assertExists()
        ui { dispatcher.dispatchOnBackCancelled() }
        rule.waitUntil(3000) { runCatching { rule.onNodeWithText("page Today").assertDoesNotExist() }.isSuccess }
        rule.onNodeWithText("page Grades").assertExists()
        assertEquals(0, pops)
        assertEquals(grades, route)
    }

    @Test fun `the peeked page does not run its load effects`() {
        host(); ui { forward() }
        loads.clear()
        ui { dispatcher.dispatchOnBackStarted(event(0f)) }
        ui { dispatcher.dispatchOnBackProgressed(event(0.5f)) }
        assertTrue(loads.isEmpty())
        ui { dispatcher.dispatchOnBackCancelled() }
        rule.waitForIdle()
        assertTrue(loads.isEmpty())
    }

    @Test fun `at the root back is not consumed`() {
        host(); rule.waitForIdle()
        assertFalse(dispatcher.hasEnabledCallbacks())
    }

    @Test fun `reduced motion pops at once without showing the previous page`() {
        reduced = true
        host(); ui { forward() }
        ui { dispatcher.dispatchOnBackStarted(event(0f)) }
        ui { dispatcher.dispatchOnBackProgressed(event(0.5f)) }
        rule.onNodeWithText("page Today").assertDoesNotExist()
        ui { dispatcher.onBackPressed() }
        rule.waitUntil(3000) { pops == 1 }
        assertEquals(home, route)
    }
}
