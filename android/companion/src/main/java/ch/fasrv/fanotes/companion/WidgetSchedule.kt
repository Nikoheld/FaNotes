package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.commute.COMMUTE_ZONE
import java.time.Instant
import java.time.ZoneId

/*
 * When the home-screen widgets draw again and when the commute widget asks the server. Pure, so the tests drive every case.
 *
 * Alarms. The widgets use non-waking RTC alarms only: nothing runs while the phone sleeps, and an alarm that came due while the
 * screen was off is delivered as soon as the phone wakes, so the widget is right the moment the screen comes on. Without the
 * exact-alarm permission an alarm from AlarmManager.set() is inexact. AOSP (AlarmManagerService.maxTriggerTime, LazyAlarmStore)
 * gives it a window of 75 % of its distance (none under 10 s, at most an hour) and fires a batch at the earliest window END,
 * so an alarm aimed at a minute flip about a minute ahead came up to ~45 s late ("in 12 min" stayed while 11:15 were left).
 * [inexactTriggerFor] instead places the alarm so its window ENDS at the moment wanted: it is never late, and when the system
 * fires it early the widget draws the still-correct minute and aims again, closer each time (under 10 s it is exact).
 *
 * A Chronometer (launcher-driven, no alarms) was considered and not taken: RemoteViews can only show it as mm:ss ticking every
 * second, which next to the lesson clock ("08:00–08:45") reads as a time of day, and it still needs a redraw at the start.
 */

/** A redraw this long after a minute flip shows the new minute ([ch.fasrv.fanotes.schulnetz.nextMinuteFlip] is the last moment of the old one). */
internal const val WIDGET_TICK_SLACK_MS = 1_000L

/** AlarmManager does not defer an inexact alarm due in less than this (MIN_FUZZABLE_INTERVAL). */
private const val ALARM_UNFUZZED_MS = 10_000L
/** The inexact window is this share of the alarm's distance. */
private const val ALARM_FUZZ = 0.75
/** ...and never longer than an hour. */
private const val ALARM_MAX_WINDOW_MS = 3_600_000L

/**
 * The trigger time for an inexact AlarmManager.set() whose delivery window ends at [targetMs]: the alarm arrives at or
 * before [targetMs], never after it (the system holds it until the window ends unless another alarm comes first).
 */
internal fun inexactTriggerFor(targetMs: Long, nowMs: Long): Long {
    val distance = targetMs - nowMs
    if (distance < ALARM_UNFUZZED_MS) return targetMs
    // Window end = T + 0.75 (T - now), capped at T + 1 h. Solve for the end at the target.
    val byShare = nowMs + (distance / (1 + ALARM_FUZZ)).toLong()
    return maxOf(byShare, targetMs - ALARM_MAX_WINDOW_MS)
}

/** The latest moment AOSP delivers an inexact alarm set at [nowMs] for [triggerMs] (tests use it to check [inexactTriggerFor]). */
internal fun inexactWindowEnd(triggerMs: Long, nowMs: Long): Long {
    val trigger = maxOf(triggerMs, nowMs + 5_000L) // MIN_FUTURITY
    val futurity = (trigger - nowMs).let { if (it < ALARM_UNFUZZED_MS) 0L else it }
    return trigger + minOf((futurity * ALARM_FUZZ).toLong(), ALARM_MAX_WINDOW_MS)
}

/**
 * [tick], but never later than the next midnight: "today", "tomorrow" and "exam in 3 days" change with the day. This replaces
 * the hourly system update (updatePeriodMillis), which woke the phone each time; the alarm does not.
 */
internal fun lessonTickOrMidnight(tick: Instant?, now: Instant, zone: ZoneId): Instant {
    val midnight = now.atZone(zone).toLocalDate().plusDays(1).atStartOfDay(zone).toInstant()
    return if (tick != null && tick.isBefore(midnight)) tick else midnight
}

/** The lesson widget's next alarm: [tickAt] (a minute flip or a lesson boundary) plus the slack; null when nothing will change. */
internal fun lessonAlarmAt(tickAt: Instant?): Long? = tickAt?.toEpochMilli()?.plus(WIDGET_TICK_SLACK_MS)

// ── Commute widget: when to ask the server ──────────────────────────────────

/** Asked within this of a departure, the board is old after [COMMUTE_FRESH_NEAR_MS]; within the countdown hour after [COMMUTE_FRESH_MS]. */
internal const val COMMUTE_NEAR_MS = 30 * 60_000L
internal const val COMMUTE_FRESH_NEAR_MS = 5 * 60_000L
internal const val COMMUTE_FRESH_MS = 15 * 60_000L
internal const val COMMUTE_HORIZON_MS = 60 * 60_000L
/** The shortest gap between two widget fetches; it doubles after each fetch that failed or brought no new trips, up to an hour. */
internal const val COMMUTE_FETCH_MIN_GAP_MS = 5 * 60_000L
internal const val COMMUTE_FETCH_MAX_GAP_MS = 60 * 60_000L
/** No widget fetch from midnight until this hour (Swiss time). */
internal const val COMMUTE_NIGHT_END_HOUR = 5
/** With routes the widget always has a next tick, at the latest this far ahead. */
internal const val COMMUTE_WATCHDOG_MS = 30 * 60_000L
/** Due but the screen is off (the phone is awake for something else): look again this soon, so the tick after wake-up fetches. */
internal const val COMMUTE_SCREEN_OFF_RETRY_MS = 60_000L
/** Due but offline: look again this soon. */
internal const val COMMUTE_OFFLINE_RETRY_MS = 5 * 60_000L

