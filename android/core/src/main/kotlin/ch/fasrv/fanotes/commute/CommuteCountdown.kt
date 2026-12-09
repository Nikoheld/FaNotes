package ch.fasrv.fanotes.commute

import ch.fasrv.fanotes.schulnetz.WIDGET_COUNTDOWN_MINUTES
import ch.fasrv.fanotes.schulnetz.minutesUntil
import ch.fasrv.fanotes.schulnetz.nextMinuteFlip

/*
 * Countdowns of the commute widget. A row counts down in whole minutes while it leaves within the horizon; the
 * widget is drawn again at each minute flip of the first such row (non-waking, so only while the screen is on)
 * and just after a shown trip has left.
 */

/** Minutes until this trip leaves, rounded down; null without a time, a trip that does not run, or one beyond [horizonMinutes]. */
fun CommuteRow.countdownMinutes(nowMs: Long, horizonMinutes: Int = WIDGET_COUNTDOWN_MINUTES): Int? {
    val at = departMs ?: return null
    if (status == TripStatus.CANCELLED || status == TripStatus.BROKEN) return null
    if (at - nowMs > horizonMinutes * 60_000L) return null
    return minutesUntil(at, nowMs)
}

/**
 * Last-lesson routes know the walk from school to the first stop ([Schedule.bufferMinutes]): the moment to leave
 * for [row]. Null for other modes, a zero walk or a trip that does not run.
 */
fun leaveAtMs(route: Route, row: CommuteRow): Long? {
    if (route.schedule.mode != ScheduleMode.LAST_LESSON || route.schedule.bufferMinutes <= 0) return null
    if (row.status == TripStatus.CANCELLED || row.status == TripStatus.BROKEN) return null
    return row.departMs?.minus(route.schedule.bufferMinutes * 60_000L)
}

/**
 * When the commute widget must be drawn again: just after a shown trip leaves ([commuteRefreshAt]), at the next
 * minute flip of a countdown on screen (the first counted-down row, the leave time), or when the first trip enters
 * the countdown horizon. Null when nothing is ahead.
 */
fun commuteTickAt(rows: List<CommuteRow>, nowMs: Long, leaveMs: Long? = null, horizonMinutes: Int = WIDGET_COUNTDOWN_MINUTES): Long? {
    val candidates = mutableListOf<Long>()
    commuteRefreshAt(rows, nowMs)?.let { candidates += it }
    val horizon = horizonMinutes * 60_000L
    // The first trip still to leave sets the rhythm; departures are whole minutes, so the other rows flip with it.
    val first = rows.firstNotNullOfOrNull { row -> row.departMs?.takeIf { it > nowMs && row.status != TripStatus.CANCELLED && row.status != TripStatus.BROKEN } }
    for (at in listOfNotNull(first, leaveMs)) {
        if (at <= nowMs) continue
        if (at - nowMs <= horizon) nextMinuteFlip(at, nowMs)?.let { candidates += it } else candidates += at - horizon
    }
    return candidates.filter { it > nowMs }.minOrNull()
}
