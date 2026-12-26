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
 * [shrunk]: the link went out with fewer than half of them, so its page holds too little to speak for the folder.
 */
data class ShareFolderMemory(val held: List<String> = emptyList(), val lostAt: Long = 0, val lostLeft: Int = 0, val gone: Boolean = false, val shrunk: Boolean = false)

/** [ASK]: the server's page decides. [WAIT]: nothing yet, notes just went away. */
enum class ShareFolderStep { SEND, ASK, WAIT }

/**
 * [memory]: what to remember; after [ShareFolderStep.ASK] only when the page agreed. The rest serves [answered]: [kept] is
 * the memory as it was, with since when notes are missing, and [remembered] the notes (path in the folder) that are a
 * remembered archive at its remembered place. [doubtful]: conflict copies and written-back archives the link does not
 * remember as such; they can have the text of a shared note, so they prove nothing about the folder.
 */
data class ShareFolderVerdict(
    val step: ShareFolderStep,
    val memory: ShareFolderMemory,
    val kept: ShareFolderMemory = memory,
    val remembered: Set<String> = emptySet(),
    val doubtful: Set<String> = emptySet(),
)

fun shareShortHash(text: String): String = java.security.MessageDigest.getInstance("SHA-256")
    .digest(text.toByteArray(Charsets.UTF_8)).take(6).joinToString("") { "%02x".format(it) }

/** The place of the note at [relative] (its path in the folder), as [ShareFolderMemory.held] names it. */
fun sharePlace(relative: String): String = shareShortHash(java.text.Normalizer.normalize(relative, java.text.Normalizer.Form.NFC))

fun shareHeldEntry(relative: String, created: String?): String =
    if (created.isNullOrEmpty()) sharePlace(relative) else "${sharePlace(relative)}.${shareShortHash(created)}"

private val PROSE_ENDINGS = listOf(".fanote", ".md", ".markdown", ".pdf")
private const val HANDWRITING_ENDING = ".famd"

/**
 * A conflict copy of the app, the sync or the importer, by its name (the desktop's `CONFLICT_COPY`). The importer's copies have
 * no time, so any text may follow `Konflikt`; the other words need device and time, or a note of the user is held back.
 */
private val CONFLICT_COPY_ARCHIVE = Regex(""" \((?:Konflikt [^/]*|(?:Conflict|Conflit|Conflitto) [^/]+ \d{4}-\d{2}-\d{2} \d{2}-\d{2}(?: \d{1,13})?)\)\.fanote$""", RegexOption.IGNORE_CASE)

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
 * is in the folder, unless that is not its alone: converted, copied and unpacked notes can share it, and then it counts
 * at its own place only, and so does the only one that would be found. A conflict copy never counts away from where it
 * was remembered. A note in the old format has only its place, edits change everything else. [created] gives the
 * archive's identity; after a line break, what says that the app wrote it back or as a conflict copy (`folderIdentity`).
 * Such an archive is not the remembered one until the memory is renewed; at its own place it is still nothing new. When
 * some are missing,
 * nothing goes out for [SHARE_FOLDER_SETTLES_MS] and they still count for [SHARE_FOLDER_FORGETS_MS]: the memory is not
 * renewed by looking. Nothing remembered: the folder at the path is taken, as a note's own file is.
 */
fun judgeShareFolder(known: ShareFolderMemory, notes: List<String>, created: (String) -> String?, now: Long): ShareFolderVerdict {
    val places = notes.associateBy(::sharePlace)
    val identities = HashMap<String, String>()
    fun identity(path: String) = identities.getOrPut(path) { created(path).orEmpty() }
    fun noteAt(path: String) = identity(path).let { if (it.isEmpty()) "" else shareShortHash(it) }
    // The note's date alone, also for an archive the app wrote back.
    fun madeAt(path: String) = identity(path).substringBefore('\n').let { if (it.isEmpty()) "" else shareShortHash(it) }
    fun copy(path: String) = CONFLICT_COPY_ARCHIVE.containsMatchIn(path)
    fun doubtful(): Set<String> {
        val notes = known.held.mapTo(HashSet()) { it.substringAfter('.', "") }
        val at = known.held.mapTo(HashSet()) { it.substringBefore('.') }
        return places.filter { (place, path) -> copy(path) && place !in at || '\n' in identity(path) && noteAt(path) !in notes }.values.toSet()
    }
    val fresh = ShareFolderMemory(
        places.keys.sorted().take(SHARE_HELD_NOTES).map { place -> noteAt(places.getValue(place)).let { if (it.isEmpty()) place else "$place.$it" } },
    )
    val before = known.held.size
    if (before == 0) {
        return if (!known.gone) ShareFolderVerdict(ShareFolderStep.SEND, fresh, kept = known)
        else ShareFolderVerdict(ShareFolderStep.ASK, fresh, known, doubtful = doubtful())
    }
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
    val alone = HashSet<String>()
    if (missing.isNotEmpty() && (archives + files) * 2 <= before) {
        val once = known.held.map { it.substringAfter('.', "") }.filter { it.isNotEmpty() }.once()
        // A conflict copy is what the app kept of a note that had gone, with that note's date: it is not the note.
        val dates = places.values.map(::madeAt).filter { it.isNotEmpty() }.once()
        alone += places.values.filter { !copy(it) && madeAt(it) in dates }.map(::noteAt).toSet().intersect(once)
        // A single date at another place, and nothing else of the folder: it can be another note's, so the page has to
        // decide.
        val found = missing.count { it in alone }
        if (archives + files > 0 || found > 1) archives += found
    }
    val left = archives + files
    if (left >= before) return ShareFolderVerdict(ShareFolderStep.SEND, fresh)
    val since = if (known.lostAt > 0 && known.lostLeft <= left && known.lostAt <= now) known.lostAt to known.lostLeft else now to left
    val kept = known.copy(lostAt = since.first, lostLeft = since.second)
    if (if (archives > 0) left * 2 < before else left * 2 <= before) {
        // Only where they were: another folder can hold a note of one of these dates under a name of its own.
        fun held(place: String, note: String) = note.isNotEmpty() && "$place.$note" in known.held
        val remembered = places.filter { (place, path) -> held(place, noteAt(path)) || !copy(path) && held(place, madeAt(path)) }.values.toSet()
        return ShareFolderVerdict(ShareFolderStep.ASK, fresh, kept, remembered, doubtful())
    }
    if (now - since.first >= SHARE_FOLDER_FORGETS_MS) return ShareFolderVerdict(ShareFolderStep.SEND, fresh)
    return ShareFolderVerdict(if (now - since.first < SHARE_FOLDER_SETTLES_MS) ShareFolderStep.WAIT else ShareFolderStep.SEND, kept)
}

