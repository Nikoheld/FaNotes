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
    val upNextRows = remember(model.tasks, agenda, today, clockNow, next?.key, cards) {
        upNext(model.tasks, upcomingExams(agenda, today, clockNow, next?.key), today, showTasks = "tasks" in cards, showExams = "exam" in cards)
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
                        val dayLessons = agenda.filter { it.day == entry.day && it.kind == AgendaKind.Lesson && it.start.isNotBlank() }
                        val gapUnread = remember(model.snapshot, today, entry.day) { unreadSchoolDayBefore(model.snapshot, today, entry.day, today) }
                        // Built off the main thread and kept in the model: scrolling this item back in or returning to Heute reuses it.
                        val minute = now.epochSecond / 60
                        val strip by androidx.compose.runtime.produceState(model.cachedLessonStrip(minute) ?: emptyList(), model.snapshot, model.hidden, minute) {
                            value = model.lessonStrip(now, zone)
                        }
                        Box {
                            NextHero(model, entry, now, zone, dayLessons, strip, onLesson = { selected = entry }, onOpen = { model.openPlanner() })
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
        if ("tasks" in cards || "exam" in cards) {
            val showEmpty = "tasks" in cards && ready && upNextRows.isEmpty()
            if (upNextRows.isNotEmpty() || showEmpty || ("tasks" in cards && !ready)) item(key = "up-next") {
                TodaySection {
                    SectionLabel(t(R.string.up_next), t(R.string.all), topPadding = 0.dp) { model.openPlanner(true) }
                    if (!ready) SkeletonRows(2)
                    else if (upNextRows.isEmpty()) Group {
                        Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Outlined.CheckCircleOutline, null, tint = LocalCompanionSemantics.current.success)
                            Text(t(R.string.you_re_all_caught_up), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                        }
                    } else Group {
                        upNextRows.forEachIndexed { index, row ->
                            if (index > 0) FineDivider()
                            when (row) {
                                is UpNextItem.Task -> TaskRow(row.task, today, { model.toggleTask(row.task) }, colors = model.colors) { task = row.task }
                                is UpNextItem.Exam -> AgendaRow(model, row.entry, RailPosition.Single, showDay = true, modifier = Modifier.padding(horizontal = Space.md)) { selected = row.entry }
                            }
                        }
                    }
                }
            }
        }
        val gradesShown = "grades" in cards && model.snapshot.grades.isNotEmpty()
        val pointsShown = "pluspunkte" in cards && model.desk.showPluspunkte && model.snapshot.grades.isNotEmpty()
        val updates = model.snapshot.messages.size + model.snapshot.startMessages.size
        val updatesShown = "events" in cards && updates > 0
        val absencesShown = "absences" in cards && absenceTally.quota != null && absenceTally.remaining != null
        val glance = glanceLayout(gradesShown, pointsShown, absencesShown, updatesShown)
        if (glance.tiles.isNotEmpty() || glance.updatesLink) item(key = "glance") {
            val courses = remember(model.snapshot.grades, model.gradeBook, model.unrevealedIds, model.settings.guessGrades) { activeCourses(courseSummaries(model.snapshot.grades, hiddenTargetIds = model.hiddenGradeIds(), book = model.gradeBook)) }
            TodaySection { GlanceRow(model, glance, courses, absenceTally, updates) }
        }
        if (model.desk.showTeacherAbsences) {
            val absences = model.snapshot.teacherAbsences
            if (absences != null && absences.day == java.time.LocalDate.now(ZoneId.of("Europe/Zurich")).toString()) item(key = "teacher-absences") {
                TodaySection { TeacherAbsenceCard(absences, java.time.LocalDate.now(ZoneId.of("Europe/Zurich"))) }
            }
        }
        if (model.desk.showMensa) {
            val zurichNow = now.atZone(ZoneId.of("Europe/Zurich")).toLocalDateTime()
            val mensaDay = model.mensa?.let { feed -> ch.fasrv.fanotes.schulnetz.pickMensaDay(feed.days, zurichNow) }
            if (mensaDay != null) item(key = "mensa") { TodaySection { MensaCard(mensaDay, zurichNow.toLocalDate()) { model.navigate(Page.Mensa) } } }
        }
        if ("commute" in cards && !model.demo) item(key = "commute") {
            TodaySection {
                CommuteCard(model.commute, nowMs, showInvite = model.commute.loaded || !model.link.linked, onOpen = model::openCommuteDetail, onOpenTrip = model::openCommuteTrip,
                    onAdd = { model.editCommuteRoute(null) }, onRepick = { model.editCommuteRoute(it, openPicker = true) })
            }
        }
        if (model.notesAccount) item(key = "notes") {
            TodaySection {
                SectionLabel(t(R.string.pick_up_a_note), t(R.string.library), topPadding = 0.dp) { model.select(Destination.Notes) }
                if (recent.isEmpty()) Text(t(R.string.your_notes_will_be_waiting_here_capture_an_idea), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(vertical = 12.dp))
                else Column { recent.forEachIndexed { index, node -> GroupItem(index, recent.size) { NoteRow(model, node) { model.openNote(node.path) } } } }
            }
        }
    }
    selected?.let { AgendaDetails(model, it) { selected = null } }
    task?.let { TaskForm(model, it) { task = null } }
}

