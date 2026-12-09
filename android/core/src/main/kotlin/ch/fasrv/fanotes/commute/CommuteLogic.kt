package ch.fasrv.fanotes.commute

import ch.fasrv.fanotes.schulnetz.AgendaEvent
import ch.fasrv.fanotes.schulnetz.DerivedWorkProbe
import ch.fasrv.fanotes.schulnetz.HiddenLesson
import ch.fasrv.fanotes.schulnetz.isLesson
import ch.fasrv.fanotes.schulnetz.lessonHidden
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** The commute server and the school both run on Zurich time. */
val COMMUTE_ZONE: ZoneId = ZoneId.of("Europe/Zurich")
private val CLOCK_FORMAT: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")
private val CLOCK_TEXT = Regex("""^([01]\d|2[0-3]):[0-5]\d$""")

fun isClockText(text: String): Boolean = CLOCK_TEXT.matches(text)

/** Epoch milliseconds of an ISO 8601 stamp with offset; null for blank or unreadable text. */
fun isoMillis(iso: String): Long? =
    if (iso.isBlank()) null else runCatching { OffsetDateTime.parse(iso).toInstant().toEpochMilli() }.getOrNull()

/** `HH:mm` of a stamp in [zone]; empty when it cannot be read. */
fun isoClock(iso: String, zone: ZoneId = COMMUTE_ZONE): String =
    if (iso.isBlank()) "" else runCatching { OffsetDateTime.parse(iso).atZoneSameInstant(zone).format(CLOCK_FORMAT) }.getOrDefault("")

/** Route ids are 12 random hex characters, made on the phone. */
fun newRouteId(random: java.util.Random = java.security.SecureRandom()): String =
    buildString { repeat(12) { append("0123456789abcdef"[random.nextInt(16)]) } }

/** A new route as the editor starts it: both ways from now ([ScheduleMode.NEXT]), so typing the two stops is enough. */
fun newCommuteRoute(id: String = newRouteId()): Route = Route(id = id, schedule = Schedule(mode = ScheduleMode.NEXT))

/** The route's own name, or "from → to". */
fun routeTitle(route: Route): String = route.name.trim().ifBlank { "${route.from.name} → ${route.to.name}" }

/** A route the editor may save: both ends set and different, and times when the schedule asks for them. */
fun routeSavable(route: Route): Boolean {
    if (route.from.name.isBlank() || route.to.name.isBlank()) return false
    if (route.from.name == route.to.name && route.from.id == route.to.id) return false
    if (route.schedule.mode == ScheduleMode.TIMES && route.schedule.times.isEmpty()) return false
    if (route.schedule.mode != ScheduleMode.NONE && route.schedule.mode != ScheduleMode.NEXT && route.schedule.days.isEmpty()) return false
    return true
}

/** Sorted, distinct, valid `HH:mm` times; at most [MAX_SCHEDULE_TIMES]. */
fun normalizedTimes(times: List<String>): List<String> = times.filter(::isClockText).distinct().sorted().take(MAX_SCHEDULE_TIMES)

/** Moves the item at [from] to [to]; out-of-range moves leave the list as it is. */
fun <T> movedItem(list: List<T>, from: Int, to: Int): List<T> {
    if (from !in list.indices || to !in list.indices || from == to) return list
    return list.toMutableList().also { it.add(to, it.removeAt(from)) }
}

// ── Delays ───────────────────────────────────────────────────────────────────

enum class DelayClass { ON_TIME, MINOR, MODERATE, MAJOR, CANCELLED }

/** On time / +1-2 / +3-5 / more than 5 minutes / cancelled. A missing or early value counts as on time. */
fun delayClass(delay: Int?, cancelled: Boolean = false): DelayClass = when {
    cancelled -> DelayClass.CANCELLED
    delay == null || delay <= 0 -> DelayClass.ON_TIME
    // +1 subtle, +2 to +4 orange, +5 and more red (as Fabio specified for the connection detail).
    delay <= 1 -> DelayClass.MINOR
    delay <= 4 -> DelayClass.MODERATE
    else -> DelayClass.MAJOR
}

/** The delay the traveller feels first: the departure, or the arrival when the departure is unknown. */
fun tripDelayClass(trip: Trip): DelayClass = delayClass(trip.depDelay ?: trip.arrDelay, trip.unusable)

fun delayText(delay: Int?): String = if (delay == null || delay <= 0) "" else "+$delay"

/** Whole minutes from [nowMs] until [iso]; negative once it has left. Null when the stamp is unreadable. */
fun minutesUntil(iso: String, nowMs: Long): Int? {
    val at = isoMillis(iso) ?: return null
    return Math.floorDiv(at - nowMs, 60_000L).toInt()
}

