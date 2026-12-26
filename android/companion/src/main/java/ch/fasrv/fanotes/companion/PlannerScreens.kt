@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class, androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package ch.fasrv.fanotes.companion

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.horizontalScroll
import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Assignment
import androidx.compose.material.icons.automirrored.outlined.Notes
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ch.fasrv.fanotes.desk.*
import ch.fasrv.fanotes.schulnetz.hiddenTypeNotices
import ch.fasrv.fanotes.schulnetz.*
import java.time.*
import java.time.temporal.IsoFields
import kotlinx.coroutines.delay

/** Times Heute and Planer on the main thread. Recording stays off until diagnostic mode is on. */
internal inline fun <T> traceAgenda(name: String, block: () -> T): T {
    if (!DiagnosticTrace.enabled) return block()
    val main = android.os.Looper.myLooper() == android.os.Looper.getMainLooper()
    val started = System.nanoTime()
    return try {
        val value = DiagnosticTrace.span("tab", name, block)
        if (main) {
            val elapsed = (System.nanoTime() - started) / 1_000_000L
            if (elapsed >= DiagnosticTrace.STALL_MS) DiagnosticTrace.record("main", name, elapsed, "slow")
        }
        value
    } catch (error: Throwable) {
        if (main) DiagnosticTrace.record("main", name, (System.nanoTime() - started) / 1_000_000L, "error", error.javaClass.simpleName)
        throw error
    }
}

/** How often a visible Heute or Mensa page asks the Mensa store whether a new request is due (cheap when it is not). */
const val MENSA_TICK_MS = 600_000L

@Composable
fun rememberNow(): Instant {
    val now by produceState(Instant.now()) { while (true) { delay(30_000); value = Instant.now() } }
    return now
}

/** "Today" at school: the date in the school's zone, whatever zone the device is set to. */
internal fun schoolToday(now: Instant = Instant.now(), zone: java.time.ZoneId = ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE): LocalDate = now.atZone(zone).toLocalDate()

/** The school date, refreshed with the ticking clock of [rememberNow] (so it moves on at midnight in Zurich). */
@Composable
fun rememberSchoolToday(): LocalDate {
    val now = rememberNow()
    return remember(now.atZone(ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE).toLocalDate()) { schoolToday(now) }
}

internal fun clockMinutes(raw: String): Int? = runCatching { LocalTime.parse(raw.take(5)).let { it.hour * 60 + it.minute } }.getOrNull()

internal fun entryRoom(entry: AgendaEntry): String = entry.school?.let { cleanSchulnetzText(it.room) } ?: entry.local?.location.orEmpty()
internal fun entryPeople(entry: AgendaEntry): String = entry.school?.teachers?.joinToString(", ") { cleanSchulnetzText(it) }.orEmpty()

@Composable
fun PlannerScreen(model: CompanionModel) {
    // The school's PDF of other classes and rooms: asked only on the Alte Kanti, offered only when uploaded.
    var others by remember { mutableStateOf(ClassTimetableSummary()) }
    var showOthers by rememberSaveable { mutableStateOf(false) }
    val aksa = model.link.linked && isAksaBase(model.link.baseUrl)
    LaunchedEffect(aksa, model.link.baseUrl, model.connections.active?.id) {
        others = ClassTimetableSummary()
        if (aksa) others = runCatching { model.graph.classTimetables() }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }.getOrDefault(ClassTimetableSummary())
    }
    if (showOthers && others.available) {
        OtherTimetablesScreen(model.graph, others, TimetableLook(model.colors, model.desk.courseAliases, model.desk.planCompact), model.snapshot) { showOthers = false }
        return
    }
    val openTasks = remember(model.tasks) { model.tasks.count { !it.done } }
    val tabs: @Composable () -> Unit = { PlannerTabs(if (model.plannerTasks) "tasks" else "schedule", openTasks, { model.plannerTasks = it == "tasks" }) }
    Box(Modifier.fillMaxSize()) {
        if (model.plannerTasks) TasksScreen(model, tabs) else ScheduleScreen(model, tabs, others.available) { showOthers = true }
    }
}

/** The first header row of the Planer: the Stundenplan | Aufgaben tabs and, on the right, [trailing] (the "Heute" jump and the filter of the schedule). Wraps under large text. */
@Composable
private fun PlannerTabRow(tabs: @Composable () -> Unit, trailing: @Composable () -> Unit = {}) {
    FlowRow(Modifier.fillMaxWidth().padding(start = Space.page - 2.dp, end = 4.dp), horizontalArrangement = Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
        tabs()
        trailing()
    }
}

enum class RailPosition { Single, First, Middle, Last }
fun railPosition(index: Int, count: Int): RailPosition = when {
    count <= 1 -> RailPosition.Single
    index == 0 -> RailPosition.First
    index == count - 1 -> RailPosition.Last
    else -> RailPosition.Middle
}

private sealed interface DayItem {
    data class Entry(val entry: AgendaEntry, val position: RailPosition) : DayItem
    data class Gap(val key: String, val minutes: Int, val lunch: Boolean) : DayItem
    data class Now(val key: String, val clock: String) : DayItem
}

