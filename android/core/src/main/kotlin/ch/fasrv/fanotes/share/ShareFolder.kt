package ch.fasrv.fanotes.share

/*
 * A shared folder is known by the notes in it, not by its path: a renamed folder leaves its name free for another one.
 * The desktop's rule (`judgeFolder` in shareSource.ts, `lookIntoFolder` in share-source.cjs), kept on this device only.
 * One entry per note, `<place>` for a note in the old format and `<place>.<note>` for an archive: short hashes of the
 * path in the folder and of `created`, which stays for life. No names.
 */

/** At most this many notes are remembered, those with the smallest place: more than half of them is more than half. */
const val SHARE_HELD_NOTES = 64

/** Notes went away: as long as this it can still be the sync, which empties a folder note by note before it fills it. */
const val SHARE_FOLDER_SETTLES_MS = 50_000L

/** Until then the ones that went away still count, so that nothing takes a folder over step by step. */
const val SHARE_FOLDER_FORGETS_MS = 60 * 60_000L

/**
 * What a folder link remembers. [held] empty: nothing. [lostAt]: since when some are missing (0: none), [lostLeft]: how
 * many were there then. [gone]: nothing was remembered and the folder was not there, so the next one must be proven.
 */
data class ShareFolderMemory(val held: List<String> = emptyList(), val lostAt: Long = 0, val lostLeft: Int = 0, val gone: Boolean = false)

/** [ASK]: the server's page decides. [WAIT]: nothing yet, notes just went away. */
enum class ShareFolderStep { SEND, ASK, WAIT }

/** [memory]: what to remember; after [ShareFolderStep.ASK] only when the page agreed. */
data class ShareFolderVerdict(val step: ShareFolderStep, val memory: ShareFolderMemory)

fun shareShortHash(text: String): String = java.security.MessageDigest.getInstance("SHA-256")
    .digest(text.toByteArray(Charsets.UTF_8)).take(6).joinToString("") { "%02x".format(it) }

/** The place of the note at [relative] (its path in the folder), as [ShareFolderMemory.held] names it. */
fun sharePlace(relative: String): String = shareShortHash(java.text.Normalizer.normalize(relative, java.text.Normalizer.Form.NFC))

fun shareHeldEntry(relative: String, created: String?): String =
    if (created.isNullOrEmpty()) sharePlace(relative) else "${sharePlace(relative)}.${shareShortHash(created)}"

private val PROSE_ENDINGS = listOf(".fanote", ".md", ".markdown", ".pdf")
private const val HANDWRITING_ENDING = ".famd"

/**
 * The notes of a folder by their path in it. [entries]: everything below it, path in the folder to whether it is a
 * directory. Nothing hidden; a `.story` folder is one note; handwriting beside its note is no note of its own.
 */
fun shareFolderNotes(entries: List<Pair<String, Boolean>>): List<String> {
    val files = entries.filter { !it.second }.mapTo(HashSet()) { it.first.lowercase() }
    val notes = LinkedHashSet<String>()
    for ((path, directory) in entries) {
        val parts = path.split('/')
        if (parts.any { it.startsWith(".") }) continue
        val story = parts.indexOfFirst { it.endsWith(".story", ignoreCase = true) }
        if (story >= 0 && (story < parts.lastIndex || directory)) {
            notes.add(parts.take(story + 1).joinToString("/"))
            continue
        }
        if (directory) continue
        val lower = path.lowercase()
        if (lower.endsWith(HANDWRITING_ENDING)) {
            if (PROSE_ENDINGS.any { lower.removeSuffix(HANDWRITING_ENDING) + it in files }) continue
        } else if (PROSE_ENDINGS.none(lower::endsWith)) {
            continue
        }
        notes.add(path)
    }
    return notes.toList()
}

