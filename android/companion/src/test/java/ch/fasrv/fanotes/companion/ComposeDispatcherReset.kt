package ch.fasrv.fanotes.companion

import android.view.Choreographer
import androidx.compose.ui.platform.AndroidUiDispatcher
import kotlin.coroutines.ContinuationInterceptor
import kotlin.coroutines.CoroutineContext
import org.robolectric.pluginapi.TestEnvironmentLifecyclePlugin

/**
 * Compose's main dispatcher lives as long as the test JVM, Robolectric's main looper only as long as one test. A test
 * that ends with work still queued there (a state write from a background thread is enough) has its message dropped,
 * and the dispatcher, which believes one is on the way, never posts again: no later test hears of a state change, and
 * one on a manual clock sees nothing happen. Which test that hits depends on the order of the classes. So before each
 * test, run what the dropped message would have run. Registered in META-INF/services.
 */
class ComposeDispatcherReset : TestEnvironmentLifecyclePlugin {
    override fun onSetupApplicationState() {
        val type = AndroidUiDispatcher::class.java
        fun field(name: String) = type.getDeclaredField(name).apply { isAccessible = true }
        // Not through AndroidUiDispatcher.Main: that would create the dispatcher for tests that never use it.
        val main = field("Main\$delegate").get(null) as Lazy<*>
        if (!main.isInitialized()) return
        val dispatcher = (main.value as CoroutineContext)[ContinuationInterceptor]
        if (field("scheduledTrampolineDispatch").get(dispatcher) == false && field("scheduledFrameDispatch").get(dispatcher) == false) return
        (field("dispatchCallback").get(dispatcher) as Choreographer.FrameCallback).doFrame(System.nanoTime())
    }
}