fun Trip.firstRide(): Leg? = legs.firstOrNull { !it.walk }

fun Trip.lastRide(): Leg? = legs.lastOrNull { !it.walk }

/** Platform of the first ride's departure. */
fun Trip.departurePlatform(): Point? = firstRide()?.from

/** Distinct ride legs for the line chips. */
fun Trip.rides(): List<Leg> = legs.filter { !it.walk }

// ── Occupancy ────────────────────────────────────────────────────────────────

enum class OccupancyLevel { LOW, MEDIUM, HIGH }

fun occupancyLevel(value: Int?): OccupancyLevel? = when (value) {
    1 -> OccupancyLevel.LOW
    2 -> OccupancyLevel.MEDIUM
    3 -> OccupancyLevel.HIGH
    else -> null
}

/** What to show for a trip: second class first (most students ride 2nd class), else first class. */
fun Occupancy.known(): Boolean = first != null || second != null

fun Occupancy.worst(): Int? = listOfNotNull(first, second).maxOrNull()

// ── Which route to show ──────────────────────────────────────────────────────

/** The trip a board is about: the pinned connection of a pinned route, else the first trip. */
fun RouteBoard.headTrip(): Trip? = if (pinned != null) pinned.trip else trips.firstOrNull()

/** The soonest head departure; a both-ways board counts its way back too. */
private fun RouteBoard.firstDepartureMs(): Long? =
    listOfNotNull(headTrip(), back?.headTrip()).mapNotNull { isoMillis(it.departure) ?: isoMillis(it.plannedDeparture) }.minOrNull()

/**
 * The route Heute shows now. Morning (before 12:00): the route tied to the first lesson, the way to
 * school. Afternoon: the route tied to the last lesson, the way home. Otherwise (or when that route's
 * next trip is more than 12 hours away, i.e. today's is over) the route whose next trip leaves soonest.
 * Routes without a board are skipped; null when there are no routes at all.
 */
fun relevantBoard(routes: List<Route>, boards: List<RouteBoard>, nowMs: Long, zone: ZoneId = COMMUTE_ZONE): RouteBoard? {
    val known = routes.map { it.id }.toSet()
    val byId = boards.filter { it.routeId in known }.associateBy { it.routeId }
    val ordered = routes.mapNotNull { byId[it.id] }
    if (ordered.isEmpty()) return null
    val live = ordered.filter { it.headTrip() != null || it.back?.headTrip() != null }
    if (live.isEmpty()) return ordered.first()
    val hour = java.time.Instant.ofEpochMilli(nowMs).atZone(zone).hour
    val wanted = if (hour < 12) ScheduleMode.FIRST_LESSON else ScheduleMode.LAST_LESSON
    val modeOf = routes.associate { it.id to it.schedule.mode }
    val horizon = nowMs + 12 * 3_600_000L
    live.filter { modeOf[it.routeId] == wanted }
        .filter { (it.firstDepartureMs() ?: Long.MAX_VALUE) <= horizon }
        .minByOrNull { it.firstDepartureMs() ?: Long.MAX_VALUE }
        ?.let { return it }
    return live.minByOrNull { it.firstDepartureMs() ?: Long.MAX_VALUE }
}

/**
 * The first departure of the board in the future-or-just-left window, for the refresh timer. A board with a way back
 * ([ScheduleMode.NEXT]) looks at the next trip still to leave in either direction, and is due as well when a direction
 * has run out of trips that have not left yet.
 */
fun departsWithin(board: RouteBoard?, nowMs: Long, minutes: Int = 30): Boolean {
    if (board == null) return false
    fun soon(trip: Trip?): Boolean {
        val at = trip?.let { isoMillis(it.departure) ?: isoMillis(it.plannedDeparture) } ?: return false
        return at - nowMs <= minutes * 60_000L && at - nowMs >= -5 * 60_000L
    }
    val back = board.back ?: return soon(board.headTrip())
    return listOf(board, back).any { side ->
        val next = nextTrips(side.trips, nowMs)
        soon(next.firstOrNull()) || (side.trips.isNotEmpty() && next.isEmpty())
    }
}

// ── Both ways from now ───────────────────────────────────────────────────────

/** A trip that left more than this long ago is no longer one of the next ones (the server's grace too). */
const val NEXT_GRACE_MS = 60_000L
/** Usable trips per direction that mode [ScheduleMode.NEXT] shows: the next and the one after. */
const val NEXT_PER_DIRECTION = 2

private fun Trip.leavesMs(): Long? = isoMillis(departure) ?: isoMillis(plannedDeparture)

