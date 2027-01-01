package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.ConfirmDialogShadow
import ch.fasrv.fanotes.desk.ConfirmShadowFrame
import ch.fasrv.fanotes.desk.confirmDialogShadow
import ch.fasrv.fanotes.desk.confirmShadowFrame
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.madeAtAnotherTime
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Local note history in the desktop layout from `electron/note-history.cjs`.
 * A note gains one weekly snapshot and one snapshot every 12 hours. The
 * 12-hour snapshot is removed after two days, but never the newest one of a note. Markdown snapshots also keep
 * the `.famd` companion. The index is written before an old file is deleted,
 * so a crash cannot drop the newest revision.
 */
const val HISTORY_SHORT_INTERVAL_MS = 12L * 60L * 60L * 1000L
const val HISTORY_SHORT_RETENTION_MS = 2L * 24L * 60L * 60L * 1000L
const val HISTORY_WEEK_INTERVAL_MS = 7L * 24L * 60L * 60L * 1000L
const val HISTORY_MAX_BYTES = 16 * 1024 * 1024

/**
 * A note over [HISTORY_MAX_BYTES] (the desktop's per-snapshot cap) still gets snapshots on this device, within a
 * budget: each file at most [HISTORY_LARGE_MAX_BYTES] (a full 32 Mi-char payload plus text fits), at most
 * [HISTORY_LARGE_KEEP] large snapshots per note (the oldest large one goes first), and only while the vault keeps
 * [HISTORY_LARGE_FREE_MARGIN] free beyond the snapshot. The big notes are the ones that hurt most to lose.
 */
const val HISTORY_LARGE_MAX_BYTES = 128L * 1024 * 1024
const val HISTORY_LARGE_KEEP = 2
const val HISTORY_LARGE_FREE_MARGIN = 512L * 1024 * 1024
internal const val HISTORY_ROOT = ".fanotes/history"

/** The list of the kept versions of an archive, which the desktop writes (FANOTE_FORMAT.md 7.4). Here it only moves along. */
private const val ARCHIVE_HISTORY_INDEX = "fanote-index.json"
private const val HISTORY_FORMAT = "fanotes-history-v1"
private val SNAPSHOT_ID = Regex("^[A-Za-z0-9._-]+$")
private val HISTORY_CLOCK: DateTimeFormatter =
    DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSSX").withZone(ZoneOffset.UTC)

data class HistorySnapshot(
    val id: String,
    val createdAt: String,
    val bytes: Int,
    val tier: String? = null,
    val ext: String? = null,
    val companion: Boolean = false,
    /** The `created` of the `.fanote` it was saved from, as its manifest writes it. None: a loose note, or an older app. */
    val noteCreated: String? = null,
    /** The entry as the index has it: a rewrite keeps what this version of the app does not know. */
    internal val stored: JsonValue.Obj? = null,
)

/** The note a path has now, for its history. [created]: of its `.fanote`; a loose note has none. */
data class HistoryNote(val created: String? = null)

/** [versions]: of the note itself, newest first. [ofAnother]: surely of another note that had the path before. */
data class NoteHistoryList(val versions: List<HistorySnapshot>, val ofAnother: List<HistorySnapshot>)

fun historyDirectory(notePath: String): String {
    val normalized = notePath.replace('\\', '/')
    return "$HISTORY_ROOT/${sha1Hex(normalized)}"
}

fun recordNoteHistory(
    io: VaultIo,
    notePath: String,
    content: String,
    createdAt: String = historyTimestamp(System.currentTimeMillis()),
    idSuffix: String = randomHistorySuffix(),
    companion: String? = null,
) = recordNoteHistoryBytes(io, notePath, content.encodeToByteArray(), createdAt, idSuffix, companion?.encodeToByteArray())

/** True when [bytes] decode to text that is all whitespace (`String.isBlank`), without decoding a large file. */
internal fun blankBytes(bytes: ByteArray): Boolean {
    for (b in bytes) {
        val code = b.toInt() and 0xFF
        if (code >= 0x80) return bytes.decodeToString().isBlank()
        if (!(code == 0x20 || code in 0x09..0x0D || code in 0x1C..0x1F)) return false
    }
    return true
}

