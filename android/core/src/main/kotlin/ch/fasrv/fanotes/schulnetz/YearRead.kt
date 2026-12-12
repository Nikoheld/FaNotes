package ch.fasrv.fanotes.schulnetz

import java.time.LocalDate
import java.time.ZonedDateTime

/*
 * One request for the school year, Termine from the timetable, and the stable ids of the scheduler answers.
 * Mirrored in fanotes-site/schulnetz-logic.mjs; keep both in step.
 */

/** The school year around [today] (1 August to 31 July), widened to the semester span the page prints. */
fun schoolYearRange(today: LocalDate, span: WeekSpan?): WeekSpan {
    val startYear = if (today.monthValue >= 8) today.year else today.year - 1
    var start = LocalDate.of(startYear, 8, 1)
    var end = LocalDate.of(startYear + 1, 7, 31)
    if (span != null) {
        if (span.start.isBefore(start)) start = span.start
        if (span.end.isAfter(end)) end = span.end
    }
    return WeekSpan(start, end)
}

/** The answer ends with its closing `</data>`: a cut-off body is never taken for a timetable. */
fun rangeAnswerComplete(body: String): Boolean = body.trimEnd().endsWith("</data>")

/** A kind of scheduler event as the school names it (`0_stp`, `1_pru`, `5_trm`). */
private fun scheduleKind(event: AgendaEvent): String = cleanSchulnetzText(event.eventType).lowercase()

/** An appointment of the timetable feed (`5_trm`) that is not an exam by its title. */
fun AgendaEvent.isFeedAppointment(): Boolean = scheduleKind(this) == "5_trm" && !isExamLike()

/**
 * The appointments of a good range answer, in the shape [parseTerminliste] stores them. An all-day entry (both ends at
 * 00:00, the end on the day AFTER its last day) is a day (or a run of days) without a clock: start and end are ISO days and
 * the end is the LAST day, exactly as [terminStamp] yields them for a Terminliste row without von/bis.
 */
fun termineFromRange(parsed: List<AgendaEvent>): List<AgendaEvent> =
    parsed.asSequence().filter { it.isFeedAppointment() }.map { event ->
        val startDay = eventDayKey(event.start)
        val endDay = eventDayKey(event.end.ifBlank { event.start })
        val allDay = startDay.isNotBlank() && schulnetzClock(event.start) == "00:00" && schulnetzClock(event.end.ifBlank { event.start }) == "00:00"
        val title = event.text.ifBlank { event.courseName }
        val openEnd = !allDay && startDay.isNotBlank() && event.end.isNotBlank() && event.end == event.start
        val last = if (allDay && endDay > startDay) LocalDate.parse(endDay).minusDays(1).toString() else startDay
        event.copy(
            start = if (allDay) startDay else event.start,
            // A timed entry whose end equals its start has no end time in Schulnetz: the end is the day only.
            end = if (allDay) last else if (openEnd) endDay else event.end,
            text = title,
            room = "",
            teachers = emptyList(),
            courseId = "",
            courseName = title,
            status = "",
            eventType = "event",
            color = "",
            timetableText = title,
            marker = null,
            substitute = "",
        )
    }.distinctBy { it.id }.toList()

/**
 * [previous] with its appointments from [range] replaced by [termine]; lessons, exams, appointments before the range
 * start and the ones after its end stay.
 */
fun replaceAppointments(previous: List<AgendaEvent>, termine: List<AgendaEvent>, range: WeekSpan): List<AgendaEvent> {
    val kept = previous.filter { event ->
        if (event.isLesson() || event.isExamLike()) return@filter true
        // Undated leftovers (a positional id, no start) can never be matched again: they go.
        val day = eventDate(eventDay(event)) ?: return@filter false
        day.isBefore(range.start) || day.isAfter(range.end)
    }
    return kept + termine
}

