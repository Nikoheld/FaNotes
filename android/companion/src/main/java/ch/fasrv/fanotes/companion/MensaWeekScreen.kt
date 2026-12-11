package ch.fasrv.fanotes.companion

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Restaurant
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.WbSunny
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.sp
import ch.fasrv.fanotes.schulnetz.SchoolVacation
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ch.fasrv.fanotes.schulnetz.MensaDay
import ch.fasrv.fanotes.schulnetz.MensaFeed
import ch.fasrv.fanotes.schulnetz.MensaMenu
import ch.fasrv.fanotes.schulnetz.MensaWeekSlot
import ch.fasrv.fanotes.schulnetz.mensaPreselectedDate
import ch.fasrv.fanotes.schulnetz.mensaPrice
import ch.fasrv.fanotes.schulnetz.mensaWeekSlots
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** "Monday, 16. November": the heading of a Mensa day. */
fun mensaDayTitle(date: LocalDate): String = date.format(DateTimeFormatter.ofPattern("EEEE, d. MMMM", Locale.getDefault()))

/** One dish: optional label chip, name, short description and the student price. Shared by the Today card and the week page. */
@Composable
fun MensaDishRow(menu: MensaMenu) {
    val scheme = MaterialTheme.colorScheme
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.Top) {
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                if (menu.label.isNotBlank()) Surface(color = scheme.secondaryContainer, shape = MaterialTheme.shapes.small) {
                    Text(menu.label, style = MaterialTheme.typography.labelSmall, color = scheme.onSecondaryContainer, modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp))
                }
                Text(menu.name, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f, fill = false))
            }
            if (menu.description.isNotBlank()) Text(menu.description, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp))
        }
        menu.studentPrice?.let { Text(t(R.string.mensa_student_price, mensaPrice(it)), style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant) }
    }
}

/** The whole-week Mensa page. */
@Composable
fun MensaWeekScreen(model: CompanionModel) {
    val zone = remember { ZoneId.of("Europe/Zurich") }
    val instant = rememberNow()
    val now = remember(instant) { instant.atZone(zone).toLocalDateTime() }
    PageLoadEffect { model.refreshMensa() }
    // Ticking page: the shown day switches at 14:00 and midnight, and a due refresh is asked every 10 minutes.
    LaunchedEffect(ch.fasrv.fanotes.schulnetz.mensaTargetDate(now), instant.toEpochMilli() / MENSA_TICK_MS) { model.refreshMensa() }
    val breakFor = remember(model.snapshot, model.calendar, model.tasks, model.hidden) { { day: LocalDate -> lunchBreakOf(model.cachedAgenda(listOf(day), zone)[day].orEmpty()) } }
    MensaWeekContent(model.mensa, now, LocalOnline.current, model.mensaRefreshing, { model.refreshMensa(force = true) }, breakFor, model.snapshot.vacations)
}

/** "08:00" for today, "15 Dez. · 08:00" for an older stamp. */
private fun mensaStamp(raw: String, today: LocalDate): String {
    val at = ch.fasrv.fanotes.schulnetz.parseSchulnetzInstant(raw, ZoneId.systemDefault())?.atZone(ZoneId.systemDefault()) ?: return updatedLabel(raw)
    return if (at.toLocalDate() == today) formatSchoolStamp(at, "HH:mm") else updatedLabel(raw)
}

/**
 * Stateless-ish body of the page (keeps only the selected day), so screenshots and tests can drive it with fixed data.
 * [breakFor] gives the student's lunch break of a day; [vacations] explain a week without Mensa.
 */
