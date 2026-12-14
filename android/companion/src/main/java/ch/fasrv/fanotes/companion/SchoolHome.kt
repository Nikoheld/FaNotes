package ch.fasrv.fanotes.companion

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Assignment
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ch.fasrv.fanotes.commute.boardFocus
import ch.fasrv.fanotes.commute.isoClock
import ch.fasrv.fanotes.commute.routeTitle
import ch.fasrv.fanotes.schulnetz.*
import java.time.LocalDate
import java.time.ZoneId

// The overview of Schule: who you are, the promotion hero, tiles that answer, and the rows that are not a tile.

/** The sync state as one short word and its tone, for the chip next to the name. */
@Composable
fun schoolStatus(model: CompanionModel, online: Boolean, fetched: Boolean): Pair<String, KitTone> = when {
    model.link.needsReauth -> t(R.string.school_status_sign_in) to KitTone.Warning
    !online && fetched -> t(R.string.school_status_offline) to KitTone.Neutral
    model.link.linked -> t(R.string.school_status_current) to KitTone.Success
    fetched -> t(R.string.school_status_cached) to KitTone.Neutral
    else -> t(R.string.school_status_none) to KitTone.Neutral
}

@Composable
fun SchoolProfileRow(profile: SchoolProfile?, status: String, tone: KitTone, description: String) {
    val scheme = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        val initials = listOfNotNull(profile?.firstName?.firstOrNull(), profile?.lastName?.firstOrNull()).joinToString("").uppercase()
        Box(Modifier.size(52.dp).background(scheme.primary, CircleShape), contentAlignment = Alignment.Center) {
            if (initials.isNotBlank()) Text(initials, style = MaterialTheme.typography.titleLarge, color = scheme.onPrimary)
            else Icon(Icons.Outlined.School, null, tint = scheme.onPrimary)
        }
        Column(Modifier.weight(1f)) {
            val name = profile?.displayName?.ifBlank { t(R.string.your_school_in_one_place) } ?: t(R.string.your_school_in_one_place)
            Text(name, style = MaterialTheme.typography.headlineSmall, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
            if (!profile?.className.isNullOrBlank()) Text(t(R.string.school_class, profile!!.className), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, maxLines = 1)
        }
        KitChip(status, tone, ChipStyle.Soft, Modifier.semantics { contentDescription = description })
    }
}

/** One number of the hero: value over a short label. */
@Composable
private fun HeroStat(value: String, label: String, color: Color) {
    Column(Modifier.semantics(mergeDescendants = true) {}) {
        Text(value, style = HeroAsideStyle.copy(fontSize = 32.sp, lineHeight = 36.sp), color = color, maxLines = 1)
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
    }
}

/** The 3 to 6 scale with one dot per subject; averages below 4 are red. */
@Composable
fun GradeScale(averages: List<Double>, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val track = scheme.onSurface.copy(alpha = 0.10f)
    val low = scheme.error.copy(alpha = 0.35f)
    val tick = scheme.onSurfaceVariant
    val accent = scheme.primary
    val danger = scheme.error
    val description = t(R.string.school_scale_description)
    Column(modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = description }) {
        Canvas(Modifier.fillMaxWidth().height(18.dp)) {
            val h = 6.dp.toPx()
            val y = (size.height - h) / 2
            val corner = CornerRadius(h / 2)
            drawRoundRect(track, Offset(0f, y), Size(size.width, h), corner)
            drawRoundRect(low, Offset(0f, y), Size(size.width / 3, h), corner)
            drawRect(tick, Offset(size.width / 3 - 1.dp.toPx(), 1.dp.toPx()), Size(2.dp.toPx(), size.height - 2.dp.toPx()))
            averages.forEach { value ->
                val x = ((value.coerceIn(3.0, 6.0) - 3.0) / 3.0).toFloat() * size.width
                drawCircle(if (value < 4.0) danger else accent, 5.dp.toPx(), Offset(x, size.height / 2))
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 2.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            listOf("3", "4", "5", "6").forEach { Text(it, style = TimeSmallStyle, color = scheme.onSurfaceVariant) }
        }
    }
}