/**
 * [recordNoteHistory] for the bytes of the file as it is on disk: a big note is not decoded into a string to be
 * recorded, and the previous snapshot is compared byte for byte. [must]: recorded however recent the last one is, for
 * the usual short time; throws when it cannot be. [lasting]: with [must], as a weekly version, which no clean-up by age takes
 * away: it may be the only place of what it holds. The same version that is there for a short time becomes one. [noteCreated]: the date of the `.fanote` the bytes are from.
 */
fun recordNoteHistoryBytes(
    io: VaultIo,
    notePath: String,
    content: ByteArray,
    createdAt: String = historyTimestamp(System.currentTimeMillis()),
    idSuffix: String = randomHistorySuffix(),
    companion: ByteArray? = null,
    must: Boolean = false,
    lasting: Boolean = false,
    noteCreated: String? = io.noteCreated,
) {
    val note = HistoryNote(noteCreated?.takeIf(::isNoteDate))
    val companionBytes = companion?.takeIf { !blankBytes(it) } ?: ByteArray(0)
    val nowMs = snapshotMillis(createdAt) ?: return
    io.historyMoves?.settle(notePath)
    val directory = historyDirectory(notePath)
    val index = readHistoryIndex(io, directory)
    if (blankBytes(content) && companionBytes.isEmpty()) {
        if (io.read("$directory/index.json") == null) return
        val retained = retainHistory(index.snapshots, nowMs, note)
        commitHistory(io, directory, index, retained.kept, retained.removed)
        return
    }
    val bytes = content
    val large = bytes.size > HISTORY_MAX_BYTES || companionBytes.size > HISTORY_MAX_BYTES
    if (large && !largeSnapshotFits(io, bytes.size.toLong() + companionBytes.size)) {
        if (must) throw java.io.IOException("No room in the history of $notePath")
        return
    }
    var retained = retainHistory(index.snapshots, nowMs, note)
    val ext = snapshotExtension(notePath)
    // A version of another note says nothing about this one: neither whether it changed nor how old its last version is.
    val groups = splitByNote(retained.kept, note)
    val own = if (note.created != null) groups.own else groups.unnamed
    val last = (groups.own + groups.unnamed).maxByOrNull { snapshotMillis(it.createdAt) ?: 0L }
    var changed = true
    if (last != null) {
        val previous = io.read(snapshotFile(directory, last))
        val previousCompanion = if (last.companion && last.ext != ".famd") {
            io.read("$directory/${last.id}.famd") ?: ByteArray(0)
        } else {
            ByteArray(0)
        }
        changed = previous == null || !previous.contentEquals(bytes) || !previousCompanion.contentEquals(companionBytes)
    }
    val tier = when {
        !changed -> null
        must && lasting -> "week"
        else -> nextHistoryTier(own, nowMs) ?: if (must) "short" else null
    }
    val storeCompanion = ext != ".famd" && companionBytes.isNotEmpty() && companionBytes.size <= HISTORY_LARGE_MAX_BYTES
    if (must && changed && ext != ".famd" && companionBytes.isNotEmpty() && !storeCompanion) throw java.io.IOException("No room in the history of $notePath")
    if (!changed || tier == null || (bytes.isEmpty() && !storeCompanion)) {
        if (index.path == null) index.path = notePath.replace('\\', '/')
        val kept = if (must && lasting && !changed) retained.kept.map { if (it.id == last?.id) it.copy(tier = "week") else it } else retained.kept
        commitHistory(io, directory, index, kept, retained.removed)
        return
    }
    if (large) retained = makeRoomForLarge(io, directory, retained, own)
    if (!SNAPSHOT_ID.matches(idSuffix)) throw IllegalArgumentException("Ungültiger Verlaufseintrag.")
    val id = "${createdAt.replace(':', '-').replace('.', '-')}-$idSuffix"
    if (!SNAPSHOT_ID.matches(id)) throw IllegalArgumentException("Ungültiger Verlaufseintrag.")
    val entry = HistorySnapshot(id, createdAt, bytes.size, tier, ext, storeCompanion, note.created)
    val primary = "$directory/$id$ext"
    io.write(primary, bytes)
    if (storeCompanion) {
        try {
            io.write("$directory/$id.famd", companionBytes)
        } catch (error: Exception) {
            io.delete(primary)
            throw error
        }
    }
    index.path = notePath.replace('\\', '/')
    try {
        commitHistory(io, directory, index, retained.kept + entry, retained.removed)
    } catch (error: Exception) {
        io.delete(primary)
        if (storeCompanion) io.delete("$directory/$id.famd")
        throw error
    }
}

