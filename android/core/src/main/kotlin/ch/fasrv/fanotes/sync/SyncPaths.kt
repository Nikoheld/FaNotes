package ch.fasrv.fanotes.sync

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

const val RECOGNITION_MODEL_SYNC_PATH = ".fanotes/recognition-model.json"
private const val INTERNAL_DIRECTORY = ".fanotes"
// The `.fanote` migration journal and the legacy backup stay on the device (FANOTE_FORMAT.md 8.1).
private val SKIPPED_INTERNAL = setOf("history", "onboarding.json", "tree-cache", "trash", "fanote-migration.json", "legacy-backup", "linked-leftovers")
private val SKIPPED_NAMES = setOf(".DS_Store", "Thumbs.db", "desktop.ini")

data class SyncPathOptions(
    val excludedPrefixes: List<String> = emptyList(),
    val includeRecognitionModel: Boolean = false,
    val includeHistory: Boolean = false,
)

/** Which vault paths sync. Mirrors `isSyncablePath` in `engine.ts`. */
fun isSyncablePath(path: String, options: SyncPathOptions = SyncPathOptions()): Boolean {
    if (path.isEmpty() || path.length > 1024 || path.contains('\u0000') || path.startsWith("/") || path.contains("//")) return false
    val segments = path.split('/')
    if (segments.any { it.isEmpty() || it == "." || it == ".." }) return false
    val name = segments.last()
    if (name in SKIPPED_NAMES || name.endsWith(".tmp", ignoreCase = true) || name.startsWith(".~lock.") || name.startsWith("~\$")) return false
    if (path == RECOGNITION_MODEL_SYNC_PATH && !options.includeRecognitionModel) return false
    if (pathIsSyncExcluded(path, options.excludedPrefixes)) return false
    if (segments[0] == INTERNAL_DIRECTORY) {
        if (segments.size < 2) return false
        if (segments[1] in SKIPPED_INTERNAL && !(options.includeHistory && segments[1] == "history")) return false
        return segments.drop(1).none { it.startsWith(".") }
    }
    return segments.none { it.startsWith(".") }
}

fun syncPrefixesFromSetting(value: String?): List<String> {
    if (value.isNullOrBlank()) return emptyList()
    val seen = linkedSetOf<String>()
    for (part in value.split(Regex("""[\n,]"""))) {
        val prefix = part.replace('\\', '/').trim().trim('/')
        if (prefix.isEmpty() || prefix.length > 480) continue
        if (prefix.split('/').any { it.isEmpty() || it == "." || it == ".." }) continue
        seen += prefix
    }
    return seen.take(80)
}

fun pathIsSyncExcluded(path: String, prefixes: List<String>): Boolean {
    val normalized = path.replace('\\', '/')
    return prefixes.any { prefix -> normalized == prefix || normalized.startsWith("$prefix/") }
}

/** Folder action in the file tree. A local-only folder offers to sync again. */
fun localFolderAction(excluded: Boolean): String =
    if (excluded) "Wieder synchronisieren" else "Nur auf diesem Gerät"

/** Add or remove one folder from the newline-separated local-only list. */
fun toggleSyncPrefix(value: String, folder: String): String {
    val prefixes = syncPrefixesFromSetting(value)
    val next = folder.replace('\\', '/').trim().trim('/')
    if (next.isEmpty()) return prefixes.joinToString("\n")
    val without = prefixes.filter { it != next }
    val list = if (without.size == prefixes.size) without + next else without
    return list.joinToString("\n")
}

/**
 * Characters the shared storage of an Android device (a folder picked through the system file picker, served by
 * the external-storage provider) does not keep in a name: it replaces them with `_` (FileUtils.buildValidFatFilename)
 * and adds " (1)" when that name exists. Linux, the desktop and the app-private vault keep them.
 */
private val SHARED_STORAGE_UNSAFE = Regex("""[\u0000-\u001F\u007F"*:<>?\\|]""")

/** True when every name in [path] is stored as it is in a folder picked through the system file picker. */
fun fitsSharedStorageNames(path: String): Boolean = path.split('/').none { SHARED_STORAGE_UNSAFE.containsMatchIn(it) }

/** Linux and Android allow 255 bytes (UTF-8) per file or folder name. */
const val MAX_NAME_BYTES = 255

/** True when every name in [path] fits the device's file system (`File name too long` otherwise). */
fun fitsNameLimit(path: String): Boolean = path.split('/').all { it.toByteArray(Charsets.UTF_8).size <= MAX_NAME_BYTES }

/** [text] cut to at most [maxBytes] UTF-8 bytes, never inside a character. */
fun takeUtf8Bytes(text: String, maxBytes: Int): String {
    if (text.toByteArray(Charsets.UTF_8).size <= maxBytes) return text
    var used = 0
    var end = 0
    while (end < text.length) {
        val next = text.offsetByCodePoints(end, 1)
        val size = text.substring(end, next).toByteArray(Charsets.UTF_8).size
        if (used + size > maxBytes) break
        used += size
        end = next
    }
    return text.substring(0, end).trimEnd()
}

private val CONFLICT_STAMP = DateTimeFormatter.ofPattern("yyyy-MM-dd HH-mm")

