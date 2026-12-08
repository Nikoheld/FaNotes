package ch.fasrv.fanotes.companion

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import ch.fasrv.fanotes.desk.applyMarkdownFormat

/** One button of the formatting bar: the core action name, its words and its icon. */
data class MarkdownToolbarEntry(val action: String, @StringRes val label: Int, val icon: ImageVector)

/** The six heading levels, in the "Heading" menu. */
val MARKDOWN_HEADING_ACTIONS = (1..6).map { "heading$it" }

/** The buttons next to the heading menu, in the order of the desktop toolbar (frequent actions first, then blocks). */
val MARKDOWN_TOOLBAR = listOf(
    MarkdownToolbarEntry("bold", R.string.fmt_bold, lucide("bold")),
    MarkdownToolbarEntry("italic", R.string.fmt_italic, lucide("italic")),
    MarkdownToolbarEntry("strike", R.string.fmt_strike, lucide("strikethrough")),
    MarkdownToolbarEntry("subscript", R.string.fmt_subscript, lucide("subscript")),
    MarkdownToolbarEntry("superscript", R.string.fmt_superscript, lucide("superscript")),
    MarkdownToolbarEntry("inlineCode", R.string.fmt_code, lucide("code")),
    MarkdownToolbarEntry("link", R.string.fmt_link, lucide("link")),
    MarkdownToolbarEntry("bulletList", R.string.fmt_bullets, lucide("list")),
    MarkdownToolbarEntry("numberedList", R.string.fmt_numbered, lucide("list-ordered")),
    MarkdownToolbarEntry("checklist", R.string.fmt_tasks, lucide("list-checks")),
    MarkdownToolbarEntry("quote", R.string.fmt_quote, lucide("quote")),
    MarkdownToolbarEntry("table", R.string.fmt_table, lucide("table")),
    MarkdownToolbarEntry("mathBlock", R.string.fmt_math, lucide("sigma")),
    MarkdownToolbarEntry("details", R.string.fmt_details, lucide("chevrons-up-down")),
    MarkdownToolbarEntry("codeBlock", R.string.fmt_codeblock, lucide("square-code")),
    MarkdownToolbarEntry("horizontalRule", R.string.fmt_rule, lucide("minus")),
)

/** Every core action the bar offers (headings included). */
fun markdownToolbarActions(): List<String> = MARKDOWN_HEADING_ACTIONS + MARKDOWN_TOOLBAR.map { it.action }

/** True when the note was loaded again since the text field last took its text from it. */
internal fun textTabNeedsReload(shownGeneration: Int, loadGeneration: Int): Boolean = shownGeneration != loadGeneration

/** One step of typing history: the text and where the cursor was. */
private data class TextSnapshot(val text: String, val selection: TextRange)

/**
 * The note's text tab: the text field with the formatting bar under it (above the keyboard). Format actions work on the
 * current selection through the shared core `applyMarkdownFormat`; typing and formatting each get an undo step.
 */
@Composable
fun MarkdownTextTab(editor: NoteEditorController, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    // A reload (for example after a conflict) replaces the note's text: the field must show it, not the old local copy.
    var shownGeneration by remember(editor.path) { mutableIntStateOf(editor.loadGeneration) }
    var value by remember(editor.path) { mutableStateOf(TextFieldValue(editor.markdown, TextRange(editor.markdown.length))) }
    val undo = remember(editor.path) { mutableStateListOf<TextSnapshot>() }
    val redo = remember(editor.path) { mutableStateListOf<TextSnapshot>() }
    var lastPush by remember(editor.path) { mutableLongStateOf(0L) }
    if (textTabNeedsReload(shownGeneration, editor.loadGeneration)) {
        shownGeneration = editor.loadGeneration
        value = TextFieldValue(editor.markdown, TextRange(editor.markdown.length))
        undo.clear(); redo.clear(); lastPush = 0L
    }
    fun push(from: TextFieldValue) {
        undo.add(TextSnapshot(from.text, from.selection)); if (undo.size > 100) undo.removeAt(0)
        redo.clear()
    }
    fun format(action: String) {
        val edit = applyMarkdownFormat(value.text, value.selection.min, value.selection.max, action)
        push(value)
        lastPush = 0L
        value = TextFieldValue(edit.text, TextRange(edit.selectionStart, edit.selectionEnd))
        editor.editText(edit.text)
    }
    fun step(from: MutableList<TextSnapshot>, to: MutableList<TextSnapshot>) {
        val target = from.removeLastOrNull() ?: return
        to.add(TextSnapshot(value.text, value.selection))
        value = TextFieldValue(target.text, target.selection)
        editor.editText(target.text)
        lastPush = 0L
    }
    Column(modifier.fillMaxWidth().background(scheme.surface)) {
        Box(Modifier.weight(1f).fillMaxWidth().padding(Space.page)) {
            if (value.text.isEmpty()) Text(t(R.string.start_writing), style = MaterialTheme.typography.bodyLarge, color = scheme.onSurfaceVariant)
            BasicTextField(value, { next ->
                if (next.text != value.text) {
                    // Typing is grouped: one undo step per pause.
                    val now = System.currentTimeMillis()
                    if (now - lastPush > 800) push(value)
                    lastPush = now
                    editor.editText(next.text)
                }
                value = next
            }, Modifier.fillMaxSize(),
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = scheme.onSurface, fontFamily = CompanionMono),
                cursorBrush = SolidColor(scheme.primary))
        }
        HorizontalDivider(color = LocalCompanionSemantics.current.hairline)
        MarkdownFormatBar(undo.isNotEmpty(), redo.isNotEmpty(), { step(undo, redo) }, { step(redo, undo) }, ::format, headingLevel = headingLevelAt(value.text, value.selection.min))
    }
}

