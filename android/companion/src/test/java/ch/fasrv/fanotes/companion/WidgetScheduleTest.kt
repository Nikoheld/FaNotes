package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.commute.COMMUTE_ZONE
import ch.fasrv.fanotes.schulnetz.lessonWidgetTickAt
import ch.fasrv.fanotes.schulnetz.minutesLeft
import ch.fasrv.fanotes.schulnetz.minutesUntil
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime

/** When the widgets draw again and when the commute widget asks the server. Pure; synthetic times. */
class WidgetScheduleTest {
    private val day = LocalDate.of(2026, 11, 13)
    private fun at(clock: String): Long = day.atTime(LocalTime.parse(clock)).atZone(COMMUTE_ZONE).toInstant().toEpochMilli()
    private fun instant(clock: String): Instant = Instant.ofEpochMilli(at(clock))
    private val min = 60_000L

    // ── The lesson widget without the hourly system update ─────────────────

    @Test fun theLessonWidgetDrawsAgainAtMidnightAtTheLatest() {
        val midnight = day.plusDays(1).atStartOfDay(COMMUTE_ZONE).toInstant()
        assertEquals("nothing else will change", midnight, lessonTickOrMidnight(null, instant("16:00"), COMMUTE_ZONE))
        assertEquals("the next lesson is days away", midnight, lessonTickOrMidnight(midnight.plusSeconds(200_000), instant("16:00"), COMMUTE_ZONE))
        assertEquals(instant("17:00"), lessonTickOrMidnight(instant("17:00"), instant("16:00"), COMMUTE_ZONE))
        // At midnight itself the next one is a day away, never the same moment again.
        assertEquals(day.plusDays(2).atStartOfDay(COMMUTE_ZONE).toInstant(), lessonTickOrMidnight(null, midnight, COMMUTE_ZONE))
    }

    // ── Alarms: never late ──────────────────────────────────────────────────

    @Test fun theOldMinuteTickCameUpToFortySixSecondsLate() {
        // The bug: set(flip + 1 s) a minute ahead has a 45 s window, and the system fires at its end.
        val flip = at("07:48")
        assertEquals(46_000L, inexactWindowEnd(flip + 1_000, flip - 59_000) - flip)
    }

    @Test fun anAimedAlarmsWindowEndsAtTheTargetForEveryDistance() {
        val now = at("07:00")
        for (distance in listOf(0L, 4_000L, 9_999L, 10_000L, 12_000L, 17_500L, 30_000L, 61_000L, 10 * min, 79 * min, 2 * 60 * min, 5 * 60 * min)) {
            val target = now + distance
            val trigger = inexactTriggerFor(target, now)
            val end = inexactWindowEnd(trigger, now)
            assertTrue("$distance: never before now", trigger >= now)
            // Never late (a target closer than the system's 5 s minimum is the one exception, by under 5 s)...
            assertTrue("$distance: late by ${end - target}", end <= maxOf(target, now + 5_000))
            // ...and the window really reaches the target (it is not just early): lazily delivered, the draw is on time. Between
            // 10 and 17.5 s no window can end there; the alarm comes a few seconds early and the widget aims once more.
            val slack = if (distance in 10_000L until 17_500L) 7_500L else 2L
            assertTrue("$distance: ends ${target - end} ms early", end >= target - slack)
        }
    }

    @Test fun evenASystemThatFiresAtTheWindowStartConvergesInAFewAlarms() {
        // Worst case: every alarm fires as early as allowed; the widget draws the still-right minute and aims again.
        for (distance in listOf(61_000L, 10 * min, 5 * 60 * min)) {
            val target = at("07:00") + distance
            var now = at("07:00")
            var alarms = 0
            while (now < target) {
                now = maxOf(inexactTriggerFor(target, now), now + 5_000)
                alarms++
            }
            assertTrue("$distance: $alarms alarms, ${now - target} ms late", now - target < 5_000)
            assertTrue("$distance: $alarms alarms", alarms <= if (distance <= min + 1_000) 4 else 12)
        }
    }

    // ── Lesson widget ───────────────────────────────────────────────────────

