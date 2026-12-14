package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.parseJson
import java.time.Duration
import java.time.Instant
import java.time.LocalDate

/** One semester of the school ("2026/27 HS"), with its first and last day (ISO). */
data class TamPeriod(val id: String, val name: String, val start: String, val end: String)

/** One course of the gradebook for a period: its id (a string), long name with the class, short code. */
data class TamCourse(val id: String, val name: String, val short: String)

/**
 * What the set-up page (GET <root>/default/calendar/index) says about this student, kept between reads in a
 * slot preference as JSON: person id, the semesters, the current one and the last day of the work week, plus
 * the stamps that decide how often each part is read again.
 */
data class TamSetup(
    val school: String,
    val personId: String,
    val periods: List<TamPeriod> = emptyList(),
    val periodId: String = "",
    val workWeekEnd: Int = 7,
    val readAt: String = "",
    val courses: List<TamCourse> = emptyList(),
    val coursesAt: String = "",
    val coursesPeriod: String = "",
    val vacationsAt: String = "",
    val absencesAt: String = "",
    val appointmentsAt: String = "",
) {
    /** The current semester, when the page named it. */
    val period: TamPeriod? get() = periods.firstOrNull { it.id == periodId }
}

/** The set-up page's own values (no stamps). */
data class TamSetupPage(val school: String, val personId: String, val periods: List<TamPeriod>, val periodId: String, val workWeekEnd: Int)

private val PERIOD_LIST = Regex("""administration\.period\s*=""")
private val PERIOD_ID = Regex("""administration\.periodId\s*=\s*"?(\d+)""")
private val WORK_WEEK_END = Regex("""workWeekEnd\s*=\s*"?(\d)""")

/**
 * Reads the set-up page. Null when it is not a signed-in page that names the student. Tolerant: a missing
 * period list leaves the periods empty (the periods answer fills the current one in), and `\/` escapes in
 * the embedded JSON are fine.
 */
fun parseTamSetupPage(html: String): TamSetupPage? {
    val person = tamPersonId(html) ?: return null
    val periods = jsonAfter(html, PERIOD_LIST)?.let { text ->
        val array = runCatching { parseJson(text) as? JsonValue.Arr }.getOrNull()
        array?.items.orEmpty().mapNotNull { item ->
            val row = item as? JsonValue.Obj ?: return@mapNotNull null
            val id = row.flexString("periodId")
            val start = tamIsoDay(row.flexString("startDate")) ?: return@mapNotNull null
            val end = tamIsoDay(row.flexString("endDate")) ?: return@mapNotNull null
            if (id.isBlank()) null else TamPeriod(id, row.flexString("period", "periodName"), start, end)
        }
    }.orEmpty()
    val periodId = PERIOD_ID.find(html)?.groupValues?.get(1).orEmpty()
    val workWeekEnd = WORK_WEEK_END.find(html)?.groupValues?.get(1)?.toIntOrNull()?.takeIf { it in 5..7 } ?: 7
    return TamSetupPage(tamPageSchool(html), person, periods, periodId, workWeekEnd)
}

/** The current period's id from `ajax-get-periods` (the entry with `current`), when the set-up page had none. */
fun parseTamCurrentPeriod(json: String): String? {
    val obj = runCatching { parseJson(json.trim()) as? JsonValue.Obj }.getOrNull() ?: return null
    val rows = obj.array("data")?.items.orEmpty().mapNotNull { it as? JsonValue.Obj }
    return rows.firstOrNull { it.flexBool("current") }?.flexString("periodId")?.ifBlank { null }
}

private fun parseInstant(raw: String): Instant? = runCatching { Instant.parse(raw) }.getOrNull()

/** Re-read the set-up page when: none stored, another school, older than 24 h, or today is outside the current period. */
fun tamSetupDue(setup: TamSetup?, school: String, now: Instant, today: LocalDate): Boolean {
    if (setup == null || setup.school != school || setup.personId.isBlank()) return true
    val at = parseInstant(setup.readAt) ?: return true
    if (Duration.between(at, now) >= Duration.ofHours(24) || now.isBefore(at)) return true
    val period = setup.period ?: return true
    val start = runCatching { LocalDate.parse(period.start) }.getOrNull() ?: return true
    val end = runCatching { LocalDate.parse(period.end) }.getOrNull() ?: return true
    return today.isBefore(start) || today.isAfter(end)
}

/** True when [stamp] is missing, unreadable, or at least [age] old. */
fun tamStale(stamp: String, now: Instant, age: Duration): Boolean {
    val at = parseInstant(stamp) ?: return true
    return now.isBefore(at) || Duration.between(at, now) >= age
}

fun TamSetup.toJson(): String = buildString {
    append("{\"school\":").append(escapeJson(school))
    append(",\"personId\":").append(escapeJson(personId))
    append(",\"periods\":[")
    periods.forEachIndexed { index, p ->
        if (index > 0) append(',')
        append("{\"id\":").append(escapeJson(p.id)).append(",\"name\":").append(escapeJson(p.name))
            .append(",\"start\":").append(escapeJson(p.start)).append(",\"end\":").append(escapeJson(p.end)).append('}')
    }
    append("],\"periodId\":").append(escapeJson(periodId))
    append(",\"workWeekEnd\":").append(workWeekEnd)
    append(",\"readAt\":").append(escapeJson(readAt))
    append(",\"courses\":[")
    courses.forEachIndexed { index, c ->
        if (index > 0) append(',')
        append("{\"id\":").append(escapeJson(c.id)).append(",\"name\":").append(escapeJson(c.name))
            .append(",\"short\":").append(escapeJson(c.short)).append('}')
    }
    append("],\"coursesAt\":").append(escapeJson(coursesAt))
    append(",\"coursesPeriod\":").append(escapeJson(coursesPeriod))
    append(",\"vacationsAt\":").append(escapeJson(vacationsAt))
    append(",\"absencesAt\":").append(escapeJson(absencesAt))
    append(",\"appointmentsAt\":").append(escapeJson(appointmentsAt))
    append('}')
}

fun parseTamSetup(json: String?): TamSetup? {
    if (json.isNullOrBlank()) return null
    val obj = runCatching { parseJson(json) as? JsonValue.Obj }.getOrNull() ?: return null
    val school = obj.flexString("school")
    val person = obj.flexString("personId")
    if (school.isBlank() || person.isBlank()) return null
    val periods = obj.array("periods")?.items.orEmpty().mapNotNull { item ->
        val row = item as? JsonValue.Obj ?: return@mapNotNull null
        val id = row.flexString("id")
        if (id.isBlank()) null else TamPeriod(id, row.flexString("name"), row.flexString("start"), row.flexString("end"))
    }
    val courses = obj.array("courses")?.items.orEmpty().mapNotNull { item ->
        val row = item as? JsonValue.Obj ?: return@mapNotNull null
        val id = row.flexString("id")
        if (id.isBlank()) null else TamCourse(id, row.flexString("name"), row.flexString("short"))
    }
    return TamSetup(
        school = school,
        personId = person,
        periods = periods,
        periodId = obj.flexString("periodId"),
        workWeekEnd = obj.flexString("workWeekEnd").toIntOrNull()?.takeIf { it in 5..7 } ?: 7,
        readAt = obj.flexString("readAt"),
        courses = courses,
        coursesAt = obj.flexString("coursesAt"),
        coursesPeriod = obj.flexString("coursesPeriod"),
        vacationsAt = obj.flexString("vacationsAt"),
        absencesAt = obj.flexString("absencesAt"),
        appointmentsAt = obj.flexString("appointmentsAt"),
    )
}
