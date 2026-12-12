package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import org.jsoup.Jsoup
import org.jsoup.nodes.Element
import java.time.Instant
import java.time.ZoneId

private val COURSE_TOKEN = Regex("""^[A-Za-zÄÖÜäöü0-9 ()]+-[A-Za-z0-9]+-[A-Za-zÄÖÜäöü0-9]+""")
private val DATE = Regex("""\d{2}\.\d{2}\.\d{4}""")
private val NUMBER = Regex("""-?\d+(?:[.,]\d+)?""")

data class PageRead<T>(val value: T, val error: String?, val html: String = "")

fun <T> PageRead<T>.ok(): Boolean = error == null

/** Grades page 21311. Course rows plus nested Einzelprüfungen. */
fun readGradesPage(html: String): PageRead<List<SchoolGrade>> {
    if (html.isBlank()) return PageRead(emptyList(), null)
    val problem = sessionProblem("", html)
    if (problem == SessionProblem.INTERACTIVE) return PageRead(emptyList(), sessionProblemText(problem))
    if (problem != SessionProblem.NONE) return PageRead(emptyList(), "Noten: ${sessionProblemText(problem)}", html)
    val grades = parseGradesPage(html).ifEmpty { parseSchulnetzCourseTable(html) }.ifEmpty { parseGradesByHeader(html) }
    if (grades.isNotEmpty()) {
        // A nonempty parse can still be partial. Every dated exam row must have a course owner.
        val expected = Jsoup.parse(html).select("tr").count { row ->
            val table = row.closestTable() ?: return@count false
            val cells = gradeCellTexts(row, table).dropWhile { it.isBlank() }
            cells.size >= 3 && DATE.matches(cells[0]) && !isSummaryGradeTitle(cells[1]) && number(cells[2]) != null
        }
        if (grades.size < expected) return PageRead(emptyList(), "Noten: Seite geladen, aber nicht lesbar")
        return PageRead(grades, null)
    }
    if (html.isNotBlank()) return PageRead(emptyList(), "Noten: Seite geladen, aber nicht lesbar", html)
    return PageRead(emptyList(), null)
}

fun parseGradesPage(html: String): List<SchoolGrade> = scanGradesPage(html).grades

/** The grades of page 21311 and the courses it marks with `*` (a grade that is not released yet). */
data class GradesScan(val grades: List<SchoolGrade>, val unreleased: List<UnreleasedGrade>)

/** Parsed like [parseGradesPage]; [parseUnreleasedGrades] is its second half. */
fun parseUnreleasedGrades(html: String): List<UnreleasedGrade> = scanGradesPageAny(html).unreleased

/** The grades page as [readGradesPage] reads it: the course rows first, then the Kurs/Durchschnitt table. */
fun scanGradesPageAny(html: String): GradesScan = scanGradesPage(html).takeIf { it.grades.isNotEmpty() || it.unreleased.isNotEmpty() } ?: scanCourseTable(html)

/**
 * Text of a table cell as a person sees it: no hover tooltip (`.mdl-tooltip`), script, style or template. The
 * unreleased star is looked for here only.
 */
private fun visibleCellText(cell: Element): String {
    val copy = cell.clone()
    copy.select(".mdl-tooltip, script, style, noscript, template, [hidden], [style~=(?i)display\\s*:\\s*none]").remove()
    return clean(copy.text())
}

private fun cellsHaveStar(cells: List<Element>): Boolean = cells.any { '*' in visibleCellText(it) }

fun scanGradesPage(html: String): GradesScan {
    if (html.isBlank()) return GradesScan(emptyList(), emptyList())
    val doc = Jsoup.parse(html)
    val main = doc.selectFirst("main") ?: doc.body() ?: return GradesScan(emptyList(), emptyList())
    val tables = main.select("table").filter { table ->
        table.select("tr").any { row ->
            row.closestTable() == table && row.selectFirst("table") == null &&
                ownCells(row, table).firstOrNull()?.text()?.let { COURSE_TOKEN.containsMatchIn(clean(it)) } == true
        }
    }
    val grades = mutableListOf<SchoolGrade>()
    val stars = mutableListOf<UnreleasedGrade>()
    for (outer in tables) {
        val rows = outer.select("tr").filter { it.closestTable() == outer }
        val detailByCourse = linkedMapOf<Element, MutableList<Element>>()
        for (detail in outer.select("table")) {
            var row = detail.parent()?.closest("tr")
            var course: Element? = null
            while (row != null) {
                row = row.previousElementSibling()
                if (row == null || !row.tagName().equals("tr", true)) continue
                if (row.closestTable() != outer) continue
                val cells = ownCells(row, outer)
                if (cells.isNotEmpty() && COURSE_TOKEN.containsMatchIn(clean(cells[0].text())) && row.selectFirst("table") == null) {
                    course = row
                    break
                }
            }
            if (course != null) detailByCourse.getOrPut(course) { mutableListOf() }.add(detail)
        }
        for (row in rows) {
            if (row.selectFirst("table") != null) continue
            val cells = ownCells(row, outer)
            if (cells.isEmpty()) continue
            val token = cells[0].selectFirst("b")?.let { withoutStar(clean(it.text())) }
            val raw = withoutStar(clean(cells[0].text()))
            val name = when {
                token != null && COURSE_TOKEN.containsMatchIn(token) -> withoutStar(clean(withoutStar(cells[0].text()).replaceFirst(token, ""))).ifBlank { token }
                COURSE_TOKEN.containsMatchIn(raw) -> raw
                else -> continue
            }
            val courseId = token?.takeIf { COURSE_TOKEN.containsMatchIn(it) } ?: name
            val average = cells.getOrNull(1)?.let { number(it.text()) }
            val details = detailByCourse[row].orEmpty()
            grades += details.flatMap { examsFrom(it, name, courseId, average) }
            // One entry per star: the exam rows that carry one; the course level only when no exam row does.
            val examStars = details.flatMap { starredExams(it, name, courseId) }
            val courseStar = cellsHaveStar(cells) || details.any { detail -> detailHasLooseStar(detail) }
            if (examStars.isNotEmpty()) stars += examStars
            else if (courseStar) stars += UnreleasedGrade(courseId, name)
        }
    }
    return GradesScan(grades, stars.distinct())
}

