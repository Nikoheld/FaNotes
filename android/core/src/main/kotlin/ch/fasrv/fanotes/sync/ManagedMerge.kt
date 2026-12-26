package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH
import ch.fasrv.fanotes.desk.CALENDAR_START
import ch.fasrv.fanotes.desk.CalendarDef
import ch.fasrv.fanotes.desk.CalendarDocument
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH
import ch.fasrv.fanotes.desk.HOMEWORK_START
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.ManagedAround
import ch.fasrv.fanotes.desk.NoteMarkdownLoad
import ch.fasrv.fanotes.desk.cleanCalendarDocument
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.desk.loadCalendarMarkdown
import ch.fasrv.fanotes.desk.loadHomeworkMarkdown
import ch.fasrv.fanotes.desk.locateEmbeddedJsonComment
import ch.fasrv.fanotes.desk.mergeHomeworkDocuments
import ch.fasrv.fanotes.desk.parseHomeworkInstant
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.desk.withUnknownOf
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.vault.isManagedNotePath
import ch.fasrv.fanotes.vault.isoMillis
import ch.fasrv.fanotes.vault.replaceFanoteEntries

// The task list (Hausaufgaben) and the calendar (Kalender) are JSON inside a note. A line-by-line merge can break that
// JSON or melt two entries into one, so they are merged entry by entry, by id, and never by lines. Port of
// fanotes/src/lib/sync/managedMerge.ts, used by the tablet and Kanti+: the result is a text that reads back with
// exactly the expected entries, or null, and null means "keep both files" (the conflict copy).

enum class ManagedKind(val marker: String, val title: String, val path: String) {
    HOMEWORK(HOMEWORK_START, "Hausaufgaben", HOMEWORK_NOTE_PATH),
    CALENDAR(CALENDAR_START, "Kalender", CALENDAR_NOTE_PATH),
}

private const val MAX_EVENTS = 2_000
private const val MAX_CALENDARS = 24
private const val MAX_EXCEPTIONS = 400

/** Which managed list one of [texts] holds, by its marker; null for an ordinary note. */
fun managedKindOf(vararg texts: String?): ManagedKind? =
    ManagedKind.entries.firstOrNull { kind -> texts.any { it != null && kind.marker in it } }

/** The managed list a file at [path] is (either name of it, in the vault's main folder). */
fun managedKindOfPath(path: String): ManagedKind? = ManagedKind.entries.firstOrNull { isManagedNotePath(path, it.path) }

/** [document] is a [HomeworkDocument] or a [CalendarDocument]; [empty]: no block at all, never a sign of deletions. */
private class Side(val document: Any, val around: ManagedAround?, val empty: Boolean)

/** Every entry has its own id, and the reader keeps every one of them. */
private fun wholeList(raw: JsonValue?, read: List<String>): Boolean {
    if (raw == null) return read.isEmpty()
    val items = (raw as? JsonValue.Arr)?.items ?: return false
    if (items.size != read.size) return false
    if (items.any { ((it as? JsonValue.Obj)?.string("id")).isNullOrBlank() }) return false
    return read.toSet().size == read.size
}

