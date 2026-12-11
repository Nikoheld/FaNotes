package ch.fasrv.fanotes.companion

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.Hyphens
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.time.ZoneId

/*
 * Shared parts of the December 2026 redesign ("more like now, but better"). Every tab builds from these, so the
 * hero card, chips, badges, the day band, change rows, tiles and sideways rows look the same everywhere.
 * Spec: android/companion/docs/redesign-2026-12/. The rules behind them are in KantiKitLogic.kt.
 */

/** The hero's big clock: condensed, tabular, larger than displayLarge. */
val HeroClockStyle = KantiTypography.displayLarge.copy(fontSize = 64.sp, lineHeight = 64.sp, letterSpacing = (-1.6).sp)
/** The hero's second number (room, points): condensed, accent. */
val HeroAsideStyle = KantiTypography.displayLarge.copy(fontSize = 40.sp, lineHeight = 42.sp, letterSpacing = (-0.6).sp)
/** Big numbers inside tiles (departure, absence points). */
val TileNumberStyle = KantiTypography.displayLarge.copy(fontSize = 36.sp, lineHeight = 38.sp, letterSpacing = (-0.8).sp)
/** Values of a [StatStrip] cell. */
val StatValueStyle = TimeStyle.copy(fontSize = 22.sp, lineHeight = 26.sp, letterSpacing = (-0.3).sp)

/** Foreground and soft background of a tone. */
@Composable
fun kitToneColors(tone: KitTone): Pair<Color, Color> {
    val s = LocalCompanionSemantics.current
    val scheme = MaterialTheme.colorScheme
    return when (tone) {
        KitTone.Accent -> scheme.primary to scheme.primaryContainer
        KitTone.Warning -> s.warning to s.warningSoft
        KitTone.Danger -> scheme.error to s.dangerSoft
        KitTone.Success -> s.success to s.successSoft
        KitTone.Neutral -> scheme.onSurfaceVariant to s.sunken
    }
}

/** Text on a filled [color]: white on dark colours, ink on light ones (the dark themes' light accents). */
fun onFilled(color: Color): Color = if (color.luminance() > 0.45f) Color(0xFF0C1720) else Color.White

// ---------------------------------------------------------------------------------------------
// Hero card

/** The one prominent card of a screen: accent-soft surface, 28 dp corners. [onClick] null = not clickable. */
@Composable
fun HeroCard(modifier: Modifier = Modifier, onClick: (() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val shape = MaterialTheme.shapes.extraLarge
    val border = if (s.snow) Modifier.border(1.dp, scheme.primary.copy(alpha = 0.16f), shape) else Modifier
    val body: @Composable () -> Unit = { Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 16.dp), content = content) }
    if (onClick != null) Surface(onClick = onClick, color = scheme.primaryContainer, shape = shape, modifier = modifier.fillMaxWidth().then(border), content = body)
    else Surface(color = scheme.primaryContainer, shape = shape, modifier = modifier.fillMaxWidth().then(border), content = body)
}

/** Leading mark of a [HeroLabel]: a live dot (something is next today), an icon, or nothing. */
sealed interface HeroLead {
    data object None : HeroLead
    data object Live : HeroLead
    data class Glyph(val icon: ImageVector) : HeroLead
}

/** The hero's first line: accent label on the left, a chip (countdown, count) on the right. */
@Composable
fun HeroLabel(text: String, lead: HeroLead = HeroLead.None, modifier: Modifier = Modifier, trailing: (@Composable () -> Unit)? = null) {
    val accent = MaterialTheme.colorScheme.primary
    Row(modifier.fillMaxWidth().heightIn(min = 28.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        when (lead) {
            HeroLead.Live -> Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size(16.dp).background(accent.copy(alpha = 0.22f), CircleShape))
                Box(Modifier.size(8.dp).background(accent, CircleShape))
            }
            is HeroLead.Glyph -> Icon(lead.icon, null, Modifier.size(16.dp), tint = accent)
            HeroLead.None -> Unit
        }
        Text(text, style = MaterialTheme.typography.labelLarge, color = accent, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        trailing?.invoke()
    }
}