/** Exam rows of a nested table that show a `*` in their own cells. Same row rules as [examsFrom]. */
private fun starredExams(detail: Element, course: String, courseId: String): List<UnreleasedGrade> {
    val out = mutableListOf<UnreleasedGrade>()
    for (row in detail.select("tr").filter { it.closestTable() == detail }) {
        val cells = gradeCellTexts(row, detail)
        if (cells.isEmpty()) continue
        val first = cells[0]
        if (first == "Prüfungsgruppe" || first == "Einzelprüfungen" || isSummaryGradeTitle(first) || first.startsWith("Aktueller Durchschnitt")) continue
        val undated = cells.size == 4 && cells[0].isBlank() && cells[1].isNotBlank() && !DATE.containsMatchIn(cells[1]) &&
            !isSummaryGradeTitle(cells[1]) && (number(cells[2]) != null || number(cells[3]) != null || '*' in cells[2] || '*' in cells[3])
        val values = if (cells[0].isBlank() && !undated) cells.drop(1) else cells
        if (values.any { isSummaryGradeTitle(it) } && !DATE.containsMatchIn(values.getOrElse(0) { "" })) continue
        if (values.size < 2 || (!undated && !DATE.containsMatchIn(values[0]))) continue
        if (!cellsHaveStar(ownCells(row, detail))) continue
        out += UnreleasedGrade(courseId, course, values[1], if (DATE.containsMatchIn(values[0])) isoDate(values[0]) else "")
    }
    return out
}

/** A `*` in a nested row that is not an exam row (a summary or header row of the course's details). */
private fun detailHasLooseStar(detail: Element): Boolean {
    for (row in detail.select("tr").filter { it.closestTable() == detail }) {
        val cells = gradeCellTexts(row, detail)
        if (cells.isEmpty()) continue
        val values = if (cells[0].isBlank()) cells.drop(1) else cells
        val examRow = values.size >= 2 && DATE.containsMatchIn(values.getOrElse(0) { "" }) && !values.any { isSummaryGradeTitle(it) }
        val undatedRow = cells.size == 4 && cells[0].isBlank() && cells[1].isNotBlank() && !DATE.containsMatchIn(cells[1]) && !isSummaryGradeTitle(cells[1])
        if (examRow || undatedRow) continue
        if (cellsHaveStar(ownCells(row, detail))) return true
    }
    return false
}

/** The rows of the Absenzen page. [readAbsenceStatement] also returns the quota. */
fun readAbsencesPage(html: String): PageRead<List<SchoolAbsence>> =
    readAbsenceStatement(html).let { PageRead(it.value.absences, it.error, it.html) }

fun parseAbsencesPage(html: String): List<SchoolAbsence> {
    if (html.isBlank()) return emptyList()
    val doc = Jsoup.parse(html)
    val main = doc.selectFirst("main") ?: doc.body() ?: return emptyList()
    val absences = mutableListOf<SchoolAbsence>()
    for (table in main.select("table")) {
        if (table.parent()?.tagName().equals("td", true)) continue
        val rows = table.select("tr").filter { it.closestTable() == table }
        if (rows.isEmpty()) continue
        val header = ownTexts(rows[0], table)
        if (header.isEmpty() || !header[0].startsWith("Datum von")) continue
        var index = 1
        while (index < rows.size) {
            val cells = ownTexts(rows[index], table)
            if (cells.size >= 11 && DATE.containsMatchIn(cells[0])) {
                val excused = when {
                    cells[6].lowercase().startsWith("ja") -> true
                    cells[6].lowercase().startsWith("nein") -> false
                    else -> false
                }
                absences += SchoolAbsence(
                    id = stableId("abs", cells[0], cells[1], cells[2]),
                    dateFrom = cells[0],
                    dateTo = cells[1],
                    hourFrom = "",
                    hourTo = "",
                    subject = "",
                    reason = cells[2],
                    excused = excused,
                    acknowledged = cells[10].isNotBlank(),
                    status = cells[5],
                )
            }
            index += 1
        }
    }
    return absences
}

fun readTerminliste(html: String): PageRead<List<AgendaEvent>> {
    if (html.isBlank()) return PageRead(emptyList(), null)
    val problem = sessionProblem("", html)
    if (problem == SessionProblem.INTERACTIVE) return PageRead(emptyList(), sessionProblemText(problem))
    if (problem != SessionProblem.NONE) return PageRead(emptyList(), "Termine: ${sessionProblemText(problem)}", html)
    val events = parseTerminliste(html)
    if (events.isNotEmpty() || html.contains("tblTerminliste")) return PageRead(events, null)
    if (html.isNotBlank()) return PageRead(emptyList(), "Termine: Seite geladen, aber nicht lesbar", html)
    return PageRead(emptyList(), null)
}

