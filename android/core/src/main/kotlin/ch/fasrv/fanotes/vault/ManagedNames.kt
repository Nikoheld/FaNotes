package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.fanote.FanoteArchive
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.sync.ManagedKind
import java.text.Normalizer

/*
 * `Hausaufgaben.fanote` and `Kalender.fanote` in the main folder belong to the task list and the calendar; the same names
 * in other folders are ordinary notes (fanotes/docs/MANAGED_NOTES_MERGE.md, "The two names", the desktop has the same
 * rule). A PDF or a page of that name is stored under the label of its kind, `Kalender (PDF).fanote`.
 */

const val TASKS_NAME_TAKEN = "Eine andere Notiz heißt „Hausaufgaben“. Benenne sie um, dann lässt sich der Eintrag speichern."
const val CALENDAR_NAME_TAKEN = "Eine andere Notiz heißt „Kalender“. Benenne sie um, dann lässt sich der Eintrag speichern."

/** Another note has the name of the list and could not be moved aside: nothing was saved. */
class ManagedNameTakenException(legacyPath: String) :
    IllegalStateException(if (legacyPath == ManagedKind.CALENDAR.path) CALENDAR_NAME_TAKEN else TASKS_NAME_TAKEN)

private fun fold(name: String) = Normalizer.normalize(name, Normalizer.Form.NFC).lowercase()

private fun stemPath(path: String): String = path.trim('/').let { it.removeSuffix(extensionOf(it).let { end -> it.takeLast(end.length) }) }

/** The list whose name a note at [path] has, whatever its ending. */
private fun listNamed(path: String): ManagedKind? = fold(stemPath(path)).let { stem -> ManagedKind.entries.firstOrNull { fold(stemPath(it.path)) == stem } }

/** True when the archive of a note at [path] would have the name of a list's archive. */
fun takesManagedPlace(path: String): Boolean = listNamed(path) != null

/**
 * The list is a text note that was a `.md` file. A `.markdown` note is one only when it holds the list already: earlier
 * versions of the apps wrote it there.
 */
private fun holdsList(archive: FanoteArchive, list: ManagedKind): Boolean {
    if (archive.kind != FanoteKind.MARKDOWN) return false
    if ((archive.manifest.legacyExtension ?: ".md").equals(".md", ignoreCase = true)) return true
    return archive.has(ENTRY_NOTE_MD) && archive.read(ENTRY_NOTE_MD).decodeToString().contains(list.marker)
}

/** [archive] would stand at [path] in a list's place without being one. */
internal fun wrongAtManagedPlace(path: String, archive: FanoteArchive): Boolean = listNamed(path)?.let { !holdsList(archive, it) } == true

/** `Kalender.fanote` as `Kalender (PDF).fanote`, `Kalender (PDF 2).fanote`, ...; [kind] null (a newer format): `Kalender 2.fanote`. */
internal fun labelledArchive(path: String, kind: FanoteKind?, taken: (String) -> Boolean): String {
    val label = when (kind) {
        FanoteKind.PDF -> "PDF"
        FanoteKind.FAMD -> "Handschrift"
        FanoteKind.STORY -> "Schreibprojekt"
        FanoteKind.MARKDOWN -> "Markdown"
        null -> null
    }
    val stem = stemPath(path)
    return generateSequence(1) { it + 1 }
        .map { number -> if (label == null) "$stem ${number + 1}" else "$stem ($label${if (number == 1) "" else " $number"})" }
        .map { it + FANOTE_EXTENSION }.first { !taken(it) }
}

/** The archive of the list [legacyPath] when it is the list; null when there is none or it is another note. Throws when nobody can tell. */
internal fun listArchive(io: VaultIo, legacyPath: String): Pair<ByteArray, FanoteArchive>? {
    val twin = fanoteTwinOf(legacyPath)
    if (!io.exists(twin)) return null
    val bytes = io.read(twin) ?: throw IllegalStateException("$twin could not be read")
    val archive = openFanote(bytes)
    if (archive.readOnly || archive.kind == null) throw IllegalStateException(FANOTE_NEEDS_UPDATE_MESSAGE)
    if (wrongAtManagedPlace(twin, archive)) return null
    if (!archive.has(ENTRY_NOTE_MD)) throw IllegalStateException("$twin holds no text")
    return bytes to archive
}

/**
 * The note that has to be renamed before the list [legacyPath] can be saved, and its new name without an ending; null when
 * the place is free or holds the list. Reads only. Throws when the archive there is damaged or of a newer version: it is
 * not known to be another note, so nothing may be moved or written.
 */
fun noteInPlaceOfList(io: VaultIo, legacyPath: String): Pair<String, String>? {
    val twin = fanoteTwinOf(legacyPath)
    val names = io.list("").filter { !it.directory }.map { it.path.trim('/') }
    val stems = names.mapTo(HashSet()) { fold(stemPath(it)) }
    fun named(kind: FanoteKind) = stemPath(labelledArchive(twin, kind) { fold(stemPath(it)) in stems })
    // Where the storage does not tell upper from lower case, the file can be spelled otherwise.
    fun spelled(path: String) = if (path in names) path else names.firstOrNull { it.equals(path, ignoreCase = true) } ?: path
    if (io.exists(twin)) {
        if (listArchive(io, legacyPath) != null) return null
        val kind = openFanote(io.read(twin) ?: throw IllegalStateException("$twin could not be read")).kind!!
        return spelled(twin) to named(kind)
    }
    if (io.exists(legacyPath)) return null
    // A loose PDF or page: its handwriting file would belong to the new list too.
    val stem = stemPath(legacyPath)
    for ((ending, kind) in listOf(".pdf" to FanoteKind.PDF, ".markdown" to FanoteKind.MARKDOWN, ".famd" to FanoteKind.FAMD)) {
        if (io.exists(stem + ending)) return spelled(stem + ending) to named(kind)
    }
    return null
}

/**
 * Call before the list [legacyPath] is saved: another note in its place is renamed with [move] (path, new name), the
 * app's ordinary rename. Throws [ManagedNameTakenException] when that does not work; then nothing may be saved.
 */
inline fun clearListName(io: VaultIo, legacyPath: String, move: (path: String, name: String) -> Unit) =
    clearListName(legacyPath, { noteInPlaceOfList(io, legacyPath) }, move)

/** The same with the caller's own [look] ([noteInPlaceOfList]), for a caller that has to read the vault on another thread. */
inline fun clearListName(legacyPath: String, look: () -> Pair<String, String>?, move: (path: String, name: String) -> Unit) {
    repeat(4) {
        val (path, name) = look() ?: return
        try {
            move(path, name)
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            throw ManagedNameTakenException(legacyPath)
        }
    }
    if (look() != null) throw ManagedNameTakenException(legacyPath)
}
