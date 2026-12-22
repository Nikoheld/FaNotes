package ch.fasrv.fanotes

import java.io.File

/**
 * Readings of handwritten pages for the search, on this device only (the desktop's `electron/ink-readings.cjs`).
 *
 * A file is named by the ink it was read from ([ch.fasrv.fanotes.recognition.inkReadingKey]: reader version and every
 * point), so it can never answer for ink that changed. It holds transcript lines and nothing about the note; an empty
 * one says that the reader found no text. The folder is a cache in the app's own storage: it may be deleted at any time,
 * is limited in size and is never synced. The search looks a reading up for a note it lists, so a deleted or hidden note
 * has no hits from here.
 */
class InkReadingStore(private val directory: File, private val maxEntries: Int = 20_000, private val maxBytes: Long = 64L * 1024 * 1024) {
    /** Key to size, oldest first; null until the folder was listed. */
    private var known: LinkedHashMap<String, Long>? = null

    private fun list(): LinkedHashMap<String, Long> = known ?: LinkedHashMap<String, Long>().also { map ->
        directory.listFiles().orEmpty().filter { it.isFile && KEY.matches(it.name) }.sortedBy { it.lastModified() }.forEach { map[it.name] = it.length() }
        known = map
    }

    val isEmpty: Boolean @Synchronized get() = list().isEmpty()

    /** Little room left: pages nobody opened are not read any more, they would only push each other out. */
    val full: Boolean @Synchronized get() = list().let { it.size >= maxEntries * 0.95 || it.values.sum() >= maxBytes * 0.95 }

    @Synchronized
    fun has(key: String): Boolean = list().containsKey(key)

    @Synchronized
    fun read(key: String): String? {
        if (!has(key)) return null
        return runCatching { File(directory, key).readText() }.getOrElse {
            list().remove(key)
            null
        }
    }

    /** False when it could not be written (a full disk): the reading is lost, nothing else, and the page is read again later. */
    @Synchronized
    fun save(key: String, transcript: String): Boolean {
        require(KEY.matches(key))
        val map = list()
        val temporary = File(directory, "$key.tmp")
        val saved = runCatching {
            directory.mkdirs()
            temporary.writeText(transcript.take(MAX_CHARS))
            check(temporary.renameTo(File(directory, key)))
            map.remove(key)
            map[key] = File(directory, key).length()
        }.isSuccess
        if (!saved) temporary.delete()
        var bytes = map.values.sum()
        while (map.size > 1 && (map.size > maxEntries || bytes > maxBytes)) {
            val oldest = map.keys.first()
            bytes -= map.remove(oldest) ?: 0L
            File(directory, oldest).delete()
        }
        return saved
    }

    /** Drops every reading but [used]: each pause while writing left one of a page as it was then. */
    @Synchronized
    fun keepOnly(used: Set<String>) {
        list().keys.filter { it !in used }.forEach {
            list().remove(it)
            File(directory, it).delete()
        }
    }

    private companion object {
        val KEY = Regex("[0-9a-f]{64}")
        const val MAX_CHARS = 500_000
    }
}