/** A break that covers at least half an hour of 12:00 to 13:00 is the lunch break. */
internal fun lunchBreak(from: Int, to: Int): Boolean = minOf(to, 13 * 60) - maxOf(from, 12 * 60) >= 30

/** Adds the free periods between lessons and exams ([freeBefore], when [gaps]) and a now marker on today. */
private fun dayItems(entries: List<AgendaEntry>, today: Boolean, clock: Int, gaps: Boolean): List<DayItem> {
    val out = mutableListOf<DayItem>()
    // A running lesson is already marked "Jetzt"; a second now line would repeat it.
    val running = today && entries.any { e -> val s = clockMinutes(e.start); val f = clockMinutes(e.end); s != null && f != null && clock in s until f }
    var nowPlaced = !today || running
    val free = if (gaps) freeBefore(entries) else emptyMap()
    entries.forEachIndexed { index, entry ->
        val start = clockMinutes(entry.start)
        if (!nowPlaced && start != null && start > clock) {
            out += DayItem.Now("now:${entry.key}", "%02d:%02d".format(clock / 60, clock % 60)); nowPlaced = true
        }
        free[entry.key]?.let { (from, to) -> out += DayItem.Gap("gap:${entry.key}", to - from, lunchBreak(from, to)) }
        out += DayItem.Entry(entry, railPosition(index, entries.size))
    }
    return out
}

/** "14.–18. Dez." for the week of [first] to [last]; the first day drops its month when both are in the same one. */
internal fun weekRangeLabel(first: LocalDate, last: LocalDate): String {
    val from = if (first.month == last.month) formatSchoolDate(first, "d") else formatSchoolDate(first, "d MMM")
    return t(R.string.plan_week_range, from, formatSchoolDate(last, "d MMM"))
}

private fun passesSource(entry: AgendaEntry, source: String): Boolean = when (source) {
    "school" -> entry.school != null
    "personal" -> entry.local != null
    "due" -> entry.kind == AgendaKind.Task || entry.kind == AgendaKind.Exam
    else -> true
}

