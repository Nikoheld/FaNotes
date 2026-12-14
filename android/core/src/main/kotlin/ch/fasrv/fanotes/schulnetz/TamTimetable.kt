package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.time.DayOfWeek
import java.time.Duration
import java.time.Instant
import java.time.LocalDate

/** One holiday day (the site sends one row per day) with its name. */
data class TamHoliday(val date: String, val name: String)

/** One timetable week: lessons, exam copies, non-lesson events (reservations, blocks) and holiday days. */
data class TamWeek(
    val lessons: List<AgendaEvent>,
    val exams: List<AgendaEvent>,
    val holidays: List<TamHoliday>,
    val events: List<AgendaEvent> = emptyList(),
)

enum class TamWeekKind { OK, NOT_OFFERED, INVALID }

/** [week] is set for [TamWeekKind.OK] only. */
data class TamWeekRead(val kind: TamWeekKind, val week: TamWeek? = null)

/** The form of one timetable week: Monday 00:00 to the start of the last work day, Zurich, as epoch ms. */
fun tamTimetableForm(personId: String, monday: LocalDate, workWeekEnd: Int = 7): List<Pair<String, String>> {
    val start = monday.atStartOfDay(SCHOOL_ZONE).toInstant().toEpochMilli()
    val end = monday.plusDays((workWeekEnd.coerceIn(5, 7) - 1).toLong()).atStartOfDay(SCHOOL_ZONE).toInstant().toEpochMilli()
    return listOf(
        "startDate" to start.toString(),
        "endDate" to end.toString(),
        "studentId[]" to personId,
        "sort" to "classIds",
        "holidaysOnly" to "0",
    )
}

private val LESSON_TYPES = setOf(1, 13, 14, 17, 18)

/** The entry type: the id, or (when the row has none) what its text fields say. */
private fun entryType(row: JsonValue.Obj): Int {
    row.flexString("timetableEntryTypeId").toIntOrNull()?.let { return it }
    val kind = (row.flexString("timetableEntryTypeShort") + " " + row.flexString("timetableEntryTypeLong")).lowercase()
    return when {
        kind.contains("holiday") -> 15
        kind.contains("cancel") -> 11
        kind.contains("free") -> 4
        kind.contains("teacher") || kind.contains("subst") -> 5
        kind.contains("shift") -> 7
        kind.contains("room changed") || kind.contains("rmchg") -> 8
        kind.contains("add") -> 10
        kind.contains("modif") -> 16
        kind.contains("block") -> 12
        kind.contains("resres") || kind.contains("resource") -> 2
        kind.contains("rmres") || kind.contains("room res") -> 3
        else -> 1
    }
}

private fun clock(raw: String): String {
    val match = Regex("""(\d{1,2}):(\d{2})(?::(\d{2}))?""").find(raw) ?: return ""
    return "${match.groupValues[1].padStart(2, '0')}:${match.groupValues[2]}:${match.groupValues[3].ifBlank { "00" }}"
}

private fun cleanRoom(raw: String): String =
    raw.split(',').map { it.trim() }.filter { it.isNotEmpty() && !it.equals("none", ignoreCase = true) }.joinToString(", ")

private fun noteOf(row: JsonValue.Obj): String =
    row.flexString("message").takeIf { it.isNotBlank() && !it.equals("null", ignoreCase = true) }.orEmpty()

/**
 * One ajax-get-timetable answer. [TamWeekKind.NOT_OFFERED] for status 0 with the "future semester" refusal
 * (no error, nothing read); [TamWeekKind.INVALID] when it is JSON but no timetable.
 */
