package ch.fasrv.fanotes

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.VaultNode
import java.text.Normalizer

private val MARKS = Regex("\\p{M}")
private fun plain(text: String) = Normalizer.normalize(text, Normalizer.Form.NFKD).replace(MARKS, "").lowercase()

/** The notes that can be inserted on the tablet and match every word of [query], in the order of the tree. */
internal fun insertableNotes(notes: List<VaultNode>, query: String): List<VaultNode> {
    val words = plain(query).split(Regex("\\s+")).filter { it.isNotEmpty() }
    return notes.filter { note -> (note.kind == NoteKind.MARKDOWN) && plain(note.path).let { path -> words.all { it in path } } }
}

/** Pick a note of the vault or a `.fanote` file; its content goes below that of the open note. */
@Composable
fun NoteInsertDialog(model: FaNotesViewModel) {
    val state by model.noteInsert.state.collectAsStateWithLifecycle()
    if (state == NoteInsertFlow.State.Closed) return
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? -> if (uri != null) model.noteInsert.insertPicked(uri) }
    val tree by model.tree.collectAsStateWithLifecycle()
    val open by model.open.collectAsStateWithLifecycle()
    var query by remember { mutableStateOf("") }
    val shown = remember(tree, query) { insertableNotes(model.flatNotes(), query) }
    val working = state == NoteInsertFlow.State.Working
    val muted = LocalStatusInk.current.muted
    val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(12).dp)
    Dialog(onDismissRequest = { model.noteInsert.close() }) {
        Column(
            Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .clip(shape)
                .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.PREVIEW_BORDER_STRONG_ALPHA), shape)
                .background(MaterialTheme.colorScheme.surface)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(ui("Notiz einfügen"), fontSize = 16.sp, fontWeight = FontWeight.Bold)
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                enabled = !working,
                singleLine = true,
                placeholder = { Text(ui("Notiz suchen …")) },
                modifier = Modifier.fillMaxWidth(),
            )
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 320.dp)) {
                items(shown, key = { it.path }) { note ->
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(8).dp))
                            .clickable(enabled = !working) { model.noteInsert.insertVaultNote(note.path) }
                            .heightIn(min = 48.dp)
                            .padding(horizontal = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(note.name.removeSuffix(".fanote").removeSuffix(".md"), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Text(
                            if (note.path == open?.path) ui("diese Notiz") else note.path.substringBeforeLast('/', ""),
                            fontSize = 12.sp, color = muted, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 180.dp),
                        )
                    }
                }
            }
            if (shown.isEmpty()) Text(ui("Keine Notiz gefunden."), fontSize = 13.sp, color = muted)
            val failed = state as? NoteInsertFlow.State.Failed
            val line = if (working) ui("Notiz wird eingefügt …") else ui(failed?.message ?: "Kommt unter den bisherigen Inhalt. Die andere Notiz bleibt unverändert.")
            Text(
                line,
                fontSize = 13.sp,
                color = if (failed != null) MaterialTheme.colorScheme.error else muted,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
            if (working) ui("Notiz wird eingefügt …").let { label -> LinearProgressIndicator(Modifier.fillMaxWidth().semantics { contentDescription = label }) }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                // No file type of its own is registered for `.fanote` everywhere, so every file can be picked; it is checked when read.
                TextButton(onClick = { picker.launch(arrayOf("*/*")) }, enabled = !working) { Text(ui("Aus Datei …")) }
                TextButton(onClick = { model.noteInsert.close() }) { Text(ui("Abbrechen")) }
            }
        }
    }
}
