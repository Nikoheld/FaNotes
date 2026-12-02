package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.TreeMap

/*
 * Account statistics: what a device recorded about the user's own work (time on a note, words typed, pen strokes,
 * pen time, notes opened per day), one synced file per device: `.fanotes/stats/<device>.json`. Each device writes
 * only its own file, every client shows the sum. The files are end-to-end encrypted like every vault file.
 * Port of `fanotes/src/lib/accountStats.ts`; format and rules in `fanotes/docs/STATISTICS.md`. Keep both in step.
 */

const val ACCOUNT_STATS_FORMAT = "fanotes-account-stats"
const val ACCOUNT_STATS_VERSION = 1
const val ACCOUNT_STATS_DIR = ".fanotes/stats"
const val ACCOUNT_STATS_DAILY_DAYS = 731
const val ACCOUNT_STATS_MAX_NOTES = 1500
const val ACCOUNT_STATS_MAX_BASE_NOTES = 2000
const val ACCOUNT_STATS_MAX_MOVES = 400
const val ACCOUNT_STATS_MAX_MONTHS = 600
const val ACCOUNT_STATS_MAX_BYTES = 2_000_000
private const val NO_SUBJECT = "Eingang"

/** t: ms on the page, k: typing ms, w: words typed, s: pen strokes, p: pen-down ms, o: notes opened (once per note and day). */
val COUNTER_KEYS = listOf("t", "k", "w", "s", "p", "o")
private const val T = 0
private const val W = 2
private const val S = 3
private const val P = 4
private const val O = 5

private val DEVICE = Regex("^[0-9a-z]{6,40}$")
private val DAY = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$")
private val MONTH = Regex("^\\d{4}-\\d{2}$")
private val STATS_FILE = Regex("^\\.fanotes/stats/([0-9a-z]{6,40})\\.json$")
private val NOTE_EXTENSION = Regex("\\.(?:md|markdown|famd|pdf|fanote)$", RegexOption.IGNORE_CASE)

fun isAccountStatsDevice(value: String?): Boolean = value != null && DEVICE.matches(value)
fun accountStatsPath(device: String) = "$ACCOUNT_STATS_DIR/$device.json"
fun deviceOfAccountStatsPath(path: String): String? = STATS_FILE.matchEntire(path)?.groupValues?.get(1)

private val JS_ISO = java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(java.time.ZoneOffset.UTC)

/** `Date.prototype.toISOString` (always with milliseconds), so both platforms write the same text. */
fun jsIsoString(ms: Long): String = JS_ISO.format(Instant.ofEpochMilli(ms))

fun localDayKey(ms: Long, zone: ZoneId = ZoneId.systemDefault()): String = Instant.ofEpochMilli(ms).atZone(zone).toLocalDate().toString()

private fun validDay(key: String): Boolean {
    val match = DAY.matchEntire(key) ?: return false
    val month = match.groupValues[2].toInt()
    val day = match.groupValues[3].toInt()
    return month in 1..12 && day in 1..31
}

/** 0 = Sunday, as `dwellByWeekday`. Lenient like JavaScript's Date for a day 31 in a short month. */
fun weekdayOfDay(key: String): Int {
    val parts = key.split('-').map { it.toInt() }
    val date = LocalDate.of(parts[0], parts[1], 1).plusDays((parts[2] - 1).toLong())
    return date.dayOfWeek.value % 7
}

private fun count(value: JsonValue?): Long {
    val number = (value as? JsonValue.Num)?.value ?: return 0
    return if (number.isFinite() && number > 0) minOf(Math.floor(number), 9_007_199_254_740_991.0).toLong() else 0
}

private fun countersOf(value: JsonValue.Obj?): LongArray = LongArray(6) { index -> count(value?.get(COUNTER_KEYS[index])) }
private fun hasCounts(counters: LongArray) = counters.any { it > 0 }
private fun weekOf(value: JsonValue?): LongArray {
    val items = (value as? JsonValue.Arr)?.items.orEmpty()
    return LongArray(7) { index -> count(items.getOrNull(index)) }
}
private fun num(value: Long) = jsonNumber(value.toDouble())
private fun weekJson(week: LongArray) = jsonArray(*week.map { num(it) }.toTypedArray())

