package ch.fasrv.fanotes.companion

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ch.fasrv.fanotes.schulnetz.subjectColor
import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.displayNoteTitle
import ch.fasrv.fanotes.vault.VaultNode

/** The ids of the library filters; "browse" is the folder view. */
const val LIBRARY_BROWSE = "browse"
const val LIBRARY_RECENT = "recent"
const val LIBRARY_PDFS = "pdfs"

/** The notes a flat library filter lists, newest first. */
fun libraryFlat(mode: String, tree: List<VaultNode>): List<VaultNode> {
    val all = flattenNotes(tree).sortedByDescending { it.modifiedAt }
    return if (mode == LIBRARY_PDFS) all.filter { it.kind == NoteKind.PDF } else all
}

/** The note the "Weiterschreiben" card offers: the most recently edited one. */
fun continueNote(tree: List<VaultNode>): VaultNode? = flattenNotes(tree).maxByOrNull { it.modifiedAt }

/** Filter pills of the library: a filled one for the chosen filter, outlined ones for the rest. */
@Composable
fun LibraryTabs(choices: List<Pair<String, String>>, selected: String, onSelect: (String) -> Unit, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    Row(modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        choices.forEach { (id, label) ->
            val chosen = id == selected
            Box(Modifier.heightIn(min = 48.dp).selectable(chosen, onClick = { onSelect(id) }, role = Role.Tab), contentAlignment = Alignment.Center) {
                Text(label, style = MaterialTheme.typography.labelLarge, color = if (chosen) scheme.surface else scheme.onSurface, maxLines = 1,
                    modifier = Modifier.clip(CircleShape).background(if (chosen) scheme.onSurface else scheme.surface, CircleShape)
                        .then(if (chosen) Modifier else Modifier.border(1.dp, LocalCompanionSemantics.current.hairline, CircleShape))
                        .padding(horizontal = 14.dp, vertical = 8.dp))
            }
        }
    }
}



/** A small quiet pill: the folder of a note, when it was edited. */
@Composable
private fun MetaPill(text: String, dot: Color? = null) {
    Row(Modifier.background(LocalCompanionSemantics.current.sunken, CircleShape).padding(horizontal = 10.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (dot != null) Box(Modifier.size(8.dp).background(dot, CircleShape))
        Text(text, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** The colour of a folder: its subject colour when the name is one, else the stable colour of the name. */
@Composable
fun folderColor(model: CompanionModel, name: String): Color = remember(name, model.colors) { paletteColor(subjectColor(name, "", model.colors)) }

/** "Weiterschreiben": the last edited note as a card with its preview, text, folder and time. */
@Composable
fun ContinueCard(model: CompanionModel, node: VaultNode, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val preview = rememberNotePreview(model, node)
    val title = displayNoteTitle(node.name, t(R.string.untitled_note))
    val folder = folderOf(node).substringAfterLast('/')
    val ago = editAgoText(node.modifiedAt, System.currentTimeMillis())
    val excerpt = noteExcerpt(node, preview)
    Surface(onClick = onClick, color = scheme.surface, shape = MaterialTheme.shapes.extraLarge, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(14.dp).semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            NoteThumb(model, node, preview, width = 84.dp, height = 112.dp)
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(Icons.Outlined.Edit, null, Modifier.size(16.dp), tint = scheme.primary)
                    Text(t(R.string.library_continue), style = MaterialTheme.typography.labelLarge, color = scheme.primary, maxLines = 1)
                }
                Text(title, style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp))
                if (excerpt.isNotBlank()) Text(excerpt.replace('\n', ' '), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp))
                Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (folder.isNotBlank()) Box(Modifier.weight(1f, fill = false)) { MetaPill(folder, folderColor(model, folder)) }
                    MetaPill(ago)
                }
            }
        }
    }
}

/** The strip below the card that names the note fitting the next lesson. Only shown when the matcher found one. */
@Composable
fun LessonNoteStrip(title: String, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.large).background(scheme.primaryContainer).clickable(role = Role.Button, onClick = onClick).heightIn(min = 48.dp).padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Icon(Icons.Outlined.Schedule, null, Modifier.size(20.dp), tint = scheme.primary)
        Text(t(R.string.library_lesson_strip, title), style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * Folders as compact tiles that scroll sideways when there are more than three. The overflow button of a tile opens the
 * same actions as before (upload here, rename, move, delete).
 */
@Composable
fun FolderTiles(model: CompanionModel, folders: List<VaultNode>, onOpen: (VaultNode) -> Unit, onMore: (VaultNode) -> Unit, modifier: Modifier = Modifier) {
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val gap = 8.dp
        val fit = (maxWidth - gap * (folders.size - 1)) / folders.size
        // Three tiles share the row while their names fit; otherwise they keep a readable width and scroll.
        val width = if (folders.size <= 3 && fit >= 120.dp) fit else 140.dp
        Row(Modifier.horizontalScroll(rememberScrollState()).height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(gap)) {
            folders.forEach { folder -> FolderTile(model, folder, Modifier.width(width).fillMaxHeight(), { onOpen(folder) }, { onMore(folder) }) }
        }
    }
}

@Composable
private fun FolderTile(model: CompanionModel, folder: VaultNode, modifier: Modifier, onOpen: () -> Unit, onMore: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val color = folderColor(model, folder.name)
    val count = remember(folder) { flattenNotes(folder.children).size }
    val countText = tp(R.plurals.note_count, count, count)
    val actions = t(R.string.actions_for, folder.name)
    Surface(color = scheme.surface, shape = MaterialTheme.shapes.large, modifier = modifier) {
        Box(Modifier.clickable(role = Role.Button, onClick = onOpen)
            .semantics { contentDescription = listOf(folder.name, countText).joinToString(", "); customActions = listOf(CustomAccessibilityAction(actions) { onMore(); true }) }) {
            Column(Modifier.padding(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 12.dp)) {
                Box(Modifier.size(40.dp).background(color.copy(alpha = 0.16f), RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                    Icon(Icons.Outlined.Folder, null, Modifier.size(22.dp), tint = color)
                }
                Text(folder.name, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 10.dp))
                Text(countText, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Box(Modifier.align(Alignment.TopEnd).size(48.dp).clickable(role = Role.Button, onClick = onMore).clearAndSetSemantics { contentDescription = actions }, contentAlignment = Alignment.Center) {
                Icon(Icons.Outlined.MoreVert, null, Modifier.size(20.dp), tint = scheme.onSurfaceVariant)
            }
        }
    }
}
