@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package ch.fasrv.fanotes.companion

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ch.fasrv.fanotes.commute.*

/*
 * The route detail of the December 2026 redesign: the next trip as a hero with its timeline, then the other connections as
 * rows. Pinned and both-ways routes keep their own layout (CommuteScreens.kt, CommutePinned.kt).
 */

/** The page header: the route's own name when it has one, then "Kantonsschule → Seedorf, Post · Mo–Fr". */
@Composable
fun CommuteRouteHeader(route: Route) {
    val scheme = MaterialTheme.colorScheme
    val dayBased = route.schedule.mode == ScheduleMode.TIMES || route.schedule.mode == ScheduleMode.FIRST_LESSON || route.schedule.mode == ScheduleMode.LAST_LESSON
    val days = if (dayBased) commuteDaysText(route.schedule.days) else ""
    Column(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 12.dp)) {
        if (route.name.isNotBlank()) Text(route.name, style = MaterialTheme.typography.headlineMedium, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
        Row(Modifier.padding(top = if (route.name.isNotBlank()) 6.dp else 0.dp).semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(stopTypeIcon(route.from.type), null, Modifier.size(20.dp), tint = scheme.onSurfaceVariant)
            val line = commuteRouteLine(route)
            Text(boldParts(if (days.isBlank()) line else "$line · $days", route.from.name, route.to.name), style = MaterialTheme.typography.bodyLarge, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (!dayBased) Text(commuteScheduleText(route.schedule), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
    }
}

private fun heroInText(minutes: Int): String = when {
    minutes <= 0 -> t(R.string.commute_now)
    minutes < 60 -> t(R.string.commute_hero_in_min, minutes)
    else -> t(R.string.commute_hero_in_hm, minutes / 60, minutes % 60)
}

private fun heroDuration(minutes: Int): String = if (minutes < 60) t(R.string.commute_hero_min, minutes) else t(R.string.commute_hero_hm, minutes / 60, minutes % 60)

/** "Nach Sport · Schluss 14:55" for a lesson-tied route, otherwise the plain target text. */
fun commuteHeroLabel(target: TripTarget): String {
    val lesson = target.lesson
    if (target.kind == "lastLesson" && lesson != null && lesson.label.isNotBlank() && lesson.end.isNotBlank()) return t(R.string.commute_hero_after, lesson.label, isoClock(lesson.end))
    return commuteTargetText(target)
}

/** Three small bars for a load level: green, amber or red; empty ones are quiet. */
@Composable
fun OccupancyBars(level: Int?, modifier: Modifier = Modifier) {
    val s = LocalCompanionSemantics.current
    val scheme = MaterialTheme.colorScheme
    val on = when (occupancyLevel(level)) {
        OccupancyLevel.LOW -> s.success
        OccupancyLevel.MEDIUM -> s.warning
        OccupancyLevel.HIGH -> scheme.error
        null -> scheme.outlineVariant
    }
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(2.dp), verticalAlignment = Alignment.CenterVertically) {
        repeat(3) { index -> Box(Modifier.size(width = 6.dp, height = 14.dp).background(if (level != null && index < level) on else scheme.outlineVariant, RoundedCornerShape(2.dp))) }
    }
}

@Composable
private fun StopRow(time: String, delayed: Boolean, name: String, platform: @Composable () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    Row(Modifier.fillMaxWidth().heightIn(min = 28.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(time, style = TimeStyle.copy(fontSize = 17.sp), color = if (delayed) s.warning else scheme.onSurface, maxLines = 1, softWrap = false, modifier = Modifier.width(timeColWidth()))
        Box(Modifier.width(32.dp), contentAlignment = Alignment.Center) {
            Box(Modifier.size(14.dp).background(scheme.surface, CircleShape).border(3.dp, scheme.primary, CircleShape))
        }
        if (isLargeText()) Column(Modifier.weight(1f)) {
            Text(name, style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 3, overflow = TextOverflow.Ellipsis)
            platform()
        } else {
            Text(name, style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            platform()
        }
    }
}

/** The stretch between two stops: a line in [color] (solid, or dotted for a walk) beside [content]. */
@Composable
private fun Connector(color: Color, dotted: Boolean, content: @Composable ColumnScope.() -> Unit) {
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
        Spacer(Modifier.width(timeColWidth()))
        Box(Modifier.width(32.dp).fillMaxHeight().drawBehind {
            val x = size.width / 2f
            val stroke = 3.dp.toPx()
            if (dotted) drawLine(color, Offset(x, 2.dp.toPx()), Offset(x, size.height - 2.dp.toPx()), stroke, StrokeCap.Round, PathEffect.dashPathEffect(floatArrayOf(0.1f, stroke * 2.2f), 0f))
            else drawLine(color, Offset(x, 0f), Offset(x, size.height), stroke, StrokeCap.Round)
        })
        Column(Modifier.weight(1f).padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(4.dp), content = content)
    }
}

private fun pointClock(point: Point): String = isoClock(point.time.ifBlank { point.planned })

/** Every stop of a trip with the lines, walks and load between them. */
@Composable
fun TripTimeline(trip: Trip, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val legs = trip.legs
    val rides = trip.rides()
    Column(modifier.fillMaxWidth()) {
        legs.forEachIndexed { index, leg ->
            val before = legs.getOrNull(index - 1)
            if (leg.walk) {
                // A walk joins the stop a ride ended at with the stop the next one leaves from.
                val change = before?.takeIf { !it.walk }?.let { b -> trip.changes.getOrNull(rides.indexOfFirst { it === b }) }
                val reserve = change?.let { it.shownMinutes - leg.minutes }?.takeIf { it > 0 }
                Connector(scheme.outline, dotted = true) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Outlined.DirectionsWalk, null, Modifier.size(18.dp), tint = scheme.onSurfaceVariant)
                        Text(if (reserve != null) t(R.string.commute_walk_reserve, leg.minutes, reserve) else t(R.string.commute_walk_only, leg.minutes), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
                    }
                }
                if (change != null && (change.broken || change.tight)) Row(Modifier.padding(start = timeColWidth() + 32.dp, bottom = 6.dp)) { TransferLine(change) }
                return@forEachIndexed
            }
            val (lineColor, _) = lineChipColors(leg.bgColor, leg.fgColor, scheme.primary, scheme.onPrimary)
            // The boarding stop; after a walk it is the walk's end, shown once.
            StopRow(pointClock(leg.from), (leg.from.delay ?: 0) > 0, leg.from.name) { PlatformText(leg, leg.from) }
            Connector(lineColor, dotted = false) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    LineChip(leg)
                    Text(t(R.string.commute_leg_until, leg.to.name, heroDuration(leg.minutes)), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                }
                if (leg.occupancy.known()) FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                    listOf(t(R.string.commute_class_second) to leg.occupancy.second, t(R.string.commute_class_first) to leg.occupancy.first).forEach { (label, level) ->
                        if (level != null) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            OccupancyBars(level)
                            Text(listOf(label, commuteOccupancyText(level).lowercase()).joinToString(" "), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
                        }
                    }
                }
            }
            val next = legs.getOrNull(index + 1)
            // The exit stop, unless a walk follows (that stop is the walk's start and still belongs here).
            StopRow(pointClock(leg.to), (leg.to.delay ?: 0) > 0, leg.to.name) { if (next == null) PlatformText(leg, leg.to) }
            val nextRide = legs.drop(index + 1).firstOrNull { !it.walk }
            if (next != null && !next.walk && nextRide != null) {
                // Two rides back to back: the change between them.
                val change = trip.changes.getOrNull(rides.indexOf(leg))
                if (change != null) Connector(scheme.outline, dotted = true) { TransferLine(change, nextRide) }
            }
        }
    }
}

