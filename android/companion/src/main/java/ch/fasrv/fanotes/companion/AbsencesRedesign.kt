@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package ch.fasrv.fanotes.companion

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ch.fasrv.fanotes.schulnetz.*
import java.time.LocalDate
import java.time.temporal.ChronoUnit

/*
 * Absenzen of the December 2026 redesign: the points hero with its segmented bar, the card of reports that still need an
 * excuse, and the list with date tiles. Same data and actions as before.
 */

private fun hatch(color: Color): Modifier = Modifier.drawBehind {
    val step = 6.dp.toPx()
    val stroke = 2.5.dp.toPx()
    var x = -size.height
    while (x < size.width) {
        drawLine(color, Offset(x, size.height), Offset(x + size.height, 0f), stroke)
        x += step
    }
}

/** One cell per point of the quota: booked (accent), estimated (amber, hatched), free (quiet). */
@Composable
private fun PointsBar(cells: PointCells, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val shape = RoundedCornerShape(5.dp)
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        repeat(cells.booked) { Box(Modifier.weight(1f).height(16.dp).clip(shape).background(scheme.primary)) }
        repeat(cells.estimated) { Box(Modifier.weight(1f).height(16.dp).clip(shape).background(s.warning.copy(alpha = 0.28f)).then(hatch(s.warning.copy(alpha = 0.85f)))) }
        repeat(cells.free) { Box(Modifier.weight(1f).height(16.dp).clip(shape).background(scheme.onSurface.copy(alpha = 0.13f))) }
    }
}

@Composable
private fun LegendItem(color: Color, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.size(10.dp).background(color, RoundedCornerShape(3.dp)))
        Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
    }
}

@Composable
private fun AbsencesHero(tally: AbsenceTally, provisional: ProvisionalTally?, today: LocalDate) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val quota = tally.quota
    val remaining = tally.remaining
    val cells = remember(tally) { pointCells(quota, tally.booked, tally.estimated) }
    val chip: (@Composable () -> Unit)? = when {
        remaining == null -> null
        remaining < 0 -> ({ KitChip(t(R.string.abs_over_chip, uiPoints(-remaining)), KitTone.Danger, ChipStyle.Filled) })
        else -> ({ KitChip(t(R.string.abs_left_chip, uiPoints(remaining)), if (tally.estimated > 0) KitTone.Warning else KitTone.Accent, ChipStyle.Filled) })
    }
    HeroCard {
        HeroHead(t(R.string.abs_hero_label, t(R.string.abs_semester, absenceSemester(today))), chip)
        Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (quota != null && remaining != null) {
                Text(uiPoints(remaining), style = HeroClockStyle, color = if (remaining < 0) scheme.error else scheme.onSurface, maxLines = 1, softWrap = false)
                Text(tp(R.plurals.abs_hero_of, quota.toInt().coerceAtLeast(0), uiPoints(quota)), style = MaterialTheme.typography.titleMedium, color = scheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f).padding(bottom = 10.dp), maxLines = 2, overflow = TextOverflow.Ellipsis)
            } else {
                Text(uiPoints(tally.total), style = HeroClockStyle, color = scheme.onSurface, maxLines = 1, softWrap = false)
                Text(t(R.string.absence_points_summary, uiPoints(tally.booked), tally.estimated.toString()), style = MaterialTheme.typography.titleMedium, color = scheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f).padding(bottom = 10.dp), maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        if (cells != null) {
            PointsBar(cells, Modifier.padding(top = 12.dp))
            FlowRow(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                LegendItem(scheme.primary, t(R.string.abs_legend_booked, uiPoints(tally.booked)))
                if (tally.estimated > 0) LegendItem(s.warning, t(R.string.abs_legend_estimated, tally.estimated.toString()))
                LegendItem(scheme.onSurface.copy(alpha = 0.25f), t(R.string.abs_legend_free, uiPoints(cells.free.toDouble())))
            }
        }
        if (provisional != null && provisional.upcoming.isNotEmpty()) {
            val left = provisional.tally.remaining
            val text = buildString {
                append(t(R.string.absence_points_provisional)).append(": ").append(uiPoints(provisional.tally.total))
                if (quota != null && left != null) append(" · ").append(t(R.string.absence_points_provisional_remaining)).append(": ").append(uiPoints(left)).append(" / ").append(uiPoints(quota))
            }
            Text(text, style = MaterialTheme.typography.bodyMedium, color = if ((left ?: 0.0) < 0) scheme.error else s.warning, modifier = Modifier.padding(top = 10.dp))
        }
    }
}

