package ch.fasrv.fanotes.desk

import java.time.Instant
import java.time.OffsetDateTime

/**
 * Desktop `mergeHomeworkFromRemote`. A newer `updatedAt` wins. A task that
 * was published and is missing from the remote list was deleted on the other
 * side. A local task that was never published stays.
 */
fun mergeHomeworkFromRemote(local: HomeworkDocument, remoteTasks: List<HomeworkTask>): HomeworkDocument {
    val published = sanitizePublishedHomeworkIds(local.publishedIds).toSet()
    val localById = local.tasks.associateBy { it.id }
    val remoteIds = remoteTasks.map { it.id }.toSet()
    val tombstones = sanitizeHomeworkTombstones(local.deletedTasks).associate { it.id to parseHomeworkInstant(it.deletedAt)!! }
    val merged = ArrayList<HomeworkTask>(remoteTasks.size + local.tasks.size)
    val seen = HashSet<String>()
    val kept = HashSet<String>()
    for (remote in remoteTasks) {
        seen.add(remote.id)
        val deletedAt = tombstones[remote.id]
        if (deletedAt != null) {
            val changedAt = parseHomeworkInstant(remote.updatedAt)
            // Changed on the server after the local delete: keep it. Otherwise the delete wins until a publish confirms it.
            if (changedAt == null || !changedAt.isAfter(deletedAt)) {
                continue
            }
            kept.add(remote.id)
        }
        val current = localById[remote.id]
        merged.add(
            if (current != null && homeworkLocalWins(current.updatedAt, remote.updatedAt)) current else remote,
        )
    }
    for (task in local.tasks) {
        if (task.id in seen) continue
        if (task.id in published && task.id !in remoteIds) continue
        merged.add(task)
    }
    // The tombstones stay, also for tasks the server no longer lists: the file on another device may still hold them.
    return local.copy(tasks = merged, deletedTasks = sanitizeHomeworkTombstones(local.deletedTasks.filter { it.id !in kept }))
}

/** Ids last sent to the homework API, so a later pull can tell a remote delete from a local-only task. */
fun rememberPublishedHomeworkIds(document: HomeworkDocument, ids: List<String>): HomeworkDocument =
    // The published list knows the deletes now, but the file on another device may not: the tombstones stay.
    document.copy(publishedIds = sanitizePublishedHomeworkIds(ids))

/**
 * The time a change of the task [id] is stamped with: now, or just after the newest time that task has already (its last
 * change, its delete). A change made last then also wins when another device's clock is ahead.
 */
fun homeworkStamp(document: HomeworkDocument, id: String, now: Instant = Instant.now()): String {
    val known = document.tasks.filter { it.id == id }.map { it.updatedAt } + document.deletedTasks.filter { it.id == id }.map { it.deletedAt }
    val latest = known.mapNotNull(::parseHomeworkInstant).maxOrNull()
    return jsIsoString(if (latest != null && !now.isAfter(latest.plusMillis(1))) latest.plusMillis(1) else now)
}

/**
 * Desktop `removeHomeworkTask`: drops the task and records a tombstone, so a merge with another device's file or the
 * published list does not bring it back. Null when there is no such task.
 */
fun deleteHomeworkTask(document: HomeworkDocument, id: String, now: Instant = Instant.now()): HomeworkDocument? {
    if (document.tasks.none { it.id == id }) return null
    return document.copy(
        tasks = document.tasks.filter { it.id != id },
        deletedTasks = sanitizeHomeworkTombstones(document.deletedTasks + HomeworkTombstone(id, homeworkStamp(document, id, now))),
    )
}

/**
 * Desktop `sanitizeTombstones`: entries with an id and a valid time, the id trimmed to 80 characters, the later
 * delete per id (in first-seen order), at most the last 500.
 */
fun sanitizeHomeworkTombstones(entries: List<HomeworkTombstone>): List<HomeworkTombstone> {
    val byId = LinkedHashMap<String, HomeworkTombstone>()
    for (entry in entries) {
        if (entry.id.isBlank()) continue
        val at = parseHomeworkInstant(entry.deletedAt) ?: continue
        val key = entry.id.trim().take(80)
        val known = byId[key]
        if (known == null || at.isAfter(parseHomeworkInstant(known.deletedAt)!!)) byId[key] = HomeworkTombstone(key, entry.deletedAt)
    }
    return byId.values.toList().takeLast(500)
}

/** JavaScript `Date.prototype.toISOString`: UTC with milliseconds. */
private fun jsIsoString(instant: Instant): String =
    java.time.format.DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(java.time.ZoneOffset.UTC).format(instant)

fun sanitizePublishedHomeworkIds(ids: List<String>): List<String> =
    ids.map { it.trim().take(80) }.filter { it.isNotEmpty() }.take(2_000)

/** True when the local timestamp is present and at least as new as the remote one. */
fun homeworkLocalWins(localUpdatedAt: String, remoteUpdatedAt: String): Boolean {
    val local = parseHomeworkInstant(localUpdatedAt) ?: return false
    val remote = parseHomeworkInstant(remoteUpdatedAt) ?: return true
    return !local.isBefore(remote)
}

internal fun parseHomeworkInstant(value: String): Instant? {
    val text = value.trim()
    if (text.isEmpty()) return null
    return runCatching { Instant.parse(text) }.getOrNull()
        ?: runCatching { OffsetDateTime.parse(text).toInstant() }.getOrNull()
}

