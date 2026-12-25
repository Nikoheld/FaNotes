package ch.fasrv.fanotes.desk

import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.UUID
import kotlin.math.max
import kotlin.math.round

/**
 * Calendar exchange shared with the desktop: iCalendar import and export,
 * homework mirrored onto the Hausaufgaben calendar, and in-app reminders.
 * Ports `icsCalendar.ts`, `homeworkCalendar.ts`, and `calendarReminders.ts`.
 */

private val WALL = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm")
private val STAMP = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmm'00'")
private val DATE_STAMP = DateTimeFormatter.ofPattern("yyyyMMdd")
private val UID_UNSAFE = Regex("[^\\w.-]")
private const val HOMEWORK_COLOR = "#e15b64"

const val HOMEWORK_CALENDAR_NAME = "Hausaufgaben"

fun homeworkEventId(taskId: String) = "hw:$taskId"

fun isHomeworkEventId(id: String) = id.startsWith("hw:")

data class CalendarReminder(
    val key: String,
    val title: String,
    val startsAt: String,
    val minutesUntil: Int,
)

data class IcsImportResult(
    val document: CalendarDocument,
    val added: Int,
    val updated: Int,
    val removed: Int,
)

fun importIcs(ics: String, calendarId: String): List<CalendarEvent> = importIcs(ics, calendarId, ZoneId.systemDefault())

internal fun importIcs(ics: String, calendarId: String, zone: ZoneId): List<CalendarEvent> =
    parseIcs(ics, calendarId, zone).events

/** Fold an ICS file into a calendar. The same UID updates in place and keeps its calendar. */
fun applyIcsImport(
    document: CalendarDocument,
    ics: String,
    calendarId: String,
    zone: ZoneId = ZoneId.systemDefault(),
): IcsImportResult {
    val parsed = parseIcs(ics, calendarId, zone)
    val cancelled = parsed.cancelledIds.toSet()
    val incoming = linkedMapOf<String, CalendarEvent>()
    for (event in parsed.events) {
        if (event.id !in cancelled) incoming[event.id] = event
    }
    var removed = 0
    var updated = 0
    val kept = mutableListOf<CalendarEvent>()
    for (event in document.events) {
        if (event.id in cancelled) {
            removed += 1
            continue
        }
        val next = incoming.remove(event.id)
        if (next == null) {
            // Overrides in a file without the series itself still skip those days in the stored series.
            val skipped = parsed.exceptions[event.id]
            kept += if (skipped != null && event.recurrence != "none") {
                event.copy(exceptionDates = (event.exceptionDates + skipped).distinct().take(400))
            } else {
                event
            }
            continue
        }
        updated += 1
        kept += next.copy(
            calendarId = event.calendarId,
            notePath = event.notePath.ifEmpty { next.notePath },
            exceptionDates = (event.exceptionDates + next.exceptionDates).distinct().take(400),
            extra = event.extra,
        )
    }
    val room = (2_000 - kept.size).coerceAtLeast(0)
    val added = incoming.values.take(room)
    return IcsImportResult(
        document = document.copy(events = kept + added),
        added = added.size,
        updated = updated,
        removed = removed,
    )
}

/** Our own export writes `<id>@fanotes`; that maps back to the original id so a re-import updates in place. */
private fun eventUid(lines: List<String>): String {
    val raw = field(lines, "UID").trim()
    val own = if (raw.endsWith(OWN_UID_SUFFIX)) raw.dropLast(OWN_UID_SUFFIX.length) else raw
    return own.replace(UID_UNSAFE, "").take(80)
}

private const val OWN_UID_SUFFIX = "@fanotes"

private data class ParsedIcs(
    val events: List<CalendarEvent>,
    val cancelledIds: List<String>,
    /** Instance days to skip per series UID (moved or cancelled single instances). */
    val exceptions: Map<String, List<String>>,
)

private fun overrideId(uid: String, day: String) = "${uid.take(60)}-r${day.replace("-", "")}"

