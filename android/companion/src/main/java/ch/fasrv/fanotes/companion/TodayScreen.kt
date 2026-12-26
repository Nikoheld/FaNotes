@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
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
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ch.fasrv.fanotes.desk.*
import ch.fasrv.fanotes.schulnetz.*
import java.time.*
import java.time.temporal.IsoFields
import kotlinx.coroutines.delay


/** What leads Heute. Missing timetable data is never shown as a free day. */
enum class TodayLead { Next, Unread, Connect, Clear }

fun todayLead(next: AgendaEntry?, schoolKnown: Boolean, unreadAhead: Boolean): TodayLead = when {
    next != null -> TodayLead.Next
    unreadAhead -> TodayLead.Unread
    !schoolKnown -> TodayLead.Connect
    else -> TodayLead.Clear
}

/** School days from [from] up to [until] (exclusive) whose timetable week was not read. */
fun unreadSchoolDayBefore(snapshot: SchulnetzSnapshot, from: LocalDate, until: LocalDate, today: LocalDate): Boolean {
    if (snapshot.fetchedAt.isBlank() && snapshot.weekRead.isEmpty() && snapshot.events.isEmpty()) return false
    var day = from
    var guard = 0
    while (day < until && guard < 21) {
        if (day.dayOfWeek.value < 6 && lessonWeekCoverage(snapshot, day, today) == WeekCoverage.UNREAD) return true
        day = day.plusDays(1); guard++
    }
    return false
}

/** No usable timetable yet: weeks ahead unread, or connected but never fetched. Never a free day. */
fun timetableMissing(snapshot: SchulnetzSnapshot, linked: Boolean, today: LocalDate): Boolean =
    upcomingTimetableUnread(snapshot, today) || (linked && snapshot.fetchedAt.isBlank())

/** Gap between two sections of Heute. Sections carry no other top padding. */
private val TodayGap = Space.page

@Composable
private fun TodaySection(content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxWidth().padding(top = TodayGap), content = content)

/** Trailing sync state of the Heute header: "Updating…", "Updated 14:32" or the offline line. Nothing before school data exists. */
@Composable
fun TodaySyncStamp(model: CompanionModel, modifier: Modifier = Modifier) {
    val schoolKnown = model.snapshot.fetchedAt.isNotBlank() || model.link.linked
    if (!schoolKnown) return
    val stamp = updatedLabel(model.snapshot.fetchedAt)
    if (LocalOnline.current) SyncStamp(model.syncing, model.lastSyncOk, stamp, modifier)
    else StatusLine(t(R.string.offline_last_updated, stamp), StateTone.Offline, modifier)
}