/**
 * Whether the folder that holds [notes] is the one [known] remembers. It is while more than half of the remembered
 * notes are there, or half when an archive is among them. An archive counts by its identity ([created]), wherever it
 * is in the folder; a note in the old format has only its place, edits change everything else. When some are missing,
 * nothing goes out for [SHARE_FOLDER_SETTLES_MS] and they still count for [SHARE_FOLDER_FORGETS_MS]: the memory is not
 * renewed by looking. Nothing remembered: the folder at the path is taken, as a note's own file is.
 */
fun judgeShareFolder(known: ShareFolderMemory, notes: List<String>, created: (String) -> String?, now: Long): ShareFolderVerdict {
    val places = notes.associateBy(::sharePlace)
    val identities = HashMap<String, String>()
    fun noteAt(path: String) = identities.getOrPut(path) { created(path)?.takeIf { it.isNotEmpty() }?.let(::shareShortHash).orEmpty() }
    val fresh = ShareFolderMemory(
        places.keys.sorted().take(SHARE_HELD_NOTES).map { place -> noteAt(places.getValue(place)).let { if (it.isEmpty()) place else "$place.$it" } },
    )
    val before = known.held.size
    if (before == 0) return ShareFolderVerdict(if (known.gone) ShareFolderStep.ASK else ShareFolderStep.SEND, fresh)
    var archives = 0
    var files = 0
    val missing = ArrayList<String>()
    for (entry in known.held) {
        val note = entry.substringAfter('.', "")
        val path = places[entry.substringBefore('.')]
        when {
            note.isEmpty() && path != null -> files++
            note.isNotEmpty() && path != null && noteAt(path) == note -> archives++
            else -> missing.add(note)
        }
    }
    // Only when that is too little: the other archives of the folder are opened, to find the ones that moved in it.
    if (missing.isNotEmpty() && (archives + files) * 2 <= before) {
        val present = places.values.mapTo(HashSet()) { noteAt(it) }
        archives += missing.count { it.isNotEmpty() && it in present }
    }
    val left = archives + files
    if (left >= before) return ShareFolderVerdict(ShareFolderStep.SEND, fresh)
    if (if (archives > 0) left * 2 < before else left * 2 <= before) return ShareFolderVerdict(ShareFolderStep.ASK, fresh)
    val since = if (known.lostAt > 0 && known.lostLeft <= left && known.lostAt <= now) known.lostAt to known.lostLeft else now to left
    if (now - since.first >= SHARE_FOLDER_FORGETS_MS) return ShareFolderVerdict(ShareFolderStep.SEND, fresh)
    val step = if (now - since.first < SHARE_FOLDER_SETTLES_MS) ShareFolderStep.WAIT else ShareFolderStep.SEND
    return ShareFolderVerdict(step, ShareFolderMemory(known.held, since.first, since.second))
}

/** [follow] for a note below [root] this device converted: it is known by the identity of its archive from then on. */
fun ShareFolderMemory.converted(root: String, from: String, to: String, created: String): ShareFolderMemory {
    val prefix = root.trim('/') + "/"
    val place = sharePlace(from.trim('/').removePrefix(prefix))
    val next = held.map { if (it == place) shareHeldEntry(to.trim('/').removePrefix(prefix), created) else it }
    return if (next == held) this else copy(held = next)
}

/**
 * What a folder link remembers after this device itself renamed, moved, deleted or converted notes below [root], so
 * that this is not taken for another folder. [moved]: path of the note before, to its path after or null when it left.
 */
fun ShareFolderMemory.follow(root: String, moved: Map<String, String?>): ShareFolderMemory {
    val prefix = root.trim('/') + "/"
    fun relative(path: String) = path.trim('/').takeIf { it.startsWith(prefix) }?.removePrefix(prefix)
    val places = HashMap<String, String?>()
    for ((from, to) in moved) places[sharePlace(relative(from) ?: continue)] = to?.let(::relative)?.let(::sharePlace)
    val next = held.mapNotNull { entry ->
        val place = entry.substringBefore('.')
        if (place !in places) return@mapNotNull entry
        places[place]?.let { it + entry.substring(place.length) }
    }
    return if (next == held) this else copy(held = next)
}
