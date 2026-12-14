package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import org.jsoup.Jsoup
import java.time.LocalDate

/**
 * The rows of a list page: the JSON object after `gridDataAndConfiguration:`. With rows the data sits in
 * `data.data[]`; `"data":{"status":"fail"}` on a signed-in page is an empty list. Null when the page has no grid.
 */
fun tamGridRows(html: String): List<JsonValue.Obj>? {
    val marker = html.indexOf("gridDataAndConfiguration")
    if (marker < 0) return null
    val open = html.indexOf('{', marker)
    if (open < 0) return null
    val close = matchingBracket(html, open) ?: return null
    val obj = runCatching { parseJson(html.substring(open, close + 1)) as? JsonValue.Obj }.getOrNull() ?: return null
    val data = obj.obj("data")?.array("data") ?: obj.array("data")
    if (data == null) return if (obj.obj("data")?.flexString("status") == "fail") emptyList() else null
    return data.items.mapNotNull { it as? JsonValue.Obj }
}

private val CLOCK = Regex("""(\d{1,2}):(\d{2})""")

private fun hhmm(match: MatchResult) = "${match.groupValues[1].padStart(2, '0')}:${match.groupValues[2]}"

/**
 * Absences from list 102. [lessons] (stored and just read) fill an end time when the row names only the start,
 * and give the subject's name where a lesson of that start has the row's course code. Null when the page holds
 * no absence list (signed out, other layout).
 */
fun parseTamAbsences(html: String, school: String, lessons: List<AgendaEvent> = emptyList()): List<SchoolAbsence>? {
    val rows = tamGridRows(html) ?: return null
    return rows.mapNotNull { row ->
        val day = tamIsoDay(row.flexString("Datum")) ?: return@mapNotNull null
        val times = CLOCK.findAll(row.flexString("Zeit_Anzahl_Lekt")).toList()
        val from = times.getOrNull(0)?.let(::hhmm).orEmpty()
        var to = times.getOrNull(1)?.let(::hhmm).orEmpty()
        val code = cleanSchulnetzText(row.flexString("Kurs_Anlass"))
        val sameStart = lessons.filter { it.isLesson() && it.start.take(10) == day && from.isNotBlank() && it.start.substring(11).take(5) == from }
        val lesson = sameStart.firstOrNull { it.courseName.trim().equals(code, ignoreCase = true) }
        if (to.isBlank() && from.isNotBlank()) to = (lesson ?: sameStart.singleOrNull())?.end?.takeIf { it.length >= 16 }?.substring(11, 16).orEmpty()
        val status = row.flexString("Status")
        val id = row.flexString("AbsenceEventID").ifBlank { stableId("x", day, code, from) }
        SchoolAbsence(
            id = "tam-$school-abs-$id",
            dateFrom = day,
            dateTo = day,
            hourFrom = from,
            hourTo = to,
            subject = lesson?.text?.takeIf { it.isNotBlank() } ?: code,
            reason = listOf(row.flexString("Absenztyp").ifBlank { row.flexString("Absenzgruppe") }, row.flexString("Comment"))
                .map(::cleanSchulnetzText).filter { it.isNotBlank() }.joinToString(" · "),
            excused = isExcusedStatus(status),
            acknowledged = status.isNotBlank() && !status.lowercase().contains("offen"),
            status = cleanSchulnetzText(status),
            points = null,
        )
    }
}

private val MONTHS = listOf("januar", "februar", "märz", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "dezember")
private val DATE_TEXT = Regex("""(\d{1,2})\.\s*([A-Za-zÄÖÜäöü]+)\.?\s+(\d{4})""")

private fun monthNumber(name: String): Int? {
    val folded = name.lowercase().replace("ae", "ä").let { if (it == "maerz") "märz" else it }
    MONTHS.indexOf(folded).takeIf { it >= 0 }?.let { return it + 1 }
    if (folded.length >= 3) return MONTHS.indexOfFirst { it.startsWith(folded.take(3)) }.takeIf { it >= 0 }?.plus(1)
    return null
}

/**
 * School appointments from `index/all-appointments`: `ul.content > li` with an `h3` date line, the title as the
 * rest of the text, an optional description and location. All-day appointments end on their last day. Null when the page
 * has no such list (another layout), so the stored appointments stay.
 */
fun parseTamAppointments(html: String, school: String): List<AgendaEvent>? {
    val doc = Jsoup.parse(html)
    if (doc.selectFirst("ul.content") == null) return null
    return doc.select("ul.content > li").mapNotNull { item ->
        val line = item.selectFirst("h3")?.text().orEmpty()
        val days = DATE_TEXT.findAll(line).mapNotNull { match ->
            val month = monthNumber(match.groupValues[2]) ?: return@mapNotNull null
            runCatching { LocalDate.of(match.groupValues[3].toInt(), month, match.groupValues[1].toInt()) }.getOrNull()
        }.toList()
        val first = days.firstOrNull() ?: return@mapNotNull null
        val last = days.getOrNull(1) ?: first
        val times = CLOCK.findAll(line).toList()
        val description = item.selectFirst(".dashboard-newsticker-description")?.text().orEmpty().trim()
        val location = item.selectFirst(".dashboard-newsticker-location")?.text().orEmpty().trim()
        val copy = item.clone()
        copy.select("h3, .dashboard-newsticker-description, .dashboard-newsticker-location").remove()
        val title = cleanSchulnetzText(copy.text())
        if (title.isBlank()) return@mapNotNull null
        val start = times.getOrNull(0)?.let { "${first}T${hhmm(it)}:00" } ?: first.toString()
        val end = when {
            times.isEmpty() -> last.toString()
            else -> "${last}T${hhmm(times.getOrElse(1) { times[0] })}:00"
        }
        AgendaEvent(
            id = "tam-$school-termin-" + stableId("t", first.toString(), title).removePrefix("t-"),
            start = start, end = end, text = title, comment = description, room = location, teachers = emptyList(),
            courseId = "", courseName = title, status = "", eventType = "event", color = "", timetableText = title,
        )
    }
}
