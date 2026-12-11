package ch.fasrv.fanotes.companion

import androidx.activity.BackEventCompat
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.SeekableTransitionState
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Share of the motion the swipe itself covers (shrink, drift, corners). The rest is the commit (fade out). */
const val BACK_GESTURE_SPAN = 0.6f

/** Length of the whole predictive back motion in milliseconds; a commit plays the part that is left. */
const val BACK_TRANSITION_MS = 450

/** The motion fraction for a gesture progress: the swipe covers the first [BACK_GESTURE_SPAN] of the motion. */
fun swipeFraction(progress: Float): Float = progress.coerceIn(0f, 1f) * BACK_GESTURE_SPAN

/** Milliseconds a commit plays from [fraction] to the end, so a page leaves at the pace of the whole motion. */
fun commitMillis(fraction: Float): Int = ((1f - fraction.coerceIn(0f, 1f)) * BACK_TRANSITION_MS).roundToInt()

/** How the leaving page looks at one motion fraction: [shift] is a share of its width, [corner] in dp. */
data class BackLayer(val scale: Float, val shift: Float, val corner: Float, val alpha: Float, val scrim: Float)

/**
 * Material 3 predictive back motion: the leaving page shrinks to 90%, drifts 5% toward the swipe side and gets 28dp
 * corners while the swipe runs, then fades out on commit. The page underneath dims a little so the card reads.
 */
fun backLayer(fraction: Float): BackLayer {
    val drag = (fraction / BACK_GESTURE_SPAN).coerceIn(0f, 1f)
    val fade = ((fraction - BACK_GESTURE_SPAN) / (1f - BACK_GESTURE_SPAN)).coerceIn(0f, 1f)
    return BackLayer(scale = 1f - 0.1f * drag, shift = 0.05f * drag, corner = 28f * drag, alpha = 1f - fade, scrim = BACK_SCRIM * drag * (1f - fade))
}

private const val BACK_SCRIM = 0.1f

/**
 * State of the predictive back motion, shared by the page host and the page layers. Only [PredictiveBackNav] writes
 * it. The values are read in the draw phase, so a progress event redraws one layer and recomposes nothing.
 */
@Stable
class BackGesture {
    /**
     * True from the first progress event until the motion has settled after release or cancel. Meanwhile the
     * gesture owns the page transition and [RouteTransitionEffect] leaves it alone.
     */
    var predictive by mutableStateOf(false)
        internal set
    /** The route whose page moves with the gesture: the one back leaves. */
    var leaving by mutableStateOf<CompanionRoute?>(null)
        internal set
    /** The whole motion 0..1; see [backLayer]. */
    var fraction by mutableFloatStateOf(0f)
        internal set
    var edge by mutableIntStateOf(BackEventCompat.EDGE_LEFT)
        internal set
    /** The commit or cancel motion that still runs; a new gesture ends it first. */
    internal var settling: Job? = null

    internal fun clear() { predictive = false; leaving = null; fraction = 0f }
}

/** True for a page that is composed only to be peeked at while the gesture runs; its load effects wait. */
val LocalPagePeek = compositionLocalOf { false }

/** A one-shot effect for page entry (load, refresh, focus, auto-leave) that does not run for a peeked page. */
@Composable
fun PageLoadEffect(block: suspend CoroutineScope.() -> Unit) {
    val peek = LocalPagePeek.current
    LaunchedEffect(peek) { if (!peek) block() }
}

fun Modifier.predictiveBackLayer(edge: () -> Int, fraction: () -> Float): Modifier = graphicsLayer {
    val f = fraction()
    if (f <= 0f) return@graphicsLayer
    val layer = backLayer(f)
    scaleX = layer.scale
    scaleY = layer.scale
    translationX = (if (edge() == BackEventCompat.EDGE_RIGHT) -1f else 1f) * layer.shift * size.width
    alpha = layer.alpha
    shape = RoundedCornerShape(layer.corner.dp)
    clip = true
}

/**
 * A page of the page transition: the page back leaves moves with the gesture on an opaque [surface], and the page it
 * lands on (underneath) gets the light scrim. Every other page draws as is.
 */
fun Modifier.backPage(gesture: BackGesture, page: CompanionRoute, surface: Color): Modifier =
    predictiveBackLayer({ gesture.edge }, { if (gesture.leaving == page) gesture.fraction else 0f })
        .drawBehind { if (gesture.leaving == page) drawRect(surface) }
        .drawWithContent {
            drawContent()
            val leaving = gesture.leaving
            if (leaving != null && leaving != page) {
                val scrim = backLayer(gesture.fraction).scrim
                if (scrim > 0f) drawRect(Color.Black, alpha = scrim)
            }
        }

/**
 * Wraps a page that is outside the page transition (editor, file viewer) in the gesture motion. Nothing is
 * underneath it, so the area around the card shows [backdrop].
 */