/** One side as a document; null when it is damaged, holds an entry the reader would drop, or is another kind of note. */
private fun readSide(kind: ManagedKind, source: String): Side? {
    val text = source.removePrefix("\uFEFF").replace("\r\n", "\n").replace('\r', '\n')
    if (kind.marker !in text) {
        if (text.isNotBlank() && text.trim() != "# ${kind.title}") return null
        val empty: Any = if (kind == ManagedKind.HOMEWORK) HomeworkDocument(emptyList()) else CalendarDocument(emptyList(), emptyList())
        return Side(empty, null, true)
    }
    val block = locateEmbeddedJsonComment(text, kind.marker) ?: return null
    if (text.indexOf(kind.marker, block.end) >= 0) return null
    val raw = parseJson(text.substring(block.jsonStart, block.jsonEnd)) as? JsonValue.Obj ?: return null
    val around = ManagedAround(text.substring(0, block.start), text.substring(block.end))
    if (kind == ManagedKind.HOMEWORK) {
        val document = (loadHomeworkMarkdown(text) as? NoteMarkdownLoad.Ready)?.document ?: return null
        return if (wholeList(raw["tasks"], document.tasks.map { it.id })) Side(document.copy(around = null), around, false) else null
    }
    val loaded = (loadCalendarMarkdown(text) as? NoteMarkdownLoad.Ready)?.document ?: return null
    val document = cleanCalendarDocument(loaded) ?: return null
    if (!wholeList(raw["events"], document.events.map { it.id })) return null
    // A file without calendars reads as the standard ones: nothing is dropped then.
    val calendars = raw["calendars"] as? JsonValue.Arr
    if (calendars != null && calendars.items.isNotEmpty() && !wholeList(calendars, document.calendars.map { it.id })) return null
    return Side(document, around, false)
}

private class Group(val read: (CalendarEvent) -> Any?, val take: (CalendarEvent, CalendarEvent) -> CalendarEvent)

private val EVENT_GROUPS = listOf(
    Group({ it.title }, { to, from -> to.copy(title = from.title) }),
    Group({ it.calendarId }, { to, from -> to.copy(calendarId = from.calendarId) }),
    Group({ it.location }, { to, from -> to.copy(location = from.location) }),
    Group({ it.notes }, { to, from -> to.copy(notes = from.notes) }),
    Group({ it.notePath }, { to, from -> to.copy(notePath = from.notePath) }),
    Group(
        { listOf(it.start, it.end, it.allDay, it.recurrence, it.recurrenceInterval, it.recurrenceDays, it.recurrenceMonthDays, it.recurrenceNthWeekdays, it.recurrenceUntil) },
        { to, from ->
            to.copy(
                start = from.start, end = from.end, allDay = from.allDay, recurrence = from.recurrence,
                recurrenceInterval = from.recurrenceInterval, recurrenceDays = from.recurrenceDays,
                recurrenceMonthDays = from.recurrenceMonthDays, recurrenceNthWeekdays = from.recurrenceNthWeekdays,
                recurrenceUntil = from.recurrenceUntil,
            )
        },
    ),
)

/** An event both sides changed. The flag: one group was changed differently, and the event holds the remote value there. */
private fun mergeEvent(base: CalendarEvent?, local: CalendarEvent, remote: CalendarEvent): Pair<CalendarEvent, Boolean> {
    var event = remote.copy(extra = EVENTS.mergeUnknown(base, local, remote))
    var clash = false
    for (group in EVENT_GROUPS) {
        val mine = group.read(local)
        val theirs = group.read(remote)
        if (mine == theirs || (base != null && mine == group.read(base))) continue
        if (base == null || theirs != group.read(base)) { clash = true; continue }
        event = group.take(event, local)
    }
    val before = base?.exceptionDates.orEmpty().toSet()
    val mine = local.exceptionDates.toSet()
    val theirs = remote.exceptionDates.toSet()
    val days = (mine + theirs).filter { it !in before || (it in mine && it in theirs) }.sorted()
    return event.copy(exceptionDates = days) to clash
}

/** What the three-way rule says for one id without a look inside. */
private sealed class Settled<out T> {
    class Keep<T>(val entry: T) : Settled<T>()
    data object Deleted : Settled<Nothing>()
    data object BothChanged : Settled<Nothing>()
}

/** An event or a calendar: the fields this app knows, and those only a newer app knows. */
private class Shape<T : Any>(val extra: (T) -> Map<String, String>, val with: (T, Map<String, String>) -> T) {
    fun known(entry: T?): T? = entry?.let { with(it, emptyMap()) }

