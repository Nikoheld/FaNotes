package ch.fasrv.fanotes.companion

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Redo
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ColorLens
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.FormatBold
import androidx.compose.material.icons.outlined.Title
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_COLORS
import ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_FONT_SIZES
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.applyMarkdownFormat
import ch.fasrv.fanotes.desk.normalizePdfTurn
import ch.fasrv.fanotes.desk.stepNoteTextFieldFontSize
import ch.fasrv.fanotes.ink.PdfRenderedPage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The tool of the ink editors (Markdown sheet and PDF pages) and the colour and width of the pen and the highlighter. */
data class InkTools(
    val tool: String = "pen",
    val penColor: String = INK_PEN_COLORS.first(),
    val penWidth: Double = INK_PEN_WIDTHS[1],
    val markColor: String = INK_MARK_COLORS.first(),
    val markWidth: Double = INK_MARK_WIDTHS[1],
) {
    val highlighter: Boolean get() = tool == "highlighter"
    val color: String get() = if (highlighter) markColor else penColor
    val width: Double get() = if (highlighter) markWidth else penWidth
}

val INK_PEN_COLORS = listOf("#202333", "#2a6f97", "#c4554d", "#0f7b6c")
val INK_PEN_WIDTHS = listOf(2.0, 3.5, 6.0)
/** Textmarker colours; the stroke is drawn translucent (see [HIGHLIGHTER_ALPHA]). */
val INK_MARK_COLORS = listOf("#ffd43b", "#8ce99a", "#faa2c1", "#74c0fc")
/** Textmarker widths in sheet px; 22 is the desktop's default Textmarker width. */
val INK_MARK_WIDTHS = listOf(14.0, 22.0, 32.0)

private val inkToolsSaver = listSaver<InkTools, Any>(
    save = { listOf(it.tool, it.penColor, it.penWidth, it.markColor, it.markWidth) },
    restore = { InkTools(it[0] as String, it[1] as String, it[2] as Double, it[3] as String, it[4] as Double) },
)

@Composable
fun rememberInkTools(key: String): MutableState<InkTools> = rememberSaveable(key, stateSaver = inkToolsSaver) { mutableStateOf(InkTools()) }

/** Applies the tools to an ink view. */
internal fun CompanionInkView.applyTools(tools: InkTools) {
    penColor = tools.color
    penWidth = tools.width
    highlighter = tools.highlighter
    eraser = tools.tool == "eraser"
    panning = tools.tool == "pan"
    textMode = tools.tool == "text"
}

private fun highlightName(color: String) = when (color) {
    "#ffd43b" -> t(R.string.highlight_yellow); "#8ce99a" -> t(R.string.highlight_green)
    "#faa2c1" -> t(R.string.highlight_pink); "#74c0fc" -> t(R.string.highlight_blue)
    else -> colorName(color)
}

/**
 * The tool bar under the Markdown sheet and the PDF pages: pen, Textmarker, eraser, text boxes and moving, with
 * colour and width for the pen and the Textmarker, and undo and redo of the ink. While a text box is open its own
 * panel takes the place of the bar.
 */