/**
 * Keeps the whole note of the text or handwriting file [path], which holds [bytes], before the sync writes a merge over it:
 * under the path the editor keeps its history (a PDF's and a handwriting note's under the `.famd`). False when that failed;
 * then nothing may be written over it. [lasting]: as in [recordNoteHistoryBytes], for a loose file.
 */
fun keepVersionBeforeMerge(io: VaultIo, path: String, bytes: ByteArray, merged: ByteArray, lasting: Boolean = false): Boolean = if (isFanotePath(path)) keepArchiveBeforeMerge(io, path, bytes, merged) else NameLocks.holding(path) {
    // A save of the note writes the same list of versions: one after the other, or one of the two would be lost from it.
    keepLooseVersion(io, path, bytes, lasting)
}

private fun keepLooseVersion(io: VaultIo, path: String, bytes: ByteArray, lasting: Boolean): Boolean = try {
    val famd = if (extensionOf(path) == ".famd") path else ch.fasrv.fanotes.famd.companionPath(path, ".famd")
    val text = if (famd != path) path else listOf(".md", ".markdown").map { ch.fasrv.fanotes.famd.companionPath(path, it) }.firstOrNull { io.exists(it) }
    val besidePdf = io.exists(ch.fasrv.fanotes.famd.companionPath(path, ".pdf"))
    when {
        text == null || (famd == path && besidePdf) -> recordNoteHistoryBytes(io, famd, bytes, must = true, lasting = lasting)
        famd == path -> recordNoteHistoryBytes(io, text, io.read(text) ?: ByteArray(0), companion = bytes, must = true, lasting = lasting)
        else -> recordNoteHistoryBytes(io, text, bytes, companion = if (besidePdf) null else io.read(famd), must = true, lasting = lasting)
    }
    true
} catch (_: Exception) {
    false
}

/** The version of the note here could not be kept in its history, so nothing was written over it. */
class VersionNotKeptException(path: String) : IllegalStateException("$path could not be kept in the history")

/** [keepVersionBeforeMerge] for a write that must not happen without it: what [here] holds may be nowhere else, so the version lasts. */
fun keepVersionOrRefuse(io: VaultIo, path: String, here: ByteArray, next: ByteArray) {
    if (!keepVersionBeforeMerge(io, path, here, next, lasting = true)) throw VersionNotKeptException(path)
}

/**
 * [keepVersionBeforeMerge] for an archive: its text and handwriting, under the path its working copy keeps them. The history
 * has no place for the other entries (the PDF, side pages, pictures), so each of them must still be in [merged] as it is.
 */
private fun keepArchiveBeforeMerge(io: VaultIo, path: String, bytes: ByteArray, merged: ByteArray): Boolean = try {
    val mine = ch.fasrv.fanotes.fanote.openFanote(bytes)
    val next = ch.fasrv.fanotes.fanote.openFanote(merged)
    val md = ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
    val famd = ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
    val others = mine.names.filter { it !in setOf(md, famd, ch.fasrv.fanotes.fanote.ENTRY_MIMETYPE, ch.fasrv.fanotes.fanote.ENTRY_MANIFEST, ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF) }
    if (others.any { !next.has(it) || next.sha256Of(it) != mine.sha256Of(it) }) false else {
        val ink = if (mine.has(famd)) mine.read(famd) else null
        if (mine.has(md)) {
            val ending = mine.manifest.legacyExtension?.takeIf { it == ".markdown" } ?: ".md"
            recordNoteHistoryBytes(io, fanoteStem(path) + ending, mine.read(md), companion = ink, must = true, noteCreated = mine.manifest.created)
        } else if (ink != null) recordNoteHistoryBytes(io, fanoteStem(path) + ".famd", ink, must = true, noteCreated = mine.manifest.created)
        true
    }
} catch (_: Exception) {
    false
}

