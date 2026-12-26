package ch.fasrv.fanotes.companion

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable

/** After a change of the school address: whether the lists made at the old one come along. Needs an answer. */
@Composable
fun SchoolAddressDialog(model: CompanionModel) {
    val (before, now) = model.addressQuestion ?: return
    fun shown(address: String) = address.removePrefix("https://").removePrefix("www.").trimEnd('/')
    AlertDialog(onDismissRequest = {}, shape = MaterialTheme.shapes.extraLarge,
        title = { Text(t(R.string.school_address_question), style = MaterialTheme.typography.headlineSmall) },
        text = { Text(t(R.string.school_address_text, shown(before), shown(now)), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) },
        confirmButton = { TextButton(onClick = { model.answerAddress(true) }) { Text(t(R.string.school_address_same), style = MaterialTheme.typography.labelLarge) } },
        dismissButton = { TextButton(onClick = { model.answerAddress(false) }) { Text(t(R.string.school_address_other), style = MaterialTheme.typography.labelLarge) } })
}