@Composable
fun PredictiveBackBox(gesture: BackGesture, page: CompanionRoute, surface: Color, backdrop: Color, content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().drawBehind { if (gesture.leaving == page && gesture.fraction > 0f) drawRect(backdrop) }) {
        Box(
            Modifier.predictiveBackLayer({ gesture.edge }, { if (gesture.leaving == page) gesture.fraction else 0f })
                .drawBehind { if (gesture.leaving == page) drawRect(surface) },
        ) { content() }
    }
}

/**
 * Animates the page transition to [route] after a navigation, except while a back gesture owns it or the route is a
 * page outside the transition ([enabled] false).
 */
@Composable
fun RouteTransitionEffect(seek: SeekableTransitionState<CompanionRoute>, route: CompanionRoute, gesture: BackGesture, enabled: Boolean = true) {
    LaunchedEffect(seek, route, gesture.predictive, enabled) {
        // Read live: a gesture that started after this effect was scheduled owns the transition.
        if (enabled && !gesture.predictive) seek.animateTo(route)
    }
}

/**
 * Page-level predictive back. The first progress event composes the page back lands on ([preview]) underneath the
 * current one by seeking [seek] to it at fraction 0; from then on the gesture only moves [BackGesture.fraction], which
 * the page layers read while drawing, so the card follows the finger without waiting for a frame. Release pops exactly
 * once and plays the rest of the motion from where the finger left it; cancel springs the card back. Either way the
 * transition then snaps to the page that stays, so it never plays in reverse or twice. [enabled] false (navigation
 * root) leaves back to the system, so its back-to-home preview runs. With [reduced] motion nothing moves and release
 * pops at once. Routes for which [isInline] holds are drawn outside the page transition (editor, viewer): they only get
 * the motion, and after release they stay until [pop]'s job is done (an editor that cannot save yet stays open).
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
    pop: () -> Job?,
    onNavMove: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val currentSeek by rememberUpdatedState(seek)
    PredictiveBackHandler(enabled) { events ->
        // The last gesture's commit or cancel ends at once: its page is gone or back in place.
        val interrupted = gesture.settling?.let { it.cancelAndJoin(); true } ?: false
        val from = route()
        val inline = isInline(from)
        val peek = if (reduced || inline) null else preview()?.takeIf { !isInline(it) && it != from }
        val moves = !reduced && (inline || peek != null)
        val transition = currentSeek
        try {
            events.collect { event ->
                if (!moves) return@collect
                gesture.edge = event.swipeEdge
                gesture.fraction = swipeFraction(event.progress)
                if (!gesture.predictive) {
                    gesture.leaving = from
                    gesture.predictive = true
                    onNavMove()
                    if (peek != null) unlessCancelled {
                        // A navigation that still animates, or a motion just cut short, ends on the current page first.
                        // The page host has to compose that before the next seek, or it drops the current page.
                        if (interrupted || transition.currentState != from || transition.targetState != from) {
                            transition.snapTo(from)
                            withFrameNanos { }
                        }
                        // Compose the landing page underneath, still: the gesture moves the pages, not the transition.
                        transition.seekTo(0f, peek)
                    }
                }
            }
        } catch (cancelled: CancellationException) {
            if (gesture.predictive) gesture.settle(scope, land = { if (!inline) transition.snapTo(transition.currentState) }) {
                gesture.animateFraction(0f, spring(stiffness = 600f))
            }
            throw cancelled
        }
        // Release: exactly one pop, through the same logic as the top bar arrow.
        val popping = pop()
        if (!gesture.predictive) return@PredictiveBackHandler
        if (inline) {
            gesture.settle(scope, land = {}) {
                // The card waits where the finger left it until the page has really closed.
                popping?.join()
                if (route() == from) gesture.animateFraction(0f, spring(stiffness = 600f))
            }
        } else {
            gesture.settle(scope, land = { transition.snapTo(transition.targetState) }) {
                gesture.animateFraction(1f, tween(commitMillis(gesture.fraction), easing = LinearEasing))
            }
        }
    }
}

/** Runs the commit or cancel [motion]; whether it ends or is cut short, [land] settles the transition and the state clears. */
private fun BackGesture.settle(scope: CoroutineScope, land: suspend () -> Unit, motion: suspend () -> Unit) {
    // Undispatched, so a gesture that cuts this short right away still runs the finally block.
    settling = scope.launch(start = CoroutineStart.UNDISPATCHED) {
        val self = coroutineContext.job
        try {
            motion()
        } finally {
            withContext(NonCancellable) { unlessCancelled { land() } }
            clear()
            if (settling === self) settling = null
        }
    }
}

private suspend fun BackGesture.animateFraction(to: Float, spec: AnimationSpec<Float>) {
    animate(fraction, to, animationSpec = spec) { value, _ -> fraction = value }
}

/**
 * A transition call that is cut short by another one (or by a composition that moved on) throws a cancellation
 * without cancelling this coroutine; the gesture carries on without it. A real cancellation still propagates.
 */
private suspend inline fun unlessCancelled(block: () -> Unit) {
    try { block() } catch (cancelled: CancellationException) { currentCoroutineContext().ensureActive() }
}