fun parseTamTimetable(json: String, school: String): TamWeekRead {
    val obj = runCatching { parseJson(json.trim()) as? JsonValue.Obj }.getOrNull() ?: return TamWeekRead(TamWeekKind.INVALID)
    val status = obj.flexString("status")
    if (status == "0") {
        val message = obj.flexString("message").lowercase()
        return if (message.contains("zukünftig") || message.contains("zukuenftig") || message.contains("semester")) TamWeekRead(TamWeekKind.NOT_OFFERED)
        else TamWeekRead(TamWeekKind.INVALID)
    }
    val data = obj.array("data") ?: return TamWeekRead(TamWeekKind.INVALID)
    val lessons = mutableListOf<AgendaEvent>()
    val exams = mutableListOf<AgendaEvent>()
    val events = mutableListOf<AgendaEvent>()
    val holidays = mutableListOf<TamHoliday>()
    for (item in data.items) {
        val row = item as? JsonValue.Obj ?: continue
        val id = row.flexString("id").ifBlank { continue }
        val date = row.flexString("lessonDate").take(10)
        if (!Regex("""\d{4}-\d{2}-\d{2}""").matches(date)) continue
        val type = entryType(row)
        val message = noteOf(row)
        if (type == 15) {
            holidays += TamHoliday(date, message.ifBlank { row.flexString("title").ifBlank { "Ferien" } })
            continue
        }
        val from = clock(row.flexString("lessonStart"))
        if (from.isBlank()) continue
        val to = clock(row.flexString("lessonEnd")).ifBlank { from }
        val room = cleanRoom(row.flexString("roomName"))
        val title = row.flexString("title")
        if (type == 2 || type == 3 || type == 12) {
            events += AgendaEvent(
                id = "tam-$school-$id", start = "${date}T$from", end = "${date}T$to",
                text = title.ifBlank { "Termin" }, comment = message, room = room, teachers = emptyList(),
                courseId = "", courseName = title, status = "", eventType = "event", color = "", timetableText = title,
            )
            continue
        }
        val code = row.flexString("courseName").ifBlank { title }
        val subject = row.flexString("subjectName", "course", "title")
        if (type !in LESSON_TYPES && type !in setOf(4, 5, 7, 8, 10, 11, 16) || code.isBlank() && subject.isBlank()) continue
        val teachers = row.flexList("teacherFullName").ifEmpty { row.flexList("teacherAcronym").flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() } }
        val marker = when (type) {
            4, 11 -> "cancelled"
            5, 8, 16 -> "changed"
            7 -> "moved"
            10 -> "added"
            else -> ""
        }
        val kindNote = when (type) {
            5 -> "Vertretung"
            8 -> "Raumänderung"
            else -> ""
        }
        val other = row.flexString("school")
        val comment = listOf(kindNote, message, if (other.isNotBlank()) "Andere Schule: $other" else "").filter { it.isNotBlank() }.joinToString(" · ")
        val courseKey = row.flexString("courseId").takeIf { it != "0" }.orEmpty().ifBlank { code }
        val base = AgendaEvent(
            id = "tam-$school-$id",
            start = "${date}T$from",
            end = "${date}T$to",
            text = subject.ifBlank { code },
            comment = comment,
            room = room,
            teachers = teachers,
            courseId = "$school:$courseKey",
            courseName = code,
            status = if (type == 4 || type == 11) "entfällt" else "",
            eventType = "0_stp",
            color = "",
            timetableText = title.ifBlank { subject },
            marker = marker,
            substitute = if (type == 5) teachers.joinToString(", ") else "",
        )
        lessons += base
        if (row.flexBool("isExamLesson") || row.flexBool("hasExam") || row.flexString("examModification") == "1") {
            val label = "Prüfung ${base.text}".trim()
            exams += base.copy(id = "tam-$school-exam-$id", eventType = "exam", text = label, timetableText = label)
        }
    }
    return TamWeekRead(TamWeekKind.OK, TamWeek(lessons, exams, holidays, events))
}

/** Weeks of one read, nearest first. */
private const val MAX_WEEKS = 10

private fun stampOld(stamps: Map<String, String>, monday: LocalDate, now: Instant, age: Duration): Boolean {
    val at = stamps[monday.toString()]?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return true
    return now.isBefore(at) || Duration.between(at, now) >= age
}

/**
 * The Mondays one read asks for. [stamps] are the weeks the site answered (weekFetched). Never past the
 * current period's end. Light: this week, and next week when its stamp is older than 60 min. Full: this and
 * next week always, +2..+4 after 6 h, later weeks and the last week after 24 h, older weeks of the period
 * only when never read. At most 10 weeks, future before past, nearest first; the rest waits for the next read.
 */
