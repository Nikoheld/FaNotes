package ch.fasrv.fanotes.companion

import androidx.activity.BackEventCompat
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.SeekableTransitionState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Share of the transition the swipe itself covers. The rest is the commit (fly-out and fade). */
const val BACK_GESTURE_SPAN = 0.6f

/** Length of the whole predictive pop transition in milliseconds; a commit plays the remaining part. */
const val BACK_TRANSITION_MS = 450

/** State of one predictive back gesture (progress, edge) shared by the page host and the page layers. */
@Stable
class BackGesture {
    /** True from the first progress event until the pop animation has finished. */
    var predictive by mutableStateOf(false)
    /** Raw gesture progress 0..1, used by pages that are not part of the page transition (editor, file). */
    var progress by mutableFloatStateOf(0f)
    var edge by mutableIntStateOf(BackEventCompat.EDGE_LEFT)

    fun reset() { predictive = false; progress = 0f }
}

/** True for a page that is composed only to be peeked at while the gesture runs; its load effects wait. */
val LocalPagePeek = compositionLocalOf { false }

/** A one-shot effect for page entry (load, refresh, focus, auto-leave) that does not run for a peeked page. */
@Composable
fun PageLoadEffect(block: suspend CoroutineScope.() -> Unit) {
    val peek = LocalPagePeek.current
    LaunchedEffect(peek) { if (!peek) block() }
}

/**
 * Material 3 predictive back motion for the page that leaves: it shrinks to 90%, drifts toward the swipe
 * edge, gets rounded corners and fades out once the back is committed. [fraction] is 0..1 of the whole
 * transition, of which the swipe covers [BACK_GESTURE_SPAN].
 */
fun Modifier.predictiveBackLayer(edge: () -> Int, fraction: () -> Float): Modifier = graphicsLayer {
    val f = fraction()
    if (f <= 0f) return@graphicsLayer
    val drag = (f / BACK_GESTURE_SPAN).coerceIn(0f, 1f)
    val scale = 1f - 0.1f * drag
    scaleX = scale
    scaleY = scale
    val toward = if (edge() == BackEventCompat.EDGE_RIGHT) -1f else 1f
    translationX = toward * drag * size.width * 0.05f
    alpha = 1f - ((f - BACK_GESTURE_SPAN) / (1f - BACK_GESTURE_SPAN)).coerceIn(0f, 1f)
    shape = RoundedCornerShape(28f * density * drag)
    clip = true
}

/** Wraps a page that is outside the page transition (editor, file viewer) in the gesture motion. */
@Composable
fun PredictiveBackBox(gesture: BackGesture, content: @Composable () -> Unit) {
    Box(Modifier.predictiveBackLayer({ gesture.edge }, { gesture.progress * BACK_GESTURE_SPAN })) { content() }
}

/** Springs a gesture progress back to 0 after a cancelled gesture. */
suspend fun BackGesture.springBack() {
    val from = progress
    Animatable(from).animateTo(0f, spring(stiffness = 600f)) { progress = value }
    reset()
}

/**
 * Page-level predictive back. While the gesture runs, [seek] moves from the current route toward the route that
 * [preview] says back lands on, so the page host shows that page underneath the shrinking current one. Release
 * commits with one [pop]; a cancel springs back. [enabled] false (navigation root) leaves back to the system, so
 * its back-to-home preview runs. With [reduced] motion nothing animates and the release pops at once.
 * Routes for which [isInline] holds are drawn outside the page transition (editor, viewer): they only get the motion.
 */
@Composable
fun PredictiveBackNav(
    enabled: Boolean,
    reduced: Boolean,
    gesture: BackGesture,
    seek: SeekableTransitionState<CompanionRoute>,
    route: () -> CompanionRoute,
    isInline: (CompanionRoute) -> Boolean,
    preview: () -> CompanionRoute?,
    pop: () -> Unit,
    onNavMove: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    PredictiveBackHandler(enabled) { events ->
        val from = route()
        val inline = isInline(from)
        val peek = if (reduced || inline) null else preview()?.takeIf { !isInline(it) && it != from }
        try {
            events.collect { event ->
                if (reduced) return@collect
                gesture.edge = event.swipeEdge
                gesture.progress = event.progress
                if (!gesture.predictive) { gesture.predictive = true; onNavMove() }
                if (peek != null) seek.seekTo(event.progress * BACK_GESTURE_SPAN, peek)
            }
        } catch (cancelled: CancellationException) {
            scope.launch { if (peek != null) { seek.animateTo(from); gesture.reset() } else gesture.springBack() }
            throw cancelled
        }
        // Commit: exactly one pop, through the same logic as the top bar arrow.
        pop()
        if (peek == null && !inline) gesture.reset()
        else if (peek == null) {
            // A refused or slow pop (an editor that cannot save yet) leaves the page; put it back after a moment.
            scope.launch { delay(1500); if (route() == from) gesture.springBack() else gesture.reset() }
        }
    }
}
