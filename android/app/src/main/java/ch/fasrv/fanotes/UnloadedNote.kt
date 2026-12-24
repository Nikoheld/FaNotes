package ch.fasrv.fanotes

import android.view.ViewGroup
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ch.fasrv.fanotes.vault.NoteKind

/** Why the handwriting of a note is not on its page. */
enum class InkMissing(internal val reason: String) {
    /** Over the read limit, or the memory ran out. */
    TOO_LARGE("Für die Handschrift reicht der freie Arbeitsspeicher gerade nicht. Schließe andere Notizen und lade sie erneut."),
    /** The note names handwriting whose file is not on this device yet. */
    PENDING("Die Handschrift ist noch nicht auf diesem Tablet angekommen. Sie erscheint nach der Synchronisierung von selbst."),
    /** The file is there and cannot be read. */
    UNREADABLE("Die Datei mit der Handschrift lässt sich nicht lesen."),
}

/** A note shown without its handwriting: to read only, because nothing put on it could be saved. */
data class UnloadedNote(val path: String, val title: String, val kind: NoteKind, val missing: InkMissing)

/** Says that the handwriting is missing and why, and offers to load it again. */
@Composable
internal fun UnloadedBanner(note: UnloadedNote, onLoad: () -> Unit, modifier: Modifier = Modifier) {
    Surface(modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.secondaryContainer, contentColor = MaterialTheme.colorScheme.onSecondaryContainer) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(ui("Handschrift nicht geladen: nur lesen"), fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                Text(ui(note.missing.reason), style = MaterialTheme.typography.bodySmall)
            }
            TextButton(onClick = onLoad) { Text(ui("Erneut laden")) }
        }
    }
}

/** The main view of a note without its handwriting: its text and PDF pages, to scroll and zoom. */
@Composable
internal fun UnloadedPage(model: FaNotesViewModel, note: UnloadedNote, markdown: String, backdrop: List<BackdropSlice>, token: Int, modifier: Modifier) {
    val images by model.paperImages.collectAsStateWithLifecycle()
    val drawn = remember { intArrayOf(token) }
    Column(modifier) {
        UnloadedBanner(note, model::loadUnloadedAgain)
        AndroidView(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            factory = { context ->
                InkSurfaceView(context).apply {
                    layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                    readOnly = true
                    showMarkdown = true
                    session = model.session
                }
            },
            update = { view ->
                val metrics = ch.fasrv.fanotes.desk.editorMetrics(model.effectiveDesk())
                view.editorFontPx = metrics.fontSizePx * view.resources.configuration.fontScale
                view.editorLineHeight = metrics.lineHeight.toFloat()
                view.contentWidthPx = metrics.contentWidthPx.toFloat()
                view.readableLineLength = metrics.readableLineLength
                view.setEditorFont(metrics.editorFontId)
                view.applyWorkspaceKind(model.effectiveDesk()["background"].orEmpty())
                view.zoomMax = metrics.zoomMax.toFloat()
                view.zoomSpeed = metrics.zoomSpeed
                view.onFollowMarkdown = { target, web, anchor -> openFollowedLink(view.context, model, target, web, anchor) }
                if (view.paperImages !== images) view.paperImages = images
                if (view.markdown != markdown) { view.markdown = markdown; view.invalidate() }
                if (view.backdropSource !== backdrop) { view.backdrop = backdrop; view.pageFrames = pdfPageFrames(backdrop); view.invalidate() }
                if (drawn[0] != token) { drawn[0] = token; view.refresh() }
                // Another note starts at its own place, not where the last one was moved to.
                if (view.tag != note.path) { view.tag = note.path; view.reload() }
            },
        )
    }
}
