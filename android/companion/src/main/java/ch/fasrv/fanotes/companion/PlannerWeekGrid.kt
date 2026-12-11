@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package ch.fasrv.fanotes.companion

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.WbSunny
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ch.fasrv.fanotes.schulnetz.*
import java.time.LocalDate

/*
 * Planer, Woche: the week as one hero and one compact row per day (a tile per lesson slot, the changes as chips below).
 * Spec: docs/redesign-2026-12/tabs/sheet-planer-woche.png.
 */

private val DayShape = RoundedCornerShape(18.dp)
private val TileHeight = 44.dp

/** "Diese Woche · KW 51" with the school days left, and the counts of the week as soft chips. */
@Composable
internal fun WeekHero(label: String, counts: WeekCounts, showDaysLeft: Boolean) {
    val stacked = LocalDensity.current.fontScale > 1.15f
    val left = if (showDaysLeft && counts.schoolDaysLeft > 0) tp(R.plurals.plan_school_days_left, counts.schoolDaysLeft, counts.schoolDaysLeft) else null
    val chips = remember(counts) {
        buildList {
            if (counts.lessons > 0) add(tp(R.plurals.plan_chip_lessons, counts.lessons, counts.lessons) to KitTone.Neutral)
            if (counts.cancelled > 0) add(tp(R.plurals.plan_chip_cancelled, counts.cancelled, counts.cancelled) to KitTone.Danger)
            if (counts.substitutions > 0) add(tp(R.plurals.plan_chip_substitutions, counts.substitutions, counts.substitutions) to KitTone.Warning)
            if (counts.changed > 0) add(tp(R.plurals.plan_chip_changed, counts.changed, counts.changed) to KitTone.Warning)
            if (counts.exams > 0) add(tp(R.plurals.plan_chip_exams, counts.exams, counts.exams) to KitTone.Warning)
            if (counts.tasks > 0) add(tp(R.plurals.plan_chip_tasks, counts.tasks, counts.tasks) to KitTone.Accent)
        }
    }
    HeroCard {
        HeroLabel(label, modifier = Modifier.semantics { heading() }, trailing = if (left != null && !stacked) ({ KitChip(left, KitTone.Accent, ChipStyle.Outline) }) else null)
        if (left != null && stacked) KitChip(left, KitTone.Accent, ChipStyle.Outline, Modifier.padding(top = 4.dp))
        SummaryChips(chips)
    }
}

/** The slot times written once above all days. */
@Composable
internal fun WeekSlotHeader(slots: List<WeekSlot>, fontSp: Float) {
    if (slots.isEmpty()) return
    val scheme = MaterialTheme.colorScheme
    BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(top = 14.dp, bottom = 4.dp).clearAndSetSemantics {}) {
        val g = weekGeometry(maxWidth.value, slots)
        Row {
            Spacer(Modifier.width(g.label.dp))
            slots.forEachIndexed { i, slot ->
                if (i > 0 && (i - 1) in g.lunch) Spacer(Modifier.width((g.gap + g.separator).dp))
                Spacer(Modifier.width(g.gap.dp))
                Text(slot.start, style = TimeSmallStyle.copy(fontSize = fontSp.sp, lineHeight = (fontSp + 2).sp, fontWeight = FontWeight.SemiBold), color = scheme.onSurfaceVariant,
                    maxLines = 1, softWrap = false, overflow = TextOverflow.Clip, textAlign = TextAlign.Center, modifier = Modifier.width(g.tile.dp))
            }
        }
    }
}

/** Text size that fits [chars] characters into a tile of [tile] dp even at large font scales. */
@Composable
internal fun fitTextSp(tile: Float, chars: Int, max: Float): Float {
    val scale = LocalDensity.current.fontScale
    return (tile / scale / (chars.coerceAtLeast(1) * 0.62f)).coerceIn(8f, max)
}

private class WeekChipModel(val text: String, val tone: KitTone, val entry: AgendaEntry, val struck: Boolean = false)

private fun weekChips(entries: List<AgendaEntry>, extras: List<AgendaEntry>, today: LocalDate, aliases: Map<String, String>): List<WeekChipModel> {
    fun name(e: AgendaEntry) = (e.start.takeIf { it.isNotBlank() }?.let { "$it " }.orEmpty()) + courseAlias(e.title, aliases)
    val lessons = entries.filter { it.kind == AgendaKind.Lesson }
    val out = mutableListOf<WeekChipModel>()
    dayChanges(lessons).forEach { c ->
        out += when (c.change) {
            SegmentChange.Cancelled -> WeekChipModel(t(R.string.change_cancelled, name(c.entry)), KitTone.Danger, c.entry)
            SegmentChange.Substitution -> WeekChipModel(name(c.entry) + ": " + t(R.string.substitution), KitTone.Warning, c.entry)
            else -> WeekChipModel(name(c.entry) + ": " + (c.entry.school?.let { lessonMarkTag(it, Color.Unspecified)?.first } ?: t(R.string.lesson_changed)), KitTone.Warning, c.entry)
        }
    }
    extras.forEach { out += WeekChipModel(name(it), KitTone.Neutral, it) }
    entries.filter { it.kind == AgendaKind.Exam }.sortedBy { it.start }.forEach { out += WeekChipModel(name(it) + " · " + urgencyText(it.day, today), KitTone.Warning, it) }
    entries.filter { it.kind == AgendaKind.Event || it.kind == AgendaKind.Task }.sortedWith(compareBy({ it.start.isBlank() }, { it.start })).forEach {
        val done = it.task?.done == true
        out += WeekChipModel(name(it), if (done) KitTone.Neutral else KitTone.Accent, it, struck = done)
    }
    return out
}

