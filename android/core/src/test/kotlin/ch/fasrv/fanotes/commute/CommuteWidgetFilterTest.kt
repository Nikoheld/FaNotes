package ch.fasrv.fanotes.commute

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** The widget never shows a trip that already left: filtering at "now", delays, midnight, and when to redraw. Synthetic times. */
class CommuteWidgetFilterTest {
    private fun at(day: String, clock: String) = "${day}T$clock:00+01:00"
    private fun ms(day: String, clock: String) = isoMillis(at(day, clock))!!
    private fun trip(planned: String, delay: Int = 0, day: String = "2026-11-13", status: TripStatus = TripStatus.OK): Trip {
        val plannedAt = isoMillis(at(day, planned))!!
        val real = java.time.Instant.ofEpochMilli(plannedAt + delay * 60_000L).atZone(COMMUTE_ZONE).toOffsetDateTime().toString()
        return Trip(id = "t$day$planned", departure = real, plannedDeparture = at(day, planned), depDelay = delay, status = status,
            legs = listOf(Leg(line = "S9", from = Point(name = "A", platform = "2"))))
    }
    private fun board(vararg trips: Trip) = RouteBoard(routeId = "r", trips = trips.toList())
    private fun clocks(rows: List<CommuteRow>) = rows.map { it.departClock }

    @Test
    fun aTripThatLeftIsDroppedButOneInItsGraceMinuteStays() {
        val rows = commuteRows(board(trip("07:00"), trip("07:10"), trip("07:30")))
        assertEquals(listOf("07:00", "07:10", "07:30"), clocks(rows))
        assertEquals(listOf("07:00", "07:10", "07:30"), clocks(upcomingCommuteRows(rows, ms("2026-11-13", "06:59"))))
        // 07:00:30 is within the grace minute; 07:02 is not.
        assertEquals(listOf("07:00", "07:10", "07:30"), clocks(upcomingCommuteRows(rows, ms("2026-11-13", "07:00") + 30_000)))
        assertEquals(listOf("07:10", "07:30"), clocks(upcomingCommuteRows(rows, ms("2026-11-13", "07:02"))))
        assertEquals(listOf("07:30"), clocks(upcomingCommuteRows(rows, ms("2026-11-13", "07:12"))))
        assertEquals(emptyList(), clocks(upcomingCommuteRows(rows, ms("2026-11-13", "08:00"))))
    }

    @Test
    fun theDelayCountsSoADelayedTripStaysUntilItsRealDeparture() {
        val rows = commuteRows(board(trip("07:00", delay = 6), trip("07:10")))
        // Planned 07:00 but leaves 07:06: still ahead at 07:04, gone at 07:08.
        assertEquals(listOf("07:06", "07:10"), clocks(upcomingCommuteRows(rows, ms("2026-11-13", "07:04"))))
        assertEquals(listOf("07:10"), clocks(upcomingCommuteRows(rows, ms("2026-11-13", "07:08"))))
    }

    @Test
    fun aCancelledTripThatLeftIsDroppedToo() {
        val rows = commuteRows(board(trip("07:00", status = TripStatus.CANCELLED), trip("07:10")))
        assertEquals(listOf("07:10"), clocks(upcomingCommuteRows(rows, ms("2026-11-13", "07:05"))))
    }

    @Test
    fun tripsAcrossMidnightAreOrderedByTheInstantNotTheClock() {
        val rows = commuteRows(board(trip("23:50"), trip("00:10", day = "2026-11-14"), trip("00:40", day = "2026-11-14")))
        val late = ms("2026-11-13", "23:55")
        assertEquals(listOf("00:10", "00:40"), clocks(upcomingCommuteRows(rows, late)))
        // After midnight the 23:50 of yesterday is long gone, although 23:50 > 00:15 as a clock.
        assertEquals(listOf("00:40"), clocks(upcomingCommuteRows(rows, ms("2026-11-14", "00:15"))))
        // A delay carrying 23:55 over midnight stays a trip of "tomorrow".
        val delayed = commuteRows(board(trip("23:55", delay = 12)))
        assertEquals(listOf("00:07"), clocks(upcomingCommuteRows(delayed, ms("2026-11-14", "00:05"))))
        assertEquals(emptyList(), clocks(upcomingCommuteRows(delayed, ms("2026-11-14", "00:09"))))
    }

    @Test
    fun aRowWithoutAReadableTimeStays() {
        val row = commuteRow(Trip(id = "x"))
        assertNull(row.departMs)
        assertEquals(listOf(row), upcomingCommuteRows(listOf(row), 1L shl 40))
    }

    @Test
    fun theNextRedrawIsJustAfterTheFirstDepartureAndStopsWhenNothingIsAhead() {
        val rows = commuteRows(board(trip("07:10"), trip("07:00", delay = 2), trip("07:30")))
        val now = ms("2026-11-13", "06:50")
        // First to leave is the delayed one at 07:02; redraw one grace minute and a millisecond later.
        assertEquals(ms("2026-11-13", "07:02") + NEXT_GRACE_MS + 1, commuteRefreshAt(rows, now))
        // At 07:05 the first is gone from the shown rows; the next wake-up is for 07:10.
        val shown = upcomingCommuteRows(rows, ms("2026-11-13", "07:05"))
        assertEquals(ms("2026-11-13", "07:10") + NEXT_GRACE_MS + 1, commuteRefreshAt(shown, ms("2026-11-13", "07:05")))
        // Nothing ahead: no alarm.
        assertNull(commuteRefreshAt(upcomingCommuteRows(rows, ms("2026-11-13", "09:00")), ms("2026-11-13", "09:00")))
        assertNull(commuteRefreshAt(emptyList(), now))
        // The refresh moment is always in the future of "now", so a redraw cannot loop.
        val exactlyAtExpiry = ms("2026-11-13", "07:02") + NEXT_GRACE_MS + 1
        assertEquals(ms("2026-11-13", "07:10") + NEXT_GRACE_MS + 1, commuteRefreshAt(rows, exactlyAtExpiry))
    }
}