@Composable
fun TodayScreen(model: CompanionModel) {
    val now = rememberNow()
    val nowMs = now.toEpochMilli()
    val commuteBoard = remember(model.commute, nowMs / 60_000) { model.commute.relevant(nowMs) }
    CommuteRefreshTimer(model, commuteBoard, nowMs)
    val absenceTally = remember(model.snapshot) { model.absencePoints() }
    val zone = ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE
    val today = now.atZone(zone).toLocalDate()
    val sync by model.graph.engine.state.collectAsStateWithLifecycle()
    val online = LocalOnline.current
    val context = LocalContext.current
    val cards = shownTodayCards(model.desk)
    val aliases = model.desk.courseAliases
    val agenda = remember(model.snapshot, model.calendar, model.tasks, model.hidden, today) {
        traceAgenda("today") {
            model.cachedAgenda((0L..14L).map { today.plusDays(it) }, zone).values.flatten()
        }
    }
    val next = if ("lessons" in cards) nextCommitment(agenda, now, zone) else null
    val schoolKnown = model.snapshot.fetchedAt.isNotBlank() || model.link.linked
    val unreadAhead = remember(model.snapshot, model.link.linked, today) { timetableMissing(model.snapshot, model.link.linked, today) }
    val lead = todayLead(next, schoolKnown, unreadAhead)
    val clockNow = now.atZone(zone).toLocalTime().let { "%02d:%02d".format(it.hour, it.minute) }
    // The lessons of the hero's day (with the exams that took a lesson's place), and the homework due in the hero lesson (shown in the hero, so not again in the list).
    val heroDay = next?.day
    val heroLessons = remember(agenda, heroDay) { weekTileEntries(agenda.filter { it.day == heroDay }) }
    val heroTasks = remember(next?.key, model.tasks, heroLessons, aliases) {
        next?.takeIf { it.kind == AgendaKind.Lesson }?.let { tasksForLesson(it, model.tasks, heroLessons, aliases) }.orEmpty()
    }
    val changes = remember(heroLessons) { dayChanges(heroLessons) }
    val upNextRows = remember(model.tasks, agenda, today, clockNow, next?.key, cards, heroTasks) {
        val inHero = heroTasks.map { it.id }.toSet()
        examsFirst(upNext(model.tasks.filter { it.id !in inHero }, upcomingExams(agenda, today, clockNow, next?.key), today, showTasks = "tasks" in cards, showExams = "exam" in cards))
    }
    var selected by remember { mutableStateOf<AgendaEntry?>(null) }
    var task by remember { mutableStateOf<HomeworkTask?>(null) }
    val recent = remember(model.tree) { flattenNotes(model.tree).sortedByDescending { it.modifiedAt }.take(TODAY_NOTES_LIMIT) }
    var allowed by remember { mutableStateOf(CompanionAlerts.notificationsAllowed(context)) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        allowed = CompanionAlerts.notificationsAllowed(context)
        if (granted) model.onNotificationsAllowed()
        model.dismissNotifyTip()
    }
    // While Heute is visible: ask again when the card is switched on, when the shown day changes (14:00, midnight) and every 10 minutes.
    val mensaDay = ch.fasrv.fanotes.schulnetz.mensaTargetDate(now.atZone(zone).toLocalDateTime())
    androidx.compose.runtime.LaunchedEffect(model.desk.showMensa, mensaDay, nowMs / MENSA_TICK_MS) { model.refreshMensa() }
    val syncCopy = rememberFaNotesSyncCopy(sync.status, model.notesAccount, model.syncOffline, online)
    val banner = todayBanner(TodayBannerState(
        needsReauth = model.link.needsReauth,
        syncNotice = syncCopy != null, syncError = syncCopy?.third == true,
        demo = model.demo,
        connect = model.schoolReady && lead == TodayLead.Next && !model.notesAccount && !model.link.linked && model.snapshot.fetchedAt.isBlank(),
        notifyTip = model.link.linked && !allowed && !model.notifyTipDismissed && Build.VERSION.SDK_INT >= 33,
    ))
    val commuteTile = remember(model.commute, commuteBoard) { compactCommute(model.commute, commuteBoard) }
    RefreshableScreenList(model.syncing, { model.pullRefresh() }) {
        // One item that is always first, so a banner that appears after the snapshot loads is shown above the card instead of being inserted off-screen.
        item(key = "top") {
            Column(Modifier.fillMaxWidth()) {
                when (banner) {
                    TodayBanner.Reconnect -> InfoBanner(t(R.string.reconnect_your_school), t(R.string.your_last_school_data_is_still_here), t(R.string.sign_in), tone = StateTone.Warning, onAction = { model.navigate(Page.Connections) })
                    TodayBanner.SyncError, TodayBanner.SyncOffline -> syncCopy?.let { InfoBanner(t(it.first), t(it.second), t(R.string.account_sync), error = it.third, tone = if (it.third) StateTone.Error else StateTone.Offline, onAction = { model.navigate(Page.Connections) }) }
                    TodayBanner.Demo -> InfoBanner(t(R.string.demo_active_title), t(R.string.demo_active_body), t(R.string.demo_end), tone = StateTone.Warning, onAction = { model.stopDemo() })
                    TodayBanner.Connect -> InfoBanner(t(R.string.your_school_day), t(R.string.connect_schulnetz_to_see_grades_the_timetable_ex), if (model.busy) null else t(R.string.connect_schulnetz), onAction = { model.requestVisibleLogin("today") })
                    TodayBanner.NotifyTip -> InfoBanner(t(R.string.notify_tip_title), t(R.string.notify_tip_body), t(R.string.allow_notifications), onAction = { permission.launch(Manifest.permission.POST_NOTIFICATIONS) })
                    null -> {}
                }
            }
        }
        val ready = model.schoolReady && !model.loading
        if ("lessons" in cards) item(key = "lead") {
            Column(Modifier.fillMaxWidth().padding(top = if (banner != null) Space.md else 0.dp)) {
                if (!ready) Surface(color = MaterialTheme.colorScheme.surface, shape = MaterialTheme.shapes.extraLarge, modifier = Modifier.fillMaxWidth()) {
                    Box(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) { SkeletonRows(2) }
                } else when (lead) {
                    TodayLead.Next -> {
                        val entry = next!!
                        val gapUnread = remember(model.snapshot, today, entry.day) { unreadSchoolDayBefore(model.snapshot, today, entry.day, today) }
                        val laterNote = remember(entry.key, model.tree) { LessonNotes.noteFor(entry, flattenNotes(model.tree)) }
                        Box {
                            NextHero(model, entry, now, zone, heroLessons, heroTasks, laterNote,
                                onLesson = { selected = it }, onOpen = { model.openPlanner() }, onTask = { task = it })
                            if (LocalCompanionSemantics.current.snow && model.snowfall && !LocalKantiMotion.current.reduced) Snowfall(Modifier.matchParentSize().clip(MaterialTheme.shapes.extraLarge))
                        }
                        if (gapUnread) StatusLine(t(R.string.unread_before_next), StateTone.Warning, Modifier.padding(top = Space.sm, start = Space.xs))
                    }
                    TodayLead.Unread -> LeadCard(Icons.Outlined.EventBusy, StateTone.Warning, t(R.string.timetable_not_loaded), if (online) t(R.string.timetable_not_loaded_body) else t(R.string.offline_waiting),
                        if (!model.busy) t(R.string.refresh_school_data) else null) { model.refreshSchool() }
                    TodayLead.Connect -> LeadCard(Icons.Outlined.School, StateTone.Accent, t(R.string.your_school_day), t(R.string.connect_schulnetz_to_see_grades_the_timetable_ex),
                        if (!model.busy) t(R.string.connect_schulnetz) else null) { model.requestVisibleLogin("today") }
                    TodayLead.Clear -> LeadCard(Icons.Outlined.WbSunny, StateTone.Neutral, t(R.string.room_to_breathe), t(R.string.no_upcoming_commitments_in_your_planner), null) {}
                }
            }
        }
        // Changes of the hero's day and today's absent teachers, in one strip right under the hero.
        val absences = model.snapshot.teacherAbsences?.takeIf { model.desk.showTeacherAbsences && it.day == today.toString() }
        val shownChanges = if (ready && lead == TodayLead.Next) changes else emptyList()
        if (shownChanges.isNotEmpty() || absences != null) item(key = "changes") {
            Column(Modifier.fillMaxWidth().padding(top = if ("lessons" in cards) 10.dp else 0.dp)) {
                ChangeStrip {
                    shownChanges.forEachIndexed { index, change ->
                        if (index > 0) FineDivider(0.dp)
                        LessonChangeRow(model, change, today) { selected = change.entry }
                    }
                    if (absences != null) {
                        if (shownChanges.isNotEmpty()) FineDivider(0.dp)
                        TeacherAbsenceRow(absences)
                    }
                }
            }
        }
        if ("tasks" in cards || "exam" in cards) {
            val showEmpty = "tasks" in cards && ready && upNextRows.isEmpty()
            if (upNextRows.isNotEmpty() || showEmpty || ("tasks" in cards && !ready)) item(key = "up-next") {
                TodaySection {
                    SectionLabel(t(R.string.tasks_and_exams), t(R.string.all), topPadding = 0.dp) { model.openPlanner(true) }
                    if (!ready) SkeletonRows(2)
                    else if (upNextRows.isEmpty()) Group {
                        Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Outlined.CheckCircleOutline, null, tint = LocalCompanionSemantics.current.success)
                            Text(t(R.string.you_re_all_caught_up), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                        }
                    } else Group {
                        upNextRows.forEachIndexed { index, row ->
                            if (index > 0) FineDivider(0.dp)
                            when (row) {
                                is UpNextItem.Task -> TodayTaskRow(row.task, row.day, today, model.colors, { model.toggleTask(row.task) }) { task = row.task }
                                is UpNextItem.Exam -> TodayExamRow(model, row.entry, today) { selected = row.entry }
                            }
                        }
                    }
                }
            }
        }
        val gradesShown = "grades" in cards && model.snapshot.grades.isNotEmpty()
        // Points of two schools do not add up to anything, and not every school counts them: the Noten page has them per school.
        val pointsShown = "pluspunkte" in cards && model.desk.showPluspunkte && model.snapshot.grades.isNotEmpty() && !model.showsAll && model.shownRule.countsPoints
        val updates = model.snapshot.messages.size + model.snapshot.startMessages.size
        val updatesShown = "events" in cards && updates > 0
        val absencesShown = "absences" in cards && absenceTally.quota != null && absenceTally.remaining != null
        val glance = glanceLayout(gradesShown, pointsShown, absencesShown, updatesShown)
        if (glance.tiles.isNotEmpty() || glance.updatesLink) item(key = "glance") {
            val courses = remember(model.snapshot.grades, model.gradeBook, model.unrevealedIds, model.settings.guessGrades) { activeCourses(courseSummaries(model.snapshot.grades, hiddenTargetIds = model.hiddenGradeIds(), book = model.gradeBook)) }
            Column(Modifier.fillMaxWidth().padding(top = Space.md)) { GlanceRow(model, glance, courses, absenceTally, updates) }
        }
        // Mensa and the commute share one row of two tiles. A commute that needs attention (a pinned trip, a cancelled
        // or missed connection, a changed lesson, old data, both directions) keeps its full card below instead.
        val zurichNow = now.atZone(ZoneId.of("Europe/Zurich")).toLocalDateTime()
        val mensaShown = if (!model.desk.showMensa) null else model.mensa?.let { feed -> ch.fasrv.fanotes.schulnetz.pickMensaDay(feed.days, zurichNow) }
        val commuteShown = "commute" in cards && !model.demo
        val compactCommute = if (commuteShown) commuteTile else null
        if (mensaShown != null || compactCommute != null) item(key = "tiles") {
            TodaySection {
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (mensaShown != null) MensaTile(mensaShown, zurichNow.toLocalDate(), Modifier.weight(1f).fillMaxHeight()) { model.navigate(Page.Mensa) }
                    if (compactCommute != null) CommuteTile(compactCommute.first, compactCommute.second, nowMs, Modifier.weight(1f).fillMaxHeight()) {
                        val (route, trip) = compactCommute
                        model.openCommuteTrip(route.id, trip)
                    }
                }
            }
        }
        if (commuteShown && compactCommute == null) item(key = "commute") {
            TodaySection {
                CommuteCard(model.commute, nowMs, showInvite = model.commute.loaded || !model.link.linked, onOpen = model::openCommuteDetail, onOpenTrip = model::openCommuteTrip,
                    onAdd = { model.editCommuteRoute(null) }, onRepick = { model.editCommuteRoute(it, openPicker = true) }, onRetry = { model.refreshCommute(force = true, withRoutes = true) })
            }
        }
        if (model.notesAccount) item(key = "notes") {
            TodaySection {
                SectionLabel(t(R.string.pick_up_a_note), t(R.string.library), topPadding = 0.dp) { model.select(Destination.Notes) }
                if (recent.isEmpty()) Text(t(R.string.your_notes_will_be_waiting_here_capture_an_idea), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(vertical = 12.dp))
                else SidewaysRow(recent.map { node -> SidewaysItem(node.path, kindIcon(node.kind), noteShownName(node), editAgoText(node.modifiedAt, nowMs)) { model.openNote(node.path) } })
            }
        }
    }
    selected?.let { AgendaDetails(model, it) { selected = null } }
    task?.let { TaskForm(model, it) { task = null } }
}

