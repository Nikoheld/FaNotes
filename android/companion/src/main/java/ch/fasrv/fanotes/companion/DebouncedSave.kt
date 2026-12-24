package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.AutosaveLimit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Runs [save] [waitMs] after the last [schedule]. A newer edit cancels only the wait: a save that has started runs to
 * its end, because a cancelled write keeps running on the IO thread next to the next one and its result (the disk
 * stamp) would be lost. Edits without a pause do not put the save off for ever (see [AutosaveLimit]).
 *
 * [save] passes its write through [write]. Used on the main thread only.
 */
class DebouncedSave(private val scope: CoroutineScope, private val waitMs: Long = 750,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 }, private val save: suspend () -> Unit) {
    private val limit = AutosaveLimit(now)
    private var pending: Job? = null

    fun schedule() {
        val wait = limit.changed(waitMs)
        pending?.cancel()
        pending = scope.launch {
            // Never 0: on Main.immediate the save would then start inside the change that asked for it.
            delay(wait.coerceAtLeast(1))
            limit.taken()
            withContext(NonCancellable) { save() }
        }
    }

    /**
     * Writes the snapshot the caller has just taken: an edit from now on waits for its own save, and a note that is slow
     * to write is saved less often.
     */
    suspend fun <T> write(block: suspend () -> T): T {
        limit.taken()
        val began = now()
        return block().also { limit.wrote(now() - began) }
    }

    fun cancel() { pending?.cancel() }
}