/** The hero: overall average, Pluspunkte, subjects under 4, the scale and the one thing to fix. */
@Composable
fun SchoolHero(model: CompanionModel, group: GradeGroup, onClick: () -> Unit) {
    val official = group.courses
    val scheme = MaterialTheme.colorScheme
    val s = LocalCompanionSemantics.current
    val average = remember(official) { overallAverage(official) } ?: return
    val totals = remember(official) { promotionTotals(official) }
    val below = remember(official) { belowFour(official).size }
    val dots = remember(official) { activeCourses(official).filter { !isSportCourse(it.label) }.mapNotNull { it.average } }
    val outlook = remember(official) { weakestCourse(official) }
    HeroCard(onClick = onClick) {
        HeroLabel(listOf(group.label, t(R.string.overall_average)).filter { it.isNotBlank() }.joinToString(" · "))
        FlowRow(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.Bottom) {
            Text(uiAverage(average), style = HeroClockStyle, maxLines = 1)
            if (model.desk.showPluspunkte && group.rule?.countsPoints == true) HeroStat(uiPlus(totals.total), t(R.string.promotion_points_2), if (totals.total >= 0) s.success else scheme.error)
            HeroStat("$below", t(R.string.school_below_four_label), if (below > 0) scheme.error else s.success)
        }
        PromotionLines(model, group)
        if (dots.isNotEmpty()) GradeScale(dots, Modifier.padding(top = 14.dp))
        if (outlook != null) {
            val name = courseAlias(outlook.course.label, model.desk.courseAliases)
            val mark = uiAverage(outlook.course.average)
            val needed = outlook.needed?.takeIf { outlook.achievable }?.let { localizedNumber(fixedMark(it, 1)) }
            val text = if (needed != null) t(R.string.school_outlook_needed, name, mark, needed) else t(R.string.school_outlook_lost, name, mark)
            Row(Modifier.padding(top = 14.dp).fillMaxWidth().clip(MaterialTheme.shapes.medium).background(scheme.surface).padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Icon(Icons.Outlined.WarningAmber, null, Modifier.size(20.dp), tint = s.warning)
                Text(boldParts(text, "$name $mark"), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            }
        }
    }
}

/** Big number and small unit side by side, the way tiles show "4,32 Schnitt"; the unit moves under the number when both don't fit. */
@Composable
private fun TileNumber(number: String, unit: String) {
    FlowRow(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), itemVerticalAlignment = Alignment.Bottom) {
        Text(number, style = TileNumberStyle, maxLines = 1)
        Text(unit, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(bottom = 4.dp))
    }
}

@Composable
private fun TileTitle(text: String) = Text(text, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 6.dp))

@Composable
private fun TileLine(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp))

private fun latestGrade(grades: List<SchoolGrade>): SchoolGrade? =
    grades.filter { it.mark != null }.maxWithOrNull(compareBy<SchoolGrade> { parseDisplayDate(it.date) ?: LocalDate.MIN })

/** The next exam that has a date, the same pool the Prüfungen page lists. */
internal fun nextExam(snapshot: SchulnetzSnapshot, today: LocalDate): Pair<AgendaEvent, LocalDate>? =
    (snapshot.exams + snapshot.events.filter { it.isExamLike() }).distinctBy(::lessonTargetId)
        .mapNotNull { event -> if (!examHasDate(event.start)) null else parseDisplayDate(event.start)?.takeIf { it >= today }?.let { event to it } }
        .minWithOrNull(compareBy<Pair<AgendaEvent, LocalDate>> { it.second }.thenBy { it.first.start })