fun parseTerminliste(html: String): List<AgendaEvent> {
    if (html.isBlank()) return emptyList()
    val doc = Jsoup.parse(html)
    val events = mutableListOf<AgendaEvent>()
    for (table in doc.select("table")) {
        val rows = table.select("tr").filter { it.closestTable() == table }
        if (rows.size < 2) continue
        val header = ownTexts(rows[0], table).map { it.lowercase() }
        if (header.none { it.contains("datum") || it.contains("termin") || it.contains("bezeichnung") }) continue
        val dateAt = header.indexOfFirst { it.contains("datum von") }.let { if (it >= 0) it else header.indexOfFirst { it.contains("datum") } }.coerceAtLeast(0)
        val titleAt = header.indexOfFirst { it.contains("beschreibung") || it.contains("bezeichnung") || it.contains("termin") || it.contains("text") }.let { if (it < 0) 1 else it }
        // Schulnetz 5.14.1 (tblTerminliste): Wv, Datum von, Wb, Datum bis, von, bis, Ort, Beschreibung, Bemerkung, Kat., AB, r/w.
        // Ort comes before Beschreibung there, so the column after the title is the Bemerkung, not the room.
        val endDateAt = header.indexOf("datum bis")
        val fromAt = header.indexOf("von")
        val toAt = header.indexOf("bis")
        val roomAt = header.indexOfFirst { it == "ort" || it == "raum" || it == "zimmer" }
        val noteAt = header.indexOf("bemerkung")
        for (row in rows.drop(1)) {
            val cells = ownTexts(row, table)
            if (cells.size <= dateAt) continue
            val joined = cells.joinToString(" ")
            if (joined.contains("Suchtext") || joined.contains("function ")) continue
            val date = cells.getOrNull(dateAt).orEmpty()
            if (!DATE.containsMatchIn(date) && !date.contains('-')) continue
            val title = cells.getOrNull(titleAt).orEmpty()
            if (title.isBlank()) continue
            // The date cell reads "Mo, 16.11.2026"; the id keeps that raw text so stored rows keep their id.
            val endDate = cells.getOrNull(endDateAt).orEmpty().takeIf { DATE.containsMatchIn(it) } ?: date
            events += AgendaEvent(
                id = stableId("term", date, title),
                start = terminStamp(date, cells.getOrNull(fromAt).orEmpty()),
                end = terminStamp(endDate, cells.getOrNull(toAt).orEmpty()),
                text = title,
                comment = cells.getOrNull(noteAt).orEmpty(),
                room = if (roomAt >= 0) cells.getOrElse(roomAt) { "" } else cells.getOrElse(titleAt + 1) { "" },
                teachers = emptyList(),
                courseId = "",
                courseName = title,
                status = "",
                eventType = "event",
                color = "",
                timetableText = title,
            )
        }
    }
    return events
}

private val TERMIN_CLOCK = Regex("""^([01]?\d|2[0-3]):([0-5]\d)$""")

/** ISO day (and `THH:mm:00` when the von/bis cell has a time) from a Terminliste date cell such as "Mo, 16.11.2026". */
private fun terminStamp(dateCell: String, clockCell: String): String {
    val day = if (DATE.containsMatchIn(dateCell)) isoDate(dateCell) else dateCell
    val clock = TERMIN_CLOCK.find(clockCell.trim()) ?: return day
    return "${day}T${clock.groupValues[1].padStart(2, '0')}:${clock.groupValues[2]}:00"
}

fun readExamsPage(html: String): PageRead<List<AgendaEvent>> {
    if (html.isBlank()) return PageRead(emptyList(), null)
    val problem = sessionProblem("", html)
    if (problem == SessionProblem.INTERACTIVE) return PageRead(emptyList(), sessionProblemText(problem))
    if (problem != SessionProblem.NONE) return PageRead(emptyList(), "Prüfungen: ${sessionProblemText(problem)}", html)
    val exams = parseRenderedTimetable(html).map { it.copy(eventType = "exam") }.ifEmpty {
        parseExamsByHeader(html).ifEmpty { parseTerminliste(html) }.map { it.copy(eventType = "exam") }
    }
    if (exams.isNotEmpty()) return PageRead(exams, null)
    if (html.contains("scheduler") || html.contains("Prüfungsplan") || html.contains("Pruefungsplan")) return PageRead(emptyList(), null)
    if (html.isNotBlank()) return PageRead(emptyList(), "Prüfungen: Seite geladen, aber nicht lesbar", html)
    return PageRead(emptyList(), null)
}

/** Course rows on page 21311: name, average (`--` is empty), then Einzelprüfungen from the nested table. */
fun parseSchulnetzCourseTable(html: String): List<SchoolGrade> = scanCourseTable(html).grades

/** [parseSchulnetzCourseTable] with the `*` of the courses that have a grade that is not released yet. */
fun scanCourseTable(html: String): GradesScan {
    if (html.isBlank()) return GradesScan(emptyList(), emptyList())
    val doc = Jsoup.parse(html)
    val table = doc.select("table").firstOrNull { candidate ->
        val header = candidate.select("tr").firstOrNull { it.closestTable() == candidate }?.let { ownTexts(it, candidate).map { cell -> foldLabel(cell) } }.orEmpty()
        header.any { placeholderCourse(it) && (it.contains("kurs") || it.contains("fach")) } && header.any { it.contains("durchschnitt") }
    } ?: return GradesScan(emptyList(), emptyList())
    val grades = mutableListOf<SchoolGrade>()
    val stars = mutableListOf<UnreleasedGrade>()
    var course = ""
    var courseId = ""
    var starCourseId = ""
    var average: Double? = null
    var courseStar = false
    var examStars = mutableListOf<UnreleasedGrade>()
    fun closeCourse() {
        if (course.isNotBlank()) {
            if (examStars.isNotEmpty()) stars += examStars else if (courseStar) stars += UnreleasedGrade(starCourseId, course)
        }
        courseStar = false
        examStars = mutableListOf()
    }
    for (row in table.select("tr").filter { it.closestTable() == table }) {
        val nested = row.selectFirst("table")
        if (nested != null) {
            if (course.isNotBlank()) {
                grades += examsFrom(nested, course, courseId, average)
                examStars += starredExams(nested, course, starCourseId)
                if (detailHasLooseStar(nested)) courseStar = true
            }
            continue
        }
        val cells = ownTexts(row, table)
        val name = withoutStar(cells.firstOrNull().orEmpty())
        if (name.isBlank() || placeholderCourse(name) || name == "--" || row.selectFirst("th") != null) {
            closeCourse()
            course = ""
            continue
        }
        closeCourse()
        course = name
        // The grades keep the first word as their courseId (changing it would re-announce marks); the stars and their
        // notice use the whole bold course code, as the server does: the first word alone is "Kurs" for every such course.
        val bold = ownCells(row, table).firstOrNull()?.selectFirst("b, strong")?.let { withoutStar(clean(it.text())) }.orEmpty()
        courseId = name.substringBefore(' ').ifBlank { name }
        starCourseId = bold.ifBlank { name }
        val avgText = cells.getOrNull(1).orEmpty()
        average = if (avgText.isBlank() || avgText == "--") null else number(avgText)
        courseStar = cellsHaveStar(ownCells(row, table))
    }
    closeCourse()
    return GradesScan(grades, stars.distinct())
}