/**
 * The next trips of one direction: those that have not left (one minute of grace), by departure, until [count]
 * usable ones are in. A cancelled or broken trip before them stays, so it shows as such; at most [count] + 2 trips.
 */
fun nextTrips(trips: List<Trip>, nowMs: Long, count: Int = NEXT_PER_DIRECTION): List<Trip> {
    val leaving = trips.filter { (it.leavesMs() ?: Long.MIN_VALUE) >= nowMs - NEXT_GRACE_MS }
        .sortedWith(compareBy<Trip> { it.leavesMs() }.thenBy { isoMillis(it.plannedDeparture) ?: Long.MAX_VALUE })
    val out = mutableListOf<Trip>()
    var usable = 0
    for (trip in leaving) {
        if (usable >= count || out.size >= count + 2) break
        out += trip
        if (!trip.unusable) usable++
    }
    return out
}

/**
 * Which rows fit when only [space] rows do (the widget): outbound first, then the way back, about half each;
 * one row is the outbound one. A side with fewer rows leaves its space to the other.
 */
fun <T> bothWaysRows(outbound: List<T>, back: List<T>, space: Int): List<T> {
    if (space <= 0) return emptyList()
    val out = minOf(outbound.size, (space + 1) / 2)
    val ret = minOf(back.size, space - out)
    return outbound.take(minOf(outbound.size, space - ret)) + back.take(ret)
}

/** True when the board is older than [seconds]. Unreadable stamps count as old. */
fun boardOlderThan(updatedAt: String, nowMs: Long, seconds: Int = 30): Boolean {
    val at = isoMillis(updatedAt) ?: return true
    return nowMs - at > seconds * 1000L
}

// ── Lessons the user does not attend ─────────────────────────────────────────

/**
 * Lower-case labels of lessons the user does not attend, as the server wants them in
 * `settings.hiddenLabels`: a label counts when every lesson of it in [events] is hidden by a
 * hide rule (the "hide lesson" feature). A subject that is hidden on one weekday only stays visible
 * on the others, so it is not listed. Sorted and capped at 200.
 */
fun commuteHiddenLabels(
    events: List<AgendaEvent>,
    rules: List<HiddenLesson>,
    zone: ZoneId = COMMUTE_ZONE,
): List<String> {
    DerivedWorkProbe.hit("commuteHiddenLabels")
    val lessons = events.filter { it.isLesson() }
    if (lessons.isEmpty() || rules.isEmpty()) return emptyList()
    val hiddenAll = linkedMapOf<String, Boolean>()
    for (event in lessons) {
        val key = event.label.trim().lowercase()
        if (key.isEmpty()) continue
        val hidden = lessonHidden(event, rules, zone)
        hiddenAll[key] = (hiddenAll[key] ?: true) && hidden
    }
    return hiddenAll.filterValues { it }.keys.sorted().take(200)
}

/** True when the server's labels differ from [next] (order does not matter). */
fun hiddenLabelsChanged(current: List<String>, next: List<String>): Boolean =
    current.map { it.lowercase() }.toSet() != next.map { it.lowercase() }.toSet()

// ── Colours and rows ─────────────────────────────────────────────────────────

private val HEX_COLOR = Regex("""^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$""")

/** `039` or `0033aa` (with or without '#') as `#rrggbb`; null when it is not a colour. */
fun expandHexColor(raw: String): String? {
    val hex = HEX_COLOR.matchEntire(raw.trim())?.groupValues?.get(1) ?: return null
    val full = if (hex.length == 3) hex.map { "$it$it" }.joinToString("") else hex
    return "#" + full.lowercase()
}

/** How a trip reads in a compact list such as the widget: one row per trip. */
data class CommuteRow(
    val tripId: String,
    val departClock: String,
    val plannedClock: String,
    val delay: Int?,
    val delayClass: DelayClass,
    val line: String,
    val lineBg: String,
    val lineFg: String,
    val platform: String,
    val platformChanged: Boolean,
    val arriveClock: String,
    /** Worst occupancy level (1-3) of the second class, else the first; null when unknown. */
    val occupancy: Int?,
    val status: TripStatus,
    val transfers: Int,
    /** A replacement offered for a cancelled or broken first trip. */
    val alternative: Boolean = false,
    /** ISO planned departure of the trip, with [tripId] the key of the connection detail. */
    val plannedDeparture: String = "",
    /** Both ways ([ScheduleMode.NEXT]): the stop this trip goes to, so the rows of the two directions tell apart; else empty. */
    val toward: String = "",
    /** A trip of the way back ([RouteBoard.back]). */
    val back: Boolean = false,
    /** Real departure (delay included, else planned) in epoch milliseconds; null when the stamps are unreadable. */
    val departMs: Long? = null,
)

