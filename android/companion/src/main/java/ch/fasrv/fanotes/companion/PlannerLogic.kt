package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.schulnetz.isCancelled
import java.time.LocalDate

/*
 * Pure rules behind the redesigned Planer (Tag and Woche). No Compose, so they are unit-tested on the JVM.
 */

private fun lessonsOf(entries: List<AgendaEntry>) = entries.filter { it.kind == AgendaKind.Lesson && it.start.isNotBlank() }

/*
 * The week grid has a real time axis: each day row is a timeline from the week's first lesson start to its last end.
 * A tile's x follows its start and its width its duration. Time with no lesson on any day of the week is compressed:
 * short breaks to the plain gap between two tiles, stretches of [LUNCH_MINUTES] or more (lunch) to the divider.
 * Everything here is in minutes and dp, so it is unit-tested without Compose.
 */

/** Idle stretches at least this long (no lesson on any day) become the dashed divider. */
const val LUNCH_MINUTES = 45

/** Start and end of an entry in minutes; a missing or broken end counts as a 45-minute lesson. Null without a start. */
fun entryMinutes(entry: AgendaEntry): Pair<Int, Int>? {
    val start = clockMinutes(entry.start) ?: return null
    val end = clockMinutes(entry.end)?.takeIf { it > start } ?: (start + 45)
    return start to end
}

/**
 * The entries a day row draws as tiles: its timed lessons, and exams with no lesson overlapping them (the school replaced
 * the lesson by the exam), sorted by start.
 */
fun weekTileEntries(entries: List<AgendaEntry>): List<AgendaEntry> {
    val lessons = lessonsOf(entries).filter { entryMinutes(it) != null }
    val spans = lessons.mapNotNull { entryMinutes(it) }
    val exams = entries.filter { e ->
        e.kind == AgendaKind.Exam && e.start.isNotBlank() && entryMinutes(e)?.let { (s, end) -> spans.none { (ls, le) -> ls < end && s < le } } == true
    }
    return (lessons + exams).sortedWith(compareBy({ it.start }, { it.end }))
}

/** A stretch of the week axis from [from] to [to] (minutes). Busy stretches scale with time; idle ones are a fixed gap, [lunch] ones the divider. */
data class AxisPiece(val from: Int, val to: Int, val busy: Boolean, val lunch: Boolean = false)

/** The shared time axis of the week grid, and the start times the header labels. Empty when the week has no tiles. */
data class WeekAxis(val pieces: List<AxisPiece>, val labels: List<Int>) {
    val start: Int? get() = pieces.firstOrNull()?.from
    val end: Int? get() = pieces.lastOrNull()?.to
    val busyMinutes: Int get() = pieces.filter { it.busy }.sumOf { it.to - it.from }
    val lunches: Int get() = pieces.count { it.lunch }
    fun isEmpty() = pieces.isEmpty()
}

/** The axis of a week from the tiles of each day (see [weekTileEntries]). */
fun weekAxis(days: Collection<List<AgendaEntry>>): WeekAxis {
    val spans = days.flatMap { day -> day.mapNotNull { entryMinutes(it) } }
    if (spans.isEmpty()) return WeekAxis(emptyList(), emptyList())
    // Merge the spans of all days into busy stretches; what lies between them is idle on every day.
    val merged = mutableListOf<IntArray>()
    spans.sortedBy { it.first }.forEach { (s, e) ->
        val last = merged.lastOrNull()
        if (last != null && s <= last[1]) last[1] = maxOf(last[1], e) else merged += intArrayOf(s, e)
    }
    val pieces = mutableListOf<AxisPiece>()
    merged.forEachIndexed { i, (s, e) ->
        if (i > 0) { val prev = merged[i - 1][1]; pieces += AxisPiece(prev, s, busy = false, lunch = s - prev >= LUNCH_MINUTES) }
        pieces += AxisPiece(s, e, busy = true)
    }
    return WeekAxis(pieces, axisLabels(days))
}

/**
 * The start times the header labels: those of the week's standard periods, used on two or more days. When that leaves
 * too few (a single school day, or days that share hardly any start), every start is labelled.
 */
fun axisLabels(days: Collection<List<AgendaEntry>>): List<Int> {
    val starts = days.map { day -> day.mapNotNull { entryMinutes(it)?.first }.toSet() }
    val all = starts.flatten().toSortedSet()
    val standard = all.filter { m -> starts.count { m in it } >= 2 }
    return if (standard.size >= minOf(3, all.size)) standard else all.toList()
}

/**
 * The axis laid out in [widthDp] (inside the day card's padding): a [label] column for the date, then the track.
 * [perMinute] is the dp of one busy minute; an idle stretch takes no room (the [gap] every tile leaves around itself
 * already separates the tiles), lunch takes [separator] plus a gap. [tile] is the width of a 45-minute tile.
 */