private fun parseIcs(ics: String, calendarId: String, zone: ZoneId): ParsedIcs {
    val events = mutableListOf<CalendarEvent>()
    val cancelledIds = mutableListOf<String>()
    val exceptions = linkedMapOf<String, List<String>>()
    fun addException(uid: String, day: String) {
        exceptions[uid] = ((exceptions[uid] ?: emptyList()) + day).distinct()
    }
    for (lines in splitEvents(ics)) {
        val uid = eventUid(lines)
        val cancelled = field(lines, "STATUS").trim().equals("CANCELLED", ignoreCase = true)
        val startProp = property(lines, "DTSTART")
        val startZone = startProp?.params?.get("TZID")
        val recurrenceIdProp = property(lines, "RECURRENCE-ID")
        val instance = if (recurrenceIdProp != null && uid.isNotEmpty()) {
            parseIcsDate(recurrenceIdProp.value, zone, recurrenceIdProp.params["TZID"] ?: startZone)
        } else {
            null
        }
        val instanceDay = instance?.moment?.toLocalDate()?.toString()
        if (cancelled) {
            if (uid.isNotEmpty() && instanceDay != null) {
                // One cancelled instance of a series: skip that day, drop a moved copy of it, keep the series.
                addException(uid, instanceDay)
                cancelledIds += overrideId(uid, instanceDay)
            } else if (uid.isNotEmpty()) {
                cancelledIds += uid
            }
            continue
        }
        val summary = field(lines, "SUMMARY").trim().take(240)
        if (startProp == null || summary.isEmpty()) continue
        val start = parseIcsDate(startProp.value, zone, startZone) ?: continue
        val endProp = property(lines, "DTEND")
        val end = endProp?.let { parseIcsDate(it.value, zone, it.params["TZID"] ?: startZone) }
        val durationEnd = if (end == null) applyDuration(start.moment, start.allDay, field(lines, "DURATION")) else null
        val isOverride = uid.isNotEmpty() && instanceDay != null
        val rule = parseRule(if (isOverride) "" else field(lines, "RRULE"), start.moment)
        val built = eventFromRange(
            calendarId = calendarId,
            title = summary,
            start = start.moment,
            end = end?.moment ?: durationEnd ?: start.moment.plusDays(if (start.allDay) 1 else 0),
            allDay = start.allDay,
            location = field(lines, "LOCATION"),
            notes = field(lines, "DESCRIPTION"),
        )
        if (isOverride && instanceDay != null) {
            // A moved or edited instance: a separate one-off event, and the series skips the original day.
            addException(uid, instanceDay)
            events += built.copy(id = overrideId(uid, instanceDay))
            continue
        }
        val series = built.copy(
            id = uid.ifEmpty { built.id },
            recurrence = rule.recurrence,
            recurrenceUntil = null,
            exceptionDates = if (rule.recurrence == "none") emptyList() else exceptionDatesFrom(lines, zone),
            recurrenceInterval = if (rule.recurrence != "none" && rule.interval > 1) rule.interval else 0,
            recurrenceDays = rule.days,
            recurrenceMonthDays = rule.monthDays,
            recurrenceNthWeekdays = rule.nthWeekdays,
        )
        events += series.copy(recurrenceUntil = recurrenceUntilFor(rule, series, start.moment, zone, startZone))
    }
    val withSkips = events.map { event ->
        val skipped = exceptions[event.id]
        if (skipped != null && event.recurrence != "none") {
            event.copy(exceptionDates = (event.exceptionDates + skipped).distinct().take(400))
        } else {
            event
        }
    }
    return ParsedIcs(withSkips.take(2_000), cancelledIds, exceptions)
}

private val WEEKDAY_CODES = listOf("SU", "MO", "TU", "WE", "TH", "FR", "SA")

private data class IcsRule(
    val recurrence: String,
    val interval: Int,
    val days: List<Int>,
    val monthDays: List<Int>,
    val nthWeekdays: List<NthWeekday>,
    val count: Int,
    val untilRaw: String,
)

private val NTH_BYDAY = Regex("^([+-]?\\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$", RegexOption.IGNORE_CASE)

/**
 * Ordinal weekdays of a monthly rule: BYDAY=2MO, BYDAY=-1FR, or BYDAY=MO with BYSETPOS=2 (Outlook). A plain BYDAY
 * without an ordinal, or a BYSETPOS over several weekdays, is not an nth-weekday rule (desktop `nthWeekdaysFrom`).
 */