/** The tiles of the overview, two per row; a tile that has nothing to say is not drawn. */
@Composable
fun SchoolTiles(model: CompanionModel, official: List<CourseSummary>, fetched: Boolean) {
    val today = rememberSchoolToday()
    val snapshot = model.snapshot
    val tiles = mutableListOf<@Composable (Modifier) -> Unit>()

    // Noten
    tiles += { m ->
        val groups = remember(official, model.connections) { model.gradeGroups(official).filter { overallAverage(it.courses) != null } }
        val average = remember(groups) { groups.singleOrNull()?.let { overallAverage(it.courses) } }
        val perSchool = if (groups.size > 1) groups.map { "${it.label} ${uiAverage(overallAverage(it.courses))}" } else emptyList()
        val latest = remember(snapshot.grades) { latestGrade(snapshot.grades) }
        val subjects = official.size
        val desc = listOfNotNull(t(R.string.grades), average?.let { "${uiAverage(it)} ${t(R.string.school_average_short)}" } ?: perSchool.joinToString(", ").ifBlank { null }, latest?.let { t(R.string.school_new_grade, shownText(cleanSchulnetzText(it.title))) }).joinToString(", ")
        CompactTile(Icons.Outlined.Insights, t(R.string.grades), m, aside = if (!fetched || subjects == 0) "" else if (LocalDensity.current.fontScale > 1.15f) "$subjects" else "$subjects ${t(R.string.tile_subjects)}", description = desc, onClick = { model.navigate(Page.Grades) }) {
            if (average != null) TileNumber(uiAverage(average), t(R.string.school_average_short))
            else if (perSchool.isNotEmpty()) perSchool.forEach { TileTitle(it) }
            else TileLine(t(R.string.school_no_grades))
            if (latest != null) TileFoot(AnnotatedString(t(R.string.school_new_grade, shownText(cleanSchulnetzText(latest.title)))))
        }
    }

    // Prüfungen
    tiles += { m ->
        val next = remember(snapshot, today) { nextExam(snapshot, today) }
        val count = remember(snapshot.exams, snapshot.events) { (snapshot.exams + snapshot.events.filter { it.isExamLike() }).distinctBy(::lessonTargetId).size }
        val whenText = next?.let { (event, day) ->
            val head = t(R.string.school_exam_when, formatSchoolDate(day, "EEEE"), eventClock(event)).trimEnd(',', ' ')
            val room = cleanSchulnetzText(event.room)
            if (room.isBlank()) head else t(R.string.school_exam_room, head, room).replace(" · ", "\u00A0· ")
        }
        val title = next?.let { preferredEventTitle(it.first) }
        val desc = listOfNotNull(t(R.string.exams), title, whenText, next?.let { urgencyText(it.second, today) }).joinToString(", ")
        CompactTile(Icons.AutoMirrored.Outlined.Assignment, t(R.string.exams), m, aside = if (fetched) "$count" else "", description = desc, onClick = { model.navigate(Page.Exams) }) {
            if (next != null) {
                TileTitle(title.orEmpty())
                TileLine(whenText.orEmpty())
                Spacer(Modifier.weight(1f).heightIn(min = 8.dp))
                Row { UrgencyBadge(next.second, today, exam = true) }
            } else TileLine(t(R.string.school_no_exams))
        }
    }

    // Absenzen
    tiles += { m ->
        val tally = remember(snapshot) { model.absencePoints() }
        val open = remember(snapshot.absences) { snapshot.absences.filter { it.isOpen() } }
        val deadline = remember(open) { open.filter { !it.excused && it.excuseUntil.isNotBlank() }.minByOrNull { parseDisplayDate(it.excuseUntil) ?: LocalDate.MAX } }
        val deadlineText = deadline?.let { d -> t(R.string.school_excuse_by, parseDisplayDate(d.excuseUntil)?.let { formatSchoolDate(it, "EEE") } ?: d.excuseUntil) }
        val remaining = tally.remaining
        val quota = tally.quota
        val openText = if (open.isNotEmpty()) tp(R.plurals.school_open_reports, open.size, open.size) else ""
        val desc = listOfNotNull(t(R.string.absences), remaining?.let { "${uiPoints(it)} ${tp(R.plurals.school_points_left_label, if (it == 1.0) 1 else 2)}" }, openText.ifBlank { null }, deadlineText).joinToString(", ")
        CompactTile(Icons.Outlined.EventBusy, t(R.string.absences), m, aside = quota?.let { t(R.string.school_of_quota, uiPoints(it)) }.orEmpty(), description = desc, onClick = { model.navigate(Page.Absences) }) {
            if (remaining != null) {
                TileNumber(uiPoints(remaining), tp(R.plurals.school_points_left_label, if (remaining == 1.0) 1 else 2))
                if (openText.isNotBlank()) TileLine(openText)
            } else TileLine(openText.ifBlank { t(R.string.no_absences_to_show) })
            if (deadlineText != null) { Spacer(Modifier.weight(1f).heightIn(min = 8.dp)); Row { KitChip(deadlineText, KitTone.Danger, ChipStyle.Soft) } }
        }
    }

    // Aktuelles
    tiles += { m ->
        val total = snapshot.messages.size + snapshot.startMessages.size
        val message = snapshot.messages.firstOrNull()
        val headline = message?.let { shownText(messageHeadline(it.title, it.body)).ifBlank { t(R.string.school_message) } } ?: snapshot.startMessages.firstOrNull()?.let { cleanSchulnetzText(it) }
        val day = message?.let { parseDisplayDate(it.at) }
        val vacation = remember(snapshot.vacations, today) { snapshot.vacations.mapNotNull { v -> parseDisplayDate(v.start)?.takeIf { it >= today }?.let { v to it } }.minByOrNull { it.second } }
        val desc = listOfNotNull(t(R.string.updates), headline, day?.let { formatSchoolDate(it, "d MMM") }).joinToString(", ")
        CompactTile(Icons.Outlined.Forum, t(R.string.updates), m, aside = if (fetched && total > 0) "$total" else "", description = desc, onClick = { model.navigate(Page.Updates) }) {
            if (headline != null) {
                TileTitle(headline)
                if (day != null) TileLine(formatSchoolDate(day, "d MMM"))
            } else TileLine(t(R.string.school_no_updates))
            if (vacation != null) TileFoot(AnnotatedString("${vacation.first.name} · ${formatSchoolDate(vacation.second, "d MMM")}"))
        }
    }

    // Mensa: only when the menu is switched on and there is a day to show.
    if (model.desk.showMensa) {
        val zurich = ZoneId.of("Europe/Zurich")
        val day = model.mensa?.let { feed -> pickMensaDay(feed.days, java.time.LocalDateTime.now(zurich)) }
        val glance = day?.takeIf { !it.closed }?.let { mensaGlance(it.menus) }
        if (glance != null) tiles += { m ->
            val main = glance.main
            val price = (main.studentPrice ?: main.price)?.let { mensaPrice(it) }
            val foot = listOfNotNull(glance.vegi?.let { t(R.string.mensa_tile_vegi, mensaDishText(it, main)) }, glance.more.takeIf { it > 0 }?.let { tp(R.plurals.mensa_tile_more, it, it) }).joinToString("\n")
            val desc = listOfNotNull(t(R.string.mensa_title), main.name, price?.let { "CHF $it" }, foot.ifBlank { null }).joinToString(", ")
            CompactTile(Icons.Outlined.Restaurant, t(R.string.mensa_title), m, aside = t(R.string.mensa_week_action), description = desc, onClick = { model.navigate(Page.Mensa) }) {
                Text(main.name, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 6.dp))
                val detail = listOfNotNull(main.description.takeIf { it.isNotBlank() }, price).joinToString(" · ")
                if (detail.isNotBlank()) Text(detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 2.dp))
                if (foot.isNotBlank()) TileFoot(AnnotatedString(foot), maxLines = Int.MAX_VALUE)
            }
        }
    }

    // Pendeln: only when a route exists and it has a connection to show.
    if (!model.demo && model.commute.routes.isNotEmpty()) {
        val nowMs = System.currentTimeMillis()
        val board = model.commute.relevant(nowMs)
        val route = board?.let { b -> model.commute.routes.firstOrNull { it.id == b.routeId } }
        val trip = board?.let { boardFocus(it).main }
        if (board != null && route != null && trip != null) tiles += { m ->
            val clock = isoClock(trip.departure.ifBlank { trip.plannedDeparture })
            val delay = trip.depDelay?.takeIf { it > 0 }
            val target = commuteTargetText(board.target)
            val desc = listOfNotNull(t(R.string.school_tile_commute), routeTitle(route), clock, delay?.let { t(R.string.commute_delay_minutes, it) }, target.ifBlank { null }).joinToString(", ")
            CompactTile(Icons.Outlined.DirectionsBus, t(R.string.school_tile_commute), m, aside = routeTitle(route), description = desc, onClick = { model.openCommuteDetail(route.id) }) {
                Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(clock, style = TileNumberStyle, maxLines = 1)
                    if (delay != null) Text(t(R.string.commute_delay_minutes, delay), style = MaterialTheme.typography.titleSmall, color = LocalCompanionSemantics.current.warning, maxLines = 1, modifier = Modifier.padding(bottom = 4.dp))
                }
                if (target.isNotBlank()) TileFoot(AnnotatedString(target))
            }
        }
    }

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        tiles.chunked(2).forEach { pair ->
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                pair.forEach { tile -> tile(Modifier.weight(1f).fillMaxHeight()) }
                if (pair.size == 1) Spacer(Modifier.weight(1f))
            }
        }
    }
}