/** The next trip as a hero: label and countdown, the big departure, delay, arrival line and the timeline in a white card. */
@Composable
fun CommuteHero(route: Route, board: RouteBoard, trip: Trip, nowMs: Long) {
    val scheme = MaterialTheme.colorScheme
    val cls = tripDelayClass(trip)
    val minutes = minutesUntil(trip.departure.ifBlank { trip.plannedDeparture }, nowMs)
    val planned = isoClock(trip.plannedDeparture)
    val real = isoClock(trip.departure.ifBlank { trip.plannedDeparture })
    val changed = planned.isNotBlank() && planned != real
    val arrival = isoClock(trip.arrival.ifBlank { trip.plannedArrival })
    val delay = trip.depDelay ?: trip.arrDelay
    HeroCard {
        HeroHead(commuteHeroLabel(board.target), if (!trip.unusable && minutes != null && minutes >= -1) ({ KitChip(heroInText(minutes), KitTone.Accent, ChipStyle.Filled) }) else null)
        FlowRow(Modifier.fillMaxWidth().padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), itemVerticalAlignment = Alignment.Bottom) {
            Text(real, style = HeroClockStyle, color = if (trip.unusable) scheme.onSurfaceVariant else scheme.onSurface, textDecoration = if (trip.unusable) TextDecoration.LineThrough else null, maxLines = 1, softWrap = false)
            if (changed) Text(planned, style = HeroAsideStyle.copy(fontSize = 28.sp, lineHeight = 32.sp), color = scheme.onSurfaceVariant, textDecoration = TextDecoration.LineThrough, maxLines = 1, softWrap = false, modifier = Modifier.padding(bottom = 4.dp))
            when {
                cls == DelayClass.CANCELLED -> KitChip(t(R.string.commute_cancelled), KitTone.Danger, ChipStyle.Filled, Modifier.padding(bottom = 8.dp))
                cls != DelayClass.ON_TIME -> KitChip(t(R.string.commute_hero_delay, delay ?: 0), when (cls) { DelayClass.MAJOR -> KitTone.Danger; DelayClass.MINOR -> KitTone.Neutral; else -> KitTone.Warning }, ChipStyle.Soft, Modifier.padding(bottom = 8.dp))
            }
        }
        if (arrival.isNotBlank()) {
            val arrivalText = t(R.string.commute_arrival_at, arrival) + (trip.arrDelay?.takeIf { it > 0 }?.let { " (+$it)" } ?: "")
            val rest = listOfNotNull(heroDuration(trip.minutes).takeIf { trip.minutes > 0 }, commuteTransfersText(trip.transfers))
            Text(boldParts((listOf(arrivalText) + rest).joinToString(" · "), arrival), style = MaterialTheme.typography.bodyLarge, color = scheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp, bottom = 12.dp))
        }
        Surface(color = scheme.surface, shape = MaterialTheme.shapes.large, modifier = Modifier.fillMaxWidth()) {
            TripTimeline(trip, Modifier.padding(start = 12.dp, end = 14.dp, top = 12.dp, bottom = 10.dp))
        }
        if (trip.unusable) CommuteNotice(Icons.Outlined.ErrorOutline,
            if (trip.status == TripStatus.BROKEN) t(R.string.commute_connection_missed) else t(R.string.commute_trip_cancelled),
            trip.issues.firstOrNull { it.kind == "cancelled" || it.kind == "missedTransfer" }?.text.orEmpty(),
            LocalCompanionSemantics.current.dangerSoft, scheme.error, Modifier.padding(top = 10.dp))
    }
}