@Composable
private fun ScheduleScreen(model: CompanionModel, tabs: @Composable () -> Unit, othersAvailable: Boolean = false, onOthers: () -> Unit = {}) {
    var source by rememberSaveable { mutableStateOf("all") }
    var picker by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf<AgendaEntry?>(null) }
    var openTask by remember { mutableStateOf<HomeworkTask?>(null) }
    val zone = ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE
    val now = rememberNow()
    val today = now.atZone(zone).toLocalDate()
    val clock = now.atZone(zone).toLocalTime().let { it.hour * 60 + it.minute }
    val days = schoolWeek(model.day, true)
    val agenda = remember(model.day, model.snapshot, model.calendar, model.tasks, model.hidden) {
        traceAgenda("schedule") {
            model.cachedAgenda(days, zone)
        }
    }
    // Coverage scans every event; compute it once per snapshot and week, not on each clock tick.
    val coverage = remember(model.snapshot, days, today) { days.associateWith { lessonWeekCoverage(model.snapshot, it, today) } }
    // Everything per-day is derived once per agenda, not per row and frame: the hour filter, the source filter, strip marks, counts, homework per lesson.
    val weekAll = remember(agenda, model.desk.dayStartHour, model.desk.dayEndHour) {
        days.associateWith { day -> agenda[day].orEmpty().filter { it.school == null || !it.school.isLesson() || eventInHours(it.school, model.desk.dayStartHour, model.desk.dayEndHour, zone) } }
    }
    val shown = remember(weekAll, source) { weekAll.mapValues { (_, list) -> list.filter { passesSource(it, source) } } }
    val marks = remember(agenda) { days.associateWith { dayMarks(agenda[it].orEmpty()) } }
    val deadlines = remember(weekAll) { deadlineCount(weekAll) }
    val lessonsVisible = source == "all" || source == "school"
    val dayAll = weekAll[model.day].orEmpty()
    val dayLessons = remember(dayAll) { dayAll.filter { it.kind == AgendaKind.Lesson } }
    val lessonTasks = remember(dayLessons, model.tasks, model.desk.courseAliases) {
        dayLessons.associate { it.key to tasksForLesson(it, model.tasks, dayLessons, model.desk.courseAliases) }.filterValues { it.isNotEmpty() }
    }
    // The running or next lesson or exam of today is raised in the list with its countdown (there is no hero card above it).
    val focus = if (model.day == today && !model.planWeek) lessonFocus(dayAll, clock) else null
    val listState = rememberLazyListState()
    val dayKey = model.day.toString()
    // The last selected day and its scroll position are restored on purpose.
    // Changing the day must not keep the previous day's offset, which clips the new top row.
    var scrolledDay by rememberSaveable { mutableStateOf(dayKey) }
    LaunchedEffect(dayKey) {
        if (scrolledDay != dayKey) {
            scrolledDay = dayKey
            listState.scrollToItem(0)
        }
    }
    val sources = listOf("all" to t(R.string.all_entries), "school" to t(R.string.school), "personal" to t(R.string.personal), "due" to t(R.string.deadlines))
    fun step(direction: Int) { model.day = if (model.planWeek) model.day.plusWeeks(direction.toLong()) else model.day.plusDays(direction.toLong()) }
    BoxWithConstraints(Modifier.fillMaxSize()) {
    val compact = maxHeight < 350.dp
    val narrow = maxWidth < 400.dp
    val gridWidth = maxWidth.value - 2 * Space.page.value - 24f
    Column(Modifier.fillMaxSize()) {
        val week = model.day.get(IsoFields.WEEK_OF_WEEK_BASED_YEAR)
        val rangeLast = if (model.desk.showWeekend) days.last() else days[4]
        val range = weekRangeLabel(days.first(), rangeLast)
        // Large text on a narrow phone: the title keeps the full width and the controls sit on a second line.
        val stackedHeader = LocalDensity.current.fontScale > 1.15f
        val navControls: @Composable RowScope.() -> Unit = {
            PlannerArrow(Icons.Outlined.ChevronLeft, if (model.planWeek) t(R.string.previous_week) else t(R.string.previous_day)) { step(-1) }
            MiniSegments(listOf("day" to t(R.string.seg_day), "week" to t(R.string.seg_week)), if (model.planWeek) "week" else "day", { model.planWeek = it == "week" })
            PlannerArrow(Icons.Outlined.ChevronRight, if (model.planWeek) t(R.string.next_week) else t(R.string.next_day)) { step(1) }
        }
        // Row 1: Stundenplan | Aufgaben; on the right the jump back to today (when another day is shown) and the source filter.
        PlannerTabRow(tabs) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (model.day != today) Text(t(R.string.today), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, maxLines = 1,
                    modifier = Modifier.heightIn(min = 48.dp).clip(MaterialTheme.shapes.small).clickable(role = Role.Button) { model.day = today }.wrapContentHeight(Alignment.CenterVertically).padding(horizontal = 12.dp))
                PlannerSourceFilter(sources, source, deadlines) { source = it }
            }
        }
        // Row 2: the date (opens the picker) and the day or week navigation. Narrow phones use the short month.
        Row(Modifier.fillMaxWidth().padding(start = Space.page - 4.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).heightIn(min = 48.dp).clip(MaterialTheme.shapes.small).clickable(role = Role.Button, onClickLabel = t(R.string.go_to_date)) { picker = true }.padding(horizontal = 4.dp, vertical = 2.dp),
                verticalArrangement = Arrangement.Center) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(formatSchoolDate(model.day, if (compact) "EEE, d MMM" else if (narrow && !stackedHeader) "MMM yyyy" else "MMMM yyyy"), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    Icon(Icons.Outlined.ExpandMore, null, Modifier.padding(start = 2.dp).size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (!compact) Text(t(R.string.calendar_week_short, week) + " · " + range, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2)
            }
            if (!stackedHeader) navControls()
        }
        if (stackedHeader) Row(Modifier.fillMaxWidth().padding(start = Space.page - 4.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            navControls()
        }
        // Row 3, day view only: the slim week strip. The week grid already shows every day.
        if (!compact && !model.planWeek) {
            val stripDays = remember(days, agenda, model.desk.showWeekend, model.day) { days.filter { it.dayOfWeek.value < 6 || model.desk.showWeekend || agenda[it].orEmpty().isNotEmpty() || it == model.day } }
            WeekStrip(stripDays, model.day, today, marks, coverage, onWeek = { model.day = model.day.plusWeeks(it.toLong()) }) { model.day = it; model.planWeek = false }
        }
        HorizontalDivider(color = LocalCompanionSemantics.current.hairline)
        // weight keeps the list in the space under the week header. fillMaxSize alone
        // extends past the screen, so the bottom padding never clears "Neuer Termin".
        RefreshableScreenList(model.syncing, { model.pullRefresh() }, Modifier.weight(1f), listModifier = Modifier.pointerInput(compact, model.day, model.planWeek) {
            var drag = 0f
            detectHorizontalDragGestures(
                onHorizontalDrag = { _, amount -> drag += amount },
                onDragEnd = {
                    val threshold = 72.dp.toPx()
                    if (drag <= -threshold) step(1)
                    else if (drag >= threshold) step(-1)
                    drag = 0f
                },
                onDragCancel = { drag = 0f },
            )
        }, listState) {
            // Several school connections: switch the one shown here; each keeps syncing on its own.
            if (model.connections.connections.size > 1) item(key = "connection-switch") {
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Pill(t(R.string.connections_together), model.showsAll) { model.showAllConnections() }
                    model.connections.connections.forEach { connection ->
                        Pill(connection.label, !model.showsAll && connection.id == model.connections.active?.id) { model.showConnection(connection.id) }
                    }
                }
            }
            if (othersAvailable) item(key = "other-classes") {
                TextButton(onClick = onOthers, contentPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp)) {
                    Icon(Icons.Outlined.Groups, null, Modifier.size(18.dp))
                    Text(t(R.string.other_classes_rooms), style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(start = 6.dp))
                }
            }
            if (!model.schoolReady) { item(key = "loading") { SkeletonRows(4) }; return@RefreshableScreenList }
            // Types hidden in Schulnetz that the last read could not switch on for its scan: one calm hint.
            val hiddenKinds = hiddenTypeNotices(model.snapshot.hiddenTypes)
            if (hiddenKinds.isNotEmpty()) item(key = "hidden-types", contentType = "hidden-types") {
                Box(Modifier.padding(top = 12.dp)) {
                    InfoBanner(t(R.string.hidden_in_schulnetz_title), hiddenKinds.joinToString(" ") { t(hiddenTypeText(it)) }, tone = StateTone.Accent)
                }
            }
            if (model.planWeek) {
                val shownDays = days.filter { model.desk.showWeekend || it.dayOfWeek.value < 6 || agenda[it].orEmpty().isNotEmpty() }
                val axis = weekAxis(if (lessonsVisible) shownDays.map { weekTileEntries(shown[it].orEmpty()) } else emptyList())
                val longest = shownDays.maxOfOrNull { d -> shown[d].orEmpty().maxOfOrNull { if (it.kind == AgendaKind.Lesson) subjectShort(courseAlias(it.title, model.desk.courseAliases)).length else 0 } ?: 0 } ?: 3
                val geometry = weekGeometry(gridWidth, axis)
                item(key = "week-slots", contentType = "week-slots") { WeekAxisHeader(axis, fitTextSp(geometry.tile, 5, 11f)) }
                items(shownDays, key = { "wday:$it" }, contentType = { "wday" }) { day ->
                    val unread = lessonsVisible && (coverage[day] ?: lessonWeekCoverage(model.snapshot, day, today)) == WeekCoverage.UNREAD
                    WeekDayCard(model, day, today, clock, shown[day].orEmpty(), axis, lessonsVisible, unread, fitTextSp(geometry.tile, longest.coerceIn(2, 4), 12.5f),
                        onOpen = { selected = it }, onDay = { model.day = it; model.planWeek = false })
                }
                val vacation = upcomingVacation(model.snapshot.vacations, days.first())
                if (vacation != null) item(key = "vacation", contentType = "vacation") {
                    val start = parseDisplayDate(vacation.start)!!
                    val end = parseDisplayDate(vacation.end)!!
                    var back = end.plusDays(1)
                    while (back.dayOfWeek.value >= 6) back = back.plusDays(1)
                    VacationBanner(t(R.string.plan_vacation_from, vacation.name, formatSchoolDate(start, "EEEE")),
                        t(R.string.plan_vacation_span, formatSchoolDate(start, "d MMM"), formatSchoolDate(end, "d MMM"), formatSchoolDate(back, "d MMM")))
                }
            } else {
                val day = model.day
                val entries = shown[day].orEmpty()
                val unread = lessonsVisible && (coverage[day] ?: lessonWeekCoverage(model.snapshot, day, today)) == WeekCoverage.UNREAD
                // No hero card here: the strip marks the chosen day, and the list starts right under the header.
                item(key = "day-top", contentType = "day-top") { Spacer(Modifier.height(10.dp)) }
                if (entries.isEmpty()) item(key = "empty:$day", contentType = "empty") {
                    if (unread) EmptyState(Icons.Outlined.EventBusy, t(R.string.timetable_not_loaded), t(R.string.timetable_not_loaded_body), if (!model.busy) t(R.string.refresh_school_data) else null, StateTone.Warning) { model.refreshSchool() }
                    else EmptyState(Icons.Outlined.EventAvailable, t(R.string.a_clear_day), if (source == "school" && model.snapshot.fetchedAt.isBlank()) t(R.string.connect_schulnetz_in_settings_to_see_your_lesson) else when (source) { "school" -> t(R.string.no_school_entries_for_date); "personal" -> t(R.string.no_personal_entries_for_date); "due" -> t(R.string.no_deadline_entries_for_date); else -> t(R.string.no_entries_for_date) })
                } else {
                    if (unread) item(key = "partial:$day") { StatusLine(t(R.string.timetable_not_loaded), StateTone.Warning, Modifier.padding(vertical = 8.dp)) }
                    // Homework shown inside its lesson is not listed a second time.
                    val attached = if (lessonsVisible) attachedTaskIds(lessonTasks) else emptySet()
                    val rows = dayItems(if (attached.isEmpty()) entries else entries.filter { it.task?.id !in attached }, day == today, clock, gaps = lessonsVisible)
                    // contentType: a scrolled-out lesson row is reused for the next lesson row, not rebuilt from a gap or a heading.
                    items(rows, key = { row -> when (row) { is DayItem.Entry -> row.entry.key; is DayItem.Gap -> row.key; is DayItem.Now -> row.key } },
                        contentType = { row -> when (row) { is DayItem.Entry -> "entry"; is DayItem.Gap -> "gap"; is DayItem.Now -> "now" } }) { row ->
                        when (row) {
                            is DayItem.Entry -> {
                                val end = clockMinutes(row.entry.end)
                                PlannerEntryRow(model, row.entry, today, focus?.takeIf { it.key == row.entry.key }, past = day == today && end != null && end <= clock,
                                    tasks = lessonTasks[row.entry.key].orEmpty(), onClick = { selected = row.entry }, onTask = { openTask = it })
                            }
                            is DayItem.Gap -> PlannerGap(row.minutes, row.lunch)
                            is DayItem.Now -> PlannerNow(row.clock)
                        }
                    }
                }
            }
            if (model.snapshot.readErrors.any { it.startsWith("Stundenplan:") }) item(key = "read-error") { Spacer(Modifier.height(16.dp)); InfoBanner(t(R.string.timetable_unavailable), t(R.string.the_last_school_refresh_could_not_read_the_timet), t(R.string.connection_details), tone = StateTone.Warning, onAction = { model.navigate(Page.Connections) }) }
        }
    }
    }
    if (picker) {
        val state = rememberDatePickerState(initialSelectedDateMillis = model.day.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
        DatePickerDialog(onDismissRequest = { picker = false }, confirmButton = { TextButton(onClick = { state.selectedDateMillis?.let { model.day = Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate() }; picker = false }) { Text(t(R.string.go_to_date)) } }, dismissButton = { TextButton(onClick = { picker = false }) { Text(t(R.string.cancel)) } }) { DatePicker(state) }
    }
    selected?.let { AgendaDetails(model, it) { selected = null } }
    openTask?.let { TaskForm(model, it) { openTask = null } }
}

