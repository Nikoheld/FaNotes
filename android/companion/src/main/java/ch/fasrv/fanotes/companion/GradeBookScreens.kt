@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class, androidx.compose.foundation.ExperimentalFoundationApi::class)
package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.serializeGradeBook
import ch.fasrv.fanotes.schulnetz.parseGradeBook
import ch.fasrv.fanotes.schulnetz.GradeBook
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ch.fasrv.fanotes.schulnetz.*
import java.time.LocalDate
import java.util.UUID

/** "11" over "Dez." for a mark's date; a dash when the mark has no readable date. */
@Composable
fun MarkDateTile(date: String) {
    val day = parseGradeDate(date)?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
    if (day != null) DateTile(day.dayOfMonth.toString(), formatSchoolDate(day, "MMM"), size = 46.dp)
    else DateTile("–", " ", size = 46.dp)
}

/** "Freitag · Gewicht ×0,5": the weekday of the mark's date with its weight. */
@Composable
fun markWeekdayWeight(date: String, weight: Double): String {
    val day = parseGradeDate(date)?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
    return if (day == null) t(R.string.weight, uiMark(weight)) else t(R.string.grades_day_weight, formatSchoolDate(day, "EEEE"), uiMark(weight))
}

/** A mark with at least one decimal ("3,0", "3,75"), so marks in one column line up. */
fun markText(value: Double, decimals: Int): String =
    if (decimals <= 0) uiMark(value, 0) else if (Math.abs(value * 10 - Math.round(value * 10)) < 1e-6) uiAverage(value, 1) else uiAverage(value, decimals.coerceAtMost(3))

@Composable
fun SchoolMarkRow(
    mark: WeightedMark,
    decimals: Int,
    hidden: Boolean,
    highlighted: Boolean,
    longPressReveal: Boolean,
    onReveal: () -> Unit,
    onAdjust: () -> Unit,
    onRestore: () -> Unit,
    onHistory: (() -> Unit)? = null,
    isNew: Boolean = false,
) {
    val haptic = LocalHapticFeedback.current
    val reveal = {
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        onReveal()
    }
    val gesture = when {
        hidden && longPressReveal -> Modifier.combinedClickable(role = Role.Button, onClick = {}, onLongClick = reveal)
        hidden -> Modifier.combinedClickable(role = Role.Button, onClick = reveal, onLongClick = reveal)
        else -> Modifier.clickable(role = Role.Button, onClick = onAdjust)
    }
    val spoken = "${mark.label.ifBlank { t(R.string.school_mark) }}. ${if (longPressReveal) t(R.string.hidden_hold) else t(R.string.hidden_tap)}"
    val scheme = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp).background(if (highlighted || isNew) scheme.primaryContainer else androidx.compose.ui.graphics.Color.Transparent).then(gesture)
            .then(if (hidden) Modifier.semantics { contentDescription = spoken } else Modifier.semantics(mergeDescendants = true) {})
            .padding(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        MarkDateTile(mark.date)
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(mark.label.ifBlank { t(R.string.school_mark) }, style = MaterialTheme.typography.titleSmall.copy(fontSize = 16.sp), maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                if (isNew) KitChip(t(R.string.grades_new_tag), KitTone.Neutral, ChipStyle.Soft)
            }
            Text(
                when {
                    hidden -> if (longPressReveal) t(R.string.hidden_hold) else t(R.string.hidden_tap)
                    mark.excluded -> t(R.string.excluded_school_mark_weight, uiMark(mark.displayMark, decimals), uiMark(mark.displayWeight))
                    mark.adjusted -> t(R.string.adjusted_school_weight, uiMark(mark.displayMark, decimals), uiMark(mark.displayWeight))
                    else -> markWeekdayWeight(mark.date, mark.weight)
                },
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
            )
        }
        if (onHistory != null) GradeHistoryButton(mark.label, onHistory)
        if ((mark.adjusted || mark.excluded) && !hidden) TextButton(onClick = onRestore) { Text(t(R.string.restore)) }
        if (hidden) Box(Modifier.size(40.dp).background(LocalCompanionSemantics.current.sunken, MaterialTheme.shapes.small), contentAlignment = Alignment.Center) {
            Text("?", style = TimeStyle.copy(fontSize = MaterialTheme.typography.titleLarge.fontSize), color = scheme.onSurface)
        } else Text(markText(mark.mark, decimals), style = TimeStyle.copy(fontSize = 26.sp, lineHeight = 30.sp), color = if (mark.mark < 4.0) scheme.error else scheme.onSurface)
    }
}