@Composable
fun InkToolbar(editor: NoteEditorController, tools: InkTools, onTools: (InkTools) -> Unit, pdf: Boolean) {
    val scheme = MaterialTheme.colorScheme
    val selected = editor.selectedTextField?.let { id -> editor.textFields.firstOrNull { it.id == id } }
    if (selected != null) {
        Surface(color = LocalCompanionSemantics.current.raised, shadowElevation = 2.dp, shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp)) { TextBoxPanel(editor, selected) }
        return
    }
    var sizeMenu by remember { mutableStateOf(false) }
    var moreMenu by remember { mutableStateOf(false) }
    val hint = when (tools.tool) {
        "text" -> t(R.string.text_tool_hint)
        "eraser" -> t(R.string.eraser_hint)
        "pan" -> t(R.string.move_hint)
        else -> if (pdf) t(R.string.pdf_ink_hint) else t(R.string.two_fingers_move_and_zoom_the_page)
    }
    // Two floating pills over the page background: tools | undo/redo, then colours, size and the "..." menu.
    Column(Modifier.fillMaxWidth().background(scheme.background).padding(horizontal = 12.dp, vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!pdf) SectionModeBar(editor)
        ToolbarPill {
            ToolbarButton(lucide("pen-line"), t(R.string.pen), tools.tool == "pen") { onTools(tools.copy(tool = "pen")) }
            ToolbarButton(lucide("highlighter"), t(R.string.highlighter), tools.tool == "highlighter") { onTools(tools.copy(tool = "highlighter")) }
            ToolbarButton(lucide("eraser"), t(R.string.eraser), tools.tool == "eraser") { onTools(tools.copy(tool = "eraser")) }
            ToolbarButton(lucide("type"), t(R.string.text_tool), tools.tool == "text") { onTools(tools.copy(tool = "text")) }
            ToolbarButton(lucide("move"), t(R.string.move), tools.tool == "pan") { onTools(tools.copy(tool = "pan")) }
            ToolbarDivider()
            ToolbarButton(lucide("undo-2"), t(R.string.undo_stroke), enabled = editor.canUndo, onClick = editor::undo)
            ToolbarButton(lucide("redo-2"), t(R.string.redo_stroke), enabled = editor.canRedo, onClick = editor::redo)
        }
        ToolbarPill {
            if (tools.tool == "pen" || tools.tool == "highlighter") {
                val colors = if (tools.highlighter) INK_MARK_COLORS else INK_PEN_COLORS
                val widths = if (tools.highlighter) INK_MARK_WIDTHS else INK_PEN_WIDTHS
                colors.forEach { color ->
                    ToolbarDot(Color(android.graphics.Color.parseColor(color)), if (tools.highlighter) highlightName(color) else colorName(color), tools.color.equals(color, ignoreCase = true)) {
                        onTools(if (tools.highlighter) tools.copy(markColor = color) else tools.copy(penColor = color))
                    }
                }
                ToolbarDivider()
                Box {
                    ToolbarChip(formatInkWidth(tools.width), t(R.string.ink_width)) { sizeMenu = true }
                    DropdownMenu(expanded = sizeMenu, onDismissRequest = { sizeMenu = false }) {
                        val names = listOf(t(R.string.ink_thin), t(R.string.ink_medium), t(R.string.ink_thick))
                        widths.forEachIndexed { index, width ->
                            val chosen = width == tools.width
                            DropdownMenuItem(
                                text = { Text(t(R.string.ink_width_option, names[index], formatInkWidth(width)), color = if (chosen) scheme.primary else scheme.onSurface, fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Normal) },
                                onClick = { sizeMenu = false; onTools(if (tools.highlighter) tools.copy(markWidth = width) else tools.copy(penWidth = width)) },
                                modifier = Modifier.semantics { contentDescription = "${names[index]} ${formatInkWidth(width)}" },
                            )
                        }
                    }
                }
            }
            // "..." opens a bottom sheet with the rarer controls (stroke width, more colours, reset zoom, the finger hint).
            ToolbarButton(lucide("ellipsis"), t(R.string.more_options)) { moreMenu = true }
        }
    }
    if (moreMenu) InkMoreSheet(editor, tools, onTools, hint, pdf) { moreMenu = false }
}

val INK_MORE_PEN_COLORS = INK_PEN_COLORS + listOf("#6b4fc4", "#d6406e", "#d9791c", "#8a5a2b", "#7a7a7a", "#e0b400")
val INK_MORE_MARK_COLORS = INK_MARK_COLORS + listOf("#ffa94d", "#d0bfff", "#ced4da", "#fff3bf")

