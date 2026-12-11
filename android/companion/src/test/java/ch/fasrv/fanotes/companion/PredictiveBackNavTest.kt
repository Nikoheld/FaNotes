package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.SeekableTransitionState
import androidx.compose.animation.core.rememberTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.CompletableJob
import kotlinx.coroutines.Job
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The page-level predictive back host with the same wiring as CompanionRoot, on a manual frame clock: a swipe shows the
 * previous page underneath and the card follows every event, a release pops exactly once and plays on from where the
 * finger left the card, a cancel springs it back without replaying the transition, a new swipe can follow at any
 * moment, and an editor that cannot close yet stays open.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PredictiveBackNavTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private val home = CompanionRoute(Destination.Today)
    private val grades = CompanionRoute(Destination.School, Page.Grades)
    private val course = CompanionRoute(Destination.School, Page.Course)
    private val editor = CompanionRoute(Destination.Notes, Page.Editor)
    private var route by mutableStateOf(home)
    private var history = emptyList<CompanionRoute>()
    private var pops = 0
    private val loads = mutableListOf<String>()
    private var reduced = false
    /** The save of an inline page's close: the pop returns it, and the page leaves on completion if [closes]. */
    private var save: CompletableJob? = null
    private var closes = true
    private lateinit var gesture: BackGesture
    private lateinit var seek: SeekableTransitionState<CompanionRoute>

    private fun leave() { route = history.last(); history = history.dropLast(1) }
    private fun pop(): Job? {
        pops++
        val job = save ?: run { leave(); return null }
        job.invokeOnCompletion { if (closes) leave() }
        return job
    }
    private fun label(route: CompanionRoute) = "${route.page ?: route.destination}"

    private fun host() {
        rule.mainClock.autoAdvance = false
        rule.setContent {
            val inlinePage = route.page == Page.Editor
            gesture = remember { BackGesture() }
            seek = remember(inlinePage) { SeekableTransitionState(route) }
            RouteTransitionEffect(seek, route, gesture, enabled = !inlinePage)
            PredictiveBackNav(
                enabled = history.isNotEmpty(), reduced = reduced, gesture = gesture, seek = seek, route = { route },
                isInline = { it.page == Page.Editor }, preview = { history.lastOrNull() }, pop = ::pop, onNavMove = {},
            )
            if (inlinePage) {
                PredictiveBackBox(gesture, route, Color.White, Color.Gray) { Text("inline ${label(route)}") }
            } else {
                rememberTransition(seek, "test").AnimatedContent(transitionSpec = {
                    if (reduced) EnterTransition.None togetherWith ExitTransition.None
                    else if (gesture.predictive) (EnterTransition.None togetherWith ExitTransition.None).apply { targetContentZIndex = -1f }
                    else fadeIn(tween(240)) togetherWith fadeOut(tween(90))
                }) { current ->
                    Box(Modifier.backPage(gesture, current, Color.White)) {
                        CompositionLocalProvider(LocalPagePeek provides (gesture.predictive && current != route)) {
                            PageLoadEffect { loads += label(current) }
                            Text("page ${label(current)}")
                        }
                    }
                }
            }
        }
        frames(5)
    }

    private val dispatcher get() = rule.activity.onBackPressedDispatcher
    private fun idle() = shadowOf(Looper.getMainLooper()).idle()
    private fun frames(n: Int) = repeat(n) { rule.mainClock.advanceTimeByFrame(); idle() }
    private fun ui(block: () -> Unit) { rule.runOnUiThread(block); idle() }
    private fun event(progress: Float, edge: Int = BackEventCompat.EDGE_LEFT) = BackEventCompat(0.1f, 0.5f, progress, edge)
    private fun swipe(progress: Float, edge: Int = BackEventCompat.EDGE_LEFT) {
        ui { dispatcher.dispatchOnBackStarted(event(0f, edge)) }
        ui { dispatcher.dispatchOnBackProgressed(event(progress, edge)) }
        frames(2)
    }
    private fun move(progress: Float) = ui { dispatcher.dispatchOnBackProgressed(event(progress)) }
    private fun release() = ui { dispatcher.onBackPressed() }
    private fun cancel() = ui { dispatcher.dispatchOnBackCancelled() }
    private fun shown(route: CompanionRoute) = runCatching { rule.onNodeWithText("page ${label(route)}").assertExists() }.isSuccess
    private fun open(next: CompanionRoute, settle: Boolean = true) { ui { history = history + route; route = next }; if (settle) frames(30) }

    private fun assertSettled(on: CompanionRoute) {
        assertFalse(gesture.predictive)
        assertNull(gesture.leaving)
        assertEquals(0f, gesture.fraction)
        assertEquals(on, seek.currentState)
        assertEquals(on, seek.targetState)
        assertTrue(shown(on))
    }

    @Test fun `a swipe shows the previous page underneath and a release pops once`() {
        host(); open(grades)
        swipe(0.5f)
        assertTrue(shown(grades)); assertTrue(shown(home))
        assertEquals(grades, gesture.leaving)
        assertEquals(swipeFraction(0.5f), gesture.fraction)
        assertEquals(0, pops)
        release(); frames(40)
        assertEquals(1, pops)
        assertEquals(home, route)
        assertSettled(home)
        assertFalse(shown(grades))
    }

    @Test fun `the card follows every progress event without waiting for a frame`() {
        host(); open(grades)
        swipe(0.2f, BackEventCompat.EDGE_RIGHT)
        assertEquals(BackEventCompat.EDGE_RIGHT, gesture.edge)
        move(0.5f)
        assertEquals(swipeFraction(0.5f), gesture.fraction)
        move(0.9f)
        assertEquals(swipeFraction(0.9f), gesture.fraction)
        move(0.4f)
        assertEquals(swipeFraction(0.4f), gesture.fraction)
    }

    @Test fun `a release plays on from where the finger left the card`() {
        host(); open(grades)
        swipe(0.5f)
        val atRelease = gesture.fraction
        release()
        assertEquals(1, pops)
        val seen = mutableListOf<Float>()
        repeat(40) {
            frames(1)
            if (gesture.predictive) {
                seen += gesture.fraction
                // The page that leaves stays the one on top; the transition is never reversed or replayed.
                assertEquals(grades, seek.currentState); assertEquals(home, seek.targetState)
                assertTrue(shown(grades)); assertTrue(shown(home))
            }
        }
        assertTrue("first frame continues from the release: $seen", seen.first() >= atRelease && seen.first() - atRelease < 0.06f)
        assertTrue("never moves back: $seen", seen.zipWithNext().all { (a, b) -> b >= a })
        assertTrue("plays to the end: $seen", seen.last() > 0.9f)
        assertTrue("about the rest of the motion: ${seen.size} frames", seen.size in (commitMillis(atRelease) / 16 - 2)..(commitMillis(atRelease) / 16 + 3))
        assertEquals(1, pops)
        assertSettled(home)
        assertFalse(shown(grades))
    }

    @Test fun `a cancel springs the card back without replaying the transition`() {
        host(); open(grades)
        swipe(0.5f)
        cancel()
        val seen = mutableListOf<Float>()
        repeat(40) {
            frames(1)
            if (gesture.predictive) {
                seen += gesture.fraction
                assertEquals(grades, seek.currentState); assertEquals(home, seek.targetState)
                assertEquals(grades, gesture.leaving)
            }
        }
        assertTrue("springs back: $seen", seen.isNotEmpty() && seen.zipWithNext().all { (a, b) -> b <= a })
        assertEquals(0, pops)
        assertEquals(grades, route)
        assertSettled(grades)
        assertFalse(shown(home))
    }

    @Test fun `a second swipe right after a cancel follows the finger`() {
        host(); open(grades)
        swipe(0.5f)
        cancel(); frames(3)
        assertTrue(gesture.fraction > 0f)
        swipe(0.3f)
        assertEquals(swipeFraction(0.3f), gesture.fraction)
        assertEquals(grades, gesture.leaving)
        assertEquals(grades, seek.currentState); assertEquals(home, seek.targetState)
        assertTrue(shown(grades)); assertTrue(shown(home))
        move(0.6f)
        assertEquals(swipeFraction(0.6f), gesture.fraction)
        release(); frames(40)
        assertEquals(1, pops)
        assertEquals(home, route)
        assertSettled(home)
    }

    @Test fun `a swipe during the forward transition peeks at a still page`() {
        host(); open(grades, settle = false); frames(2)
        assertEquals(home, seek.currentState) // the forward fade still runs
        swipe(0.3f)
        assertEquals(grades, seek.currentState); assertEquals(home, seek.targetState)
        assertEquals(grades, gesture.leaving)
        assertTrue(shown(grades)); assertTrue(shown(home))
        release(); frames(40)
        assertEquals(1, pops)
        assertSettled(home)
    }

    @Test fun `a back during a commit ends that commit and pops once more`() {
        host(); open(grades); open(course)
        swipe(0.5f)
        release(); frames(3)
        assertEquals(grades, route)
        assertTrue(gesture.predictive)
        swipe(0.4f)
        assertEquals(grades, gesture.leaving)
        assertEquals(swipeFraction(0.4f), gesture.fraction)
        assertEquals(grades, seek.currentState); assertEquals(home, seek.targetState)
        assertFalse(shown(course))
        release(); frames(40)
        assertEquals(2, pops)
        assertEquals(home, route)
        assertSettled(home)
    }

    @Test fun `a cancelled swipe never runs the load effects of the peeked page`() {
        host(); open(grades)
        loads.clear()
        swipe(0.5f)
        assertTrue(shown(home))
        assertTrue(loads.isEmpty())
        cancel(); frames(40)
        assertTrue(loads.isEmpty())
        assertEquals(0, pops)
    }

    @Test fun `at the root back is not consumed`() {
        host()
        assertFalse(dispatcher.hasEnabledCallbacks())
    }

    @Test fun `reduced motion pops at once without moving anything`() {
        reduced = true
        host(); open(grades)
        swipe(0.5f)
        assertFalse(gesture.predictive)
        assertEquals(0f, gesture.fraction)
        assertFalse(shown(home))
        release(); frames(5)
        assertEquals(1, pops)
        assertEquals(home, route)
        assertSettled(home)
    }

    @Test fun `a plain back without a gesture pops once with the normal transition`() {
        host(); open(grades)
        release()
        assertFalse(gesture.predictive)
        frames(30)
        assertEquals(1, pops)
        assertSettled(home)
    }

    @Test fun `an editor that cannot close yet stays where the finger left it and springs back`() {
        host(); open(editor)
        save = Job(); closes = false
        swipe(0.5f)
        assertEquals(editor, gesture.leaving)
        release(); frames(20)
        // The save is still running: the card holds still and the page stays.
        assertEquals(1, pops)
        assertTrue(gesture.predictive)
        assertEquals(swipeFraction(0.5f), gesture.fraction)
        assertEquals(editor, route)
        ui { save!!.complete() }; frames(40)
        assertEquals(editor, route)
        assertFalse(gesture.predictive)
        assertEquals(0f, gesture.fraction)
        assertEquals(1, pops)
        rule.onNodeWithText("inline Editor").assertExists()
    }

    @Test fun `an editor leaves once its close is done`() {
        host(); open(editor)
        save = Job(); closes = true
        swipe(0.5f)
        release(); frames(5)
        assertEquals(editor, route)
        ui { save!!.complete() }; frames(5)
        assertEquals(home, route)
        assertEquals(1, pops)
        save = null
        assertSettled(home)
    }

    @Test fun `the motion maps progress and fraction as Material 3 asks`() {
        assertEquals(0f, swipeFraction(-1f))
        assertEquals(BACK_GESTURE_SPAN, swipeFraction(1f))
        assertEquals(BACK_GESTURE_SPAN, swipeFraction(2f))
        assertEquals(BACK_TRANSITION_MS, commitMillis(0f))
        assertEquals(180, commitMillis(BACK_GESTURE_SPAN))
        assertEquals(0, commitMillis(1f))
        assertEquals(BackLayer(1f, 0f, 0f, 1f, 0f), backLayer(0f))
        val swiped = backLayer(BACK_GESTURE_SPAN)
        assertEquals(0.9f, swiped.scale, 1e-6f); assertEquals(0.05f, swiped.shift, 1e-6f); assertEquals(28f, swiped.corner, 1e-6f)
        assertEquals(1f, swiped.alpha, 1e-6f); assertEquals(0.1f, swiped.scrim, 1e-6f)
        assertEquals(0.5f, backLayer(0.8f).alpha, 1e-6f)
        assertEquals(0f, backLayer(1f).alpha, 1e-6f); assertEquals(0f, backLayer(1f).scrim, 1e-6f)
    }
}