    /**
     * The unknown fields, one by one. An older app drops them when it saves, so a side without one has not changed it.
     * Changed differently on both sides: the remote value.
     */
    fun mergeUnknown(base: T?, local: T?, remote: T?): Map<String, String> {
        val (b, l, r) = listOf(base, local, remote).map { entry -> entry?.let(extra).orEmpty() }
        val merged = LinkedHashMap<String, String>()
        for (key in r.keys + l.keys + b.keys) {
            val mine = l[key] ?: b[key]
            val theirs = r[key] ?: b[key]
            (if (theirs == null || theirs == b[key]) mine else theirs)?.let { merged[key] = it }
        }
        return merged
    }

    /** [entry], one of two versions that are both kept, with the unknown fields it lacks: from [other], then from [base]. */
    fun whole(entry: T, other: T, base: T?): T = with(entry, base?.let(extra).orEmpty() + extra(other) + extra(entry))

    fun settle(base: T?, local: T?, remote: T?): Settled<T> {
        val kept = local ?: remote ?: return Settled.Deleted
        if (local == null || remote == null) {
            val untouched = base != null && known(kept) == known(base) && mergeUnknown(base, kept, null) == extra(base)
            return if (untouched) Settled.Deleted else Settled.Keep(with(kept, mergeUnknown(base, local, remote)))
        }
        val (b, l, r) = listOf(base, local, remote).map(::known)
        val winner = if (l == r || l == b) remote else if (r == b) local else return Settled.BothChanged
        return Settled.Keep(with(winner, mergeUnknown(base, local, remote)))
    }
}

private val EVENTS = Shape<CalendarEvent>({ it.extra }, { event, extra -> event.copy(extra = extra) })
private val CALENDARS = Shape<CalendarDef>({ it.extra }, { calendar, extra -> calendar.copy(extra = extra) })

/** An exam both devices imported on their own (the same id everywhere): one entry with both notes. */
private fun oneExam(event: CalendarEvent, local: String, remote: String): CalendarEvent = event.copy(
    notes = if (local in remote) remote else if (remote in local) local else "$remote\n$local".take(4_000),
)

/** Both calendars as one, or null when that cannot be decided. Without [base] nothing counts as deleted. */
fun mergeCalendarDocuments(base: CalendarDocument?, local: CalendarDocument, remote: CalendarDocument): CalendarDocument? {
    val eventsB = base?.events.orEmpty().associateBy { it.id }
    val eventsL = local.events.associateBy { it.id }
    val eventsR = remote.events.associateBy { it.id }
    val taken = (eventsB.keys + eventsL.keys + eventsR.keys).toMutableSet()
    val events = ArrayList<CalendarEvent>()
    for (id in eventsR.keys + eventsL.keys) {
        when (val settled = EVENTS.settle(eventsB[id], eventsL[id], eventsR[id])) {
            is Settled.Keep -> events += settled.entry
            Settled.Deleted -> Unit
            Settled.BothChanged -> {
                val ours = eventsL.getValue(id)
                val theirs = eventsR.getValue(id)
                val (event, clash) = mergeEvent(eventsB[id], ours, theirs)
                // Events made from tasks follow the task list, which is merged on its own: no second one.
                if (!clash || id.startsWith("hw:")) {
                    events += event
                    continue
                }
                if (id !in eventsB && id.startsWith("schulnetz-")) {
                    events += oneExam(event, ours.notes, theirs.notes)
                    continue
                }
                var number = 2
                while ("${id.take(70)}-$number" in taken) number += 1
                val copyId = "${id.take(70)}-$number"
                taken += copyId
                events += EVENTS.whole(theirs, ours, eventsB[id])
                events += EVENTS.whole(ours, theirs, eventsB[id]).copy(id = copyId)
            }
        }
    }
    val calendarsB = base?.calendars.orEmpty().associateBy { it.id }
    val calendarsL = local.calendars.associateBy { it.id }
    val calendarsR = remote.calendars.associateBy { it.id }
    val used = events.mapTo(HashSet()) { it.calendarId }
    val calendars = ArrayList<CalendarDef>()
    for (id in calendarsR.keys + calendarsL.keys + calendarsB.keys) {
        val b = calendarsB[id]
        when (val settled = CALENDARS.settle(b, calendarsL[id], calendarsR[id])) {
            is Settled.Keep -> calendars += settled.entry
            Settled.Deleted -> if (id in used) calendars += (calendarsR[id] ?: calendarsL[id] ?: b)!!
            Settled.BothChanged -> {
                val l = calendarsL.getValue(id)
                val r = calendarsR.getValue(id)
                if (l.name != r.name && (b == null || (l.name != b.name && r.name != b.name))) return null
                fun <V> pick(field: (CalendarDef) -> V): V = if (b != null && field(r) == field(b)) field(l) else field(r)
                calendars += CalendarDef(id, pick { it.name }, pick { it.color }, pick { it.visible }, CALENDARS.mergeUnknown(b, l, r))
            }
        }
    }
    if (events.size > MAX_EVENTS || calendars.size > MAX_CALENDARS || events.any { it.exceptionDates.size > MAX_EXCEPTIONS }) return null
    return CalendarDocument(calendars, events)
}