/** "At a glance": up to three numbers in one slim strip, and school updates as a text link when a fourth entry applies. */
@Composable
private fun GlanceRow(model: CompanionModel, layout: GlanceLayout, courses: List<CourseSummary>, tally: AbsenceTally, updates: Int) {
    val s = LocalCompanionSemantics.current
    val scheme = MaterialTheme.colorScheme
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        val cells = layout.tiles.map { tile ->
            when (tile) {
                GlanceTile.Grades -> StatCell(courses.size.toString(), t(R.string.tile_subjects),
                    t(R.string.glance_tile_desc, t(R.string.your_grades), tp(R.plurals.subjects_review, courses.size, courses.size))) { model.navigate(Page.Grades) }
                GlanceTile.Points -> {
                    val total = promotionTotals(courses)
                    StatCell(uiPlus(total.total), t(R.string.promotion_points_2), t(R.string.glance_tile_desc, t(R.string.promotion_points_2), uiPlus(total.total)),
                        if (total.total >= 0) s.success else scheme.error) { model.navigate(Page.Grades) }
                }
                GlanceTile.Absences -> StatCell(uiPoints(tally.remaining ?: 0.0), t(R.string.tile_absence_left),
                    t(R.string.glance_tile_desc, t(R.string.absence_points), absencePointsLeft(tally).orEmpty()),
                    if ((tally.remaining ?: 0.0) < 0) scheme.error else if (tally.estimated > 0) s.warning else null) { model.navigate(Page.Absences) }
                GlanceTile.Updates -> StatCell(updates.toString(), t(R.string.school_updates),
                    t(R.string.glance_tile_desc, t(R.string.school_updates), tp(R.plurals.messages_announcements, updates, updates))) { model.navigate(Page.Updates) }
            }
        }
        StatStrip(cells)
        if (layout.updatesLink) Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button) { model.navigate(Page.Updates) }.padding(horizontal = Space.xs),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
            Icon(Icons.Outlined.NotificationsNone, null, Modifier.size(18.dp), tint = scheme.primary)
            Text(tp(R.plurals.messages_announcements, updates, updates), style = MaterialTheme.typography.labelLarge, color = scheme.primary, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Icon(Icons.Outlined.ChevronRight, null, Modifier.size(18.dp), tint = scheme.primary)
        }
    }
}