fun tamWeeks(setup: TamSetup, stamps: Map<String, String>, today: LocalDate, now: Instant, light: Boolean): List<LocalDate> {
    val current = tamWeekMonday(today)
    val period = setup.period
    val end = period?.let { runCatching { LocalDate.parse(it.end) }.getOrNull() }
    val start = period?.let { runCatching { LocalDate.parse(it.start) }.getOrNull() }
    fun inside(monday: LocalDate) = end == null || !monday.isAfter(end)
    val picked = mutableListOf<LocalDate>()
    fun add(monday: LocalDate) { if (inside(monday) && monday !in picked) picked += monday }
    add(current)
    val next = current.plusWeeks(1)
    if (light) {
        if (stampOld(stamps, next, now, Duration.ofMinutes(60))) add(next)
        return picked
    }
    add(next)
    for (offset in 2L..4L) current.plusWeeks(offset).let { if (stampOld(stamps, it, now, Duration.ofHours(6))) add(it) }
    if (end != null) {
        val last = tamWeekMonday(end)
        var monday = current.plusWeeks(5)
        while (!monday.isAfter(last)) {
            if (stampOld(stamps, monday, now, Duration.ofHours(24))) add(monday)
            monday = monday.plusWeeks(1)
        }
        if (stampOld(stamps, last, now, Duration.ofHours(24))) add(last)
    }
    val future = picked.sorted()
    val past = mutableListOf<LocalDate>()
    if (start != null) {
        var monday = current.minusWeeks(1)
        val first = tamWeekMonday(start)
        while (!monday.isBefore(first) && past.size < MAX_WEEKS) {
            if (stamps[monday.toString()] == null) past += monday
            monday = monday.minusWeeks(1)
        }
    }
    return (future + past).take(MAX_WEEKS)
}

private fun daysOf(vacation: SchoolVacation): List<LocalDate> {
    val start = runCatching { LocalDate.parse(vacation.start.take(10)) }.getOrNull() ?: return emptyList()
    val end = runCatching { LocalDate.parse(vacation.end.ifBlank { vacation.start }.take(10)) }.getOrNull() ?: start
    if (end.isBefore(start) || Duration.between(start.atStartOfDay(), end.atStartOfDay()).toDays() > 400) return listOf(start)
    // The weekend inside a range is not a holiday row of its own; only a range's own first or last day stays.
    return generateSequence(start) { it.plusDays(1) }.takeWhile { !it.isAfter(end) }.filter { !weekend(it) || it == start || it == end }.toList()
}

private fun weekend(day: LocalDate) = day.dayOfWeek == DayOfWeek.SATURDAY || day.dayOfWeek == DayOfWeek.SUNDAY

/**
 * Holidays across weeks. The site sends one row per day; neighbouring days with the same name (weekends
 * between them allowed) are one range. The stored TAM holidays are expanded to days, the days of the weeks
 * just read are replaced by the rows of this read, then everything is grouped again. Other stored
 * vacations stay as they are.
 */
fun mergeTamHolidays(stored: List<SchoolVacation>, readWeeks: Set<String>, rows: List<TamHoliday>, school: String): List<SchoolVacation> {
    val prefix = "tam-$school-holiday-"
    val own = stored.filter { it.id.startsWith(prefix) }
    val others = stored.filterNot { it.id.startsWith(prefix) }
    val days = sortedMapOf<LocalDate, String>()
    for (vacation in own) for (day in daysOf(vacation)) days[day] = vacation.name
    days.keys.removeAll { tamWeekMonday(it).toString() in readWeeks }
    for (row in rows) {
        val day = runCatching { LocalDate.parse(row.date) }.getOrNull() ?: continue
        days[day] = row.name
    }
    val groups = mutableListOf<Triple<LocalDate, LocalDate, String>>()
    for ((day, name) in days) {
        val last = groups.lastOrNull()
        if (last != null && last.third == name && joins(last.second, day)) {
            groups[groups.lastIndex] = Triple(last.first, day, name)
        } else {
            groups += Triple(day, day, name)
        }
    }
    val merged = groups.map { (start, end, name) -> SchoolVacation("$prefix$start", name, start.toString(), end.toString()) }
    return others + merged
}

/** [next] follows [previous] directly, or only weekend days lie between them. */
private fun joins(previous: LocalDate, next: LocalDate): Boolean {
    var day = previous.plusDays(1)
    while (day.isBefore(next)) {
        if (!weekend(day)) return false
        day = day.plusDays(1)
    }
    return true
}
