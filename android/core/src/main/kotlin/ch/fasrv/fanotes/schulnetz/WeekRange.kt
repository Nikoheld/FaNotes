package ch.fasrv.fanotes.schulnetz

import java.time.Instant
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlin.math.abs

/** Near weeks refresh on the existing sync. Far weeks wait a day, and only one of them per sync. */
const val WEEK_ADJACENT_MS = 30L * 60L * 1000L
const val WEEK_FAR_MS = 24L * 60L * 60L * 1000L
const val WEEK_CAP = 48

/** Mondays tried on each side when the page has no start or end. Not a school year. */
const val WEEK_PROBE = 4

/** Far weeks beyond that horizon loaded on one sync, so a refresh is not one week per day. */
const val WEEK_BATCH = 8

data class WeekSpan(val start: LocalDate, val end: LocalDate)

data class WeekPlan(val fetch: List<LocalDate>, val fetchIcal: Boolean)

data class EventWindow(val min: LocalDate, val max: LocalDate, val wide: Boolean)

fun weekMonday(day: LocalDate): LocalDate =
    day.with(java.time.temporal.TemporalAdjusters.previousOrSame(java.time.DayOfWeek.MONDAY))

fun eventDate(start: String): LocalDate? {
    val iso = Regex("""(\d{4}-\d{2}-\d{2})""").find(start)?.groupValues?.get(1)
    if (iso != null) return runCatching { LocalDate.parse(iso) }.getOrNull()
    val swiss = Regex("""(\d{1,2})\.(\d{1,2})\.(\d{4})""").find(start) ?: return null
    return runCatching {
        LocalDate.of(swiss.groupValues[3].toInt(), swiss.groupValues[2].toInt(), swiss.groupValues[1].toInt())
    }.getOrNull()
}

fun weekMondayKey(start: String): String? = eventDate(start)?.let { weekMonday(it).toString() }

fun mondaysBetween(start: LocalDate, end: LocalDate): List<LocalDate> {
    if (end.isBefore(start)) return emptyList()
    val last = weekMonday(end)
    val out = mutableListOf<LocalDate>()
    var monday = weekMonday(start)
    while (!monday.isAfter(last) && out.size < 520) {
        out += monday
        monday = monday.plusDays(7)
    }
    return out
}

fun capMondays(mondays: List<LocalDate>, today: LocalDate): List<LocalDate> {
    val unique = mondays.map { weekMonday(it) }.distinct().sorted()
    if (unique.size <= WEEK_CAP) return unique
    val anchor = weekMonday(today)
    return unique.sortedWith(compareBy<LocalDate> { abs(ChronoUnit.DAYS.between(anchor, it)) }.thenBy { it }).take(WEEK_CAP).sorted()
}

/** [WEEK_PROBE] past Mondays, the current Monday, and [WEEK_PROBE] future Mondays. */
fun probeMondays(today: LocalDate): List<LocalDate> {
    val current = weekMonday(today)
    return (-WEEK_PROBE..WEEK_PROBE).map { current.plusWeeks(it.toLong()) }
}

/**
 * Stamps that prove a scheduler read.
 * A legacy file has [weekFetched] without [weekRead]. Those stamps count only
 * for weeks that already contain a lesson, so an iCal coverage mark is not
 * treated as a loaded timetable.
 */
fun confirmedLessonStamps(
    events: List<AgendaEvent>,
    weekFetched: Map<String, String>,
    weekRead: Map<String, String>,
): Map<String, String> {
    if (weekRead.isNotEmpty()) return weekRead
    if (weekFetched.isEmpty()) return emptyMap()
    val taught = events.asSequence().filter { it.isLesson() }.mapNotNull { weekMondayKey(it.start) }.toSet()
    return weekFetched.filterKeys { it in taught }
}

enum class WeekCoverage { LOADED, UNREAD }

/**
 * [LOADED] means this week's lessons were read, including a genuinely empty week.
 * [UNREAD] means the day must not be shown as free. Days outside a known school
 * span are [LOADED]: the source does not offer them.
 */