private fun nthWeekdaysFrom(byDay: String, bySetPos: String?): List<NthWeekday> {
    val setPos = bySetPos?.trim()?.takeIf { Regex("^[+-]?\\d+$").matches(it) }?.toIntOrNull()
    val tokens = byDay.split(',')
    if (setPos != null && tokens.size != 1) return emptyList()
    val entries = tokens.mapNotNull { token ->
        val match = NTH_BYDAY.matchEntire(token.trim()) ?: return@mapNotNull null
        val n = match.groupValues[1].takeIf { it.isNotEmpty() }?.toIntOrNull() ?: setPos ?: return@mapNotNull null
        NthWeekday(n, WEEKDAY_CODES.indexOf(match.groupValues[2].uppercase()))
    }
    return cleanNthWeekdays(entries)
}

/** RRULE parts the calendar keeps: FREQ, INTERVAL, BYDAY (weekly), BYMONTHDAY (monthly), COUNT, UNTIL. */
private fun parseRule(rule: String, start: LocalDateTime): IcsRule {
    val parts = linkedMapOf<String, String>()
    for (part in rule.split(';')) {
        val index = part.indexOf('=')
        if (index > 0) parts[part.substring(0, index).trim().uppercase()] = part.substring(index + 1).trim()
    }
    val freq = parts["FREQ"]?.lowercase()
    val recurrence = if (freq == "daily" || freq == "weekly" || freq == "monthly" || freq == "yearly") freq else "none"
    val interval = parts["INTERVAL"]?.toIntOrNull() ?: 1
    val count = parts["COUNT"]?.toIntOrNull() ?: 0
    var days = emptyList<Int>()
    if (recurrence == "weekly") {
        days = (parts["BYDAY"] ?: "").split(',')
            .map { token -> WEEKDAY_CODES.indexOf(token.trim().replace(Regex("^[+-]?\\d*"), "").uppercase()) }
            .filter { it >= 0 }.distinct().sorted()
        if (days.size == 1 && days[0] == start.dayOfWeek.value % 7) days = emptyList()
    }
    var monthDays = emptyList<Int>()
    val nthWeekdays = if (recurrence == "monthly") nthWeekdaysFrom(parts["BYDAY"].orEmpty(), parts["BYSETPOS"]) else emptyList()
    if (recurrence == "monthly" && nthWeekdays.isEmpty()) {
        monthDays = (parts["BYMONTHDAY"] ?: "").split(',')
            .mapNotNull { it.trim().toIntOrNull() }
            .filter { it in 1..31 }.distinct().sorted()
        if (monthDays.size == 1 && monthDays[0] == start.dayOfMonth) monthDays = emptyList()
    }
    return IcsRule(
        recurrence = recurrence,
        interval = if (interval in 1..999) interval else 1,
        days = days,
        monthDays = monthDays,
        nthWeekdays = nthWeekdays,
        count = if (count in 1..20_000) count else 0,
        untilRaw = parts["UNTIL"].orEmpty(),
    )
}

/**
 * Last day the series should show. A date-only UNTIL includes that whole day. A date-time UNTIL includes that day
 * only when the instance starts at or before that instant. COUNT counts instances of the real series.
 */
private fun recurrenceUntilFor(rule: IcsRule, event: CalendarEvent, start: LocalDateTime, zone: ZoneId, zoneName: String?): String? {
    if (rule.recurrence == "none") return null
    var untilKey: String? = null
    if (rule.untilRaw.isNotEmpty()) {
        val parsed = parseIcsDate(rule.untilRaw, zone, zoneName)
        if (parsed != null && parsed.allDay) {
            untilKey = parsed.moment.toLocalDate().toString()
        } else if (parsed != null) {
            val last = calendarLastInstanceOnOrBefore(event.copy(recurrenceUntil = null), parsed.moment)
            untilKey = (last?.toLocalDate() ?: start.toLocalDate().minusDays(1)).toString()
        }
    }
    var countKey: String? = null
    if (rule.count > 0) {
        calendarNthInstance(event.copy(recurrenceUntil = null), rule.count)?.let { countKey = it.toLocalDate().toString() }
    }
    return listOfNotNull(untilKey, countKey).minOrNull()
}

fun exportIcs(document: CalendarDocument, calendarId: String? = null): String {
    val events = document.events.filter { calendarId == null || it.calendarId == calendarId }
    val body = events.mapNotNull { event -> eventToIcs(event) }
    return (listOf("BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//FaNotes//Calendar//DE") + body + listOf("END:VCALENDAR", "")).joinToString("\n")
}