private fun List<String>.once(): Set<String> = groupingBy { it }.eachCount().filterValues { it == 1 }.keys

/**
 * After [ShareFolderStep.ASK]. [sent]: what would go out, each note with its path in the folder; [page]: the link's page,
 * null when the server cannot show it. The page decides ([pageShowsFolder]). Failing that, the folder still goes out
 * when it holds nothing new: every note is one of [ShareFolderVerdict.remembered], or the page shows exactly it. The
 * memory stays as it is, and the page, which now holds less, decides nothing until the folder is itself again.
 * [ShareFolderStep.ASK] in the answer: nothing goes out.
 */
fun ShareFolderVerdict.answered(sent: List<Pair<String, ShareNote>>, page: List<ShareNote>?, now: Long): ShareFolderVerdict {
    val prints = sent.map { (path, note) -> path to shownPrint(note, placed = true) }
    if (!kept.shrunk && page != null && pageShowsFolder(page, prints.mapNotNullTo(HashSet()) { (path, print) -> print.takeIf { path !in doubtful } })) {
        return copy(step = ShareFolderStep.SEND)
    }
    if (kept.held.isEmpty() || prints.isEmpty()) return this
    val shown = page.orEmpty().mapNotNullTo(HashSet()) { shownPrint(it, placed = true) }
    if (!prints.all { (path, print) -> path in remembered || print != null && print in shown }) return this
    // The sync may be emptying the folder to fill it again.
    if (now - kept.lostAt < SHARE_FOLDER_SETTLES_MS) return copy(step = ShareFolderStep.WAIT, memory = kept)
    return copy(step = ShareFolderStep.SEND, memory = kept.copy(shrunk = true))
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
 * [identity]: what was at a path before (`folderIdentity`). An entry is taken along only when that is the note it
 * remembers: another one at its place says nothing about it. A rename in the folder takes the note's date alone, so
 * that an archive the app wrote back is still that note; deleting it or moving it out empties the memory, and only the
 * very archive that is remembered counts there. Not to be called while the link stands still.
 */
fun ShareFolderMemory.follow(root: String, moved: Map<String, String?>, identity: (String) -> String? = { null }): ShareFolderMemory {
    val prefix = root.trim('/') + "/"
    fun relative(path: String) = path.trim('/').takeIf { it.startsWith(prefix) }?.removePrefix(prefix)
    val places = HashMap<String, Pair<String, String?>>()
    for ((from, to) in moved) places[sharePlace(relative(from) ?: continue)] = from to to?.let(::relative)?.let(::sharePlace)
    val next = held.mapNotNull { entry ->
        val place = entry.substringBefore('.')
        val (from, to) = places[place] ?: return@mapNotNull entry
        val note = entry.substringAfter('.', "")
        if (note.isNotEmpty()) {
            val there = identity(from)
            val renamed = to != null && there?.substringBefore('\n')?.let(::shareShortHash) == note
            if (!renamed && there?.let(::shareShortHash) != note) return@mapNotNull entry
        }
        to?.let { it + entry.substring(place.length) }
    }
    return if (next == held) this else copy(held = next)
}

/**
 * Whether the folder is still the shared one by what stands at the remembered places: [notes] (path in the folder) now,
 * and [converted], a note this device has just replaced by an archive. Only then may that be taken along: an archive
 * counts for more than a loose file does, so another folder's note must not become one of the remembered archives.
 */
fun ShareFolderMemory.standsAtItsPlaces(notes: List<String>, created: (String) -> String?, converted: String): Boolean {
    val places = notes.associateBy(::sharePlace)
    val gone = sharePlace(converted)
    val (archives, loose) = held.partition { '.' in it }
    var present = loose.count { it in places || it == gone }
    if (present * 2 > held.size) return true
    return archives.any { entry ->
        val path = places[entry.substringBefore('.')]
        path != null && created(path)?.let(::shareShortHash) == entry.substringAfter('.') && ++present * 2 >= held.size
    }
}