/** `<name> (Konflikt <device> <YYYY-MM-DD HH-MM>).<ext>`, local time, matching the desktop client. A too long name is shortened. */
fun conflictCopyPath(path: String, deviceName: String, at: Instant, zone: ZoneId = ZoneId.systemDefault()): String {
    val slash = path.lastIndexOf('/')
    val directory = if (slash >= 0) path.substring(0, slash + 1) else ""
    val name = if (slash >= 0) path.substring(slash + 1) else path
    val dot = name.lastIndexOf('.')
    val stem = if (dot > 0) name.substring(0, dot) else name
    val extension = if (dot > 0) name.substring(dot) else ""
    val stamp = CONFLICT_STAMP.format(at.atZone(zone))
    val device = deviceName
        .replace(Regex("""[\\/:*?"<>|\u0000-\u001F]"""), " ")
        .replace(Regex("""\s+"""), " ")
        .trim()
        .take(40)
        .ifBlank { "Gerät" }
    val suffix = " (Konflikt $device $stamp)$extension"
    // A long name plus the suffix can pass the file system limit: shorten the stem, keep the suffix.
    val fitted = takeUtf8Bytes(stem, MAX_NAME_BYTES - suffix.toByteArray(Charsets.UTF_8).size)
    return "$directory$fitted$suffix"
}

private val CONFLICT_COPY_STEM = Regex("""^(.+) \(Konflikt (.+?) (\d{4})-(\d{2})-(\d{2}) (\d{2})-(\d{2})(?: (\d{1,13}))?\)$""")

/** The original path a conflict copy's name records (`parseConflictCopyPath` in conflicts.ts), or null for any other file. */
fun parseConflictCopyName(path: String): String? {
    val slash = path.lastIndexOf('/')
    val directory = if (slash >= 0) path.substring(0, slash + 1) else ""
    val name = if (slash >= 0) path.substring(slash + 1) else path
    val dot = name.lastIndexOf('.')
    val stem = if (dot > 0) name.substring(0, dot) else name
    val extension = if (dot > 0) name.substring(dot) else ""
    val match = CONFLICT_COPY_STEM.matchEntire(stem) ?: return null
    return directory + match.groupValues[1] + extension
}

fun diffLines(before: String, after: String): List<DiffRow> {
    val left = before.replace("\r\n", "\n").split('\n')
    val right = after.replace("\r\n", "\n").split('\n')
    if (left.size.toLong() * right.size > 250_000) {
        return left.map { DiffRow("removed", it) } + right.map { DiffRow("added", it) }
    }
    val table = Array(left.size + 1) { IntArray(right.size + 1) }
    for (row in 1..left.size) {
        for (column in 1..right.size) {
            table[row][column] = if (left[row - 1] == right[column - 1]) {
                table[row - 1][column - 1] + 1
            } else {
                maxOf(table[row - 1][column], table[row][column - 1])
            }
        }
    }
    val rows = ArrayDeque<DiffRow>()
    var row = left.size
    var column = right.size
    while (row > 0 && column > 0) {
        if (left[row - 1] == right[column - 1]) {
            rows.addFirst(DiffRow("same", left[row - 1]))
            row -= 1
            column -= 1
        } else if (table[row - 1][column] >= table[row][column - 1]) {
            rows.addFirst(DiffRow("removed", left[row - 1]))
            row -= 1
        } else {
            rows.addFirst(DiffRow("added", right[column - 1]))
            column -= 1
        }
    }
    while (row > 0) {
        rows.addFirst(DiffRow("removed", left[row - 1]))
        row -= 1
    }
    while (column > 0) {
        rows.addFirst(DiffRow("added", right[column - 1]))
        column -= 1
    }
    return rows
}

data class DiffRow(val kind: String, val text: String)

/** The conflict review shows at most 80 diff lines, local against the server copy. */
const val CONFLICT_DIFF_LIMIT = 80

fun conflictDiffRows(local: String, remote: String): List<DiffRow> = diffLines(local, remote).take(CONFLICT_DIFF_LIMIT)

fun conflictDiffMark(kind: String) = when (kind) {
    "added" -> "+"
    "removed" -> "-"
    else -> " "
}

fun conflictChoiceLabel(choice: String) = when (choice) {
    "remote" -> "Serverfassung behalten"
    "local" -> "Lokale Fassung behalten"
    else -> "Zusammenführen"
}

fun isMarkdownConflictPath(path: String) = Regex("""\.(md|markdown|famd)$""", RegexOption.IGNORE_CASE).containsMatchIn(path)

fun mergeMarkdownKeepingBoth(remote: String, local: String): String {
    val remoteText = remote.replace("\r\n", "\n").trimEnd()
    val remoteParts = paragraphs(remoteText).toSet()
    val extras = paragraphs(local).filter { it !in remoteParts }
    if (extras.isEmpty()) return if (remoteText.isEmpty()) "" else "$remoteText\n"
    val divider = "\n\n"
    return remoteText + (if (remoteText.isEmpty()) "" else divider) + extras.joinToString(divider) + "\n"
}

fun resolveMarkdownConflict(remote: String, local: String, choice: String): String = when (choice) {
    "remote" -> remote.replace("\r\n", "\n")
    "local" -> local.replace("\r\n", "\n")
    else -> mergeMarkdownKeepingBoth(remote, local)
}

private fun paragraphs(value: String) = value.replace("\r\n", "\n").split(Regex("""\n{2,}""")).map { it.trim() }.filter { it.isNotEmpty() }