@Composable
private fun WeekChip(model: WeekChipModel, onClick: () -> Unit) {
    val (fg, soft) = kitToneColors(model.tone)
    Text(model.text, style = MaterialTheme.typography.labelLarge.copy(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.SemiBold), color = fg, maxLines = 1, overflow = TextOverflow.Ellipsis,
        textDecoration = if (model.struck) TextDecoration.LineThrough else null,
        modifier = Modifier.heightIn(min = 28.dp).clip(CircleShape).background(soft, CircleShape).clickable(role = Role.Button, onClick = onClick)
            .wrapContentHeight(Alignment.CenterVertically).padding(horizontal = 8.dp, vertical = 3.dp))
}

/** One lesson tile of the grid. Outlined in the subject colour; the current one is filled in the accent, a cancelled one is hatched and red, a substitution amber, an exam solid amber. */
@Composable
private fun WeekTile(model: CompanionModel, entry: AgendaEntry, day: LocalDate, width: Dp, fontSp: Float, current: Boolean, exam: Boolean, past: Boolean, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val school = entry.school
    val cancelled = school?.isCancelled() == true
    val substitution = !cancelled && school?.isSubstitution() == true
    val color = school?.let { paletteColor(it.displayColor(model.colors)) } ?: scheme.primary
    val short = subjectShort(courseAlias(entry.title, model.desk.courseAliases))
    val shape = RoundedCornerShape(9.dp)
    val mods = when {
        cancelled -> Modifier.hatchedBackground(s.dangerSoft).border(1.5.dp, scheme.error, shape)
        exam -> Modifier.background(s.warning)
        current -> Modifier.background(scheme.primaryContainer).border(2.dp, scheme.primary, shape)
        substitution -> Modifier.background(s.warningSoft).border(1.5.dp, s.warning, shape)
        else -> Modifier.background(color.copy(alpha = if (s.dark) 0.26f else 0.16f).compositeOver(scheme.surface)).border(1.5.dp, color.copy(alpha = 0.55f), shape)
    }
    val textColor = when { cancelled -> scheme.error; exam -> onFilled(s.warning); current -> scheme.primary; substitution -> s.warning; else -> scheme.onSurface }
    val description = buildString {
        append(formatSchoolDate(day, "EEEE")).append(' ').append(entry.start).append(' ').append(courseAlias(entry.title, model.desk.courseAliases))
        if (cancelled) append(", ").append(t(R.string.cancelled))
        else if (substitution) append(", ").append(t(R.string.substitution))
        else school?.let { lessonMarkTag(it, Color.Unspecified) }?.let { append(", ").append(it.first) }
        if (exam) append(", ").append(t(R.string.exam))
    }
    Box(Modifier.width(width).height(TileHeight).alpha(if (past) 0.5f else 1f).clip(shape).then(mods).clickable(role = Role.Button, onClick = onClick)
        .clearAndSetSemantics { contentDescription = description }, contentAlignment = Alignment.Center) {
        Text(short, style = MaterialTheme.typography.labelMedium.copy(fontSize = fontSp.sp, lineHeight = (fontSp + 3).sp, fontWeight = FontWeight.Bold), color = textColor,
            maxLines = 1, softWrap = false, overflow = TextOverflow.Clip, textDecoration = if (cancelled) TextDecoration.LineThrough else null)
    }
}