fun lessonWeekCoverage(snapshot: SchulnetzSnapshot, day: LocalDate, today: LocalDate): WeekCoverage {
    val monday = weekMonday(day)
    val key = monday.toString()
    if (key in snapshot.partialWeeks) return WeekCoverage.UNREAD
    if (key in snapshot.weekRead) return WeekCoverage.LOADED
    if (snapshot.events.any { it.isLesson() && weekMondayKey(it.start) == key }) return WeekCoverage.LOADED
    val spanStart = runCatching { LocalDate.parse(snapshot.weekSpanStart) }.getOrNull()
    val spanEnd = runCatching { LocalDate.parse(snapshot.weekSpanEnd) }.getOrNull()
    if (spanStart != null && spanEnd != null && !spanEnd.isBefore(spanStart)) {
        val first = weekMonday(spanStart)
        val last = weekMonday(spanEnd)
        if (monday.isBefore(first) || monday.isAfter(last)) return WeekCoverage.LOADED
        return WeekCoverage.UNREAD
    }
    val distance = abs(ChronoUnit.DAYS.between(weekMonday(today), monday)) / 7
    return if (distance <= WEEK_PROBE.toLong()) WeekCoverage.UNREAD else WeekCoverage.LOADED
}

/** True when the planner week title should say “this week”. A later week keeps its own dates. */
fun plannerWeekIsCurrent(day: LocalDate, today: LocalDate): Boolean = weekMonday(day) == weekMonday(today)

/**
 * The next school days have no scheduler read yet.
 * A snapshot that has never been fetched stays false, so the widget keeps its ordinary empty line.
 */
fun upcomingTimetableUnread(snapshot: SchulnetzSnapshot, today: LocalDate, horizonDays: Int = 14): Boolean {
    if (snapshot.fetchedAt.isBlank() && snapshot.events.isEmpty() && snapshot.weekRead.isEmpty() && snapshot.weekSpanStart.isBlank()) return false
    val limit = horizonDays.coerceIn(0, 21)
    for (offset in 0 until limit) {
        val day = today.plusDays(offset.toLong())
        if (day.dayOfWeek.value >= 6) continue
        if (lessonWeekCoverage(snapshot, day, today) == WeekCoverage.UNREAD) return true
    }
    return false
}

/** Weeks whose lessons are appearing after a legacy stamp that never read the scheduler. Notifications for those rows stay quiet. */
fun legacyBackfillWeeks(previous: SchulnetzSnapshot, next: SchulnetzSnapshot): Set<String> {
    if (next.weekRead.isEmpty()) return emptySet()
    return next.weekRead.keys.filter { week -> week !in previous.weekRead && week in previous.weekFetched }.toSet()
}

/**
 * Weeks the page actually offers. A missing limit stays null: callers then
 * probe a few future weeks and do not invent a school year.
 */
fun parseWeekSpan(html: String): WeekSpan? {
    val scriptStart = limitDate(html, "start")
    val scriptEnd = limitDate(html, "end")
    if (scriptStart != null && scriptEnd != null && !scriptEnd.isBefore(scriptStart)) return WeekSpan(scriptStart, scriptEnd)
    val min = dataDate(html, "min")
    val max = dataDate(html, "max")
    if (min != null && max != null && !max.isBefore(min)) return WeekSpan(min, max)
    return semesterSpan(html)
}

/**
 * The semester Schulnetz 5.14 offers on Stundenplan and Prüfungsplan, which it never states as
 * limit_start/limit_end: the grid view `from`/`to` (to is exclusive), the wp_date/grid_date
 * templates, the "Folgesemester" guard date (exclusive) and the Wochenplan "Zeitraum" inputs.
 */
