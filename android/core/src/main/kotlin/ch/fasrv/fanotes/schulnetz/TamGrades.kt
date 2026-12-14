package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson

/** The courses of a period; null when the answer is no course list. "Keine Daten verfügbar." is an empty list. */
fun parseTamCourses(json: String): List<TamCourse>? {
    val obj = runCatching { parseJson(json.trim()) as? JsonValue.Obj }.getOrNull() ?: return null
    val rows = obj.array("data")?.items
    if (rows == null) return if (obj.flexString("status") == "0") emptyList() else null
    return rows.mapNotNull { item ->
        val row = item as? JsonValue.Obj ?: return@mapNotNull null
        val id = row.flexString("courseId").ifBlank { return@mapNotNull null }
        TamCourse(id, row.flexString("courseName"), row.flexString("courseShort"))
    }
}

/** The form that asks for a period's courses. */
fun tamCoursesForm(periodId: String): List<Pair<String, String>> = listOf("periodId" to periodId, "view" to "list")

/** The form that asks for one course's grades. */
fun tamGradesForm(personId: String, courseId: String, periodId: String): List<Pair<String, String>> =
    listOf("studentId" to personId, "courseId" to courseId, "periodId" to periodId)

/** The grade id used here and in the timetable's courseId: the school keeps two schools' courses apart. */
fun tamCourseKey(school: String, courseId: String): String = "$school:$courseId"

private val POINTS = Regex("""^\d+(?:[.,]\d+)?\s*Punkte?$""", RegexOption.IGNORE_CASE)
private val TRAILING_CLASS = Regex("""\s*\([^()]*\)\s*$""")

private fun number(raw: String): Double? = raw.trim().replace(',', '.').toDoubleOrNull()?.takeIf { it.isFinite() }

/** One course's answer: its grades, with the average the site printed (if any) set on each. Null when it is no grade list. */
fun parseTamGrades(json: String, school: String, course: TamCourse): List<SchoolGrade>? {
    val obj = runCatching { parseJson(json.trim()) as? JsonValue.Obj }.getOrNull() ?: return null
    if (obj.flexString("status") == "0") return null
    val rows = obj.array("data")?.items?.mapNotNull { it as? JsonValue.Obj } ?: return null
    val courseKey = tamCourseKey(school, course.id)
    val subject = course.name.replace(TRAILING_CLASS, "").trim().ifBlank { course.short }
    var average: Double? = null
    class Row(val title: String, val date: String, val mark: Double?, val weight: Double, var comment: String)
    val grades = mutableListOf<Row>()
    val points = mutableListOf<Triple<String, String, String>>()
    for (row in rows) {
        val title = row.flexString("title")
        val date = tamIsoDay(row.flexString("date")).orEmpty()
        val value = row.flexString("value")
        if (date.isBlank()) {
            // "Schnitt" is the course average, never a grade.
            if (title.equals("Schnitt", ignoreCase = true)) average = number(value)
            continue
        }
        if (POINTS.matches(value)) {
            points += Triple(title, date, value)
            continue
        }
        val weight = number(row.flexString("gradeWeight"))?.takeIf { it >= 0.0 } ?: 1.0
        val stroked = row.flexString("isGradeStroked") == "1"
        val mark = parseMark(value)
        // A value that is neither empty nor a mark ("dispensiert") is the row's comment.
        val text = if (value.isNotBlank() && mark == null) value else ""
        val comment = listOf(text, if (stroked) "zählt nicht" else "").filter { it.isNotBlank() }.joinToString(" · ")
        grades += Row(title, date, if (stroked) mark else mark, if (stroked) 0.0 else weight, comment)
    }
    for ((title, date, text) in points) {
        val target = grades.firstOrNull { it.title == title && it.date == date && !it.comment.contains("Punkte") } ?: continue
        target.comment = listOf(text, target.comment).filter { it.isNotBlank() }.joinToString(" · ")
    }
    val seen = HashMap<String, Int>()
    return grades.map { row ->
        val key = "$courseKey|${row.date}|${row.title}"
        val index = seen.merge(key, 1, Int::plus)!! - 1
        SchoolGrade(
            id = stableId("tam-grade", courseKey, row.date, row.title, index.toString()),
            course = course.short,
            courseId = courseKey,
            subject = subject,
            title = row.title,
            date = row.date,
            mark = row.mark,
            weight = row.weight,
            confirmed = true,
            courseGrade = average,
            comment = row.comment,
        )
    }
}
