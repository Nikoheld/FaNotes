package ch.fasrv.fanotes.companion

import androidx.compose.animation.core.animate
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ch.fasrv.fanotes.schulnetz.WeekCoverage
import java.time.LocalDate
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/*
 * Parts of the compact Planer header: the small Stundenplan | Aufgaben tabs with the open-task badge, the Tag | Woche
 * switch and the slim week strip of the day view. Spec: docs/redesign-2026-12/tabs/sheet-planer-tag.png.
 */

/**
 * Stundenplan | Aufgaben as a small pill like [MiniSegments]: 48 dp touch targets, a 36 dp pill that only takes the width of its labels.
 * [count] is the number of open tasks, shown as a badge on the Aufgaben tab.
 */
@Composable
internal fun PlannerTabs(selected: String, count: Int, onSelect: (String) -> Unit, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val sunken = LocalCompanionSemantics.current.sunken
    val options = listOf("schedule" to t(R.string.schedule_tab), "tasks" to t(R.string.tasks))
    Row(modifier.heightIn(min = 48.dp).drawBehind {
        val h = size.height - 12.dp.toPx()
        drawRoundRect(sunken, Offset(0f, (size.height - h) / 2f), Size(size.width, h), CornerRadius(h / 2f))
    }.padding(horizontal = 3.dp).selectableGroup(), verticalAlignment = Alignment.CenterVertically) {
        options.forEach { (id, label) ->
            val chosen = id == selected
            val description = if (id == "tasks" && count > 0) t(R.string.plan_tasks_tab_open, label, count) else label
            Box(Modifier.heightIn(min = 48.dp).selectable(chosen, onClick = { onSelect(id) }, role = Role.Tab)
                .clearAndSetSemantics { contentDescription = description; this.selected = chosen }, contentAlignment = Alignment.Center) {
                Row(Modifier.heightIn(min = 30.dp).background(if (chosen) scheme.surface else Color.Transparent, CircleShape).padding(horizontal = 14.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(label, style = MaterialTheme.typography.labelLarge.copy(fontSize = 14.sp), fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Medium,
                        color = if (chosen) scheme.primary else scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (id == "tasks" && count > 0) Text(if (count > 99) "99+" else count.toString(),
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold), color = onFilled(scheme.primary), maxLines = 1, softWrap = false,
                        modifier = Modifier.defaultMinSize(minWidth = 18.dp).background(scheme.primary, CircleShape).padding(horizontal = 5.dp, vertical = 1.dp),
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                }
            }
        }
    }
}

/** The small Tag | Woche switch of the header: 48 dp touch targets, a 34 dp pill. */
@Composable
internal fun MiniSegments(options: List<Pair<String, String>>, selected: String, onSelect: (String) -> Unit, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val sunken = LocalCompanionSemantics.current.sunken
    Row(modifier.height(48.dp).drawBehind {
        val h = 34.dp.toPx()
        drawRoundRect(sunken, Offset(0f, (size.height - h) / 2f), Size(size.width, h), CornerRadius(h / 2f))
    }.padding(horizontal = 2.dp).selectableGroup(), verticalAlignment = Alignment.CenterVertically) {
        options.forEach { (id, label) ->
            val chosen = id == selected
            Box(Modifier.fillMaxHeight().selectable(chosen, onClick = { onSelect(id) }, role = Role.Tab), contentAlignment = Alignment.Center) {
                Text(label, style = MaterialTheme.typography.labelLarge.copy(fontSize = 13.5.sp), color = if (chosen) scheme.primary else scheme.onSurfaceVariant, maxLines = 1,
                    modifier = Modifier.height(30.dp).background(if (chosen) scheme.surface else Color.Transparent, CircleShape).wrapContentHeight(Alignment.CenterVertically).padding(horizontal = 12.dp))
            }
        }
    }
}

/**
 * What letting go of the week strip does: 1 the next week (pulled to the left), -1 the previous one, 0 back to its place.
 * A pull of [distance] is enough, or a quick flick of [fling] px per second in the same direction; a flick back cancels.
 */
internal fun weekSwipe(drag: Float, velocity: Float, distance: Float, fling: Float): Int {
    val direction = if (drag < 0f) 1 else if (drag > 0f) -1 else return 0
    val along = -velocity * direction
    return when {
        along >= fling -> direction
        along <= -fling -> 0
        kotlin.math.abs(drag) >= distance -> direction
        else -> 0
    }
}

/**
 * The days of the week as one slim row of 48 dp tiles (day view only; the week grid shows the days itself): weekday and number on one
 * line, or tightly stacked when the tiles are narrow, the chosen day filled with ink, today outlined in the accent, past days muted,
 * small markers under the date (a dot per day with entries, amber for a substitution, red for a cancellation, an amber diamond
 * for an exam) and a warning ring when the day's week was not read. The strip follows a finger sideways: to the left opens the
 * next week, to the right the previous one ([onWeek] gets 1 or -1); TalkBack has the same as actions on each day.
 */
@Composable
internal fun WeekStrip(days: List<LocalDate>, chosenDay: LocalDate, today: LocalDate, marks: Map<LocalDate, DayMarks>, coverage: Map<LocalDate, WeekCoverage>, onWeek: (Int) -> Unit, onPick: (LocalDate) -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val fontScale = LocalDensity.current.fontScale
    val density = LocalDensity.current
    val settleSpec = LocalKantiMotion.current.let { it.spec<Float>(it.short) }
    val scope = rememberCoroutineScope()
    val changeWeek by rememberUpdatedState(onWeek)
    var pull by remember { mutableFloatStateOf(0f) }
    var settling by remember { mutableStateOf<Job?>(null) }
    val actions = listOf(
        CustomAccessibilityAction(t(R.string.next_week)) { changeWeek(1); true },
        CustomAccessibilityAction(t(R.string.previous_week)) { changeWeek(-1); true },
    )
    BoxWithConstraints(Modifier.fillMaxWidth().clipToBounds()) {
    val width = constraints.maxWidth.toFloat()
    BoxWithConstraints(Modifier.fillMaxWidth().draggable(rememberDraggableState { pull = (pull + it).coerceIn(-width, width) }, Orientation.Horizontal,
        onDragStarted = { settling?.cancel() },
        onDragStopped = { velocity ->
            val direction = with(density) { weekSwipe(pull, velocity, 56.dp.toPx(), 400.dp.toPx()) }
            settling = scope.launch {
                if (direction != 0) {
                    animate(pull, -direction * width, animationSpec = settleSpec) { value, _ -> pull = value }
                    // The new week comes in from the side the finger pulled from.
                    changeWeek(direction)
                    pull = direction * width
                }
                animate(pull, 0f, animationSpec = settleSpec) { value, _ -> pull = value }
            }
        }).graphicsLayer { translationX = pull }.padding(start = Space.page - 4.dp, end = Space.page - 4.dp, bottom = 6.dp)) {
        val gap = 6.dp
        val tile = (maxWidth - gap * (days.size - 1).coerceAtLeast(0)) / days.size.coerceAtLeast(1)
        // "Mo 14" in one line needs about 52 dp at normal text; narrower tiles stack the weekday over the number.
        val oneLine = tile.value >= 52f * fontScale
        Row(Modifier.fillMaxWidth().selectableGroup(), horizontalArrangement = Arrangement.spacedBy(gap)) {
            days.forEach { day ->
                val chosen = day == chosenDay
                val mark = marks[day] ?: DayMarks(0, false, false, false)
                val unread = day.dayOfWeek.value < 6 && coverage[day] == WeekCoverage.UNREAD
                val label = buildString {
                    append(dateLabel(day))
                    if (day == today) append(", ").append(t(R.string.today))
                    if (unread) append(", ").append(t(R.string.timetable_not_loaded))
                    else {
                        if (mark.cancelled) append(", ").append(t(R.string.cancelled))
                        if (mark.substitution) append(", ").append(t(R.string.substitution))
                        if (mark.exam) append(", ").append(t(R.string.exam))
                        if (mark.entries > 0) append(", ").append(tp(R.plurals.entries_count, mark.entries, mark.entries))
                    }
                }
                val ink = if (chosen) scheme.surface else scheme.onSurface
                val muted = if (chosen) scheme.surface else scheme.onSurfaceVariant
                val shape = RoundedCornerShape(14.dp)
                val weekday = day.dayOfWeek.getDisplayName(java.time.format.TextStyle.SHORT, AppLanguage.formatLocale()).take(2)
                val dayColor = if (day == today && !chosen) scheme.primary else muted
                val numberColor = if (day == today && !chosen) scheme.primary else ink
                Column(Modifier.weight(1f).heightIn(min = 48.dp)
                    .alpha(if (day < today && !chosen) 0.55f else 1f)
                    .clip(shape)
                    .selectable(chosen, onClick = { onPick(day) }, role = Role.Tab)
                    .clearAndSetSemantics { contentDescription = label; this.selected = chosen; customActions = actions }
                    .background(if (chosen) scheme.onSurface else scheme.surface)
                    .then(if (day == today && !chosen) Modifier.border(1.5.dp, scheme.primary, shape) else Modifier)
                    .padding(vertical = 4.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    if (oneLine) Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(weekday, style = MaterialTheme.typography.labelMedium, color = dayColor, maxLines = 1, softWrap = false)
                        Text(day.dayOfMonth.toString(), style = TimeStyle.copy(fontSize = 16.sp, lineHeight = 20.sp), color = numberColor, maxLines = 1, softWrap = false,
                            modifier = Modifier.padding(start = 4.dp))
                    } else {
                        Text(weekday, style = MaterialTheme.typography.labelSmall.copy(lineHeight = 13.sp), color = dayColor, maxLines = 1, softWrap = false)
                        Text(day.dayOfMonth.toString(), style = TimeStyle.copy(fontSize = 14.sp, lineHeight = 17.sp), color = numberColor, maxLines = 1, softWrap = false)
                    }
                    Row(Modifier.padding(top = 3.dp).height(7.dp), horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) {
                        val amber = if (chosen) Color(0xFFF0B45A) else s.warning
                        val red = if (chosen) Color(0xFFFF8C8C) else scheme.error
                        when {
                            unread -> Box(Modifier.size(6.dp).border(1.5.dp, if (chosen) scheme.surface else s.warning, CircleShape))
                            mark.entries == 0 -> Unit
                            else -> {
                                if (mark.substitution) Box(Modifier.size(6.dp).background(amber, CircleShape))
                                if (mark.cancelled) Box(Modifier.size(6.dp).background(red, CircleShape))
                                if (mark.exam) Box(Modifier.size(6.dp).rotate(45f).background(amber, RoundedCornerShape(1.5.dp)))
                                if (!mark.substitution && !mark.cancelled && !mark.exam) Box(Modifier.size(5.dp).background(ink.copy(alpha = if (chosen) 0.45f else 0.22f), CircleShape))
                            }
                        }
                    }
                }
            }
        }
    }
    }
}
