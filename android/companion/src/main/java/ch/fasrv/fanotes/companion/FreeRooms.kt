package ch.fasrv.fanotes.companion

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.background
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.EventBusy
import androidx.compose.material.icons.outlined.StarBorder
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import ch.fasrv.fanotes.schulnetz.*
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import kotlinx.coroutines.delay

private enum class FreeWindow { Now, Next, Afternoon, Custom }

/** "Mon" ... "Fri" of a school day 1..5. */
private fun dayLabel(day: Int): String = t(when (day) { 1 -> R.string.free_rooms_day_1; 2 -> R.string.free_rooms_day_2; 3 -> R.string.free_rooms_day_3; 4 -> R.string.free_rooms_day_4; else -> R.string.free_rooms_day_5 })

private fun areaLabel(area: String): String = when (area) {
    AREA_NUMBERED -> t(R.string.free_rooms_area_numbered)
    AREA_OTHER -> t(R.string.free_rooms_area_other)
    else -> area
}

private fun floorLabel(floor: Int): String = if (floor == 0) t(R.string.free_rooms_ground_floor) else t(R.string.free_rooms_floor_n, floor)

private fun typeLabel(type: String): String = t(when (type) {
    ROOM_TYPE_SPORT -> R.string.free_rooms_type_sport
    ROOM_TYPE_LAB -> R.string.free_rooms_type_lab
    ROOM_TYPE_MUSIC -> R.string.free_rooms_type_music
    ROOM_TYPE_ART -> R.string.free_rooms_type_art
    ROOM_TYPE_COMPUTER -> R.string.free_rooms_type_computer
    else -> R.string.free_rooms_type_classroom
})

private fun lessonText(lesson: FreeLessonRef): String =
    listOf(lesson.subject, lesson.classes.joinToString(", ")).filter { it.isNotBlank() }.joinToString(" · ") + " (${lesson.start}–${lesson.end})"

/** One line each for the lessons around a result; the guess lesson is labelled as a guess. */
private fun contextLines(room: FreeRoom): List<String> = listOfNotNull(
    room.before?.let { t(R.string.free_rooms_before, lessonText(it)) },
    room.after?.let { t(R.string.free_rooms_after, lessonText(it)) },
    room.guess?.let { t(R.string.free_rooms_probably_cancelled, lessonText(it)) },
)

private fun untilText(room: FreeRoom, partial: Boolean): String = when {
    room.wholeDay -> t(R.string.free_rooms_whole_day)
    partial -> t(R.string.free_rooms_from_until, room.from, room.until)
    else -> t(R.string.free_rooms_until, room.until)
}

@Composable
private fun MultiPill(label: String, selected: Boolean, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Box(Modifier.heightIn(min = 48.dp).clickable(role = Role.Checkbox, onClick = onClick), contentAlignment = Alignment.Center) {
        Text(
            (if (selected) "✓ " else "") + label,
            style = MaterialTheme.typography.labelLarge,
            color = if (selected) scheme.surface else scheme.onSurface,
            modifier = Modifier.heightIn(min = 36.dp).background(if (selected) scheme.onSurface else LocalCompanionSemantics.current.sunken, androidx.compose.foundation.shape.CircleShape).padding(horizontal = 14.dp, vertical = 8.dp),
        )
    }
}

/**
 * "Freie Zimmer": rooms nobody is in during a window of the school day. The occupancy comes from the server (cached for
 * offline use); the search, the holiday and the teacher-absence hints all run on this device.
 */
@Composable
fun FreeRoomsPane(graph: CompanionGraph, snapshot: SchulnetzSnapshot, onOpenRoom: (String) -> Unit, modifier: Modifier = Modifier) = FreeRoomsContent(
    loadOccupancy = graph::roomOccupancy,
    savedFavourites = graph.freeRoomFavourites(), savedHidden = graph.freeRoomHidden(),
    onFavourites = graph::saveFreeRoomFavourites, onHidden = graph::saveFreeRoomHidden,
    snapshot = snapshot, onOpenRoom = onOpenRoom, modifier = modifier,
)