/** Rendered dhtmlx events on the Schülerplan or Prüfungsplan page. */
fun parseRenderedTimetable(html: String): List<AgendaEvent> {
    if (html.isBlank()) return emptyList()
    val doc = Jsoup.parse(html)
    val zone = ZoneId.of("Europe/Zurich")
    val seen = linkedSetOf<String>()
    val events = mutableListOf<AgendaEvent>()
    for (element in doc.select("[event_id]")) {
        val id = element.attr("event_id")
        if (id.isBlank() || !seen.add(id)) continue
        val classes = element.className()
        if (!classes.contains("dhx_cal_event") && !classes.contains("stpt_event")) continue
        val text = clean(element.selectFirst(".stpt_event_text")?.text().orEmpty()).ifBlank { clean(element.attr("aria-label")) }
        if (text.isBlank()) continue
        val whenLine = clean(element.selectFirst(".stpt_event_date")?.text().orEmpty())
        val timed = if (element.hasAttr("data-bar-start") || element.hasAttr("data-bar-end")) element
            else element.selectFirst("[data-bar-start], [data-bar-end]")
        val startMs = timed?.attr("data-bar-start")?.toLongOrNull()
        val endMs = timed?.attr("data-bar-end")?.toLongOrNull()
        val start = if (startMs != null) Instant.ofEpochMilli(startMs).atZone(zone).toLocalDateTime().toString() else whenLine
        val end = if (endMs != null) Instant.ofEpochMilli(endMs).atZone(zone).toLocalDateTime().toString() else start
        val room = Regex("""/\s*([A-Za-z0-9.-]+)""").find(whenLine)?.groupValues?.get(1).orEmpty()
        val teacher = Regex("""Lehrperson:\s*([^;<]+)""").find(element.attr("title"))?.groupValues?.get(1)?.trim().orEmpty()
        events += AgendaEvent(
            id = id,
            start = start,
            end = end,
            text = text,
            comment = "",
            room = room,
            teachers = listOf(teacher).filter { it.isNotBlank() },
            courseId = text.substringBefore(' '),
            courseName = text.substringBefore(" ("),
            status = "",
            eventType = renderedEventType(classes, tooltipLines(element)),
            color = "",
            timetableText = text,
        )
    }
    return events
}

private fun tooltipLines(element: org.jsoup.nodes.Element): List<String> = buildList {
    if (element.attr("title").isNotBlank()) add(element.attr("title"))
    element.select("[title]").forEach { node ->
        val title = node.attr("title")
        if (title.isNotBlank()) add(title)
    }
}

/** A Prüfung or Test tooltip wins over the generic lesson block. All-day bars stay appointments. */
private fun renderedEventType(classes: String, tooltips: List<String>): String = when {
    tooltips.any(::examLead) -> "exam"
    classes.contains("event_line") -> "event"
    else -> "lesson"
}

fun parseStartRecentGrades(html: String): List<SchoolGrade> = sectionRows(html, "letzten noten").mapNotNull { cells ->
    if (cells.size < 4 || !DATE.containsMatchIn(cells[2])) return@mapNotNull null
    val mark = number(cells[3]) ?: return@mapNotNull null
    SchoolGrade(
        id = stableId("start", cells[0], cells[1], cells[2]),
        course = cells[0],
        courseId = cells[0],
        subject = cells[0],
        title = cells[1],
        date = isoDate(cells[2]),
        mark = mark,
        weight = 1.0,
        confirmed = true,
        courseGrade = null,
        comment = "",
    )
}

fun parseStartAppointments(html: String): List<AgendaEvent> = sectionRows(html, "termine").mapNotNull { cells ->
    val date = cells.firstOrNull { DATE.containsMatchIn(it) } ?: return@mapNotNull null
    val title = cells.getOrNull(3).orEmpty().ifBlank { cells.lastOrNull().orEmpty() }
    if (title.isBlank() || foldLabel(title) == "beschreibung") return@mapNotNull null
    AgendaEvent(
        id = stableId("start-term", date, title),
        start = date,
        end = cells.getOrNull(1).orEmpty().ifBlank { date },
        text = title,
        comment = "",
        room = cells.getOrNull(2).orEmpty(),
        teachers = emptyList(),
        courseId = "",
        courseName = title,
        status = "",
        eventType = "event",
        color = "",
        timetableText = title,
    )
}

fun terminlisteTotal(html: String): Int? =
    Regex("""von\s+(\d+)\s*</span>""", RegexOption.IGNORE_CASE).find(html)?.groupValues?.get(1)?.toIntOrNull()