/** What the placed commute widgets show, for the refresh decision. */
internal data class CommuteWidgetFacts(
    /** At least one route exists. */
    val routes: Boolean,
    /** Wall-clock millis of the last successful board answer (the app's, the push's or the widget's); 0 when there is none. */
    val boardAt: Long,
    /** A shown widget has run out of trips: no board yet, no connection, or fewer than two usable trips ahead (none of a pinned route's). */
    val exhausted: Boolean,
    /** The soonest usable departure a widget shows; null when none. */
    val leadMs: Long?,
)

/** The widget's own fetches: when it last tried and how many in a row failed or brought nothing new. */
internal data class CommuteFetchState(val lastAttemptAt: Long = 0L, val failures: Int = 0)

/** Whether to fetch now, and otherwise when a fetch that is due may happen ([retryAt]; null when none is due). */
internal data class CommuteRefreshPlan(val fetch: Boolean, val retryAt: Long?)

/** The gap after [failures] fetches in a row that failed or brought no new trips: 5, 10, 20, 40, then 60 minutes. */
internal fun commuteFetchGapMs(failures: Int): Long =
    (COMMUTE_FETCH_MIN_GAP_MS shl failures.coerceIn(0, 4)).coerceAtMost(COMMUTE_FETCH_MAX_GAP_MS)

/**
 * Whether the shown data needs the server: it ran out, there is none, or it is old while a trip leaves soon (5 minutes within
 * half an hour of the departure, 15 within the hour). A trip further away shows its clock time, which an old answer keeps right.
 */
internal fun commuteRefreshDue(facts: CommuteWidgetFacts, nowMs: Long): Boolean {
    if (!facts.routes) return false
    if (facts.exhausted || facts.boardAt <= 0L) return true
    val lead = facts.leadMs ?: return false
    val until = lead - nowMs
    val age = nowMs - facts.boardAt
    return (until <= COMMUTE_NEAR_MS && age > COMMUTE_FRESH_NEAR_MS) || (until <= COMMUTE_HORIZON_MS && age > COMMUTE_FRESH_MS)
}

/** Midnight to [COMMUTE_NIGHT_END_HOUR]: no fetch. Returns when the night ends, or null by day. */
internal fun commuteNightEnd(nowMs: Long, zone: ZoneId = COMMUTE_ZONE): Long? {
    val local = Instant.ofEpochMilli(nowMs).atZone(zone)
    if (local.hour >= COMMUTE_NIGHT_END_HOUR) return null
    return local.toLocalDate().atTime(COMMUTE_NIGHT_END_HOUR, 0).atZone(zone).toInstant().toEpochMilli()
}

/**
 * The refresh decision of one tick. A due fetch waits for the day, for the gap after the last attempt (or the last answer,
 * so a refresh by the app counts too), for the screen to be on (the tick is non-waking, so this is only the rare case of a
 * phone awake for something else) and for a network.
 */
internal fun commuteRefreshPlan(
    facts: CommuteWidgetFacts,
    state: CommuteFetchState,
    nowMs: Long,
    interactive: Boolean,
    online: Boolean,
    zone: ZoneId = COMMUTE_ZONE,
): CommuteRefreshPlan {
    if (!commuteRefreshDue(facts, nowMs)) return CommuteRefreshPlan(false, null)
    commuteNightEnd(nowMs, zone)?.let { return CommuteRefreshPlan(false, it) }
    val last = maxOf(state.lastAttemptAt, facts.boardAt)
    val allowedAt = if (last <= 0L) nowMs else last + commuteFetchGapMs(state.failures)
    if (nowMs < allowedAt) return CommuteRefreshPlan(false, allowedAt)
    if (!interactive) return CommuteRefreshPlan(false, nowMs + COMMUTE_SCREEN_OFF_RETRY_MS)
    if (!online) return CommuteRefreshPlan(false, nowMs + COMMUTE_OFFLINE_RETRY_MS)
    return CommuteRefreshPlan(true, null)
}

/** The state after a fetch at [nowMs]: a good answer with trips ahead resets the backoff; a failure or an answer still without trips grows it. */
internal fun commuteFetchStateAfter(state: CommuteFetchState, nowMs: Long, ok: Boolean, exhaustedAfter: Boolean): CommuteFetchState =
    CommuteFetchState(nowMs, if (ok && !exhaustedAfter) 0 else (state.failures + 1).coerceAtMost(8))

/**
 * The commute widget's next alarm: the soonest of the content's own redraw ([contentTickMs]: a minute flip, a departure, the
 * countdown horizon) and the moment a due fetch may happen; a fetch due now asks for the tick right away. While routes exist
 * there is always one, at the latest [COMMUTE_WATCHDOG_MS] ahead, so the widget never stops looking. Null without routes.
 */
internal fun commuteAlarmAt(contentTickMs: Long?, plan: CommuteRefreshPlan, routes: Boolean, nowMs: Long): Long? {
    if (!routes) return null
    val fetchAt = if (plan.fetch) nowMs else plan.retryAt
    val content = contentTickMs?.plus(WIDGET_TICK_SLACK_MS)
    return listOfNotNull(content, fetchAt, nowMs + COMMUTE_WATCHDOG_MS).filter { it >= nowMs }.minOrNull() ?: (nowMs + COMMUTE_WATCHDOG_MS)
}
