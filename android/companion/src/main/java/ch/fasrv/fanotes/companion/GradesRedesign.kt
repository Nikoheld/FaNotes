@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class, androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package ch.fasrv.fanotes.companion

import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ch.fasrv.fanotes.schulnetz.*
import java.time.LocalDate

/*
 * Noten (overview) and Noten Fach (one subject) of the December 2026 redesign. Same data and actions as before; the hero cards,
 * rows and sections come from the shared kit (KantiKit.kt).
 */

@Composable private fun columnAverage() = (60 * LocalDensity.current.fontScale.coerceAtLeast(1f)).dp
@Composable private fun columnPlus() = (76 * LocalDensity.current.fontScale.coerceAtLeast(1f)).dp

@Composable
private fun plusTone(value: Double): KitTone = when {
    value > 0.0005 -> KitTone.Success
    value < -0.0005 -> KitTone.Danger
    else -> KitTone.Neutral
}

/** The Gesamtschnitt hero: average, Pluspunkte, subjects below 4, the weakest subject with what it needs, the best subject. */
@Composable
private fun GradesHero(model: CompanionModel, group: GradeGroup, newCount: Int, onOpen: (CourseSummary) -> Unit) {
    val official = group.courses
    val aliases = model.desk.courseAliases
    val showPlus = model.desk.showPluspunkte && group.rule?.countsPoints == true
    val scheme = MaterialTheme.colorScheme
    val semantics = LocalCompanionSemantics.current
    val totals = remember(official) { promotionTotals(official) }
    val highlights = remember(official) { gradeHighlights(official) }
    val weakest = remember(official) { weakestCourse(official) }
    HeroCard {
        HeroHead(listOf(group.label, tp(R.plurals.grades_hero_label, official.size, official.size)).filter { it.isNotBlank() }.joinToString(" · "), if (newCount > 0) ({ KitChip(tp(R.plurals.new_grades, newCount, newCount), KitTone.Accent, ChipStyle.Filled) }) else null)
        FlowRow(Modifier.fillMaxWidth().padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp), horizontalArrangement = Arrangement.spacedBy(20.dp), itemVerticalAlignment = Alignment.Bottom) {
            Text(uiAverage(overallAverage(official)), style = HeroClockStyle, color = scheme.onSurface, maxLines = 1, softWrap = false)
            Row(Modifier.padding(bottom = 6.dp), horizontalArrangement = Arrangement.spacedBy(18.dp), verticalAlignment = Alignment.Bottom) {
                if (showPlus) HeroAside(t(R.string.promotion_points_2), uiPlus(totals.total), color = if (totals.total >= 0) semantics.success else scheme.error)
                if (highlights.averaged > 0) HeroAside(t(R.string.grades_under_four), "${highlights.belowFour}", color = if (highlights.belowFour > 0) scheme.error else semantics.success)
            }
        }
        PromotionLines(model, group)
        weakest?.let { outlook ->
            val course = outlook.course
            val rounded = course.zeugnis ?: course.average?.let(::roundToHalf)
            val lead = t(R.string.grades_weakest_lead, courseAlias(course.label, aliases), uiAverage(course.average), uiMark(rounded, 1))
            val need = if (outlook.needed != null) t(R.string.grades_weakest_need, uiMark(outlook.needed, 1), "4") else t(R.string.grades_weakest_hard, "4")
            PrepRow(lead, need, Modifier.padding(top = 12.dp), onClick = { onOpen(course) },
                trailing = { Icon(Icons.Outlined.ChevronRight, null, Modifier.size(20.dp), tint = scheme.onSurfaceVariant) }) {
                Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) { Icon(Icons.Outlined.WarningAmber, null, Modifier.size(22.dp), tint = scheme.primary) }
            }
        }
        highlights.best?.let { best ->
            val name = courseAlias(best.label, aliases)
            val value = uiAverage(best.average)
            Row(Modifier.fillMaxWidth().padding(top = 12.dp).semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Outlined.StarBorder, null, Modifier.size(18.dp), tint = semantics.warning)
                Text(boldParts(t(R.string.grades_best_line, name, value), "$name $value"), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
private fun GradeColumnHeads(showPlus: Boolean) {
    val style = MaterialTheme.typography.labelMedium
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().padding(end = 14.dp, top = 6.dp, bottom = 4.dp), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
        Text(t(R.string.average), style = style, color = muted, maxLines = 1, textAlign = androidx.compose.ui.text.style.TextAlign.End, modifier = Modifier.width(columnAverage()))
        if (showPlus) Text(t(R.string.promotion_points_2), style = style, color = muted, maxLines = 1, textAlign = androidx.compose.ui.text.style.TextAlign.End, modifier = Modifier.width(columnPlus() + 8.dp))
    }
}

/** The small `*` of a course with a grade that is not released yet. Same chip as the other tags; the label is spoken, not shown. */
@Composable
fun UnreleasedBadge(modifier: Modifier = Modifier) {
    val description = t(R.string.grade_unreleased)
    KitChip("*", KitTone.Neutral, ChipStyle.Soft, modifier.semantics { contentDescription = description })
}

/** "Note noch nicht freigegeben", with the exam's title when known. */
fun unreleasedLine(entry: UnreleasedGrade): String =
    if (entry.title.isBlank()) t(R.string.grade_unreleased) else t(R.string.grade_unreleased_exam, entry.title)

/** One subject of the overview: colour bar, name, "2 Noten · 26. Nov.", the average and the Pluspunkte chip in their columns. */
@Composable
private fun GradeCourseRow(course: CourseSummary, name: String, color: Color, subtitle: String, waiting: Boolean, highlighted: Boolean, showPlus: Boolean, counts: Boolean = true, unreleased: Boolean = false, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val average = if (waiting && course.average == null) "?" else uiAverage(course.average)
    val pointed = counts && course.promotion
    val plus = if (pointed) uiPlus(course.pluspunkte) else "–"
    val description = listOf(name, subtitle, if (unreleased) t(R.string.grade_unreleased) else "", t(R.string.average) + " " + average, if (showPlus) t(R.string.promotion_points_2) + " " + plus else "").filter { it.isNotBlank() }.joinToString(". ")
    Row(Modifier.fillMaxWidth().background(if (highlighted) scheme.primaryContainer else Color.Transparent)
        .clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = description }
        .heightIn(min = 64.dp).padding(end = 14.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        SubjectBar(color, 40.dp)
        Column(Modifier.weight(1f).padding(start = 14.dp, end = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(name, style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                if (unreleased) UnreleasedBadge(Modifier.clearAndSetSemantics {})
            }
            if (subtitle.isNotBlank()) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (waiting) Row(Modifier.padding(top = 4.dp)) { Tag(t(R.string.new_mark_hidden)) }
        }
        Text(average, style = TimeStyle.copy(fontSize = 26.sp, lineHeight = 30.sp), color = if ((course.average ?: 4.0) < 4.0) scheme.error else scheme.onSurface, maxLines = 1,
            textAlign = androidx.compose.ui.text.style.TextAlign.End, modifier = Modifier.width(columnAverage()))
        if (showPlus) Box(Modifier.width(columnPlus() + 8.dp), contentAlignment = Alignment.CenterEnd) {
            KitChip(plus, if (pointed) plusTone(course.pluspunkte) else KitTone.Neutral, ChipStyle.Soft)
        }
    }
}

@Composable
fun GradesScreen(model: CompanionModel) {
    var query by rememberSaveable { mutableStateOf("") }
    // Back clears an active search before it leaves the screen.
    BackHandler(enabled = query.isNotEmpty()) { query = "" }
    val official = remember(model.snapshot.grades, model.gradeBook, model.unrevealedIds, model.settings.guessGrades) { activeCourses(courseSummaries(model.snapshot.grades, hiddenTargetIds = model.hiddenGradeIds(), book = model.gradeBook)) }
    val archived = remember(model.snapshot.grades, model.gradeBook, model.unrevealedIds, model.settings.guessGrades) { courseSummaries(model.snapshot.grades, hiddenTargetIds = model.hiddenGradeIds(), book = model.gradeBook).filter { it.archived } }
    val courses = remember(official, model.desk.gradeSort, model.highlightIds, query, model.desk.courseAliases) {
        sortCourses(official, model.desk.gradeSort).sortedBy { if (it.marks.any { mark -> mark.targetId in model.highlightIds }) 0 else 1 }.filter { courseAlias(it.label, model.desk.courseAliases).contains(query, true) }
    }
    val stars = remember(model.snapshot) { model.snapshot.starsByGradeKey() }
    val starred = remember(stars) { stars.mapTo(HashSet()) { it.courseId } }
    // Courses with a star and no visible mark yet are not in the averages; they only get a row of their own.
    val waitingOnly = remember(stars, official, archived, query, model.desk.courseAliases) {
        val known = (official + archived).mapTo(HashSet()) { it.courseId }
        stars.distinctBy { it.courseId }.filter { it.courseId !in known && courseAlias(it.course.ifBlank { it.courseId }, model.desk.courseAliases).contains(query, true) }
    }
    val hiddenCount = remember(model.snapshot.grades, model.unrevealedIds, model.settings.guessGrades) { model.snapshot.grades.count { model.isUnrevealed(gradeTargetId(it)) } }
    fun newMarks(list: List<CourseSummary>) = newMarkCount(list) { it.targetId.isNotBlank() && (it.targetId in model.highlightIds || model.isUnrevealed(it.targetId)) }
    // Each school has its own average, points and list; one school is one group without a name.
    val heroes = remember(official, model.connections) { model.gradeGroups(official) }
    val lists = remember(courses, model.connections) { model.gradeGroups(courses) }
    val showPlus = remember(official, model.connections, model.desk.showPluspunkte) { official.any { model.showsPlus(it.courseId) } }
    val merged = model.showsAll && model.connections.mergesGrades
    RefreshableScreenList(model.syncing, { model.pullRefresh() }) {
        item(key = "summary") {
            if (query.isBlank()) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    heroes.forEach { group ->
                        val newCount = remember(group, model.highlightIds, model.unrevealedIds, model.settings.guessGrades) { newMarks(group.courses) }
                        GradesHero(model, group, newCount) { course -> model.focusCourseId = course.courseId; model.navigate(Page.Course) }
                    }
                }
                if (hiddenCount > 0) StatusLine(tp(R.plurals.hidden_marks_waiting, hiddenCount, hiddenCount), StateTone.Neutral, Modifier.padding(top = 10.dp))
                Spacer(Modifier.height(12.dp))
            }
            SearchField(query, { query = it }, t(R.string.find_a_subject))
            ChoiceRow(listOf("name" to t(R.string.subject), "average" to t(R.string.average), "pluspunkte" to t(R.string.points)), model.desk.gradeSort, { model.updateDesk(model.desk.copy(gradeSort = it)) }, Modifier.padding(top = 6.dp, bottom = 2.dp))
            if (courses.isNotEmpty()) GradeColumnHeads(showPlus)
        }
        if (courses.isEmpty() && waitingOnly.isEmpty() && query.isBlank() && model.busy && model.snapshot.fetchedAt.isBlank()) item(key = "loading") { SkeletonRows(4, t(R.string.loading_grades)) }
        else if (courses.isEmpty() && waitingOnly.isEmpty()) item(key = "empty") { EmptyState(Icons.Outlined.Insights, if (query.isBlank()) t(R.string.no_grades_yet) else t(R.string.no_matching_subjects), if (query.isBlank()) t(R.string.your_available_marks_appear_after_connecting_and) else t(R.string.try_a_different_subject_name)) }
        lists.forEach { group ->
        if (group.label.isNotBlank()) item(key = "school:${group.key}") { SectionLabel(group.label, topPadding = 12.dp) }
        itemsIndexed(group.courses, key = { _, it -> it.courseId }) { index, course ->
            val highlighted = course.marks.any { it.targetId in model.highlightIds }
            val waiting = course.marks.any { model.isUnrevealed(it.targetId) }
            val subtitle = buildList {
                if (merged) model.schoolOfCourse(course.courseId).takeIf { it.isNotBlank() }?.let(::add)
                add(tp(R.plurals.marks_count, course.marks.size, course.marks.size))
                val fresh = course.marks.firstOrNull { it.targetId.isNotBlank() && it.targetId in model.highlightIds && it.label.isNotBlank() }
                val last = lastMarkDate(course)
                if (fresh != null) add(t(R.string.grades_new_tag) + ": " + fresh.label) else if (last != null) add(formatSchoolDate(last, "d MMM"))
                if (course.marks.any { it.own }) add(t(R.string.includes_your_grades))
                if (course.marks.any { it.adjusted || it.excluded }) add(t(R.string.adjusted_short))
                if (model.hypothetical.any { it.courseId == course.courseId }) add(t(R.string.local_scenario_saved))
            }.joinToString(" · ")
            GroupItem(index, group.courses.size) {
                GradeCourseRow(course, courseAlias(course.label, model.desk.courseAliases), paletteColor(subjectColor(course.label, overrides = model.colors)), subtitle, waiting, highlighted, showPlus, counts = model.showsPlus(course.courseId), unreleased = course.courseId in starred) {
                    model.focusCourseId = course.courseId; model.navigate(Page.Course)
                }
            }
        }
        }
        if (waitingOnly.isNotEmpty()) item(key = "waiting-only") {
            Column(Modifier.padding(top = 12.dp)) {
                waitingOnly.forEachIndexed { index, star ->
                    val label = star.course.ifBlank { star.courseId }
                    GroupItem(index, waitingOnly.size) {
                        Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { model.focusCourseId = star.courseId; model.navigate(Page.Course) }
                            .semantics { contentDescription = "${courseAlias(label, model.desk.courseAliases)}. ${t(R.string.grade_unreleased)}" }
                            .heightIn(min = 64.dp).padding(end = 14.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            SubjectBar(paletteColor(subjectColor(label, overrides = model.colors)), 40.dp)
                            Column(Modifier.weight(1f).padding(start = 14.dp, end = 8.dp)) {
                                Text(courseAlias(label, model.desk.courseAliases), style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 2, overflow = TextOverflow.Ellipsis)
                                Text(t(R.string.grade_unreleased), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            }
                            UnreleasedBadge(Modifier.clearAndSetSemantics {})
                        }
                    }
                }
            }
        }
        if (courses.isNotEmpty() && query.isBlank()) item(key = "hint") {
            Text(t(R.string.school_marks_plus_your_own_grades_what_if_scenar), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 12.dp))
        }
        if (archived.isNotEmpty() && query.isBlank()) item(key = "archived") {
            Spacer(Modifier.height(16.dp))
            Group { SettingRow(Icons.Outlined.Archive, t(R.string.archived_subjects), t(R.string.hidden_from_this_list_and_your_averages), "${archived.size}") { model.navigate(Page.ArchivedSubjects) } }
        }
        schoolError(model, "Noten:")
    }
}