/** "morgen", "Mittwoch" or "18. Dez." for a day after [today]; empty for today. */
private fun dayWord(day: LocalDate, today: LocalDate): String = when {
    day == today -> ""
    day == today.plusDays(1) -> t(R.string.urgency_tomorrow)
    day > today && day <= today.plusDays(6) -> formatSchoolDate(day, "EEEE")
    else -> formatSchoolDate(day, if (day.year == today.year) "d MMM" else "d MMM yy")
}

/** Mensa at a glance: the main dish and its price, then the vegetarian one and how many more there are. Opens the week. */
@Composable
private fun MensaTile(day: ch.fasrv.fanotes.schulnetz.MensaDay, today: LocalDate, modifier: Modifier, onOpen: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val label = if (day.date == today) t(R.string.mensa_title) else t(R.string.mensa_on_day, dayWord(day.date, today))
    val glance = if (day.closed) null else mensaGlance(day.menus)
    val price = glance?.main?.studentPrice?.let { mensaPrice(it) }
    val detail = listOfNotNull(glance?.main?.description?.takeIf { it.isNotBlank() }, price).joinToString(" · ")
    val more = when {
        glance == null || glance.more <= 0 -> null
        glance.more == 1 -> t(R.string.mensa_tile_one_more, mensaDishText(day.menus.last { it !== glance.main && it !== glance.vegi }))
        else -> tp(R.plurals.mensa_tile_more, glance.more, glance.more)
    }
    val foot = listOfNotNull(glance?.vegi?.let { t(R.string.mensa_tile_vegi, mensaDishText(it, glance.main)) }, more).joinToString("\n")
    val description = listOf(label, glance?.main?.name ?: day.note.ifBlank { t(R.string.mensa_closed) }, detail, foot.replace("\n", ", "), t(R.string.mensa_week_action)).filter { it.isNotBlank() }.joinToString(", ")
    CompactTile(Icons.Outlined.Restaurant, label, modifier, aside = t(R.string.mensa_week_action), description = description, onClick = onOpen) {
        if (glance == null) Text(day.note.ifBlank { t(R.string.mensa_closed) }, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
        else {
            Text(glance.main.name, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 8.dp))
            if (detail.isNotBlank()) Text(boldParts(detail, price.orEmpty()), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
            if (foot.isNotBlank()) TileFoot(androidx.compose.ui.text.AnnotatedString(foot), maxLines = Int.MAX_VALUE)
        }
    }
}

/** The commute board when it can be shown as a tile: one plain, usable, fresh connection of a one-way route. */
private fun compactCommute(ui: CommuteUi, board: ch.fasrv.fanotes.commute.RouteBoard?): Pair<ch.fasrv.fanotes.commute.Route, ch.fasrv.fanotes.commute.Trip>? {
    board ?: return null
    val route = ui.routes.firstOrNull { it.id == board.routeId } ?: return null
    if (route.schedule.mode == ch.fasrv.fanotes.commute.ScheduleMode.NEXT || board.stale) return null
    val focus = ch.fasrv.fanotes.commute.boardFocus(board)
    if (focus.kind != ch.fasrv.fanotes.commute.FocusKind.PLAIN) return null
    if (board.target.lessonChange != ch.fasrv.fanotes.commute.LessonChange.NONE) return null
    val trip = focus.main?.takeIf { !it.unusable } ?: return null
    return route to trip
}

/** Next connection at a glance: departure, delay, lines, platform and arrival. Full details are one tap away. */
@Composable
private fun CommuteTile(route: ch.fasrv.fanotes.commute.Route, trip: ch.fasrv.fanotes.commute.Trip, nowMs: Long, modifier: Modifier, onOpen: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val departure = ch.fasrv.fanotes.commute.isoClock(trip.departure.ifBlank { trip.plannedDeparture })
    val arrival = ch.fasrv.fanotes.commute.isoClock(trip.arrival.ifBlank { trip.plannedArrival })
    val delay = trip.depDelay ?: 0
    val minutes = ch.fasrv.fanotes.commute.minutesUntil(trip.departure.ifBlank { trip.plannedDeparture }, nowMs)
    val rides = trip.legs.filter { !it.walk }
    val last = rides.lastOrNull()
    val platform = last?.from?.platform.orEmpty()
    val lineWord = last?.line?.ifBlank { last.let { stopTypeLabel(it.type) } }.orEmpty()
    val foot = listOfNotNull(
        if (platform.isNotBlank() && lineWord.isNotBlank()) t(R.string.commute_tile_platform, lineWord, platform) else null,
        if (arrival.isNotBlank()) t(R.string.commute_arrival_at, arrival) else null,
    ).joinToString(" · ")
    val status = if (delay > 0) t(R.string.commute_delay_minutes, delay) else t(R.string.commute_on_time_short)
    val soon = minutes?.takeIf { it in 0..59 }?.let { commuteInText(it) }.orEmpty()
    val description = listOf(ch.fasrv.fanotes.commute.routeTitle(route), departure, status, rides.joinToString(", ") { it.line }, foot, soon).filter { it.isNotBlank() }.joinToString(", ")
    CompactTile(stopTypeIcon(rides.firstOrNull()?.type ?: route.from.type), ch.fasrv.fanotes.commute.routeTitle(route), modifier, aside = soon, description = description, onClick = onOpen) {
        Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(departure, style = TileNumberStyle, maxLines = 1, softWrap = false)
            Text(status, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = if (delay > 0) s.warning else s.success,
                maxLines = 1, modifier = Modifier.padding(bottom = 5.dp))
        }
        if (rides.isNotEmpty()) FlowRow(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(4.dp),
            itemVerticalAlignment = Alignment.CenterVertically) {
            rides.forEachIndexed { index, leg ->
                if (index > 0) Text("›", style = MaterialTheme.typography.labelMedium, color = scheme.outline)
                SmallLineChip(leg)
            }
        }
        if (foot.isNotBlank()) TileFoot(boldParts(foot, arrival))
    }
}