@Composable
fun OwnMarkRow(grade: OwnGrade, decimals: Int, onEdit: () -> Unit, onDelete: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).clickable(onClick = onEdit).padding(start = 16.dp, end = 4.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(grade.title.ifBlank { t(R.string.own_mark) }, style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                Tag(t(R.string.own))
            }
            Text(t(R.string.weight_tap_to_edit, formatGradeDate(grade.date), uiMark(grade.weight)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(uiMark(grade.mark, decimals), style = TimeStyle.copy(fontSize = MaterialTheme.typography.headlineSmall.fontSize), modifier = Modifier.padding(horizontal = 8.dp))
        ActionIcon(Icons.Outlined.Close, t(R.string.delete_own_mark, grade.title), onClick = onDelete)
    }
}

@Composable
fun CollectiveMarkRow(grade: CollectiveGrade, decimals: Int, onEdit: () -> Unit, onDelete: () -> Unit) {
    val value = collectiveValue(grade.parts)
    Column(Modifier.fillMaxWidth().clickable(onClick = onEdit).padding(start = 16.dp, end = 4.dp, top = 10.dp, bottom = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(grade.title, style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Tag(t(R.string.own))
                }
                Text(
                    if (value == null) t(R.string.add_at_least_two_partial_tests_before_this_count) else t(R.string.sammelnote_counts_as_one_mark_weight, formatGradeDate(grade.date), uiMark(grade.weight)),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Text(uiMark(value, decimals), style = TimeStyle.copy(fontSize = MaterialTheme.typography.headlineSmall.fontSize), modifier = Modifier.padding(horizontal = 8.dp))
            ActionIcon(Icons.Outlined.Close, t(R.string.delete_collective_grade, grade.title), onClick = onDelete)
        }
        grade.parts.forEach { part ->
            Text(t(R.string.weight_2, part.title.ifBlank { t(R.string.partial_test_name) }, uiMark(part.mark, decimals), uiMark(part.weight)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp, start = 8.dp))
        }
    }
}

@Composable
fun ArchivedSubjectsScreen(model: CompanionModel) {
    val courses = remember(model.snapshot.grades, model.gradeBook, model.unrevealedIds, model.settings.guessGrades) {
        courseSummaries(model.snapshot.grades, hiddenTargetIds = model.hiddenGradeIds(), book = model.gradeBook).filter { it.archived }
    }
    ScreenList {
        item { Text(t(R.string.hidden_from_your_list_overall_average_and_promot), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp, bottom = 16.dp)) }
        if (courses.isEmpty()) item { EmptyState(Icons.Outlined.Archive, t(R.string.nothing_archived), t(R.string.archive_a_finished_subject_from_its_page_you_can)) }
        itemsIndexed(courses, key = { _, it -> it.courseId }) { index, course -> GroupItem(index, courses.size) {
            Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { model.focusCourseId = course.courseId; model.navigate(Page.Course) }.padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(courseAlias(course.label, model.desk.courseAliases), style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(uiMark(course.average, model.desk.gradeDecimals), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                TextButton(onClick = { model.restoreCourse(course.courseId) }) { Text(t(R.string.restore)) }
                Icon(Icons.Outlined.ChevronRight, null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        } }
    }
}

/**
 * An own or collective mark's dialog: the course and school it was opened for, and the mark as it was then ([entry]
 * holds it; nothing for a new one). [school] is not saved with the screen, it is found again by its ids.
 */
internal class GradeForm(val courseId: String, val collective: Boolean, val entry: GradeBook, val together: Boolean,
    val schools: List<Pair<String, String>>, val school: SchoolView? = null)

private val GradeFormSaver = listSaver<GradeForm?, String>(
    save = { form -> form?.let { listOf(it.courseId, it.collective.toString(), serializeGradeBook(it.entry), it.together.toString()) + it.schools.flatMap { (slot, id) -> listOf(slot, id) } }.orEmpty() },
    restore = { saved -> GradeForm(saved[0], saved[1].toBoolean(), parseGradeBook(saved[2]), saved[3].toBoolean(), saved.drop(4).chunked(2).map { it[0] to it[1] }) },
)

/** Holds the dialog of one mark, saved with the screen. What it returns opens it. */
@Composable
internal fun rememberGradeForms(model: CompanionModel): (GradeForm) -> Unit {
    var open by rememberSaveable(stateSaver = GradeFormSaver) { mutableStateOf<GradeForm?>(null) }
    open?.let { form ->
        val close = { open = null }
        // False, and the dialog stays, when its school is not found or gone.
        fun stored(save: (SchoolView) -> Boolean) = (model.viewOf(form)?.let(save) == true).also { if (it) close() }
        if (form.collective) CollectiveGradeDialog(form.courseId, form.entry.collective.firstOrNull(), close) { grade -> stored { model.saveCollectiveGrade(grade, it) } }
        else OwnGradeDialog(form.courseId, form.entry.own.firstOrNull(), close) { grade -> stored { model.saveOwnGrade(grade, it) } }
    }
    return { open = it }
}

@Composable
fun OwnGradeDialog(courseId: String, existing: OwnGrade?, onDismiss: () -> Unit, onSave: (OwnGrade) -> Boolean) {
    var title by rememberSaveable { mutableStateOf(existing?.title.orEmpty()) }
    var mark by rememberSaveable { mutableStateOf(existing?.mark?.let { uiMark(it, 3) }.orEmpty()) }
    var weight by rememberSaveable { mutableStateOf(existing?.weight?.let { uiMark(it, 3) } ?: "1") }
    var date by rememberSaveable { mutableStateOf(existing?.date?.ifBlank { LocalDate.now().toString() } ?: LocalDate.now().toString()) }
    val opened = rememberSaveable { arrayListOf(title, mark, weight, date) }
    var discard by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    fun requestClose() { if (listOf(title, mark, weight, date) != opened) discard = true else onDismiss() }
    val number = parseMarkField(mark)
    val factor = parseWeightField(weight)
    val iso = parseGradeDate(date)
    val ready = number != null && factor != null && iso != null
    AlertDialog(onDismissRequest = ::requestClose, modifier = Modifier.imePadding(), shape = MaterialTheme.shapes.extraLarge, title = { Text(if (existing == null) t(R.string.add_your_mark) else t(R.string.edit_your_mark)) }, text = {
        WithSaveError(failed) { Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(t(R.string.counted_in_this_subject_your_promotion_points_an), style = MaterialTheme.typography.bodySmall)
            OutlinedTextField(title, { title = it }, label = { Text(t(R.string.name)) }, singleLine = true, shape = MaterialTheme.shapes.small)
            OutlinedTextField(mark, { mark = it }, label = { Text(t(R.string.mark_1_to_6)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            OutlinedTextField(weight, { weight = it }, label = { Text(t(R.string.weight_3)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            OutlinedTextField(date, { date = it }, label = { Text(t(R.string.date)) }, singleLine = true, supportingText = { Text(t(R.string.s_4_11_2026_or_2026_11_04)) })
        } }
    }, confirmButton = {
        TextButton(onClick = {
            failed = !onSave(OwnGrade(existing?.id ?: UUID.randomUUID().toString(), courseId, title.trim().ifBlank { t(R.string.own_mark) }, number!!, factor!!, iso!!))
        }, enabled = ready) { Text(t(R.string.save)) }
    }, dismissButton = { TextButton(onClick = ::requestClose) { Text(t(R.string.cancel)) } })
    if (discard) DiscardDialog(t(if (existing == null) R.string.discard_mark_title else R.string.discard_changes_title), { discard = false }) { discard = false; onDismiss() }
}

/** The fields of a mark's dialog, with what is said when Save could not store it. */
@Composable
private fun WithSaveError(failed: Boolean, fields: @Composable () -> Unit) = Column {
    Box(Modifier.weight(1f, fill = false)) { fields() }
    if (failed) Text(t(R.string.mark_not_saved), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 8.dp))
}

private data class PartDraft(val id: String, val title: String, val mark: String, val weight: String)

@Composable
fun CollectiveGradeDialog(courseId: String, existing: CollectiveGrade?, onDismiss: () -> Unit, onSave: (CollectiveGrade) -> Boolean) {
    var title by rememberSaveable { mutableStateOf(existing?.title.orEmpty()) }
    var weight by rememberSaveable { mutableStateOf(existing?.weight?.let { uiMark(it, 3) } ?: "1") }
    var date by rememberSaveable { mutableStateOf(existing?.date?.ifBlank { LocalDate.now().toString() } ?: LocalDate.now().toString()) }
    val drafts = rememberSaveable(saver = listSaver<SnapshotStateList<PartDraft>, String>(
        save = { list -> list.flatMap { listOf(it.id, it.title, it.mark, it.weight) } },
        restore = { saved -> saved.chunked(4).map { PartDraft(it[0], it[1], it[2], it[3]) }.toMutableStateList() },
    )) {
        mutableStateListOf<PartDraft>().apply {
            val seed = existing?.parts?.takeIf { it.isNotEmpty() }
            if (seed == null) {
                add(PartDraft(UUID.randomUUID().toString(), "", "", "1"))
                add(PartDraft(UUID.randomUUID().toString(), "", "", "1"))
            } else {
                seed.forEach { add(PartDraft(it.id.ifBlank { UUID.randomUUID().toString() }, it.title, uiMark(it.mark, 3), uiMark(it.weight, 3))) }
            }
        }
    }
    fun typed() = arrayListOf(title, weight, date).apply { drafts.forEach { add(it.title); add(it.mark); add(it.weight) } }
    val opened = rememberSaveable { typed() }
    var discard by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    fun requestClose() { if (typed() != opened) discard = true else onDismiss() }
    val parts = drafts.mapNotNull { draft ->
        val mark = parseMarkField(draft.mark)
        val factor = parseWeightField(draft.weight)
        if (mark == null || factor == null) null else CollectivePart(draft.id, draft.title.trim().ifBlank { t(R.string.partial_test_name) }, mark, factor)
    }
    val factor = parseWeightField(weight)
    val iso = parseGradeDate(date)
    val ready = title.isNotBlank() && parts.size >= 2 && parts.size == drafts.size && factor != null && iso != null
    AlertDialog(onDismissRequest = ::requestClose, modifier = Modifier.imePadding(), shape = MaterialTheme.shapes.extraLarge, title = { Text(if (existing == null) t(R.string.collective_grade) else t(R.string.edit_collective_grade)) }, text = {
        WithSaveError(failed) { Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(t(R.string.partial_tests_combine_into_one_sammelnote_only_t), style = MaterialTheme.typography.bodySmall)
            OutlinedTextField(title, { title = it }, label = { Text(t(R.string.name)) }, singleLine = true, shape = MaterialTheme.shapes.small)
            OutlinedTextField(date, { date = it }, label = { Text(t(R.string.date)) }, singleLine = true, shape = MaterialTheme.shapes.small)
            OutlinedTextField(weight, { weight = it }, label = { Text(t(R.string.weight_in_the_subject)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            drafts.forEachIndexed { index, draft ->
                Text(t(R.string.partial_test, index + 1), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                OutlinedTextField(draft.title, { drafts[index] = draft.copy(title = it) }, label = { Text(t(R.string.name)) }, singleLine = true, shape = MaterialTheme.shapes.small)
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedTextField(draft.mark, { drafts[index] = draft.copy(mark = it) }, label = { Text(t(R.string.mark)) }, modifier = Modifier.weight(1f), singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                    OutlinedTextField(draft.weight, { drafts[index] = draft.copy(weight = it) }, label = { Text(t(R.string.weight_3)) }, modifier = Modifier.weight(1f), singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                }
                if (drafts.size > 2) TextButton(onClick = { drafts.removeAt(index) }) { Text(t(R.string.remove_partial_test)) }
            }
            TextButton(onClick = { drafts.add(PartDraft(UUID.randomUUID().toString(), "", "", "1")) }) { Text(t(R.string.add_partial_test)) }
            val value = collectiveValue(parts)
            if (value != null) Text(t(R.string.counts_as, uiMark(value)), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.primary)
        } }
    }, confirmButton = {
        TextButton(onClick = {
            failed = !onSave(CollectiveGrade(existing?.id ?: UUID.randomUUID().toString(), courseId, title.trim(), iso!!, factor!!, parts))
        }, enabled = ready) { Text(t(R.string.save)) }
    }, dismissButton = { TextButton(onClick = ::requestClose) { Text(t(R.string.cancel)) } })
    if (discard) DiscardDialog(t(if (existing == null) R.string.discard_mark_title else R.string.discard_changes_title), { discard = false }) { discard = false; onDismiss() }
}

@Composable
fun GradeAdjustmentDialog(mark: WeightedMark, decimals: Int, existing: GradeAdjustment?, onDismiss: () -> Unit, onSave: (GradeAdjustment) -> Unit, onRestore: () -> Unit) {
    var overrideMark by rememberSaveable { mutableStateOf(existing?.mark?.let { uiMark(it, 3) }.orEmpty()) }
    var overrideWeight by rememberSaveable { mutableStateOf(existing?.weight?.let { uiMark(it, 3) }.orEmpty()) }
    var excluded by rememberSaveable { mutableStateOf(existing?.excluded == true) }
    val parsedMark = parseMarkField(overrideMark)
    val parsedWeight = parseWeightField(overrideWeight)
    val markOk = overrideMark.isBlank() || parsedMark != null
    val weightOk = overrideWeight.isBlank() || parsedWeight != null
    AlertDialog(onDismissRequest = onDismiss, modifier = Modifier.imePadding(), shape = MaterialTheme.shapes.extraLarge, title = { Text(mark.label.ifBlank { t(R.string.school_mark) }, maxLines = 2, overflow = TextOverflow.Ellipsis) }, text = {
        Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(t(R.string.school_mark_weight_the_original_stays_visible_th, uiMark(mark.displayMark, decimals), uiMark(mark.displayWeight)), style = MaterialTheme.typography.bodySmall)
            OutlinedTextField(overrideMark, { overrideMark = it }, label = { Text(t(R.string.your_mark)) }, placeholder = { Text(uiMark(mark.displayMark, decimals)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            OutlinedTextField(overrideWeight, { overrideWeight = it }, label = { Text(t(R.string.your_weight)) }, placeholder = { Text(uiMark(mark.displayWeight)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            ToggleRow(t(R.string.exclude_from_your_average), t(R.string.the_school_mark_stays_on_this_page), excluded) { excluded = it }
            if (existing != null) TextButton(onClick = onRestore) { Text(t(R.string.restore_school_mark)) }
        }
    }, confirmButton = {
        TextButton(onClick = {
            onSave(GradeAdjustment(mark.targetId, if (overrideMark.isBlank()) null else parsedMark, if (overrideWeight.isBlank()) null else parsedWeight, excluded))
        }, enabled = markOk && weightOk && mark.targetId.isNotBlank()) { Text(t(R.string.save)) }
    }, dismissButton = { TextButton(onClick = onDismiss) { Text(t(R.string.cancel)) } })
}
