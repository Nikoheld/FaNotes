package ch.fasrv.fanotes.companion

import android.os.Looper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/**
 * A second school's cookie jar lives in a WebView profile, and the profile store may only be asked on the main
 * thread. The background read of a TAM connection in another slot failed on its first request because of that.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class MainThreadLookupTest {
    @Test fun aBackgroundCallerGetsTheAnswerFromTheMainThread() {
        val onMain = AtomicReference<Boolean?>(null)
        val failure = AtomicReference<Throwable?>(null)
        val worker = thread { runCatching { onMain.set(onMainThread { Looper.myLooper() == Looper.getMainLooper() }) }.onFailure(failure::set) }
        // This test thread is the main thread: let it run what the worker posted.
        while (worker.isAlive) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(5) }
        assertEquals(null, failure.get())
        assertEquals(true, onMain.get())
    }

    @Test fun onTheMainThreadItRunsRightAway() {
        assertTrue(onMainThread { Looper.myLooper() == Looper.getMainLooper() })
    }

    @Test fun theBlocksOwnErrorReachesTheCaller() {
        val failure = AtomicReference<Throwable?>(null)
        val worker = thread { runCatching { onMainThread<Unit> { throw IllegalStateException("not here") } }.onFailure(failure::set) }
        while (worker.isAlive) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(5) }
        assertTrue(failure.get() is IllegalStateException)
    }

    @Test fun theLogGetsAPlainReasonButNeverAnAddressOrValue() {
        assertEquals(" reason=Must_be_called_on_the_UI_thread.", tamErrorHint(IllegalStateException("Must be called on the UI thread.")))
        assertEquals("", tamErrorHint(IllegalStateException("https://intranet.tam.ch/tbz/x")))
        assertEquals("", tamErrorHint(IllegalStateException("user=abc123")))
        assertFalse(tamErrorHint(RuntimeException()).isNotEmpty())
    }
}
