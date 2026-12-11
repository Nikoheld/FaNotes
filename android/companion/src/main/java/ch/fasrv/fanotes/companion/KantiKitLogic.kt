package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.schulnetz.CourseSummary
import ch.fasrv.fanotes.schulnetz.MensaMenu
import ch.fasrv.fanotes.schulnetz.WeightedMark
import ch.fasrv.fanotes.schulnetz.activeCourses
import ch.fasrv.fanotes.schulnetz.countingMarks
import ch.fasrv.fanotes.schulnetz.isSportCourse
import ch.fasrv.fanotes.schulnetz.roundToHalf
import ch.fasrv.fanotes.schulnetz.weightedAverage
import ch.fasrv.fanotes.schulnetz.wunschnote
import ch.fasrv.fanotes.schulnetz.cleanSchulnetzText
import ch.fasrv.fanotes.schulnetz.isAddedLesson
import ch.fasrv.fanotes.schulnetz.isCancelled
import ch.fasrv.fanotes.schulnetz.isChangedLesson
import ch.fasrv.fanotes.schulnetz.isMovedLesson
import ch.fasrv.fanotes.schulnetz.isSubstitution
import ch.fasrv.fanotes.schulnetz.looksLikeCourseCode
import ch.fasrv.fanotes.vault.VaultNode
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/*
 * Pure rules behind the shared redesign components (KantiKit.kt). No Compose, so they are unit-tested on the JVM.
 */

/** Colour family of a chip, badge or change row. */
enum class KitTone { Accent, Warning, Danger, Success, Neutral }

// ---------------------------------------------------------------------------------------------
// Urgency: "heute", "morgen", "in 3 Tagen", "1 Tag zu spät", "18. Dez."

enum class UrgencyKind { Overdue, Today, Tomorrow, InDays, Later }

/** How far [day] is from [today]; [days] is negative when overdue. */
data class Urgency(val kind: UrgencyKind, val days: Int)

fun urgencyOf(day: LocalDate, today: LocalDate): Urgency {
    val days = ChronoUnit.DAYS.between(today, day).toInt()
    val kind = when {
        days < 0 -> UrgencyKind.Overdue
        days == 0 -> UrgencyKind.Today
        days == 1 -> UrgencyKind.Tomorrow
        days <= 6 -> UrgencyKind.InDays
        else -> UrgencyKind.Later
    }
    return Urgency(kind, days)
}

/** Overdue is red; an exam within a week is amber; a task due today or tomorrow is the accent; the rest is quiet. */
fun urgencyTone(urgency: Urgency, exam: Boolean): KitTone = when (urgency.kind) {
    UrgencyKind.Overdue -> KitTone.Danger
    UrgencyKind.Today, UrgencyKind.Tomorrow -> if (exam) KitTone.Warning else KitTone.Accent
    UrgencyKind.InDays -> if (exam) KitTone.Warning else KitTone.Neutral
    UrgencyKind.Later -> KitTone.Neutral
}

// ---------------------------------------------------------------------------------------------
// Short subject names for the day band and the week grid.

private val SHORT_SUBJECTS = linkedMapOf(
    "bildnerisches gestalten" to "BG", "wirtschaft und recht" to "WR", "deutsch" to "D", "englisch" to "E", "english" to "E",
    "mathematik" to "Ma", "mathe" to "Ma", "physik" to "Ph", "französisch" to "Fr", "franzoesisch" to "Fr", "biologie" to "Bio",
    "sport" to "Sp", "chemie" to "Ch", "geschichte" to "Gs", "geografie" to "Gg", "geographie" to "Gg", "musik" to "Mu",
    "italienisch" to "It", "latein" to "La", "spanisch" to "Spa", "informatik" to "In", "philosophie" to "Phi", "religion" to "Rel",
    "ethik" to "Eth", "griechisch" to "Gr", "russisch" to "Ru", "chinesisch" to "Chi", "psychologie" to "Psy", "pädagogik" to "Pä",
    "klassenstunde" to "KS", "wirtschaft" to "Wi", "recht" to "Re", "theater" to "Th", "werken" to "We",
)
private val SHORT_SKIP = setOf("und", "and", "et", "e", "de", "la", "le", "der", "die", "das")