fun icsFileName(name: String): String {
    val cleaned = name.replace(Regex("""[^\p{L}\p{N}._-]+"""), "-").replace(Regex("""^-+|-+$"""), "").take(60)
    return "${cleaned.ifEmpty { "kalender" }}.ics"
}

/** Due homework becomes events on the Hausaufgaben calendar. Done tasks stay, marked with a check. */
fun applyHomeworkToCalendar(calendar: CalendarDocument, homework: HomeworkDocument): CalendarDocument {
    val hasDueTask = homework.tasks.any { !it.dueDate.isNullOrBlank() }
    val alreadyThere = calendar.calendars.any { it.name == HOMEWORK_CALENDAR_NAME } || calendar.events.any { isHomeworkEventId(it.id) }
    if (!hasDueTask && !alreadyThere) return calendar
    val withCalendar = ensureHomeworkCalendar(calendar)
    val calendarId = withCalendar.calendars.find { it.name == HOMEWORK_CALENDAR_NAME }?.id ?: return withCalendar
    val wanted = linkedMapOf<String, CalendarEvent>()
    for (task in homework.tasks) {
        val event = eventForTask(calendarId, task) ?: continue
        wanted[event.id] = event
    }
    val kept = withCalendar.events.filter { event -> !isHomeworkEventId(event.id) || wanted.containsKey(event.id) }
    var next = withCalendar.copy(events = kept)
    for (event in wanted.values) next = upsertEvent(next, event)
    return next
}

/** Events that start within the lead window while the app is open. */
fun dueReminders(document: CalendarDocument, now: ZonedDateTime, leadMinutes: Int = 15): List<CalendarReminder> {
    val from = now.minusSeconds(60)
    val to = now.plusMinutes(leadMinutes.toLong())
    val hidden = document.calendars.filter { !it.visible }.map { it.id }.toSet()
    return expandOccurrences(document, from, to)
        .filter { it.event.calendarId !in hidden }
        .filter { !it.event.allDay }
        .filter { !it.event.title.startsWith("✓ ") }
        .filter { !it.start.isBefore(from) && !it.start.isAfter(to) }
        .map { occurrence ->
            val minutes = Duration.between(now, occurrence.start).toMillis() / 60_000.0
            CalendarReminder(
                key = occurrence.key,
                title = occurrence.event.title,
                startsAt = occurrence.start.toInstant().toString(),
                minutesUntil = max(0, round(minutes).toInt()),
            )
        }
}

private data class IcsMoment(val moment: LocalDateTime, val allDay: Boolean)

private data class Occurrence(val event: CalendarEvent, val start: ZonedDateTime, val end: ZonedDateTime, val key: String)

private fun eventForTask(calendarId: String, task: HomeworkTask): CalendarEvent? {
    val day = task.dueDate?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: return null
    val title = if (task.done) "✓ ${task.title}" else task.title
    val dueTime = task.dueTime
    if (dueTime != null) {
        val parts = dueTime.split(':')
        val hours = parts.getOrNull(0)?.toLongOrNull() ?: 0L
        val minutes = parts.getOrNull(1)?.toLongOrNull() ?: 0L
        val start = day.atStartOfDay().plusHours(hours).plusMinutes(minutes)
        return eventFromRange(
            calendarId = calendarId,
            title = title,
            start = start,
            end = start.plusMinutes(45),
            allDay = false,
            notes = task.notes,
            notePath = HOMEWORK_NOTE_PATH,
        ).copy(id = homeworkEventId(task.id))
    }
    val start = day.atStartOfDay()
    return eventFromRange(
        calendarId = calendarId,
        title = title,
        start = start,
        end = start.plusDays(1),
        allDay = true,
        notes = task.notes,
        notePath = HOMEWORK_NOTE_PATH,
    ).copy(id = homeworkEventId(task.id))
}

private fun ensureHomeworkCalendar(document: CalendarDocument): CalendarDocument {
    if (document.calendars.any { it.name == HOMEWORK_CALENDAR_NAME }) return document
    return document.copy(
        calendars = document.calendars + CalendarDef("homework", HOMEWORK_CALENDAR_NAME, HOMEWORK_COLOR, visible = true),
    )
}