/** One of the other connections: times, duration and punctuality, line chips with the load, a hint, a chevron. */
@Composable
fun CommuteMoreRow(trip: Trip, nowMs: Long, onOpen: (() -> Unit)?) {
    val scheme = MaterialTheme.colorScheme
    val cls = tripDelayClass(trip)
    val arrival = isoClock(trip.arrival.ifBlank { trip.plannedArrival })
    val rides = trip.rides()
    val hintRide = rides.lastOrNull()
    val platform = hintRide?.from?.platform.orEmpty()
    val hint = if (platform.isNotBlank() && hintRide != null && hintRide.line.isNotBlank() && !trip.unusable) t(R.string.commute_tile_platform, hintRide.line, platform) else ""
    val status = when (cls) {
        DelayClass.CANCELLED -> t(R.string.commute_cancelled)
        DelayClass.ON_TIME -> t(R.string.commute_row_on_time)
        else -> t(R.string.commute_hero_delay, trip.depDelay ?: trip.arrDelay ?: 0)
    }
    val duration = if (trip.minutes > 0) heroDuration(trip.minutes) + " · " else ""
    Row(Modifier.fillMaxWidth().then(if (onOpen != null) Modifier.clickable(role = Role.Button, onClick = onOpen) else Modifier).semantics(mergeDescendants = true) {}
        .heightIn(min = 72.dp).padding(start = 14.dp, end = 10.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(Modifier.weight(0.46f)) {
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                DepartureClock(trip, large = false)
                if (arrival.isNotBlank()) {
                    Icon(Icons.Outlined.ArrowForward, null, Modifier.padding(bottom = 3.dp).size(14.dp), tint = scheme.onSurfaceVariant)
                    Text(arrival, style = TimeStyle.copy(fontSize = 15.sp), color = scheme.onSurfaceVariant, maxLines = 1, softWrap = false, modifier = Modifier.padding(bottom = 1.dp))
                }
            }
            Text(duration + status, style = MaterialTheme.typography.bodySmall, color = if (cls == DelayClass.ON_TIME || cls == DelayClass.MINOR) scheme.onSurfaceVariant else delayInk(cls), maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        Column(Modifier.weight(0.54f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                rides.forEachIndexed { index, leg ->
                    if (index > 0) Icon(Icons.Outlined.ChevronRight, null, Modifier.size(12.dp), tint = scheme.outline)
                    LineChip(leg)
                }
                if (!trip.unusable && trip.occupancy.second != null) OccupancyBars(trip.occupancy.second)
            }
            if (hint.isNotBlank()) Text(hint, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (onOpen != null) Icon(Icons.Outlined.ChevronRight, null, Modifier.size(22.dp), tint = scheme.onSurfaceVariant)
    }
}

/** The plain route detail below the header: hero, the other connections, earlier/later. Pinned routes do not use it. */
internal fun LazyListScope.commutePlainDetailItems(
    route: Route, board: RouteBoard, focus: BoardFocus, extraTrips: List<Trip>, nowMs: Long,
    loadingMore: Boolean, moreFailed: Boolean, onEarlier: () -> Unit, onLater: () -> Unit,
) {
    val main = focus.main
    commuteLessonBanner(board)?.let { (title, body) ->
        item(key = "banner") {
            val last = board.target.lessonChange == LessonChange.LAST_CANCELLED
            val sem = LocalCompanionSemantics.current
            val planned = board.target.plannedAt?.let(::isoClock).orEmpty()
            CommuteNotice(if (last) Icons.Outlined.EventBusy else Icons.Outlined.EventRepeat, title, if (planned.isBlank()) body else body + "\n" + t(R.string.commute_was_planned, planned),
                if (last) sem.successSoft else sem.warningSoft, if (last) sem.success else sem.warning, Modifier.padding(bottom = 10.dp))
        }
    }
    if (board.stale) item(key = "stale") {
        StatusLine(isoClock(board.updatedAt).let { if (it.isBlank()) t(R.string.commute_stale) else t(R.string.commute_stale_since, it) }, StateTone.Offline, Modifier.padding(bottom = 10.dp))
    }
    if (main != null) item(key = "hero") { CommuteHero(route, board, main, nowMs) }
    else item(key = "hero-none") { Text(commuteHeroLabel(board.target) + ": " + t(R.string.commute_no_connection), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    val mainId = main?.id.orEmpty()
    val shown = (board.trips + extraTrips).filter { it !== main && (mainId.isBlank() || it.id != mainId) }.distinctBy { it.id.ifBlank { it.departure + it.arrival } }
        .sortedBy { isoMillis(it.plannedDeparture) ?: isoMillis(it.departure) ?: Long.MAX_VALUE }
    item(key = "more-head") {
        Text(t(R.string.commute_more_title), style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(top = 26.dp, bottom = 8.dp).semantics { heading() })
    }
    if (shown.isEmpty()) item(key = "none") { Text(t(R.string.commute_no_connection), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    else item(key = "more") {
        val open = LocalOpenCommuteTrip.current
        Group {
            shown.forEachIndexed { index, trip ->
                if (index > 0) FineDivider(0.dp)
                CommuteMoreRow(trip, nowMs, open?.let { { it(trip) } })
            }
        }
    }
    item(key = "paging") {
        Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedButton(onClick = onEarlier, enabled = !loadingMore, modifier = Modifier.weight(1f).heightIn(min = 48.dp)) {
                    Icon(Icons.Outlined.KeyboardArrowUp, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text(t(R.string.commute_earlier_short))
                }
                OutlinedButton(onClick = onLater, enabled = !loadingMore, modifier = Modifier.weight(1f).heightIn(min = 48.dp)) {
                    Icon(Icons.Outlined.KeyboardArrowDown, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text(t(R.string.commute_later_short))
                }
            }
            if (moreFailed) StatusLine(t(R.string.commute_more_failed), StateTone.Warning)
        }
    }
    val first = board.trips.firstOrNull()
    if (first != null && first.unusable) board.alternatives.takeIf { it.isNotEmpty() }?.let { alt ->
        item(key = "alternatives") {
            Column(Modifier.padding(top = 14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                alt.take(2).forEach { CommuteAlternative(it, board.viaDropped, route.via?.name) }
            }
        }
    }
}

@Composable
private fun timeColWidth() = (52 * androidx.compose.ui.platform.LocalDensity.current.fontScale.coerceIn(1f, 1.5f)).dp