/** The planner hint sentence for one hidden Agenda type (codes from hiddenTypeNotices). */
private fun hiddenTypeText(code: String): Int = when (code) {
    "0_stp" -> R.string.hidden_in_schulnetz_timetable
    "5_trm" -> R.string.hidden_in_schulnetz_events
    else -> R.string.hidden_in_schulnetz_exams
}

/** A 40 x 48 dp header arrow (previous or next day or week). */
@Composable
private fun PlannerArrow(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, onClick: () -> Unit) {
    IconButton(onClick = onClick, modifier = Modifier.size(width = 40.dp, height = 48.dp)) {
        Icon(icon, contentDescription = label, modifier = Modifier.size(22.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/**
 * The source filter of the schedule as an icon with a menu: Alle, Schule, Persönlich, Fristen (with the count of deadlines).
 * A dot on the icon shows that a filter other than "Alle" is on.
 */
@Composable
private fun PlannerSourceFilter(sources: List<Pair<String, String>>, source: String, deadlines: Int, onSource: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val scheme = MaterialTheme.colorScheme
    val current = sources.firstOrNull { it.first == source }?.second ?: sources.first().second
    val filtered = source != "all"
    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.size(48.dp).semantics { contentDescription = t(R.string.schedule_sources, current) }) {
            BadgedBox(badge = { if (filtered) Badge(containerColor = scheme.primary) }) {
                Icon(Icons.Outlined.FilterList, null, Modifier.size(22.dp), tint = if (filtered) scheme.primary else scheme.onSurfaceVariant)
            }
        }
        DropdownMenu(open, { open = false }) {
            sources.forEach { (id, label) ->
                DropdownMenuItem(text = { Text(label) }, leadingIcon = { if (source == id) Icon(Icons.Outlined.Check, null) else Spacer(Modifier.size(24.dp)) },
                    trailingIcon = if (id == "due" && deadlines > 0) ({ Text(deadlines.toString(), style = MaterialTheme.typography.labelLarge, color = scheme.onSurfaceVariant) }) else null,
                    onClick = { onSource(id); open = false })
            }
        }
    }
}

@Composable
internal fun GapRow(minutes: Int) {
    val line = LocalCompanionSemantics.current.hairline
    Row(Modifier.fillMaxWidth().heightIn(min = 36.dp), verticalAlignment = Alignment.CenterVertically) {
        Spacer(Modifier.width(52.dp + 12.dp))
        Box(Modifier.width(14.dp).fillMaxHeight().heightIn(min = 36.dp).drawBehind {
            drawLine(line, Offset(size.width / 2, 0f), Offset(size.width / 2, size.height), 2.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 6f)))
        })
        Text(t(R.string.free_period, t(R.string.minutes_short, minutes)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 12.dp))
    }
}