/** One day of the week: date tile, a tile per lesson slot, then the day's changes and other entries as chips. [entries] are already filtered. */
@Composable
internal fun WeekDayCard(model: CompanionModel, day: LocalDate, today: LocalDate, clock: Int, entries: List<AgendaEntry>, slots: List<WeekSlot>, showLessons: Boolean, unread: Boolean,
                         fontSp: Float, onOpen: (AgendaEntry) -> Unit, onDay: (LocalDate) -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val isToday = day == today
    val aliases = model.desk.courseAliases
    val cells = remember(entries, slots, showLessons) {
        val lessons = if (showLessons) entries.filter { it.kind == AgendaKind.Lesson && it.start.isNotBlank() } else emptyList()
        // An exam in a slot with no lesson of its own (the school replaced it) is drawn as that slot's tile.
        val exams = if (showLessons) entries.filter { e -> e.kind == AgendaKind.Exam && e.start.isNotBlank() && lessons.none { it.start == e.start } } else emptyList()
        val first = slots.map { slot -> lessons.firstOrNull { it.start == slot.start } ?: exams.firstOrNull { it.start == slot.start } }
        val shown = first.filterNotNull().toSet()
        first to lessons.filter { it !in shown }
    }
    val (slotCells, extras) = cells
    val chips = remember(entries, extras, today, aliases, showLessons) {
        // Lessons that are not shown as tiles (hidden by the filter) never get chips; changes only come with their tile.
        val visible = entries.filter { it.kind != AgendaKind.Lesson || showLessons }
        weekChips(visible, extras, today, aliases)
    }
    val examStarts = remember(entries) { entries.filter { it.kind == AgendaKind.Exam }.map { it.start }.toSet() }
    val now = remember(slots, clock) { if (isToday) weekNow(slots, clock) else WeekNow(null, null) }
    Column(Modifier.fillMaxWidth().padding(bottom = 6.dp).alpha(if (day < today) 0.6f else 1f).clip(DayShape).background(scheme.surface)
        .then(if (isToday) Modifier.border(2.dp, scheme.primary, DayShape) else Modifier).padding(horizontal = 12.dp, vertical = 9.dp)) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val g = weekGeometry(maxWidth.value, slots)
            val hasTiles = slotCells.any { it != null }
            Row(Modifier.fillMaxWidth().height(TileHeight).drawBehind {
                val nowIndex = now.before
                if (hasTiles && nowIndex != null) {
                    var x = g.label + g.gap * (nowIndex + 1) + g.tile * nowIndex + (0 until nowIndex).count { (it) in g.lunch } * (g.gap + g.separator)
                    x -= g.gap / 2f
                    val px = x.dp.toPx()
                    drawRect(scheme.error, Offset(px - 1.dp.toPx(), 0f), androidx.compose.ui.geometry.Size(2.dp.toPx(), size.height))
                    drawCircle(scheme.error, 4.dp.toPx(), Offset(px, 2.dp.toPx()))
                }
            }, verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.width(g.label.dp).clickable(role = Role.Button) { onDay(day) }.clearAndSetSemantics { contentDescription = t(R.string.plan_open_day, dateLabel(day)) }, contentAlignment = Alignment.CenterStart) {
                    DateTile(day.dayOfMonth.toString(), day.dayOfWeek.getDisplayName(java.time.format.TextStyle.SHORT, AppLanguage.formatLocale()).take(2), Modifier.width(g.label.dp - 4.dp), size = 40.dp)
                }
                if (unread) Text(t(R.string.timetable_not_loaded), style = MaterialTheme.typography.bodyMedium, color = s.warning, modifier = Modifier.padding(start = 8.dp).weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
                else if (hasTiles) slotCells.forEachIndexed { i, entry ->
                    if (i > 0 && (i - 1) in g.lunch) {
                        Spacer(Modifier.width(g.gap.dp))
                        Box(Modifier.width(g.separator.dp).fillMaxHeight().drawBehind {
                            drawLine(s.hairline, Offset(size.width / 2, 4.dp.toPx()), Offset(size.width / 2, size.height - 4.dp.toPx()), 1.5.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 6f)))
                        })
                    }
                    Spacer(Modifier.width(g.gap.dp))
                    if (entry == null) Spacer(Modifier.width(g.tile.dp))
                    else {
                        val end = clockMinutes(entry.end)
                        val past = isToday && end != null && end <= clock
                        WeekTile(model, entry, day, g.tile.dp, fontSp, current = now.inside == i, exam = entry.start in examStarts && entry.school?.isCancelled() != true, past = past) { onOpen(entry) }
                    }
                }
                else if (chips.isEmpty()) Text(t(R.string.no_commitments), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, modifier = Modifier.padding(start = 8.dp).weight(1f), maxLines = 2)
            }
        }
        if (chips.isNotEmpty()) FlowRow(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            chips.forEach { c -> WeekChip(c) { onOpen(c.entry) } }
        }
    }
}

/** "Weihnachtsferien ab Samstag" with the dates and when school resumes, when a break starts after this week. */
@Composable
internal fun VacationBanner(title: String, body: String) {
    val s = LocalCompanionSemantics.current
    Row(Modifier.fillMaxWidth().padding(top = 4.dp).clip(DayShape).background(s.successSoft).padding(horizontal = 14.dp, vertical = 12.dp).semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(Icons.Outlined.WbSunny, null, Modifier.size(20.dp), tint = s.success)
        Column {
            Text(title, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold), color = s.success)
            Text(body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurface)
        }
    }
}

/** The first break that starts after the shown week began, within the following ten days; null when none. */
internal fun upcomingVacation(vacations: List<SchoolVacation>, monday: LocalDate): SchoolVacation? = vacations.mapNotNull { v ->
    val start = parseDisplayDate(v.start) ?: return@mapNotNull null
    val end = parseDisplayDate(v.end) ?: return@mapNotNull null
    if (end < start || start <= monday || start > monday.plusDays(10)) null else v to start
}.minByOrNull { it.second }?.first
