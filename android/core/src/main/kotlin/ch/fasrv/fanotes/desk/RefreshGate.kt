package ch.fasrv.fanotes.desk

/**
 * Runs one update at a time. A request that arrives while an update runs is not dropped: it marks the gate dirty and the
 * running update is followed by another one, so a change made during a long build is picked up (search index).
 */
class RefreshGate {
    private var running = false
    private var dirty = false

    /** True when the caller should start an update now; false when one runs and will run again afterwards. */
    @Synchronized
    fun request(): Boolean {
        if (running) { dirty = true; return false }
        running = true
        dirty = false
        return true
    }

    /** Called when an update ended. True when another update is due (the gate stays busy); false when the gate is free. */
    @Synchronized
    fun finished(): Boolean {
        if (dirty) { dirty = false; return true }
        running = false
        return false
    }

    /** The update was cancelled: free the gate without a follow-up. */
    @Synchronized
    fun abandon() { running = false; dirty = false }
}

/** A result computed for one vault or document may only be stored while that is still the current one (null never matches). */
fun stillCurrent(builtFor: String?, current: String?): Boolean = builtFor != null && builtFor == current