@Composable
fun AgendaRow(model: CompanionModel, entry: AgendaEntry, position: RailPosition = RailPosition.Single, now: Int? = null, showDay: Boolean = false, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val highlighted = entry.school?.let { lessonTargetId(it) in model.highlightIds } == true
    val cancelled = entry.school?.isCancelled() == true
    val start = clockMinutes(entry.start)
    val end = clockMinutes(entry.end)
    val running = now != null && start != null && end != null && now in start until end
    val accent = when {
        cancelled -> scheme.error
        entry.kind == AgendaKind.Exam -> s.warning
        entry.kind == AgendaKind.Task || entry.kind == AgendaKind.Event -> scheme.primary
        else -> entry.school?.let { paletteColor(it.displayColor(model.colors)) } ?: scheme.primary
    }
    val room = entryRoom(entry)
    val people = entryPeople(entry)
    val node = when {
        cancelled -> RailNode.Cancelled
        entry.kind == AgendaKind.Exam -> RailNode.Exam
        entry.kind == AgendaKind.Event -> RailNode.Event
        entry.kind == AgendaKind.Task -> RailNode.Task
        else -> RailNode.Lesson
    }
    val meta = when {
        entry.school != null -> listOf(room.takeIf { it.isNotBlank() }?.let { t(R.string.room_named, it) }, people.takeIf { it.isNotBlank() }).filterNotNull()
        entry.local != null -> listOf(entry.local.location).filter { it.isNotBlank() }
        else -> listOf(entry.detail).filter { it.isNotBlank() }
    }
    val tags = buildList {
        if (running) add(t(R.string.now_label) to scheme.primary)
        if (entry.school?.let { plannedFor(it, model.plannedAbsences) } != null) add(t(R.string.planned_absence_tag) to s.warning)
        if (cancelled) add(t(R.string.cancelled) to scheme.error)
        else if (entry.school?.isSubstitution() == true) add(t(R.string.substitution) to s.warning)
        else if (entry.school?.let { lessonMarkTag(it, s.warning) } != null) add(entry.school.let { lessonMarkTag(it, s.warning)!! })
        else if (entry.kind != AgendaKind.Lesson && (entry.kind != AgendaKind.Task || entry.start.isNotBlank())) add(entry.kind.uiLabel() to accent)
    }
    val dayLabel = if (!showDay) null else {
        val dated = entry.school == null || examHasDate(entry.school.start)
        if (!dated) "–" else formatSchoolDate(entry.day, if (entry.day.year == schoolToday().year) "d MMM" else "d.M.yy")
    }
    TimetableRailRow(
        start = entry.start.ifBlank { if (entry.kind == AgendaKind.Task) t(R.string.due) else t(R.string.all_day_short) },
        end = entry.end.takeIf { it.isNotBlank() && it != entry.start }.orEmpty(),
        startIsClock = entry.start.isNotBlank(),
        dayLabel = dayLabel,
        title = courseAlias(entry.title, model.desk.courseAliases),
        meta = meta.joinToString("  ·  "),
        accent = accent, node = node, position = position, running = running, highlighted = highlighted,
        compact = model.desk.planCompact, tags = tags, onClick = onClick, modifier = modifier,
    )
}