/** Keeps unknown fields of [existing], adds [delta] to the known counters (zero counters are left out). */
private fun addInto(existing: JsonValue.Obj?, delta: LongArray): JsonValue.Obj {
    val target = JsonValue.Obj(LinkedHashMap(existing?.fields ?: linkedMapOf()))
    for ((index, key) in COUNTER_KEYS.withIndex()) {
        val next = count(target[key]) + delta[index].coerceAtLeast(0)
        if (next > 0) target.put(key, num(next)) else target.fields.remove(key)
    }
    return target
}

private fun cleanPath(value: String?): String? = value?.takeIf { it.isNotEmpty() && it.length <= 1024 && !it.contains('\u0000') }

data class AccountStatsMove(val from: String, val to: String, val day: String)

class AccountStatsBaseNote(val counters: LongArray, val lineage: String, val week: LongArray)
class AccountStatsBaseOther(val counters: LongArray, val week: LongArray)

class AccountStatsBase(
    val at: String,
    val from: String,
    val notes: TreeMap<String, AccountStatsBaseNote> = TreeMap(),
    val days: TreeMap<String, Long> = TreeMap(),
    val other: TreeMap<String, AccountStatsBaseOther> = TreeMap(),
    val extra: LinkedHashMap<String, JsonValue> = linkedMapOf(),
)

/** A parsed stats file; unknown fields (of the file and of each bucket) are kept for the next write. */
class AccountStatsDoc(
    val device: String,
    var kind: String,
    var updatedAt: String,
    val days: TreeMap<String, JsonValue.Obj> = TreeMap(),
    val months: TreeMap<String, JsonValue.Obj> = TreeMap(),
    val notes: TreeMap<String, JsonValue.Obj> = TreeMap(),
    val other: TreeMap<String, JsonValue.Obj> = TreeMap(),
    val moves: MutableList<AccountStatsMove> = mutableListOf(),
    var base: AccountStatsBase? = null,
    val extra: LinkedHashMap<String, JsonValue> = linkedMapOf(),
)

private val KNOWN_KEYS = setOf("format", "v", "device", "kind", "updatedAt", "days", "months", "notes", "other", "moves", "base")

fun emptyAccountStats(device: String, kind: String, nowMs: Long = System.currentTimeMillis()) =
    AccountStatsDoc(device, kind, jsIsoString(nowMs))

private fun parseBase(value: JsonValue.Obj?): AccountStatsBase? {
    if (value == null) return null
    val base = AccountStatsBase(value.string("at")?.take(40) ?: jsIsoString(0), value.string("from")?.take(40) ?: "")
    value.obj("notes")?.fields?.forEach { (path, raw) ->
        val obj = raw as? JsonValue.Obj ?: return@forEach
        if (cleanPath(path) == null) return@forEach
        base.notes[path] = AccountStatsBaseNote(countersOf(obj), obj.string("l")?.take(120) ?: "", weekOf(obj["wd"]))
    }
    value.obj("days")?.fields?.forEach { (day, raw) -> if (validDay(day) && count(raw) > 0) base.days[day] = count(raw) }
    value.obj("other")?.fields?.forEach { (name, raw) ->
        if (cleanPath(name) != null) base.other[name] = AccountStatsBaseOther(countersOf(raw as? JsonValue.Obj), weekOf((raw as? JsonValue.Obj)?.get("wd")))
    }
    for ((key, raw) in value.fields) if (key !in setOf("at", "from", "notes", "days", "other")) base.extra[key] = raw
    return base
}