/** "Mathematik" -> "Ma", "Bildnerisches Gestalten" -> "BG", unknown -> initials or the first two letters. Never longer than four characters. */
fun subjectShort(raw: String): String {
    val name = cleanSchulnetzText(raw).trim()
    if (name.isEmpty()) return ""
    if (name.length <= 3) return name
    val lower = name.lowercase()
    SHORT_SUBJECTS[lower]?.let { return it }
    SHORT_SUBJECTS.entries.firstOrNull { lower.startsWith(it.key + " ") || lower.startsWith(it.key + "-") }?.let { return it.value }
    if (looksLikeCourseCode(name)) return name.take(4)
    val words = name.split(Regex("[\\s\\-/]+")).filter { it.isNotEmpty() && it[0].isLetter() && it.lowercase() !in SHORT_SKIP }
    if (words.size >= 2) return words.take(3).joinToString("") { it.first().uppercase() }
    return name.take(2).replaceFirstChar { it.uppercase() }
}

// ---------------------------------------------------------------------------------------------
// Homework in its lesson.

private fun subjectKey(raw: String?): String = cleanSchulnetzText(raw.orEmpty()).trim().lowercase()

/** True when [subject] names the lesson: its title, its Schulnetz label or course, or the user's alias for it. */
fun lessonMatchesSubject(entry: AgendaEntry, subject: String, aliases: Map<String, String> = emptyMap()): Boolean {
    val key = subjectKey(subject)
    if (key.isEmpty()) return false
    val school = entry.school
    val names = listOf(entry.title, school?.label, school?.courseName, school?.text, school?.timetableText, aliases[entry.title])
    return names.any { subjectKey(it) == key }
}

/** The lesson a task is due in: the first held lesson of its subject on its due day; null when there is none. */
fun lessonForTask(task: HomeworkTask, lessons: List<AgendaEntry>, aliases: Map<String, String> = emptyMap()): AgendaEntry? {
    val due = task.dueDate?.take(10)?.takeIf { it.length == 10 } ?: return null
    return lessons.asSequence()
        .filter { it.kind == AgendaKind.Lesson && it.day.toString() == due && it.school?.isCancelled() != true && it.start.isNotBlank() }
        .filter { lessonMatchesSubject(it, task.subject, aliases) }
        .minByOrNull { it.start }
}

/** Tasks due in [lesson] (see [lessonForTask]); [dayLessons] are all lessons of that day. Done tasks stay, so a tick can be undone. */
fun tasksForLesson(lesson: AgendaEntry, tasks: List<HomeworkTask>, dayLessons: List<AgendaEntry>, aliases: Map<String, String> = emptyMap()): List<HomeworkTask> =
    tasks.filter { it.dueDate?.take(10) == lesson.day.toString() && lessonForTask(it, dayLessons, aliases)?.key == lesson.key }

/**
 * Slot for "fits the next lesson": a note that belongs to a lesson. Needs a folder-to-subject contract that does not exist yet,
 * so nothing sets it and the slot stays hidden. A matcher that throws counts as no match.
 */
object LessonNotes {
    @Volatile var matcher: ((AgendaEntry, List<VaultNode>) -> VaultNode?)? = null
    fun noteFor(lesson: AgendaEntry, notes: List<VaultNode>): VaultNode? = matcher?.let { runCatching { it(lesson, notes) }.getOrNull() }
}

// ---------------------------------------------------------------------------------------------
// Day band.

enum class SegmentState { Past, Focus, Upcoming }
enum class SegmentChange { None, Substitution, Changed, Cancelled }

data class BandSegment(val key: String, val start: String, val end: String, val short: String, val title: String, val state: SegmentState, val change: SegmentChange)

/**
 * The lessons of one day as band segments. [nowBefore] is the index of the segment the now tick stands before (only between
 * two lessons, never inside one); [focusIndex] is the raised segment or -1; [held] counts lessons that are not cancelled; [end]
 * is when the last held lesson ends.
 */
data class DayBandModel(val segments: List<BandSegment>, val nowBefore: Int?, val focusIndex: Int, val held: Int, val end: String)

fun lessonChange(entry: AgendaEntry): SegmentChange {
    val school = entry.school ?: return SegmentChange.None
    return when {
        school.isCancelled() -> SegmentChange.Cancelled
        school.isSubstitution() -> SegmentChange.Substitution
        school.isMovedLesson() || school.isAddedLesson() || school.isChangedLesson() -> SegmentChange.Changed
        else -> SegmentChange.None
    }
}