/** "Fr" for a deadline inside the week, otherwise the short date. */
private fun deadlineWord(day: LocalDate, today: LocalDate): String {
    val days = ChronoUnit.DAYS.between(today, day)
    return if (days in 0..6) formatSchoolDate(day, "EEEE") else formatSchoolDate(day, "d MMM")
}

/** The red-outlined card: reports that still need an excuse by this day, with their lessons and the estimate rule. */
@Composable
private fun ExcuseCard(group: ExcuseGroup, tally: AbsenceTally, today: LocalDate) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val shape = MaterialTheme.shapes.large
    val first = group.absences.first()
    val firstDay = parseDisplayDate(first.dateFrom)
    val lessons = group.absences.sumOf { lessonsInSpan(it.hourFrom, it.hourTo).coerceAtLeast(1) }
    val large = isLargeText()
    Surface(color = scheme.surface, shape = shape, modifier = Modifier.fillMaxWidth().border(1.5.dp, scheme.error.copy(alpha = 0.45f), shape)) {
        Column {
            Row(Modifier.fillMaxWidth().heightIn(min = 68.dp).padding(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 12.dp).semantics(mergeDescendants = true) {},
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Box(Modifier.size(40.dp).background(s.dangerSoft, RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) { Icon(Icons.Outlined.WarningAmber, null, Modifier.size(22.dp), tint = scheme.error) }
                Column(Modifier.weight(1f)) {
                    Text(t(R.string.excuse_by, deadlineWord(group.deadline, today)), style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(tp(R.plurals.abs_deadline_sub, lessons, firstDay?.let { formatSchoolDate(it, "EEE, d MMM") } ?: first.dateFrom, lessons), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    // Large text: the badge goes under the lines so the title keeps whole words.
                    if (large) UrgencyBadge(group.deadline, today, modifier = Modifier.padding(top = 6.dp))
                }
                if (!large) UrgencyBadge(group.deadline, today)
            }
            group.absences.forEach { a ->
                HorizontalDivider(color = s.hairline)
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 14.dp, vertical = 8.dp).semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    Text(listOf(a.hourFrom, a.hourTo).filter { it.isNotBlank() }.joinToString("–"), style = TimeStyle.copy(fontSize = 17.sp), color = scheme.onSurfaceVariant, maxLines = 1, softWrap = false, modifier = Modifier.widthIn(min = 108.dp))
                    Text(a.subject.ifBlank { a.reason.ifBlank { t(R.string.absence) } }, style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                }
            }
            val estimate = group.absences.firstNotNullOfOrNull { tally.estimates[it.id] }
            if (estimate != null) {
                HorizontalDivider(color = s.hairline)
                Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Outlined.Info, null, Modifier.padding(top = 2.dp).size(18.dp), tint = scheme.onSurfaceVariant)
                    val text = if (estimate.rule == "lessons" && estimate.lessons > 1) {
                        val points = tp(R.plurals.abs_points_approx, estimate.points, estimate.points.toString())
                        boldParts(t(R.string.abs_block_rule, estimate.lessons, points), points)
                    } else androidx.compose.ui.text.AnnotatedString(estimateRuleText(estimate))
                    Text(text, style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp), color = scheme.onSurfaceVariant)
                }
            }
        }
    }
}