    @Test fun theLessonTickIsTheMinuteFlipPlusASecond() {
        val start = instant("08:00")
        val end = instant("08:45")
        val tick = lessonWidgetTickAt(start, end, null, instant("07:47:30"))
        assertEquals(at("07:48:00") + WIDGET_TICK_SLACK_MS, lessonAlarmAt(tick))
        // At the alarm the countdown reads the new minute ("in 11 min"), not the old one.
        assertEquals(11, minutesUntil(start.toEpochMilli(), lessonAlarmAt(tick)!!))
        // Running: "45 min left" flips to 44 at 08:01.
        assertEquals(at("08:01") + WIDGET_TICK_SLACK_MS, lessonAlarmAt(lessonWidgetTickAt(start, end, null, instant("08:00:20"))))
        assertEquals(44, minutesLeft(end.toEpochMilli(), at("08:01") + WIDGET_TICK_SLACK_MS))
        assertNull(lessonAlarmAt(null))
    }

    @Test fun aTickMissedWhileTheScreenWasOffDrawsTheRightMinuteAtWakeUp() {
        // The 07:48:01 alarm is non-waking: the phone sleeps through it and gets it when the screen comes on at 07:55:20.
        val start = at("08:00")
        val wake = at("07:55:20")
        assertTrue(lessonAlarmAt(lessonWidgetTickAt(instant("08:00"), instant("08:45"), null, instant("07:47:30")))!! < wake)
        assertEquals(4, minutesUntil(start, wake))
        // And the next one follows the minute from there.
        assertEquals(at("07:56") + WIDGET_TICK_SLACK_MS, lessonAlarmAt(lessonWidgetTickAt(instant("08:00"), instant("08:45"), null, Instant.ofEpochMilli(wake))))
    }

    // ── Commute widget: the refresh decision ─────────────────────────────────

    private fun facts(boardAt: Long, exhausted: Boolean = false, lead: Long? = null, routes: Boolean = true) = CommuteWidgetFacts(routes, boardAt, exhausted, lead)
    private fun plan(facts: CommuteWidgetFacts, now: Long, state: CommuteFetchState = CommuteFetchState(), interactive: Boolean = true, online: Boolean = true) =
        commuteRefreshPlan(facts, state, now, interactive, online)

    @Test fun nothingIsDueWithoutRoutesOrWhileTheDataIsGoodEnough() {
        val now = at("07:00")
        assertFalse(commuteRefreshDue(facts(0L, exhausted = true, routes = false), now))
        // Lead in 20 min: old after 5 minutes.
        assertFalse(commuteRefreshDue(facts(now - 4 * min, lead = now + 20 * min), now))
        assertTrue(commuteRefreshDue(facts(now - 6 * min, lead = now + 20 * min), now))
        // Lead in 45 min: old after 15 minutes.
        assertFalse(commuteRefreshDue(facts(now - 10 * min, lead = now + 45 * min), now))
        assertTrue(commuteRefreshDue(facts(now - 16 * min, lead = now + 45 * min), now))
        // Further away the clock time stays right: an answer from yesterday is fine until the countdown hour.
        assertFalse(commuteRefreshDue(facts(now - 12 * 60 * min, lead = now + 90 * min), now))
        // Ran out, or never had an answer: due.
        assertTrue(commuteRefreshDue(facts(now - 1 * min, exhausted = true), now))
        assertTrue(commuteRefreshDue(facts(0L), now))
    }

    @Test fun aDueFetchHappensWithTheScreenOnAndANetworkOnly() {
        val now = at("07:00")
        val stale = facts(now - 20 * min, exhausted = true)
        assertEquals(CommuteRefreshPlan(true, null), plan(stale, now))
        assertEquals(CommuteRefreshPlan(false, now + COMMUTE_SCREEN_OFF_RETRY_MS), plan(stale, now, interactive = false))
        assertEquals(CommuteRefreshPlan(false, now + COMMUTE_OFFLINE_RETRY_MS), plan(stale, now, online = false))
        assertEquals(CommuteRefreshPlan(false, null), plan(facts(now - 1 * min, lead = now + 20 * min), now))
    }