private fun upsertEvent(document: CalendarDocument, event: CalendarEvent): CalendarDocument {
    val exists = document.events.any { it.id == event.id }
    // Fields of the stored event that the caller does not know stay.
    val events = if (exists) document.events.map { if (it.id == event.id) event.copy(extra = it.extra + event.extra) else it } else document.events + event
    return document.copy(events = events)
}

private fun eventFromRange(
    calendarId: String,
    title: String,
    start: LocalDateTime,
    end: LocalDateTime,
    allDay: Boolean,
    location: String = "",
    notes: String = "",
    notePath: String = "",
): CalendarEvent {
    val endMoment = if (end.isAfter(start)) end else if (allDay) start.plusHours(24) else start.plusMinutes(30)
    val startText = if (allDay) start.toLocalDate().toString() else start.format(WALL)
    val endText = if (allDay) endMoment.toLocalDate().minusDays(1).toString() else endMoment.format(WALL)
    return CalendarEvent(
        id = UUID.randomUUID().toString(),
        calendarId = calendarId,
        title = title.ifBlank { "Neuer Termin" },
        start = startText,
        end = endText,
        allDay = allDay,
        location = location,
        notes = notes,
        notePath = notePath,
    )
}

private fun eventToIcs(event: CalendarEvent): String? {
    val start = storedMoment(event.start, event.allDay) ?: return null
    val end = storedMoment(event.end, event.allDay) ?: return null
    val endOut = if (event.allDay) end.plusDays(1) else end
    val dtStart = if (event.allDay) "DTSTART;VALUE=DATE:${endDate(start)}" else "DTSTART:${start.format(STAMP)}"
    val dtEnd = if (event.allDay) "DTEND;VALUE=DATE:${endDate(endOut)}" else "DTEND:${endOut.format(STAMP)}"
    val rule = ruleFor(event)
    return listOf(
        "BEGIN:VEVENT",
        "UID:${event.id}@fanotes",
        "SUMMARY:${icsEscape(event.title)}",
        dtStart,
        dtEnd,
        event.location.takeIf { it.isNotEmpty() }?.let { "LOCATION:${icsEscape(it)}" },
        event.notes.takeIf { it.isNotEmpty() }?.let { "DESCRIPTION:${icsEscape(it)}" },
        rule.takeIf { it.isNotEmpty() },
        event.exceptionDates.takeIf { event.recurrence != "none" && it.isNotEmpty() }
            ?.let { "EXDATE;VALUE=DATE:${it.joinToString(",") { day -> day.replace("-", "") }}" },
        "END:VEVENT",
    ).filterNotNull().joinToString("\n")
}

private fun storedMoment(value: String, allDay: Boolean): LocalDateTime? {
    if (allDay || Regex("""^\d{4}-\d{2}-\d{2}$""").matches(value.take(10)) && value.length == 10) {
        return runCatching { LocalDate.parse(value.take(10)).atStartOfDay() }.getOrNull()
    }
    return runCatching { LocalDateTime.parse(value.take(16), WALL) }.getOrNull()
}

private fun endDate(moment: LocalDateTime) = moment.format(DATE_STAMP)

private fun ruleFor(event: CalendarEvent): String {
    if (event.recurrence == "none") return ""
    val until = event.recurrenceUntil?.let { ";UNTIL=${it.replace("-", "")}" }.orEmpty()
    val interval = if (event.recurrenceInterval > 1) ";INTERVAL=${event.recurrenceInterval}" else ""
    val byDay = if (event.recurrence == "weekly" && event.recurrenceDays.isNotEmpty()) {
        ";BYDAY=${event.recurrenceDays.joinToString(",") { WEEKDAY_CODES.getOrElse(it) { "MO" } }}"
    } else {
        ""
    }
    val byMonthDay = if (event.recurrence == "monthly" && event.recurrenceMonthDays.isNotEmpty()) {
        ";BYMONTHDAY=${event.recurrenceMonthDays.joinToString(",")}"
    } else {
        ""
    }
    val nth = if (event.recurrence == "monthly" && event.recurrenceNthWeekdays.isNotEmpty()) {
        ";BYDAY=${event.recurrenceNthWeekdays.joinToString(",") { "${it.n}${WEEKDAY_CODES.getOrElse(it.weekday) { "MO" }}" }}"
    } else {
        ""
    }
    return "RRULE:FREQ=${event.recurrence.uppercase()}$interval$byDay${nth.ifEmpty { byMonthDay }}$until"
}