fun semesterSpan(html: String): WeekSpan? {
    fun iso(value: String?) = value?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
    fun dotted(value: String?) = value?.let { runCatching { LocalDate.parse(it, java.time.format.DateTimeFormatter.ofPattern("d.M.yyyy")) }.getOrNull() }
    val grid = Regex("""createGridView\(\{[\s\S]{0,4000}?from\s*:\s*new\s+Date\(\s*["'](\d{4}-\d{2}-\d{2})["']\s*\)\s*,\s*to\s*:\s*new\s+Date\(\s*["'](\d{4}-\d{2}-\d{2})["']\s*\)""").find(html)
    val template = Regex("""day_date\(\s*new\s+Date\(\s*["'](\d{4}-\d{2}-\d{2})["']\s*\)\s*\)[\s\S]{0,160}?day_date\(\s*scheduler\.date\.add\(\s*new\s+Date\(\s*["'](\d{4}-\d{2}-\d{2})["']\s*\)\s*,\s*-1\s*,\s*["']day["']""").find(html)
    val guard = Regex("""if\s*\(\s*["'](\d{4}-\d{2}-\d{2})["']\s*<\s*max_date\s*\)""").find(html)
    val from = Regex("""id\s*=\s*["']zeitraum_von["'][^>]*?value\s*=\s*["'](\d{1,2}\.\d{1,2}\.\d{4})["']""").find(html)
    val to = Regex("""id\s*=\s*["']zeitraum_bis["'][^>]*?value\s*=\s*["'](\d{1,2}\.\d{1,2}\.\d{4})["']""").find(html)
    val start = iso(grid?.groupValues?.get(1)) ?: iso(template?.groupValues?.get(1)) ?: dotted(from?.groupValues?.get(1))
    val end = iso(grid?.groupValues?.get(2))?.minusDays(1)
        ?: iso(template?.groupValues?.get(2))?.minusDays(1)
        ?: dotted(to?.groupValues?.get(1))
        ?: iso(guard?.groupValues?.get(1))?.minusDays(1)
    if (start == null || end == null || end.isBefore(start)) return null
    return WeekSpan(start, end)
}

fun spanOfEvents(events: List<AgendaEvent>): WeekSpan? {
    val days = events.mapNotNull { eventDate(it.start) }
    if (days.isEmpty()) return null
    return WeekSpan(days.min(), days.max())
}

fun planWeekFetches(
    mondays: List<LocalDate>,
    fetchedAt: Map<String, String>,
    icalFetchedAt: String,
    now: Instant,
    today: LocalDate,
    icalAvailable: Boolean,
    /** Weeks read without a lesson. Up to [WEEK_PROBE] weeks ahead they are checked again on the short cadence. */
    emptyWeeks: Set<String> = emptySet(),
    /** Weeks asked for but never confirmed as read. They are asked again on the short cadence. */
    unreadWeeks: Set<String> = emptySet(),
): WeekPlan {
    val current = weekMonday(today)
    val probing = mondays.isEmpty()
    val universe = capMondays(if (probing) probeMondays(today) else mondays, today)
    val due = mutableListOf<LocalDate>()
    val beyond = mutableListOf<LocalDate>()
    for (monday in universe) {
        val distance = abs(ChronoUnit.DAYS.between(current, monday)) / 7
        val stamp = fetchedAt[monday.toString()]
        val wanted = when {
            monday == current -> true
            stamp.isNullOrBlank() -> true
            distance <= 1 || monday.toString() in unreadWeeks ||
                (monday > current && distance <= WEEK_PROBE.toLong() && monday.toString() in emptyWeeks) -> stampAge(stamp, now) >= WEEK_ADJACENT_MS
            else -> stampAge(stamp, now) >= WEEK_FAR_MS
        }
        if (!wanted) continue
        if (distance <= WEEK_PROBE.toLong()) due += monday else beyond += monday
    }
    // Oldest attempt first; among equals the coming weeks before past ones, nearest first.
    beyond.sortedWith(
        compareBy<LocalDate> { fetchedAt[it.toString()].orEmpty() }
            .thenBy { it.isBefore(current) }
            .thenBy { abs(ChronoUnit.DAYS.between(current, it)) },
    ).take(WEEK_BATCH).forEach { due += it }
    val first = fetchedAt.isEmpty() && icalFetchedAt.isBlank()
    val icalDue = icalAvailable && (first || stampAge(icalFetchedAt, now) >= WEEK_FAR_MS)
    return WeekPlan(due, fetchIcal = icalDue)
}