@Composable
fun TaskRow(task: HomeworkTask, today: LocalDate, onToggle: () -> Unit, colors: Map<String, String> = emptyMap(), onOpen: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val overdue = taskBucket(task, today) == "Overdue"
    val due = parseDisplayDate(task.dueDate.orEmpty())
    val inset = if (LocalInGroup.current) 4.dp else 0.dp
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).clickable(role = Role.Button, onClick = onOpen).padding(start = inset, end = if (LocalInGroup.current) 12.dp else 0.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        KitCheckbox(task.done, t(R.string.text, if (task.done) t(R.string.reopen) else t(R.string.complete_action), task.title), onToggle, error = overdue)
        Column(Modifier.weight(1f).padding(start = 6.dp, end = 8.dp)) {
            Text(task.title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, textDecoration = if (task.done) TextDecoration.LineThrough else TextDecoration.None, color = if (task.done) scheme.onSurfaceVariant else scheme.onSurface, maxLines = 3, overflow = TextOverflow.Ellipsis)
            val time = task.dueTime.orEmpty()
            if (task.subject.isNotBlank() || time.isNotBlank()) Row(Modifier.padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                if (task.subject.isNotBlank()) {
                    Box(Modifier.size(8.dp).background(paletteColor(subjectColor(task.subject, overrides = colors)), CircleShape))
                    Text(task.subject, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 6.dp, end = 8.dp).weight(1f, fill = false))
                }
                if (time.isNotBlank()) Text(time, style = TimeSmallStyle, color = scheme.onSurfaceVariant, maxLines = 1)
            }
            if (task.notes.isNotBlank()) Text(plainPreview(task.notes), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp))
        }
        // The due date as a badge: red when overdue, accent today and tomorrow, quiet later. A finished task needs none.
        if (!task.done) {
            if (due != null) UrgencyBadge(due, today) else Text(t(R.string.no_due_date), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 1)
        }
        if (task.priority == "high") Icon(Icons.Outlined.Flag, t(R.string.important), Modifier.padding(start = 6.dp).size(20.dp), tint = LocalCompanionSemantics.current.warning)
    }
}

