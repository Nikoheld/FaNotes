package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.formatNoteDate
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.time.LocalDate
import java.time.LocalTime

/** Local trash. Sync skips the whole directory, the same way it skips history. */
const val TRASH_ROOT = ".fanotes/trash"
const val TRASH_INDEX = ".fanotes/trash/index.json"
const val TRASH_NOTICE = "In den Papierkorb verschoben."
const val TRASH_EMPTY_NOTICE = "Papierkorb geleert."
const val TRASH_PURGED_NOTICE = "Endgültig gelöscht."
const val DUPLICATE_NOTICE = "Notiz dupliziert."
const val PDF_DUPLICATE_REFUSED = "Eine PDF-Notiz bleibt die Datei selbst."
const val STAMP_NEEDS_MARKDOWN = "Öffne eine Markdown-Notiz, um das Datum einzufügen."
const val STAMP_NEEDS_KEYBOARD = "Wechsle zur Tastatur, um das Datum in den Text zu setzen."
const val STAMP_FAILED = "Das Datum konnte nicht eingefügt werden."
const val WIKI_LINK_COPIED = "Wiki-Link kopiert."
const val STAMP_NOTICE = "Datum eingefügt."
const val TRASH_UNDO = "Rückgängig"

private val TRASH_ID = Regex("""^[a-zA-Z0-9_-]{1,80}$""")

data class TrashItem(
    val id: String,
    val path: String,
    val folder: Boolean,
    val deletedAt: String,
    val name: String,
)

fun trashBundle(id: String): String {
    if (!TRASH_ID.matches(id)) throw IllegalArgumentException("Ungültiger Papierkorb-Eintrag.")
    return "$TRASH_ROOT/$id"
}

fun trashRestoredNotice(name: String) = "„$name“ wiederhergestellt."

fun trashPurgeMessage(name: String) =
    "„$name“ endgültig löschen? Das kann nicht rückgängig gemacht werden."

/** [hidden]: entries that are deleted too, though the list cannot show them. */
fun trashEmptyMessage(count: Int, hidden: Int = 0, ui: (String) -> String = { it }): String {
    val question = when {
        count <= 0 -> return ui("Der Papierkorb ist leer.")
        count == 1 -> ui("1 Eintrag endgültig löschen?")
        else -> ch.fasrv.fanotes.desk.chromeFormat("{1} Einträge endgültig löschen?", count.toString(), translate = ui)
    }
    return if (hidden <= 0) question else question + " " + ui("Einträge, die gerade nicht angezeigt werden können, werden dabei auch gelöscht.")
}

/**
 * The name a duplicate should ask for. A second copy of "Mechanik Kopie" still
 * asks for "Mechanik Kopie"; the vault adds the number. An older German or
 * English suffix is peeled off too. Matches `duplicatePreferredStem` in `noteQoL.ts`.
 */
fun duplicatePreferredStem(fileName: String, copyWord: String = "Kopie"): String {
    val suffix = copyWord.trim().ifBlank { "Kopie" }
    val words = listOf(suffix, "Kopie", "Copy").distinct()
    var base = withoutNoteEnding(fileName).trim()
    var changed = true
    while (changed && base.isNotEmpty()) {
        changed = false
        for (word in words) {
            val next = base.replace(Regex(""" ${Regex.escape(word)}(?: \d+)?$"""), "").trim()
            if (next.isNotEmpty() && next != base) {
                base = next
                changed = true
            }
        }
    }
    return "${base.ifBlank { "Notiz" }} $suffix"
}

/** `[[Title]]` for the note. Brackets and pipes in the title would break the link. */
fun wikiLinkForNote(relativePath: String): String {
    val title = titleOf(relativePath).replace(Regex("""[\[\]|]"""), " ").replace(Regex("""\s+"""), " ").trim()
    return "[[${title.ifBlank { "Notiz" }}]]"
}

/** A stamp typed against a word gets one separating space. A line start stays flush. */
fun stampToInsert(textBeforeCursor: String, stamp: String): String {
    if (stamp.isEmpty()) return ""
    if (textBeforeCursor.isEmpty() || textBeforeCursor.last().isWhitespace()) return stamp
    return " $stamp"
}