fun eventQueryWindow(
    spanStart: String,
    spanEnd: String,
    weekFetched: Map<String, String>,
    icalFetchedAt: String,
    today: LocalDate,
    now: Instant,
): EventWindow {
    val nearMin = today.minusDays(7)
    val nearMax = today.plusDays(21)
    val start = runCatching { LocalDate.parse(spanStart) }.getOrNull()
    val end = runCatching { LocalDate.parse(spanEnd) }.getOrNull()
    if (start == null || end == null || end.isBefore(start)) return EventWindow(nearMin, nearMax, wide = false)
    val current = weekMonday(today)
    val far = mondaysBetween(start, end).filter { abs(ChronoUnit.DAYS.between(current, it)) / 7 > 1 }
    val icalFresh = icalFetchedAt.isNotBlank() && stampAge(icalFetchedAt, now) < WEEK_FAR_MS
    val missingFar = far.any { it.toString() !in weekFetched }
    val staleFar = far.any { monday ->
        val stamp = weekFetched[monday.toString()] ?: return@any false
        stampAge(stamp, now) >= WEEK_FAR_MS
    }
    val wide = missingFar || (staleFar && !icalFresh)
    return if (wide) EventWindow(start, end, wide = true) else EventWindow(nearMin, nearMax, wide = false)
}

/** Weeks present on the new snapshot that the previous one had never stored. Empty when the snapshot has no week stamps, so older diffs stay unchanged. */
fun introducedWeeks(previous: SchulnetzSnapshot, next: SchulnetzSnapshot): Set<String> {
    if (next.weekFetched.isEmpty()) return emptySet()
    val known = if (previous.weekFetched.isNotEmpty()) {
        previous.weekFetched.keys
    } else {
        (previous.events + previous.exams).mapNotNull { weekMondayKey(it.start) }.toSet()
    }
    return next.weekFetched.keys - known
}

/** Replace lessons in refreshed weeks. Appointments in those weeks stay, and every other week stays. */
fun overlayLessons(previous: List<AgendaEvent>, incoming: List<AgendaEvent>, refreshed: Set<String>): List<AgendaEvent> {
    if (refreshed.isEmpty()) return previous
    val kept = previous.filter { event ->
        val monday = weekMondayKey(event.start)
        monday !in refreshed || (!event.isLesson() && !event.isExamLike())
    }
    val added = incoming.filter { event -> event.isLesson() && weekMondayKey(event.start) in refreshed }
    return kept + added
}

fun overlayDated(previous: List<AgendaEvent>, incoming: List<AgendaEvent>, refreshed: Set<String>): List<AgendaEvent> {
    if (refreshed.isEmpty()) return previous
    val kept = previous.filter { weekMondayKey(it.start) !in refreshed }
    val added = incoming.filter { weekMondayKey(it.start) in refreshed }
    return kept + added
}

fun applyEventWindow(previous: List<AgendaEvent>, incoming: List<AgendaEvent>, minDay: String, maxDay: String): List<AgendaEvent> {
    val min = runCatching { LocalDate.parse(minDay) }.getOrNull() ?: return previous
    val max = runCatching { LocalDate.parse(maxDay) }.getOrNull() ?: return previous
    fun inside(event: AgendaEvent): Boolean {
        val day = eventDate(event.start) ?: return false
        return !day.isBefore(min) && !day.isAfter(max)
    }
    return previous.filterNot(::inside) + incoming.filter(::inside)
}

fun stampWeeks(previous: Map<String, String>, minDay: String, maxDay: String, nowIso: String): Map<String, String> {
    val min = runCatching { LocalDate.parse(minDay) }.getOrNull() ?: return previous
    val max = runCatching { LocalDate.parse(maxDay) }.getOrNull() ?: return previous
    val out = previous.toMutableMap()
    for (monday in mondaysBetween(min, max)) out[monday.toString()] = nowIso
    return out
}

/**
 * Merges [incoming] into [base] by identity: an incoming entry replaces the base entry with the same
 * identity, new ones are appended. Schulnetz reuses a lesson id in every week (the live timetable had
 * 43 ids for 669 lessons), so a lesson's identity is its id and its start; an id alone would keep
 * only the first week's lesson and drop every later one.
 */