@Composable
private fun SmallLineChip(leg: ch.fasrv.fanotes.commute.Leg) {
    val scheme = MaterialTheme.colorScheme
    val (bg, fg) = lineChipColors(leg.bgColor, leg.fgColor, scheme.primaryContainer, scheme.primary)
    Row(Modifier.background(bg, RoundedCornerShape(6.dp)).padding(start = 4.dp, end = 6.dp, top = 1.dp, bottom = 1.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp)) {
        Icon(stopTypeIcon(leg.type), null, Modifier.size(13.dp), tint = fg)
        Text(leg.line.ifBlank { stopTypeLabel(leg.type) }, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold), color = fg, maxLines = 1)
    }
}

@Composable
private fun LeadCard(icon: androidx.compose.ui.graphics.vector.ImageVector, tone: StateTone, title: String, body: String, action: String?, onAction: () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surface, shape = MaterialTheme.shapes.extraLarge, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(20.dp)) {
            IconTile(icon, tone, 44.dp)
            Text(title, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.padding(top = 16.dp).semantics { heading() })
            Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
            if (action != null) PrimaryButton(action, onAction, Modifier.padding(top = 18.dp))
        }
    }
}

/** Hero title: a little larger than headlineSmall. */
private val HeroTitleStyle = KantiTypography.headlineSmall.copy(fontSize = 24.sp, lineHeight = 30.sp, letterSpacing = (-0.4).sp)