/**
 * Two-way merge used by file sync when both sides changed `Hausaufgaben.md` (desktop `mergeHomeworkDocuments`).
 * Tasks are united by id. For a task on both sides the newer `updatedAt` wins;
 * a tie prefers the done task, then the remote one. `publishedIds` and the tombstones (`deletedTasks`) are united;
 * a tombstoned task stays deleted unless it was changed after the delete.
 *
 * [base]: the last common version, when it is known. It only gives back fields this version does not know: an older app
 * drops them when it saves, so they are taken from the other side, then from [base]. A value the winner has stays.
 */
fun mergeHomeworkDocuments(local: HomeworkDocument, remote: HomeworkDocument, base: HomeworkDocument? = null): HomeworkDocument {
    val localById = local.tasks.associateBy { it.id }
    val baseById = base?.tasks.orEmpty().associateBy { it.id }
    fun whole(winner: HomeworkTask, other: HomeworkTask? = null) = winner.withUnknownOf(other).withUnknownOf(baseById[winner.id])
    val seen = HashSet<String>()
    val merged = ArrayList<HomeworkTask>(local.tasks.size + remote.tasks.size)
    for (theirs in remote.tasks) {
        if (!seen.add(theirs.id)) continue
        val ours = localById[theirs.id]
        merged.add(
            when {
                ours == null -> whole(theirs)
                pickNewerHomeworkTask(ours, theirs) === ours -> whole(ours, theirs)
                else -> whole(theirs, ours)
            },
        )
    }
    for (ours in local.tasks) {
        if (seen.add(ours.id)) merged.add(whole(ours))
    }
    val published = sanitizePublishedHomeworkIds((remote.publishedIds + local.publishedIds).distinct())
    val tombstones = sanitizeHomeworkTombstones(remote.deletedTasks + local.deletedTasks)
    val deletedAt = tombstones.associate { it.id to parseHomeworkInstant(it.deletedAt)!! }
    val kept = merged.filter { task ->
        val stone = deletedAt[task.id] ?: return@filter true
        val changedAt = parseHomeworkInstant(task.updatedAt)
        changedAt != null && changedAt.isAfter(stone)
    }
    return HomeworkDocument(kept, published, tombstones)
}

/** This task with the fields this version does not know that only [other] has. */
internal fun HomeworkTask.withUnknownOf(other: HomeworkTask?): HomeworkTask =
    // A malformed lesson is kept in `extra`, but it is a field this version knows: it follows its own side.
    copy(extra = other?.extra.orEmpty() - "lesson" + extra)

private fun pickNewerHomeworkTask(local: HomeworkTask, remote: HomeworkTask): HomeworkTask {
    val l = parseHomeworkInstant(local.updatedAt)
    val r = parseHomeworkInstant(remote.updatedAt)
    return when {
        l != null && r == null -> local
        l == null && r != null -> remote
        l != null && r != null && l.isAfter(r) -> local
        l != null && r != null && r.isAfter(l) -> remote
        local.done && !remote.done -> local
        else -> remote
    }
}

/** What a managed note (`Hausaufgaben.md`, `Kalender.md`) gets when a screen saves its in-memory copy. */
sealed class ManagedNoteWrite {
    data class Write(val text: String) : ManagedNoteWrite()
    /** The file on disk does not parse: it is left alone. */
    data object Unreadable : ManagedNoteWrite()
    /** The file changed since the screen read it (sync, another app) and the two cannot be merged: nothing is written. */
    data object Stale : ManagedNoteWrite()
}

/**
 * Decides how to save [text], computed from an in-memory copy that was read as [base] (null: not read yet), over
 * [disk]. A file that changed meanwhile is never overwritten with the stale copy: [merge] (local, disk) unites them,
 * and without a merge nothing is written.
 */
fun <T> planManagedNoteWrite(
    disk: String?,
    base: String?,
    text: String,
    load: (String) -> NoteMarkdownLoad<T>,
    merge: ((String, String) -> String?)?,
): ManagedNoteWrite {
    if (disk == null) return ManagedNoteWrite.Write(text)
    if (load(disk) is NoteMarkdownLoad.Unreadable) return ManagedNoteWrite.Unreadable
    if (base != null && disk == base) return ManagedNoteWrite.Write(text)
    val merged = merge?.invoke(text, disk) ?: return ManagedNoteWrite.Stale
    return ManagedNoteWrite.Write(merged)
}

/** True when a managed note read back is the text that was saved: only its line endings and its last line may differ. */
fun sameManagedText(read: String?, saved: String): Boolean {
    fun plain(text: String) = text.removePrefix("\uFEFF").replace("\r\n", "\n").trimEnd('\n')
    return read != null && plain(read) == plain(saved)
}

/**
 * [local], computed from [base], united with [disk] entry by entry ([ch.fasrv.fanotes.sync.mergeManagedText]): what a
 * screen saves over a file that changed meanwhile. Null when that is not certain.
 */
fun mergeHomeworkMarkdownText(base: String?, local: String, disk: String): String? =
    ch.fasrv.fanotes.sync.mergeManagedText(ch.fasrv.fanotes.sync.ManagedKind.HOMEWORK, base, local, disk)

/** [mergeHomeworkMarkdownText] for the calendar. Without a known [base] a deletion could come back: null then. */
fun mergeCalendarMarkdownText(base: String?, local: String, disk: String): String? =
    base?.let { ch.fasrv.fanotes.sync.mergeManagedText(ch.fasrv.fanotes.sync.ManagedKind.CALENDAR, it, local, disk) }