fun mergeById(base: List<AgendaEvent>, incoming: List<AgendaEvent>): List<AgendaEvent> = mergeBy(base, incoming, ::mergeKey)

/**
 * Merges exam lists like [mergeById], but a scheduler id ([positionalScheduleId]) only names an exam
 * together with its start: by id alone, exam 1 of one week replaced exam 1 of every other week.
 * Server mirror: carryTimetableExams (schulnetz-logic.mjs).
 */
fun mergeExamsById(base: List<AgendaEvent>, incoming: List<AgendaEvent>): List<AgendaEvent> =
    mergeBy(base, incoming) { event -> if (positionalScheduleId(event)) "${cleanSchulnetzText(event.id)}|${event.start}" else event.id }

/**
 * A bare number is a scheduler id: the entry's position in one week's answer (0, 1, 2… again every
 * week, and the class overview counts separately from the timetable). Any other id (an iCal UID, a
 * REST id) is the exam's own. Server mirror: positionalScheduleId (schulnetz-logic.mjs).
 */
fun positionalScheduleId(event: AgendaEvent): Boolean = cleanSchulnetzText(event.id).let { it.isNotEmpty() && it.all(Char::isDigit) }

private fun mergeBy(base: List<AgendaEvent>, incoming: List<AgendaEvent>, keyOf: (AgendaEvent) -> String): List<AgendaEvent> {
    if (incoming.isEmpty()) return base
    val incomingByKey = incoming.associateBy(keyOf)
    val seen = mutableSetOf<String>()
    val out = mutableListOf<AgendaEvent>()
    for (event in base) {
        val key = keyOf(event)
        if (!seen.add(key)) continue
        out += incomingByKey[key] ?: event
    }
    for (event in incoming) if (seen.add(keyOf(event))) out += event
    return out
}

private fun mergeKey(event: AgendaEvent): String = if (event.isLesson()) "lesson|${event.id}|${event.start}" else event.id

fun schedulerBodyUsable(body: String): Boolean {
    val trimmed = body.trim()
    return trimmed.isNotEmpty() && (trimmed.contains("<data") || trimmed.contains("<event"))
}

/** An empty `<data></data>` body is readable but not a timetable. It must not wipe the week. */
fun schedulerWeekLoaded(body: String): Boolean =
    schedulerBodyUsable(body) && Regex("""(?i)<event""").containsMatchIn(body)

fun icalBodyUsable(body: String): Boolean = body.contains("BEGIN:VCALENDAR")

private fun stampAge(stamp: String?, now: Instant): Long {
    if (stamp.isNullOrBlank()) return Long.MAX_VALUE
    val then = runCatching { Instant.parse(stamp) }.getOrNull() ?: return Long.MAX_VALUE
    return now.toEpochMilli() - then.toEpochMilli()
}

private fun limitDate(html: String, which: String): LocalDate? {
    val constructed = Regex(
        """scheduler\.config\.limit_$which\s*=\s*new\s+Date\(\s*(\d{4})\s*,\s*(\d{1,2})\s*,\s*(\d{1,2})""",
        RegexOption.IGNORE_CASE,
    ).find(html)
    if (constructed != null) {
        val year = constructed.groupValues[1].toIntOrNull() ?: return null
        val month = (constructed.groupValues[2].toIntOrNull() ?: return null) + 1
        val day = constructed.groupValues[3].toIntOrNull() ?: return null
        return runCatching { LocalDate.of(year, month, day) }.getOrNull()
    }
    val iso = Regex("""scheduler\.config\.limit_$which\s*=\s*["'](\d{4}-\d{2}-\d{2})["']""", RegexOption.IGNORE_CASE).find(html)
    return iso?.groupValues?.get(1)?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
}

private fun dataDate(html: String, which: String): LocalDate? {
    val match = Regex("""data-$which-date\s*=\s*["'](\d{4}-\d{2}-\d{2})["']""", RegexOption.IGNORE_CASE).find(html) ?: return null
    return runCatching { LocalDate.parse(match.groupValues[1]) }.getOrNull()
}