/**
 * The snapshots of a renamed or moved note go with it, as the desktop's `relocateNoteHistory`: they lie in a folder named
 * after the note's path. So do the versions of an archive, under the archive's own path. A history already at the new
 * path is left alone; one that cannot be moved stays, the move of the note itself stands. For a folder see [HistoryMoves].
 * Returns the folder the history has left, or null when none was moved.
 */
fun relocateNoteHistory(io: VaultIo, from: String, to: String, changes: NoteChanges = NoteChanges.NONE): String? {
    val source = historyDirectory(from.replace('\\', '/').trim('/'))
    val new = to.replace('\\', '/').trim('/')
    val directory = historyDirectory(new)
    if (source == directory) return null
    var left: String? = null
    runCatching {
        if (!io.exists(source) || io.exists(directory)) return null
        changes.leaving(listOf(source)) {
            io.move(source, directory)
            changes.gone(listOf(source))
        }
        left = source
        for (name in listOf("index.json", ARCHIVE_HISTORY_INDEX)) runCatching {
            // Everything but the path stays as it is, also what a newer app wrote. A damaged list is not touched.
            val index = historyIndexJson(io, "$directory/$name") ?: return@runCatching
            index.put("path", jsonString(new))
            io.write("$directory/$name", (index.stringify() + "\n").encodeToByteArray())
        }
    }
    return left
}

private fun historyIndexJson(io: VaultIo, file: String): JsonValue.Obj? =
    runCatching { io.read(file)?.let { parseJson(it.decodeToString()) as? JsonValue.Obj } }.getOrNull()

/** The versions of [note], newest first ([listNoteHistories]). */
fun listNoteHistory(io: VaultIo, notePath: String, nowMs: Long = System.currentTimeMillis(), note: HistoryNote? = HistoryNote()): List<HistorySnapshot> =
    listNoteHistories(io, notePath, note, nowMs).versions

/**
 * The history of the path, and the clean-up of what is over its time. [note]: the one that is there now. Null when none is
 * certainly there: then every version is shown as the note's and none goes, they may be all that is left of it.
 */
fun listNoteHistories(io: VaultIo, notePath: String, note: HistoryNote?, nowMs: Long = System.currentTimeMillis()): NoteHistoryList {
    io.historyMoves?.settle(notePath)
    val directory = historyDirectory(notePath)
    val index = readHistoryIndex(io, directory)
    if (note == null) return NoteHistoryList(index.snapshots.asReversed().toList(), emptyList())
    val retained = retainHistory(index.snapshots, nowMs, note)
    if (retained.removed.isNotEmpty() || index.snapshots != retained.kept) {
        commitHistory(io, directory, index, retained.kept, retained.removed)
    }
    val (another, own) = retained.kept.asReversed().partition { madeAtAnotherTime(it.noteCreated, note.created) }
    return NoteHistoryList(own, another)
}

/** Snapshot times of a note, read-only (unlike [listNoteHistory] it never prunes). Newest last. */
fun noteHistoryStamps(io: VaultIo, notePath: String): List<String> =
    readHistoryIndex(io, historyDirectory(notePath)).snapshots.map { it.createdAt }

fun readNoteHistory(io: VaultIo, notePath: String, snapshotId: String): HistorySnapshotFile {
    if (!SNAPSHOT_ID.matches(snapshotId)) throw IllegalArgumentException("Ungültiger Verlaufseintrag.")
    io.historyMoves?.settle(notePath)
    val directory = historyDirectory(notePath)
    val entry = readHistoryIndex(io, directory).snapshots.find { it.id == snapshotId }
        ?: throw IllegalArgumentException("Dieser Verlaufseintrag existiert nicht mehr.")
    val content = io.read(snapshotFile(directory, entry))?.decodeToString()
        ?: throw IllegalArgumentException("Dieser Verlaufseintrag existiert nicht mehr.")
    val companion = if (entry.companion && entry.ext != ".famd") {
        io.read("$directory/${entry.id}.famd")?.decodeToString()
            ?: throw IllegalArgumentException("Dieser Verlaufseintrag existiert nicht mehr.")
    } else {
        null
    }
    return HistorySnapshotFile(entry.id, entry.createdAt, content, companion, entry.noteCreated)
}

data class HistorySnapshotFile(val id: String, val createdAt: String, val content: String, val companion: String? = null, val noteCreated: String? = null)