/** "At a glance": up to three equal tiles in one row, and school updates as a text link when a fourth entry applies. */
@Composable
private fun GlanceRow(model: CompanionModel, layout: GlanceLayout, courses: List<CourseSummary>, tally: AbsenceTally, updates: Int) {
    val s = LocalCompanionSemantics.current
    val scheme = MaterialTheme.colorScheme
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
        if (layout.tiles.isNotEmpty()) Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
            layout.tiles.forEach { tile ->
                val m = Modifier.weight(1f).fillMaxHeight()
                when (tile) {
                    GlanceTile.Grades -> GlanceTileCard(Icons.Outlined.Insights, courses.size.toString(), t(R.string.tile_subjects), null,
                        t(R.string.glance_tile_desc, t(R.string.your_grades), tp(R.plurals.subjects_review, courses.size, courses.size)), m) { model.navigate(Page.Grades) }
                    GlanceTile.Points -> {
                        val total = remember(courses) { promotionTotals(courses) }
                        GlanceTileCard(Icons.Outlined.Balance, uiPlus(total.total), t(R.string.promotion_points_2), if (total.total >= 0) s.success else scheme.error,
                            t(R.string.glance_tile_desc, t(R.string.promotion_points_2), uiPlus(total.total)), m) { model.navigate(Page.Grades) }
                    }
                    GlanceTile.Absences -> GlanceTileCard(Icons.Outlined.EventBusy, uiPoints(tally.remaining ?: 0.0), t(R.string.tile_absence_left),
                        if ((tally.remaining ?: 0.0) < 0) scheme.error else if (tally.estimated > 0) s.warning else null,
                        t(R.string.glance_tile_desc, t(R.string.absence_points), absencePointsLeft(tally).orEmpty()), m) { model.navigate(Page.Absences) }
                    GlanceTile.Updates -> GlanceTileCard(Icons.Outlined.NotificationsNone, updates.toString(), t(R.string.school_updates), null,
                        t(R.string.glance_tile_desc, t(R.string.school_updates), tp(R.plurals.messages_announcements, updates, updates)), m) { model.navigate(Page.Updates) }
                }
            }
        }
        if (layout.updatesLink) Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button) { model.navigate(Page.Updates) }.padding(horizontal = Space.xs),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
            Icon(Icons.Outlined.NotificationsNone, null, Modifier.size(18.dp), tint = scheme.primary)
            Text(tp(R.plurals.messages_announcements, updates, updates), style = MaterialTheme.typography.labelLarge, color = scheme.primary, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Icon(Icons.Outlined.ChevronRight, null, Modifier.size(18.dp), tint = scheme.primary)
        }
    }
}

