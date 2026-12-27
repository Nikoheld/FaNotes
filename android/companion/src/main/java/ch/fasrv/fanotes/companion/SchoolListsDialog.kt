package ch.fasrv.fanotes.companion

import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.Restore
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier

/** A school's address as a person writes it. */
internal fun shownSchool(address: String): String = address.trim().replace(Regex("^https?://"), "").removePrefix("www.").trimEnd('/')

/** After another school was connected: keep the lists, or put them away. Closing it without an answer keeps them. */
@Composable
fun SchoolListsDialog(model: CompanionModel) {
    val (old, new) = model.listsQuestion ?: return
    AlertDialog(onDismissRequest = model::keepLists, shape = MaterialTheme.shapes.extraLarge,
        title = { Text(t(R.string.lists_question_title), style = MaterialTheme.typography.headlineSmall) },
        // Scrolls where large text on a small phone leaves no room for all of it.
        text = { Text(t(R.string.lists_question, shownSchool(old), shownSchool(new)), Modifier.verticalScroll(rememberScrollState()), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) },
        confirmButton = { TextButton(onClick = model::keepLists) { Text(t(R.string.lists_keep), style = MaterialTheme.typography.labelLarge) } },
        dismissButton = { TextButton(onClick = { model.putListsAway(onlySeen = true) }) { Text(t(R.string.lists_put_away), style = MaterialTheme.typography.labelLarge) } })
}

/** The rows under "Your lists" in the connection settings. */
@Composable
internal fun SchoolListsSettings(model: CompanionModel) {
    var confirm by remember { mutableStateOf(false) }
    Group {
        model.listCopies.forEachIndexed { index, copy ->
            if (index > 0) FineDivider()
            val school = shownSchool(copy.school).ifEmpty { t(R.string.school_connection) }
            SettingRow(Icons.Outlined.Restore, t(R.string.lists_bring_back, school), t(R.string.lists_put_away_on, updatedLabel(copy.at)), chevron = false, whole = true) {
                model.bringBackLists(copy.path)
            }
        }
        if (model.hasLists) {
            if (model.listCopies.isNotEmpty()) FineDivider()
            SettingRow(Icons.Outlined.Inventory2, t(R.string.lists_put_away_all), t(R.string.lists_put_away_what), chevron = false, whole = true) { confirm = true }
        }
    }
    if (confirm) ConfirmDialog(t(R.string.lists_put_away_all), t(R.string.lists_put_away_body), t(R.string.lists_put_away), { confirm = false }) {
        confirm = false
        model.putListsAway(onlySeen = false)
    }
}