@Composable
fun MensaWeekContent(
    feed: MensaFeed?, now: LocalDateTime, online: Boolean, refreshing: Boolean, onRefresh: () -> Unit,
    breakFor: (LocalDate) -> LunchBreak? = { null }, vacations: List<SchoolVacation> = emptyList(),
) {
    val today = now.toLocalDate()
    val slots = remember(feed, today) { feed?.let { mensaWeekSlots(it.days, today) }.orEmpty() }
    val preselected = remember(slots, now) { mensaPreselectedDate(slots, now) }
    var chosen by rememberSaveable { mutableStateOf<String?>(null) }
    val selected = slots.firstOrNull { it.date.toString() == chosen }?.date ?: preselected
    val selectedIndex = slots.indexOfFirst { it.date == selected }
    val move: (Int) -> Unit = { step -> slots.getOrNull(selectedIndex + step)?.let { chosen = it.date.toString() } }
    val empty = feed == null || slots.all { it.day == null }
    val lunch = remember(selected, breakFor) { selected?.let(breakFor) }
    val vacation = remember(vacations, slots, today) { if (slots.any { it.nextWeek && it.day != null }) null else vacationNextWeek(vacations, today) }
    RefreshableScreenList(refreshing, onRefresh) {
        if (feed != null && feed.fetchedAt.isNotBlank()) item(key = "stamp") {
            if (online) Text(t(R.string.mensa_header, mensaStamp(feed.fetchedAt, today)), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp, bottom = 12.dp))
            else StatusLine(t(R.string.offline_last_updated, updatedLabel(feed.fetchedAt)), StateTone.Offline, Modifier.padding(bottom = 8.dp))
        }
        if (feed?.stale == true) item(key = "stale") {
            StatusLine(t(R.string.mensa_stale_note), StateTone.Warning, Modifier.padding(bottom = 8.dp))
        }
        if (empty) {
            item(key = "empty") {
                EmptyState(Icons.Outlined.Restaurant, t(R.string.mensa_empty_title), if (online) t(R.string.mensa_empty_body) else t(R.string.mensa_offline_body), tone = if (online) StateTone.Neutral else StateTone.Offline)
            }
        } else {
            item(key = "chips") { MensaDayPicker(slots, today, selected) { chosen = it.toString() } }
            item(key = "day") {
                val slot = slots.getOrNull(selectedIndex)
                val threshold = with(LocalDensity.current) { 64.dp.toPx() }
                Column(
                    Modifier.fillMaxWidth().heightIn(min = 320.dp).padding(top = 14.dp)
                        .pointerInput(selectedIndex, slots) {
                            var total = 0f
                            detectHorizontalDragGestures(onDragStart = { total = 0f }, onDragEnd = { if (total > threshold) move(-1) else if (total < -threshold) move(1) }, onDragCancel = { total = 0f }) { _, amount -> total += amount }
                        },
                ) {
                    if (slot != null) MensaDayCard(slot, today, lunch)
                    val rest = slots.drop(selectedIndex + 1).filter { it.nextWeek == slot?.nextWeek && it.day?.closed == false }
                    if (slot != null && rest.isNotEmpty()) MensaRestOfWeek(rest, today) { chosen = it.toString() }
                    vacation?.let { MensaVacationNote(it) }
                }
            }
        }
    }
}

@Composable
private fun labelTone(label: String): KitTone = if (label.contains("vegi", true) || label.contains("vegan", true) || label.contains("veget", true)) KitTone.Success else KitTone.Warning