/** Newest existing visits first, each path once. The open note can be left out. */
fun recentNotePaths(
    history: List<String>,
    exists: (String) -> Boolean,
    limit: Int = 5,
    skip: String? = null,
): List<String> {
    val seen = linkedSetOf<String>()
    val result = mutableListOf<String>()
    for (index in history.lastIndex downTo 0) {
        if (result.size >= limit) break
        val path = history[index]
        if (path.isEmpty() || path == skip || path in seen || !exists(path)) continue
        seen += path
        result += path
    }
    return result
}

/** One click folds every open folder, or opens every folder when all are shut. */
fun nextExpandedFolders(current: Set<String>, folders: List<String>): Set<String> {
    val anyOpen = folders.any { it in current }
    return if (anyOpen) emptySet() else folders.toSet()
}

/**
 * Where a trashed entry returns. The original path wins when it is free.
 * Otherwise the desktop move rule applies: `Name 2`, then `Name 3`.
 */
fun restoredVaultPath(original: String, folder: Boolean, occupied: (String) -> Boolean): String {
    val normalized = original.replace('\\', '/').trim('/')
    if (normalized.isEmpty()) throw IllegalArgumentException("Der Eintrag wurde nicht gefunden.")
    fun free(candidate: String): Boolean {
        if (occupied(candidate)) return false
        if (folder) return true
        val stem = restoredStem(candidate)
        return listOf(".md", ".famd", ".pdf").none { extension ->
            val companion = stem + extension
            companion != candidate && occupied(companion)
        }
    }
    if (free(normalized)) return normalized
    val parent = normalized.substringBeforeLast('/', "")
    val name = normalized.substringAfterLast('/')
    val extension = if (folder) "" else extensionOf(name)
    val base = if (extension.isEmpty()) name else name.removeSuffix(extension)
    fun join(leaf: String) = if (parent.isEmpty()) leaf else "$parent/$leaf"
    for (index in 2..10_000) {
        val candidate = join("$base $index$extension")
        if (free(candidate)) return candidate
    }
    throw IllegalArgumentException("Es konnte kein eindeutiger Name erzeugt werden.")
}

private fun restoredStem(path: String): String {
    val name = path.substringAfterLast('/')
    val extension = listOf(".markdown", ".famd", ".pdf", ".md").firstOrNull { name.endsWith(it, ignoreCase = true) }
        ?: return path
    return path.dropLast(extension.length)
}

fun readTrashIndex(io: VaultIo): List<TrashItem> {
    val raw = io.read(TRASH_INDEX)?.decodeToString() ?: return emptyList()
    val root = runCatching { parseJson(raw) as? JsonValue.Obj }.getOrNull() ?: return emptyList()
    val items = root.array("items") ?: return emptyList()
    return items.items.mapNotNull { value ->
        val obj = value as? JsonValue.Obj ?: return@mapNotNull null
        val id = obj.string("id") ?: return@mapNotNull null
        val path = obj.string("path")?.replace('\\', '/')?.trim('/') ?: return@mapNotNull null
        if (!TRASH_ID.matches(id) || path.isEmpty()) return@mapNotNull null
        TrashItem(
            id = id,
            path = path,
            folder = obj.bool("folder") == true,
            deletedAt = obj.string("deletedAt").orEmpty(),
            name = obj.string("name").orEmpty().ifBlank { titleOf(path) },
        )
    }
}

/** Where an index that could not be read is kept before a new one replaces it. */
const val TRASH_INDEX_UNREADABLE = ".fanotes/trash/index.unreadable.json"

/**
 * A damaged `index.json` reads as an empty trash. Writing the next index over it would orphan every bundle it listed
 * for good, so the damaged text is kept beside the new index first (sync skips the whole trash directory).
 */
private fun keepUnreadableTrashIndex(io: VaultIo) {
    val raw = io.read(TRASH_INDEX) ?: return
    val readable = runCatching { (parseJson(raw.decodeToString()) as? JsonValue.Obj)?.array("items") != null }.getOrDefault(false)
    if (!readable && raw.isNotEmpty() && io.read(TRASH_INDEX_UNREADABLE) == null) io.write(TRASH_INDEX_UNREADABLE, raw)
}