/** Header texts and row counts for the Schulnetz log when a parser finds nothing. */
fun describeTables(html: String): String {
    if (html.isBlank()) return "tables=0"
    val doc = Jsoup.parse(html)
    val tables = doc.select("table")
    val sketches = tables.take(6).map { table ->
        val rows = table.select("tr").filter { it.closestTable() == table }
        val header = rows.firstOrNull()?.let { ownTexts(it, table).joinToString("/") { cell -> cell.take(24) } }.orEmpty()
        "rows=${rows.size}[${header.take(140)}]"
    }
    return "tables=${tables.size} " + sketches.joinToString(" | ")
}

/** Table count only. Header cells can contain names, so the log uses this instead of [describeTables]. */
fun tableCount(html: String): Int =
    if (html.isBlank()) 0 else Regex("""<table\b""", RegexOption.IGNORE_CASE).findAll(html).count()

fun parseGradesByHeader(html: String): List<SchoolGrade> = rowsByHeader(html) { header, cells ->
    val markAt = headerIndex(header, "note", "punkte")
    val dateAt = headerIndex(header, "datum")
    val courseAt = headerIndex(header, "fach", "kurs", "fachname")
    if (markAt < 0 || courseAt < 0) return@rowsByHeader null
    val mark = number(cellAt(cells, markAt)) ?: return@rowsByHeader null
    val course = cellAt(cells, courseAt)
    if (placeholderCourse(course)) return@rowsByHeader null
    val date = cellAt(cells, dateAt)
    val title = cellAt(cells, headerIndex(header, "thema", "pruefung", "titel", "bezeichnung")).ifBlank { "Note" }
    if (isSummaryGradeTitle(title) || isSummaryGradeTitle(course)) return@rowsByHeader null
    val weight = number(cellAt(cells, headerIndex(header, "gewicht"))) ?: 1.0
    SchoolGrade(
        id = stableId("grade", course, date, title, numKey(mark)),
        course = course,
        courseId = course,
        subject = course,
        title = title,
        date = if (DATE.containsMatchIn(date)) isoDate(date) else "",
        mark = mark,
        weight = weight,
        confirmed = true,
        courseGrade = null,
        comment = "",
    )
}

fun parseAbsencesByHeader(html: String): List<SchoolAbsence> {
    val found = mutableListOf<SchoolAbsence>()
    eachHeaderTable(html) { header, rows ->
        val dateAt = headerIndex(header, "datum")
        val reasonAt = headerIndex(header, "grund", "bemerkung")
        val statusAt = headerIndex(header, "status", "entschuldigt")
        val subjectAt = headerIndex(header, "lektion", "fach", "kurs")
        val timeAt = headerIndex(header, "zeit", "stunde")
        if (dateAt < 0 || (reasonAt < 0 && statusAt < 0 && subjectAt < 0)) return@eachHeaderTable
        for (cells in rows) {
            val date = cellAt(cells, dateAt)
            if (!DATE.containsMatchIn(date)) continue
            val status = cellAt(cells, statusAt)
            val deadlineAt = headerIndex(header, "entschuldig", "frist")
            found += SchoolAbsence(
                id = stableId("abs", date, cellAt(cells, reasonAt), cellAt(cells, subjectAt)),
                dateFrom = date,
                dateTo = date,
                hourFrom = cellAt(cells, timeAt),
                hourTo = "",
                subject = cellAt(cells, subjectAt),
                reason = cellAt(cells, reasonAt),
                excused = isExcusedStatus(status),
                acknowledged = false,
                status = status,
                excuseUntil = cellAt(cells, deadlineAt),
            )
        }
    }
    return found
}

fun parseExamsByHeader(html: String): List<AgendaEvent> {
    val found = mutableListOf<AgendaEvent>()
    eachHeaderTable(html) { header, rows ->
        val dateAt = headerIndex(header, "datum")
        val courseAt = headerIndex(header, "kurs", "fach", "fachname")
        val topicAt = headerIndex(header, "thema", "pruefung", "titel", "bezeichnung")
        if (dateAt < 0 || (courseAt < 0 && topicAt < 0)) return@eachHeaderTable
        if (headerIndex(header, "note", "punkte") >= 0 && courseAt < 0) return@eachHeaderTable
        for (cells in rows) {
            val date = cellAt(cells, dateAt)
            if (!DATE.containsMatchIn(date)) continue
            val title = cellAt(cells, topicAt).ifBlank { cellAt(cells, courseAt).ifBlank { "Prüfung" } }
            val course = cellAt(cells, courseAt).ifBlank { title }
            found += AgendaEvent(
                id = stableId("exam", date, course, title),
                start = isoDate(date),
                end = isoDate(date),
                text = title,
                comment = "",
                room = "",
                teachers = emptyList(),
                courseId = course,
                courseName = course,
                status = "",
                eventType = "exam",
                color = "",
                timetableText = title,
            )
        }
    }
    return found
}

