@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package ch.fasrv.fanotes.companion

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Event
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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.schulnetz.*
import java.time.LocalDate

/*
 * Planer, Tag: the hero of the day, lesson cards on a time column, the free-period and now lines.
 * Spec: docs/redesign-2026-12/tabs/sheet-planer-tag.png (callouts 3 to 6).
 */

private val TimeColumn = 46.dp
private val CardShape = RoundedCornerShape(18.dp)

/** Soft count chips of a day or week, wrapped so they never clip. */
@Composable
internal fun SummaryChips(chips: List<Pair<String, KitTone>>, modifier: Modifier = Modifier) {
    if (chips.isEmpty()) return
    FlowRow(modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // A pale underlay keeps accent chips visible on the accent-soft hero.
        chips.forEach { (text, tone) -> Box(Modifier.background(MaterialTheme.colorScheme.surface.copy(alpha = 0.6f), CircleShape)) { KitChip(text, tone, ChipStyle.Soft) } }
    }
}

/** The day's hero: label, countdown chip, the day band, its footer and the counted changes. Lighter on other days (no countdown). */
@Composable
internal fun DayHero(model: CompanionModel, day: LocalDate, today: LocalDate, lessons: List<AgendaEntry>, dayEntries: List<AgendaEntry>, clock: Int, focus: LessonFocus?, onLesson: (AgendaEntry) -> Unit) {
    val isToday = day == today
    val aliases = model.desk.courseAliases
    val band = remember(lessons, if (isToday) clock else -1, focus?.key, aliases) { dayBandModel(lessons, if (isToday) clock else -1, focus?.key) { courseAlias(it.title, aliases) } }
    val chips = remember(lessons, dayEntries) {
        val changes = dayChanges(lessons)
        val subs = changes.count { it.change == SegmentChange.Substitution }
        val cancelled = changes.count { it.change == SegmentChange.Cancelled }
        val changed = changes.count { it.change == SegmentChange.Changed }
        val exams = dayEntries.count { it.kind == AgendaKind.Exam }
        val tasks = openTasksDue(dayEntries)
        buildList {
            if (subs > 0) add(tp(R.plurals.plan_chip_substitutions, subs, subs) to KitTone.Warning)
            if (cancelled > 0) add(tp(R.plurals.plan_chip_cancelled, cancelled, cancelled) to KitTone.Danger)
            if (changed > 0) add(tp(R.plurals.plan_chip_changed, changed, changed) to KitTone.Warning)
            if (exams > 0) add(tp(R.plurals.plan_chip_exams, exams, exams) to KitTone.Warning)
            if (tasks > 0) add(tp(R.plurals.plan_chip_tasks_due, tasks, tasks) to KitTone.Accent)
        }
    }
    val countdown = focus?.takeIf { isToday }?.let {
        when {
            it.running -> t(R.string.plan_lesson_running, it.number, it.minutes)
            it.minutes < 60 -> t(R.string.plan_lesson_in, it.number, it.minutes)
            else -> t(R.string.plan_lesson_in_hours, it.number, (it.minutes + 30) / 60)
        }
    }
    val label = if (isToday) t(R.string.plan_hero_today, formatSchoolDate(day, "EEEE")) else dateLabel(day)
    val stacked = LocalDensity.current.fontScale > 1.15f
    HeroCard {
        HeroLabel(label, if (isToday && focus != null) HeroLead.Live else HeroLead.None, Modifier.semantics { heading() },
            trailing = if (countdown != null && !stacked) ({ KitChip(countdown) }) else null)
        if (countdown != null && stacked) KitChip(countdown, modifier = Modifier.padding(top = 4.dp))
        if (band.segments.isNotEmpty()) {
            val byKey = remember(lessons) { lessons.associateBy { it.key } }
            KitDayBand(band, Modifier.padding(top = 12.dp)) { index -> byKey[band.segments[index].key]?.let(onLesson) }
            if (band.end.isNotBlank()) {
                val span = band.segments.first().start + "–" + band.end
                val left = boldParts(tp(R.plurals.plan_lessons_span, band.segments.size, band.segments.size, span), band.segments.size.toString(), span)
                val right = boldParts(t(R.string.hero_school_ends, band.end), band.end)
                // Large text: one line each, so the times are never cut off.
                if (stacked) { BandFooter(left, AnnotatedString("")); BandFooter(right, AnnotatedString(""), Modifier.padding(top = 0.dp)) } else BandFooter(left, right)
            }
        }
        SummaryChips(chips)
    }
}