// ---------------------------------------------------------------------------------------------
// One subject

/** Teacher and mark count, the average with rounded and Pluspunkte, and the trend chart. */
@Composable
private fun CourseHero(course: CourseSummary, teacher: String?, decimals: Int, showPlus: Boolean, name: String, school: String = "") {
    val scheme = MaterialTheme.colorScheme
    val semantics = LocalCompanionSemantics.current
    val below = (course.average ?: 4.0) < 4.0
    val points = remember(course.marks) { trendPoints(course.marks) }
    val label = listOfNotNull(school.ifBlank { null }, teacher, tp(R.plurals.marks_count, course.marks.size, course.marks.size)).joinToString(" · ")
    HeroCard {
        HeroHead(label, if (below) ({ KitChip(t(R.string.grades_under_four), KitTone.Danger, ChipStyle.Filled) }) else null)
        FlowRow(Modifier.fillMaxWidth().padding(top = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp), horizontalArrangement = Arrangement.spacedBy(20.dp), itemVerticalAlignment = Alignment.Bottom) {
            Text(uiAverage(course.average), style = HeroClockStyle, color = if (below) scheme.error else scheme.onSurface, maxLines = 1, softWrap = false)
            Row(Modifier.padding(bottom = 6.dp), horizontalArrangement = Arrangement.spacedBy(18.dp), verticalAlignment = Alignment.Bottom) {
                HeroAside(t(R.string.rounded), uiMark(course.zeugnis, 1))
                if (showPlus && course.promotion) HeroAside(t(R.string.promotion_points_2), uiPlus(course.pluspunkte), color = if (course.pluspunkte >= 0) semantics.success else scheme.error)
            }
        }
        GradeTrendHero(points, name, decimals, Modifier.padding(top = 12.dp))
    }
}