/** Null for anything that is not a usable stats file: such a file is skipped, never fatal. */
fun parseAccountStats(text: String, expectedDevice: String? = null): AccountStatsDoc? {
    if (text.length > ACCOUNT_STATS_MAX_BYTES) return null
    val value = try { parseJson(text) as? JsonValue.Obj } catch (_: Exception) { null } ?: return null
    if (value.string("format") != ACCOUNT_STATS_FORMAT) return null
    val version = value.double("v") ?: return null
    if (!version.isFinite() || version < 1) return null
    val device = value.string("device")
    if (!isAccountStatsDevice(device)) return null
    if (expectedDevice != null && device != expectedDevice) return null
    val doc = AccountStatsDoc(device!!, value.string("kind")?.take(20) ?: "", value.string("updatedAt")?.take(40) ?: jsIsoString(0))
    value.obj("days")?.fields?.forEach { (day, raw) -> if (validDay(day) && raw is JsonValue.Obj) doc.days[day] = addInto(raw, LongArray(6)) }
    value.obj("months")?.fields?.forEach { (month, raw) ->
        if (!MONTH.matches(month) || raw !is JsonValue.Obj) return@forEach
        doc.months[month] = addInto(raw, LongArray(6)).put("wd", weekJson(weekOf(raw["wd"]))).put("a", num(count(raw["a"]) % (1L shl 31)))
    }
    value.obj("notes")?.fields?.forEach { (path, raw) ->
        if (cleanPath(path) == null || raw !is JsonValue.Obj) return@forEach
        val day = raw.string("d")?.takeIf { validDay(it) } ?: ""
        doc.notes[path] = addInto(raw, LongArray(6)).put("d", jsonString(day))
    }
    value.obj("other")?.fields?.forEach { (name, raw) -> if (cleanPath(name) != null && raw is JsonValue.Obj) doc.other[name] = addInto(raw, LongArray(6)) }
    value.array("moves")?.items?.forEach { raw ->
        val items = (raw as? JsonValue.Arr)?.items ?: return@forEach
        val from = cleanPath((items.getOrNull(0) as? JsonValue.Str)?.value)
        val to = cleanPath((items.getOrNull(1) as? JsonValue.Str)?.value)
        val day = (items.getOrNull(2) as? JsonValue.Str)?.value
        if (from != null && to != null && from != to && day != null && validDay(day)) doc.moves += AccountStatsMove(from, to, day)
    }
    while (doc.moves.size > ACCOUNT_STATS_MAX_MOVES) doc.moves.removeAt(0)
    doc.base = parseBase(value.obj("base"))
    for ((key, raw) in value.fields) if (key !in KNOWN_KEYS) doc.extra[key] = raw
    return doc
}

private fun countersJson(counters: LongArray, into: JsonValue.Obj = JsonValue.Obj()): JsonValue.Obj {
    for ((index, key) in COUNTER_KEYS.withIndex()) if (counters[index] > 0) into.put(key, num(counters[index]))
    return into
}

/** Sorted keys: two writes of the same numbers give the same bytes. Same shape as the desktop writes. */
fun serializeAccountStats(doc: AccountStatsDoc): String {
    val out = JsonValue.Obj(LinkedHashMap(doc.extra))
    out.put("format", jsonString(ACCOUNT_STATS_FORMAT))
    out.put("v", num(ACCOUNT_STATS_VERSION.toLong()))
    out.put("device", jsonString(doc.device))
    out.put("kind", jsonString(doc.kind))
    out.put("updatedAt", jsonString(doc.updatedAt))
    out.put("days", JsonValue.Obj(LinkedHashMap(doc.days)))
    out.put("months", JsonValue.Obj(LinkedHashMap(doc.months)))
    out.put("notes", JsonValue.Obj(LinkedHashMap(doc.notes)))
    out.put("other", JsonValue.Obj(LinkedHashMap(doc.other)))
    out.put("moves", JsonValue.Arr(doc.moves.map { jsonArray(jsonString(it.from), jsonString(it.to), jsonString(it.day)) }.toMutableList()))
    doc.base?.let { base ->
        val obj = JsonValue.Obj(LinkedHashMap(base.extra))
        obj.put("at", jsonString(base.at))
        obj.put("from", jsonString(base.from))
        val notes = JsonValue.Obj()
        for ((path, note) in base.notes) notes.put(path, countersJson(note.counters).put("l", jsonString(note.lineage)).put("wd", weekJson(note.week)))
        obj.put("notes", notes)
        val days = JsonValue.Obj()
        for ((day, value) in base.days) days.put(day, num(value))
        obj.put("days", days)
        val other = JsonValue.Obj()
        for ((name, row) in base.other) other.put(name, countersJson(row.counters).put("wd", weekJson(row.week)))
        obj.put("other", other)
        out.put("base", obj)
    }
    return out.stringify() + "\n"
}