/** A quiet date heading for a day without lessons or in the compact layout. */
@Composable
internal fun DayHeading(day: LocalDate, modifier: Modifier = Modifier) {
    Text(dateLabel(day), style = MaterialTheme.typography.titleMedium, modifier = modifier.padding(top = 12.dp, bottom = 6.dp).semantics { heading() }, maxLines = 2, overflow = TextOverflow.Ellipsis)
}

/** Red diagonal hatching of a cancelled lesson. */
internal fun Modifier.hatchedBackground(color: Color): Modifier = drawBehind {
    val step = 12.dp.toPx()
    val stroke = 6.dp.toPx()
    var x = -size.height
    while (x < size.width) {
        drawLine(color, Offset(x, size.height), Offset(x + size.height, 0f), stroke)
        x += step
    }
}

/** The free period between two lessons: "Frei · 30 Min." or "Mittag · 65 Min." with a dashed line. */
@Composable
internal fun PlannerGap(minutes: Int, lunch: Boolean) {
    val line = LocalCompanionSemantics.current.hairline
    val text = t(R.string.minutes_short, minutes).let { if (lunch) t(R.string.plan_lunch_gap, it) else t(R.string.free_period, it) }
    Row(Modifier.fillMaxWidth().padding(start = TimeColumn + 12.dp, top = 2.dp, bottom = 8.dp).heightIn(min = 24.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, modifier = Modifier.padding(end = 8.dp))
        Box(Modifier.weight(1f).height(1.5.dp).drawBehind {
            drawLine(line, Offset(0f, size.height / 2), Offset(size.width, size.height / 2), 1.5.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 8f)))
        })
    }
}

/** The red now line with the clock between two lessons. */
@Composable
internal fun PlannerNow(clock: String) {
    val danger = MaterialTheme.colorScheme.error
    Row(Modifier.fillMaxWidth().padding(top = 2.dp, bottom = 8.dp).heightIn(min = 18.dp).semantics { contentDescription = t(R.string.now_marker, clock) }, verticalAlignment = Alignment.CenterVertically) {
        Text(clock, style = TimeSmallStyle.copy(fontWeight = FontWeight.Bold), color = danger, maxLines = 1, textAlign = androidx.compose.ui.text.style.TextAlign.End, modifier = Modifier.width(TimeColumn))
        Spacer(Modifier.width(12.dp))
        Box(Modifier.size(10.dp).background(danger, CircleShape))
        Box(Modifier.weight(1f).height(2.dp).background(danger))
    }
}

/** What a lesson card shows in its tinted meta line: text and an optional colour (null = muted). */
private data class MetaPart(val text: String, val color: Color?, val bold: Boolean = false)

private fun metaText(parts: List<MetaPart>, muted: Color): AnnotatedString = buildAnnotatedString {
    parts.forEachIndexed { i, p ->
        if (i > 0) withStyle(SpanStyle(color = muted)) { append(" · ") }
        withStyle(SpanStyle(color = p.color ?: muted, fontWeight = if (p.bold || p.color != null) FontWeight.SemiBold else FontWeight.Normal)) { append(p.text) }
    }
}

/**
 * One entry of the day as a card on the time column: start (bold) and end (muted), a subject colour bar, title and people, the room as a
 * "Raum / 104" column. [focus] raises the running or next lesson, [past] fades a finished one, [tasks] are homework due in this lesson.
 */