fun historyTimestamp(epochMs: Long): String = HISTORY_CLOCK.format(Instant.ofEpochMilli(epochMs))

private val HISTORY_LABEL: DateTimeFormatter = DateTimeFormatter.ofPattern("dd.MM.yyyy HH:mm")

/** Desktop inspector clock: `new Date(createdAt).toLocaleString`, day and minute. */
fun historyStampLabel(createdAt: String, zone: ZoneId = ZoneId.systemDefault()): String {
    val instant = runCatching { Instant.parse(createdAt) }.getOrNull() ?: return createdAt
    return HISTORY_LABEL.withZone(zone).format(instant)
}

/** Desktop history row: at least 1 KB, rounded like `Math.round(bytes / 1024)`. */
fun historySizeLabel(bytes: Int): String {
    val kb = (bytes.coerceAtLeast(0) / 1024.0).roundToInt().coerceAtLeast(1)
    return "$kb KB"
}

/** History dialog after the later chrome pass: 12px corners, min(520px, 92vw), min(70vh, 640px). */
const val HISTORY_DIALOG_MAX_DP = 520
const val HISTORY_DIALOG_WIDTH_FRACTION = 0.92f
const val HISTORY_DIALOG_MAX_HEIGHT_DP = 640
const val HISTORY_DIALOG_HEIGHT_FRACTION = 0.7f
const val HISTORY_DIALOG_RADIUS_DP = 12
const val HISTORY_DIALOG_HEADER_PAD_X_DP = 16
const val HISTORY_DIALOG_HEADER_PAD_TOP_DP = 16
const val HISTORY_DIALOG_HEADER_PAD_BOTTOM_DP = 10
const val HISTORY_DIALOG_HEADER_GAP_DP = 10
const val HISTORY_DIALOG_TITLE_SP = 16
const val HISTORY_DIALOG_META_SP = 12
const val HISTORY_DIALOG_ICON_DP = 18
const val HISTORY_DIALOG_CLOSE_ICON_DP = 17
const val HISTORY_DIALOG_LIST_PAD_DP = 16
const val HISTORY_DIALOG_LIST_GAP_DP = 8
const val HISTORY_DIALOG_ROW_PAD_DP = 10
const val HISTORY_DIALOG_ROW_GAP_DP = 12
const val HISTORY_DIALOG_ROW_RADIUS_DP = 10
const val HISTORY_DIALOG_EMPTY_PAD_TOP_DP = 8
const val HISTORY_DIALOG_EMPTY_PAD_BOTTOM_DP = 18
const val HISTORY_EYEBROW = "Lokaler Verlauf"
const val HISTORY_TITLE = "Frühere Versionen"
const val HISTORY_EMPTY = "Noch keine älteren Stände. Nach dem nächsten Speichern erscheint hier die vorherige Version."
const val HISTORY_LOADING = "Verlauf wird geladen …"
const val HISTORY_RESTORE = "Wiederherstellen"

fun historyDialogWidthDp(windowWidthDp: Int): Int {
    val fraction = (windowWidthDp.coerceAtLeast(0) * HISTORY_DIALOG_WIDTH_FRACTION).roundToInt()
    return min(HISTORY_DIALOG_MAX_DP, fraction)
}

fun historyDialogMaxHeightDp(windowHeightDp: Int): Int {
    val fraction = (windowHeightDp.coerceAtLeast(0) * HISTORY_DIALOG_HEIGHT_FRACTION).roundToInt()
    return min(HISTORY_DIALOG_MAX_HEIGHT_DP, fraction)
}

/**
 * `.history-dialog` keeps `box-shadow: var(--shadow)`.
 * The later "One dialog, button and type system" block only sets `border-radius: 12px`.
 * Light is `0 12px 40px rgba(15, 15, 15, .08)`.
 * Sepia is `0 12px 40px rgba(55, 48, 36, .08)`.
 * Dark is `0 16px 48px rgba(0, 0, 0, .28)`.
 * Midnight, forest, and aurora are `0 16px 48px rgba(0, 0, 0, .32)`.
 */
fun historyDialogShadow(themeId: String = "light"): ConfirmDialogShadow = confirmDialogShadow(themeId)

