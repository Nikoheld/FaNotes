package ch.fasrv.fanotes

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ch.fasrv.fanotes.vault.RecoveryCopy
import ch.fasrv.fanotes.vault.recoverySizeLabel
import ch.fasrv.fanotes.vault.titleOf

@Composable
internal fun RecoveryCopiesHost(model: FaNotesViewModel) {
    val copies by model.recoveryCopies.collectAsStateWithLifecycle()
    val restoring by model.restoringCopy.collectAsStateWithLifecycle()
    copies?.let { shown ->
        RecoveryCopiesDialog(shown, restoring != null, model::restoreRecoveryCopy, model::askDeleteRecoveryCopy, model::closeRecoveryCopies)
    }
}

/** Work that could not be saved into its note: each copy opens as a new note, and only the user deletes it. */
@Composable
private fun RecoveryCopiesDialog(
    copies: List<RecoveryCopy>,
    busy: Boolean,
    onRestore: (RecoveryCopy) -> Unit,
    onDelete: (RecoveryCopy) -> Unit,
    onDismiss: () -> Unit,
) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val scrim = remember { MutableInteractionSource() }
        val card = remember { MutableInteractionSource() }
        val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.PROMPT_RADIUS_DP).dp)
        val rule = MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.SEARCH_RULE_ALPHA)
        Box(
            Modifier.fillMaxSize().background(Color(ch.fasrv.fanotes.desk.PALETTE_SCRIM)).clickable(interactionSource = scrim, indication = null, onClick = onDismiss),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier
                    .padding(ch.fasrv.fanotes.desk.PROMPT_INSET_DP.dp)
                    .width(ch.fasrv.fanotes.desk.promptWidthDp(LocalConfiguration.current.screenWidthDp).dp)
                    .clickable(interactionSource = card, indication = null, onClick = {})
                    .clip(shape)
                    .border(1.dp, rule, shape)
                    .background(LocalStatusInk.current.panelStrong)
                    .padding(ch.fasrv.fanotes.desk.PROMPT_PAD_DP.dp),
                verticalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.PROMPT_GAP_DP.dp),
            ) {
                Text(ui("Sicherungskopien"), fontSize = ch.fasrv.fanotes.desk.PROMPT_TITLE_SP.sp, fontWeight = FontWeight(650), letterSpacing = (-0.02).em)
                Text(
                    ui("Arbeit, die sich nicht in ihrer Notiz speichern ließ. Eine Kopie öffnet sich als neue Notiz und bleibt hier, bis du sie löschst."),
                    fontSize = 12.sp,
                    color = LocalStatusInk.current.muted,
                    lineHeight = 17.sp,
                )
                if (copies.isEmpty()) {
                    Text(ui("Es gibt keine Sicherungskopien."), fontSize = 14.sp, color = LocalStatusInk.current.soft)
                } else {
                    Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        copies.forEach { copy -> CopyRow(copy, busy, { onRestore(copy) }, { onDelete(copy) }) }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                    PromptButton(ui("Schließen"), primary = true, onClick = onDismiss)
                }
            }
        }
    }
}

@Composable
private fun CopyRow(copy: RecoveryCopy, busy: Boolean, onRestore: () -> Unit, onDelete: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        val path = copy.path
        Text(path?.let(::titleOf) ?: ui("Unbekannte Notiz"), fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (path != null) Text(path, fontSize = 12.sp, color = LocalStatusInk.current.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
        val saved = trashWhen(copy.savedAt ?: java.time.Instant.ofEpochMilli(copy.modifiedAt).toString())
        Text("$saved · ${recoverySizeLabel(copy.size)}", fontSize = 12.sp, color = LocalStatusInk.current.muted)
        if (!copy.complete) Text(ui("Beschädigt oder abgeschnitten: Es lässt sich nur ein Teil öffnen."), fontSize = 12.sp, color = MaterialTheme.colorScheme.error)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = onRestore, enabled = !busy) { Text(ui("Als neue Notiz öffnen")) }
            TextButton(onClick = onDelete, enabled = !busy) { Text(ui("Löschen")) }
        }
    }
}