data class WeekGeometry(val axis: WeekAxis, val perMinute: Float, val label: Float, val gap: Float, val separator: Float) {
    val lunchWidth: Float get() = separator + gap
    val tile: Float get() = 45 * perMinute - gap

    /** The x of [minute] on the track (0 is where the track starts, right of the date column). */
    fun x(minute: Int): Float {
        var x = 0f
        for (p in axis.pieces) {
            val width = if (p.busy) (p.to - p.from) * perMinute else if (p.lunch) lunchWidth else 0f
            if (minute >= p.to) { x += width; continue }
            if (minute > p.from) x += width * (minute - p.from) / (p.to - p.from)
            break
        }
        return x
    }

    /** Left edge and width of a tile from [start] to [end], leaving half a gap on each side. */
    fun span(start: Int, end: Int): Pair<Float, Float> {
        val left = x(start)
        return (left + gap / 2) to (x(end) - left - gap).coerceAtLeast(4f)
    }

    /** The centre x of each lunch divider. */
    val dividers: List<Float> get() = axis.pieces.filter { it.lunch }.map { x(it.from) + lunchWidth / 2 }
}

/**
 * The header labels that fit: minute and centre x of each, centred over a 45-minute tile starting there. A label of
 * [textWidth] dp that would overlap the previous one kept (closer than [spacing]) is dropped.
 */
fun WeekGeometry.headerLabels(textWidth: Float, spacing: Float = 1f): List<Pair<Int, Float>> {
    val out = mutableListOf<Pair<Int, Float>>()
    axis.labels.forEach { minute ->
        val centre = x(minute) + gap / 2 + tile / 2
        val prev = out.lastOrNull()?.second
        if (prev == null || centre - textWidth / 2 >= prev + textWidth / 2 + spacing) out += minute to centre
    }
    return out
}

/** Fits the week of [axis] into [widthDp]; a 45-minute tile never gets narrower than [minTile]. */
fun weekGeometry(widthDp: Float, axis: WeekAxis, label: Float = 44f, gap: Float = 3f, separator: Float = 8f, minTile: Float = 18f): WeekGeometry {
    val track = widthDp - label - axis.lunches * (separator + gap)
    val perMinute = (track / axis.busyMinutes.coerceAtLeast(45)).coerceAtLeast((minTile + gap) / 45)
    return WeekGeometry(axis, perMinute, label, gap, separator)
}

/** A tile of one day placed in the row: [lane] of [lanes] when lessons overlap (they share the row height, stacked). */
data class WeekPlaced(val entry: AgendaEntry, val start: Int, val end: Int, val lane: Int, val lanes: Int)

/** Entries of one day that overlap share the row in lanes; a group of overlapping entries gets as many lanes as it needs at once. */
fun weekLanes(tiles: List<AgendaEntry>): List<WeekPlaced> {
    val timed = tiles.mapNotNull { e -> entryMinutes(e)?.let { (s, end) -> Triple(e, s, end) } }.sortedWith(compareBy({ it.second }, { it.third }))
    val out = mutableListOf<WeekPlaced>()
    var group = mutableListOf<Triple<AgendaEntry, Int, Int>>()
    val lanes = mutableListOf<Int>()
    var groupEnd = -1
    fun close() {
        val count = (lanes.maxOrNull() ?: 0) + 1
        group.forEachIndexed { i, (e, s, end) -> out += WeekPlaced(e, s, end, lanes[i], count) }
        group = mutableListOf(); lanes.clear()
    }
    timed.forEach { t ->
        if (group.isNotEmpty() && t.second >= groupEnd) close()
        val used = group.indices.filter { group[it].third > t.second }.map { lanes[it] }.toSet()
        var lane = 0
        while (lane in used) lane++
        group += t; lanes += lane
        groupEnd = if (group.size == 1) t.third else maxOf(groupEnd, t.third)
    }
    if (group.isNotEmpty()) close()
    return out
}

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

/** Today's row at [clock]: the tiles running now (drawn as current), else the minute where the now line stands, inside the axis only. */
data class WeekNow(val running: Set<String>, val line: Int?)

fun weekNow(axis: WeekAxis, today: List<AgendaEntry>, clock: Int): WeekNow {
    val running = today.filter { e -> entryMinutes(e)?.let { (s, end) -> clock in s until end } == true }.map { it.key }.toSet()
    if (running.isNotEmpty()) return WeekNow(running, null)
    val start = axis.start ?: return WeekNow(emptySet(), null)
    val end = axis.end ?: return WeekNow(emptySet(), null)
    return WeekNow(emptySet(), if (clock in (start + 1) until end) clock else null)
}