/** The selected day as a hero card: the main dish with its price, the other dishes as white rows and the lunch break. */
@Composable
private fun MensaDayCard(slot: MensaWeekSlot, today: LocalDate, lunch: LunchBreak?) {
    val scheme = MaterialTheme.colorScheme
    val day: MensaDay? = slot.day
    val title = when (slot.date) {
        today -> t(R.string.mensa_today_title, mensaDayTitle(slot.date))
        today.plusDays(1) -> t(R.string.mensa_tomorrow_title, mensaDayTitle(slot.date))
        else -> mensaDayTitle(slot.date)
    }
    HeroCard {
        val glance = if (day != null && !day.closed) mensaGlance(day.menus) else null
        HeroHead(title, glance?.main?.label?.takeIf { it.isNotBlank() }?.let { label -> ({ KitChip(label, labelTone(label), ChipStyle.Soft) }) })
        when {
            day == null -> Text(t(R.string.mensa_no_menu_day), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp, bottom = 4.dp))
            day.closed || glance == null -> Text(day.note.ifBlank { t(R.string.mensa_closed) }, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(top = 6.dp, bottom = 4.dp))
            else -> {
                val main = glance.main
                val price: @Composable () -> Unit = { main.studentPrice?.let { Text(mensaPrice(it), style = HeroAsideStyle, color = scheme.primary, maxLines = 1, softWrap = false) } }
                val dish: @Composable ColumnScope.() -> Unit = {
                    Text(main.name, style = MaterialTheme.typography.headlineMedium, maxLines = 3, overflow = TextOverflow.Ellipsis)
                    if (main.description.isNotBlank()) Text(main.description, style = MaterialTheme.typography.bodyLarge, color = scheme.onSurfaceVariant, maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp))
                }
                if (isLargeText()) Column(Modifier.fillMaxWidth().padding(top = 6.dp)) { dish(); price() }
                else Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(12.dp)) { Column(Modifier.weight(1f), content = dish); price() }
                day.menus.filter { it !== main }.forEach { menu -> MensaOtherDish(menu, Modifier.padding(top = 8.dp)) }
            }
        }
        lunch?.let {
            Row(Modifier.fillMaxWidth().padding(top = 14.dp).semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Icon(Icons.Outlined.Schedule, null, Modifier.padding(top = 1.dp).size(20.dp), tint = scheme.primary)
                Text(boldParts(t(R.string.mensa_lunch_break, it.range, it.minutes), it.range), style = MaterialTheme.typography.bodyLarge, color = scheme.onSurfaceVariant)
            }
        }
    }
}

/** A white row inside the hero: label chip, dish name, description, price. */
@Composable
private fun MensaOtherDish(menu: MensaMenu, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    Row(modifier.fillMaxWidth().clip(MaterialTheme.shapes.medium).background(scheme.surface).heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 8.dp).semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (menu.label.isNotBlank()) KitChip(menu.label, labelTone(menu.label).takeIf { it == KitTone.Success } ?: KitTone.Neutral, ChipStyle.Soft)
                Text(menu.name, style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            }
            if (menu.description.isNotBlank()) Text(menu.description, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        menu.studentPrice?.let { Text(mensaPrice(it), style = TimeStyle.copy(fontSize = 20.sp), maxLines = 1, softWrap = false) }
    }
}

/** "Rest der Woche": one row per later day with its main dish, the vegetarian one and the price; a tap opens that day. */
@Composable
private fun MensaRestOfWeek(rest: List<MensaWeekSlot>, today: LocalDate, onSelect: (LocalDate) -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Text(t(R.string.mensa_rest_of_week), style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(top = 26.dp, bottom = 8.dp).semantics { heading() })
    Column {
        rest.forEachIndexed { index, slot ->
            val menus = slot.day?.menus.orEmpty()
            val glance = mensaGlance(menus) ?: return@forEachIndexed
            val others = menus.filter { it !== glance.main && it !== glance.vegi }
            GroupItem(index, rest.size) {
                Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { onSelect(slot.date) }.semantics(mergeDescendants = true) {}.heightIn(min = 64.dp).padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    DateTile(slot.date.dayOfMonth.toString(), formatSchoolDate(slot.date, "EEE").trimEnd('.'), size = 46.dp)
                    Column(Modifier.weight(1f)) {
                        Text(glance.main.name, style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 3, overflow = TextOverflow.Ellipsis)
                        if (isLargeText()) glance.main.studentPrice?.let { Text(mensaPrice(it), style = TimeStyle.copy(fontSize = 18.sp), maxLines = 1) }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            val more = if (others.size == 1) t(R.string.mensa_tile_one_more, others[0].name) else if (others.size > 1) tp(R.plurals.mensa_tile_more, others.size, others.size) else ""
                            glance.vegi?.let { vegi -> if (vegi.label.isNotBlank()) KitChip(vegi.label, KitTone.Success, ChipStyle.Soft) }
                            Text(listOf(glance.vegi?.name ?: glance.main.description, more).filter { it.isNotBlank() }.joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        }
                    }
                    if (!isLargeText()) glance.main.studentPrice?.let { Text(mensaPrice(it), style = TimeStyle.copy(fontSize = 20.sp), maxLines = 1, softWrap = false) }
                }
            }
        }
    }
}