@Composable
private fun GlanceTileCard(icon: androidx.compose.ui.graphics.vector.ImageVector, value: String, label: String, valueColor: androidx.compose.ui.graphics.Color?, description: String, modifier: Modifier, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Surface(onClick = onClick, color = scheme.surface, shape = MaterialTheme.shapes.large, modifier = modifier.heightIn(min = 48.dp).semantics { contentDescription = description; role = Role.Button }) {
        Column(Modifier.padding(horizontal = Space.md, vertical = Space.md).clearAndSetSemantics {}, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
                Icon(icon, null, Modifier.size(20.dp), tint = scheme.onSurfaceVariant)
                Text(value, style = MaterialTheme.typography.headlineSmall, color = valueColor ?: scheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Text(label, style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Mensa card: every dish of the day in full (name wraps, price and description stay secondary). The whole card and the "Week" action open the week page. */
@Composable
private fun MensaCard(day: ch.fasrv.fanotes.schulnetz.MensaDay, today: LocalDate, onOpen: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Column(Modifier.fillMaxWidth()) {
        SectionLabel(t(R.string.mensa_title), t(R.string.mensa_week_action), topPadding = 0.dp, onAction = onOpen)
        Group {
            Column(Modifier.clickable(role = Role.Button, onClick = onOpen).padding(horizontal = Space.lg, vertical = Space.md), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
                if (day.date != today) Text(mensaDayTitle(day.date), style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
                if (day.closed || day.menus.isEmpty()) Text(day.note.ifBlank { t(R.string.mensa_closed) }, style = MaterialTheme.typography.bodyMedium)
                else {
                    day.menus.forEach { MensaDishRow(it) }
                }
            }
        }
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

/** The one prominent block on Heute: the next commitment, its countdown and the day band. */
@Composable
private fun NextHero(model: CompanionModel, entry: AgendaEntry, now: Instant, zone: ZoneId, dayLessons: List<AgendaEntry>, strip: List<WidgetRow>, onLesson: () -> Unit, onOpen: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val today = now.atZone(zone).toLocalDate()
    val clock = now.atZone(zone).toLocalTime().let { it.hour * 60 + it.minute }
    val start = clockMinutes(entry.start)
    val end = clockMinutes(entry.end)
    val running = entry.day == today && start != null && start <= clock && (end == null || clock < end)
    val label = when {
        running -> t(R.string.now_label)
        entry.day == today -> t(R.string.up_next)
        else -> dueLabel(entry.day.toString())
    }
    val countdown = when {
        running && end != null -> t(R.string.ends_in_minutes, end - clock)
        entry.day == today && start != null && start > clock -> if (start - clock < 60) t(R.string.starts_in_minutes, start - clock) else t(R.string.starts_in_hours, (start - clock + 30) / 60)
        else -> ""
    }
    val room = entryRoom(entry)
    val people = entryPeople(entry)
    val cancelled = entry.school?.isCancelled() == true
    Surface(onClick = onOpen, color = scheme.primaryContainer, shape = MaterialTheme.shapes.extraLarge,
        modifier = Modifier.fillMaxWidth().then(if (s.snow) Modifier.border(1.dp, scheme.primary.copy(alpha = 0.16f), MaterialTheme.shapes.extraLarge) else Modifier)) {
        Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 18.dp, bottom = 16.dp)) {
            // The lesson itself opens its details; the rest of the card opens the schedule.
            Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onLesson)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (running) Box(Modifier.size(8.dp).background(scheme.primary, CircleShape))
                Text(label, style = MaterialTheme.typography.labelLarge, color = scheme.primary, modifier = Modifier.padding(start = if (running) 8.dp else 0.dp).weight(1f))
                if (countdown.isNotBlank()) Text(countdown, style = MaterialTheme.typography.labelLarge, color = scheme.onSurface)
            }
            FlowRow(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.Bottom) {
                Text(entry.start.ifBlank { t(R.string.all_day) }, style = if (entry.start.isBlank()) MaterialTheme.typography.headlineMedium else MaterialTheme.typography.displayLarge,
                    color = scheme.onSurface, maxLines = 1, softWrap = false, modifier = Modifier.padding(end = 12.dp))
                if (room.isNotBlank()) RoomPill(room, Modifier.padding(bottom = 8.dp))
            }
            Text(courseAlias(entry.title, model.desk.courseAliases), style = MaterialTheme.typography.headlineSmall, maxLines = 2, overflow = TextOverflow.Ellipsis,
                textDecoration = if (cancelled) TextDecoration.LineThrough else TextDecoration.None, modifier = Modifier.padding(top = 2.dp))
            val meta = listOfNotNull(entry.end.takeIf { it.isNotBlank() && it != entry.start }?.let { t(R.string.until_time, it) }, people.takeIf { it.isNotBlank() }, if (entry.kind != AgendaKind.Lesson) entry.kind.uiLabel() else null)
            if (meta.isNotEmpty()) Text(meta.joinToString("  ·  "), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp))
            val heroMark = if (cancelled) null else entry.school?.let { lessonMarkTag(it, s.warning) }
            if (cancelled || entry.school?.isSubstitution() == true || heroMark != null) Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (cancelled) Tag(t(R.string.cancelled), scheme.error) else {
                    if (entry.school?.isSubstitution() == true) Tag(t(R.string.substitution), s.warning)
                    heroMark?.let { Tag(it.first, it.second) }
                }
            }
            }
            if (dayLessons.size >= 2) DayBand(dayLessons, if (entry.day == today) clock else -1, entry.key, Modifier.padding(top = Space.md))
            val rest = remember(strip, entry) { strip.filter { it.heading || it.event?.id != entry.school?.id } }
            if (rest.count { !it.heading } >= 1) LessonStrip(rest, today, Modifier.padding(top = Space.md))
        }
    }
}

/** The remaining lessons of today, then the next school day, as one compact sideways row inside the hero. */
@Composable
private fun LessonStrip(rows: List<WidgetRow>, today: LocalDate, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    LazyRow(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalAlignment = Alignment.CenterVertically) {
        itemsIndexed(rows, key = { index, row -> "strip:$index:${row.day}:${row.event?.id.orEmpty()}" }) { _, row ->
            if (row.heading) {
                val heading = if (row.day == today.plusDays(1)) t(R.string.tomorrow) else row.day.dayOfWeek.getDisplayName(java.time.format.TextStyle.FULL, java.util.Locale.getDefault())
                Text(heading, style = MaterialTheme.typography.labelLarge, color = scheme.primary, maxLines = 1, modifier = Modifier.padding(horizontal = Space.xs))
            } else {
                val accent = when { row.cancelled -> scheme.error; row.exam -> s.warning; else -> scheme.onSurfaceVariant }
                Surface(color = scheme.surface.copy(alpha = 0.55f), shape = MaterialTheme.shapes.medium) {
                    Row(Modifier.widthIn(max = 200.dp).padding(horizontal = Space.md, vertical = Space.sm), horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalAlignment = Alignment.CenterVertically) {
                        Text(row.clock.substringBefore('–').ifBlank { t(R.string.all_day) }, style = TimeStyle, color = accent, maxLines = 1)
                        Text(row.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            textDecoration = if (row.cancelled) TextDecoration.LineThrough else TextDecoration.None)
                    }
                }
            }
        }
    }
}

@Composable
fun RoomPill(room: String, modifier: Modifier = Modifier) {
    Row(modifier.border(1.dp, MaterialTheme.colorScheme.outline, CircleShape).padding(horizontal = 12.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.MeetingRoom, null, Modifier.size(15.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(room, style = TimeStyle, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, modifier = Modifier.padding(start = 6.dp).semantics { contentDescription = t(R.string.room_named, room) })
    }
}

/** The day as one measured line: one segment per lesson, past ones muted, the current or next one raised. */
@Composable
fun DayBand(lessons: List<AgendaEntry>, clock: Int, focusKey: String, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val sorted = lessons.sortedBy { it.start }
    val past = sorted.count { (clockMinutes(it.end) ?: clockMinutes(it.start) ?: 0) <= clock }
    val description = tp(R.plurals.day_band, sorted.size, sorted.size, past)
    Column(modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = description }) {
        Row(Modifier.fillMaxWidth().height(14.dp), horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) {
            sorted.forEach { lesson ->
                val end = clockMinutes(lesson.end) ?: clockMinutes(lesson.start) ?: 0
                val start = clockMinutes(lesson.start) ?: 0
                val done = end <= clock
                val focus = lesson.key == focusKey || (start <= clock && clock < end)
                val cancelled = lesson.school?.isCancelled() == true
                val color = when {
                    cancelled -> scheme.error.copy(alpha = 0.45f)
                    focus -> scheme.primary
                    done -> scheme.onSurface.copy(alpha = 0.22f)
                    else -> scheme.onSurface.copy(alpha = 0.09f)
                }
                Box(Modifier.weight(1f).height(if (focus) 14.dp else 8.dp).background(color, CircleShape))
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
            Text(sorted.first().start, style = TimeSmallStyle, color = scheme.onSurfaceVariant)
            Spacer(Modifier.weight(1f))
            Text(sorted.last().end.ifBlank { sorted.last().start }, style = TimeSmallStyle, color = scheme.onSurfaceVariant)
        }
    }
}