@Composable
private fun TasksScreen(model: CompanionModel, tabs: @Composable () -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    // Back clears an active search before it leaves the screen.
    BackHandler(enabled = query.isNotEmpty()) { query = "" }
    var task by remember { mutableStateOf<HomeworkTask?>(null) }
    var schoolTask by remember { mutableStateOf<SchoolHomework?>(null) }
    val today = rememberNow().atZone(ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE).toLocalDate()
    Column(Modifier.fillMaxSize()) {
        PlannerTabRow(tabs)
        SearchField(query, { query = it }, t(R.string.find_an_assignment), Modifier.padding(horizontal = Space.page, vertical = 6.dp))
        ChoiceRow(listOf("open" to t(R.string.open), "done" to t(R.string.completed), "school" to t(R.string.from_school)), model.taskSource, { model.taskSource = it }, Modifier.padding(horizontal = Space.page))
        ScreenList(Modifier.weight(1f)) {
            if (model.taskSource == "school") {
                item(key = "school-hint") { StatusLine(t(R.string.add_school_assignment_to_your_tasks), StateTone.Neutral, Modifier.padding(vertical = 12.dp)) }
                val tasks = model.snapshot.homework.filter { "${it.title} ${it.courseName} ${it.description}".contains(query, true) }.let(::sortSchoolHomework)
                if (tasks.isEmpty()) item(key = "school-empty") { EmptyState(Icons.AutoMirrored.Outlined.Assignment, t(R.string.no_school_assignments), if (query.isNotBlank()) t(R.string.try_another_search) else t(R.string.assignments_appear_after_a_school_refresh_when_y)) }
                itemsIndexed(tasks, key = { _, it -> "school-task:${it.id}" }, contentType = { _, _ -> "school-task" }) { index, item ->
                    val imported = model.tasks.any { it.title == item.title && it.subject == item.courseName && it.dueDate == parseDisplayDate(item.dueDate)?.toString() }
                    GroupItem(index, tasks.size) {
                        SettingRow(null, item.title, listOf(item.courseName, dueLabel(item.dueDate)).filter { it.isNotBlank() }.joinToString("  ·  "),
                            trailing = if (imported) t(R.string.added_to_tasks) else "", trailingColor = LocalCompanionSemantics.current.success) { schoolTask = item }
                    }
                }
            } else {
                val tasks = sortHomeworkTasks(model.tasks).filter { it.done == (model.taskSource == "done") && "${it.title} ${it.subject} ${it.notes}".contains(query, true) }
                if (tasks.isEmpty()) item(key = "empty") { EmptyState(Icons.Outlined.CheckCircleOutline, if (query.isNotBlank()) t(R.string.nothing_matches_2) else if (model.taskSource == "done") t(R.string.a_fresh_start) else t(R.string.nothing_left_on_your_list), if (query.isNotBlank()) t(R.string.try_a_subject_or_a_shorter_search) else if (model.taskSource == "done") t(R.string.finished_tasks_will_be_kept_here) else t(R.string.add_homework_with_new_task_or_review_assignments)) }
                listOf("Overdue", "Today", "Upcoming", "No due date", "Completed").forEach { bucket ->
                    val group = tasks.filter { taskBucket(it, today) == bucket }
                    if (group.isNotEmpty()) {
                        item(key = "bucket:$bucket", contentType = "bucket") { SectionLabel(bucketLabel(bucket), count = group.size, tone = if (bucket == "Overdue") MaterialTheme.colorScheme.error else null) }
                        itemsIndexed(group, key = { _, it -> "task:${it.id}" }, contentType = { _, _ -> "task" }) { index, item -> GroupItem(index, group.size) { TaskRow(item, today, { model.toggleTask(item) }, colors = model.colors) { task = item } } }
                    }
                }
            }
        }
    }
    task?.let { TaskForm(model, it) { task = null } }
    schoolTask?.let { item ->
        KantiSheet(onDismiss = { schoolTask = null }) {
            SheetTitle(item.title) { schoolTask = null }
            Text(listOf(item.courseName, dueLabel(item.dueDate)).filter { it.isNotBlank() }.joinToString("  ·  "), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 14.dp))
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                if (item.description.isNotBlank()) Text(item.description, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(top = 10.dp))
            }
            val imported = model.tasks.any { it.title == item.title && it.subject == item.courseName && it.dueDate == parseDisplayDate(item.dueDate)?.toString() }
            PrimaryButton(if (imported) t(R.string.already_in_your_tasks) else t(R.string.add_to_my_tasks), { model.importHomework(item.title, item.courseName, item.dueDate, item.description); schoolTask = null },
                Modifier.fillMaxWidth().padding(top = 24.dp), enabled = !imported, icon = if (imported) Icons.Outlined.Check else Icons.Outlined.Add)
        }
    }
}