/** Shared confirm-dialog frame: x is 0, y is down, then blur. */
fun historyShadowFrame(widthPx: Float, heightPx: Float, density: Float, themeId: String = "light"): ConfirmShadowFrame? =
    confirmShadowFrame(widthPx, heightPx, density, themeId)

fun randomHistorySuffix(): String {
    val bytes = ByteArray(3)
    SecureRandom().nextBytes(bytes)
    return bytes.joinToString("") { "%02x".format(it) }
}

fun sha1Hex(value: String): String {
    val digest = MessageDigest.getInstance("SHA-1").digest(value.encodeToByteArray())
    return digest.joinToString("") { "%02x".format(it) }
}

private fun snapshotMillis(createdAt: String): Long? =
    runCatching { Instant.parse(createdAt).toEpochMilli() }.getOrNull()

private fun snapshotExtension(notePath: String): String {
    val normalized = notePath.replace('\\', '/')
    val slash = normalized.lastIndexOf('/')
    val dot = normalized.lastIndexOf('.')
    val ext = if (dot > slash) normalized.substring(dot).lowercase() else ""
    return if (ext == ".famd") ".famd" else ".md"
}

private fun storedExtension(snapshot: HistorySnapshot): String =
    if (snapshot.ext == ".famd") ".famd" else ".md"

private fun snapshotFile(directory: String, snapshot: HistorySnapshot): String =
    "$directory/${snapshot.id}${storedExtension(snapshot)}"

private data class RetainedHistory(val kept: List<HistorySnapshot>, val removed: List<HistorySnapshot>)

private fun largeSnapshotFits(io: VaultIo, size: Long): Boolean {
    if (size > HISTORY_LARGE_MAX_BYTES) return false
    val free = io.freeBytes()
    return free < 0 || free - size >= HISTORY_LARGE_FREE_MARGIN
}

/** Bytes a snapshot takes on disk: its note file and its `.famd` companion. */
private fun snapshotDiskBytes(io: VaultIo, directory: String, snapshot: HistorySnapshot): Long {
    val primary = io.size(snapshotFile(directory, snapshot)).coerceAtLeast(0)
    val companion = if (snapshot.companion && snapshot.ext != ".famd") io.size("$directory/${snapshot.id}.famd").coerceAtLeast(0) else 0
    return primary + companion
}

/** Keeps at most [HISTORY_LARGE_KEEP] - 1 older large snapshots of the note, so the new one makes [HISTORY_LARGE_KEEP]. [own]: its versions. */
private fun makeRoomForLarge(io: VaultIo, directory: String, retained: RetainedHistory, own: List<HistorySnapshot>): RetainedHistory {
    val large = own.filter { snapshotDiskBytes(io, directory, it) > HISTORY_MAX_BYTES }
    val drop = large.take((large.size - (HISTORY_LARGE_KEEP - 1)).coerceAtLeast(0)).map { it.id }.toSet()
    if (drop.isEmpty()) return retained
    return RetainedHistory(retained.kept.filter { it.id !in drop }, retained.removed + retained.kept.filter { it.id in drop })
}

/** Whether the shared date rule can read [created]: it differs from one of two others. */
private fun isNoteDate(created: String): Boolean =
    madeAtAnotherTime(created, "1970-01-01T00:00:00Z") || madeAtAnotherTime(created, "1971-01-01T00:00:00Z")

/**
 * [own]: of the note there now. [unnamed]: without a readable date, of a loose note or an older app. [others]: of another
 * note, or of one that cannot be told apart from it.
 */
private class HistoryGroups(val own: List<HistorySnapshot>, val unnamed: List<HistorySnapshot>, val others: List<HistorySnapshot>)

private fun splitByNote(snapshots: List<HistorySnapshot>, note: HistoryNote): HistoryGroups {
    val created = note.created?.takeIf(::isNoteDate)
    val (dated, unnamed) = snapshots.partition { it.noteCreated?.let(::isNoteDate) == true }
    val (own, others) = dated.partition { created != null && !madeAtAnotherTime(it.noteCreated, created) }
    return HistoryGroups(own, unnamed, others)
}

