package ch.fasrv.fanotes.companion

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Redo
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.*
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
    MarkdownToolbarEntry("bold", R.string.fmt_bold, Icons.Outlined.FormatBold),
    MarkdownToolbarEntry("italic", R.string.fmt_italic, Icons.Outlined.FormatItalic),
    MarkdownToolbarEntry("strike", R.string.fmt_strike, Icons.Outlined.StrikethroughS),
    MarkdownToolbarEntry("subscript", R.string.fmt_subscript, Icons.Outlined.Subscript),
    MarkdownToolbarEntry("superscript", R.string.fmt_superscript, Icons.Outlined.Superscript),
    MarkdownToolbarEntry("inlineCode", R.string.fmt_code, Icons.Outlined.Code),
    MarkdownToolbarEntry("link", R.string.fmt_link, Icons.Outlined.Link),
    MarkdownToolbarEntry("bulletList", R.string.fmt_bullets, Icons.Outlined.FormatListBulleted),
    MarkdownToolbarEntry("numberedList", R.string.fmt_numbered, Icons.Outlined.FormatListNumbered),
    MarkdownToolbarEntry("checklist", R.string.fmt_tasks, Icons.Outlined.Checklist),
    MarkdownToolbarEntry("quote", R.string.fmt_quote, Icons.Outlined.FormatQuote),
    MarkdownToolbarEntry("table", R.string.fmt_table, Icons.Outlined.TableChart),
    MarkdownToolbarEntry("mathBlock", R.string.fmt_math, Icons.Outlined.Functions),
    MarkdownToolbarEntry("details", R.string.fmt_details, Icons.Outlined.UnfoldMore),
    MarkdownToolbarEntry("codeBlock", R.string.fmt_codeblock, Icons.Outlined.DataObject),
    MarkdownToolbarEntry("horizontalRule", R.string.fmt_rule, Icons.Outlined.HorizontalRule),
)

/** Every core action the bar offers (headings included). */
fun markdownToolbarActions(): List<String> = MARKDOWN_HEADING_ACTIONS + MARKDOWN_TOOLBAR.map { it.action }

/** One step of typing history: the text and where the cursor was. */
private data class TextSnapshot(val text: String, val selection: TextRange)

/**
 * The note's text tab: the text field with the formatting bar under it (above the keyboard). Format actions work on the
 * current selection through the shared core `applyMarkdownFormat`; typing and formatting each get an undo step.
 */
@Composable
fun MarkdownTextTab(editor: NoteEditorController, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    var value by remember(editor.path) { mutableStateOf(TextFieldValue(editor.markdown, TextRange(editor.markdown.length))) }
    val undo = remember(editor.path) { mutableStateListOf<TextSnapshot>() }
    val redo = remember(editor.path) { mutableStateListOf<TextSnapshot>() }
    var lastPush by remember(editor.path) { mutableLongStateOf(0L) }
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
        MarkdownFormatBar(undo.isNotEmpty(), redo.isNotEmpty(), { step(undo, redo) }, { step(redo, undo) }, ::format)
    }
}

@Composable
fun MarkdownFormatBar(canUndo: Boolean, canRedo: Boolean, onUndo: () -> Unit, onRedo: () -> Unit, onFormat: (String) -> Unit, modifier: Modifier = Modifier) {
    var headings by remember { mutableStateOf(false) }
    Row(modifier.fillMaxWidth().background(LocalCompanionSemantics.current.raised).horizontalScroll(rememberScrollState()).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        ActionIcon(Icons.AutoMirrored.Outlined.Undo, t(R.string.fmt_undo), canUndo, onUndo)
        ActionIcon(Icons.AutoMirrored.Outlined.Redo, t(R.string.fmt_redo), canRedo, onRedo)
        Box {
            ActionIcon(Icons.Outlined.Title, t(R.string.fmt_heading)) { headings = true }
            DropdownMenu(expanded = headings, onDismissRequest = { headings = false }) {
                MARKDOWN_HEADING_ACTIONS.forEachIndexed { index, action ->
                    DropdownMenuItem(text = { Text(t(R.string.fmt_heading_n, index + 1)) }, onClick = { headings = false; onFormat(action) })
                }
            }
        }
        MARKDOWN_TOOLBAR.forEach { entry -> ActionIcon(entry.icon, t(entry.label)) { onFormat(entry.action) } }
    }
}
