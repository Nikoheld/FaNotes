package ch.fasrv.fanotes.companion

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.SettingsBackupRestore
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ch.fasrv.fanotes.vault.recoverySizeLabel
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** The library's one line about copies the user has not seen yet; it goes once the list was opened. */
@Composable
fun RecoveryLine(model: CompanionModel) {
    val count = model.recovery.items.size
    Box(Modifier.padding(top = 12.dp)) {
        Group {
            SettingRow(Icons.Outlined.SettingsBackupRestore, t(R.string.recovery_notice_title), tp(R.plurals.recovery_count, count, count), tone = StateTone.Warning) {
                model.navigate(Page.Recovery)
            }
        }
    }
}

private fun keptAt(millis: Long): String = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
    .withLocale(AppLanguage.locale()).format(Instant.ofEpochMilli(millis).atZone(ZoneId.systemDefault()))

private fun nameOf(item: LostWork): String =
    item.name ?: t(if (item.note != null) R.string.recovery_unknown_note else R.string.recovery_unknown_file)

/** Work that could not be saved: each copy opens as something new, and only the user deletes it. */
@Composable
fun RecoveryScreen(model: CompanionModel) {
    val list = model.recovery
    LaunchedEffect(model.tree) { list.refresh() }
    LaunchedEffect(list.items) { if (list.loaded) list.seen() }
    if (!list.loaded) { Box(Modifier.padding(horizontal = Space.page)) { SkeletonRows(3) }; return }
    val items = list.items
    ScreenList {
        item(key = "help") {
            Text(t(R.string.recovery_help), Modifier.padding(vertical = 12.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (items.isEmpty()) item(key = "empty") { EmptyState(Icons.Outlined.SettingsBackupRestore, t(R.string.recovery_empty_title), t(R.string.recovery_empty_body)) }
        itemsIndexed(items, key = { _, it -> "${it.note != null}:${it.file.name}" }) { index, item ->
            GroupItem(index, items.size) { RecoveryRow(list, item) }
        }
    }
    list.asking?.let { item ->
        ConfirmDialog(t(R.string.recovery_delete_title), t(R.string.recovery_delete_body, nameOf(item), recoverySizeLabel(item.size)), t(R.string.delete), list::dismissQuestion) { list.delete() }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RecoveryRow(list: RecoveryList, item: LostWork) {
    val name = nameOf(item)
    val idle = list.opening == null
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 4.dp)) {
        // Read as one by TalkBack; the two buttons name the copy themselves.
        Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}) {
            Text(name, style = MaterialTheme.typography.titleMedium, maxLines = 3, overflow = TextOverflow.Ellipsis)
            Text(t(R.string.recovery_meta, keptAt(item.keptAt), recoverySizeLabel(item.size)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (!item.complete) Text(t(R.string.recovery_incomplete), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
        val openLabel = t(if (item.note != null) R.string.recovery_open_note_label else R.string.recovery_open_file_label, name)
        val deleteLabel = t(R.string.recovery_delete_label, name)
        FlowRow(Modifier.fillMaxWidth()) {
            TextButton(onClick = { list.open(item) }, enabled = idle, modifier = Modifier.semantics { contentDescription = openLabel }) {
                Text(t(if (item.note != null) R.string.recovery_open_note else R.string.recovery_open_file))
            }
            TextButton(onClick = { list.ask(item) }, enabled = idle, modifier = Modifier.semantics { contentDescription = deleteLabel }) {
                Text(t(R.string.delete), color = if (idle) MaterialTheme.colorScheme.error else LocalContentColor.current)
            }
        }
        if (list.opening == item.file) LinearProgressIndicator(Modifier.fillMaxWidth().padding(bottom = 8.dp, end = 8.dp), trackColor = LocalCompanionSemantics.current.sunken)
    }
}

/** What the user has to read about a copy that could not be opened, or opened with something missing. */
@Composable
fun RecoveryProblemDialog(model: CompanionModel) {
    val (title, body) = model.recovery.problem ?: return
    AlertDialog(onDismissRequest = model.recovery::dismissProblem, shape = MaterialTheme.shapes.extraLarge,
        title = { Text(title, style = MaterialTheme.typography.headlineSmall) },
        text = { Text(body, Modifier.verticalScroll(rememberScrollState()), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) },
        confirmButton = { TextButton(onClick = model.recovery::dismissProblem) { Text(t(R.string.close), style = MaterialTheme.typography.labelLarge) } })
}

/** A note that cannot be saved is being left: its changes are in a recovery copy, and the person decides. */
@Composable
fun LeaveUnsavedDialog(model: CompanionModel) {
    if (model.leaveQuestion?.editor?.let { it === model.editor } != true) return
    AlertDialog(onDismissRequest = model::stayInNote, shape = MaterialTheme.shapes.extraLarge,
        title = { Text(t(R.string.leave_unsaved_title), style = MaterialTheme.typography.headlineSmall) },
        text = { Text(t(R.string.leave_unsaved_body, t(R.string.recovery_copies)), Modifier.verticalScroll(rememberScrollState()), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) },
        confirmButton = { TextButton(onClick = { model.leaveNote() }) { Text(t(R.string.leave_unsaved_leave), style = MaterialTheme.typography.labelLarge) } },
        dismissButton = { TextButton(onClick = model::stayInNote) { Text(t(R.string.leave_unsaved_stay), style = MaterialTheme.typography.labelLarge) } })
}