/** The one prominent block on Heute: the next commitment, its countdown, its homework and the day band. */
@Composable
private fun NextHero(model: CompanionModel, entry: AgendaEntry, now: Instant, zone: ZoneId, dayLessons: List<AgendaEntry>, tasks: List<HomeworkTask>,
                     note: ch.fasrv.fanotes.vault.VaultNode?, onLesson: (AgendaEntry) -> Unit, onOpen: () -> Unit, onTask: (HomeworkTask) -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val today = now.atZone(zone).toLocalDate()
    val clock = now.atZone(zone).toLocalTime().let { it.hour * 60 + it.minute }
    val start = clockMinutes(entry.start)
    val end = clockMinutes(entry.end)
    val running = entry.day == today && start != null && start <= clock && (end == null || clock < end)
    val tomorrow = entry.day == today.plusDays(1)
    val lesson = entry.kind == AgendaKind.Lesson
    val label = when {
        running -> t(R.string.now_label)
        entry.day == today -> if (lesson) t(R.string.hero_next_lesson) else t(R.string.up_next)
        tomorrow -> t(R.string.hero_tomorrow_first)
        else -> t(R.string.up_next)
    }
    val countdown = when {
        running && end != null -> t(R.string.ends_in_minutes, end - clock)
        entry.day == today && start != null && start > clock -> if (start - clock < 60) t(R.string.starts_in_minutes, start - clock) else t(R.string.starts_in_hours, (start - clock + 30) / 60)
        else -> ""
    }
    val room = entryRoom(entry)
    val people = entryPeople(entry)
    val cancelled = entry.school?.isCancelled() == true
    val aliases = model.desk.courseAliases
    val title = courseAlias(entry.title, aliases)
    HeroCard(onClick = onOpen) {
        // The lesson itself opens its details; the rest of the card opens the schedule.
        Column(Modifier.fillMaxWidth().clickable(role = Role.Button) { onLesson(entry) }) {
            HeroLabel(label, lead = when {
                entry.day == today -> HeroLead.Live
                tomorrow -> HeroLead.Glyph(Icons.Outlined.DarkMode)
                else -> HeroLead.Glyph(Icons.Outlined.Event)
            }) {
                if (countdown.isNotBlank()) KitChip(countdown, KitTone.Accent, ChipStyle.Filled)
                else if (entry.day != today) KitChip(if (tomorrow) formatSchoolDate(entry.day, "EEEE") else dayWord(entry.day, today), style = ChipStyle.Outline)
            }
            FlowRow(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.Bottom) {
                Text(entry.start.ifBlank { t(R.string.all_day) }, style = if (entry.start.isBlank()) MaterialTheme.typography.headlineMedium else HeroClockStyle,
                    color = scheme.onSurface, maxLines = 1, softWrap = false, modifier = Modifier.padding(end = 12.dp))
                if (room.isNotBlank()) HeroAside(t(R.string.hero_room), room, Modifier.padding(bottom = 4.dp).semantics { contentDescription = t(R.string.room_named, room) })
            }
            Text(title, style = HeroTitleStyle, maxLines = 2, overflow = TextOverflow.Ellipsis,
                textDecoration = if (cancelled) TextDecoration.LineThrough else TextDecoration.None, modifier = Modifier.padding(top = 6.dp))
            val meta = listOfNotNull(entry.end.takeIf { it.isNotBlank() && it != entry.start }?.let { t(R.string.until_time, it) }, people.takeIf { it.isNotBlank() },
                if (!lesson) entry.kind.uiLabel() else null, if (cancelled) t(R.string.cancelled) else null)
            if (meta.isNotEmpty()) Text(meta.joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 1.dp))
        }
        tasks.forEachIndexed { index, item ->
            PrepRow(item.title, listOf(item.subject, t(R.string.task_for_this_lesson)).filter { it.isNotBlank() }.joinToString(" · "),
                Modifier.padding(top = if (index == 0) 12.dp else 6.dp), done = item.done, onClick = { onTask(item) }) {
                KitCheckbox(item.done, t(R.string.text, if (item.done) t(R.string.reopen) else t(R.string.complete_action), item.title), { model.toggleTask(item) })
            }
        }
        // "Passt zur nächsten Lektion": hidden until a note can be matched to a lesson (LessonNotes.matcher).
        if (note != null) PrepRow(noteShownName(note), t(R.string.note_for_next_lesson), Modifier.padding(top = if (tasks.isEmpty()) 12.dp else 6.dp), onClick = { model.openNote(note.path) }) {
            Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) { Icon(kindIcon(note.kind), null, Modifier.size(20.dp), tint = scheme.primary) }
        }
        if (dayLessons.size >= 2) {
            val band = remember(dayLessons, entry.key, if (entry.day == today) clock else -1, aliases) {
                dayBandModel(dayLessons, if (entry.day == today) clock else -1, entry.key) { courseAlias(it.title, aliases) }
            }
            KitDayBand(band, Modifier.padding(top = 14.dp), onSegment = { index -> dayLessons.getOrNull(index)?.let(onLesson) })
            val left = when {
                entry.day == today && band.focusIndex >= 0 && lesson -> {
                    val position = (band.focusIndex + 1).toString()
                    boldParts(t(R.string.hero_lesson_of, band.focusIndex + 1, band.segments.size), position)
                }
                else -> {
                    val word = if (entry.day == today) t(R.string.today) else dayWord(entry.day, today).replaceFirstChar { it.titlecase() }
                    boldParts(tp(R.plurals.hero_day_lessons, band.held, word, band.held), band.held.toString())
                }
            }
            val right = if (band.end.isBlank()) androidx.compose.ui.text.AnnotatedString("") else boldParts(t(R.string.hero_school_ends, band.end), band.end)
            BandFooter(left, right)
        }
    }
}