/**
 * The text around the block, three-way; null when both sides changed it differently. An older app writes its fixed
 * heading over whatever stood there. That is no edit, so it is looked at before [base]: the other side's text stays,
 * also when it is the same as in [base].
 */
private fun mergeAround(standard: ManagedAround, base: Side?, local: Side, remote: Side): ManagedAround? {
    val mine = local.around
    val theirs = remote.around
    return when {
        mine == theirs || mine == standard -> theirs
        theirs == standard -> mine
        mine == base?.around -> theirs
        theirs == base?.around -> mine
        else -> null
    }
}

/**
 * The list when one side is still the common version [before]: the side that changed says alone which entries there are, in
 * which order and with which marks. An entry it no longer has was deleted, also without a mark (2026.12.2-beta.5 and older
 * set none). Only what an older app cannot keep comes back from [before]: fields it does not know and the text around.
 */
private fun restoreDropped(changed: Any, before: Any): Any {
    if (changed is HomeworkDocument) {
        val old = (before as HomeworkDocument).tasks.associateBy { it.id }
        return changed.copy(tasks = changed.tasks.map { it.withUnknownOf(old[it.id]) })
    }
    val list = changed as CalendarDocument
    val old = before as CalendarDocument
    val events = old.events.associateBy { it.id }
    val calendars = old.calendars.associateBy { it.id }
    return list.copy(
        calendars = list.calendars.map { it.copy(extra = calendars[it.id]?.extra.orEmpty() + it.extra) },
        events = list.events.map { it.copy(extra = events[it.id]?.extra.orEmpty() + it.extra) },
    )
}

/**
 * Two versions of a managed note as one text. [base]: the last common version (null: not known, then nothing counts as
 * deleted). One side is [base] itself: the other one with what an older app dropped ([restoreDropped]). Returns [remote]
 * itself when it holds everything, and null when the merge is not certain.
 */