@Composable
private fun AbsenceRow(absence: SchoolAbsence, estimate: AbsenceEstimate?, highlighted: Boolean) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val large = isLargeText()
    val from = parseDisplayDate(absence.dateFrom)
    val to = parseDisplayDate(absence.dateTo)
    val count = estimate?.lessons?.takeIf { absence.pending } ?: lessonsInSpan(absence.hourFrom, absence.hourTo)
    val sub = buildList {
        if (absence.subject.isNotBlank() && absence.reason.isNotBlank()) add(absence.reason)
        if (to != null && from != null && to != from) add(formatSchoolDate(from, "d MMM") + "–" + formatSchoolDate(to, "d MMM"))
        if (count > 0) add(t(R.string.abs_lessons_short, count))
        else listOf(absence.hourFrom, absence.hourTo).filter { it.isNotBlank() }.joinToString("–").takeIf { it.isNotBlank() }?.let { add(it) }
        if (absence.school.isNotBlank()) add(absence.school)
    }.joinToString(" · ")
    val chip: Pair<String, KitTone> = when {
        absence.pending -> t(R.string.abs_chip_estimated) to KitTone.Warning
        absence.points != null -> t(R.string.abs_chip_booked) to KitTone.Neutral
        absence.excused -> t(R.string.abs_chip_excused) to KitTone.Success
        else -> t(R.string.abs_chip_open) to KitTone.Warning
    }
    val estimated = absence.pending && estimate != null && estimate.rule != "booked"
    val pointsText: String? = when {
        estimated -> "≈${estimate!!.points}"
        absence.points != null -> uiPoints(absence.points!!)
        else -> null
    }
    val pointsUnit = when {
        estimated -> tp(R.plurals.abs_points_unit, estimate!!.points, estimate.points)
        absence.points != null -> tp(R.plurals.abs_points_unit, if (absence.points == 1.0) 1 else 2, uiPoints(absence.points!!))
        else -> ""
    }
    Column(Modifier.fillMaxWidth().background(if (highlighted) scheme.primaryContainer else Color.Transparent).padding(horizontal = 14.dp, vertical = 10.dp).semantics(mergeDescendants = true) {}) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (from != null) DateTile(from.dayOfMonth.toString(), formatSchoolDate(from, "MMM"), size = 46.dp) else DateTile("–", " ", size = 46.dp)
            Column(Modifier.weight(1f)) {
                Text(absence.subject.ifBlank { absence.reason.ifBlank { t(R.string.absence) } }, style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (sub.isNotBlank()) Text(sub, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (large) KitChip(chip.first, chip.second, ChipStyle.Soft, Modifier.padding(top = 4.dp))
            }
            if (!large) KitChip(chip.first, chip.second, ChipStyle.Soft)
            if (pointsText != null) Column(Modifier.widthIn(min = 52.dp), horizontalAlignment = Alignment.End) {
                Text(pointsText, style = TimeStyle.copy(fontSize = 22.sp, lineHeight = 24.sp), color = if (estimated) s.warning else scheme.onSurface, maxLines = 1)
                Text(pointsUnit, style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant, maxLines = 1)
            }
        }
        if (absence.pending && estimate != null && parseDisplayDate(absence.excuseUntil) == null) {
            Text(estimateRuleText(estimate), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
            if (estimate.reports > 1) Text(tp(R.plurals.absence_same_block, estimate.reports - 1, estimate.reports - 1), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
        }
        if (absence.excuseUntil.isNotBlank() && !absence.excused && absence.points == null && parseDisplayDate(absence.excuseUntil) == null) {
            Text(t(R.string.excuse_by, absence.excuseUntil), style = MaterialTheme.typography.labelLarge, color = scheme.error, modifier = Modifier.padding(top = 6.dp))
        }
        if (absence.acknowledged && absence.points == null) Text(t(R.string.acknowledged_by_school), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
    }
}

/** The items of the Absenzen page (the page's header, search and refresh live in SchoolRecordScreen). */
fun LazyListScope.absencesItems(
    model: CompanionModel,
    tally: AbsenceTally,
    provisional: ProvisionalTally,
    query: String,
    filter: String,
    onFilter: (String) -> Unit,
    today: LocalDate,
) {
    val withPoints = tally.quota != null || model.snapshot.absences.any { it.points != null || it.pending }
    if (tally.shown && query.isBlank()) item(key = "points") { AbsencesHero(tally, provisional, today) }
    if (query.isBlank()) {
        val groups = excuseGroups(model.snapshot.absences)
        itemsIndexed(groups, key = { _, g -> "excuse:${g.deadline}" }) { _, group ->
            Spacer(Modifier.height(12.dp))
            ExcuseCard(group, tally, today)
        }
    }
    if (query.isBlank() && provisional.items.any { it.state != PlannedState.Matched }) {
        val listed = provisional.items.filter { it.state != PlannedState.Matched }.sortedBy { it.absence.date + it.absence.start }
        item(key = "planned-head") { SectionLabel(t(R.string.planned_absences), count = listed.size) }
        itemsIndexed(listed, key = { _, it -> "planned:${it.absence.id}" }) { index, item ->
            val semantics = LocalCompanionSemantics.current
            GroupItem(index, listed.size) {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp, top = 8.dp, bottom = 8.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(item.absence.subject.ifBlank { t(R.string.absence) }, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        val day = runCatching { LocalDate.parse(item.absence.date) }.getOrNull()
                        Text(listOf(day?.let { formatSchoolDate(it, "EEE, d MMM yyyy") } ?: item.absence.date, listOf(item.absence.start, item.absence.end).filter { it.isNotBlank() }.joinToString("–")).filter { it.isNotBlank() }.joinToString("  ·  "),
                            style = TimeSmallStyle, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (item.state == PlannedState.NotEntered) Text(t(R.string.planned_absence_not_entered), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        else provisional.blockPoints(item.absence)?.let { Text(t(R.string.absence_points_estimate_value, it), style = MaterialTheme.typography.labelLarge, color = semantics.warning) }
                    }
                    IconButton(onClick = { model.removePlannedAbsence(item.absence.id) }) { Icon(Icons.Outlined.Close, t(R.string.planned_absence_remove)) }
                }
            }
        }
        item(key = "planned-gap") { Spacer(Modifier.height(8.dp)) }
    }
    val all = model.snapshot.absences
    item(key = "filter") {
        val choices = listOf(
            "all" to "${t(R.string.all)} ${all.size}",
            "open" to "${t(R.string.open)} ${all.count { it.isOpen() }}",
            "excused" to "${if (withPoints) t(R.string.absence_booked_tag) else t(R.string.excused)} ${all.count { !it.isOpen() }}",
        )
        ChoiceRow(choices, filter, onFilter, Modifier.padding(top = 12.dp, bottom = 6.dp))
    }
    val absences = all.filter { "${it.subject} ${it.reason} ${it.dateFrom}".contains(query, true) && when (filter) { "open" -> it.isOpen(); "excused" -> !it.isOpen(); else -> true } }
        .sortedWith(compareBy<SchoolAbsence> { if (absenceTargetId(it) in model.highlightIds) 0 else 1 }.thenByDescending { parseDisplayDate(it.dateFrom) ?: LocalDate.MIN }.thenBy { it.hourFrom })
    // Older reads could give two reports of a double lesson the same id; keys stay unique.
    val keyed = absences.uniqueKeys(::absenceTargetId)
    if (absences.isEmpty() && query.isBlank() && model.busy && model.snapshot.fetchedAt.isBlank()) item(key = "loading") { SkeletonRows(3, t(R.string.loading_absences)) }
    else if (absences.isEmpty()) item(key = "empty") { EmptyState(Icons.Outlined.EventAvailable, t(R.string.no_absences_to_show), t(R.string.your_available_absence_records_and_deadlines_wil)) }
    itemsIndexed(absences, key = { index, _ -> keyed[index] }) { index, absence ->
        GroupItem(index, absences.size) { AbsenceRow(absence, tally.estimates[absence.id], absenceTargetId(absence) in model.highlightIds) }
    }
    if (tally.shown && query.isBlank()) item(key = "explain") {
        Text(t(R.string.absence_points_explain), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 14.dp))
    }
}