@Composable
internal fun PlannerEntryRow(model: CompanionModel, entry: AgendaEntry, today: LocalDate, focus: LessonFocus?, past: Boolean, tasks: List<HomeworkTask>,
                             onClick: () -> Unit, onTask: (HomeworkTask) -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val school = entry.school
    val isLesson = entry.kind == AgendaKind.Lesson
    val cancelled = school?.isCancelled() == true
    val substitution = !cancelled && school?.isSubstitution() == true
    val highlighted = school?.let { lessonTargetId(it) in model.highlightIds } == true
    val raised = focus != null || highlighted
    val barColor = when {
        cancelled -> scheme.error
        entry.kind == AgendaKind.Exam -> s.warning
        isLesson && school != null -> paletteColor(school.displayColor(model.colors))
        else -> scheme.primary
    }
    val room = entryRoom(entry)
    val people = entryPeople(entry)
    val title = courseAlias(entry.title, model.desk.courseAliases)
    val start = clockMinutes(entry.start)
    val end = clockMinutes(entry.end)
    val planned = school?.let { plannedFor(it, model.plannedAbsences) } != null
    val mark = if (cancelled) null else school?.let { lessonMarkTag(it, s.warning) }
    val parts = buildList {
        if (planned) add(MetaPart(t(R.string.planned_absence_tag), s.warning))
        if (cancelled) {
            add(MetaPart(t(R.string.cancelled), scheme.error))
            if (start != null && end != null && end > start) add(MetaPart(t(R.string.change_free, end - start), null))
        } else {
            if (substitution) add(MetaPart(t(R.string.substitution), s.warning))
            if (mark != null) add(MetaPart(mark.first, mark.second))
            if (!isLesson && entry.kind != AgendaKind.Task) add(MetaPart(entry.kind.uiLabel(), if (entry.kind == AgendaKind.Exam) s.warning else scheme.primary))
            else if (!isLesson && entry.start.isNotBlank()) add(MetaPart(entry.kind.uiLabel(), scheme.primary))
            if (school != null && isLesson) { if (people.isNotBlank()) add(MetaPart(people, null)) }
            else {
                if (room.isNotBlank()) add(MetaPart(if (school != null) t(R.string.room_named, room) else room, null))
                if (people.isNotBlank()) add(MetaPart(people, null))
                if (school == null && entry.local == null && entry.detail.isNotBlank()) add(MetaPart(entry.detail, null))
            }
            if (focus != null) add(MetaPart(when {
                focus.running -> t(R.string.ends_in_minutes, focus.minutes)
                focus.minutes < 60 -> t(R.string.starts_in_minutes, focus.minutes)
                else -> t(R.string.starts_in_hours, (focus.minutes + 30) / 60)
            }, scheme.primary))
        }
    }
    val meta = metaText(parts, scheme.onSurfaceVariant)
    val startText = entry.start.ifBlank { if (entry.kind == AgendaKind.Task) t(R.string.due) else t(R.string.all_day_short) }
    val endText = entry.end.takeIf { it.isNotBlank() && it != entry.start }.orEmpty()
    val showRoom = isLesson && room.isNotBlank()
    val description = buildString {
        append(entry.time).append(", ").append(title)
        if (cancelled) append(", ").append(t(R.string.cancelled))
        if (substitution) append(", ").append(t(R.string.substitution))
        if (mark != null) append(", ").append(mark.first)
        if (!isLesson) append(", ").append(entry.kind.uiLabel())
        if (people.isNotBlank()) append(", ").append(people)
        if (room.isNotBlank()) append(", ").append(if (school != null) t(R.string.room_named, room) else room)
        if (focus != null) append(", ").append(if (focus.running) t(R.string.now_label) else t(R.string.starts_in_minutes, focus.minutes))
    }
    val hairline = s.hairline
    val cardModifier = Modifier.clip(CardShape).then(when {
        cancelled -> Modifier.hatchedBackground(s.dangerSoft).border(1.5.dp, scheme.error.copy(alpha = 0.4f), CardShape)
        raised -> Modifier.background(scheme.primaryContainer).border(2.dp, scheme.primary, CardShape)
        past -> Modifier.border(1.dp, hairline, CardShape)
        substitution -> Modifier.background(s.warningSoft)
        else -> Modifier.background(scheme.surface)
    })
    Row(Modifier.fillMaxWidth().padding(bottom = 6.dp).alpha(if (past && !cancelled) 0.55f else 1f), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.width(TimeColumn).padding(top = 12.dp).clearAndSetSemantics {}, horizontalAlignment = Alignment.End) {
            Text(startText, style = if (entry.start.isNotBlank()) TimeStyle else MaterialTheme.typography.labelMedium, softWrap = entry.start.isNotBlank(), maxLines = 2, overflow = TextOverflow.Ellipsis,
                color = if (cancelled) scheme.error else if (focus?.running == true) scheme.primary else scheme.onSurface,
                textDecoration = if (cancelled) TextDecoration.LineThrough else null)
            if (endText.isNotBlank()) Text(endText, style = TimeSmallStyle, color = scheme.onSurfaceVariant, maxLines = 1)
        }
        Row(Modifier.weight(1f).then(cardModifier).height(IntrinsicSize.Min)) {
            Box(Modifier.padding(vertical = 2.dp).width(4.dp).fillMaxHeight().background(barColor, RoundedCornerShape(topEnd = 3.dp, bottomEnd = 3.dp)))
            Column(Modifier.weight(1f)) {
                Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).clearAndSetSemantics { contentDescription = description }
                    .heightIn(min = 62.dp).padding(start = 12.dp, end = 14.dp, top = 10.dp, bottom = 10.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Column(Modifier.weight(1f)) {
                        Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis,
                            textDecoration = if (cancelled) TextDecoration.LineThrough else null, color = if (cancelled) scheme.error else scheme.onSurface)
                        if (parts.isNotEmpty() && !model.desk.planCompact) Text(meta, style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, lineHeight = 18.sp), maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    if (showRoom) Column(horizontalAlignment = Alignment.End) {
                        Text(t(R.string.hero_room), style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.5.sp, fontWeight = FontWeight.Medium), color = scheme.onSurfaceVariant, maxLines = 1)
                        Text(room, style = TimeStyle.copy(fontSize = if (room.length <= 4) 20.sp else 15.sp, lineHeight = 22.sp), color = if (raised) scheme.primary else scheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 72.dp))
                    }
                }
                tasks.forEach { task -> LessonTaskRow(model, task, today, onTask) }
            }
        }
    }
}

/** Homework due in a lesson, inside its card, with a checkbox that works in place. */
@Composable
private fun LessonTaskRow(model: CompanionModel, task: HomeworkTask, today: LocalDate, onOpen: (HomeworkTask) -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val due = parseDisplayDate(task.dueDate.orEmpty())
    Row(Modifier.padding(start = 10.dp, end = 10.dp, bottom = 8.dp).fillMaxWidth().clip(MaterialTheme.shapes.medium).background(scheme.surface)
        .clickable(role = Role.Button) { onOpen(task) }.heightIn(min = 48.dp).padding(end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        KitCheckbox(task.done, t(R.string.text, if (task.done) t(R.string.reopen) else t(R.string.complete_action), task.title), { model.toggleTask(task) })
        Text(task.title, style = MaterialTheme.typography.titleSmall.copy(fontSize = 14.sp), maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(end = 8.dp),
            color = if (task.done) scheme.onSurfaceVariant else scheme.onSurface, textDecoration = if (task.done) TextDecoration.LineThrough else null)
        if (due != null && !task.done) UrgencyBadge(due, today)
    }
}