/** Events the Schülerplan page already drew, or a Zeit/Fach/Raum table. */
fun parseTimetableHtml(html: String): List<AgendaEvent> {
    if (html.isBlank()) return emptyList()
    val doc = Jsoup.parse(html)
    val drawn = doc.select(".dhx_cal_event").mapNotNull { event ->
        val title = clean(event.selectFirst(".dhx_title")?.text().orEmpty())
        val body = clean(event.selectFirst(".dhx_body")?.text().orEmpty())
        val label = body.ifBlank { title }
        if (label.isBlank()) return@mapNotNull null
        AgendaEvent(
            id = event.attr("event_id").ifBlank { stableId("dhx", title, label) },
            start = title,
            end = title,
            text = label,
            comment = "",
            room = "",
            teachers = emptyList(),
            courseId = "",
            courseName = label,
            status = "",
            eventType = if (examLead(label) || tooltipLines(event).any(::examLead)) "exam" else "lesson",
            color = "",
            timetableText = label,
        )
    }
    if (drawn.isNotEmpty()) return drawn
    val found = mutableListOf<AgendaEvent>()
    eachHeaderTable(html) { header, rows ->
        val timeAt = headerIndex(header, "zeit", "von", "stunde")
        val courseAt = headerIndex(header, "fach", "kurs", "lektion")
        val roomAt = headerIndex(header, "raum", "zimmer")
        if (timeAt < 0 || courseAt < 0) return@eachHeaderTable
        for (cells in rows) {
            val course = cellAt(cells, courseAt)
            if (course.isBlank()) continue
            val time = cellAt(cells, timeAt)
            found += AgendaEvent(
                id = stableId("plan", time, course, cellAt(cells, roomAt)),
                start = time,
                end = time,
                text = course,
                comment = "",
                room = cellAt(cells, roomAt),
                teachers = emptyList(),
                courseId = course,
                courseName = course,
                status = "",
                eventType = if (examLead(course)) "exam" else "lesson",
                color = "",
                timetableText = course,
            )
        }
    }
    return found
}

/** `{url, events}` note captured from the live Schülerplan scheduler. */
fun parseSchedulerNote(note: String): Pair<String, List<AgendaEvent>> {
    if (note.isBlank()) return "" to emptyList()
    val obj = runCatching { parseJson(note) as? JsonValue.Obj }.getOrNull() ?: return "" to emptyList()
    val url = obj.string("url").orEmpty()
    val events = obj.array("events")?.items.orEmpty().mapNotNull { item ->
        val event = item as? JsonValue.Obj ?: return@mapNotNull null
        val text = event.string("text").orEmpty()
        val start = event.string("start").orEmpty()
        if (text.isBlank() && start.isBlank()) return@mapNotNull null
        AgendaEvent(
            id = event.string("id").orEmpty().ifBlank { stableId("sched", start, text) },
            start = schedulerTime(start),
            end = schedulerTime(event.string("end").orEmpty().ifBlank { start }),
            text = text,
            comment = "",
            room = event.string("room").orEmpty(),
            teachers = listOf(event.string("teacher").orEmpty()).filter { it.isNotBlank() },
            courseId = "",
            courseName = text,
            status = "",
            eventType = canonicalEventType(event.string("event_type").orEmpty().ifBlank { if (examLead(text)) "test" else "" }),
            color = "",
            timetableText = text,
        )
    }
    return url to events
}

private val SCHEDULER_EVENT = Regex("""(?is)<event\b([^>]*)>(.*?)</event>""")
private val SCHEDULER_ID_ATTR = Regex("""\bid\s*=\s*["']([^"']+)["']""")
private val SCHEDULER_FIELDS = java.util.concurrent.ConcurrentHashMap<String, Regex>()

private fun schedulerFieldRegex(name: String): Regex =
    SCHEDULER_FIELDS.getOrPut(name) { Regex("""(?is)<$name\b[^>]*>(.*?)</$name>""") }

/**
 * Events of a scheduler answer. The id is the `<identity>` field, which is stable and unique (lessons `<n>_rv_-<n>`,
 * exams `pru<n>`, appointments `trm<n>` or `w_<n>`). The `id` attribute is only the position in that one answer, so it
 * is used only when an event has no identity (older answers, other schools).
 */
fun parseSchedulerXml(xml: String): List<AgendaEvent> {
    if (xml.isBlank() || !xml.contains("<event")) return emptyList()
    return SCHEDULER_EVENT.findAll(xml).mapNotNull { block ->
        val attrs = block.groupValues[1]
        val inner = block.groupValues[2]
        fun field(name: String): String {
            val match = schedulerFieldRegex(name).find(inner) ?: return ""
            return decodeXmlText(cleanSchulnetzText(match.groupValues[1]))
        }
        val start = schedulerStamp(field("start_date"), field("vdatum"), field("vzeit"))
        if (start.isBlank()) return@mapNotNull null
        val end = schedulerStamp(field("end_date"), field("bdatum"), field("bzeit")).ifBlank { start }
        val named = listOf("fachbezeichnung", "kursbezeichnung", "bezeichnung", "fach").map { field(it) }
            .firstOrNull { it.isNotBlank() && !looksLikeCourseCode(it) }.orEmpty()
        val rawText = field("text")
        val text = if (named.isNotBlank() && (rawText.isBlank() || looksLikeCourseCode(rawText))) named else rawText
        val course = field("kurskuerzel").ifBlank { field("fachkuerzel") }.ifBlank { text }
        val room = field("zimmerkuerzel").ifBlank { field("zimmer") }
        val teacher = field("lehrerkuerzelname")
        val note = field("kommentar")
        val rawMark = field("markierung")
        val kind = field("event_type")
        val marker = lessonMarker(kind, rawMark, field("textdeco"))
        // On an exam the same field is the exam material, not a lesson mark. "none" is an empty mark.
        val material = if (canonicalEventType(kind) == "exam" && rawMark.isNotBlank() && !rawMark.equals("none", true) && !rawMark.matches(Regex("""(?i)keine(?:\s+markierung)?"""))) rawMark else ""
        val comment = if (note.isNotBlank() && material.isNotBlank() && note != material) "$note · $material" else note.ifBlank { material }
        val idAttr = SCHEDULER_ID_ATTR.find(attrs)?.groupValues?.get(1).orEmpty()
        AgendaEvent(
            id = field("identity").ifBlank { idAttr }.ifBlank { stableId("sched", start, text, course) },
            start = schedulerTime(start),
            end = schedulerTime(end),
            text = text,
            comment = comment,
            room = room,
            teachers = listOf(teacher).filter { it.isNotBlank() },
            courseId = field("kursid"),
            courseName = course.ifBlank { text },
            status = if (marker == "cancelled" || note.lowercase().contains("fällt") || note.lowercase().contains("faellt")) "cancelled" else "",
            eventType = canonicalEventType(kind),
            color = field("color"),
            timetableText = text,
            marker = marker,
            substitute = if (marker.isNotBlank()) field("neuerlehrername").ifBlank { field("neuerlehrer") } else "",
        )
    }.toList()
}