private fun exceptionDatesFrom(lines: List<String>, zone: ZoneId): List<String> {
    val dates = linkedSetOf<String>()
    for (line in lines) {
        if (!line.startsWith("EXDATE")) continue
        val parts = lineParts(line) ?: continue
        val named = parts.params["TZID"]
        for (part in parts.value.split(',')) {
            val raw = part.trim()
            if (raw.isEmpty()) continue
            val parsed = parseIcsDate(raw, zone, named) ?: continue
            dates += parsed.moment.toLocalDate().toString()
        }
    }
    return dates.take(400)
}

private val DURATION_RE = Regex(
    """^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$""",
    RegexOption.IGNORE_CASE,
)

private fun applyDuration(start: LocalDateTime, allDay: Boolean, raw: String): LocalDateTime? {
    val match = DURATION_RE.matchEntire(raw.trim()) ?: return null
    val sign = if (match.groupValues[1] == "-") -1L else 1L
    val weeks = match.groupValues[2].toLongOrNull() ?: 0L
    val days = match.groupValues[3].toLongOrNull() ?: 0L
    val hours = match.groupValues[4].toLongOrNull() ?: 0L
    val minutes = match.groupValues[5].toLongOrNull() ?: 0L
    val seconds = match.groupValues[6].toLongOrNull() ?: 0L
    if (weeks == 0L && days == 0L && hours == 0L && minutes == 0L && seconds == 0L) return null
    if (allDay && hours == 0L && minutes == 0L && seconds == 0L) return start.plusDays(sign * (weeks * 7 + days))
    return start
        .plusDays(sign * (weeks * 7 + days))
        .plusHours(sign * hours)
        .plusMinutes(sign * minutes)
        .plusSeconds(sign * seconds)
}

private fun parseIcsDate(raw: String, zone: ZoneId, zoneName: String? = null): IcsMoment? {
    val value = raw.trim()
    val day = Regex("""^(\d{4})(\d{2})(\d{2})$""").find(value)
    if (day != null) {
        val date = runCatching {
            LocalDate.of(day.groupValues[1].toInt(), day.groupValues[2].toInt(), day.groupValues[3].toInt())
        }.getOrNull() ?: return null
        return IcsMoment(date.atStartOfDay(), true)
    }
    val timed = Regex(
        """^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(?:(\d{2})(?:\.\d+)?)?(Z|[+-]\d{4})?$""",
        RegexOption.IGNORE_CASE,
    ).find(value) ?: return null
    val year = timed.groupValues[1].toInt()
    val month = timed.groupValues[2].toInt()
    val dayOfMonth = timed.groupValues[3].toInt()
    val hour = timed.groupValues[4].toInt()
    val minute = timed.groupValues[5].toInt()
    val second = timed.groupValues[6].toIntOrNull() ?: 0
    val zoneText = timed.groupValues[7]
    val moment = runCatching {
        when {
            zoneText.equals("Z", ignoreCase = true) -> {
                ZonedDateTime.of(year, month, dayOfMonth, hour, minute, second, 0, ZoneOffset.UTC)
                    .withZoneSameInstant(zone)
                    .toLocalDateTime()
            }
            zoneText.isNotEmpty() -> {
                val sign = if (zoneText.startsWith("-")) -1 else 1
                val offsetHours = zoneText.substring(1, 3).toInt()
                val offsetMinutes = zoneText.substring(3, 5).toInt()
                if (offsetHours > 23 || offsetMinutes > 59) return null
                LocalDateTime.of(year, month, dayOfMonth, hour, minute, second)
                    .atOffset(ZoneOffset.ofHoursMinutes(sign * offsetHours, sign * offsetMinutes))
                    .atZoneSameInstant(zone)
                    .toLocalDateTime()
            }
            else -> {
                val named = zoneName?.let(::resolveIcsZone)
                val wall = LocalDateTime.of(year, month, dayOfMonth, hour, minute, second)
                if (named != null) wall.atZone(named).withZoneSameInstant(zone).toLocalDateTime() else wall
            }
        }
    }.getOrNull() ?: return null
    return IcsMoment(moment, false)
}

