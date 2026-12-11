package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.AgendaEvent
import ch.fasrv.fanotes.schulnetz.CourseSummary
import ch.fasrv.fanotes.schulnetz.SchoolAbsence
import ch.fasrv.fanotes.schulnetz.SchoolVacation
import ch.fasrv.fanotes.schulnetz.WeightedMark
import ch.fasrv.fanotes.schulnetz.cleanSchulnetzText
import ch.fasrv.fanotes.schulnetz.countingMarks
import ch.fasrv.fanotes.schulnetz.parseGradeDate
import ch.fasrv.fanotes.schulnetz.parseSchoolDate
import ch.fasrv.fanotes.schulnetz.weightedAverage
import ch.fasrv.fanotes.schulnetz.wunschnote
import java.time.DayOfWeek
import java.time.LocalDate
import kotlin.math.roundToInt

/*
 * Pure rules behind the Noten, Absenzen, Mensa and Pendeln pages of the December 2026 redesign. No Compose, so they are
 * unit-tested on the JVM (SchoolRedesignLogicTest).
 */

// ---------------------------------------------------------------------------------------------
// Mensa: the lunch break

/** A gap between two lessons, in minutes since midnight. */
data class LunchBreak(val start: Int, val end: Int) {
    val minutes: Int get() = end - start
    fun clock(minute: Int): String = "%02d:%02d".format(minute / 60, minute % 60)
    /** "12:15–13:20". */
    val range: String get() = clock(start) + "–" + clock(end)
}

private const val LUNCH_FROM = 12 * 60
private const val LUNCH_TO = 13 * 60
private const val WINDOW_FROM = 11 * 60
private const val WINDOW_TO = 14 * 60
private const val MIN_BREAK = 15

/**
 * The student's lunch break from the lessons of one day ([spans] are start/end in minutes since midnight): the gap between two
 * lessons that holds 12:00 to 13:00, or else the longest gap that lies in 11:00 to 14:00. null when the day has no such gap
 * (a day that ends before noon, or lessons through lunch).
 */
fun lunchBreak(spans: List<Pair<Int, Int>>): LunchBreak? {
    val sorted = spans.filter { it.second > it.first }.sortedBy { it.first }
    if (sorted.size < 2) return null
    val gaps = ArrayList<LunchBreak>()
    var reach = sorted[0].second
    for (i in 1 until sorted.size) {
        val (start, end) = sorted[i]
        if (start - reach >= MIN_BREAK) gaps += LunchBreak(reach, start)
        reach = maxOf(reach, end)
    }
    gaps.firstOrNull { it.start <= LUNCH_FROM && it.end >= LUNCH_TO }?.let { return it }
    return gaps.filter { it.start >= WINDOW_FROM && it.end <= WINDOW_TO }.maxByOrNull { it.minutes }
}

/** [lunchBreak] of a day's lessons; cancelled lessons still count as time at school. */
fun lunchBreakOf(lessons: List<AgendaEntry>): LunchBreak? = lunchBreak(
    lessons.filter { it.kind == AgendaKind.Lesson }.mapNotNull { e ->
        val start = clockMinutes(e.start) ?: return@mapNotNull null
        val end = clockMinutes(e.end) ?: return@mapNotNull null
        start to end
    },
)

// ---------------------------------------------------------------------------------------------
// Mensa: holidays next week

/** The holiday that covers the Monday of the week after [today]'s, with its last day; null when there is none. */
data class VacationNote(val name: String, val end: LocalDate)

fun vacationNextWeek(vacations: List<SchoolVacation>, today: LocalDate): VacationNote? {
    val monday = today.with(DayOfWeek.MONDAY).plusWeeks(1)
    return vacations.firstNotNullOfOrNull { v ->
        val start = parseDay(v.start) ?: return@firstNotNullOfOrNull null
        val end = parseDay(v.end) ?: return@firstNotNullOfOrNull null
        if (start <= monday.plusDays(4) && end >= monday && v.name.isNotBlank()) VacationNote(cleanSchulnetzText(v.name), end) else null
    }
}

private fun parseDay(raw: String): LocalDate? = runCatching { LocalDate.parse(raw.trim().take(10)) }.getOrNull() ?: parseSchoolDate(raw)

// ---------------------------------------------------------------------------------------------
// Noten

/** Mark of the next test (in half steps) that brings [course] to a rounded 4 again; the same maths as [weakestCourse]. */
fun outlookFor(course: CourseSummary, nextWeight: Double = 1.0): CourseOutlook {
    val counted = countingMarks(course.marks)
    val wish = wunschnote(counted, 3.75, nextWeight)
    val after = wish.neededHalf?.let { weightedAverage(counted + WeightedMark(it, nextWeight)) }
    return CourseOutlook(course, wish.neededHalf, after, wish.achievable, nextWeight)
}

/** A mark is new when the user was told about it (opened from a notification) or it is still covered by guess-the-grade. */
fun newMarkCount(courses: List<CourseSummary>, isNew: (WeightedMark) -> Boolean): Int = courses.sumOf { c -> c.marks.count(isNew) }

/** The date of the latest mark of a course, or null when no mark has a readable date. */
fun lastMarkDate(course: CourseSummary): LocalDate? =
    course.marks.mapNotNull { parseGradeDate(it.date)?.let { iso -> runCatching { LocalDate.parse(iso) }.getOrNull() } }.maxOrNull()

/** The first teacher the timetable names for the course; null when the course has no lessons in the snapshot. */
fun courseTeacher(events: List<AgendaEvent>, courseId: String): String? {
    if (courseId.isBlank()) return null
    return events.firstOrNull { it.courseId == courseId && it.teachers.any { t -> t.isNotBlank() } }
        ?.teachers?.firstOrNull { it.isNotBlank() }?.let(::cleanSchulnetzText)
}

// ---------------------------------------------------------------------------------------------
// Absenzen

/** Aargau school year: the 1st semester runs August to January, the 2nd February to July. */
fun absenceSemester(day: LocalDate): Int = if (day.monthValue in 2..7) 2 else 1

/** Cells of the points bar: booked, estimated and free; the bar has one cell per point of the quota. */
data class PointCells(val booked: Int, val estimated: Int, val free: Int)

fun pointCells(quota: Double?, booked: Double, estimated: Int): PointCells? {
    val total = quota?.roundToInt()?.coerceIn(1, 60) ?: return null
    val used = booked.roundToInt().coerceIn(0, total)
    val est = estimated.coerceIn(0, total - used)
    return PointCells(used, est, total - used - est)
}

/** Lessons in an absence span "07:45" to "09:20": 45 minutes each with 5 minutes between them. */
fun lessonsInSpan(from: String, to: String): Int {
    val a = clockMinutes(from) ?: return 0
    val b = clockMinutes(to) ?: return 0
    if (b <= a) return 0
    return ((b - a + 5) / 50.0).roundToInt().coerceAtLeast(1)
}

/** One excuse deadline with the absences that wait for it. */
data class ExcuseGroup(val deadline: LocalDate, val absences: List<SchoolAbsence>)

/** Open absences that carry an excuse deadline, grouped by deadline, the earliest first. */
fun excuseGroups(absences: List<SchoolAbsence>): List<ExcuseGroup> =
    absences.filter { !it.excused && it.points == null && it.excuseUntil.isNotBlank() }
        .mapNotNull { a -> parseDay(a.excuseUntil)?.let { it to a } }
        .groupBy({ it.first }, { it.second })
        .toSortedMap()
        .map { (day, list) -> ExcuseGroup(day, list.sortedWith(compareBy({ it.dateFrom }, { it.hourFrom }))) }