fun writeTrashIndex(io: VaultIo, items: List<TrashItem>) {
    keepUnreadableTrashIndex(io)
    if (items.isEmpty()) {
        if (io.exists(TRASH_INDEX)) io.delete(TRASH_INDEX)
        return
    }
    val arr = JsonValue.Arr()
    for (item in items) {
        arr.items += JsonValue.Obj().apply {
            put("id", jsonString(item.id))
            put("path", jsonString(item.path))
            put("folder", jsonBool(item.folder))
            put("deletedAt", jsonString(item.deletedAt))
            put("name", jsonString(item.name))
        }
    }
    val root = JsonValue.Obj().apply { put("items", arr) }
    io.write(TRASH_INDEX, root.stringify().encodeToByteArray())
}

/**
 * Moves one file into the trash as its own entry, also a FaNotes data file under `.fanotes/` (the sync puts a merged
 * conflict copy there). Restoring it puts the file back at its path, or beside it when that name is taken.
 */
fun trashVaultFile(io: VaultIo, path: String, id: String, now: String): TrashItem {
    val normalized = normalize(path)
    if (normalized == TRASH_ROOT || normalized.startsWith("$TRASH_ROOT/")) throw IllegalArgumentException("Dieser Eintrag ist schon im Papierkorb.")
    if (!io.exists(normalized)) throw IllegalArgumentException("Der Eintrag wurde nicht gefunden.")
    val bundle = trashBundle(id)
    if (io.exists(bundle)) throw IllegalArgumentException("Der Papierkorb-Eintrag existiert schon.")
    val parent = normalized.substringBeforeLast('/', "")
    val item = TrashItem(id, normalized, false, now, titleOf(normalized))
    io.mkdir(bundle)
    try {
        writeTrashMeta(io, item, TrashProof(files = setOf(normalized)))
    } catch (failure: Throwable) {
        runCatching { io.delete(bundle) }
        throw failure
    }
    io.mkdir(if (parent.isEmpty()) bundle else "$bundle/$parent")
    io.move(normalized, "$bundle/$normalized")
    addToTrashIndex(io, item)
    return item
}

/** Written into a bundle before anything moves in, so a bundle can always be listed again, whatever happened to the index. */
const val TRASH_META = ".trash-item.json"

fun writeTrashMeta(io: VaultIo, item: TrashItem, proof: TrashProof = TrashProof()) {
    val obj = JsonValue.Obj().apply {
        if (proof.ink.isNotEmpty()) put("ink", JsonValue.Arr(proof.ink.map { jsonString(it) as JsonValue }.toMutableList()))
        proof.files?.let { files -> put("files", JsonValue.Arr(files.map { jsonString(it) as JsonValue }.toMutableList())) }
        if (proof.side.isNotEmpty()) put("side", JsonValue.Obj().also { side -> proof.side.forEach { (file, hash) -> side.put(file, jsonString(hash)) } })
        put("id", jsonString(item.id))
        put("path", jsonString(item.path))
        put("folder", jsonBool(item.folder))
        put("deletedAt", jsonString(item.deletedAt))
        put("name", jsonString(item.name))
    }
    io.write("${trashBundle(item.id)}/$TRASH_META", obj.stringify().encodeToByteArray())
}

/**
 * What was true of the entry when it was trashed: its ink ids, the bytes of its side pages (vault path to hash), and the
 * vault paths of all its files (null: not known), by which a restore can tell that it has seen every one.
 */
data class TrashProof(val ink: Set<String> = emptySet(), val side: Map<String, String> = emptyMap(), val files: Set<String>? = null)

internal fun readTrashProof(io: VaultIo, id: String): TrashProof {
    val raw = runCatching { io.read("${trashBundle(id)}/$TRASH_META")?.decodeToString() }.getOrNull() ?: return TrashProof()
    val obj = runCatching { parseJson(raw) as? JsonValue.Obj }.getOrNull() ?: return TrashProof()
    val ink = obj.array("ink")?.items.orEmpty().mapNotNull { (it as? JsonValue.Str)?.value }.toSet()
    val side = obj.obj("side")?.fields.orEmpty().mapNotNull { (file, hash) -> (hash as? JsonValue.Str)?.let { file to it.value } }.toMap()
    val files = obj.array("files")?.items?.mapNotNull { (it as? JsonValue.Str)?.value }?.toSet()
    return TrashProof(ink, side, files)
}

