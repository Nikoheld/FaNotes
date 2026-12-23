package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.companionPath

/**
 * One lock between whoever opens, moves or changes a note and the `.fanote` conversion (or its undo) that replaces the
 * note's files. The conversion asks "is it open?" and takes the note in one step ([convert]); whoever wants the note
 * [Hold.take]s it before the first file is read. So a note is never read while its files go, and never converted
 * between the read and the moment the editor shows it.
 *
 * Only the last part of a conversion holds the note (its archive is put in place, checked, and the old files go): a
 * [Hold.take] waits that long, then the note is found under its new name.
 */
class NoteGate {
    private val lock = Object()
    private val holds = HashSet<Hold>()
    private var converting: Set<String> = emptySet()

    /** [paths]: the files of a note, or a folder with everything in it. Take it off the main thread, release it always. */
    inner class Hold internal constructor(private val paths: Set<String>) {
        /** Waits while one of the notes is just being replaced; from then on none is, until [release]. */
        fun take() = synchronized(lock) {
            while (converting.any(::covers)) lock.wait()
            holds.add(this)
            Unit
        }

        /** Safe without a [take] and more than once. */
        fun release() = synchronized(lock) {
            holds.remove(this)
            Unit
        }

        internal fun covers(path: String) = path in paths || paths.any { path.startsWith("$it/") }
    }

    fun hold(paths: Set<String>) = Hold(paths)

    fun <T> holding(path: String, action: () -> T): T {
        val hold = hold(setOf(path, companionPath(path, ".md"), companionPath(path, ".famd")))
        try {
            hold.take()
            return action()
        } finally {
            hold.release()
        }
    }

    /** Takes the note with the files [paths] for the conversion, unless somebody holds it or it is [inUse]. */
    internal fun convert(paths: Set<String>, inUse: (String) -> Boolean): Boolean = synchronized(lock) {
        if (holds.any { hold -> paths.any(hold::covers) } || paths.any(inUse)) return false
        converting = paths
        true
    }

    internal fun converted() = synchronized(lock) {
        converting = emptySet()
        lock.notifyAll()
    }
}