data class AccountActivity(
    val path: String,
    val dwellMs: Long = 0,
    val typingMs: Long = 0,
    val wordsTyped: Long = 0,
    val strokes: Long = 0,
    val penMs: Long = 0,
    val opened: Boolean = false,
)

/** Books activity on a note into the device's own file. */
fun recordAccountActivity(doc: AccountStatsDoc, input: AccountActivity, atMs: Long, zone: ZoneId = ZoneId.systemDefault()): AccountStatsDoc {
    val path = cleanPath(input.path) ?: return doc
    val delta = longArrayOf(input.dwellMs, input.typingMs, input.wordsTyped, input.strokes, input.penMs, 0).map { it.coerceAtLeast(0) }.toLongArray()
    val day = localDayKey(atMs, zone)
    val note = doc.notes[path]
    val firstToday = note == null || note.string("d") != day
    if (firstToday && (input.opened || hasCounts(delta))) delta[O] = 1
    if (!hasCounts(delta)) return doc
    doc.days[day] = addInto(doc.days[day], delta)
    doc.notes[path] = addInto(note, delta).put("d", jsonString(day))
    doc.updatedAt = jsIsoString(atMs)
    return doc
}

/** A note or folder was renamed or moved on this device: own entries follow, the move is kept for the other devices'. */
fun recordAccountMove(doc: AccountStatsDoc, from: String, to: String, atMs: Long, zone: ZoneId = ZoneId.systemDefault()): AccountStatsDoc {
    val source = cleanPath(from) ?: return doc
    val target = cleanPath(to) ?: return doc
    if (source == target) return doc
    fun <V> rekey(map: TreeMap<String, V>, merge: (V, V) -> V) {
        for (key in map.keys.toList()) {
            val next = when {
                key == source -> target
                key.startsWith("$source/") -> target + key.substring(source.length)
                else -> continue
            }
            val value = map.remove(key)!!
            map[next] = map[next]?.let { merge(it, value) } ?: value
        }
    }
    rekey(doc.notes) { a, b ->
        val da = a.string("d") ?: ""
        val db = b.string("d") ?: ""
        addInto(a, countersOf(b)).put("d", jsonString(if (da > db) da else db))
    }
    doc.base?.let { base -> rekey(base.notes) { a, b -> if (a.counters[T] >= b.counters[T]) a else b } }
    doc.moves += AccountStatsMove(source, target, localDayKey(atMs, zone))
    while (doc.moves.size > ACCOUNT_STATS_MAX_MOVES) doc.moves.removeAt(0)
    return doc
}

fun subjectOfPath(path: String): String {
    val slash = path.indexOf('/')
    return if (slash > 0) path.substring(0, slash) else NO_SUBJECT
}

/** Folds old days into months and caps the note list, so the file stays small. */
fun compactAccountStats(doc: AccountStatsDoc, nowMs: Long, zone: ZoneId = ZoneId.systemDefault()): AccountStatsDoc {
    val cutoff = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate().minusDays(ACCOUNT_STATS_DAILY_DAYS.toLong()).toString()
    for (day in doc.days.keys.toList()) {
        if (day >= cutoff) continue
        val counters = countersOf(doc.days.remove(day))
        val month = day.substring(0, 7)
        val existing = doc.months[month]
        val week = weekOf(existing?.get("wd"))
        week[weekdayOfDay(day)] += counters[T]
        val mask = count(existing?.get("a")) or (1L shl (day.substring(8).toInt() - 1))
        doc.months[month] = addInto(existing, counters).put("wd", weekJson(week)).put("a", num(mask))
    }
    while (doc.months.size > ACCOUNT_STATS_MAX_MONTHS) {
        val oldest = doc.months.firstKey()
        val counters = countersOf(doc.months.remove(oldest))
        counters[O] = 0
        doc.other[NO_SUBJECT] = addInto(doc.other[NO_SUBJECT], counters)
    }
    if (doc.notes.size > ACCOUNT_STATS_MAX_NOTES) {
        val byAge = doc.notes.keys.sortedWith(compareBy<String> { doc.notes[it]?.string("d") ?: "" }.thenBy { it })
        for (path in byAge.take(doc.notes.size - ACCOUNT_STATS_MAX_NOTES)) {
            val counters = countersOf(doc.notes.remove(path))
            counters[O] = 0
            val subject = subjectOfPath(path)
            doc.other[subject] = addInto(doc.other[subject], counters)
        }
    }
    return doc
}

