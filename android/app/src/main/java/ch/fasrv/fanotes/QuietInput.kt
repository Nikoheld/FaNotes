package ch.fasrv.fanotes

import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.view.inputmethod.TextAttribute
import androidx.activity.ComponentActivity
import androidx.annotation.RequiresApi
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.platform.InterceptPlatformTextInput
import androidx.compose.ui.platform.PlatformTextInputInterceptor
import androidx.compose.ui.platform.PlatformTextInputMethodRequest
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

/** The on-screen keyboard writes through this connection and sends the activity no event. */
private class TypingConnection(target: InputConnection, private val typed: () -> Unit) : InputConnectionWrapper(target, false) {
    override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
        typed()
        return super.commitText(text, newCursorPosition)
    }

    @RequiresApi(33)
    override fun commitText(text: CharSequence, newCursorPosition: Int, textAttribute: TextAttribute?): Boolean {
        typed()
        return super.commitText(text, newCursorPosition, textAttribute)
    }

    override fun setComposingText(text: CharSequence?, newCursorPosition: Int): Boolean {
        typed()
        return super.setComposingText(text, newCursorPosition)
    }

    @RequiresApi(33)
    override fun setComposingText(text: CharSequence, newCursorPosition: Int, textAttribute: TextAttribute?): Boolean {
        typed()
        return super.setComposingText(text, newCursorPosition, textAttribute)
    }

    override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
        typed()
        return super.deleteSurroundingText(beforeLength, afterLength)
    }

    override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int): Boolean {
        typed()
        return super.deleteSurroundingTextInCodePoints(beforeLength, afterLength)
    }

    override fun sendKeyEvent(event: KeyEvent?): Boolean {
        typed()
        return super.sendKeyEvent(event)
    }
}

@OptIn(ExperimentalComposeUiApi::class)
internal fun typingInterceptor(typed: () -> Unit) = PlatformTextInputInterceptor { request, nextHandler ->
    nextHandler.startInputMethod(object : PlatformTextInputMethodRequest {
        override fun createInputConnection(outAttributes: EditorInfo): InputConnection = TypingConnection(request.createInputConnection(outAttributes), typed)
    })
}

/** Calls [typed] for all text the keyboard puts into a text field of [content], dialogs included. */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun WatchTyping(typed: () -> Unit, content: @Composable () -> Unit) =
    InterceptPlatformTextInput(remember { typingInterceptor(typed) }, content)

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