    @Test fun fetchesAreFiveMinutesApartAndAnAnswerByTheAppCountsToo() {
        val now = at("07:00")
        val out = facts(now - 20 * min, exhausted = true)
        assertEquals(CommuteRefreshPlan(false, now + 3 * min), plan(out, now, CommuteFetchState(now - 2 * min, 0)))
        assertEquals(CommuteRefreshPlan(true, null), plan(out, now, CommuteFetchState(now - 5 * min, 0)))
        // The app (or the push) brought an answer a minute ago that still has nothing ahead: the widget waits.
        assertEquals(CommuteRefreshPlan(false, now + 4 * min), plan(facts(now - 1 * min, exhausted = true), now))
    }

    @Test fun failuresAndEmptyAnswersBackOffToAnHour() {
        assertEquals(listOf(5L, 10L, 20L, 40L, 60L, 60L, 60L), (0..6).map { commuteFetchGapMs(it) / min })
        val now = at("12:00")
        assertEquals(CommuteRefreshPlan(false, now - 10 * min + 40 * min), plan(facts(now - 3 * 60 * min, exhausted = true), now, CommuteFetchState(now - 10 * min, 3)))
        assertEquals(CommuteFetchState(now, 0), commuteFetchStateAfter(CommuteFetchState(1L, 3), now, ok = true, exhaustedAfter = false))
        assertEquals(CommuteFetchState(now, 4), commuteFetchStateAfter(CommuteFetchState(1L, 3), now, ok = true, exhaustedAfter = true))
        assertEquals(CommuteFetchState(now, 1), commuteFetchStateAfter(CommuteFetchState(1L, 0), now, ok = false, exhaustedAfter = true))
        assertEquals(8, commuteFetchStateAfter(CommuteFetchState(1L, 8), now, ok = false, exhaustedAfter = true).failures)
    }

    @Test fun noFetchAtNight() {
        assertEquals(CommuteRefreshPlan(false, at("05:00")), plan(facts(at("00:30") - 60 * min, exhausted = true), at("00:30")))
        assertEquals(CommuteRefreshPlan(false, at("05:00")), plan(facts(0L, exhausted = true), at("04:59")))
        assertNull(commuteNightEnd(at("05:00")))
        assertNull(commuteNightEnd(at("23:59")))
        assertEquals(CommuteRefreshPlan(true, null), plan(facts(0L, exhausted = true), at("05:00")))
    }

    // ── Commute widget: the next tick for every state ────────────────────────

    @Test fun theCommuteWidgetAlwaysHasATickWhileRoutesExist() {
        val now = at("07:00")
        // No route (or no widget): no alarm.
        assertNull(commuteAlarmAt(null, CommuteRefreshPlan(false, null), routes = false, nowMs = now))
        // Trips with a countdown: the next minute flip, a second after it.
        assertEquals(at("07:01") + WIDGET_TICK_SLACK_MS, commuteAlarmAt(at("07:01"), CommuteRefreshPlan(false, null), true, now))
        // Trips far ahead and fresh: when the countdown hour begins, but never later than the watchdog.
        assertEquals(now + COMMUTE_WATCHDOG_MS, commuteAlarmAt(at("09:00"), CommuteRefreshPlan(false, null), true, now))
        // No connection (all trips left), waiting for the gap: then.
        assertEquals(now + 3 * min, commuteAlarmAt(null, CommuteRefreshPlan(false, now + 3 * min), true, now))
        // Stale with a countdown and a fetch allowed later: whichever comes first.
        assertEquals(at("07:01") + WIDGET_TICK_SLACK_MS, commuteAlarmAt(at("07:01"), CommuteRefreshPlan(false, now + 3 * min), true, now))
        // A fetch due now: right away (a draw without fetching hands over to a tick).
        assertEquals(now, commuteAlarmAt(at("07:01"), CommuteRefreshPlan(true, null), true, now))
        // Loading or nothing to wait for: the watchdog.
        assertEquals(now + COMMUTE_WATCHDOG_MS, commuteAlarmAt(null, CommuteRefreshPlan(false, null), true, now))
        // At night: morning, or the watchdog when that is sooner.
        assertEquals(at("01:00") + COMMUTE_WATCHDOG_MS, commuteAlarmAt(null, CommuteRefreshPlan(false, at("05:00")), true, at("01:00")))
    }
}
