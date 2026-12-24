package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.companionPath

/** The entry a list showed is gone, and nothing says for sure where it went: nothing was changed. */
class ShownEntryGone : IllegalStateException(SHOWN_ENTRY_GONE)

const val SHOWN_ENTRY_GONE = "Der Eintrag ist nicht mehr so da, wie er angezeigt wurde. Die Liste ist neu geladen, bitte versuche es noch einmal."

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

    /**
     * [paths]: the files of a note, or a folder with everything in it; null: every note there is. Take it off the main
     * thread, release it always.
     */
    inner class Hold internal constructor(private val paths: Set<String>?) {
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

        internal fun covers(path: String) = paths == null || path in paths || paths.any { path.startsWith("$it/") }
    }

    fun hold(paths: Set<String>) = Hold(paths)

    /** Old file -> the archive this process made from it, and that archive's identity. */
    private val made = HashMap<String, Pair<String, String>>()

    /** The conversion made [archive] from [file], which is gone now. */
    internal fun replaced(file: String, archive: String, identity: String) = synchronized(lock) {
        made[file] = archive to identity
        Unit
    }

    /**
     * LOOKUP FOR CHANGING (delete, rename, move, duplicate): where the entry [shown] of a list is now. The entry itself
     * while it is there; else the archive that was made from it since this app started, as long as it is still that one.
     * An archive that only has the name or stands in the alias list (see [convertedPathOf]) can be another note and
     * never counts: null, and nothing may be changed. Ask with a taken [Hold].
     */
    fun placeOf(io: VaultIo, shown: String): String? {
        val clean = shown.trim('/')
        if (clean.isEmpty()) return null
        if (io.exists(clean)) return shown
        val (archive, identity) = synchronized(lock) { made[clean] } ?: return null
        return archive.takeIf { io.exists(it) && archiveIdentity(io, it) == identity }
    }

    fun <T> holding(path: String, action: () -> T): T =
        with(hold(setOf(path, companionPath(path, ".md"), companionPath(path, ".famd"))), action)

    /** For a change whose files are not known beforehand (a restore may give the note a new name): no note is replaced. */
    fun <T> holdingAll(action: () -> T): T = with(Hold(null), action)

    private fun <T> with(hold: Hold, action: () -> T): T {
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
