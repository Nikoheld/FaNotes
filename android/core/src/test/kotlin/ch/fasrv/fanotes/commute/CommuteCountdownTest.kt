package ch.fasrv.fanotes.commute

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class CommuteCountdownTest {
    private val base = 1_800_000_000_000L - (1_800_000_000_000L % 60_000L)
    private fun row(minutesFromBase: Int, status: TripStatus = TripStatus.OK) = CommuteRow(
        "t$minutesFromBase", "", "", 0, DelayClass.ON_TIME, "S1", "", "", "", false, "", null, status, 0, departMs = base + minutesFromBase * 60_000L,
    )

    @Test
    fun countdownsRoundDownAndStopBeyondTheHorizonOrForCancelledTrips() {
        assertEquals(7, row(8).countdownMinutes(base + 30_000))
        assertEquals(0, row(1).countdownMinutes(base + 30_000))
        assertNull(row(90).countdownMinutes(base))
        assertNull(row(8, TripStatus.CANCELLED).countdownMinutes(base))
    }

    @Test
    fun ticksAreMinuteFlipsWhileCountingAndOneWakeAtTheHorizonOtherwise() {
        // Counting: the next whole minute before the first departure.
        assertEquals(base + 60_000, commuteTickAt(listOf(row(8), row(38)), base + 30_000))
        // Cancelled first trip: the next running one sets the rhythm, but its departure still redraws.
        assertEquals(base + 60_000, commuteTickAt(listOf(row(5, TripStatus.CANCELLED), row(20)), base + 1_000))
        // Far away: when the countdown begins.
        assertEquals(base + 30 * 60_000L, commuteTickAt(listOf(row(90)), base))
        assertNull(commuteTickAt(emptyList(), base))
    }

    @Test
    fun leaveTimeComesFromTheWalkOfLastLessonRoutes() {
        val route = Route("r", schedule = Schedule(ScheduleMode.LAST_LESSON, bufferMinutes = 6))
        assertEquals(base + 4 * 60_000L, leaveAtMs(route, row(10)))
        assertNull(leaveAtMs(route.copy(schedule = Schedule(ScheduleMode.FIRST_LESSON)), row(10)))
        assertNull(leaveAtMs(route, row(10, TripStatus.CANCELLED)))
    }
}