/** "Nächste Woche keine Mensa · Weihnachtsferien bis 3. Januar", shown when the feed has no next-week days and a holiday explains it. */
@Composable
private fun MensaVacationNote(note: VacationNote) {
    val s = LocalCompanionSemantics.current
    Row(Modifier.fillMaxWidth().padding(top = 16.dp).clip(MaterialTheme.shapes.large).background(s.successSoft).padding(horizontal = 16.dp, vertical = 14.dp).semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(Icons.Outlined.WbSunny, null, Modifier.size(24.dp), tint = s.success)
        Column {
            Text(t(R.string.mensa_no_next_week), style = MaterialTheme.typography.titleSmall, color = s.success)
            Text(t(R.string.mensa_vacation_until, note.name, formatSchoolDate(note.end, "d MMMM")), style = MaterialTheme.typography.bodyLarge)
        }
    }
}

/**
 * The days as tiles ("Mo / 14 / 2"): the dish count sits under the date, "heute" under today. A single week fills the width;
 * with next week there are two labelled groups that scroll sideways. Past days are muted but stay selectable.
 */
@Composable
private fun MensaDayPicker(slots: List<MensaWeekSlot>, today: LocalDate, selected: LocalDate?, onSelect: (LocalDate) -> Unit) {
    val groups = remember(slots) { slots.groupBy { it.nextWeek }.toList() }
    if (groups.size == 1) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            groups[0].second.forEach { slot -> MensaDayTile(slot, today, slot.date == selected, Modifier.weight(1f)) { onSelect(slot.date) } }
        }
        return
    }
    val state = rememberLazyListState()
    val selectedGroup = groups.indexOfFirst { (_, list) -> list.any { it.date == selected } }
    LaunchedEffect(selectedGroup) { if (selectedGroup > 0) state.scrollToItem(selectedGroup) }
    LazyRow(state = state, horizontalArrangement = Arrangement.spacedBy(20.dp), modifier = Modifier.fillMaxWidth()) {
        items(groups, key = { it.first }) { (next, list) ->
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(if (next) t(R.string.mensa_next_week) else t(R.string.mensa_this_week), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.semantics { heading() })
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    list.forEach { slot -> MensaDayTile(slot, today, slot.date == selected, Modifier.width(64.dp)) { onSelect(slot.date) } }
                }
            }
        }
    }
}

@Composable
private fun MensaDayTile(slot: MensaWeekSlot, today: LocalDate, selected: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val past = slot.date < today
    val container = if (selected) scheme.onSurface else if (past) s.sunken else scheme.surface
    val content = if (selected) scheme.surface else scheme.onSurface
    val muted = if (selected) content.copy(alpha = 0.75f) else scheme.onSurfaceVariant
    val weekday = formatSchoolDate(slot.date, "EEE").trimEnd('.')
    val dishes = slot.day?.takeIf { !it.closed }?.menus?.size ?: 0
    val description = t(R.string.mensa_day_chip, weekday, formatSchoolDate(slot.date, "d MMMM")) + if (dishes > 0) ", " + tp(R.plurals.mensa_dish_count, dishes, dishes) else ""
    Column(
        modifier.heightIn(min = 72.dp).background(container, RoundedCornerShape(18.dp))
            .alpha(if (past && !selected) 0.75f else 1f)
            .clickable(role = Role.Tab, onClick = onClick)
            .semantics(mergeDescendants = true) { this.selected = selected; contentDescription = description }
            .padding(horizontal = 4.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
    ) {
        Text(weekday, style = MaterialTheme.typography.labelMedium, color = muted, maxLines = 1, textAlign = TextAlign.Center)
        Text(slot.date.dayOfMonth.toString(), style = TimeStyle.copy(fontSize = 26.sp, lineHeight = 30.sp), color = content, maxLines = 1)
        Text(if (slot.date == today) t(R.string.urgency_today) else if (dishes > 0) dishes.toString() else "–", style = MaterialTheme.typography.labelMedium, color = muted, maxLines = 1, softWrap = false)
    }
}