fun parseIcs(text: String): List<AgendaEvent> {
    if (!text.contains("BEGIN:VEVENT")) return emptyList()
    return text.split("BEGIN:VEVENT").drop(1).mapNotNull { block ->
        val body = block.substringBefore("END:VEVENT")
        val summary = icsValue(body, "SUMMARY") ?: return@mapNotNull null
        val start = icsValue(body, "DTSTART") ?: return@mapNotNull null
        val end = icsValue(body, "DTEND") ?: start
        val uid = icsValue(body, "UID") ?: stableId("ics", start, summary)
        AgendaEvent(
            id = uid,
            start = icsTime(start),
            end = icsTime(end),
            text = summary,
            comment = icsValue(body, "DESCRIPTION").orEmpty(),
            room = icsValue(body, "LOCATION").orEmpty(),
            teachers = emptyList(),
            courseId = "",
            courseName = summary,
            status = "",
            eventType = if (examLead(summary) || examMarker(icsValue(body, "CATEGORIES").orEmpty())) "exam" else "lesson",
            color = "",
            timetableText = summary,
        )
    }
}

fun findIcalUrl(html: String, baseUrl: String): String? {
    val href = Regex("""(?i)href=["']([^"']+\.ics[^"']*)["']""").find(html)?.groupValues?.get(1)
    val call = Regex("""(?i)icalAbo\(\s*['"]([^'"]+)['"]""").find(html)?.groupValues?.get(1)
    val raw = href ?: call ?: return null
    if (raw.startsWith("http")) return raw
    if (raw.startsWith("//")) return "https:$raw"
    return baseUrl.trimEnd('/') + "/" + raw.trimStart('/')
}

private fun sectionRows(html: String, heading: String): List<List<String>> {
    val doc = Jsoup.parse(html)
    val head = doc.select("h1, h2, h3, h4").firstOrNull { foldLabel(it.text()).contains(heading) } ?: return emptyList()
    var node = head.parent()
    repeat(4) {
        val table = node?.selectFirst("table")
        if (table != null) {
            return table.select("tr").filter { it.closestTable() == table }.map { ownTexts(it, table) }.filter { it.any(String::isNotBlank) }
        }
        node = node?.parent()
    }
    return emptyList()
}

private fun cellAt(cells: List<String>, index: Int): String =
    if (index < 0 || index >= cells.size) "" else cells[index]

private fun <T> rowsByHeader(html: String, read: (List<String>, List<String>) -> T?): List<T> {
    val found = mutableListOf<T>()
    eachHeaderTable(html) { header, rows ->
        for (cells in rows) {
            val item = read(header, cells) ?: continue
            found += item
        }
    }
    return found
}

private fun eachHeaderTable(html: String, block: (List<String>, List<List<String>>) -> Unit) {
    if (html.isBlank()) return
    val doc = Jsoup.parse(html)
    for (table in doc.select("table")) {
        val rows = table.select("tr").filter { it.closestTable() == table }
        if (rows.size < 2) continue
        val header = ownTexts(rows[0], table).map { foldLabel(it) }
        if (header.all { it.isBlank() }) continue
        val body = rows.drop(1).map { ownTexts(it, table) }.filter { cells -> cells.any { it.isNotBlank() } }
        block(header, body)
    }
}

private fun headerIndex(header: List<String>, vararg keys: String): Int =
    header.indexOfFirst { cell ->
        cell.split(' ').any { word ->
            keys.any { key ->
                if (key == "note" && (word.startsWith("notendurch") || word.startsWith("notenschnitt"))) false
                else word == key || word.startsWith(key)
            }
        }
    }

private fun foldLabel(raw: String): String =
    raw.lowercase()
        .replace("ä", "ae")
        .replace("ö", "oe")
        .replace("ü", "ue")
        .replace("ß", "ss")
        .replace(Regex("[^a-z0-9]+"), " ")
        .trim()

private fun examsFrom(detail: Element, course: String, courseId: String, average: Double?): List<SchoolGrade> {
    val exams = mutableListOf<SchoolGrade>()
    for (row in detail.select("tr").filter { it.closestTable() == detail }) {
        val cells = gradeCellTexts(row, detail)
        if (cells.isEmpty()) continue
        val first = cells[0]
        if (first == "Prüfungsgruppe" || first == "Einzelprüfungen" || isSummaryGradeTitle(first) || first.startsWith("Aktueller Durchschnitt")) continue
        // Exactly the four grade columns (Datum, Thema, Bewertung, Gewichtung) with an empty date is a
        // grade without a date; a leading empty cell before a date is the indented layout.
        val undated = cells.size == 4 && cells[0].isBlank() && cells[1].isNotBlank() && !DATE.containsMatchIn(cells[1]) &&
            !isSummaryGradeTitle(cells[1]) && (number(cells[2]) != null || number(cells[3]) != null)
        val values = if (cells[0].isBlank() && !undated) cells.drop(1) else cells
        if (values.any { isSummaryGradeTitle(it) } && !DATE.containsMatchIn(values.getOrElse(0) { "" })) continue
        if (values.size < 2 || (!undated && !DATE.containsMatchIn(values[0]))) continue
        val markCell = values.getOrElse(2) { "" }.substringBefore("Details")
        val mark = number(markCell)
        exams += SchoolGrade(
            id = stableId("exam", courseId, values[0], values[1], numKey(mark)),
            course = course,
            courseId = courseId,
            subject = course,
            title = values[1],
            date = isoDate(values[0]),
            mark = mark,
            weight = number(values.getOrElse(3) { "" }) ?: 1.0,
            confirmed = true,
            courseGrade = average,
            comment = "",
        )
    }
    return exams
}