/** The finder without its data source, so it can be shown with a synthetic occupancy. */
@Composable
fun FreeRoomsContent(
    loadOccupancy: suspend () -> RoomOccupancyLoad,
    savedFavourites: Set<String>, savedHidden: Set<String>,
    onFavourites: (Set<String>) -> Unit, onHidden: (Set<String>) -> Unit,
    snapshot: SchulnetzSnapshot, onOpenRoom: (String) -> Unit, modifier: Modifier = Modifier,
    clock: () -> LocalDateTime = { LocalDateTime.now(SCHOOL_ZONE) },
) {
    var load by remember { mutableStateOf<RoomOccupancyLoad?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        failed = false
        runCatching { loadOccupancy() }.onSuccess { load = it }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it; failed = true }
    }
    // The clock ticks every 30 s so "Jetzt frei" follows the day.
    val now by produceState(clock()) { while (true) { value = clock(); delay(30_000) } }
    val today: LocalDate = now.toLocalDate()
    val todayDay = today.dayOfWeek.value
    val schoolDay = todayDay in 1..5
    var day by rememberSaveable { mutableIntStateOf(defaultFreeRoomsDay(clock().toLocalDate())) }
    var windowKind by rememberSaveable { mutableStateOf(FreeWindow.Now) }
    var rangeFirst by rememberSaveable { mutableIntStateOf(0) }
    var rangeLast by rememberSaveable { mutableIntStateOf(0) }
    var filter by remember { mutableStateOf(FreeRoomsFilter(favourites = savedFavourites, hidden = savedHidden)) }
    var showHidden by remember { mutableStateOf(false) }
    var sheet by remember { mutableStateOf(false) }

    val loaded = load
    when {
        failed -> { EmptyState(Icons.Outlined.EventBusy, t(R.string.free_rooms_failed), ""); return }
        loaded == null -> { SkeletonRows(4); return }
    }
    val occupancy = loaded!!.occupancy
    val slots = remember(occupancy) { lessonSlots(occupancy) }
    val facets = remember(occupancy) { roomFacets(occupancy) }
    val nowMinutes = now.hour * 60 + now.minute
    val window: Pair<String, String>? = when (windowKind) {
        FreeWindow.Now -> if (schoolDay) nowWindow(nowMinutes) else null
        FreeWindow.Next -> nextSlot(slots, if (day == todayDay && schoolDay) nowMinutes else -1)?.let { it.start to it.end }
        FreeWindow.Afternoon -> afternoonWindow(slots)
        FreeWindow.Custom -> slotWindow(slots, rangeFirst, rangeLast)
    }
    val date = freeRoomsDate(today, day)
    val effectiveFilter = filter.copy(hidden = if (showHidden) emptySet() else filter.hidden)
    val result = remember(occupancy, window, day, date, snapshot.vacations, snapshot.teacherAbsences, effectiveFilter) {
        window?.let { findFreeRooms(occupancy, FreeRoomsQuery(day, it.first, it.second, date = date.toString(), vacations = snapshot.vacations, absences = snapshot.teacherAbsences), effectiveFilter) }
    }
    val activeFilters = filter.areas.size + filter.floors.size + filter.types.size + (if (filter.minMinutes > 0) 1 else 0) + (if (filter.onlyFavourites) 1 else 0) + (if (filter.search.isNotBlank()) 1 else 0)

    fun saveFavourite(room: String) {
        val next = if (room in filter.favourites) filter.favourites - room else filter.favourites + room
        onFavourites(next); filter = filter.copy(favourites = next)
    }
    fun saveHidden(room: String) {
        val next = if (room in filter.hidden) filter.hidden - room else filter.hidden + room
        onHidden(next); filter = filter.copy(hidden = next)
    }

    @Composable
    fun RoomRow(room: FreeRoom, partial: Boolean) {
        val name = room.meta.room
        val favourite = name in filter.favourites
        val hidden = name in filter.hidden
        Row(Modifier.fillMaxWidth().heightIn(min = Space.row), verticalAlignment = Alignment.CenterVertically) {
            ActionIcon(if (favourite) Icons.Filled.Star else Icons.Outlined.StarBorder, if (favourite) t(R.string.free_rooms_unfavourite) else t(R.string.free_rooms_favourite)) { saveFavourite(name) }
            Column(Modifier.weight(1f).clickable(onClickLabel = t(R.string.free_rooms_open, name), role = Role.Button) { onOpenRoom(name) }.padding(vertical = 8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(name, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                    Text(untilText(room, partial), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                }
                contextLines(room).forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            ActionIcon(if (hidden) Icons.Outlined.Visibility else Icons.Outlined.VisibilityOff, if (hidden) t(R.string.free_rooms_unhide) else t(R.string.free_rooms_hide)) { saveHidden(name) }
        }
        HorizontalDivider(color = LocalCompanionSemantics.current.hairline)
    }

    Column(modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = Space.page), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            (1..5).forEach { d -> Pill(dayLabel(d), day == d) { day = d } }
        }
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = Space.page), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Pill(t(R.string.free_rooms_now), windowKind == FreeWindow.Now) { windowKind = FreeWindow.Now; if (schoolDay) day = todayDay }
            Pill(t(R.string.free_rooms_next), windowKind == FreeWindow.Next) { windowKind = FreeWindow.Next; if (schoolDay) day = todayDay }
            Pill(t(R.string.free_rooms_afternoon), windowKind == FreeWindow.Afternoon) { windowKind = FreeWindow.Afternoon }
            Pill(t(R.string.free_rooms_custom), windowKind == FreeWindow.Custom) { windowKind = FreeWindow.Custom }
        }
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = Space.page), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            slots.forEachIndexed { index, slot ->
                val selected = windowKind == FreeWindow.Custom && index in rangeFirst..rangeLast
                MultiPill(slot.start, selected) {
                    // First tap picks a lesson, a neighbour widens the range, a tap inside narrows it to that lesson.
                    if (windowKind != FreeWindow.Custom) { windowKind = FreeWindow.Custom; rangeFirst = index; rangeLast = index }
                    else if (index < rangeFirst) rangeFirst = index
                    else if (index > rangeLast) rangeLast = index
                    else { rangeFirst = index; rangeLast = index }
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = Space.page), verticalAlignment = Alignment.CenterVertically) {
            Text(
                listOfNotNull(date.toString(), window?.let { t(R.string.free_rooms_window, it.first, it.second) }).joinToString(" · "),
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f),
            )
            TextButton(onClick = { sheet = true }) { Text(if (activeFilters > 0) t(R.string.free_rooms_filters_active, activeFilters) else t(R.string.free_rooms_filters)) }
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(horizontal = Space.page, vertical = 4.dp)) {
            if (loaded.offline) item(key = "offline") { Text(t(R.string.free_rooms_offline), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(vertical = Space.sm)) }
            if (result?.holiday != null) item(key = "holiday") { Text(t(R.string.free_rooms_holiday, result.holiday!!), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(vertical = Space.md)) }
            if (window == null) item(key = "no-school") { Text(t(R.string.free_rooms_no_school_now), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(vertical = Space.md)) }
            if (result != null) {
                val groups = listOf(
                    Triple(R.string.free_rooms_group_free, result.free, false),
                    Triple(R.string.free_rooms_group_partial, result.partial, true),
                    Triple(R.string.free_rooms_group_likely, result.likely, false),
                )
                groups.forEach { (title, rooms, partial) ->
                    if (rooms.isEmpty()) return@forEach
                    item(key = "h$title") { Text(t(title) + " (${rooms.size})", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = Space.md, bottom = 4.dp).semantics { heading() }) }
                    if (title == R.string.free_rooms_group_likely) item(key = "likely-note") { Text(t(R.string.free_rooms_likely_note), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    items(rooms, key = { "$title:${it.meta.room}" }) { RoomRow(it, partial) }
                }
                if (result.holiday == null && result.free.isEmpty() && result.partial.isEmpty() && result.likely.isEmpty()) {
                    item(key = "none") { Text(if (activeFilters > 0) t(R.string.free_rooms_none_filtered) else t(R.string.free_rooms_none), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(vertical = Space.md)) }
                }
            }
            item(key = "source") {
                Text(t(R.string.free_rooms_as_of, occupancy.semester, occupancy.uploadedAt.take(10)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(vertical = Space.md))
            }
        }
    }
    if (sheet) FreeRoomsFilterSheet(filter, facets, filter.hidden.size, showHidden, { showHidden = it }, { filter = it }) { sheet = false }
}

