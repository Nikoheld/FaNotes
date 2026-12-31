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
import ch.fasrv.fanotes.vault.PdfInkHeld

/** Why the handwriting of a note is not on its page. */
enum class InkMissing(internal val reason: String) {
    /** Over the read limit, or the memory ran out. */
    TOO_LARGE("Für die Handschrift reicht der freie Arbeitsspeicher gerade nicht. Schließe andere Notizen und lade sie erneut."),
    /** The note names handwriting whose file is not on this device yet. */
    PENDING("Die Handschrift ist noch nicht auf diesem Tablet angekommen. Sie erscheint nach der Synchronisierung von selbst."),
    /** A PDF: a file of its name is on its way, perhaps a note (11.6). */
    NAME_ARRIVING(PENDING.reason),
    /** The file is there and cannot be read. */
    UNREADABLE("Die Datei mit der Handschrift lässt sich nicht lesen."),
    /** A PDF: a note has its name, and what is drawn under it is not certainly the PDF's (FANOTE_FORMAT.md 11.6). */
    MAYBE_ANOTHERS(PdfInkHeld.MAYBE_HIDDEN.sentence),
    NAME_TAKEN(PdfInkHeld.NAME_TAKEN.sentence);

    /** The PDF gets handwriting again under a name of its own, not by loading it again. */
    val needsOwnName: Boolean get() = this == MAYBE_ANOTHERS || this == NAME_TAKEN
    /** A name that never arrives must not keep the PDF read-only for good; while a sync runs, it may still come. */
    fun offersOwnName(syncing: Boolean): Boolean = needsOwnName || this == NAME_ARRIVING && !syncing
    /** What a refused stroke or edit says. */
    internal val refusal: String get() = if (needsOwnName) reason else INK_NOT_LOADED_NOTICE

    companion object {
        fun of(held: PdfInkHeld) = when (held) {
            PdfInkHeld.MAYBE_HIDDEN -> MAYBE_ANOTHERS
            PdfInkHeld.NAME_TAKEN -> NAME_TAKEN
            PdfInkHeld.ARRIVING -> NAME_ARRIVING
        }
    }
}

/** A note shown without its handwriting: to read only, because nothing put on it could be saved. */
data class UnloadedNote(val path: String, val title: String, val kind: NoteKind, val missing: InkMissing)

/** Says that the handwriting is missing and why, and offers to load it again, or to give the PDF its own name. */
@Composable
internal fun UnloadedBanner(note: UnloadedNote, syncing: Boolean, onLoad: () -> Unit, onOwnName: () -> Unit, modifier: Modifier = Modifier) {
    Surface(modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.secondaryContainer, contentColor = MaterialTheme.colorScheme.onSecondaryContainer) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                if (!note.missing.needsOwnName) Text(ui("Handschrift nicht geladen: nur lesen"), fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                Text(ui(note.missing.reason), style = MaterialTheme.typography.bodySmall)
            }
            Column(horizontalAlignment = Alignment.End) {
                if (!note.missing.needsOwnName) TextButton(onClick = onLoad) { Text(ui("Erneut laden")) }
                if (note.missing.offersOwnName(syncing)) TextButton(onClick = onOwnName) { Text(ui("Dem PDF einen eigenen Namen geben")) }
            }
        }
    }
}

/** The main view of a note without its handwriting: its text and PDF pages, to scroll and zoom. */
@Composable
internal fun UnloadedPage(model: FaNotesViewModel, note: UnloadedNote, markdown: String, backdrop: List<BackdropSlice>, token: Int, modifier: Modifier) {
    val images by model.paperImages.collectAsStateWithLifecycle()
    val sync by model.sync.collectAsStateWithLifecycle()
    val drawn = remember { intArrayOf(token) }
    Column(modifier) {
        UnloadedBanner(note, sync.status == ch.fasrv.fanotes.sync.SyncStatus.SYNCING, model::loadUnloadedAgain, { model.givePdfItsOwnName(note.path) })
        AndroidView(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            factory = { context ->
                InkSurfaceView(context).apply {
                    layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                    readOnly = true
                    showMarkdown = true
                    session = model.session
                    onRefusedPen = model::penRefused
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