/** One lesson change in the strip: "10:40 Physik · Vertretung durch S. Huber", "11:30 Französisch fällt aus · 45 Min. frei". */
@Composable
private fun LessonChangeRow(model: CompanionModel, change: DayChange, today: LocalDate, onOpen: () -> Unit) {
    val entry = change.entry
    val name = "${entry.start} ${courseAlias(entry.title, model.desk.courseAliases)}"
    val day = dayWord(entry.day, today)
    val substitute = entry.school?.substitute?.let(::cleanSchulnetzText).orEmpty()
    val (icon, tone, lead, detail) = when (change.change) {
        SegmentChange.Cancelled -> Quad(Icons.Outlined.Block, KitTone.Danger, t(R.string.change_cancelled, name),
            change.note.ifBlank { change.minutes?.let { t(R.string.change_free, it) }.orEmpty() })
        SegmentChange.Substitution -> Quad(Icons.Outlined.SwapHoriz, KitTone.Warning, name,
            listOf(if (substitute.isNotBlank()) t(R.string.change_substitute_by, substitute) else t(R.string.change_substitute),
                change.note.takeUnless { it.contains("vertret", true) || it.contains("substitut", true) }.orEmpty()).filter { it.isNotBlank() }.joinToString(", "))
        else -> Quad(Icons.Outlined.EventRepeat, KitTone.Warning, name,
            listOf(entry.school?.let { lessonMarkTag(it, Color.Unspecified)?.first }.orEmpty(), change.note).filter { it.isNotBlank() }.joinToString(", "))
    }
    val rest = listOf(day, detail).filter { it.isNotBlank() }.joinToString(", ")
    ChangeRow(icon, tone, lead, rest, description = listOf(lead, rest).filter { it.isNotBlank() }.joinToString(", "), onClick = onOpen)
}

private data class Quad(val icon: androidx.compose.ui.graphics.vector.ImageVector, val tone: KitTone, val lead: String, val detail: String)

