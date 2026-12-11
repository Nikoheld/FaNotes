@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
package ch.fasrv.fanotes.companion

import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Assignment
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ch.fasrv.fanotes.schulnetz.*
import java.time.LocalDate

@Composable
fun SchoolScreen(model: CompanionModel) {
    val profile = model.snapshot.profile
    val online = LocalOnline.current
    val courses = remember(model.snapshot.grades, model.gradeBook, model.unrevealedIds, model.settings.guessGrades) { activeCourses(courseSummaries(model.snapshot.grades, hiddenTargetIds = model.hiddenGradeIds(), book = model.gradeBook)).size }
    val exams = remember(model.snapshot.exams, model.snapshot.events) { (model.snapshot.exams + model.snapshot.events.filter { it.isExamLike() }).distinctBy(::lessonTargetId).size }
    val openAbsences = model.snapshot.absences.count { it.isOpen() }
    val absencePoints = remember(model.snapshot) { model.absencePoints() }
    val updates = model.snapshot.messages.size + model.snapshot.startMessages.size
    val fetched = model.snapshot.fetchedAt.isNotBlank()
    RefreshableScreenList(model.syncing, { model.pullRefresh() }) {
        item(key = "identity") {
            Row(Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                val initials = listOfNotNull(profile?.firstName?.firstOrNull(), profile?.lastName?.firstOrNull()).joinToString("").uppercase()
                Box(Modifier.size(52.dp).background(MaterialTheme.colorScheme.primaryContainer, CircleShape), contentAlignment = Alignment.Center) {
                    if (initials.isNotBlank()) Text(initials, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.primary)
                    else Icon(Icons.Outlined.School, null, tint = MaterialTheme.colorScheme.primary)
                }
                Column(Modifier.padding(start = 14.dp).weight(1f)) {
                    Text(profile?.displayName?.ifBlank { t(R.string.your_school_in_one_place) } ?: t(R.string.your_school_in_one_place), style = MaterialTheme.typography.headlineSmall, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
                    if (!profile?.className.isNullOrBlank()) Text(profile!!.className, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            val stamp = updatedLabel(model.snapshot.fetchedAt)
            StatusLine(
                when {
                    model.link.needsReauth -> t(R.string.sign_in_again_to_refresh)
                    !online && fetched -> t(R.string.offline_last_updated, stamp)
                    model.link.linked -> t(R.string.connected_last_updated, stamp)
                    fetched -> t(R.string.cached_last_updated, stamp)
                    else -> t(R.string.not_connected)
                },
                when {
                    model.link.needsReauth -> StateTone.Warning
                    !online -> StateTone.Offline
                    model.link.linked -> StateTone.Accent
                    else -> StateTone.Neutral
                },
                Modifier.padding(top = 4.dp, bottom = 8.dp),
            )
        }
        if (!fetched || model.link.needsReauth) item(key = "connect") {
            Box(Modifier.padding(vertical = 8.dp)) {
                InfoBanner(if (model.link.needsReauth) t(R.string.sign_in_to_refresh_school_data) else t(R.string.connect_schulnetz), t(R.string.bring_your_timetable_and_school_records_into_kan), t(R.string.manage_connection),
                    tone = if (model.link.needsReauth) StateTone.Warning else StateTone.Accent, onAction = { model.navigate(Page.Connections) })
            }
        }
        item(key = "records-head") { SectionLabel(t(R.string.school_records)) }
        item(key = "records") {
            Group {
                SettingRow(Icons.Outlined.Insights, t(R.string.grades), t(R.string.marks_subject_averages_and_your_own_grades), if (fetched) courses.toString() else "") { model.navigate(Page.Grades) }
                FineDivider()
                SettingRow(Icons.AutoMirrored.Outlined.Assignment, t(R.string.exams), t(R.string.prepare_for_what_s_coming), if (fetched) exams.toString() else "") { model.navigate(Page.Exams) }
                FineDivider()
                SettingRow(Icons.Outlined.EventBusy, t(R.string.absences), t(R.string.status_excuse_deadlines), if (!fetched) "" else absencePointsLeft(absencePoints) ?: t(R.string.open_2, openAbsences),
                    tone = if (openAbsences > 0) StateTone.Warning else StateTone.Neutral, trailingColor = if (openAbsences > 0) LocalCompanionSemantics.current.warning else null) { model.navigate(Page.Absences) }
                FineDivider()
                SettingRow(Icons.Outlined.Forum, t(R.string.updates), t(R.string.messages_school_events_holidays), if (fetched) updates.toString() else "") { model.navigate(Page.Updates) }
                FineDivider()
                SettingRow(Icons.AutoMirrored.Outlined.ReceiptLong, t(R.string.school_account), t(R.string.read_your_available_account_statement)) { model.navigate(Page.Statement) }
                FineDivider()
                SettingRow(Icons.Outlined.BarChart, t(R.string.stats_title), t(R.string.stats_subtitle)) { model.navigate(Page.Stats) }
            }
        }
        item(key = "plan-head") { SectionLabel(t(R.string.plan_with_your_school)) }
        item(key = "plan") {
            Group {
                SettingRow(Icons.Outlined.DateRange, t(R.string.timetable), t(R.string.lessons_alongside_your_own_commitments)) { model.openPlanner() }
                FineDivider()
                SettingRow(Icons.Outlined.Checklist, t(R.string.school_assignments), t(R.string.copy_assignments_into_your_own_task_list), if (model.snapshot.homework.isNotEmpty()) "${model.snapshot.homework.size}" else "") { model.openPlanner(true); model.taskSource = "school" }
            }
        }
        item(key = "connection-head") { SectionLabel(t(R.string.connection)) }
        item(key = "connection") {
            Group {
                SettingRow(Icons.Outlined.Link, t(R.string.schulnetz_connection), if (model.link.needsReauth) t(R.string.sign_in_again_to_refresh) else if (model.link.linked || fetched) t(R.string.school_data_cached_on_this_device) else t(R.string.not_connected),
                    tone = if (model.link.needsReauth) StateTone.Warning else StateTone.Neutral) { model.navigate(Page.Connections) }
            }
        }
    }
}

private const val CHANGES_PAGE = 20

@Composable
fun SchoolRecordScreen(model: CompanionModel, page: Page) {
    val tally = remember(model.snapshot) { model.absencePoints() }
    val provisional = remember(model.snapshot, model.plannedAbsences) { model.provisionalPoints(LocalDate.now()) }
    var query by rememberSaveable(page) { mutableStateOf("") }
    // Back clears an active search before it leaves the screen.
    BackHandler(enabled = query.isNotEmpty()) { query = "" }
    var filter by rememberSaveable(page) { mutableStateOf("all") }
    var kind by rememberSaveable(page) { mutableStateOf("exam") }
    var tab by rememberSaveable(page) { mutableStateOf("news") }
    var visibleChanges by rememberSaveable(page) { mutableStateOf(CHANGES_PAGE) }
    var selected by remember { mutableStateOf<AgendaEntry?>(null) }
    val today = LocalDate.now()
    val online = LocalOnline.current
    val stored = remember(model.snapshot, model.changeTick, model.unrevealedIds, model.settings.guessGrades, page) {
        if (page == Page.Updates) historyForDisplay(model.graph.changeHistory(), model.settings.guessGrades, model.hiddenGradeIds(), model.snapshot) else emptyList()
    }
    val history = stored.filter { "${it.title} ${it.body}".contains(query, true) }
    RefreshableScreenList(model.syncing, { model.pullRefresh() }) {
        item(key = "head") {
            val stamp = updatedLabel(model.snapshot.fetchedAt)
            StatusLine(if (online) t(R.string.school_last_updated, stamp) else t(R.string.offline_last_updated, stamp), if (online) StateTone.Neutral else StateTone.Offline, Modifier.padding(bottom = 12.dp))
            if (page != Page.Statement) SearchField(query, { query = it }, t(R.string.search_page, page.uiTitle()))
        }
        when (page) {
            Page.Exams -> {
                item(key = "kind") { ChoiceRow(listOf("all" to t(R.string.all), "exam" to t(R.string.exams), "event" to t(R.string.appointments)), kind, { kind = it }, Modifier.padding(top = 6.dp)) }
                item(key = "filter") { ChoiceRow(listOf("all" to t(R.string.all), "upcoming" to t(R.string.upcoming)), filter, { filter = it }, Modifier.padding(vertical = 6.dp)) }
                val examPool = if (kind == "event") emptyList() else model.snapshot.exams + model.snapshot.events.filter { it.isExamLike() }
                // Appointments are the school's non-exam, non-lesson events (what Updates lists as school events).
                val eventPool = if (kind == "exam") emptyList() else model.snapshot.events.filter { !it.isLesson() && !it.isExamLike() }
                val events = (examPool + eventPool).distinctBy(::lessonTargetId).filter { "${it.label} ${preferredEventTitle(it)} ${it.comment}".contains(query, true) && (filter == "all" || examHasDate(it.start).not() || (parseDisplayDate(it.start) ?: today) >= today) }.sortedWith(compareBy<AgendaEvent> { if (lessonTargetId(it) in model.highlightIds) 0 else 1 }.thenBy { examAlleKey(it.start) })
                if (events.isEmpty() && query.isBlank() && model.busy && model.snapshot.fetchedAt.isBlank()) item(key = "loading") { SkeletonRows(3, t(R.string.loading_exams)) }
                else if (events.isEmpty()) item(key = "empty") { EmptyState(Icons.AutoMirrored.Outlined.Assignment, t(R.string.no_exams_to_show), t(R.string.available_exam_dates_appear_after_your_school_is)) }
                itemsIndexed(events, key = { _, it -> lessonTargetId(it) }) { index, event ->
                    val entry = AgendaEntry("exam:${lessonTargetId(event)}", preferredEventTitle(event), if (event in eventPool && event !in examPool) AgendaKind.Event else AgendaKind.Exam, parseDisplayDate(event.start) ?: today, eventClock(event), detail = cleanSchulnetzText(event.room), school = event)
                    AgendaRow(model, entry, railPosition(index, events.size), showDay = true) { selected = entry }
                }
                schoolError(model, "Prüfungen:")
            }
            Page.Absences -> {
                absencesItems(model, tally, provisional, query, filter, { filter = it }, today)
                schoolError(model, "Absenzen:")
            }
            Page.Updates -> {
                item(key = "tabs") { ChoiceRow(listOf("news" to t(R.string.messages), "changes" to t(R.string.changes)), tab, { tab = it }, Modifier.padding(vertical = 6.dp)) }
                if (tab == "changes") {
                    val shown = history.take(visibleChanges)
                    if (history.isEmpty()) item(key = "changes-empty") { EmptyState(Icons.Outlined.Forum, t(R.string.no_changes_yet), t(R.string.school_announcements_messages_and_dates_will_app)) }
                    itemsIndexed(shown, key = { index, it -> "change:$index:${it.id}" }) { index, change -> GroupItem(index, shown.size) { ChangeRow(change) } }
                    if (history.size > shown.size) item(key = "changes-more") {
                        TextButton(onClick = { visibleChanges += CHANGES_PAGE }, modifier = Modifier.padding(top = 8.dp)) { Text(t(R.string.show_more)) }
                    }
                } else {
                val messages = model.snapshot.messages.filter { "${it.title} ${it.body}".contains(query, true) }.sortedBy { if (messageTargetId(it) in model.highlightIds) 0 else 1 }
                val messageKeys = messages.uniqueKeys(::messageTargetId)
                if (messages.isNotEmpty()) item(key = "messages-head") { SectionLabel(t(R.string.messages), count = messages.size) }
                itemsIndexed(messages, key = { index, _ -> messageKeys[index] }) { index, message ->
                    val headline = messageHeadline(message.title, message.body)
                    val body = if (genericAppointmentTitle(message.title) && cleanSchulnetzText(message.body) == headline) "" else message.body
                    GroupItem(index, messages.size) { ExpandableRecord(shownText(headline).ifBlank { t(R.string.school_message) }, body, message.at, messageTargetId(message) in model.highlightIds) }
                }
                val announcements = model.snapshot.startMessages.filter { it.contains(query, true) }
                if (announcements.isNotEmpty()) item(key = "announcements-head") { SectionLabel(t(R.string.announcements), count = announcements.size) }
                itemsIndexed(announcements, key = { index, body -> "announcement:$index:${body.take(48)}" }) { index, body -> GroupItem(index, announcements.size) { ExpandableRecord(t(R.string.announcement_item), body) } }
                val events = model.snapshot.events.filter { !it.isLesson() && "${it.label} ${it.comment}".contains(query, true) }.sortedBy { it.start }
                val eventKeys = events.uniqueKeys { "update:${lessonTargetId(it)}" }
                if (events.isNotEmpty()) item(key = "events-head") { SectionLabel(t(R.string.school_events), count = events.size) }
                itemsIndexed(events, key = { index, _ -> eventKeys[index] }) { index, event ->
                    val entry = AgendaEntry("school:${lessonTargetId(event)}", preferredEventTitle(event), if (event.isExamLike()) AgendaKind.Exam else AgendaKind.Event, parseDisplayDate(event.start) ?: today, eventClock(event), detail = dueLabel(event.start), school = event)
                    AgendaRow(model, entry, railPosition(index, events.size), showDay = true) { selected = entry }
                }
                val vacations = model.snapshot.vacations.filter { it.name.contains(query, true) }
                val vacationKeys = vacations.uniqueKeys { "vacation:${it.id}" }
                if (vacations.isNotEmpty()) item(key = "vacations-head") { SectionLabel(t(R.string.holidays), count = vacations.size) }
                itemsIndexed(vacations, key = { index, _ -> vacationKeys[index] }) { index, vacation -> GroupItem(index, vacations.size) { ExpandableRecord(vacation.name, "${vacation.start} – ${vacation.end}") } }
                if (messages.isEmpty() && announcements.isEmpty() && events.isEmpty() && vacations.isEmpty()) item(key = "empty") {
                    if (query.isBlank() && model.busy && model.snapshot.fetchedAt.isBlank()) SkeletonRows(3, t(R.string.loading_updates))
                    else EmptyState(Icons.Outlined.Forum, t(R.string.all_quiet_here), t(R.string.school_announcements_messages_and_dates_will_app))
                }
                }
            }
            Page.Statement -> {
                if (model.snapshot.konto.isEmpty()) item(key = "empty") {
                    if (model.busy && model.snapshot.fetchedAt.isBlank()) SkeletonRows(3, t(R.string.loading_statement))
                    else EmptyState(Icons.AutoMirrored.Outlined.ReceiptLong, t(R.string.no_statement_available), t(R.string.some_schools_do_not_provide_an_account_statement))
                }
                itemsIndexed(model.snapshot.konto, key = { index, line -> "konto:$index:${line.date}:${line.label}:${line.amount}" }) { index, line ->
                    GroupItem(index, model.snapshot.konto.size) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(line.label, style = MaterialTheme.typography.bodyLarge, maxLines = 3, overflow = TextOverflow.Ellipsis)
                                Text(line.date, style = TimeSmallStyle, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            Column(horizontalAlignment = Alignment.End) {
                                Text(line.amount, style = TimeStyle, maxLines = 1)
                                if (line.balance.isNotBlank()) Text(t(R.string.balance, line.balance), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
                kontoFooter(model.snapshot.konto, model.snapshot.kontoSaldo)?.let { footer ->
                    item(key = "konto-footer") {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 16.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text(t(if (footer.kind == KontoFooterKind.Calculated) R.string.account_balance_calculated else R.string.account_balance), style = MaterialTheme.typography.titleSmall)
                            Text(footer.amount, style = TimeStyle, maxLines = 1)
                        }
                    }
                }
            }
            else -> Unit
        }
    }
    selected?.let { AgendaDetails(model, it) { selected = null } }
}

internal fun androidx.compose.foundation.lazy.LazyListScope.schoolError(model: CompanionModel, prefix: String) {
    model.snapshot.readErrors.firstOrNull { it.startsWith(prefix) }?.let { error -> item(key = "error:$prefix") { Spacer(Modifier.height(16.dp)); InfoBanner(t(R.string.school_data_needs_attention), shownText(error), t(R.string.connection_details), true, onAction = { model.navigate(Page.Connections) }) } }
}

@Composable
private fun ExpandableRecord(title: String, body: String, date: String = "", highlighted: Boolean = false) {
    var expanded by rememberSaveable(title, body) { mutableStateOf(highlighted) }
    val motion = LocalKantiMotion.current
    Column(Modifier.fillMaxWidth().background(if (highlighted) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
        .clickable(role = Role.Button, enabled = body.isNotBlank()) { expanded = !expanded }
        .semantics { if (body.isNotBlank()) stateDescription = if (expanded) t(R.string.expanded) else t(R.string.collapsed) }
        .animateContentSize(motion.spec(motion.medium))
        .padding(horizontal = 16.dp, vertical = 14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f), maxLines = 3, overflow = TextOverflow.Ellipsis)
            if (body.isNotBlank()) Icon(if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, if (expanded) t(R.string.collapse) else t(R.string.expand), Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (date.isNotBlank()) Text(date.take(16).replace('T', ' '), style = TimeSmallStyle, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 2.dp))
        if (body.isNotBlank()) {
            if (expanded) SelectionContainer { Text(body, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(top = 8.dp)) }
            else Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp))
        }
    }
}

/** "27 of 30 left" when Schulnetz shows a quota; the estimate for open reports is already subtracted. */
@Composable
fun absencePointsLeft(tally: AbsenceTally): String? {
    val quota = tally.quota ?: return null
    val remaining = tally.remaining ?: return null
    return t(R.string.absence_points_left, uiPoints(remaining), uiPoints(quota))
}

@Composable
internal fun estimateRuleText(estimate: AbsenceEstimate): String = when (estimate.rule) {
    "exam" -> if (estimate.points < 10) t(R.string.absence_rule_exam_capped) else t(R.string.absence_rule_exam)
    "instrument" -> t(R.string.absence_rule_instrument)
    "special" -> if (estimate.points >= 9) t(R.string.absence_rule_special_full) else t(R.string.absence_rule_special_half)
    "fallback" -> t(R.string.absence_rule_fallback, estimate.lessons, estimate.points)
    "booked" -> t(R.string.absence_rule_booked)
    else -> if (estimate.lessons == 1) t(R.string.absence_rule_lesson, estimate.points) else t(R.string.absence_rule_lessons, estimate.lessons, estimate.points)
}