private fun splitEvents(text: String): List<List<String>> {
    val blocks = mutableListOf<List<String>>()
    var current: MutableList<String>? = null
    for (line in unfold(text).split('\n')) {
        when (line) {
            "BEGIN:VEVENT" -> current = mutableListOf()
            "END:VEVENT" -> {
                current?.let { blocks += it }
                current = null
            }
            else -> current?.add(line)
        }
    }
    return blocks
}

private fun field(lines: List<String>, name: String): String {
    val line = lines.find { it.startsWith("$name:") || it.startsWith("$name;") } ?: return ""
    val index = line.indexOf(':')
    return if (index >= 0) icsUnescape(line.substring(index + 1)) else ""
}

/** Split a content line into name, parameters and value. Colons inside quoted parameters are skipped. */
private class IcsLine(val name: String, val params: Map<String, String>, val value: String)

private fun lineParts(line: String): IcsLine? {
    var quoted = false
    var colon = -1
    for (index in line.indices) {
        val char = line[index]
        if (char == '"') quoted = !quoted else if (char == ':' && !quoted) {
            colon = index
            break
        }
    }
    if (colon < 0) return null
    val head = Regex("""(?:[^;"]|"[^"]*")+""").findAll(line.substring(0, colon)).map { it.value }.toList()
    val params = linkedMapOf<String, String>()
    for (param in head.drop(1)) {
        val eq = param.indexOf('=')
        if (eq > 0) params[param.substring(0, eq).uppercase()] = param.substring(eq + 1).removeSurrounding("\"")
    }
    return IcsLine(head.firstOrNull().orEmpty().uppercase(), params, line.substring(colon + 1))
}

private fun property(lines: List<String>, name: String): IcsLine? {
    val line = lines.find { it.startsWith("$name:") || it.startsWith("$name;") } ?: return null
    return lineParts(line)
}

/** Common Windows (Outlook/Exchange) zone names mapped to IANA names. Keys are lower case. */
private val WINDOWS_ZONES = mapOf(
    "utc" to "UTC",
    "greenwich standard time" to "Atlantic/Reykjavik",
    "gmt standard time" to "Europe/London",
    "w. europe standard time" to "Europe/Berlin",
    "central europe standard time" to "Europe/Budapest",
    "central european standard time" to "Europe/Warsaw",
    "romance standard time" to "Europe/Paris",
    "e. europe standard time" to "Europe/Chisinau",
    "fle standard time" to "Europe/Kiev",
    "gtb standard time" to "Europe/Bucharest",
    "turkey standard time" to "Europe/Istanbul",
    "russian standard time" to "Europe/Moscow",
    "eastern standard time" to "America/New_York",
    "central standard time" to "America/Chicago",
    "mountain standard time" to "America/Denver",
    "us mountain standard time" to "America/Phoenix",
    "pacific standard time" to "America/Los_Angeles",
    "alaskan standard time" to "America/Anchorage",
    "canada central standard time" to "America/Regina",
    "atlantic standard time" to "America/Halifax",
    "e. south america standard time" to "America/Sao_Paulo",
    "india standard time" to "Asia/Kolkata",
    "china standard time" to "Asia/Shanghai",
    "tokyo standard time" to "Asia/Tokyo",
    "korea standard time" to "Asia/Seoul",
    "singapore standard time" to "Asia/Singapore",
    "arabian standard time" to "Asia/Dubai",
    "israel standard time" to "Asia/Jerusalem",
    "south africa standard time" to "Africa/Johannesburg",
    "egypt standard time" to "Africa/Cairo",
    "aus eastern standard time" to "Australia/Sydney",
    "new zealand standard time" to "Pacific/Auckland",
)

/** A zone the runtime knows, from an IANA or Windows zone name. Null when unknown (the time then stays floating). */
private fun resolveIcsZone(raw: String): ZoneId? {
    val name = raw.trim().removeSurrounding("\"").removePrefix("/")
    if (name.isEmpty()) return null
    val mapped = WINDOWS_ZONES[name.lowercase()] ?: name
    return runCatching { ZoneId.of(mapped) }.getOrNull()
}

private fun unfold(value: String) = value.replace("\r\n", "\n").replace(Regex("""\n[ \t]"""), "")

private fun icsEscape(value: String) = value
    .replace("\\", "\\\\")
    .replace("\n", "\\n")
    .replace(",", "\\,")
    .replace(";", "\\;")