/** [clock] is minutes since midnight on the band's day, or -1 when the band is not today. */
fun dayBandModel(lessons: List<AgendaEntry>, clock: Int, focusKey: String?, title: (AgendaEntry) -> String = { it.title }): DayBandModel {
    val sorted = lessons.filter { it.start.isNotBlank() }.sortedBy { it.start }
    var running = -1
    val segments = sorted.mapIndexed { index, lesson ->
        val start = clockMinutes(lesson.start) ?: 0
        val end = clockMinutes(lesson.end) ?: start
        val inside = clock >= 0 && start <= clock && clock < end
        if (inside && running < 0) running = index
        val state = when {
            lesson.key == focusKey || inside -> SegmentState.Focus
            clock >= 0 && end <= clock -> SegmentState.Past
            else -> SegmentState.Upcoming
        }
        val name = title(lesson)
        BandSegment(lesson.key, lesson.start, lesson.end, subjectShort(name), name, state, lessonChange(lesson))
    }
    val focus = segments.indexOfFirst { it.state == SegmentState.Focus }
    val nowBefore = if (clock < 0 || running >= 0) null else sorted.indices.firstOrNull { i ->
        i > 0 && (clockMinutes(sorted[i - 1].end) ?: 0) <= clock && clock < (clockMinutes(sorted[i].start) ?: 0)
    }
    val held = sorted.filter { it.school?.isCancelled() != true }
    return DayBandModel(segments, nowBefore, focus, held.size, held.lastOrNull()?.let { it.end.ifBlank { it.start } }.orEmpty())
}

// ---------------------------------------------------------------------------------------------
// Changes of a day: substitutions, cancellations, moved or extra lessons.

data class DayChange(val entry: AgendaEntry, val change: SegmentChange, val minutes: Int?, val note: String)

private val GENERIC_CANCEL = Regex("f(ä|ae)llt aus|entf(ä|ae)llt|ausfall|cancel", RegexOption.IGNORE_CASE)

/** Lesson changes of one day in time order. [note] is the school's comment, without a comment that only repeats "fällt aus". */
fun dayChanges(lessons: List<AgendaEntry>): List<DayChange> = lessons.filter { it.kind == AgendaKind.Lesson }.sortedBy { it.start }.mapNotNull { entry ->
    val change = lessonChange(entry)
    if (change == SegmentChange.None) return@mapNotNull null
    val start = clockMinutes(entry.start)
    val end = clockMinutes(entry.end)
    val comment = cleanSchulnetzText(entry.school?.comment.orEmpty()).trim()
    val note = if (change == SegmentChange.Cancelled && GENERIC_CANCEL.containsMatchIn(comment)) "" else comment
    DayChange(entry, change, if (start != null && end != null && end > start) end - start else null, note)
}

// ---------------------------------------------------------------------------------------------
// Numbers.

/** A mark or average with exactly [decimals] places in the app's comma format ("4,50", not "4,5"); "–" when unknown. */
fun fixedMark(value: Double?, decimals: Int = 2): String {
    if (value == null || !value.isFinite()) return "–"
    return BigDecimal.valueOf(value).setScale(decimals.coerceIn(0, 3), RoundingMode.HALF_UP).toPlainString().replace('.', ',')
}

/** [fixedMark] in the app language's number format, for averages that stand in one column. */
fun uiAverage(value: Double?, decimals: Int = 2): String = localizedNumber(fixedMark(value, decimals))

// ---------------------------------------------------------------------------------------------
// "When was this note edited": "gerade eben", "vor 5 Min.", "vor 2 Std.", "heute, 16:20", "gestern", "Montag", "4. Dez."

enum class EditAgoKind { JustNow, Minutes, Hours, TodayAt, Yesterday, Weekday, Date }
data class EditAgo(val kind: EditAgoKind, val amount: Long, val at: java.time.ZonedDateTime)