/** Appointments (not lessons, not exams) the diff may call new: the ones that are not over yet. */
internal fun appointmentOver(event: AgendaEvent, now: ZonedDateTime): Boolean {
    val endDay = eventDate(eventDayKey(event.end.ifBlank { event.start })) ?: return false
    val today = now.withZoneSameInstant(SCHOOL_ZONE).toLocalDate()
    if (endDay.isBefore(today)) return true
    if (endDay.isAfter(today)) return false
    val clock = schulnetzClock(event.end.ifBlank { event.start })
    if (clock.isBlank() || clock == "00:00") return false
    val end = event.endsAt() ?: return false
    return end.isBefore(now.toInstant())
}

// --- ids -----------------------------------------------------------------------------------------------------------

private val STABLE_LESSON_ID = Regex("""^\d+_[A-Za-z]+_-?\d+$""")
private val STABLE_EXAM_ID = Regex("""^pru\d+$""")

/** A lesson id that is the scheduler's `<identity>`: it names the lesson in every week and every answer. */
fun stableLessonId(id: String): Boolean = STABLE_LESSON_ID.matches(cleanSchulnetzText(id))

private fun stableExamId(id: String): Boolean = STABLE_EXAM_ID.matches(cleanSchulnetzText(id))

/**
 * The first read after the scheduler ids changed from positions (`0`, `1`, …) to identities: [previous] holds the old ids,
 * [next] the new. A stored lesson or exam without a stable id takes the id of the one entry of [next] that is the same
 * thing (lessons: the day, the start clock and the course, whatever the room says; exams: the day and the title), so
 * the diff compares them and a real change in that read is one change, not a removal plus a new entry. Ambiguous
 * matches keep their old id.
 */
fun alignScheduleIds(previous: SchulnetzSnapshot, next: SchulnetzSnapshot): SchulnetzSnapshot {
    val nextLessons = next.events.filter { it.isLesson() && stableLessonId(it.id) }
    val nextExams = next.exams.filter { stableExamId(it.id) }
    if (nextLessons.isEmpty() && nextExams.isEmpty()) return previous
    val knownLessonIds = previous.events.filter { it.isLesson() }.mapTo(HashSet()) { it.id }
    val renames = HashMap<AgendaEvent, String>()
    val oldLessons = previous.events.filter { it.isLesson() && !stableLessonId(it.id) }
    if (oldLessons.isNotEmpty()) {
        val oldByKey = oldLessons.groupBy { lessonKey(it) }
        val newByKey = nextLessons.filter { it.id !in knownLessonIds }.groupBy { lessonKey(it) }
        for ((key, olds) in oldByKey) {
            if (key.isBlank()) continue
            val news = newByKey[key].orEmpty()
            if (olds.size == 1 && news.size == 1 && sameCourseLoose(olds[0], news[0])) renames[olds[0]] = news[0].id
        }
    }
    val oldExams = previous.exams.filter { !stableExamId(it.id) }
    val examRenames = HashMap<AgendaEvent, String>()
    if (oldExams.isNotEmpty()) {
        val knownExamIds = previous.exams.mapTo(HashSet()) { it.id }
        val oldByKey = oldExams.groupBy { examKey(it) }
        val newByKey = nextExams.filter { it.id !in knownExamIds }.groupBy { examKey(it) }
        for ((key, olds) in oldByKey) {
            if (key.isBlank()) continue
            val news = newByKey[key].orEmpty()
            if (olds.size == 1 && news.size == 1) examRenames[olds[0]] = news[0].id
        }
    }
    if (renames.isEmpty() && examRenames.isEmpty()) return previous
    return previous.copy(
        events = previous.events.map { event -> renames[event]?.let { event.copy(id = it) } ?: event },
        exams = previous.exams.map { event -> examRenames[event]?.let { event.copy(id = it) } ?: event },
    )
}

private fun lessonKey(event: AgendaEvent): String {
    val day = eventDayKey(event.start)
    val clock = schulnetzClock(event.start).let { if (it == "00:00") "" else it }
    return if (day.isBlank() || clock.isBlank()) "" else "$day|$clock"
}