private fun icsUnescape(value: String): String {
    val out = StringBuilder()
    var index = 0
    while (index < value.length) {
        if (value[index] == '\\' && index + 1 < value.length) {
            when (val next = value[index + 1]) {
                'n', 'N' -> out.append('\n')
                else -> out.append(next)
            }
            index += 2
        } else {
            out.append(value[index])
            index += 1
        }
    }
    return out.toString()
}

private fun expandOccurrences(document: CalendarDocument, rangeStart: ZonedDateTime, rangeEnd: ZonedDateTime): List<Occurrence> {
    val visible = document.calendars.filter { it.visible }.map { it.id }.toSet()
    val zone = rangeStart.zone
    val occurrences = mutableListOf<Occurrence>()
    for (event in document.events) {
        if (event.calendarId !in visible) continue
        val bounds = eventBounds(event, zone) ?: continue
        val duration = Duration.between(bounds.first, bounds.second)
        // Java 17 has isZero and isNegative. isPositive arrived in Java 18.
        if (duration.isZero || duration.isNegative) continue
        val until = event.recurrenceUntil?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
        val untilEnd = until?.plusDays(1)?.atStartOfDay(zone)
        val skipped = event.exceptionDates.toSet()
        val seen = mutableSetOf<String>()
        val origin = bounds.first
        for (series in calendarSeriesFor(event, origin.toLocalDateTime())) {
            var step = series.firstStep(rangeStart.toLocalDateTime(), duration)
            var cursor = zonedInstance(origin, series.start(step))
            var guard = 0
            while (cursor.isBefore(rangeEnd) && guard < 500) {
                if (untilEnd != null && !cursor.isBefore(untilEnd)) break
                val end = cursor.plus(duration)
                val dayKey = cursor.toLocalDate().toString()
                if (dayKey !in skipped && seen.add(dayKey) && end.isAfter(rangeStart) && cursor.isBefore(rangeEnd)) {
                    occurrences += Occurrence(event, cursor, end, "${event.id}@$dayKey")
                }
                if (event.recurrence == "none") break
                step += 1
                val next = zonedInstance(origin, series.start(step))
                if (!next.isAfter(cursor)) break
                cursor = next
                guard += 1
            }
        }
    }
    return occurrences.sortedWith(compareBy<Occurrence> { it.start.toInstant() }.thenBy { it.event.title })
}

private fun eventBounds(event: CalendarEvent, zone: ZoneId): Pair<ZonedDateTime, ZonedDateTime>? {
    if (event.allDay) {
        val startDate = runCatching { LocalDate.parse(event.start.take(10)) }.getOrNull() ?: return null
        val inclusive = runCatching { LocalDate.parse(event.end.take(10)) }.getOrNull() ?: startDate
        return startDate.atStartOfDay(zone) to inclusive.plusDays(1).atStartOfDay(zone)
    }
    val start = storedMoment(event.start, false)?.atZone(zone) ?: return null
    val parsedEnd = storedMoment(event.end, false)?.atZone(zone)
    val end = if (parsedEnd == null || !parsedEnd.isAfter(start)) start.plusMinutes(30) else parsedEnd
    return start to end
}

private fun zonedInstance(origin: ZonedDateTime, local: LocalDateTime): ZonedDateTime =
    if (local == LocalDateTime.MAX) ZonedDateTime.of(LocalDateTime.MAX, origin.zone) else ZonedDateTime.ofLocal(local, origin.zone, origin.offset)

/** One start of an event inside a time range, recurrences expanded (hidden calendars left out). */
data class CalendarOccurrenceInfo(
    val key: String,
    val eventId: String,
    val calendarId: String,
    val title: String,
    val start: ZonedDateTime,
    val allDay: Boolean,
    val location: String,
    val notePath: String,
)

/** Public view of the occurrence expansion for code that schedules system reminders (`ReminderPlan.kt`). */
fun calendarOccurrences(document: CalendarDocument, from: ZonedDateTime, to: ZonedDateTime): List<CalendarOccurrenceInfo> =
    expandOccurrences(document, from, to).map {
        CalendarOccurrenceInfo(it.key, it.event.id, it.event.calendarId, it.event.title, it.start, it.event.allDay, it.event.location, it.event.notePath)
    }