fun commuteRow(trip: Trip, alternative: Boolean = false, zone: ZoneId = COMMUTE_ZONE): CommuteRow {
    val ride = trip.firstRide()
    return CommuteRow(
        tripId = trip.id,
        departClock = isoClock(trip.departure.ifBlank { trip.plannedDeparture }, zone),
        plannedClock = isoClock(trip.plannedDeparture, zone),
        delay = trip.depDelay,
        delayClass = tripDelayClass(trip),
        line = ride?.line.orEmpty(),
        lineBg = ride?.bgColor.orEmpty(),
        lineFg = ride?.fgColor.orEmpty(),
        platform = ride?.from?.platform.orEmpty(),
        platformChanged = ride?.from?.platformChanged == true,
        arriveClock = isoClock(trip.arrival.ifBlank { trip.plannedArrival }, zone),
        occupancy = trip.occupancy.second ?: trip.occupancy.first,
        status = trip.status,
        transfers = trip.transfers,
        alternative = alternative,
        plannedDeparture = trip.plannedDeparture,
        departMs = trip.leavesMs(),
    )
}

/**
 * The rows that have not left at [nowMs] (a minute of grace, as [nextTrips]); the delay counts, because [CommuteRow.departMs]
 * is the real departure. A row without a readable time stays. The widget draws this at render time, so a departed trip is never
 * shown as upcoming.
 */
fun upcomingCommuteRows(rows: List<CommuteRow>, nowMs: Long): List<CommuteRow> =
    rows.filter { (it.departMs ?: Long.MAX_VALUE) >= nowMs - NEXT_GRACE_MS }

/**
 * When the widget must be drawn again because the first of [rows] has left: just after its departure plus the grace.
 * Null when no row has a time still ahead (nothing to wait for). One wake-up per departure instead of a ticking countdown.
 */
fun commuteRefreshAt(rows: List<CommuteRow>, nowMs: Long): Long? =
    rows.mapNotNull { it.departMs }.map { it + NEXT_GRACE_MS + 1 }.filter { it > nowMs }.minOrNull()

/** The trips of a board for a list: its own, then (when the first is unusable) the offered alternatives. */
fun commuteRows(board: RouteBoard?, limit: Int = 8, zone: ZoneId = COMMUTE_ZONE): List<CommuteRow> {
    if (board == null) return emptyList()
    // A pinned route shows its fixed connection only (and the alternatives when that one fails).
    if (board.pinned != null) {
        val focus = boardFocus(board)
        val main = focus.main?.let { commuteRow(it, false, zone) }
        val extra = if (focus.kind == FocusKind.MISSING) listOfNotNull(focus.nearest) else focus.alternatives
        return (listOfNotNull(main) + extra.map { commuteRow(it, true, zone) }).take(limit)
    }
    val own = board.trips.map { commuteRow(it, false, zone) }
    val extra = if (board.trips.firstOrNull()?.unusable == true) board.alternatives.map { commuteRow(it, true, zone) } else emptyList()
    return (own + extra).take(limit)
}

/**
 * The rows of a both-ways board ([ScheduleMode.NEXT]) for the widget: the next trips of each direction (see
 * [nextTrips]), each row naming where it goes, ordered for [space] rows by [bothWaysRows]. Empty without a way back.
 */
fun bothWaysCommuteRows(route: Route, board: RouteBoard?, nowMs: Long, space: Int, zone: ZoneId = COMMUTE_ZONE): List<CommuteRow> {
    val (out, back) = bothWaysRowSides(route, board, nowMs, zone) ?: return emptyList()
    return bothWaysRows(out, back, space)
}

/** The outbound rows and the rows of the way back of a both-ways board ([count] usable trips each, see [nextTrips]); null without a way back. */
fun bothWaysRowSides(route: Route, board: RouteBoard?, nowMs: Long, zone: ZoneId = COMMUTE_ZONE, count: Int = NEXT_PER_DIRECTION): Pair<List<CommuteRow>, List<CommuteRow>>? {
    val back = board?.back ?: return null
    val out = nextTrips(board.trips, nowMs, count).map { commuteRow(it, zone = zone).copy(toward = route.to.name) }
    val ret = nextTrips(back.trips, nowMs, count).map { commuteRow(it, zone = zone).copy(toward = route.from.name, back = true) }
    return out to ret
}

/** Seconds-free "HH:mm" of a millisecond instant. */
fun clockOf(ms: Long, zone: ZoneId = COMMUTE_ZONE): String = java.time.Instant.ofEpochMilli(ms).atZone(zone).format(CLOCK_FORMAT)
