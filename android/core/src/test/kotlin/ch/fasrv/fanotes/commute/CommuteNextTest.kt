package ch.fasrv.fanotes.commute

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Mode "next": the next connections in both directions from now. Synthetic stops and times. */
class CommuteNextTest {
    private val day = "2026-11-13"
    private fun at(clock: String) = "${day}T$clock:00+01:00"
    private fun ms(clock: String) = isoMillis(at(clock))!!
    private fun trip(dep: String, status: TripStatus = TripStatus.OK, id: String = "t$dep") =
        Trip(id = id, departure = at(dep), plannedDeparture = at(dep), arrival = at("09:00"), plannedArrival = at("09:00"), status = status,
            legs = listOf(Leg(line = "S9", from = Point(name = "A", platform = "2"))))

    private val dorf = Stop("9100001", "Testdorf", StopType.BUS)
    private val stadt = Stop("9100002", "Schulstadt", StopType.TRAIN)

    @Test
    fun nextIsReadAndWrittenUnknownModesFallBack() {
        assertEquals(ScheduleMode.NEXT, ScheduleMode.of("next"))
        assertEquals(ScheduleMode.NONE, ScheduleMode.of("someday"))
        val schedule = parseSchedule(parseJson("""{"mode":"next","days":[1,2,3,4,5],"bufferMinutes":10}""") as JsonValue.Obj)
        assertEquals(ScheduleMode.NEXT, schedule.mode)
        val route = Route(id = "abcdef012345", from = dorf, to = stadt, schedule = schedule)
        val back = parseRoute(parseJson(routeJson(route)) as JsonValue.Obj)
        assertEquals(route, back)
    }

    @Test
    fun nextRoutesAreWrittenWithoutPinsAndTheBodyNamesTheKnownModes() {
        val pin = Pin(days = listOf(1), line = "S9", stop = "Testdorf", departure = "07:05")
        val next = Route(id = "abcdef012345", from = dorf, to = stadt, schedule = Schedule(ScheduleMode.NEXT), pins = listOf(pin))
        val written = parseJson(routeJson(next)) as JsonValue.Obj
        assertEquals(0, written.array("pins")!!.items.size)
        val none = next.copy(schedule = Schedule(ScheduleMode.NONE))
        assertEquals(1, (parseJson(routeJson(none)) as JsonValue.Obj).array("pins")!!.items.size)
        val body = parseJson(commuteBody(listOf(next), CommuteSettings())) as JsonValue.Obj
        val modes = body.array("modes")!!.items.map { (it as JsonValue.Str).value }
        assertEquals(listOf("none", "times", "firstLesson", "lastLesson", "next"), modes)
    }

    @Test
    fun aNewRouteIsBothWaysAndNeedsOnlyItsStops() {
        val route = newCommuteRoute("abcdef012345")
        assertEquals(ScheduleMode.NEXT, route.schedule.mode)
        assertFalse(routeSavable(route))
        assertTrue(routeSavable(route.copy(from = dorf, to = stadt)))
        // Weekdays do not matter for it, as for "any time".
        assertTrue(routeSavable(route.copy(from = dorf, to = stadt, schedule = route.schedule.copy(days = emptyList()))))
        assertFalse(routeSavable(route.copy(from = dorf, to = stadt, schedule = Schedule(ScheduleMode.TIMES, times = listOf("07:05"), days = emptyList()))))
        assertEquals(12, newCommuteRoute().id.length)
    }

    @Test
    fun theBoardReadsItsWayBackOneLevelDeep() {
        val body = """
            {"boards":[{"routeId":"abcdef012345","target":{"kind":"now","at":"${at("07:00")}"},
              "trips":[{"id":"o1","departure":"${at("07:05")}"}],
              "back":{"routeId":"abcdef012345","target":{"kind":"now"},"trips":[{"id":"b1","departure":"${at("07:15")}"}],
                "back":{"routeId":"x","trips":[{"id":"deeper"}]},"stale":true}}],
             "provider":{"name":"search.ch"}}
        """.trimIndent()
        val board = parseBoardAnswer(body)!!.boards.single()
        val back = assertNotNull(board.back)
        assertEquals(listOf("b1"), back.trips.map { it.id })
        assertTrue(back.stale)
        assertNull(back.back, "a way back has no way back")
        assertEquals("b1", board.findTrip("b1")?.id)
        assertTrue(board.isBackTrip("b1"))
        assertFalse(board.isBackTrip("o1"))
        assertFalse(board.isBackTrip(""))
        // An older server sends no way back.
        val old = parseBoardAnswer("""{"boards":[{"routeId":"abcdef012345","trips":[]}]}""")!!.boards.single()
        assertNull(old.back)
    }