private fun examKey(event: AgendaEvent): String {
    val label = listOf(event.text, event.timetableText, event.courseName).map { cleanSchulnetzText(it).lowercase() }.firstOrNull { it.isNotBlank() }.orEmpty()
    val day = eventDayKey(event.start)
    return if (label.isBlank() || day.isBlank()) "" else "$day|$label"
}

private fun sameCourseLoose(left: AgendaEvent, right: AgendaEvent): Boolean {
    fun keys(event: AgendaEvent) = listOf(event.courseName, event.text, event.timetableText, event.courseId)
        .map { cleanSchulnetzText(it).lowercase() }.filter { it.isNotBlank() }
        .flatMap { listOf(it, it.substringBefore(' ').trim(), it.substringBefore('(').trim()) }.filter { it.length >= 2 }.toSet()
    val other = keys(right)
    return keys(left).any { it in other }
}

// --- unreleased grades ---------------------------------------------------------------------------------------------

/** Id of the "grade entered" notice. Identical on the server: `unreleased:<courseId>:<date>:<title>:<n>`. */
fun unreleasedChangeId(entry: UnreleasedGrade, marks: Int): String = "unreleased:${entry.courseId}:${entry.date}:${entry.title}:$marks"

fun isUnreleasedChange(change: SchulnetzChange): Boolean = change.category == "grade" && change.id.startsWith("unreleased:")

/**
 * A star that was not in [previous]. A previous snapshot without the list is a baseline (no notice); an empty one is
 * "none". A course whose star only moves between the course and one of its exams is not news; a further exam with its own
 * star in a course that had exam stars is.
 */
/**
 * The courseKey of the grades a star belongs to. The Kurs/Durchschnitt page lists the whole bold course code for a star
 * but the grades keep its first word as their id; the notice and the Noten screen find the course by the grades' key.
 */
fun gradeCourseKeyOf(star: UnreleasedGrade, grades: List<SchoolGrade>): String =
    grades.firstOrNull { it.courseKey == star.courseId }?.courseKey
        ?: grades.firstOrNull { it.course == star.course && it.courseKey == star.courseId.substringBefore(' ') }?.courseKey
        ?: star.courseId

/** The unreleased stars with their course id as the grades of the same course carry it. */
fun SchulnetzSnapshot.starsByGradeKey(): List<UnreleasedGrade> =
    unreleasedGrades.orEmpty().map { it.copy(courseId = gradeCourseKeyOf(it, grades)) }

fun unreleasedChanges(previous: SchulnetzSnapshot, next: SchulnetzSnapshot): List<SchulnetzChange> {
    val before = previous.unreleasedGrades ?: return emptyList()
    val after = next.unreleasedGrades ?: return emptyList()
    val withMarks = next.grades.withoutSummaryGrades().filter { it.mark != null }
    // The grades of a Kurs/Durchschnitt page carry the first word of the course code as their id, its stars the whole code.
    fun marksOf(entry: UnreleasedGrade) = withMarks.count {
        it.courseKey == entry.courseId || (it.course == entry.course && it.courseKey == entry.courseId.substringBefore(' '))
    }
    val out = mutableListOf<SchulnetzChange>()
    for (entry in after) {
        val had = before.filter { it.courseId == entry.courseId }
        val examStars = had.filter { it.title.isNotBlank() || it.date.isNotBlank() }
        val known = when {
            had.isEmpty() -> false
            entry.title.isBlank() && entry.date.isBlank() -> true
            examStars.isEmpty() -> true
            else -> examStars.any { it.title == entry.title && it.date == entry.date }
        }
        if (known) continue
        val course = entry.course.ifBlank { entry.courseId }
        val body = (if (entry.title.isBlank()) course else "$course · ${entry.title}") + ": noch nicht freigegeben"
        out += linkedChange(
            id = unreleasedChangeId(entry, marksOf(entry)),
            category = "grade",
            title = "Note eingetragen",
            body = body,
            targetId = "",
            courseId = entry.courseId,
            date = entry.date,
        )
    }
    return out
}