/** A labelled second number on the right of the hero ("Raum / 201"). Long values get a smaller size so they never push the clock off. */
@Composable
fun HeroAside(label: String, value: String, modifier: Modifier = Modifier, color: Color = MaterialTheme.colorScheme.primary) {
    Column(modifier.semantics(mergeDescendants = true) {}, horizontalAlignment = Alignment.End) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
        val style = if (value.length <= 5) HeroAsideStyle else HeroAsideStyle.copy(fontSize = 28.sp, lineHeight = 32.sp)
        Text(value, style = style, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

// ---------------------------------------------------------------------------------------------
// Chips and badges

enum class ChipStyle { Filled, Soft, Outline }

/**
 * Pill with one short text. Filled: the countdown or a key count on a hero ("in 12 Min.", "1 neue Note"). Soft: badges in
 * rows ("in 3 Tagen", "+0,5"). Outline: a quiet hero chip ("Mittwoch").
 */
@Composable
fun KitChip(text: String, tone: KitTone = KitTone.Accent, style: ChipStyle = ChipStyle.Filled, modifier: Modifier = Modifier) {
    val (strong, soft) = kitToneColors(tone)
    val scheme = MaterialTheme.colorScheme
    val (bg, fg) = when (style) {
        ChipStyle.Filled -> strong to onFilled(strong)
        ChipStyle.Soft -> soft to strong
        ChipStyle.Outline -> Color.Transparent to scheme.onSurface
    }
    val big = style != ChipStyle.Soft
    val shape = CircleShape
    Text(text, style = MaterialTheme.typography.labelLarge.copy(fontSize = if (big) 15.sp else 13.sp, lineHeight = if (big) 20.sp else 18.sp, fontWeight = FontWeight.Bold),
        color = fg, maxLines = 1, softWrap = false,
        modifier = modifier.clip(shape).background(bg, shape)
            .then(if (style == ChipStyle.Outline) Modifier.border(1.5.dp, scheme.outline, shape) else Modifier)
            .padding(horizontal = if (big) 12.dp else 10.dp, vertical = if (big) 4.dp else 3.dp))
}

/** "heute", "morgen", "in 3 Tagen", "1 Tag zu spät" or a short date. */
fun urgencyText(day: LocalDate, today: LocalDate): String {
    val u = urgencyOf(day, today)
    return when (u.kind) {
        UrgencyKind.Overdue -> tp(R.plurals.urgency_late, -u.days, -u.days)
        UrgencyKind.Today -> t(R.string.urgency_today)
        UrgencyKind.Tomorrow -> t(R.string.urgency_tomorrow)
        UrgencyKind.InDays -> tp(R.plurals.urgency_in_days, u.days, u.days)
        UrgencyKind.Later -> formatSchoolDate(day, if (day.year == today.year) "d MMM" else "d MMM yy")
    }
}

@Composable
fun UrgencyBadge(day: LocalDate, today: LocalDate, exam: Boolean = false, modifier: Modifier = Modifier) {
    KitChip(urgencyText(day, today), urgencyTone(urgencyOf(day, today), exam), ChipStyle.Soft, modifier)
}

// ---------------------------------------------------------------------------------------------
// Rows inside a hero, checkbox

/** A white row inside a hero: a task due in this lesson, a note that fits it. */
@Composable
fun PrepRow(title: String, subtitle: String, modifier: Modifier = Modifier, done: Boolean = false, onClick: (() -> Unit)? = null, trailing: (@Composable () -> Unit)? = null, leading: @Composable () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Row(modifier.fillMaxWidth().clip(MaterialTheme.shapes.medium).background(scheme.surface)
        .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
        .heightIn(min = 56.dp).padding(start = 2.dp, end = 12.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        leading()
        Column(Modifier.weight(1f).padding(start = 4.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall.copy(fontSize = 15.sp), maxLines = 2, overflow = TextOverflow.Ellipsis,
                color = if (done) scheme.onSurfaceVariant else scheme.onSurface, textDecoration = if (done) TextDecoration.LineThrough else null)
            if (subtitle.isNotBlank()) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        trailing?.invoke()
    }
}

/** Rounded-square checkbox with a 48 dp touch target. */
@Composable
fun KitCheckbox(checked: Boolean, description: String, onToggle: () -> Unit, error: Boolean = false) {
    val scheme = MaterialTheme.colorScheme
    val haptic = LocalHapticFeedback.current
    Box(Modifier.size(48.dp).toggleable(checked, role = Role.Checkbox, onValueChange = {
        haptic.performHapticFeedback(if (checked) HapticFeedbackType.ToggleOff else HapticFeedbackType.ToggleOn)
        onToggle()
    }).semantics { contentDescription = description }, contentAlignment = Alignment.Center) {
        val shape = RoundedCornerShape(7.dp)
        Box(Modifier.size(22.dp).then(if (checked) Modifier.background(scheme.primary, shape) else Modifier.border(2.dp, if (error) scheme.error else scheme.outline, shape)),
            contentAlignment = Alignment.Center) {
            if (checked) Icon(Icons.Outlined.Check, null, Modifier.size(16.dp), tint = scheme.onPrimary)
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Day band

/**
 * The day as labelled segments: time and short subject under each one. Past lessons are greyed, the focus lesson is raised,
 * a substitution is amber, a cancelled lesson is hatched and struck through; a red now tick stands between two lessons.
 * Times are dropped when a segment is too narrow for them (small phones, large fonts); the short names stay.
 */
@Composable
fun KitDayBand(band: DayBandModel, modifier: Modifier = Modifier, onSegment: ((Int) -> Unit)? = null) {
    if (band.segments.isEmpty()) return
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val gap = 4.dp
    val description = tp(R.plurals.day_band, band.segments.size, band.segments.size, band.segments.count { it.state == SegmentState.Past }) +
        band.segments.joinToString("") { seg ->
            val change = when (seg.change) {
                SegmentChange.Cancelled -> ", " + t(R.string.cancelled)
                SegmentChange.Substitution -> ", " + t(R.string.substitution)
                SegmentChange.Changed -> ", " + t(R.string.lesson_changed)
                SegmentChange.None -> ""
            }
            ". ${seg.start} ${seg.title}$change"
        } + (band.nowBefore?.let { ". " + t(R.string.a11y_now_between, band.segments[it].start) } ?: "")
    BoxWithConstraints(modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = description }) {
        val n = band.segments.size
        val segWidth = (maxWidth - gap * (n - 1)) / n
        val fontScale = LocalDensity.current.fontScale
        val showTimes = segWidth >= 33.dp * fontScale
        val danger = scheme.error
        val nowBefore = band.nowBefore
        Column(Modifier.fillMaxWidth()) {
            Row(Modifier.fillMaxWidth().height(24.dp).drawWithContent {
                drawContent()
                if (nowBefore != null) {
                    val gapPx = gap.toPx()
                    val w = (size.width - gapPx * (n - 1)) / n
                    val x = nowBefore * (w + gapPx) - gapPx / 2f
                    drawRoundRect(danger, Offset(x - 1.dp.toPx(), 2.dp.toPx()), Size(2.dp.toPx(), size.height - 2.dp.toPx()), CornerRadius(1.dp.toPx()))
                    drawCircle(danger, 4.dp.toPx(), Offset(x, 4.dp.toPx()))
                }
            }, horizontalArrangement = Arrangement.spacedBy(gap), verticalAlignment = Alignment.Bottom) {
                band.segments.forEachIndexed { index, seg ->
                    val focus = seg.state == SegmentState.Focus
                    val color = when {
                        focus -> scheme.primary
                        seg.change == SegmentChange.Substitution || seg.change == SegmentChange.Changed -> s.warning.copy(alpha = 0.45f)
                        seg.state == SegmentState.Past -> scheme.onSurface.copy(alpha = 0.32f)
                        else -> scheme.onSurface.copy(alpha = 0.10f)
                    }
                    val shape = RoundedCornerShape(if (focus) 6.dp else 4.dp)
                    val bar = Modifier.weight(1f).height(if (focus) 16.dp else 8.dp)
                    if (seg.change == SegmentChange.Cancelled && !focus) Box(bar.clip(shape).hatched(danger).border(1.5.dp, danger, shape))
                    else Box(bar.background(color, shape))
                }
            }
            Row(Modifier.fillMaxWidth().padding(top = 5.dp), horizontalArrangement = Arrangement.spacedBy(gap)) {
                band.segments.forEachIndexed { index, seg ->
                    val focus = seg.state == SegmentState.Focus
                    val past = seg.state == SegmentState.Past
                    val tint = when {
                        focus -> scheme.primary
                        seg.change == SegmentChange.Cancelled -> danger
                        seg.change == SegmentChange.Substitution || seg.change == SegmentChange.Changed -> s.warning
                        else -> null
                    }
                    val strike = if (seg.change == SegmentChange.Cancelled) TextDecoration.LineThrough else null
                    val fade = if (past && !focus) 0.6f else 1f
                    Column(Modifier.weight(1f).then(if (onSegment != null) Modifier.clickable { onSegment(index) } else Modifier), horizontalAlignment = Alignment.CenterHorizontally) {
                        if (showTimes) Text(seg.start, style = TimeSmallStyle.copy(fontSize = 11.5.sp, lineHeight = 13.sp, fontWeight = if (focus) FontWeight.Bold else FontWeight.SemiBold),
                            color = (tint ?: scheme.onSurfaceVariant).copy(alpha = fade), textDecoration = strike, maxLines = 1, softWrap = false, overflow = TextOverflow.Clip)
                        Text(seg.short, style = MaterialTheme.typography.labelMedium.copy(fontSize = 12.sp, lineHeight = 15.sp, fontWeight = FontWeight.SemiBold),
                            color = (tint ?: scheme.onSurface).copy(alpha = fade), textDecoration = strike, maxLines = 1, softWrap = false, overflow = TextOverflow.Clip)
                    }
                }
            }
        }
    }
}

/** Red diagonal hatching for cancelled segments. */
private fun Modifier.hatched(color: Color): Modifier = drawBehind {
    val step = 5.dp.toPx()
    val stroke = 2.dp.toPx()
    var x = -size.height
    while (x < size.width) {
        drawLine(color.copy(alpha = 0.9f), Offset(x, size.height), Offset(x + size.height, 0f), stroke)
        x += step
    }
}

/** "Lektion 3 von 7" left, "Schluss 14:55" right, numbers in bold. */
@Composable
fun BandFooter(left: AnnotatedString, right: AnnotatedString, modifier: Modifier = Modifier) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(left, style = MaterialTheme.typography.bodySmall, color = muted, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(right, style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1, modifier = Modifier.padding(start = 8.dp))
    }
}

/** [text] with every occurrence of [bold] set semibold in the ink colour (numbers inside a muted line). */
@Composable
fun boldParts(text: String, vararg bold: String): AnnotatedString {
    val ink = MaterialTheme.colorScheme.onSurface
    return buildAnnotatedString {
        var rest = text
        val parts = bold.filter { it.isNotBlank() }
        while (rest.isNotEmpty()) {
            val hit = parts.mapNotNull { p -> rest.indexOf(p).takeIf { it >= 0 }?.let { it to p } }.minByOrNull { it.first }
            if (hit == null) { append(rest); break }
            append(rest.substring(0, hit.first))
            withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = ink)) { append(hit.second) }
            rest = rest.substring(hit.first + hit.second.length)
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Change strip

/** One card of change rows (substitutions, cancellations, absent teachers). Rows are separated by hairlines. */
@Composable
fun ChangeStrip(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surface, shape = MaterialTheme.shapes.large, modifier = modifier.fillMaxWidth()) {
        androidx.compose.runtime.CompositionLocalProvider(LocalInGroup provides true) { Column(content = content) }
    }
}

/**
 * A change row: tinted icon tile, a bold lead ("10:40 Physik"), a muted rest ("· Vertretung durch S. Huber"), an optional
 * chevron. [expanded] lets the rest wrap in full (absent teachers).
 */
@Composable
fun ChangeRow(icon: ImageVector, tone: KitTone, lead: String, rest: String, modifier: Modifier = Modifier, chevron: Boolean = false, expanded: Boolean = false,
              description: String? = null, onClick: (() -> Unit)? = null) {
    val scheme = MaterialTheme.colorScheme
    val (strong, soft) = kitToneColors(tone)
    Row(modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
        .then(if (description != null) Modifier.clearAndSetSemantics { contentDescription = description } else Modifier.semantics(mergeDescendants = true) {})
        .heightIn(min = 52.dp).padding(start = 12.dp, end = 14.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.size(32.dp).background(soft, RoundedCornerShape(10.dp)), contentAlignment = Alignment.Center) { Icon(icon, null, Modifier.size(18.dp), tint = strong) }
        val text = buildAnnotatedString {
            withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = scheme.onSurface)) { append(lead) }
            if (rest.isNotBlank()) withStyle(SpanStyle(color = scheme.onSurfaceVariant)) { append(" · "); append(rest) }
        }
        Text(text, style = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp, lineHeight = 19.sp), modifier = Modifier.weight(1f),
            maxLines = if (expanded) Int.MAX_VALUE else if (chevron) 1 else 2, overflow = TextOverflow.Ellipsis)
        if (chevron) Icon(Icons.Outlined.ChevronRight, null, Modifier.size(18.dp).then(if (expanded) Modifier.graphicsRotate(90f) else Modifier), tint = scheme.onSurfaceVariant)
    }
}

private fun Modifier.graphicsRotate(degrees: Float): Modifier = this.graphicsLayer { rotationZ = degrees }

// ---------------------------------------------------------------------------------------------
// Stat strip, compact tile, sideways row, date tile

data class StatCell(val value: String, val label: String, val description: String, val valueColor: Color? = null, val onClick: (() -> Unit)? = null)

/** Two to four numbers in one slim card, split by hairlines ("11 Fächer | +3,5 Pluspunkte | 6 Absenzpunkte übrig"). */
@Composable
fun StatStrip(cells: List<StatCell>, modifier: Modifier = Modifier) {
    if (cells.isEmpty()) return
    val scheme = MaterialTheme.colorScheme
    val line = LocalCompanionSemantics.current.hairline
    Surface(color = scheme.surface, shape = MaterialTheme.shapes.large, modifier = modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            cells.forEachIndexed { index, cell ->
                if (index > 0) Box(Modifier.width(1.dp).fillMaxHeight().background(line))
                Column(Modifier.weight(1f).fillMaxHeight()
                    .then(if (cell.onClick != null) Modifier.clickable(role = Role.Button, onClick = cell.onClick) else Modifier)
                    .clearAndSetSemantics { contentDescription = cell.description }
                    .heightIn(min = 56.dp).padding(start = 14.dp, end = 6.dp, top = 10.dp, bottom = 10.dp)) {
                    Text(cell.value, style = StatValueStyle, color = cell.valueColor ?: scheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    // Long German words ("Absenzpunkte") hyphenate instead of breaking mid-word at large font sizes.
                    Text(cell.label, style = MaterialTheme.typography.labelMedium.copy(fontSize = 12.5.sp, hyphens = Hyphens.Auto, lineBreak = LineBreak.Paragraph), color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(top = 2.dp))
                }
            }
        }
    }
}

/** A half-width tile with an accent label row ("Mensa · Woche") and free content below. */
@Composable
fun CompactTile(icon: ImageVector, label: String, modifier: Modifier = Modifier, aside: String = "", description: String? = null, onClick: (() -> Unit)? = null,
                content: @Composable ColumnScope.() -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Surface(color = scheme.surface, shape = MaterialTheme.shapes.large, modifier = modifier) {
        Column(Modifier.fillMaxSize()
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .then(if (description != null) Modifier.clearAndSetSemantics { contentDescription = description } else Modifier)
            .padding(start = 14.dp, end = 14.dp, top = 13.dp, bottom = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(icon, null, Modifier.size(16.dp), tint = scheme.primary)
                Text(label, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = scheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f))
                if (aside.isNotBlank()) Text(aside, style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant, maxLines = 1)
            }
            content()
        }
    }
}

/** Muted last line of a tile, pushed to the bottom. */
@Composable
fun ColumnScope.TileFoot(text: AnnotatedString, maxLines: Int = 3) {
    Spacer(Modifier.weight(1f).heightIn(min = 8.dp))
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = maxLines, overflow = TextOverflow.Ellipsis)
}

