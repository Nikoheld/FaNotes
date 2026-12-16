package ch.fasrv.fanotes.companion

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import ch.fasrv.fanotes.ink.SECTION_TITLE_MAX
import ch.fasrv.fanotes.ink.sectionsOf

/** The bar above the toolbar while a section is being placed or sections are picked for a merge. */
@Composable
fun SectionModeBar(editor: NoteEditorController) {
    val placing = editor.sectionPlacing
    val picks = editor.sectionMergePicks
    if (placing == null && picks == null) return
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth().testTag("section-mode-bar")) {
        Row(Modifier.padding(start = 14.dp, end = 4.dp, top = 2.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(if (picks != null) t(R.string.section_merge_hint) else t(R.string.section_place_hint), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            if (picks != null) TextButton(onClick = editor::commitSectionMerge, enabled = picks.size >= 2, modifier = Modifier.testTag("section-merge-confirm")) { Text(t(R.string.section_merge_confirm, picks.size)) }
            TextButton(onClick = editor::cancelSectionMode, modifier = Modifier.testTag("section-mode-cancel")) { Text(t(R.string.cancel)) }
        }
    }
}

/** The rows of the toolbar's "..." sheet that insert and merge sections (Markdown sheet only). */
@Composable
fun SectionMoreRows(editor: NoteEditorController, onDismiss: () -> Unit) {
    val count = remember(editor.document) { editor.document?.let { sectionsOf(it).size } ?: 0 }
    SheetRow(lucide("heading"), t(R.string.section_insert)) { editor.beginSectionPlacing(nested = false); onDismiss() }
    SheetRow(lucide("plus"), t(R.string.subsection_insert)) { editor.beginSectionPlacing(nested = true); onDismiss() }
    SheetRow(lucide("list-checks"), t(R.string.section_merge), onClick = if (count >= 2) ({ editor.beginSectionMerge(); onDismiss() }) else null)
}

/** The section menu (a bottom sheet) and the title dialog of the open editor. */
@Composable
fun SectionOverlays(editor: NoteEditorController) {
    val menuId = editor.sectionMenu
    val titleId = editor.sectionTitleEdit
    if (menuId != null) SectionMenuSheet(editor, menuId)
    if (titleId != null) SectionTitleDialog(editor, titleId)
}

@Composable
private fun SectionMenuSheet(editor: NoteEditorController, id: String) {
    val doc = editor.document
    val band = remember(doc, id) { doc?.let { sectionBands(it) }?.firstOrNull { it.id == id } }
    if (band == null) { LaunchedEffect(Unit) { editor.closeSectionMenu() }; return }
    val count = remember(doc) { doc?.let { sectionBands(it).size } ?: 0 }
    KantiSheet({ editor.closeSectionMenu() }) {
        Text(band.title.ifEmpty { t(R.string.section_title_hint) }, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(vertical = 8.dp))
        SheetRow(lucide("pencil"), t(R.string.section_edit_title)) { editor.closeSectionMenu(); editor.editSectionTitle(id) }
        if (!band.collapsed && !band.isSubsection) SheetRow(lucide("plus"), t(R.string.section_insert_sub_here)) { editor.insertSubsectionIn(id) }
        SheetRow(lucide("chevrons-up-down"), if (band.collapsed) t(R.string.section_expand) else t(R.string.section_collapse)) { editor.closeSectionMenu(); editor.toggleSection(id) }
        if (count >= 2) SheetRow(lucide("list-checks"), t(R.string.section_merge_menu)) { editor.closeSectionMenu(); editor.beginSectionMerge(); editor.toggleMergePick(id) }
        SheetRow(lucide("trash-2"), t(R.string.section_dissolve) + " · " + t(R.string.section_dissolve_hint)) { editor.removeSection(id) }
    }
}

@Composable
private fun SectionTitleDialog(editor: NoteEditorController, id: String) {
    val current = remember(editor.document, id) { editor.document?.let { sectionBands(it) }?.firstOrNull { it.id == id }?.title.orEmpty() }
    var value by remember(id) { mutableStateOf(current) }
    AlertDialog(onDismissRequest = editor::closeSectionTitle,
        title = { Text(t(R.string.section_title_dialog)) },
        text = {
            OutlinedTextField(value, { value = it.take(SECTION_TITLE_MAX) }, singleLine = true, label = { Text(t(R.string.section_title_hint)) },
                modifier = Modifier.fillMaxWidth().testTag("section-title-input"))
        },
        confirmButton = { TextButton(onClick = { editor.setSectionTitle(id, value) }) { Text(t(R.string.save)) } },
        dismissButton = { TextButton(onClick = editor::closeSectionTitle) { Text(t(R.string.cancel)) } })
}
