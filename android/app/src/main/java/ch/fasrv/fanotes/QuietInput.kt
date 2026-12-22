package ch.fasrv.fanotes

import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import androidx.activity.ComponentActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** Work nobody asked for (reading pages for the search) runs only while the user rests, and gives way at the first touch. */
class QuietInput(private val now: () -> Long = SystemClock::uptimeMillis) {
    private val lastInput = MutableStateFlow(now())
    private val visible = MutableStateFlow(false)

    /** A pen, finger, mouse or key did something in the app. */
    fun touched() {
        lastInput.value = maxOf(now(), lastInput.value + 1)
    }

    /** Out of sight nothing is read: the tablet sleeps or belongs to another app. */
    fun shown(onScreen: Boolean) {
        visible.value = onScreen
        touched()
    }

    /** Returns once the app is on screen and nothing was touched for [quietMs]. */
    suspend fun rest(quietMs: Long) {
        while (true) {
            visible.first { it }
            val left = lastInput.value + quietMs - now()
            if (left <= 0) return
            delay(left)
        }
    }

    /** Runs [work] once the user rests. A touch cancels it; it starts again at the next rest. */
    suspend fun <T> whileQuiet(quietMs: Long, work: suspend () -> T): T {
        while (true) {
            val seen = lastInput.value
            rest(quietMs)
            if (lastInput.value != seen) continue
            val done = coroutineScope {
                val run = async { listOf(work()) }
                val watch = launch {
                    lastInput.first { it != seen }
                    run.cancel()
                }
                try {
                    run.await()
                } catch (_: CancellationException) {
                    currentCoroutineContext().ensureActive()
                    null
                } finally {
                    watch.cancel()
                }
            }
            if (done != null) return done.first()
            delay(AFTER_CANCEL_MS)
        }
    }

    private companion object {
        const val AFTER_CANCEL_MS = 1_000L
    }
}

/** A screen of the app whose input [QuietInput] sees. */
abstract class WatchedActivity : ComponentActivity() {
    private val quiet by lazy { (application as? FaNotesApplication)?.graph?.quiet }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        quiet?.touched()
        return super.dispatchTouchEvent(event)
    }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        quiet?.touched()
        return super.dispatchGenericMotionEvent(event)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        quiet?.touched()
        return super.dispatchKeyEvent(event)
    }
}