data class SidewaysItem(val key: String, val icon: ImageVector, val title: String, val subtitle: String, val onClick: () -> Unit)

/**
 * Items that scroll sideways and run to the right screen edge, so the cut-off last one shows there is more. Must sit in a
 * page with [Space.page] horizontal padding.
 */
@Composable
fun SidewaysRow(items: List<SidewaysItem>, modifier: Modifier = Modifier) {
    val bleed = Space.page
    LazyRow(modifier.fillMaxWidth().layout { measurable, constraints ->
        val extra = bleed.roundToPx()
        val placeable = measurable.measure(constraints.copy(minWidth = constraints.maxWidth + extra, maxWidth = constraints.maxWidth + extra))
        layout(constraints.maxWidth, placeable.height) { placeable.place(0, 0) }
    }, horizontalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(end = bleed)) {
        items(items, key = { it.key }) { item -> SidewaysChip(item) }
    }
}

@Composable
private fun SidewaysChip(item: SidewaysItem) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    Surface(onClick = item.onClick, color = scheme.surface, shape = RoundedCornerShape(18.dp), modifier = Modifier.widthIn(max = 240.dp)) {
        Row(Modifier.heightIn(min = 52.dp).padding(start = 10.dp, end = 14.dp, top = 9.dp, bottom = 9.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(Modifier.size(34.dp).background(s.sunken, RoundedCornerShape(10.dp)), contentAlignment = Alignment.Center) {
                Icon(item.icon, null, Modifier.size(18.dp), tint = scheme.onSurfaceVariant)
            }
            Column(Modifier.widthIn(max = 180.dp)) {
                Text(item.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (item.subtitle.isNotBlank()) Text(item.subtitle, style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.5.sp, lineHeight = 16.sp),
                    color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** A small square with a number over a short word: "24 / Nov.", "Mo / 14". [strong] fills it with ink (selected day). */
@Composable
fun DateTile(top: String, bottom: String, modifier: Modifier = Modifier, strong: Boolean = false, size: Dp = 44.dp) {
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val bg = if (strong) scheme.onSurface else s.sunken
    val fg = if (strong) scheme.surface else scheme.onSurface
    Column(modifier.widthIn(min = size).heightIn(min = size).background(bg, RoundedCornerShape(12.dp)).padding(horizontal = 4.dp, vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Text(top, style = TimeStyle, color = fg, maxLines = 1)
        Text(bottom, style = MaterialTheme.typography.labelSmall.copy(fontSize = 11.sp, fontWeight = FontWeight.Medium), color = if (strong) fg.copy(alpha = 0.75f) else scheme.onSurfaceVariant, maxLines = 1)
    }
}

/** "vor 1 Std.", "gestern", "Montag", "4. Dez." for a note's last edit. */
fun editAgoText(modifiedMs: Long, nowMs: Long, zone: ZoneId = ZoneId.systemDefault()): String {
    val ago = editAgo(modifiedMs, nowMs, zone)
    return when (ago.kind) {
        EditAgoKind.JustNow -> t(R.string.edit_just_now)
        EditAgoKind.Minutes -> t(R.string.edit_minutes_ago, ago.amount.toInt())
        EditAgoKind.Hours -> t(R.string.edit_hours_ago, ago.amount.toInt().coerceAtLeast(1))
        EditAgoKind.TodayAt -> t(R.string.edit_today_at, formatSchoolStamp(ago.at, "HH:mm"))
        EditAgoKind.Yesterday -> t(R.string.edit_yesterday)
        EditAgoKind.Weekday -> formatSchoolDate(ago.at.toLocalDate(), "EEEE")
        EditAgoKind.Date -> formatSchoolDate(ago.at.toLocalDate(), "d MMM")
    }
}