/** True when the bundle holds anything but its record: a file or a (also empty) folder. Unknown counts as holding. */
internal fun bundleHolds(io: VaultIo, bundle: String): Boolean =
    runCatching { io.list(bundle).any { !isTrashRecord(it.path.substringAfterLast('/')) } }.getOrDefault(true)

/** Written into a bundle when every file of the entry is known to be back, right before the bundle is deleted. */
const val TRASH_RESTORED = ".trash-restore-done.json"

private fun isTrashRecord(name: String) = name == TRASH_META || isRestoreRecord(name)

/** Deletes folders of the bundle that hold nothing, except those in [keep] (a moved, perhaps empty, folder). */
internal fun pruneEmptyBundleFolders(io: VaultIo, dir: String, keep: Set<String>) {
    for (child in runCatching { io.list(dir) }.getOrDefault(emptyList())) {
        if (!child.directory || child.path in keep) continue
        pruneEmptyBundleFolders(io, child.path, keep)
        if (runCatching { io.list(child.path).isEmpty() }.getOrDefault(false)) runCatching { io.delete(child.path) }
    }
}

private fun readTrashMeta(io: VaultIo, id: String): TrashItem? {
    val raw = runCatching { io.read("${trashBundle(id)}/$TRASH_META")?.decodeToString() }.getOrNull() ?: return null
    val obj = runCatching { parseJson(raw) as? JsonValue.Obj }.getOrNull() ?: return null
    val path = obj.string("path")?.replace('\\', '/')?.trim('/') ?: return null
    if (obj.string("id") != id || path.isEmpty()) return null
    return TrashItem(id, path, obj.bool("folder") == true, obj.string("deletedAt").orEmpty(), obj.string("name").orEmpty().ifBlank { titleOf(path) })
}

/**
 * The index, plus every bundle that holds files but has no index entry: a trash that was killed (or whose index write
 * failed) between the moves and the index. Such a note is listed again, so it can be restored, and put into the index.
 */
fun readTrashItems(io: VaultIo): List<TrashItem> {
    val indexed = readTrashIndex(io)
    val known = indexed.map { it.id }.toSet()
    val bundles = runCatching { io.list(TRASH_ROOT) }.getOrDefault(emptyList())
        .filter { it.directory }
        .map { it.path.substringAfterLast('/') }
        // `sync` is not a bundle: the sync keeps replaced files there.
        .filter { it !in known && it != "sync" && TRASH_ID.matches(it) }
    if (bundles.isEmpty()) return indexed
    val found = bundles.mapNotNull { id ->
        if (!bundleHolds(io, trashBundle(id))) return@mapNotNull null
        readTrashMeta(io, id) ?: unrecordedTrashItem(io, id)
    }
    if (found.isEmpty()) return indexed
    val all = indexed + found
    runCatching { writeTrashIndex(io, all) }
    return all
}

/**
 * A bundle of an earlier version has no record. The paths inside it are the original ones: one note's files make that
 * note, anything more the folder they share.
 */
private fun unrecordedTrashItem(io: VaultIo, id: String): TrashItem? {
    val bundle = trashBundle(id)
    val files = runCatching { filesUnder(io, bundle) }.getOrNull().orEmpty()
        .map { it.removePrefix("$bundle/") }.filter { !it.startsWith(".") && !isTrashRecord(it) }.sorted()
    if (files.isEmpty()) return null
    val stems = files.map { it.substringBeforeLast('.') }.distinct()
    if (stems.size == 1) {
        val main = files.firstOrNull { extensionOf(it) == ".md" } ?: files.firstOrNull { extensionOf(it) == ".pdf" } ?: files.first()
        return TrashItem(id, main, false, "", titleOf(main))
    }
    val folder = files.map { it.substringBeforeLast('/', "").split('/') }
        .reduce { left, right -> left.zip(right).takeWhile { (a, b) -> a == b }.map { it.first } }.joinToString("/")
    return if (folder.isEmpty()) null else TrashItem(id, folder, true, "", titleOf(folder))
}

private fun filesUnder(io: VaultIo, directory: String): List<String> =
    io.list(directory).flatMap { if (it.directory) filesUnder(io, it.path) else listOf(it.path) }

