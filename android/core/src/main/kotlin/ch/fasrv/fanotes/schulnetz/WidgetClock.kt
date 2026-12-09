package ch.fasrv.fanotes.schulnetz

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/*
 * Time arithmetic of the home-screen widgets: countdowns in whole minutes, the progress of a running
 * lesson, free periods, the next exam, and when the widget must be drawn again so a countdown never
 * shows a stale minute for long. Pure, so the companion's widgets and the tests share it.
 */

/** How far ahead a widget counts down in minutes; further away it shows the clock time, which never goes stale. */
const val WIDGET_COUNTDOWN_MINUTES = 60

/** A gap between two lessons of at least this many minutes shows as a free period. */
const val WIDGET_FREE_PERIOD_MINUTES = 30

/** Whole minutes from [nowMs] to [targetMs], rounded down ("in 4 min" while 4:59 are left), never negative. */
fun minutesUntil(targetMs: Long, nowMs: Long): Int = ((targetMs - nowMs).coerceAtLeast(0L) / 60_000L).toInt()

/** Whole minutes left until [targetMs], rounded up ("1 min left" until the end), never negative. */
fun minutesLeft(targetMs: Long, nowMs: Long): Int = ((targetMs - nowMs).coerceAtLeast(0L) + 59_999L).div(60_000L).toInt()

/**
 * The next moment after [nowMs] at which a whole-minute count towards [targetMs] changes: the target minus a
 * whole number of minutes. Null once the target has passed. A redraw a second after it shows the new minute.
 */
fun nextMinuteFlip(targetMs: Long, nowMs: Long): Long? {
    if (targetMs <= nowMs) return null
    return targetMs - ((targetMs - nowMs - 1) / 60_000L) * 60_000L
}

/** Where the shown lesson stands at a moment. */
sealed interface LessonPhase {
    /** Starts within [WIDGET_COUNTDOWN_MINUTES]: [minutes] rounded down, 0 when it starts now. */
    data class StartsIn(val minutes: Int) : LessonPhase
    /** Under way: [minutesLeft] rounded up, [progress] 0..100. */
    data class Running(val minutesLeft: Int, val progress: Int) : LessonPhase
    /** Further away than the countdown horizon, or without a known time. */
    data object Later : LessonPhase
}

fun lessonPhase(start: Instant?, end: Instant?, now: Instant, horizonMinutes: Int = WIDGET_COUNTDOWN_MINUTES): LessonPhase {
    if (start == null) return LessonPhase.Later
    val nowMs = now.toEpochMilli()
    val startMs = start.toEpochMilli()
    val endMs = end?.toEpochMilli()?.takeIf { it > startMs }
    if (nowMs < startMs) {
        return if (startMs - nowMs <= horizonMinutes * 60_000L) LessonPhase.StartsIn(minutesUntil(startMs, nowMs)) else LessonPhase.Later
    }
    if (endMs == null || nowMs >= endMs) return LessonPhase.Later
    val progress = (((nowMs - startMs) * 100L) / (endMs - startMs)).toInt().coerceIn(0, 100)
    return LessonPhase.Running(minutesLeft(endMs, nowMs), progress)
}

/**
 * When the lesson widget must be drawn again: at the next minute flip while the shown lesson counts down or runs,
 * else when its countdown begins; never later than [boundary] (the next lesson start or end, when a row drops off).
 * Null when nothing will change.
 */
fun lessonWidgetTickAt(start: Instant?, end: Instant?, boundary: Instant?, now: Instant, horizonMinutes: Int = WIDGET_COUNTDOWN_MINUTES): Instant? {
    val nowMs = now.toEpochMilli()
    val candidates = mutableListOf<Long>()
    boundary?.toEpochMilli()?.let { candidates += it }
    when (lessonPhase(start, end, now, horizonMinutes)) {
        is LessonPhase.StartsIn -> nextMinuteFlip(start!!.toEpochMilli(), nowMs)?.let { candidates += it }
        is LessonPhase.Running -> nextMinuteFlip(end!!.toEpochMilli(), nowMs)?.let { candidates += it }
        LessonPhase.Later -> start?.toEpochMilli()?.minus(horizonMinutes * 60_000L)?.let { candidates += it }
    }
    return candidates.filter { it > nowMs }.minOrNull()?.let { Instant.ofEpochMilli(it) }
}

/** Whether [at] is a minute-countdown tick (soon) rather than a far boundary. */
fun isMinuteTick(at: Instant, now: Instant): Boolean = at.toEpochMilli() - now.toEpochMilli() <= 61_000L

/**
 * [rows] with a free-period row between two lessons of the same day that are at least [minMinutes] apart. The free
 * row carries the gap in [WidgetRow.startsAt]/[WidgetRow.endsAt] and its clock; headings and rows without times stay.
 */
fun withFreePeriods(rows: List<WidgetRow>, minMinutes: Int = WIDGET_FREE_PERIOD_MINUTES, zone: ZoneId = SCHOOL_ZONE): List<WidgetRow> {
    val out = ArrayList<WidgetRow>(rows.size + 2)
    var previous: WidgetRow? = null
    val fmt = java.time.format.DateTimeFormatter.ofPattern("HH:mm")
    for (row in rows) {
        if (row.heading) { out += row; previous = null; continue }
        val gapStart = previous?.endsAt
        val gapEnd = row.startsAt
        if (!row.free && previous != null && gapStart != null && gapEnd != null && previous.day == row.day &&
            gapEnd.toEpochMilli() - gapStart.toEpochMilli() >= minMinutes * 60_000L) {
            val clock = "${gapStart.atZone(zone).toLocalTime().format(fmt)}–${gapEnd.atZone(zone).toLocalTime().format(fmt)}"
            out += WidgetRow(heading = false, day = row.day, nextDay = row.nextDay, clock = clock, startsAt = gapStart, endsAt = gapEnd, free = true)
        }
        out += row
        // A later lesson that ends earlier (a parallel slot) does not shrink the gap.
        if (!row.free && (previous?.endsAt == null || (row.endsAt != null && row.endsAt.isAfter(previous.endsAt)))) previous = row
    }
    return out
}

/** The next exam after today within [horizonDays]: its title and day. Cancelled ones do not count. */
data class WidgetExam(val title: String, val day: LocalDate, val event: AgendaEvent)

fun nextWidgetExam(events: List<AgendaEvent>, exams: List<AgendaEvent>, hidden: List<HiddenLesson>, today: LocalDate, zone: ZoneId = SCHOOL_ZONE, horizonDays: Long = 14): WidgetExam? =
    // The exam list itself plus exam-like timetable entries; hidden lessons stay hidden. An exam outside a lesson slot counts too.
    (visibleEvents(exams, hidden, zone) + visibleEvents(events, hidden, zone).filter { it.isExamLike() }).asSequence()
        .filter { it.isExamLike() && !it.isCancelled() }
        .mapNotNull { event -> event.startsAt(zone)?.let { event to it } }
        .filter { (_, start) -> start.atZone(zone).toLocalDate().let { it.isAfter(today) && !it.isAfter(today.plusDays(horizonDays)) } }
        .minByOrNull { it.second }
        ?.let { (event, start) -> WidgetExam(preferredEventTitle(event), start.atZone(zone).toLocalDate(), event) }