/** The "..." sheet of the ink toolbar: 48 dp rows, 40 dp swatches with an accent ring on the chosen one. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun InkMoreSheet(editor: NoteEditorController, tools: InkTools, onTools: (InkTools) -> Unit, hint: String, pdf: Boolean, onDismiss: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val drawing = tools.tool == "pen" || tools.tool == "highlighter"
    KantiSheet(onDismiss) {
        if (drawing) {
            val widths = if (tools.highlighter) INK_MARK_WIDTHS else INK_PEN_WIDTHS
            val range = widths.first().toFloat()..widths.last().toFloat()
            Text(t(R.string.stroke_width), style = MaterialTheme.typography.labelLarge, color = scheme.onSurfaceVariant, modifier = Modifier.padding(vertical = 8.dp))
            Slider(tools.width.toFloat().coerceIn(range), { value ->
                val step = if (tools.highlighter) 1.0 else 0.5
                val snapped = (Math.round(value / step) * step).coerceIn(range.start.toDouble(), range.endInclusive.toDouble())
                onTools(if (tools.highlighter) tools.copy(markWidth = snapped) else tools.copy(penWidth = snapped))
            }, valueRange = range, modifier = Modifier.semantics { contentDescription = t(R.string.ink_width) })
            Text(t(R.string.more_colours), style = MaterialTheme.typography.labelLarge, color = scheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp, bottom = 4.dp))
            val colors = if (tools.highlighter) INK_MORE_MARK_COLORS else INK_MORE_PEN_COLORS
            FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                colors.forEach { color ->
                    ToolbarDot(Color(android.graphics.Color.parseColor(color)), if (tools.highlighter) highlightName(color) else colorName(color), tools.color.equals(color, ignoreCase = true)) {
                        onTools(if (tools.highlighter) tools.copy(markColor = color) else tools.copy(penColor = color))
                    }
                }
            }
            HorizontalDivider(Modifier.padding(vertical = 8.dp), color = LocalCompanionSemantics.current.hairline)
        }
        SheetRow(lucide("rotate-ccw"), t(R.string.reset_zoom)) { editor.resetInkZoom(); onDismiss() }
        // Sections live on the Markdown sheet only, never on PDF pages.
        if (!pdf && editor.sectionsEnabled) SectionMoreRows(editor, onDismiss)
        SheetRow(lucide("hand"), hint, onClick = null)
    }
}

/** A 48 dp row of a toolbar sheet: Lucide icon and text; [onClick] null makes it a plain note. */
@Composable
internal fun SheetRow(icon: ImageVector, label: String, selected: Boolean = false, onClick: (() -> Unit)?) {
    val scheme = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        Icon(icon, null, Modifier.size(22.dp), tint = if (selected) scheme.primary else scheme.onSurfaceVariant)
        Text(label, style = MaterialTheme.typography.bodyLarge, color = if (onClick == null) scheme.onSurfaceVariant else scheme.onSurface)
    }
}

/** 2.0 shows as "2", 3.5 as "3.5". */
private fun formatInkWidth(width: Double): String = if (width % 1.0 == 0.0) width.toInt().toString() else width.toString()

@Composable
private fun HighlightChoices(colors: List<String>, selected: String, onSelect: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        colors.forEach { color ->
            val chosen = selected.equals(color, ignoreCase = true)
            val swatch = Color(android.graphics.Color.parseColor(color))
            Box(Modifier.size(52.dp).clip(CircleShape).selectable(chosen, role = Role.RadioButton, onClick = { onSelect(color) })
                .semantics { contentDescription = highlightName(color) }, contentAlignment = Alignment.Center) {
                Box(Modifier.size(40.dp).then(if (chosen) Modifier.border(2.dp, MaterialTheme.colorScheme.onSurface, CircleShape) else Modifier)
                    .padding(if (chosen) 4.dp else 2.dp).background(swatch, CircleShape), contentAlignment = Alignment.Center) {
                    if (chosen) Icon(Icons.Outlined.Check, null, tint = Color.Black, modifier = Modifier.size(18.dp))
                }
            }
        }
    }
}