@Composable
private fun DetailLine(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String) {
    Row(Modifier.fillMaxWidth().padding(vertical = 7.dp), verticalAlignment = Alignment.Top) {
        Icon(icon, null, Modifier.padding(top = 2.dp).size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(text, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(start = 14.dp))
    }
}

@Composable
fun AgendaDetails(model: CompanionModel, entry: AgendaEntry, onDismiss: () -> Unit) {
    var edit by remember { mutableStateOf(false) }
    // The school the sheet was opened for, also if another one is chosen while it is open.
    val school = remember(entry) { model.listView }
    if (entry.task != null) { TaskForm(model, entry.task, onDismiss); return }
    if (edit && entry.local != null) { EventForm(model, entry.local, onDismiss); return }
    val scheme = MaterialTheme.colorScheme
    KantiSheet(onDismiss = onDismiss) {
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 6.dp)) {
                Tag(if (entry.school != null) (if (entry.school.school.isNotBlank()) "${entry.school.school} · ${entry.kind.uiLabel()}" else t(R.string.schulnetz_kind, entry.kind.uiLabel())) else t(R.string.app_name), if (entry.kind == AgendaKind.Exam) LocalCompanionSemantics.current.warning else scheme.primary)
                if (entry.school?.isCancelled() == true) Tag(t(R.string.cancelled), scheme.error)
                else if (entry.school?.isSubstitution() == true) Tag(t(R.string.substitution), LocalCompanionSemantics.current.warning)
                else entry.school?.let { lessonMarkTag(it, LocalCompanionSemantics.current.warning) }?.let { Tag(it.first, it.second) }
            }
            SheetTitle(courseAlias(entry.title, model.desk.courseAliases), onDismiss)
            val schoolStart = entry.school?.start.orEmpty()
            Text(if (entry.school != null && !examHasDate(schoolStart)) t(R.string.no_due_date) else dateLabel(entry.day), style = MaterialTheme.typography.bodyLarge, color = scheme.onSurfaceVariant)
            Text(entry.time, style = MaterialTheme.typography.displaySmall, modifier = Modifier.padding(top = 2.dp, bottom = 8.dp))
            val room = entryRoom(entry)
            if (room.isNotBlank()) DetailLine(if (entry.local != null) Icons.Outlined.Place else Icons.Outlined.MeetingRoom, if (entry.school != null) t(R.string.room_named, room) else room)
            val people = entryPeople(entry)
            if (people.isNotBlank()) DetailLine(Icons.Outlined.PersonOutline, people)
            entry.school?.substitute?.let(::cleanSchulnetzText)?.takeIf { it.isNotBlank() }?.let { DetailLine(Icons.Outlined.PersonOutline, t(R.string.substitute_named, it)) }
            val description = entry.school?.comment ?: entry.local?.notes.orEmpty()
            if (description.isNotBlank()) DetailLine(Icons.AutoMirrored.Outlined.Notes, description)
            if (entry.school?.isCancelled() == true) Box(Modifier.padding(top = 10.dp)) { InfoBanner(t(R.string.this_lesson_is_cancelled), "", tone = StateTone.Error) }
            if (entry.local != null) {
                PrimaryButton(t(R.string.edit_event), { edit = true }, Modifier.fillMaxWidth().padding(top = 20.dp), icon = Icons.Outlined.Edit)
                if (entry.local.notePath.isNotBlank()) SecondaryButton(t(R.string.open_linked_note), { onDismiss(); model.openNote(entry.local.notePath) }, Modifier.fillMaxWidth().padding(top = 10.dp))
            }
            if (entry.school != null && entry.kind == AgendaKind.Exam) {
                val imported = model.calendar.events.any { it.id == "schulnetz-${entry.school.id}" }
                PrimaryButton(if (imported) t(R.string.already_in_your_calendar) else t(R.string.add_to_my_calendar), { model.importExam(entry.school); onDismiss() },
                    Modifier.fillMaxWidth().padding(top = 20.dp), enabled = !imported, icon = if (imported) Icons.Outlined.Check else Icons.Outlined.EventAvailable)
            }
            if (entry.school?.isLesson() == true && entry.kind == AgendaKind.Lesson && entry.school.isCancelled().not() && !entry.day.isBefore(schoolToday())) {
                val marked = plannedFor(entry.school, model.plannedIn(school)) != null
                SectionLabel(t(R.string.planned_absence))
                Text(t(R.string.planned_absence_hint), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
                SecondaryButton(if (marked) t(R.string.planned_absence_remove) else t(R.string.planned_absence_mark), { model.togglePlannedAbsence(entry.school, school); onDismiss() },
                    Modifier.fillMaxWidth().padding(top = 12.dp), icon = Icons.Outlined.EventBusy)
            }
            if (entry.school?.isLesson() == true && entry.kind == AgendaKind.Lesson) {
                SectionLabel(t(R.string.personal_timetable))
                Text(t(R.string.hidden_lessons_can_be_restored_in_planning_setti), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
                Column(Modifier.fillMaxWidth().padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SecondaryButton(t(R.string.hide_this_lesson), { model.hideLesson(entry.school, false, school); onDismiss() }, Modifier.fillMaxWidth(), icon = Icons.Outlined.VisibilityOff)
                    SecondaryButton(t(R.string.hide_this_weekly_lesson), { model.hideLesson(entry.school, true, school); onDismiss() }, Modifier.fillMaxWidth(), icon = Icons.Outlined.EventRepeat)
                }
            }
        }
    }
}


/** Small tag for the school's changed, moved or extra-lesson mark; cancelled and substitute have their own tags. */
internal fun lessonMarkTag(event: AgendaEvent, color: Color): Pair<String, Color>? = when {
    event.isMovedLesson() -> t(R.string.lesson_moved) to color
    event.isAddedLesson() -> t(R.string.lesson_added) to color
    event.isChangedLesson() -> t(R.string.lesson_changed) to color
    else -> null
}