fun editAgo(modifiedMs: Long, nowMs: Long, zone: ZoneId): EditAgo {
    val at = Instant.ofEpochMilli(modifiedMs).atZone(zone)
    val now = Instant.ofEpochMilli(nowMs).atZone(zone)
    val minutes = (nowMs - modifiedMs).coerceAtLeast(0) / 60_000
    val days = ChronoUnit.DAYS.between(at.toLocalDate(), now.toLocalDate())
    return when {
        minutes < 1 -> EditAgo(EditAgoKind.JustNow, 0, at)
        minutes < 60 -> EditAgo(EditAgoKind.Minutes, minutes, at)
        // Elapsed time decides inside the hours window, so 23:30 -> 00:45 reads "vor 1 Std.", not "gestern".
        minutes < 6 * 60 -> EditAgo(EditAgoKind.Hours, minutes / 60, at)
        days == 0L -> EditAgo(EditAgoKind.TodayAt, 0, at)
        days == 1L -> EditAgo(EditAgoKind.Yesterday, 1, at)
        days in 2..6 -> EditAgo(EditAgoKind.Weekday, days, at)
        else -> EditAgo(EditAgoKind.Date, days, at)
    }
}

// ---------------------------------------------------------------------------------------------
// Mensa at a glance.

/** The main dish, the vegetarian one when it is another dish, and how many more there are. */
data class MensaGlance(val main: MensaMenu, val vegi: MensaMenu?, val more: Int)

private fun MensaMenu.isVegi(): Boolean = label.contains("vegi", true) || label.contains("vegan", true) || label.contains("veget", true)
private fun MensaMenu.isSide(): Boolean = label.contains("salat", true) || label.contains("salad", true)

/**
 * The whole dish in one line: name plus description, so a tile shows everything the Mensa lists. A description that
 * starts lower case continues the name ("Hörnligratin mit Wintergemüse"), otherwise it follows after a comma. The
 * student price is added when it differs from [main]'s, so a tile that shows one price never hides another.
 */
fun mensaDishText(menu: MensaMenu, main: MensaMenu? = null): String {
    val description = menu.description.trim()
    val text = when {
        description.isEmpty() -> menu.name.trim()
        menu.name.isBlank() -> description
        description.first().isLowerCase() -> "${menu.name.trim()} $description"
        else -> "${menu.name.trim()}, $description"
    }
    val price = menu.studentPrice
    return if (main != null && price != null && price != main.studentPrice) "$text · ${ch.fasrv.fanotes.schulnetz.mensaPrice(price)}" else text
}

fun mensaGlance(menus: List<MensaMenu>): MensaGlance? {
    if (menus.isEmpty()) return null
    val main = menus.firstOrNull { !it.isSide() } ?: menus.first()
    val vegi = if (main.isVegi()) null else menus.firstOrNull { it !== main && it.isVegi() }
    return MensaGlance(main, vegi, menus.size - 1 - (if (vegi != null) 1 else 0))
}

// ---------------------------------------------------------------------------------------------
// Grades: the weakest subject below a rounded 4 and what the next test needs (Noten and Schule heroes).

/**
 * [needed] is the mark (in half steps) the next test of [nextWeight] needs so the average rounds to 4 again; [after] is the
 * average with that mark; [achievable] is false when even a 6 is not enough.
 */
data class CourseOutlook(val course: CourseSummary, val needed: Double?, val after: Double?, val achievable: Boolean, val nextWeight: Double)

private const val PASS_MARK = 4.0
private const val MAX_MARK = 6.0

/** The active, non-sport course with the lowest average whose report mark is below 4; null when there is none. */
fun weakestCourse(courses: List<CourseSummary>, nextWeight: Double = 1.0): CourseOutlook? {
    val course = belowFour(courses).minByOrNull { it.average ?: MAX_MARK } ?: return null
    val counted = countingMarks(course.marks)
    val wish = wunschnote(counted, 3.75, nextWeight)
    val after = wish.neededHalf?.let { weightedAverage(counted + WeightedMark(it, nextWeight)) }
    return CourseOutlook(course, wish.neededHalf, after, wish.achievable, nextWeight)
}

/** Active, non-sport courses whose report mark (average rounded to a half) is below 4. */
fun belowFour(courses: List<CourseSummary>): List<CourseSummary> =
    activeCourses(courses).filter { !isSportCourse(it.label) && (it.zeugnis ?: it.average?.let(::roundToHalf) ?: return@filter false) < PASS_MARK }
