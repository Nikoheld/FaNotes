package ch.fasrv.fanotes.vault

/**
 * The histories of the notes in a renamed or moved folder. Each lies in a folder named after its note's path, so each has
 * to be renamed too. On shared storage, where every lookup lists the folder of all histories, that takes a while: [moved]
 * only notes it down, [finish] does it, and [settle] brings the history of one note before it is read or added to. So a
 * save in between never starts a second history at the new path, and a new note at the old path never gets the old one.
 *
 * What is noted lives in memory: when the app is killed before the end, the remaining histories stay whole under the
 * names they had. A history already at the new path is never replaced.
 */
class HistoryMoves(private val io: VaultIo) {
    /** [done]: the notes (below the folder, with the leading slash) whose history was moved or had none. */
    private class Pending(val from: String, var to: String, val left: (String) -> Unit, val done: MutableSet<String> = HashSet())

    private val lock = Any()
    private val working = Any()
    private val pending = ArrayList<Pending>()
    private var changes = 0L
    @Volatile private var open = false
    @Volatile private var finished = 0L

    /** Null while histories are still on their way, else a number that changes with every folder: what was read under one number belongs together. */
    val settled: Long? get() = if (open) null else finished

    /** The folder [from] is now [to]. [left] gets every history folder that has really left its place, when it has; it must not wait. */
    fun moved(from: String, to: String, left: (String) -> Unit = {}) = synchronized(lock) {
        val source = clean(from)
        val target = clean(to)
        if (source == target) return@synchronized
        var index = 0
        while (index < pending.size) {
            val earlier = pending[index]
            val rest = below(earlier.to, source)
            val part = below(source, earlier.to)
            when {
                // The folder moves on, or one around it does.
                rest != null -> earlier.to = target + rest
                // A folder inside it moves out: the histories of its notes go straight to the new place.
                part != null -> {
                    val done = earlier.done.filter { it.startsWith("$part/") }.mapTo(HashSet()) { it.removePrefix(part) }
                    pending.add(index, Pending(earlier.from + part, target, earlier.left, done))
                    index += 1
                }
            }
            index += 1
        }
        pending += Pending(source, target, left)
        pending.removeAll { it.from == it.to }
        changes += 1
        open = true
    }

    /** Brings the history of the note at [path] to its place. Costs nothing when no folder is on its way. */
    fun settle(path: String) {
        if (open) synchronized(lock) { settle(clean(path), pending.size) }
    }

    /** True when a folder that is not done yet lies at, in or around [path]. */
    fun touches(path: String): Boolean = open && synchronized(lock) {
        val asked = clean(path)
        pending.any { below(it.to, asked) != null || below(asked, it.to) != null }
    }

    /** Moves what is still to be moved. A folder that cannot be read now stays noted, for the next call. */
    fun finish() = synchronized(working) {
        while (true) {
            var folder: Pending? = null
            var version = 0L
            var from = ""
            var to = ""
            synchronized(lock) {
                folder = pending.firstOrNull()?.also { from = it.from; to = it.to }
                version = changes
                if (folder == null && open) { finished += 1; open = false }
            }
            val current = folder ?: return@synchronized
            // The names tell which notes have a history: no list of versions is read to find out.
            val notes = try {
                val names = io.list(HISTORY_ROOT).filter { it.directory }.mapTo(HashSet()) { it.path.trim('/').substringAfterLast('/') }
                if (names.isEmpty()) emptyList() else historyPathsIn(to).filter { historyDirectory(from + it).substringAfterLast('/') in names }
            } catch (_: Exception) {
                return@synchronized
            }
            // Every note under the lock on its own, so that a save waits for one at most. Another rename meanwhile: look again.
            val whole = notes.all { note ->
                synchronized(lock) { (changes == version).also { if (it) settle(to + note, 1) } }
            }
            if (whole) synchronized(lock) { if (changes == version) pending.remove(current) }
        }
    }

    /** Below the folder [to], every path a note in it can keep its history under: a converted note has it under its earlier name. */
    private fun historyPathsIn(to: String): List<String> {
        val found = LinkedHashSet<String>()
        fun walk(entries: List<VaultEntry>) {
            for (entry in entries) {
                if (entry.directory) { walk(io.list(entry)); continue }
                val path = below(clean(entry.path), to) ?: continue
                found += path
                val ending = extensionOf(path)
                if (ending !in NOTE_ENDINGS) continue
                for (other in NOTE_ENDINGS) found += path.dropLast(ending.length) + other
            }
        }
        walk(io.list(to))
        return found.toList()
    }

    /** The first [count] folders only: the place a history goes to is cleared by the folders that were moved before. */
    private fun settle(path: String, count: Int) {
        for (index in 0 until count) {
            val folder = pending[index]
            for (note in listOfNotNull(below(path, folder.from), below(path, folder.to))) {
                if (note.isEmpty() || !folder.done.add(note)) continue
                settle(folder.to + note, index)
                relocateNoteHistory(io, folder.from + note, folder.to + note)?.let(folder.left)
            }
        }
    }

    private fun clean(path: String) = path.replace('\\', '/').trim('/')

    /** What of [path] comes after [folder] ("" for the folder itself), or null when it is not in it. */
    private fun below(path: String, folder: String): String? = path.removePrefix(folder).takeIf { path.startsWith(folder) && (it.isEmpty() || it[0] == '/') }

    private companion object {
        val NOTE_ENDINGS = listOf(".md", ".markdown", ".famd", ".pdf", ch.fasrv.fanotes.fanote.FANOTE_EXTENSION)
    }
}