/**
 * The clean-up, the same on the desktop (`noteHistoryPolicy.mjs`, cases in `scripts/fixtures/text-version-cases.json`): the
 * versions of the note and those without a date are thinned each for themselves, and the newest of each stays. Those of
 * another note stay as they are.
 */
private fun retainHistory(snapshots: List<HistorySnapshot>, nowMs: Long, note: HistoryNote): RetainedHistory {
    val groups = splitByNote(snapshots, note)
    val kept = (groups.others + thinHistory(groups.own, nowMs) + thinHistory(groups.unnamed, nowMs)).sortedBy { snapshotMillis(it.createdAt) ?: 0L }
    val keptIds = kept.map { it.id }.toSet()
    return RetainedHistory(kept, snapshots.filter { it.id !in keptIds })
}

private fun thinHistory(snapshots: List<HistorySnapshot>, nowMs: Long): List<HistorySnapshot> {
    val sorted = snapshots.sortedBy { snapshotMillis(it.createdAt) ?: 0L }
    val kept = mutableListOf<HistorySnapshot>()
    var lastWeek: Long? = null
    var lastAny: Long? = null
    for (snapshot in sorted) {
        val at = snapshotMillis(snapshot.createdAt)
        val ext = storedExtension(snapshot)
        if (at == null) {
            kept += snapshot.copy(tier = if (snapshot.tier == "short") "short" else "week", ext = ext)
            continue
        }
        if (snapshot.tier == "week") {
            kept += snapshot.copy(tier = "week", ext = ext)
            lastWeek = at
            lastAny = at
            continue
        }
        if (snapshot.tier == "short") {
            if (nowMs - at < HISTORY_SHORT_RETENTION_MS) {
                kept += snapshot.copy(tier = "short", ext = ext)
                lastAny = at
            }
            continue
        }
        if (lastWeek == null || at - lastWeek >= HISTORY_WEEK_INTERVAL_MS) {
            kept += snapshot.copy(tier = "week", ext = ext)
            lastWeek = at
            lastAny = at
            continue
        }
        if (nowMs - at < HISTORY_SHORT_RETENTION_MS && (lastAny == null || at - lastAny >= HISTORY_SHORT_INTERVAL_MS)) {
            kept += snapshot.copy(tier = "short", ext = ext)
            lastAny = at
        }
    }
    // The newest one stays until there is a newer one, however old it is.
    val newest = sorted.lastOrNull { snapshotMillis(it.createdAt) != null }
    if (newest != null && kept.none { it.id == newest.id }) kept += newest.copy(tier = "short", ext = storedExtension(newest))
    return kept
}

private fun nextHistoryTier(snapshots: List<HistorySnapshot>, nowMs: Long): String? {
    var lastWeek: Long? = null
    var lastAny: Long? = null
    for (snapshot in snapshots) {
        val at = snapshotMillis(snapshot.createdAt) ?: continue
        if (snapshot.tier == "week") lastWeek = if (lastWeek == null) at else maxOf(lastWeek, at)
        if (snapshot.tier == "week" || snapshot.tier == "short") lastAny = if (lastAny == null) at else maxOf(lastAny, at)
    }
    if (lastWeek == null || nowMs - lastWeek >= HISTORY_WEEK_INTERVAL_MS) return "week"
    if (lastAny == null || nowMs - lastAny >= HISTORY_SHORT_INTERVAL_MS) return "short"
    return null
}

private fun deleteSnapshotFiles(io: VaultIo, directory: String, snapshot: HistorySnapshot) {
    io.delete("$directory/${snapshot.id}.md")
    io.delete("$directory/${snapshot.id}.famd")
}

private fun commitHistory(
    io: VaultIo,
    directory: String,
    index: HistoryIndex,
    kept: List<HistorySnapshot>,
    removed: List<HistorySnapshot>,
) {
    if (removed.isEmpty() && index.snapshots == kept) return
    val previous = index.snapshots.toList()
    index.snapshots.clear()
    index.snapshots.addAll(kept)
    try {
        writeHistoryIndex(io, directory, index)
    } catch (error: Exception) {
        index.snapshots.clear()
        index.snapshots.addAll(previous)
        throw error
    }
    for (entry in removed) deleteSnapshotFiles(io, directory, entry)
}

