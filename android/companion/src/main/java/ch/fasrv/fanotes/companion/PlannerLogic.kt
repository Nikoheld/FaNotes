package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.schulnetz.isCancelled
import java.time.LocalDate

/*
 * Pure rules behind the redesigned Planer (Tag and Woche). No Compose, so they are unit-tested on the JVM.
 */

/** One column of the week grid: a lesson slot shared by all days, "07:45" to "08:30". */
data class WeekSlot(val start: String, val end: String)

private fun lessonsOf(entries: List<AgendaEntry>) = entries.filter { it.kind == AgendaKind.Lesson && it.start.isNotBlank() }

/** The distinct lesson start times of the week in order, each with the latest end seen at that start. */
fun weekSlots(days: Collection<List<AgendaEntry>>): List<WeekSlot> {
    val ends = sortedMapOf<String, String>()
    days.forEach { day -> lessonsOf(day).forEach { ends[it.start] = maxOf(ends[it.start].orEmpty(), it.end) } }
    return ends.map { (start, end) -> WeekSlot(start, end) }
}

/** Indexes of slots that are followed by a break of 45 minutes or more (the lunch gap), where the grid draws a divider. */
fun lunchGaps(slots: List<WeekSlot>): Set<Int> = slots.indices.filter { i ->
    val end = clockMinutes(slots[i].end)
    val next = slots.getOrNull(i + 1)?.let { clockMinutes(it.start) }
    end != null && next != null && next - end >= 45
}.toSet()

/** What the week strip marks under a day: how many entries, a substitution, a cancellation, an exam. */
data class DayMarks(val entries: Int, val substitution: Boolean, val cancelled: Boolean, val exam: Boolean)

fun dayMarks(entries: List<AgendaEntry>): DayMarks {
    var sub = false; var cancelled = false; var exam = false
    entries.forEach { entry ->
        when (lessonChange(entry)) {
            SegmentChange.Cancelled -> cancelled = true
            SegmentChange.Substitution, SegmentChange.Changed -> sub = true
            SegmentChange.None -> Unit
        }
        if (entry.kind == AgendaKind.Exam) exam = true
    }
    return DayMarks(entries.size, sub, cancelled, exam)
}

/** The running lesson of today, or the next one that is held: [number] is its place in the day (1-based), [minutes] what is left or until it starts. */
data class LessonFocus(val key: String, val number: Int, val running: Boolean, val minutes: Int)

fun lessonFocus(lessons: List<AgendaEntry>, clock: Int): LessonFocus? {
    val sorted = lessonsOf(lessons).sortedBy { it.start }
    sorted.forEachIndexed { index, lesson ->
        val start = clockMinutes(lesson.start) ?: return@forEachIndexed
        val end = clockMinutes(lesson.end) ?: start
        if (lesson.school?.isCancelled() == true) return@forEachIndexed
        if (clock in start until end) return LessonFocus(lesson.key, index + 1, true, end - clock)
        if (start > clock) return LessonFocus(lesson.key, index + 1, false, start - clock)
    }
    return null
}

/** Counts for the week hero. [lessons] includes cancelled ones, as the mockup does ("34 Lektionen, 2 fallen aus"). */
data class WeekCounts(val lessons: Int, val cancelled: Int, val substitutions: Int, val changed: Int, val exams: Int, val tasks: Int, val schoolDaysLeft: Int)

fun weekCounts(agenda: Map<LocalDate, List<AgendaEntry>>, today: LocalDate): WeekCounts {
    var lessons = 0; var cancelled = 0; var subs = 0; var changed = 0; var exams = 0; var tasks = 0; var left = 0
    agenda.forEach { (day, entries) ->
        val l = lessonsOf(entries)
        lessons += l.size
        l.forEach { entry ->
            when (lessonChange(entry)) {
                SegmentChange.Cancelled -> cancelled++
                SegmentChange.Substitution -> subs++
                SegmentChange.Changed -> changed++
                SegmentChange.None -> Unit
            }
        }
        exams += entries.count { it.kind == AgendaKind.Exam }
        tasks += entries.count { it.kind == AgendaKind.Task && it.task?.done != true }
        if (day > today && day.dayOfWeek.value < 6 && l.isNotEmpty()) left++
    }
    return WeekCounts(lessons, cancelled, subs, changed, exams, tasks, left)
}

/** Open tasks due on [day]. */
fun openTasksDue(entries: List<AgendaEntry>): Int = entries.count { it.kind == AgendaKind.Task && it.task?.done != true }

/** Open tasks and exams of the days, the number the "Fristen" filter shows. */
fun deadlineCount(agenda: Map<LocalDate, List<AgendaEntry>>): Int =
    agenda.values.sumOf { day -> day.count { it.kind == AgendaKind.Exam || (it.kind == AgendaKind.Task && it.task?.done != true) } }

/** The tasks of a day that already sit inside a lesson row, so the plain "due" row is not shown twice. */
fun attachedTaskIds(lessonTasks: Map<String, List<HomeworkTask>>): Set<String> = lessonTasks.values.flatten().map { it.id }.toSet()

/** True when a lesson's slot is the one the clock is in; [nowBefore] is the slot the now line stands before (between two slots). */
data class WeekNow(val inside: Int?, val before: Int?)

fun weekNow(slots: List<WeekSlot>, clock: Int): WeekNow {
    slots.forEachIndexed { i, slot ->
        val s = clockMinutes(slot.start) ?: return@forEachIndexed
        val e = clockMinutes(slot.end) ?: s
        if (clock in s until e) return WeekNow(i, null)
        if (clock < s) return if (i == 0) WeekNow(null, null) else WeekNow(null, i)
    }
    return WeekNow(null, null)
}

/** Layout of the week grid: tile width for [slots] in [widthDp] (inside the day card's padding) after the date column and gaps. */
data class WeekGeometry(val tile: Float, val gap: Float, val label: Float, val separator: Float, val lunch: Set<Int>)

fun weekGeometry(widthDp: Float, slots: List<WeekSlot>, label: Float = 44f, gap: Float = 3f, separator: Float = 8f): WeekGeometry {
    val lunch = lunchGaps(slots)
    val n = slots.size.coerceAtLeast(1)
    val used = label + n * gap + lunch.size * (separator + gap)
    return WeekGeometry(((widthDp - used) / n).coerceAtLeast(18f), gap, label, separator, lunch)
}