/** The actions that stay in the pill; every other [MARKDOWN_TOOLBAR] entry lives in the "..." menu. */
val MARKDOWN_PILL_ACTIONS = listOf("bold", "italic", "bulletList", "checklist", "link")

/** The "Text" group of the "..." sheet. */
val MARKDOWN_SHEET_TEXT = listOf("strike", "subscript", "superscript", "inlineCode")

/** The "Insert" group of the "..." sheet (the numbered list rides along: it has no place in the pill). */
val MARKDOWN_SHEET_INSERT = listOf("numberedList", "quote", "table", "mathBlock", "details", "codeBlock", "horizontalRule")

/** The heading level (1..6) of the line the cursor is in, 0 when it is no heading. */
fun headingLevelAt(text: String, cursor: Int): Int {
    val at = cursor.coerceIn(0, text.length)
    val start = if (at == 0) 0 else text.lastIndexOf('\n', at - 1) + 1
    val hashes = text.drop(start).takeWhile { it == '#' }.length
    return if (hashes in 1..6 && text.getOrNull(start + hashes) == ' ') hashes else 0
}

/**
 * Floating pill of Lucide icon buttons (unified toolbar design): Heading, Bold, Italic, List, Checklist, Link | Undo,
 * and "..." which opens a bottom sheet with Redo, the heading chips and the rarer text and insert actions. Active
 * state is not shown for the inline formats: the field does not expose them cheaply; the heading level is.
 */
@Composable
fun MarkdownFormatBar(canUndo: Boolean, canRedo: Boolean, onUndo: () -> Unit, onRedo: () -> Unit, onFormat: (String) -> Unit, modifier: Modifier = Modifier, headingLevel: Int = 0) {
    var headings by remember { mutableStateOf(false) }
    var more by remember { mutableStateOf(false) }
    Box(modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
        ToolbarPill {
            Box {
                ToolbarButton(lucide("heading"), t(R.string.fmt_heading), selected = if (headingLevel > 0) true else null) { headings = true }
                DropdownMenu(expanded = headings, onDismissRequest = { headings = false }) {
                    MARKDOWN_HEADING_ACTIONS.forEachIndexed { index, action ->
                        DropdownMenuItem(text = { Text(t(R.string.fmt_heading_n, index + 1)) }, onClick = { headings = false; onFormat(action) })
                    }
                }
            }
            MARKDOWN_TOOLBAR.filter { it.action in MARKDOWN_PILL_ACTIONS }.forEach { entry -> ToolbarButton(entry.icon, t(entry.label)) { onFormat(entry.action) } }
            ToolbarDivider()
            ToolbarButton(lucide("undo-2"), t(R.string.fmt_undo), enabled = canUndo, onClick = onUndo)
            ToolbarButton(lucide("ellipsis"), t(R.string.more_options)) { more = true }
        }
    }
    if (more) MarkdownMoreSheet(canRedo, onRedo, onFormat, headingLevel) { more = false }
}

/** The "..." sheet of the text bar: heading chips, the Text group and the Insert group, 48 dp rows. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MarkdownMoreSheet(canRedo: Boolean, onRedo: () -> Unit, onFormat: (String) -> Unit, headingLevel: Int, onDismiss: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    fun entry(action: String) = MARKDOWN_TOOLBAR.first { it.action == action }
    @Composable fun group(title: String) = Text(title, style = MaterialTheme.typography.labelLarge, color = scheme.onSurfaceVariant, modifier = Modifier.padding(top = 12.dp, bottom = 4.dp))
    @Composable fun rows(actions: List<String>) = actions.forEach { action ->
        val e = entry(action)
        SheetRow(e.icon, t(e.label)) { onDismiss(); onFormat(action) }
    }
    KantiSheet(onDismiss) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            group(t(R.string.fmt_heading))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                MARKDOWN_HEADING_ACTIONS.forEachIndexed { index, action ->
                    val on = headingLevel == index + 1
                    Box(Modifier.size(width = 52.dp, height = 48.dp).background(if (on) toolbarWash() else LocalCompanionSemantics.current.sunken, RoundedCornerShape(12.dp))
                        .selectable(on, role = Role.RadioButton) { onDismiss(); onFormat(action) }.semantics { contentDescription = t(R.string.fmt_heading_n, index + 1) },
                        contentAlignment = Alignment.Center) {
                        Text("H${index + 1}", style = MaterialTheme.typography.labelLarge, color = if (on) scheme.primary else scheme.onSurface)
                    }
                }
            }
            HorizontalDivider(Modifier.padding(top = 12.dp), color = LocalCompanionSemantics.current.hairline)
            group(t(R.string.fmt_group_text))
            rows(MARKDOWN_SHEET_TEXT)
            HorizontalDivider(Modifier.padding(top = 4.dp), color = LocalCompanionSemantics.current.hairline)
            group(t(R.string.fmt_group_insert))
            rows(MARKDOWN_SHEET_INSERT)
            if (canRedo) {
                HorizontalDivider(Modifier.padding(top = 4.dp), color = LocalCompanionSemantics.current.hairline)
                SheetRow(lucide("redo-2"), t(R.string.fmt_redo)) { onDismiss(); onRedo() }
            }
        }
    }
}
