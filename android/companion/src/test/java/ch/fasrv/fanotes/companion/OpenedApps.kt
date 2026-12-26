package ch.fasrv.fanotes.companion

import android.os.Looper
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.cancel
import org.robolectric.Shadows.shadowOf

/** What a test opened, let go after it: the whole suite runs in one JVM, and an app left running keeps its memory. */
internal class OpenedApps {
    private val models = mutableListOf<CompanionModel>()

    fun add(model: CompanionModel) = model.also { models += it }

    fun release() {
        for (model in models) {
            model.viewModelScope.cancel()
            model.graph.scope.cancel()
            model.graph.engine.close()
        }
        models.clear()
        shadowOf(Looper.getMainLooper()).idle()
    }
}