/** Today's absent teachers as one row; a tap shows every name (a busy day can list dozens). */
@Composable
private fun TeacherAbsenceRow(absences: TeacherAbsenceDay) {
    val count = absences.absent.size + absences.excursion.size
    var expanded by rememberSaveable(absences.day) { mutableStateOf(false) }
    if (count == 0) {
        ChangeRow(Icons.Outlined.Groups, KitTone.Neutral, t(R.string.teachers_absent_none), "")
        return
    }
    val lead = tp(R.plurals.teachers_absent, count, count)
    val names = teacherAbsenceLine(absences) { t(R.string.teacher_absences_excursion_inline, it) }.replace("  ·  ", " · ")
    ChangeRow(Icons.Outlined.Groups, KitTone.Neutral, lead, names, chevron = true, expanded = expanded,
        description = "$lead: $names", onClick = { expanded = !expanded })
}

/** An exam in "Aufgaben und Prüfungen": diamond tile, subject, "Freitag, 08:35 · Raum 305", "in 3 Tagen". */
@Composable
private fun TodayExamRow(model: CompanionModel, entry: AgendaEntry, today: LocalDate, onOpen: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val dated = entry.school == null || examHasDate(entry.school.start)
    val whenText = if (!dated) t(R.string.exam_date_open) else listOf(
        if (entry.day > today && entry.day <= today.plusDays(6)) formatSchoolDate(entry.day, "EEEE") else if (entry.day == today) t(R.string.today) else formatSchoolDate(entry.day, "EEE d MMM"),
        entry.start,
    ).filter { it.isNotBlank() }.joinToString(", ")
    val room = entryRoom(entry)
    val subtitle = listOf(whenText, room.takeIf { it.isNotBlank() }?.let { t(R.string.room_named, it) }.orEmpty()).filter { it.isNotBlank() }.joinToString(" · ")
    val title = courseAlias(entry.title, model.desk.courseAliases)
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onOpen)
        .semantics(mergeDescendants = true) { role = Role.Button }
        .heightIn(min = 60.dp).padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Box(Modifier.size(36.dp).background(s.warningSoft, RoundedCornerShape(11.dp)).drawBehind {
            val r = 7.dp.toPx(); val c = Offset(size.width / 2, size.height / 2)
            val path = Path().apply { moveTo(c.x, c.y - r); lineTo(c.x + r, c.y); lineTo(c.x, c.y + r); lineTo(c.x - r, c.y); close() }
            drawPath(path, s.warning, style = Stroke(1.8.dp.toPx()))
        })
        Column(Modifier.weight(1f)) {
            // The Schulnetz title is often just the subject ("Chemie"), so the kind follows it, like "Chemie Prüfung".
            val kind = entry.kind.uiLabel()
            FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), itemVerticalAlignment = Alignment.Bottom) {
                Text(title, style = MaterialTheme.typography.titleSmall.copy(fontSize = 15.sp), maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (!title.contains(kind, ignoreCase = true)) Text(kind, style = MaterialTheme.typography.titleSmall.copy(fontSize = 15.sp), color = s.warning, maxLines = 1)
            }
            if (subtitle.isNotBlank()) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (dated) UrgencyBadge(entry.day, today, exam = true)
    }
}

/** A task in "Aufgaben und Prüfungen": checkbox, title, subject, due as a badge ("morgen", "1 Tag zu spät"). */
@Composable
private fun TodayTaskRow(task: HomeworkTask, due: LocalDate, today: LocalDate, colors: Map<String, String>, onToggle: () -> Unit, onOpen: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val overdue = due < today && !task.done
    val badge = urgencyText(due, today) + (task.dueTime?.takeIf { it.isNotBlank() }?.let { " $it" } ?: "")
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onOpen).heightIn(min = 60.dp).padding(start = 4.dp, end = 16.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        KitCheckbox(task.done, t(R.string.text, if (task.done) t(R.string.reopen) else t(R.string.complete_action), task.title), onToggle, error = overdue)
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) { contentDescription = t(R.string.a11y_task_due, task.title, task.subject, badge) }) {
            Text(task.title, style = MaterialTheme.typography.titleSmall.copy(fontSize = 15.sp), maxLines = 2, overflow = TextOverflow.Ellipsis,
                textDecoration = if (task.done) TextDecoration.LineThrough else null, color = if (task.done) scheme.onSurfaceVariant else scheme.onSurface)
            if (task.subject.isNotBlank()) Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(7.dp).background(paletteColor(subjectColor(task.subject, overrides = colors)), CircleShape))
                Text(task.subject, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 6.dp))
            }
        }
        if (task.priority == "high") Icon(Icons.Outlined.Flag, t(R.string.important), Modifier.size(18.dp), tint = LocalCompanionSemantics.current.warning)
        KitChip(badge, urgencyTone(urgencyOf(due, today), exam = false), ChipStyle.Soft)
    }
}

private fun noteShownName(node: ch.fasrv.fanotes.vault.VaultNode): String =
    if (node.kind.isNote) ch.fasrv.fanotes.vault.displayNoteTitle(node.name, t(R.string.untitled_note)) else node.name