/** Whether there is a file beside the records; stops at the first one. */
private fun holdsFile(io: VaultIo, entries: List<VaultEntry>): Boolean =
    entries.any { !it.directory && !isTrashRecord(it.path.substringAfterLast('/')) } ||
        entries.any { it.directory && holdsFile(io, io.list(it)) }

/**
 * True when the entry shows nothing to put back: the trash lists fine and its bundle is not there, or shows no file
 * beside its records. A folder entry that never was restored from may be just an empty folder. That is enough to hide
 * it, never to delete it: Android's storage can answer for a folder it cannot read as for an empty one.
 */
private fun looksEmpty(io: VaultIo, trash: List<VaultEntry>, item: TrashItem): Boolean = runCatching {
    val dir = trash.firstOrNull { it.path.substringAfterLast('/') == item.id } ?: return true
    if (!dir.directory) return false
    val inside = io.list(dir)
    if (inside.all { isTrashRecord(it.path.substringAfterLast('/')) }) return true
    // After a complete restore the copies of ink assets go with the bundle (the assets themselves never left the vault).
    fun nameOf(entry: VaultEntry) = entry.path.trimEnd('/').substringAfterLast('/')
    if (inside.any { nameOf(it) == TRASH_RESTORED } && inside.filter { !isTrashRecord(nameOf(it)) }.all { child ->
            if (nameOf(child) == ".fanotes") !holdsFile(io, io.list(child).filter { nameOf(it) != "assets" }) else !holdsFile(io, listOf(child))
        }) return true
    if (holdsFile(io, inside)) return false
    !item.folder || inside.any { isRestoreRecord(it.path.substringAfterLast('/')) }
}.getOrDefault(false)

/** Adds one entry to the index; an entry of the same id (a recovered bundle) is replaced, not doubled. */
fun addToTrashIndex(io: VaultIo, item: TrashItem) {
    writeTrashIndex(io, readTrashIndex(io).filter { it.id != item.id } + item)
}

/**
 * Newest first. An entry that shows nothing is not listed, but its bundle and its place in the index stay, so it is back
 * as soon as it can be read. Only after a restore that put everything back ([TRASH_RESTORED]) is the rest deleted here.
 */
fun listTrashItems(io: VaultIo): List<TrashItem> {
    val all = readTrashItems(io)
    // The listing must show the index we know is there, or it proves nothing about the bundles.
    val trash = runCatching { io.list(TRASH_ROOT) }.getOrNull()
        ?.takeIf { entries -> entries.any { it.path.substringAfterLast('/') == TRASH_INDEX.substringAfterLast('/') } }
        ?: return all.asReversed()
    val (empty, kept) = all.partition { looksEmpty(io, trash, it) }
    val gone = empty.filter { runCatching { io.exists("${trashBundle(it.id)}/$TRASH_RESTORED") }.getOrDefault(false) }
    if (gone.isNotEmpty()) runCatching {
        for (item in gone) io.delete(trashBundle(item.id))
        writeTrashIndex(io, readTrashIndex(io).filter { entry -> gone.none { it.id == entry.id } })
    }
    return kept.asReversed()
}

/**
 * The configured date, optionally plus `HH:mm`.
 * `YYYY-MM-DD` on 2026-10-16 is `2026-10-16`. With 09:05 it is `2026-10-16 09:05`.
 */
fun formatNoteStamp(pattern: String, day: LocalDate, withTime: Boolean = false, time: LocalTime = LocalTime.MIDNIGHT): String {
    val date = formatNoteDate(pattern, day)
    if (!withTime) return date
    return "$date %02d:%02d".format(time.hour, time.minute)
}

/**
 * Date and time in the date-format pattern, then `HH:mm`.
 * `YYYY-MM-DD` at 16:19 is `2026-10-16 16:19`.
 */
fun noteDateStamp(day: LocalDate, time: LocalTime, pattern: String): String =
    formatNoteStamp(pattern, day, withTime = true, time = time)

/** Puts the stamp on its own line at the end of the note. */
fun insertNoteStamp(markdown: String, stamp: String): String {
    val line = stamp.trim()
    if (line.isEmpty()) return markdown
    val body = markdown.trimEnd()
    return if (body.isEmpty()) "$line\n" else "$body\n\n$line\n"
}