/* ---------- migration of the per-note page statistics ---------- */

/** The part of a `pageStats` record no device file holds yet (see `accounted` in accountStats.ts). */
fun legacyCounters(stats: JsonValue.Obj, wordsFromDocument: Boolean = false): LongArray {
    val typing = stats.obj("typing")
    val ink = stats.obj("ink")
    val document = stats.obj("document")
    val counters = longArrayOf(
        count(stats["dwellMs"]),
        count(typing?.get("ms")),
        if (wordsFromDocument) maxOf(count(typing?.get("wordsTyped")), count(document?.get("wordsAdded"))) else count(typing?.get("wordsTyped")),
        count(ink?.get("strokes")),
        count(ink?.get("penDownMs")),
        0,
    )
    stats.obj("accounted")?.let { stamp ->
        val limit = countersOf(stamp)
        for (index in 0 until 5) counters[index] = minOf(counters[index], limit[index])
    }
    return counters
}

/** The stamp a device puts on a `pageStats` record when it starts booking that note into its stats file. */
fun accountedStamp(stats: JsonValue.Obj, wordsFromDocument: Boolean = false): JsonValue.Obj {
    val copy = JsonValue.Obj(LinkedHashMap(stats.fields)).also { it.fields.remove("accounted") }
    val counters = legacyCounters(copy, wordsFromDocument)
    val out = JsonValue.Obj()
    for (index in 0 until 5) out.put(COUNTER_KEYS[index], num(counters[index]))
    return out
}

fun lineageOf(stats: JsonValue.Obj): String = "${stats.string("createdAt") ?: ""}|${stats.string("firstOpenedAt") ?: ""}".take(120)

fun buildAccountBaseline(
    entries: List<Pair<String, JsonValue.Obj>>,
    atMs: Long,
    from: String = "page-stats",
    wordsFromDocument: Boolean = false,
): AccountStatsBase {
    val rows = mutableListOf<Pair<String, AccountStatsBaseNote>>()
    val days = TreeMap<String, Long>()
    for ((path, stats) in entries) {
        if (cleanPath(path) == null) continue
        val counters = legacyCounters(stats, wordsFromDocument)
        val total = count(stats["dwellMs"])
        val week = weekOf(stats["dwellByWeekday"])
        val scale = if (total > 0) minOf(1.0, counters[T].toDouble() / total) else 0.0
        val scaled = LongArray(7) { Math.floor(week[it] * scale).toLong() }
        stats.array("activeDays")?.items?.mapNotNull { (it as? JsonValue.Str)?.value }?.toSet()?.forEach { day ->
            if (validDay(day)) days[day] = (days[day] ?: 0) + 1
        }
        if (!hasCounts(counters)) continue
        rows += path to AccountStatsBaseNote(counters, lineageOf(stats), scaled)
    }
    rows.sortWith(compareByDescending<Pair<String, AccountStatsBaseNote>> { it.second.counters[T] }.thenBy { it.first })
    val base = AccountStatsBase(jsIsoString(atMs), from)
    rows.forEachIndexed { index, (path, note) ->
        if (index < ACCOUNT_STATS_MAX_BASE_NOTES) {
            base.notes[path] = note
            return@forEachIndexed
        }
        val subject = subjectOfPath(path)
        val row = base.other.getOrPut(subject) { AccountStatsBaseOther(LongArray(6), LongArray(7)) }
        for (key in 0 until 6) row.counters[key] += note.counters[key]
        for (day in 0 until 7) row.week[day] += note.week[day]
    }
    for (day in days.keys.toList().dropLast(ACCOUNT_STATS_DAILY_DAYS).toList()) days.remove(day)
    base.days.putAll(days)
    return base
}

