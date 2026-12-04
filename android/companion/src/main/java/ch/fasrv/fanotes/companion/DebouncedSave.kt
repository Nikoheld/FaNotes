package ch.fasrv.fanotes.companion

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Runs [save] [waitMs] after the last [schedule]. A newer edit cancels only the wait: a save that has started runs to
 * its end, because a cancelled write keeps running on the IO thread next to the next one and its result (the disk
 * stamp) would be lost.
 */
class DebouncedSave(private val scope: CoroutineScope, private val waitMs: Long = 750, private val save: suspend () -> Unit) {
    private var pending: Job? = null

    fun schedule() {
        pending?.cancel()
        pending = scope.launch {
            delay(waitMs)
            withContext(NonCancellable) { save() }
        }
    }

    fun cancel() { pending?.cancel() }
}
