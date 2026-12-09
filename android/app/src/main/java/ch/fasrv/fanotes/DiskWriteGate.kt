package ch.fasrv.fanotes

import java.util.concurrent.atomic.AtomicBoolean

/**
 * Counts note writes that run on IO threads, so a caller that must not return before they finish (MainActivity.onStop)
 * can wait for them with a hard time limit.
 */
class DiskWriteGate {
    private val lock = Object()
    private var running = 0

    inner class Ticket internal constructor() {
        private val ended = AtomicBoolean(false)
        /** Safe to call more than once. */
        fun end() {
            if (!ended.compareAndSet(false, true)) return
            synchronized(lock) { running--; lock.notifyAll() }
        }
    }

    fun begin(): Ticket {
        synchronized(lock) { running++ }
        return Ticket()
    }

    /** Blocks until no write runs or [timeoutMs] has passed (never longer); true when idle. */
    fun awaitIdle(timeoutMs: Long): Boolean {
        val deadline = System.nanoTime() + timeoutMs.coerceAtLeast(0) * 1_000_000L
        synchronized(lock) {
            while (running > 0) {
                val left = (deadline - System.nanoTime()) / 1_000_000L
                if (left <= 0) return false
                try { lock.wait(left) } catch (_: InterruptedException) { Thread.currentThread().interrupt(); return running == 0 }
            }
            return true
        }
    }

    companion object {
        /** The longest onStop waits. */
        const val STOP_WAIT_MS = 2_000L
    }
}