    @Test
    fun nextTripsSkipWhatLeftAndKeepCancelledOnesInPlace() {
        val now = ms("07:00")
        val list = listOf(trip("07:30"), trip("06:58"), trip("06:59"), trip("07:10", TripStatus.CANCELLED), trip("07:20"), trip("07:40"))
        assertEquals(listOf("06:59", "07:10", "07:20"), nextTrips(list, now).map { isoClock(it.departure) })
        assertEquals(listOf("06:59"), nextTrips(list, now, count = 1).map { isoClock(it.departure) })
        assertEquals(emptyList(), nextTrips(emptyList(), now))
        // Many cancelled ones in a row: at most count + 2 trips.
        val storm = listOf("07:01", "07:02", "07:03", "07:04", "07:05").map { trip(it, TripStatus.CANCELLED) } + trip("07:30")
        assertEquals(4, nextTrips(storm, now).size)
        // A delay counts: the real departure decides.
        val late = trip("06:55").copy(departure = at("07:03"), depDelay = 8)
        assertEquals(listOf("07:03"), nextTrips(listOf(late), now).map { isoClock(it.departure) })
    }

    @Test
    fun bothWaysRowsShareTheSpaceOutboundFirst() {
        val out = listOf("o1", "o2")
        val back = listOf("b1", "b2")
        assertEquals(emptyList(), bothWaysRows(out, back, 0))
        assertEquals(listOf("o1"), bothWaysRows(out, back, 1))
        assertEquals(listOf("o1", "b1"), bothWaysRows(out, back, 2))
        assertEquals(listOf("o1", "o2", "b1"), bothWaysRows(out, back, 3))
        assertEquals(listOf("o1", "o2", "b1", "b2"), bothWaysRows(out, back, 4))
        assertEquals(listOf("o1", "o2", "b1", "b2"), bothWaysRows(out, back, 6))
        assertEquals(listOf("o1", "o2"), bothWaysRows(out, emptyList(), 3))
        assertEquals(listOf("b1", "b2"), bothWaysRows(emptyList(), back, 3))
        assertEquals(listOf("o1", "b1", "b2"), bothWaysRows(listOf("o1"), back, 3))
    }

    @Test
    fun widgetRowsNameTheirDirection() {
        val route = Route(id = "abcdef012345", from = dorf, to = stadt, schedule = Schedule(ScheduleMode.NEXT))
        val board = RouteBoard(routeId = route.id, trips = listOf(trip("06:50"), trip("07:05"), trip("07:35")),
            back = RouteBoard(routeId = route.id, trips = listOf(trip("07:15", id = "b1"), trip("07:45", id = "b2"))))
        val rows = bothWaysCommuteRows(route, board, ms("07:00"), 4)
        assertEquals(listOf("07:05", "07:35", "07:15", "07:45"), rows.map { it.departClock })
        assertEquals(listOf("Schulstadt", "Schulstadt", "Testdorf", "Testdorf"), rows.map { it.toward })
        assertEquals(listOf(false, false, true, true), rows.map { it.back })
        assertEquals(listOf("07:05", "07:15"), bothWaysCommuteRows(route, board, ms("07:00"), 2).map { it.departClock })
        assertEquals(emptyList(), bothWaysCommuteRows(route, board.copy(back = null), ms("07:00"), 4))
    }

    @Test
    fun theRefreshTimerWatchesBothDirections() {
        val now = ms("07:00")
        val farOut = RouteBoard(trips = listOf(trip("08:30")))
        assertFalse(departsWithin(farOut, now))
        // The way back leaves soon: due.
        assertTrue(departsWithin(farOut.copy(back = RouteBoard(trips = listOf(trip("07:10")))), now))
        assertFalse(departsWithin(farOut.copy(back = RouteBoard(trips = listOf(trip("08:40")))), now))
        // Every outbound trip has left: due, so the board refreshes.
        assertTrue(departsWithin(RouteBoard(trips = listOf(trip("06:40")), back = RouteBoard(trips = listOf(trip("08:40")))), now))
        // An empty direction alone is not a reason.
        assertFalse(departsWithin(RouteBoard(trips = listOf(trip("08:30")), back = RouteBoard()), now))
    }

    @Test
    fun theWayBackCountsWhenChoosingTheRouteThatMatters() {
        val next = Route(id = "aaaaaaaaaaaa", from = dorf, to = stadt, schedule = Schedule(ScheduleMode.NEXT))
        val other = Route(id = "bbbbbbbbbbbb", from = dorf, to = stadt)
        val boards = listOf(
            RouteBoard(routeId = next.id, trips = listOf(trip("08:30")), back = RouteBoard(routeId = next.id, trips = listOf(trip("07:10")))),
            RouteBoard(routeId = other.id, trips = listOf(trip("07:20"))),
        )
        // 16:00 local: no lesson routes, so the soonest departure wins; the way back of the first leaves at 07:10.
        assertEquals(next.id, relevantBoard(listOf(next, other), boards, ms("07:00") + 9 * 3_600_000L)?.routeId)
        // Only the way back has trips: the route still counts as live.
        val onlyBack = listOf(RouteBoard(routeId = next.id, back = RouteBoard(routeId = next.id, trips = listOf(trip("07:10")))))
        assertEquals(next.id, relevantBoard(listOf(next), onlyBack, ms("07:00"))?.routeId)
    }

    @Test
    fun theDetailPathAsksForTheWayBack() {
        assertTrue(tripDetailPath("abcdef012345", "t1", at("07:15"), back = true).endsWith("&dir=back"))
        assertFalse(tripDetailPath("abcdef012345", "t1", at("07:15")).contains("dir="))
    }
}
