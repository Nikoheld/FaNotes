package ch.fasrv.fanotes.desk

/**
 * When the next autosave runs, in both apps. A change restarts the short pause, so someone who never rests for that long
 * (hatching, fast writing) used to keep the note unsaved until they stopped; the wait ends at the latest [LIMIT_MS] after
 * the first change that no save has taken yet. The desktop has the same rule (autosaveDelayMs in inkAutosave.ts).
 *
 * One of these belongs to one editor and is used on the main thread only. [now] counts milliseconds and never goes back.
 */
class AutosaveLimit(private val now: () -> Long = { System.nanoTime() / 1_000_000 }) {
    /** The first change no save has taken yet. */
    private var waitingSince: Long? = null
    private var limitMs = LIMIT_MS

    /** Something changed; returns how long the save may still wait for a pause of [quietMs]. */
    fun changed(quietMs: Long): Long {
        val since = waitingSince ?: now().also { waitingSince = it }
        return minOf(quietMs, limitMs - (now() - since)).coerceAtLeast(0)
    }

    /** A save takes everything up to now; the next change starts a new wait, also when this save fails. */
    fun taken() {
        waitingSince = null
    }

    /** The last write took [ms]: a note that is slow to write is written less often, at the latest after the desktop's 20 s. */
    fun wrote(ms: Long) {
        limitMs = (ms * SLOW_SAVE_FACTOR).coerceIn(LIMIT_MS, LONGEST_LIMIT_MS)
    }

    companion object {
        const val LIMIT_MS = 10_000L
        const val LONGEST_LIMIT_MS = 20_000L
        private const val SLOW_SAVE_FACTOR = 4
    }
}