private fun ownCells(row: Element, table: Element): List<Element> =
    row.select("th, td").filter { it.closestTable() == table }

private fun ownTexts(row: Element, table: Element): List<String> = ownCells(row, table).map { clean(it.text()) }

/**
 * Grade cells without their hover tooltips. Schulnetz puts an info icon and a hidden
 * `.mdl-tooltip` (with more numbers) after some marks; the mark is the cell's own text.
 */
private fun gradeCellTexts(row: Element, table: Element): List<String> = ownCells(row, table).map { cell ->
    val copy = cell.clone()
    copy.select(".mdl-tooltip").remove()
    withoutStar(clean(copy.text()))
}

/** The unreleased star is a marker, never part of a name, title or mark: ids and values stay what they were without it. */
private fun withoutStar(text: String): String = if ('*' in text) clean(text.replace(Regex("""\s*\*+\s*"""), " ")) else text

private fun Element.closestTable(): Element? {
    var node: Element? = this
    while (node != null) {
        if (node.tagName().equals("table", true)) return node
        node = node.parent()
    }
    return null
}

private fun clean(text: String) = text.replace(Regex("""\s+"""), " ").trim()

private fun number(text: String): Double? {
    val match = NUMBER.find(text.replace(" ", "")) ?: return null
    return parseMark(match.value) ?: match.value.replace(',', '.').toDoubleOrNull()
}

private fun isoDate(swiss: String): String {
    val match = Regex("""(\d{2})\.(\d{2})\.(\d{4})""").find(swiss) ?: return swiss
    return "${match.groupValues[3]}-${match.groupValues[2]}-${match.groupValues[1]}"
}

private fun decodeXmlText(raw: String): String = raw
    .replace("&lt;", "<")
    .replace("&gt;", ">")
    .replace("&quot;", "\"")
    .replace("&apos;", "'")
    .replace("&amp;", "&")

private fun schedulerTime(raw: String): String {
    val match = Regex("""(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})""").find(raw)
    return if (match == null) raw else "${match.groupValues[1]}T${match.groupValues[2]}:00"
}

/** `start_date` when it carries a day. Prüfungsplan rows often leave it blank and use von/bis instead. */
private fun schedulerStamp(direct: String, day: String, clock: String): String {
    val dated = if (hasSchedulerDay(direct)) direct else ""
    val raw = dated.ifBlank {
        if (!hasSchedulerDay(day)) "" else if (Regex("""\d{2}:\d{2}""").containsMatchIn(clock)) "$day $clock" else day
    }
    if (raw.isBlank()) return ""
    val swiss = Regex("""(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ T](\d{2}:\d{2}))?""").find(raw) ?: return raw
    val date = "${swiss.groupValues[3]}-${swiss.groupValues[2].padStart(2, '0')}-${swiss.groupValues[1].padStart(2, '0')}"
    val time = swiss.groupValues[4]
    return if (time.isBlank()) date else "$date $time"
}

private fun hasSchedulerDay(raw: String): Boolean =
    Regex("""\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{4}""").containsMatchIn(raw)

private fun icsValue(block: String, name: String): String? =
    Regex("""(?m)^$name(?:;[^:]*)?:(.+)$""").find(block)?.groupValues?.get(1)?.trim()?.replace("\\n", "\n")?.replace("\\,", ",")

private fun icsTime(raw: String): String {
    val compact = Regex("""(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z|[+-]\d{2}:?\d{2})?""", RegexOption.IGNORE_CASE).find(raw)
    if (compact != null) {
        val g = compact.groupValues
        val local = java.time.LocalDateTime.of(g[1].toInt(), g[2].toInt(), g[3].toInt(), g[4].toInt(), g[5].toInt(), 0)
        val zone = g[7]
        if (zone.isNotEmpty()) {
            val offset = runCatching {
                if (zone.equals("Z", ignoreCase = true)) java.time.ZoneOffset.UTC
                else java.time.ZoneOffset.of(if (zone.length == 5) zone.substring(0, 3) + ":" + zone.substring(3) else zone)
            }.getOrNull()
            // UTC and offset times are instants: show them as Zurich wall-clock time (the same as the server).
            if (offset != null) {
                return local.atOffset(offset).atZoneSameInstant(java.time.ZoneId.of("Europe/Zurich"))
                    .toLocalDateTime().let { "%04d-%02d-%02dT%02d:%02d:00".format(it.year, it.monthValue, it.dayOfMonth, it.hour, it.minute) }
            }
        }
        return "${g[1]}-${g[2]}-${g[3]}T${g[4]}:${g[5]}:00"
    }
    val day = Regex("""(\d{4})(\d{2})(\d{2})""").find(raw) ?: return raw
    return "${day.groupValues[1]}-${day.groupValues[2]}-${day.groupValues[3]}"
}

/** Whether an absence status reads as excused. "unentschuldigt" and "nicht entschuldigt" do not. */
internal fun isExcusedStatus(status: String): Boolean {
    val s = status.lowercase()
    return s.startsWith("ja") || (s.contains("entschuldigt") && !s.contains("unentschuldigt") && !s.contains("nicht")) || s.contains("bewilligt")
}