private fun textColorName(label: String) = when (label) {
    "Schwarz" -> t(R.string.text_color_black); "Rot" -> t(R.string.text_color_red); "Orange" -> t(R.string.text_color_orange)
    "Grün" -> t(R.string.text_color_green); "Blau" -> t(R.string.text_color_blue); "Violett" -> t(R.string.text_color_violet)
    else -> label
}

/**
 * The open text box: its text (Markdown, with the formatting bar of the note editor), every option of the desktop's
 * text-box toolbar (each font size 10–48, the six inks including the default, a colour of one's own, bold) and remove.
 */
@Composable
fun TextBoxPanel(editor: NoteEditorController, field: NoteTextField) {
    val scheme = MaterialTheme.colorScheme
    var value by remember(field.id) { mutableStateOf(TextFieldValue(field.text, TextRange(field.text.length))) }
    // The text changed elsewhere (a ticked task, a merge with another device): the field follows.
    if (field.text != value.text) value = TextFieldValue(field.text, TextRange(field.text.length.coerceAtMost(value.selection.end)))
    val focus = remember(field.id) { FocusRequester() }
    LaunchedEffect(field.id) { runCatching { focus.requestFocus() } }
    var sizes by remember { mutableStateOf(false) }
    var custom by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 8.dp, top = 6.dp, bottom = 6.dp).testTag("text-box-panel")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(t(R.string.text_box), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
            ActionIcon(Icons.Outlined.DeleteOutline, t(R.string.text_box_delete)) { editor.deleteTextField(field.id) }
            ActionIcon(Icons.Outlined.Check, t(R.string.text_box_done)) { editor.selectTextField(null) }
        }
        OutlinedTextField(value, { next ->
            value = next
            if (next.text != field.text) editor.setTextFieldText(field.id, next.text)
        }, Modifier.fillMaxWidth().heightIn(min = 56.dp, max = 160.dp).focusRequester(focus).testTag("text-box-input"),
            placeholder = { Text(t(R.string.text_box_placeholder)) }, maxLines = 6)
        TextFormatRow { action ->
            val edit = applyMarkdownFormat(value.text, value.selection.min, value.selection.max, action)
            value = TextFieldValue(edit.text, TextRange(edit.selectionStart, edit.selectionEnd))
            editor.setTextFieldText(field.id, edit.text)
        }
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { editor.restyleTextField(field.id, fontSize = stepNoteTextFieldFontSize(field.fontSize, -1)) }, enabled = field.fontSize > 10,
                modifier = Modifier.semantics { contentDescription = t(R.string.text_box_smaller) }) { Text("A−") }
            Box {
                TextButton(onClick = { sizes = true }, modifier = Modifier.semantics { contentDescription = t(R.string.text_box_size) + " " + field.fontSize }) {
                    Text(t(R.string.text_box_size_value, field.fontSize))
                }
                DropdownMenu(expanded = sizes, onDismissRequest = { sizes = false }) {
                    (10..48).forEach { size ->
                        val ladder = size in NOTE_TEXT_FIELD_FONT_SIZES
                        DropdownMenuItem(text = { Text(t(R.string.text_box_size_value, size), style = if (ladder) MaterialTheme.typography.bodyLarge else MaterialTheme.typography.bodySmall) },
                            leadingIcon = if (size == field.fontSize) ({ Icon(Icons.Outlined.Check, null) }) else null,
                            onClick = { sizes = false; editor.restyleTextField(field.id, fontSize = size) })
                    }
                }
            }
            TextButton(onClick = { editor.restyleTextField(field.id, fontSize = stepNoteTextFieldFontSize(field.fontSize, 1)) }, enabled = field.fontSize < 48,
                modifier = Modifier.semantics { contentDescription = t(R.string.text_box_larger) }) { Text("A+") }
            IconToggleButton(checked = field.bold, onCheckedChange = { editor.restyleTextField(field.id, bold = it) }) {
                Icon(Icons.Outlined.FormatBold, t(R.string.text_box_bold), tint = if (field.bold) scheme.primary else scheme.onSurface)
            }
        }
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).semantics { contentDescription = t(R.string.text_box_color) }, horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
            NOTE_TEXT_FIELD_COLORS.forEach { color ->
                val chosen = field.color == color.value
                Box(Modifier.size(48.dp).clip(CircleShape).selectable(chosen, role = Role.RadioButton, onClick = { editor.restyleTextField(field.id, setColor = true, color = color.value) })
                    .semantics { contentDescription = textColorName(color.label) }, contentAlignment = Alignment.Center) {
                    Box(Modifier.size(30.dp).then(if (chosen) Modifier.border(2.dp, scheme.onSurface, CircleShape) else Modifier).padding(if (chosen) 3.dp else 0.dp)
                        .background(Color(android.graphics.Color.parseColor(color.css)), CircleShape))
                }
            }
            val own = field.color?.takeIf { value -> NOTE_TEXT_FIELD_COLORS.none { it.value == value } }
            Box(Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button) { custom = true }.semantics { contentDescription = t(R.string.text_box_custom_color) }, contentAlignment = Alignment.Center) {
                if (own != null) Box(Modifier.size(30.dp).border(2.dp, scheme.onSurface, CircleShape).padding(3.dp).background(Color(android.graphics.Color.parseColor(own)), CircleShape))
                else Icon(Icons.Outlined.ColorLens, null)
            }
        }
    }
    if (custom) CustomColorDialog(field.color ?: "#20222b", onDismiss = { custom = false }) { hex ->
        custom = false
        editor.restyleTextField(field.id, setColor = true, color = hex)
    }
}