/** [stored]: the index as it was read. A rewrite keeps the fields this version of the app does not know. */
private class HistoryIndex(var path: String?, val snapshots: MutableList<HistorySnapshot>, val stored: JsonValue.Obj? = null)

private fun readHistoryIndex(io: VaultIo, directory: String): HistoryIndex {
    val raw = io.read("$directory/index.json")?.decodeToString() ?: return HistoryIndex(null, mutableListOf())
    return parseHistoryIndex(raw)
}

/** Snapshot times in the text of a history `index.json`, oldest first. Empty when the text is no history index. */
fun historyStampsFromIndex(raw: String): List<String> = parseHistoryIndex(raw).snapshots.map { it.createdAt }

private fun parseHistoryIndex(raw: String): HistoryIndex {
    return try {
        val parsed = parseJson(raw) as? JsonValue.Obj ?: return HistoryIndex(null, mutableListOf())
        if (parsed.string("format") != HISTORY_FORMAT) return HistoryIndex(null, mutableListOf())
        val snapshots = parsed.array("snapshots")?.items.orEmpty().mapNotNull { item ->
            val obj = item as? JsonValue.Obj ?: return@mapNotNull null
            val id = obj.string("id") ?: return@mapNotNull null
            if (!SNAPSHOT_ID.matches(id)) return@mapNotNull null
            HistorySnapshot(
                id,
                obj.string("createdAt").orEmpty(),
                obj.double("bytes")?.toInt() ?: 0,
                obj.string("tier"),
                obj.string("ext"),
                obj.bool("companion") == true,
                obj.string("noteCreated"),
                obj,
            )
        }
        HistoryIndex(parsed.string("path"), snapshots.toMutableList(), parsed)
    } catch (_: Exception) {
        HistoryIndex(null, mutableListOf())
    }
}

/** Where a history index that could not be read is kept before a new one replaces it (beside it, in the history folder). */
fun historyIndexUnreadablePath(directory: String): String = "$directory/index.unreadable.json"

/**
 * A damaged `index.json` reads as an empty history. Writing the next index over it would orphan every older snapshot
 * (they stay on disk but are never listed or pruned), so the damaged text is kept beside the new index first.
 */
private fun keepUnreadableHistoryIndex(io: VaultIo, directory: String) {
    val raw = io.read("$directory/index.json") ?: return
    val readable = runCatching {
        val parsed = parseJson(raw.decodeToString()) as? JsonValue.Obj
        parsed?.string("format") == HISTORY_FORMAT && parsed.array("snapshots") != null
    }.getOrDefault(false)
    val keep = historyIndexUnreadablePath(directory)
    if (!readable && raw.isNotEmpty() && io.read(keep) == null) io.write(keep, raw)
}

private fun writeHistoryIndex(io: VaultIo, directory: String, index: HistoryIndex) {
    keepUnreadableHistoryIndex(io, directory)
    val snapshots = index.snapshots.joinToString(",\n") { snapshot ->
        val fields = LinkedHashMap(snapshot.stored?.fields ?: linkedMapOf<String, JsonValue>(
            "id" to jsonString(snapshot.id),
            "createdAt" to jsonString(snapshot.createdAt),
            "bytes" to jsonNumber(snapshot.bytes.toDouble()),
        ))
        fields["tier"] = jsonString(snapshot.tier ?: "week")
        fields["ext"] = jsonString(snapshot.ext ?: ".md")
        if (snapshot.stored == null) {
            if (snapshot.companion) fields["companion"] = JsonValue.Bool(true)
            snapshot.noteCreated?.let { fields["noteCreated"] = jsonString(it) }
        }
        fields.entries.joinToString(",\n", "    {\n", "\n    }") { (key, value) -> "      ${escapeJson(key)}: ${value.stringify()}" }
    }
    val others = index.stored?.fields.orEmpty().filterKeys { it !in setOf("format", "snapshots", "path") }
    val rest = (listOfNotNull(index.path?.let { "path" to jsonString(it) }) + others.toList())
        .joinToString("") { (key, value) -> ",\n  ${escapeJson(key)}: ${value.stringify()}" }
    val json = "{\n  \"format\": \"$HISTORY_FORMAT\",\n  \"snapshots\": [\n$snapshots\n  ]$rest\n}\n"
    io.write("$directory/index.json", json.encodeToByteArray())
}