/* ---------- the sum over devices ---------- */

data class AccountTotals(
    val devices: Int,
    val deviceIds: List<String>,
    val dwellMs: Long,
    val typingMs: Long,
    val wordsTyped: Long,
    val strokes: Long,
    val penMs: Long,
    /** Sunday first. */
    val byWeekday: List<Long>,
    val opensByDay: Map<String, Long>,
    val activeDays: List<String>,
    /** Per note path (after renames): t, k, w, s, p, o. */
    val notes: Map<String, LongArray>,
    val other: Map<String, LongArray>,
)

private fun resolver(moves: List<AccountStatsMove>, exists: ((String) -> Boolean)?): (String, String) -> String {
    val ordered = moves.sortedBy { it.day }
    return resolve@{ path, lastDay ->
        var current = path
        var day = lastDay
        for (hop in 0 until 16) {
            if (exists?.invoke(current) == true) return@resolve current
            var next: String? = null
            var nextDay = day
            for (move in ordered) {
                if (move.day < day) continue
                if (current == move.from) {
                    next = move.to; nextDay = move.day
                } else if (current.startsWith("${move.from}/")) {
                    next = move.to + current.substring(move.from.length); nextDay = move.day
                }
            }
            if (next == null || next == current) break
            current = next
            day = nextDay
        }
        if (exists != null && !exists(current) && NOTE_EXTENSION.containsMatchIn(current)) {
            val stem = current.replace(NOTE_EXTENSION, "")
            for (extension in listOf(".md", ".markdown", ".famd", ".pdf", ".fanote")) if (exists("$stem$extension")) return@resolve "$stem$extension"
        }
        current
    }
}

/** The sum over every device file; imported history (baselines) counts once per note and lineage. */
fun mergeAccountStats(docs: List<AccountStatsDoc>, exists: ((String) -> Boolean)? = null): AccountTotals {
    val byDevice = LinkedHashMap<String, AccountStatsDoc>()
    for (doc in docs) {
        val known = byDevice[doc.device]
        if (known == null || known.updatedAt < doc.updatedAt) byDevice[doc.device] = doc
    }
    val list = byDevice.values.toList()
    val resolve = resolver(list.flatMap { it.moves }, exists)
    val all = LongArray(6)
    val week = LongArray(7)
    val opens = TreeMap<String, Long>()
    val active = sortedSetOf<String>()
    val notes = LinkedHashMap<String, LongArray>()
    val other = LinkedHashMap<String, LongArray>()
    fun add(target: LongArray, source: LongArray) { for (index in 0 until 6) target[index] += source[index] }
    fun addNote(path: String, counters: LongArray) = add(notes.getOrPut(path) { LongArray(6) }, counters)
    fun addOther(subject: String, counters: LongArray) = add(other.getOrPut(subject) { LongArray(6) }, counters)
    val baseNotes = LinkedHashMap<String, Pair<String, AccountStatsBaseNote>>()
    val baseDays = HashMap<String, Long>()
    val baseOther = LinkedHashMap<String, AccountStatsBaseOther>()
    for (doc in list) {
        for ((day, bucket) in doc.days) {
            val counters = countersOf(bucket)
            add(all, counters)
            week[weekdayOfDay(day)] += counters[T]
            if (counters[O] > 0) opens[day] = (opens[day] ?: 0) + counters[O]
            if (hasCounts(counters)) active += day
        }
        for ((month, bucket) in doc.months) {
            add(all, countersOf(bucket))
            weekOf(bucket["wd"]).forEachIndexed { index, value -> week[index] += value }
            val mask = count(bucket["a"])
            for (day in 1..31) if (mask and (1L shl (day - 1)) != 0L) active += "$month-${day.toString().padStart(2, '0')}"
        }
        for ((path, entry) in doc.notes) addNote(resolve(path, entry.string("d") ?: ""), countersOf(entry).also { it[O] = 0 })
        for ((subject, entry) in doc.other) addOther(subject, countersOf(entry).also { it[O] = 0 })
        doc.base?.let { base ->
            val baseDay = base.at.take(10)
            for ((path, note) in base.notes) {
                val resolved = resolve(path, if (validDay(baseDay)) baseDay else "")
                val key = "$resolved\u0000${note.lineage}"
                val known = baseNotes[key]?.second
                val better = known == null || note.counters[T] > known.counters[T] ||
                    (note.counters[T] == known.counters[T] && note.counters[W] + note.counters[S] + note.counters[P] > known.counters[W] + known.counters[S] + known.counters[P])
                if (better) baseNotes[key] = resolved to note
            }
            for ((day, value) in base.days) baseDays[day] = maxOf(baseDays[day] ?: 0, value)
            for ((subject, row) in base.other) {
                val known = baseOther[subject]
                if (known == null || row.counters[T] > known.counters[T]) baseOther[subject] = row
            }
        }
    }
    for ((path, note) in baseNotes.values) {
        val counters = note.counters.copyOf().also { it[O] = 0 }
        add(all, counters)
        addNote(path, counters)
        note.week.forEachIndexed { index, value -> week[index] += value }
    }
    for ((subject, row) in baseOther) {
        val counters = row.counters.copyOf().also { it[O] = 0 }
        add(all, counters)
        addOther(subject, counters)
        row.week.forEachIndexed { index, value -> week[index] += value }
    }
    for ((day, value) in baseDays) {
        opens[day] = (opens[day] ?: 0) + value
        active += day
    }
    return AccountTotals(
        devices = list.size,
        deviceIds = list.map { it.device }.sorted(),
        dwellMs = all[0],
        typingMs = all[1],
        wordsTyped = all[2],
        strokes = all[3],
        penMs = all[4],
        byWeekday = week.toList(),
        opensByDay = opens,
        activeDays = active.toList(),
        notes = notes,
        other = other,
    )
}