fun mergeManagedText(kind: ManagedKind, base: String?, local: String, remote: String): String? = try {
    mergeManagedTextOrThrow(kind, base, local, remote)
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

private fun mergeManagedTextOrThrow(kind: ManagedKind, base: String?, local: String, remote: String): String? {
    if (local == remote) return remote
    val l = readSide(kind, local) ?: return null
    val r = readSide(kind, remote) ?: return null
    if (l.empty) return remote
    if (r.empty) return local
    // A damaged base is no base.
    val b = base?.let { runCatching { readSide(kind, it) }.getOrNull() }?.takeIf { !it.empty }
    val oneSided = b != null && (local == base || remote == base)
    val merged: Any = if (oneSided) restoreDropped((if (local == base) r else l).document, b!!.document)
    else if (kind == ManagedKind.HOMEWORK) mergeHomeworkDocuments(l.document as HomeworkDocument, r.document as HomeworkDocument, b?.document as HomeworkDocument?)
    else mergeCalendarDocuments(b?.document as CalendarDocument?, l.document as CalendarDocument, r.document as CalendarDocument) ?: return null
    val standard = if (merged is HomeworkDocument) serializeHomeworkMarkdown(merged) else serializeCalendarMarkdown(merged as CalendarDocument)
    val block = locateEmbeddedJsonComment(standard, kind.marker) ?: return null
    val around = mergeAround(ManagedAround(standard.substring(0, block.start), standard.substring(block.end)), b, l, r) ?: return null
    val text = around.before + standard.substring(block.start, block.end) + around.after
    // Nothing is written that does not read back as exactly this merge.
    val check = readSide(kind, text) ?: return null
    if (check.document != merged) return null
    if (merged is HomeworkDocument && !oneSided) {
        val known = merged.tasks.map { it.id }.toSet() + merged.deletedTasks.map { it.id }
        if (listOf(l, r).any { side -> (side.document as HomeworkDocument).tasks.any { it.id !in known } }) return null
    }
    return if (check.document == r.document && check.around == r.around) remote else text
}

/**
 * [mergeManagedText] on the stored bytes of `Hausaufgaben.*` / `Kalender.*`. In a `.fanote` only `note.md` is merged by
 * entries; any other content must be the same on both sides or changed on one side only. Returns [remote] itself when
 * it holds everything already.
 */
fun mergeManagedNote(kind: ManagedKind, base: ByteArray?, local: ByteArray, remote: ByteArray): ByteArray? {
    val ours = strictText(local) ?: return null
    val theirs = strictText(remote) ?: return null
    val merged = mergeManagedText(kind, base?.let(::strictText), ours, theirs) ?: return null
    return if (merged == theirs) remote else merged.toByteArray(Charsets.UTF_8)
}

fun mergeManagedFanote(kind: ManagedKind, base: FanoteBase?, local: ByteArray, remote: ByteArray, nowMs: Long): ByteArray? = try {
    mergeManagedFanoteOrThrow(kind, base, local, remote, nowMs)
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

private fun mergeManagedFanoteOrThrow(kind: ManagedKind, stored: FanoteBase?, local: ByteArray, remote: ByteArray, nowMs: Long): ByteArray? {
    if (local.size > MAX_FANOTE_MERGE_BYTES || remote.size > MAX_FANOTE_MERGE_BYTES) return null
    val left = openFanote(local)
    val right = openFanote(remote)
    if (left.readOnly || right.readOnly || left.kind != right.kind) return null
    // Another note had the name before (a PDF that moved aside): the two lists have no common version.
    val base = stored?.takeIf { it.kind == right.manifest.kind }
    val leftPrints = fingerprintsOf(left)
    val rightPrints = fingerprintsOf(right)
    val replace = LinkedHashMap<String, ByteArray>()
    for (name in leftPrints.keys + rightPrints.keys + base?.fingerprints?.keys.orEmpty()) {
        if (name == ENTRY_NOTE_MD) continue
        val mine = leftPrints[name]
        val theirs = rightPrints[name]
        val before = base?.fingerprints?.get(name)
        if (mine == theirs || (base != null && mine == before)) continue
        if (base == null || theirs != before || mine == null) return null
        replace[name] = left.read(name)
    }
    val note = mergeManagedNote(kind, base?.texts?.get(ENTRY_NOTE_MD), left.read(ENTRY_NOTE_MD), right.read(ENTRY_NOTE_MD)) ?: return null
    replace[ENTRY_NOTE_MD] = note
    return replaceFanoteEntries(remote, replace, right.manifest.generator, isoMillis(nowMs)) ?: remote
}

/**
 * The list [current] (what the apps show) with the entries of [old], a second file of the same list, taken in. There is no
 * common version, so nothing counts as deleted. An event [current] holds already as the second one of a differing pair is
 * not added again, so this can run as often as it likes. Returns [current] itself when it holds everything, null when
 * the merge is not certain.
 */
fun uniteManagedLists(kind: ManagedKind, old: ByteArray, current: ByteArray): ByteArray? = try {
    if (kind == ManagedKind.CALENDAR) withoutStandardCalendars(old, current).let { mergeManagedNote(kind, eventsTakenIn(it, current)?.encodeToByteArray(), it, current) }
    else mergeManagedNote(kind, null, old, current)
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

/** [local], a list with entries, lacks some that [server] has, and no mark says that they were deleted (only tasks have marks). */
fun lacksRowsOf(local: ByteArray, server: ByteArray, path: String): Boolean {
    val kind = managedKindOfPath(path) ?: return false
    val (mine, deleted) = entryIds(kind, path, local) ?: return true
    return mine.isNotEmpty() && entryIds(kind, path, server)?.let { (theirs, _) -> theirs.any { it !in mine && it !in deleted } } == true
}

/** The ids of the entries of the list at [path], and those marked as deleted (only tasks have marks); null when it cannot be read. */
private fun entryIds(kind: ManagedKind, path: String, bytes: ByteArray): Pair<Set<String>, Set<String>>? = try {
    entryIds(kind, if (ch.fasrv.fanotes.vault.isFanotePath(path)) openFanote(bytes).read(ENTRY_NOTE_MD) else bytes)
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

private fun entryIds(kind: ManagedKind, text: ByteArray): Pair<Set<String>, Set<String>>? =
    when (val document = strictText(text)?.let { readSide(kind, it) }?.document) {
        is HomeworkDocument -> document.tasks.mapTo(HashSet()) { it.id } to document.deletedTasks.mapTo(HashSet()) { it.id }
        is CalendarDocument -> document.events.mapTo(HashSet()) { it.id } to emptySet()
        else -> null
    }

/**
 * Whether [local], the list at [path], was written anew: it holds none of the entries of [common], the text of the version
 * both devices had. One that holds any of them is that list, also when the user had renamed or trashed it and put it back,
 * and what it lacks was deleted from it. True as well for a list without entries, and without a common version that can be
 * read: then nothing may count as deleted. Null when [local] cannot be read. The calendars themselves are no entries, and an event the app puts into every calendar
 * again under the same id (of a task, or of an exam) says nothing either.
 */
fun isListWrittenAnew(kind: ManagedKind, path: String, common: ByteArray?, local: ByteArray): Boolean? {
    val now = if (local.isEmpty()) emptySet() else entryIds(kind, path, local)?.first ?: return null
    val before = common?.let { text -> try { entryIds(kind, text) } catch (_: Exception) { null } }?.first ?: return true
    return now.none { it in before && !(kind == ManagedKind.CALENDAR && comesBackByItself(it)) }
}

private fun comesBackByItself(eventId: String) = ch.fasrv.fanotes.desk.isHomeworkEventId(eventId) || eventId.startsWith("schulnetz-")

/** A task both lists have with different content and no time that says which one is later: the merge would drop one of them. */
private fun undecidedTask(kind: ManagedKind, local: ByteArray, server: ByteArray): Boolean {
    if (kind != ManagedKind.HOMEWORK) return false
    fun tasks(bytes: ByteArray) = (strictText(bytes)?.let { readSide(kind, it) }?.document as? HomeworkDocument)?.tasks.orEmpty()
    val theirs = tasks(server).associateBy { it.id }
    return tasks(local).any { mine ->
        val other = theirs[mine.id] ?: return@any false
        val (at, otherAt) = parseHomeworkInstant(mine.updatedAt) to parseHomeworkInstant(other.updatedAt)
        mine.copy(createdAt = "", updatedAt = "", extra = emptyMap()) != other.copy(createdAt = "", updatedAt = "", extra = emptyMap()) && (at == null || otherAt == null || at == otherAt)
    }
}

/**
 * [server], the account's list at [path], with the entries of [local], a list written anew under the same name. An entry
 * [local] lacks is not deleted. Returns [server] itself when it holds everything, also for an empty or blank [local]; null
 * when it is not certain (a damaged list, another note, a drawing or picture only [local] has, a task that differs with no
 * later change on either side).
 *
 * The same id with different content: a task is taken from the side that changed it later, an event is kept twice.
 */
fun takeListInto(kind: ManagedKind, path: String, local: ByteArray, server: ByteArray, nowMs: Long): ByteArray? = try {
    if (local.isEmpty()) server
    else if (!ch.fasrv.fanotes.vault.isFanotePath(path)) if (undecidedTask(kind, local, server)) null else uniteManagedLists(kind, local, server)
    else if (local.size > MAX_FANOTE_MERGE_BYTES || server.size > MAX_FANOTE_MERGE_BYTES) null
    else {
        val mine = openFanote(local)
        val theirs = openFanote(server)
        val held = fingerprintsOf(theirs)
        if (mine.readOnly || theirs.readOnly || mine.kind != theirs.kind || fingerprintsOf(mine).any { (name, print) -> name != ENTRY_NOTE_MD && held[name] != print }) null
        else {
            val before = theirs.read(ENTRY_NOTE_MD)
            val new = mine.read(ENTRY_NOTE_MD)
            val after = if (undecidedTask(kind, new, before)) null else uniteManagedLists(kind, new, before)
            if (after == null || after === before) after?.let { server }
            else replaceFanoteEntries(server, mapOf(ENTRY_NOTE_MD to after), theirs.manifest.generator, isoMillis(nowMs)) ?: server
        }
    }
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

/**
 * [old] without the calendars every new list starts with. They are no edit: one that [current] has under the same id, perhaps
 * renamed by the user, stays as it is there, and one the user deleted comes back only for an event that is in it.
 */
private fun withoutStandardCalendars(old: ByteArray, current: ByteArray): ByteArray {
    val side = readSide(ManagedKind.CALENDAR, strictText(old) ?: return old) ?: return old
    val mine = side.document as CalendarDocument
    val around = side.around ?: return old
    val held = (readSide(ManagedKind.CALENDAR, strictText(current) ?: return old)?.takeIf { !it.empty }?.document as? CalendarDocument ?: return old).calendars
    val standard = emptyCalendar().calendars.toSet()
    val used = mine.events.mapTo(HashSet()) { it.calendarId }
    val calendars = mine.calendars.mapNotNull { calendar ->
        if (calendar !in standard) calendar else held.firstOrNull { it.id == calendar.id } ?: calendar.takeIf { it.id in used }
    }.ifEmpty { held }
    if (calendars == mine.calendars) return old
    val text = serializeCalendarMarkdown(mine.copy(calendars = calendars))
    val block = locateEmbeddedJsonComment(text, ManagedKind.CALENDAR.marker) ?: return old
    return (around.before + text.substring(block.start, block.end) + around.after).encodeToByteArray()
}

/** The events of [old] that [current] has beside its own version of them (id `ID-2`, ...), as a list; null without any. */
private fun eventsTakenIn(old: ByteArray, current: ByteArray): String? {
    val mine = readSide(ManagedKind.CALENDAR, strictText(old) ?: return null)?.document as? CalendarDocument ?: return null
    val held = (readSide(ManagedKind.CALENDAR, strictText(current) ?: return null)?.document as? CalendarDocument ?: return null).events.associateBy { it.id }
    val taken = mine.events.filter { event ->
        held[event.id].let { it != null && it != event } &&
            generateSequence(2) { it + 1 }.map { held["${event.id.take(70)}-$it"] }.takeWhile { it != null }.any { it?.copy(id = event.id) == event }
    }
    if (taken.isEmpty()) return null
    val used = taken.mapTo(HashSet()) { it.calendarId }
    return serializeCalendarMarkdown(CalendarDocument(mine.calendars.filter { it.id in used }, taken))
}