@Composable
private fun TextFormatRow(onFormat: (String) -> Unit) {
    var headings by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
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

private val HEX_COLOR = Regex("^#[0-9a-fA-F]{6}$")

@Composable
private fun CustomColorDialog(initial: String, onDismiss: () -> Unit, onApply: (String) -> Unit) {
    var hex by remember { mutableStateOf(initial) }
    val valid = HEX_COLOR.matches(hex.trim())
    AlertDialog(onDismissRequest = onDismiss,
        title = { Text(t(R.string.text_box_custom_color)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(hex, { hex = it.take(7) }, singleLine = true, label = { Text(t(R.string.text_box_custom_color_hint)) }, isError = !valid)
                if (valid) Box(Modifier.fillMaxWidth().height(32.dp).background(Color(android.graphics.Color.parseColor(hex.trim())), RoundedCornerShape(8.dp)))
            }
        },
        confirmButton = { TextButton(onClick = { onApply(hex.trim().lowercase()) }, enabled = valid) { Text(t(R.string.text_box_apply)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(t(R.string.cancel)) } })
}

/** The Markdown note's ink sheet with its text boxes, edited with [tools]. */
@Composable
fun MarkdownInkPane(editor: NoteEditorController, tools: InkTools, modifier: Modifier = Modifier) {
    val session = editor.session ?: return
    val accent = MaterialTheme.colorScheme.primary.toArgb()
    // Read here so a change of the boxes redraws the view.
    val fields = editor.textFields
    val selected = editor.selectedTextField
    // Read here so a change of the placing or merge mode redraws the view.
    val placing = editor.sectionPlacing
    val picks = editor.sectionMergePicks
    // The document object changes with every edit (a title, a fold, a merge), so the view is told to repaint.
    val shownDocument = editor.document
    Box(modifier.fillMaxWidth().clipToBounds()) {
        SectionOverlays(editor)
        key(editor.path, session) {
            AndroidView(factory = { context -> CompanionInkView(context, session, editor::inkChanged).also { it.textHost = editor; it.sectionHost = editor; it.sheetBeneath = editor::hasSheet; it.onPenStroke = editor::penStrokeDone; it.onPenDown = editor::penDown } },
                onRelease = { editor.sheetGone() },
                update = { view ->
                    view.applyTools(tools)
                    editor.sheet = view
                    view.sectionPlacing = placing
                    view.sectionMergePicking = picks != null
                    view.sectionPicks = picks.orEmpty()
                    if (view.zoomResetSeen != editor.zoomResets) { view.zoomResetSeen = editor.zoomResets; view.resetZoom() }
                    view.accentColor = accent
                    view.syncFromSession()
                    if (fields.isNotEmpty() || selected != null || shownDocument !== view.session.document) view.invalidate()
                },
                modifier = Modifier.fillMaxSize().testTag("ink-sheet"))
        }
    }
}

/**
 * The pages of an open PDF note to write on: every page in its desktop box under the ink, the ink and the text boxes
 * over them. Waits until every page size is known (a long document is measured in the background), then lays the note
 * out once ([NoteEditorController.preparePdf]). Opens at page [startPage] (0-based) and reports the page shown when it
 * closes ([onPage]).
 */
@Composable
fun PdfInkPane(editor: NoteEditorController, source: PdfPageSource, tools: InkTools, startPage: Int, sidePagesExist: suspend () -> Boolean, onPage: (Int) -> Unit, modifier: Modifier = Modifier) {
    var sizes by remember(source.id) { mutableIntStateOf(0) }
    LaunchedEffect(source.id) { if (!source.aspectsComplete) source.loadAllAspects { sizes += 1 } }
    val complete = sizes >= 0 && source.aspectsComplete
    val setup = editor.pdfSetup
    LaunchedEffect(source.id, complete, editor.note, setup == null) {
        if (!complete || editor.pdfSetup != null) return@LaunchedEffect
        val side = withContext(Dispatchers.IO) { runCatching { sidePagesExist() }.getOrDefault(false) }
        val rendered = source.aspects.mapIndexed { index, aspect -> PdfRenderedPage(1.0, aspect.toDouble(), normalizePdfTurn(source.turns.getOrElse(index) { 0 })) }
        editor.preparePdf(rendered, side)
    }
    val session = editor.session
    if (!complete || setup == null || session == null || setup.pages.isEmpty()) { LoadingState(t(R.string.pdf_measuring_pages)); return }
    val accent = MaterialTheme.colorScheme.primary.toArgb()
    val fields = editor.textFields
    val selected = editor.selectedTextField
    var shown by remember { mutableStateOf<CompanionInkView?>(null) }
    DisposableEffect(setup) {
        onDispose {
            val view = shown ?: return@onDispose
            val page = setup.pages.indexOfLast { it.top <= view.sheetTop + 1 }.coerceAtLeast(0)
            onPage(page)
        }
    }
    Box(modifier.fillMaxSize().clipToBounds()) {
        key(editor.path, session, setup) {
            AndroidView(factory = { context ->
                CompanionInkView(context, session, editor::inkChanged).also { view ->
                    view.backdrop = PdfSheetBackdrop(source, setup.pages, setup.turns, onReady = { view.invalidate() })
                    view.pageClip = setup.pages
                    view.textHost = editor
                    view.onPenDown = editor::penDown
                    editor.sheet = view
                    val page = setup.pages[startPage.coerceIn(0, setup.pages.lastIndex)]
                    val margin = 8f
                    view.focusSheet((page.left - margin).toFloat(), (page.top - margin).toFloat(), (page.width + 2 * margin).toFloat())
                    shown = view
                }
            }, update = { view ->
                view.applyTools(tools)
                if (view.zoomResetSeen != editor.zoomResets) { view.zoomResetSeen = editor.zoomResets; view.resetZoom() }
                view.accentColor = accent
                view.syncFromSession()
                if (fields.isNotEmpty() || selected != null) view.invalidate()
            }, onRelease = { editor.sheetGone() }, modifier = Modifier.fillMaxSize().testTag("pdf-ink-sheet"))
        }
    }
}