/** One line per star of a course: the badge and "Note noch nicht freigegeben" (with the exam's title when known). */
@Composable
private fun UnreleasedLines(stars: List<UnreleasedGrade>) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        stars.forEach { star ->
            val line = unreleasedLine(star)
            Row(Modifier.fillMaxWidth().heightIn(min = 32.dp).semantics(mergeDescendants = true) { contentDescription = line }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                UnreleasedBadge(Modifier.clearAndSetSemantics {})
                Text(line, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** "Für eine gerundete 4": the mark the next test needs, from the same maths as the Noten hero. */
@Composable
private fun CourseTargetRow(outlook: CourseOutlook) {
    val scheme = MaterialTheme.colorScheme
    val semantics = LocalCompanionSemantics.current
    val needed = outlook.needed?.let { uiMark(it, 1) }
    val sub = if (needed != null) t(R.string.grades_target_sub, uiMark(outlook.nextWeight), uiAverage(outlook.after)) else t(R.string.grades_target_unreachable)
    val title = t(R.string.grades_target_title, "4")
    Surface(color = scheme.surface, shape = MaterialTheme.shapes.large, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 68.dp).padding(start = 14.dp, end = 16.dp, top = 10.dp, bottom = 10.dp).semantics(mergeDescendants = true) {},
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Box(Modifier.size(40.dp).background(semantics.successSoft, androidx.compose.foundation.shape.RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                Icon(Icons.Outlined.TrackChanges, null, Modifier.size(22.dp), tint = semantics.success)
            }
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(sub, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            if (needed != null) Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(needed, style = HeroAsideStyle.copy(fontSize = 34.sp, lineHeight = 36.sp), color = semantics.success, maxLines = 1)
                Text(t(R.string.grades_target_needed), style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant, maxLines = 1)
            }
        }
    }
}

/** A section row of "Deine Noten und Szenarien": tinted icon tile, title, one line of help and a "+ Neu" action. */
@Composable
private fun ScenarioRow(icon: androidx.compose.ui.graphics.vector.ImageVector, tone: KitTone, title: String, sub: String, action: String?, actionLabel: String = title, onAction: () -> Unit = {}) {
    val scheme = MaterialTheme.colorScheme
    val (strong, soft) = kitToneColors(tone)
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(start = 14.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Box(Modifier.size(40.dp).background(soft, androidx.compose.foundation.shape.RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) { Icon(icon, null, Modifier.size(20.dp), tint = strong) }
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
            Text(sub, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (action != null) TextButton(onClick = onAction, modifier = Modifier.semantics { contentDescription = t(R.string.grades_course_head, actionLabel, action) }, contentPadding = PaddingValues(horizontal = 12.dp)) {
            Icon(Icons.Outlined.Add, null, Modifier.size(18.dp))
            Spacer(Modifier.width(4.dp))
            Text(action, style = MaterialTheme.typography.labelLarge, maxLines = 1)
        }
    }
}

@Composable
fun CourseScreen(model: CompanionModel) {
    val official = remember(model.snapshot.grades, model.gradeBook, model.unrevealedIds, model.settings.guessGrades) { courseSummaries(model.snapshot.grades, hiddenTargetIds = model.hiddenGradeIds(), book = model.gradeBook) }
    val course = official.firstOrNull { it.courseId == model.focusCourseId }
    val courseStars = model.snapshot.starsByGradeKey().filter { it.courseId == model.focusCourseId }
    if (course == null && courseStars.isNotEmpty()) {
        // A grade that is not released yet and no visible mark: the course has nothing to calculate, only the notice.
        val label = courseAlias(courseStars.first().course.ifBlank { courseStars.first().courseId }, model.desk.courseAliases)
        ScreenList {
            item(key = "head") {
                Row(Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 14.dp), verticalAlignment = Alignment.Top) {
                    SubjectBar(paletteColor(subjectColor(label, overrides = model.colors)), 48.dp)
                    Text(label, style = MaterialTheme.typography.headlineMedium, maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 14.dp).semantics { heading() })
                }
            }
            item(key = "unreleased") { UnreleasedLines(courseStars) }
        }
        return
    }
    if (course == null) { ScreenList { item { EmptyState(Icons.Outlined.Insights, t(R.string.subject_unavailable), t(R.string.it_is_no_longer_in_the_last_school_snapshot), t(R.string.all_subjects)) { model.back() } } }; return }
    val scenario = remember(model.snapshot.grades, model.hypothetical, model.gradeBook, course.courseId, model.unrevealedIds, model.settings.guessGrades) { courseSummaries(model.snapshot.grades, model.hypothetical, model.hiddenGradeIds(), model.gradeBook).first { it.courseId == course.courseId } }
    val decimals = model.desk.gradeDecimals
    val scenarioMarks = model.hypothetical.filter { it.courseId == course.courseId }
    val ownGrades = model.gradeBook.own.filter { it.courseId == course.courseId }
    val collectiveGrades = model.gradeBook.collective.filter { it.courseId == course.courseId }
    val schoolMarks = remember(course.marks) {
        course.marks.filterNot { it.own }.withIndex().sortedWith(compareByDescending<IndexedValue<WeightedMark>> { parseGradeDate(it.value.date).orEmpty() }.thenBy { it.index }).map { it.value }
    }
    val teacher = remember(model.snapshot.events, course.courseId) { courseTeacher(model.snapshot.events, course.courseId) }
    val outlook = remember(course.marks, course.courseId) { if (course in belowFour(listOf(course))) outlookFor(course) else null }
    var calculator by rememberSaveable { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    // Saved with the screen: the dialog and what is typed in it survive a rotation.
    var addingOwn by rememberSaveable { mutableStateOf(false) }
    var editingOwnId by rememberSaveable { mutableStateOf<String?>(null) }
    var addingCollective by rememberSaveable { mutableStateOf(false) }
    var editingCollectiveId by rememberSaveable { mutableStateOf<String?>(null) }
    var adjusting by remember { mutableStateOf<WeightedMark?>(null) }
    var customize by remember { mutableStateOf(false) }
    var confirmArchive by remember { mutableStateOf(false) }
    var versions by remember { mutableStateOf<GradeTrack?>(null) }
    val gradeHistory = model.snapshot.gradeHistory
    val removedTracks = remember(gradeHistory, course.courseId) { removedGradeTracks(gradeHistory, course.courseId) }
    var menu by remember { mutableStateOf(false) }
    var target by rememberSaveable { mutableStateOf("5.0") }
    var weight by rememberSaveable { mutableStateOf("1") }
    val color = paletteColor(subjectColor(course.label, overrides = model.colors))
    val name = courseAlias(course.label, model.desk.courseAliases)
    ScreenList {
        item(key = "head") {
            Row(Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 14.dp), verticalAlignment = Alignment.Top) {
                SubjectBar(color, 48.dp)
                Column(Modifier.weight(1f).padding(start = 14.dp)) {
                    Text(name, style = MaterialTheme.typography.headlineMedium, maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
                    if (course.archived) Text(t(R.string.archived_hidden_from_your_list_overall_average_a), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
                }
                Box {
                    ActionIcon(Icons.Outlined.MoreVert, t(R.string.subject_options)) { menu = true }
                    DropdownMenu(menu, { menu = false }) {
                        DropdownMenuItem(text = { Text(t(R.string.subject_name_color)) }, leadingIcon = { Icon(Icons.Outlined.Palette, null) }, onClick = { menu = false; customize = true })
                        if (course.archived) DropdownMenuItem(text = { Text(t(R.string.restore_subject)) }, leadingIcon = { Icon(Icons.Outlined.Unarchive, null) }, onClick = { menu = false; model.restoreCourse(course.courseId) })
                        else DropdownMenuItem(text = { Text(t(R.string.archive_subject)) }, leadingIcon = { Icon(Icons.Outlined.Archive, null) }, onClick = { menu = false; confirmArchive = true })
                    }
                }
            }
            CourseHero(course, teacher, decimals, model.showsPlus(course.courseId), name, model.schoolOfCourse(course.courseId))
            if (courseStars.isNotEmpty()) { Spacer(Modifier.height(12.dp)); UnreleasedLines(courseStars) }
            outlook?.let { Spacer(Modifier.height(12.dp)); CourseTargetRow(it) }
        }
        item(key = "school-head") {
            Row(Modifier.fillMaxWidth().padding(top = 22.dp, bottom = 6.dp).heightIn(min = 32.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(t(R.string.school_marks), style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
                if (schoolMarks.isNotEmpty()) Text(schoolMarks.size.toString(), style = TimeSmallStyle, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 8.dp))
                Spacer(Modifier.weight(1f))
                if (schoolMarks.size > 1) Text(t(R.string.grades_newest_first), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, maxLines = 1)
            }
        }
        if (schoolMarks.isEmpty()) item(key = "school-empty") { Text(t(R.string.no_school_marks_yet), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        itemsIndexed(schoolMarks, key = { index, it -> schoolMarkKey(index, it) }) { index, mark ->
            GroupItem(index, schoolMarks.size) {
                SchoolMarkRow(
                    mark = mark,
                    decimals = decimals,
                    hidden = model.isUnrevealed(mark.targetId),
                    highlighted = mark.targetId in model.highlightIds,
                    longPressReveal = model.desk.revealLongPress,
                    onReveal = { model.openReveal(listOf(mark.targetId)) },
                    onAdjust = { adjusting = mark },
                    onRestore = { model.restoreGradeAdjustment(mark.targetId) },
                    onHistory = gradeTrackFor(gradeHistory, mark.targetId)?.let { track -> { versions = track } },
                    isNew = mark.targetId.isNotBlank() && (mark.targetId in model.highlightIds || model.isUnrevealed(mark.targetId)),
                )
            }
        }
        if (removedTracks.isNotEmpty()) item(key = "removed") {
            Spacer(Modifier.height(12.dp))
            RemovedGradesBlock(removedTracks, decimals, model.hiddenGradeIds(), onOpen = { versions = it })
        }
        item(key = "scenarios-head") {
            Text(t(R.string.grades_scenarios_title), style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(top = 26.dp, bottom = 8.dp).semantics { heading() })
        }
        item(key = "scenarios") {
            Group {
                ScenarioRow(Icons.Outlined.Edit, KitTone.Accent, t(R.string.your_marks), t(R.string.grades_own_sub), t(R.string.grades_add_short)) { editingOwnId = null; addingOwn = true }
                ownGrades.forEach { grade ->
                    FineDivider()
                    OwnMarkRow(grade, decimals, onEdit = { editingOwnId = grade.id; addingOwn = true }, onDelete = { model.deleteOwnGrade(grade.id) })
                }
                FineDivider()
                ScenarioRow(Icons.Outlined.Checklist, KitTone.Accent, t(R.string.collective_grades), t(R.string.grades_collective_sub), t(R.string.grades_add_short)) { editingCollectiveId = null; addingCollective = true }
                collectiveGrades.forEach { grade ->
                    FineDivider()
                    CollectiveMarkRow(grade, decimals, onEdit = { editingCollectiveId = grade.id; addingCollective = true }, onDelete = { model.deleteCollectiveGrade(grade.id) })
                }
                FineDivider()
                ScenarioRow(Icons.Outlined.TrendingUp, KitTone.Warning, t(R.string.what_if), t(R.string.grades_whatif_sub), t(R.string.grades_add_short)) { adding = true }
                if (scenarioMarks.isNotEmpty()) {
                    FineDivider()
                    Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.primaryContainer).padding(horizontal = 18.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(t(R.string.projected_average), style = MaterialTheme.typography.titleMedium)
                            Row(Modifier.padding(top = 4.dp)) { Tag(t(R.string.local_only), LocalCompanionSemantics.current.warning) }
                        }
                        Text(uiMark(scenario.average, decimals), style = MaterialTheme.typography.displaySmall)
                    }
                    scenarioMarks.forEach { extra ->
                        FineDivider()
                        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) { Text(extra.title, style = MaterialTheme.typography.bodyLarge); Text(t(R.string.local_weight, uiMark(extra.mark, decimals), uiMark(extra.weight)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                            ActionIcon(Icons.Outlined.Close, t(R.string.remove_local_mark, extra.title)) { model.removeHypothetical(extra.id) }
                        }
                    }
                }
                FineDivider()
                Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).clickable(role = Role.Button) { calculator = !calculator }.padding(start = 14.dp, end = 14.dp, top = 8.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    val (neutral, neutralSoft) = kitToneColors(KitTone.Neutral)
                    Box(Modifier.size(40.dp).background(neutralSoft, androidx.compose.foundation.shape.RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) { Icon(Icons.Outlined.Calculate, null, Modifier.size(20.dp), tint = neutral) }
                    Column(Modifier.weight(1f)) {
                        Text(t(R.string.target_grade_calculator), style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(if (calculator) t(R.string.tap_to_collapse) else t(R.string.grades_calc_sub), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    Icon(if (calculator) Icons.Outlined.ExpandLess else Icons.Outlined.ChevronRight, null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (calculator) Column(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 16.dp).animateContentSize(LocalKantiMotion.current.spec(LocalKantiMotion.current.medium))) {
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        OutlinedTextField(target, { target = it }, label = { Text(t(R.string.target_average)) }, modifier = Modifier.weight(1f), singleLine = true, shape = MaterialTheme.shapes.small, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                        OutlinedTextField(weight, { weight = it }, label = { Text(t(R.string.next_weight)) }, modifier = Modifier.weight(1f), singleLine = true, shape = MaterialTheme.shapes.small, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                    }
                    val goal = parseMarkField(target)
                    val factor = parseWeightField(weight)
                    if (goal != null && factor != null) {
                        val counted = countingMarks(scenario.marks)
                        val result = wunschnote(counted, goal, factor)
                        val needed = result.needed?.takeIf { result.achievable && !result.alreadyMet }?.let { atLeastMark(it, decimals) }
                        Text(when { result.alreadyMet -> t(R.string.your_current_scenario_already_reaches_this_targe); needed == null -> t(R.string.this_target_cannot_be_reached_with_one_mark_at_t); else -> t(R.string.needed_at_least, uiMark(needed, decimals)) }, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(top = 16.dp))
                        if (needed != null) {
                            Text(t(R.string.grades_calc_weight, uiMark(factor)), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 2.dp))
                            // Tests are often marked in half steps: what the next half mark would give, only when it is another number.
                            val half = result.neededHalf?.takeIf { it - needed > 1e-9 }
                            val after = half?.let { weightedAverage(counted + WeightedMark(it, factor)) }
                            if (half != null && after != null) Text(t(R.string.grades_calc_half, uiMark(half, decimals), uiAverage(after)), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 2.dp))
                        }
                        if (model.showsPlus(course.courseId) && course.promotion && result.pluspunkteAfter != null) Text(t(R.string.promotion_points_3, uiPlus(result.pluspunkteBefore ?: 0.0), uiPlus(result.pluspunkteAfter ?: 0.0)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
                    } else Text(t(R.string.enter_an_average_from_1_6_and_a_positive_weight), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 12.dp))
                }
            }
        }
    }
    versions?.let { track -> GradeVersionSheet(track, decimals, track.targetIds().any { model.isUnrevealed(it) }) { versions = null } }
    // Each dialog keeps the school it was opened for: another one may be chosen while it is open.
    if (addingOwn) {
        val school = remember { model.listView }
        // Kept as it was when the dialog opened, also if another device removes it meanwhile.
        val existing = remember(editingOwnId) { model.gradeBook.own.firstOrNull { it.id == editingOwnId } }
        OwnGradeDialog(course.courseId, existing, { addingOwn = false; editingOwnId = null }) { grade -> model.saveOwnGrade(grade, school); addingOwn = false; editingOwnId = null }
    }
    if (addingCollective) {
        val school = remember { model.listView }
        val existing = remember(editingCollectiveId) { model.gradeBook.collective.firstOrNull { it.id == editingCollectiveId } }
        CollectiveGradeDialog(course.courseId, existing, { addingCollective = false; editingCollectiveId = null }) { grade -> model.saveCollectiveGrade(grade, school); addingCollective = false; editingCollectiveId = null }
    }
    adjusting?.let { mark ->
        val school = remember { model.listView }
        GradeAdjustmentDialog(mark, decimals, model.gradeBook.adjustments.firstOrNull { it.targetId == mark.targetId }, { adjusting = null }, { model.saveGradeAdjustment(it, school); adjusting = null }, { model.restoreGradeAdjustment(mark.targetId, school); adjusting = null })
    }
    if (adding) {
        val school = remember { model.listView }
        var title by rememberSaveable { mutableStateOf("") }; var mark by rememberSaveable { mutableStateOf("") }; var factor by rememberSaveable { mutableStateOf("1") }
        val number = parseMarkField(mark); val w = parseWeightField(factor)
        AlertDialog(onDismissRequest = { adding = false }, modifier = Modifier.imePadding(), shape = MaterialTheme.shapes.extraLarge, title = { Text(t(R.string.add_a_local_mark), style = MaterialTheme.typography.headlineSmall) }, text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(t(R.string.only_used_for_your_scenario), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                OutlinedTextField(title, { title = it }, label = { Text(t(R.string.label_optional)) }, singleLine = true, shape = MaterialTheme.shapes.small)
                OutlinedTextField(mark, { mark = it }, label = { Text(t(R.string.mark_1_to_6)) }, singleLine = true, shape = MaterialTheme.shapes.small, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                OutlinedTextField(factor, { factor = it }, label = { Text(t(R.string.weight_3)) }, singleLine = true, shape = MaterialTheme.shapes.small, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            }
        }, confirmButton = { TextButton(onClick = { model.addHypothetical(course.courseId, title.ifBlank { t(R.string.local_mark) }, number!!, w!!, school); adding = false }, enabled = number != null && w != null) { Text(t(R.string.add)) } }, dismissButton = { TextButton(onClick = { adding = false }) { Text(t(R.string.cancel)) } })
    }
    if (customize) {
        val school = remember { model.listView }
        var alias by rememberSaveable { mutableStateOf(courseAlias(course.label, model.desk.courseAliases)) }
        var chosen by rememberSaveable { mutableStateOf(subjectColor(course.label, overrides = model.colors)) }
        AlertDialog(onDismissRequest = { customize = false }, modifier = Modifier.imePadding(), shape = MaterialTheme.shapes.extraLarge, title = { Text(t(R.string.subject_appearance), style = MaterialTheme.typography.headlineSmall) }, text = {
            Column { OutlinedTextField(alias, { alias = it }, label = { Text(t(R.string.display_name)) }, shape = MaterialTheme.shapes.small); Spacer(Modifier.height(12.dp)); ColorChoices(SUBJECT_PALETTE.take(6), chosen) { chosen = it } }
        }, confirmButton = { TextButton(onClick = { model.renameCourse(course.label, alias); model.paintSubject(course.label, chosen, school); customize = false }) { Text(t(R.string.save)) } }, dismissButton = { TextButton(onClick = { customize = false }) { Text(t(R.string.cancel)) } })
    }
    if (confirmArchive) {
        val school = remember { model.listView }
        ConfirmDialog(t(R.string.archive_this_subject), t(R.string.it_leaves_your_list_overall_average_and_promotio), t(R.string.archive), { confirmArchive = false }) {
            model.archiveCourse(course.courseId, school)
            confirmArchive = false
            model.back()
        }
    }
}

/** A school mark row's list key. Schools do list the very same mark twice, so the position makes it unique. */
internal fun schoolMarkKey(index: Int, mark: WeightedMark): String = "$index:${mark.targetId}:${mark.label}:${mark.displayMark}"