/** Adds a pending delta file (same device) into the stored file, before every write. */
fun applyPendingAccountStats(stored: AccountStatsDoc, pending: AccountStatsDoc): AccountStatsDoc {
    for (move in pending.moves) {
        val at = LocalDate.parse(move.day).atTime(12, 0).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
        recordAccountMove(stored, move.from, move.to, at)
    }
    val days = TreeMap<String, LongArray>()
    for ((day, bucket) in pending.days) days[day] = countersOf(bucket)
    for ((path, entry) in pending.notes) {
        val day = entry.string("d") ?: ""
        val dayCounters = days[day]
        if (count(entry["o"]) > 0 && stored.notes[path]?.string("d") == day && dayCounters != null && dayCounters[O] > 0) dayCounters[O] -= 1
    }
    for ((day, counters) in days) if (hasCounts(counters)) stored.days[day] = addInto(stored.days[day], counters)
    for ((path, entry) in pending.notes) {
        val known = stored.notes[path]
        val counters = countersOf(entry).also { it[O] = 0 }
        if (known == null && !hasCounts(counters)) continue
        val day = entry.string("d") ?: ""
        val knownDay = known?.string("d") ?: ""
        stored.notes[path] = addInto(known, counters).put("d", jsonString(if (knownDay > day) knownDay else day))
    }
    if (stored.base == null && pending.base != null) stored.base = pending.base
    if (pending.updatedAt > stored.updatedAt) stored.updatedAt = pending.updatedAt
    if (pending.kind.isNotEmpty()) stored.kind = pending.kind
    return stored
}

/** Empty, but still knowing which notes were counted as opened today. */
fun settledPendingAccountStats(pending: AccountStatsDoc, nowMs: Long, zone: ZoneId = ZoneId.systemDefault()): AccountStatsDoc {
    val next = emptyAccountStats(pending.device, pending.kind, nowMs)
    val today = localDayKey(nowMs, zone)
    for ((path, entry) in pending.notes) if (entry.string("d") == today) next.notes[path] = JsonValue.Obj().put("d", jsonString(today))
    return next
}

fun copyAccountStats(doc: AccountStatsDoc): AccountStatsDoc = parseAccountStats(serializeAccountStats(doc), doc.device)!!