@Composable
private fun FreeRoomsFilterSheet(filter: FreeRoomsFilter, facets: RoomFacets, hiddenCount: Int, showHidden: Boolean, onShowHidden: (Boolean) -> Unit, onChange: (FreeRoomsFilter) -> Unit, onDismiss: () -> Unit) {
    KantiSheet(onDismiss) {
        SheetTitle(t(R.string.free_rooms_filters), onDismiss)
        SearchField(filter.search, { onChange(filter.copy(search = it.take(24))) }, t(R.string.free_rooms_search))
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (facets.areas.size > 1) FilterGroup(t(R.string.free_rooms_building), facets.areas, filter.areas, ::areaLabel) { onChange(filter.copy(areas = filter.areas.toggled(it))) }
            if (facets.floors.size > 1) FilterGroup(t(R.string.free_rooms_floor), facets.floors, filter.floors, ::floorLabel) { onChange(filter.copy(floors = filter.floors.toggled(it))) }
            if (facets.types.size > 1) FilterGroup(t(R.string.free_rooms_type), facets.types, filter.types, ::typeLabel) { onChange(filter.copy(types = filter.types.toggled(it))) }
            Text(t(R.string.free_rooms_min_duration), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = Space.sm))
            ChoiceRow(listOf(0, 30, 45, 90, 180).map { it.toString() to if (it == 0) t(R.string.free_rooms_any) else t(R.string.free_rooms_minutes, it) }, filter.minMinutes.toString(), { onChange(filter.copy(minMinutes = it.toInt())) })
            Row(Modifier.padding(top = Space.sm), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                MultiPill(t(R.string.free_rooms_only_favourites), filter.onlyFavourites) { onChange(filter.copy(onlyFavourites = !filter.onlyFavourites)) }
                if (hiddenCount > 0) MultiPill(t(R.string.free_rooms_show_hidden, hiddenCount), showHidden) { onShowHidden(!showHidden) }
            }
        }
        TextButton(onClick = onDismiss, modifier = Modifier.align(Alignment.End)) { Text(t(R.string.free_rooms_done)) }
    }
}


private fun <T> Set<T>.toggled(item: T): Set<T> = if (item in this) this - item else this + item

@Composable
private fun <T> FilterGroup(title: String, options: List<T>, selected: Set<T>, label: (T) -> String, onToggle: (T) -> Unit) {
    Text(title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = Space.sm))
    androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        options.forEach { option -> MultiPill(label(option), option in selected) { onToggle(option) } }
    }
}
