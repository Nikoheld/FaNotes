package ch.fasrv.fanotes

import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import ch.fasrv.fanotes.desk.tablePadPx
import ch.fasrv.fanotes.text.PipeTable
import ch.fasrv.fanotes.text.PipeTableBlock
import ch.fasrv.fanotes.text.TableAlign
import ch.fasrv.fanotes.text.escapePipeCell
import ch.fasrv.fanotes.text.findPipeTables
import ch.fasrv.fanotes.text.tabularText
import kotlin.math.max
import kotlin.math.min

/** The editor and the table overlay it needs, in one view tree (the overlay cannot live inside an EditText). */
class SplitEditorHost(context: Context, barStage: FrameLayout? = null) : FrameLayout(context) {
    val editor = SplitEditorView(context, embedded = barStage != null)
    internal val tables = TableCellEditor(this, editor, barStage)

    /** The line of the caret, or the open table cell, in px of this view; null while the text is not laid out. */
    internal fun caretRect(): RectF? = if (tables.active) tables.cellRect() else editor.caretRect()

    /** The keyboard left the text and every table cell. */
    var onLeave: () -> Unit = {}

    init {
        addView(editor, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        editor.tables = tables
        tables.attach()
        editor.onFocusLeft = { noteLeave() }
        tables.onFocusLeft = { noteLeave() }
    }

    private fun noteLeave() {
        // A step from the text into a cell, or from cell to cell, is not leaving.
        post { if (!editor.hasFocus() && !tables.hasFocus()) onLeave() }
    }
}

/**
 * Grid editing for Markdown pipe tables in the note editor. The grid itself is the [TableBlockSpan] the live preview
 * already draws; a tap on one of its cells opens a cell-sized EditText over that cell plus a slim toolbar with the
 * desktop table actions. Every change is written back through the pure core functions (`PipeTable`), so the note
 * stays plain Markdown and the editor's own history records each step. The raw pipes are never shown while a cell
 * is edited; "Markdown-Quelltext bearbeiten" drops the caret into the table to show them.
 */
internal class TableCellEditor(
    private val host: FrameLayout,
    private val editor: SplitEditorView,
    /** Where the toolbar lives when the editor is a small box: the page around it, so the box does not cut it off. */
    private val barStage: FrameLayout? = null,
) {
    private val context get() = host.context
    private val density = host.resources.displayMetrics.density
    private fun dp(value: Int) = (value * density).toInt()

    /** First line of the table being edited (1-based); survives edits that stay inside the table. */
    private var startLine = 0
    private var row = 0
    private var column = 0
    private var suppress = false
    private var selfEdit = false
    private var reveal = false
    private var bottomOfTable = 0f
    var active = false
        private set(value) {
            if (field == value) return
            field = value
            onActive(value)
        }

    /** A cell opened or closed. */
    var onActive: (Boolean) -> Unit = {}
    internal var onFocusLeft: () -> Unit = {}

    /** In a box: a cell was opened and has its place; the page brings it into sight. */
    var onReveal: () -> Unit = {}

    val barHeight: Int get() = bar.measuredHeight

    /** The open cell in px of the host; null until its table is drawn, which gives the cell its place. */
    fun cellRect(): RectF? {
        if (reveal) return null
        val params = cell.layoutParams
        return RectF(cell.translationX, cell.translationY, cell.translationX + params.width, cell.translationY + params.height)
    }

    /** The highest place the toolbar may take on [barStage], below the page's own toolbar. */
    var barCeiling: () -> Int = { 0 }

    fun hasFocus(): Boolean = cell.hasFocus()

    /** The toolbar is under a finger or the pen. */
    var barPressed = false
        private set

    private val cell = CellEditText(context)
    private val bar = HorizontalScrollView(context)
    private val tools = HashMap<String, ToolButton>()

    private class ToolButton(val view: LinearLayout, val icon: TableIconDrawable, val label: TextView?, val danger: Boolean)

    fun attach() {
        cell.visibility = View.GONE
        cell.inputType = InputType.TYPE_CLASS_TEXT
        cell.imeOptions = EditorInfo.IME_ACTION_NEXT or EditorInfo.IME_FLAG_NO_EXTRACT_UI
        cell.setSingleLine(true)
        cell.setHorizontallyScrolling(true)
        cell.setTextColor(INK)
        cell.setTextIsSelectable(false)
        cell.includeFontPadding = false
        cell.background = GradientDrawable().apply {
            setColor(Color.WHITE)
            setStroke(dp(2), editor.accent)
            cornerRadius = dp(3).toFloat()
        }
        cell.elevation = dp(3).toFloat()
        cell.onPasteGrid = { grid -> pasteGrid(grid) }
        cell.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                if (!suppress && active) commitCell()
            }
        })
        cell.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_NEXT) {
                next()
                true
            } else {
                false
            }
        }
        cell.setOnKeyListener { _, keyCode, event -> onKey(keyCode, event) }
        cell.setOnFocusChangeListener { _, focused ->
            if (!focused) cell.post {
                // In a box the page decides: it closes the box, and the cell with it.
                if (barStage == null && active && !cell.hasFocus() && !editor.hasFocus()) close()
            }
            if (!focused) onFocusLeft()
        }
        host.addView(cell, FrameLayout.LayoutParams(dp(120), dp(36)))
        buildBar()
        bar.visibility = View.GONE
        (barStage ?: host).addView(bar, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT))
    }

    // ---- toolbar ---------------------------------------------------------------------------------------------------

    private fun buildBar() {
        val strip = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(4), dp(2), dp(4), dp(2))
        }
        fun tool(key: String, icon: String, description: String, text: String? = null, danger: Boolean = false, run: () -> Unit) {
            val drawable = TableIconDrawable(icon, if (danger) DANGER else INK)
            val button = LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER
                isFocusable = false
                isFocusableInTouchMode = false
                isClickable = true
                contentDescription = ui(description)
                setPadding(dp(8), 0, dp(8), 0)
                minimumWidth = dp(38)
                setOnClickListener { run() }
                setOnTouchListener { view, event ->
                    when (event.actionMasked) {
                        android.view.MotionEvent.ACTION_DOWN -> barPressed = true
                        android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_CANCEL -> view.post { barPressed = false }
                    }
                    false
                }
            }
            val image = ImageView(context).apply {
                setImageDrawable(drawable)
                isFocusable = false
            }
            button.addView(image, LinearLayout.LayoutParams(dp(18), dp(18)))
            var label: TextView? = null
            if (text != null) {
                label = TextView(context).apply {
                    this.text = ui(text)
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                    setTextColor(if (danger) DANGER else INK)
                    setPadding(dp(4), 0, 0, 0)
                }
                button.addView(label)
            }
            strip.addView(button, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(36)))
            tools[key] = ToolButton(button, drawable, label, danger)
        }
        fun separator() {
            strip.addView(View(context).apply { setBackgroundColor(RULE) }, LinearLayout.LayoutParams(dp(1), dp(20)).apply {
                setMargins(dp(3), 0, dp(3), 0)
            })
        }
        // Same order as the desktop toolbar.
        tool("rowAbove", "row-above", "Zeile oberhalb einfügen") { withTable { t -> if (this.row > 0) change(t.withRowInserted(this.row), this.row, column) } }
        tool("rowBelow", "row-below", "Zeile unterhalb einfügen") { withTable { t -> change(t.withRowInserted(this.row + 1), this.row + 1, column) } }
        tool("columnLeft", "col-left", "Spalte links einfügen") { withTable { t -> change(t.withColumnInserted(column), this.row, column) } }
        tool("columnRight", "col-right", "Spalte rechts einfügen") { withTable { t -> change(t.withColumnInserted(column + 1), this.row, column + 1) } }
        separator()
        tool("alignLeft", "align-left", "Links ausrichten") { align(TableAlign.LEFT) }
        tool("alignCenter", "align-center", "Zentrieren") { align(TableAlign.CENTER) }
        tool("alignRight", "align-right", "Rechts ausrichten") { align(TableAlign.RIGHT) }
        separator()
        tool("removeRow", "trash", "Zeile löschen", "Zeile", danger = true) {
            withTable { t -> if (this.row > 0 && t.rowCount > 2) change(t.withRowDeleted(this.row), min(this.row, t.rowCount - 2), column) }
        }
        tool("removeColumn", "trash", "Spalte löschen", "Spalte", danger = true) {
            withTable { t -> if (t.columnCount > 1) change(t.withColumnDeleted(column), this.row, min(column, t.columnCount - 2)) }
        }
        tool("removeTable", "trash", "Tabelle löschen", "Tabelle", danger = true) { removeTable() }
        separator()
        tool("source", "source", "Markdown-Quelltext bearbeiten") { editSource() }
        bar.addView(strip)
        bar.isHorizontalScrollBarEnabled = false
        bar.background = GradientDrawable().apply {
            setColor(Color.WHITE)
            setStroke(dp(1), RULE)
            cornerRadius = dp(8).toFloat()
        }
        bar.elevation = dp(4).toFloat()
        bar.contentDescription = ui("Tabelle bearbeiten")
    }

    private fun refreshBar(table: PipeTable) {
        fun state(key: String, enabled: Boolean, pressed: Boolean = false) {
            val tool = tools[key] ?: return
            tool.view.isEnabled = enabled
            tool.view.alpha = if (enabled) 1f else 0.35f
            tool.view.isSelected = pressed
            tool.view.background = if (pressed) GradientDrawable().apply {
                setColor(editor.accent and 0x00FFFFFF or 0x33000000)
                cornerRadius = dp(6).toFloat()
            } else null
        }
        val current = table.align.getOrNull(column)
        state("rowAbove", row > 0)
        state("rowBelow", true)
        state("columnLeft", true)
        state("columnRight", true)
        state("alignLeft", true, current == TableAlign.LEFT)
        state("alignCenter", true, current == TableAlign.CENTER)
        state("alignRight", true, current == TableAlign.RIGHT)
        state("removeRow", row > 0 && table.rowCount > 2)
        state("removeColumn", table.columnCount > 1)
        state("removeTable", true)
        state("source", true)
    }

    // ---- opening, placing, closing ---------------------------------------------------------------------------------

    private fun block(line: Int = startLine): PipeTableBlock? =
        findPipeTables(editor.text?.toString().orEmpty()).firstOrNull { it.startLine == line }

    private fun gridSpan(block: PipeTableBlock): TableBlockSpan? {
        val editable = editor.text ?: return null
        return editable.getSpans(0, editable.length, TableBlockSpan::class.java).firstOrNull { editable.getSpanStart(it) == block.from }
    }

    private inline fun withTable(run: (PipeTable) -> Unit) {
        val current = block() ?: return
        run(current.table)
    }

    /** A tap in the editor: opens the cell under the finger when it lands on a drawn table grid. */
    fun onTap(x: Float, y: Float): Boolean {
        val editable = editor.text ?: return false
        val layoutX = x - editor.totalPaddingLeft + editor.scrollX
        val layoutY = y - editor.totalPaddingTop + editor.scrollY
        val spans = editable.getSpans(0, editable.length, TableBlockSpan::class.java)
        if (spans.isEmpty()) return false
        val blocks = findPipeTables(editable.toString())
        for (span in spans) {
            val geometry = span.geometry ?: continue
            val hit = geometry.cellAt(layoutX, layoutY) ?: continue
            val start = editable.getSpanStart(span)
            val block = blocks.firstOrNull { it.from == start }
            if (block == null || block.table.rowCount != span.rowCount || block.table.columnCount != span.columnCount) {
                // A grid the model cannot hold without loss: the raw rows stay the way to edit it.
                editor.setSelection(start.coerceIn(0, editable.length))
                return true
            }
            open(block.startLine, hit.first, hit.second, selectAll = false)
            return true
        }
        return false
    }

    /** Opens a cell of the [index]-th table of the text; false when that table is not one the grid can hold. */
    fun openCell(index: Int, targetRow: Int, targetColumn: Int): Boolean {
        val found = findPipeTables(editor.text?.toString().orEmpty()).getOrNull(index) ?: return false
        if (targetRow >= found.table.rowCount || targetColumn >= found.table.columnCount) return false
        open(found.startLine, targetRow, targetColumn, selectAll = false)
        return true
    }

    private fun open(line: Int, targetRow: Int, targetColumn: Int, selectAll: Boolean) {
        val found = block(line) ?: return close()
        val table = found.table
        startLine = line
        row = targetRow.coerceIn(0, table.rowCount - 1)
        column = targetColumn.coerceIn(0, table.columnCount - 1)
        active = true
        reveal = true
        bottomOfTable = 0f
        suppress = true
        cell.setText(table.cell(row, column))
        suppress = false
        val face = editor.typeface ?: Typeface.DEFAULT
        cell.typeface = if (row == 0) Typeface.create(face, Typeface.BOLD) else face
        cell.setTextSize(TypedValue.COMPLEX_UNIT_PX, editor.textSize)
        val pad = tablePadPx(editor.textSize)
        cell.setPadding(pad, 0, pad, 0)
        cell.gravity = Gravity.CENTER_VERTICAL or when (table.align.getOrNull(column)) {
            TableAlign.CENTER -> Gravity.CENTER_HORIZONTAL
            TableAlign.RIGHT -> Gravity.END
            else -> Gravity.START
        }
        (cell.background as? GradientDrawable)?.setStroke(dp(2), editor.accent)
        cell.visibility = View.VISIBLE
        bar.visibility = View.VISIBLE
        if (selectAll) cell.selectAll() else cell.setSelection(cell.length())
        cell.requestFocus()
        cell.post { (context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)?.showSoftInput(cell, 0) }
        refreshBar(table)
        place()
        editor.invalidate()
    }

    fun close() {
        if (!active && cell.visibility != View.VISIBLE) return
        active = false
        cell.visibility = View.GONE
        bar.visibility = View.GONE
    }

    /** Called by the editor after every draw: follows scrolling and re-layout, and gives up when the grid is gone. */
    fun onDrawn() {
        if (!active) return
        val found = block()
        if (found == null || gridSpan(found) == null) {
            close()
            return
        }
        place()
    }

    /** The note text changed from outside this editor (undo, redo, sync): adopt it. */
    fun onDocumentChanged() {
        if (!active || selfEdit) return
        val found = block() ?: return close()
        row = row.coerceIn(0, found.table.rowCount - 1)
        column = column.coerceIn(0, found.table.columnCount - 1)
        val stored = found.table.cell(row, column)
        if (escapePipeCell(cell.text.toString()) != stored) {
            suppress = true
            cell.setText(stored)
            cell.setSelection(cell.length())
            suppress = false
        }
        refreshBar(found.table)
    }

    private fun place() {
        val found = block() ?: return
        val geometry = gridSpan(found)?.geometry ?: return
        val rect = geometry.cellRect(row, column) ?: return
        val offsetX = editor.totalPaddingLeft - editor.scrollX
        val offsetY = editor.totalPaddingTop - editor.scrollY
        val stage = barStage
        // In a box the overlay keeps to the box: the sheet decides how large its rows are.
        val height = if (stage != null) rect.height().toInt() else max(rect.height().toInt(), dp(28))
        val width = if (stage != null) max(rect.width().toInt(), min(dp(150), host.width)) else max(rect.width().toInt(), min(dp(150), max(host.width, dp(150))))
        val params = cell.layoutParams as FrameLayout.LayoutParams
        if (params.width != width || params.height != height) {
            params.width = width
            params.height = height
            cell.layoutParams = params
        }
        var left = rect.left + offsetX
        if (left + width > host.width && host.width > 0) left = max(0f, (host.width - width).toFloat())
        cell.translationX = left
        cell.translationY = rect.top + offsetY
        // The toolbar sits above the table, or below it when the table starts at the top of the view.
        bar.measure(
            View.MeasureSpec.makeMeasureSpec(max((stage ?: host).width - dp(8), 0), View.MeasureSpec.AT_MOST),
            View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
        )
        val barHeight = bar.measuredHeight
        val barWidth = bar.measuredWidth
        val originX = if (stage != null) host.left.toFloat() else 0f
        val originY = if (stage != null) host.top.toFloat() else 0f
        val ceiling = if (stage != null) barCeiling().toFloat() else 0f
        val room = (stage ?: host)
        val tableTop = originY + geometry.top + offsetY
        val tableBottom = originY + geometry.top + geometry.rowHeight * geometry.rows + offsetY
        var barTop = tableTop - barHeight - dp(6)
        if (barTop < ceiling) barTop = tableBottom + dp(6)
        barTop = barTop.coerceIn(0f, max(0f, (room.height - barHeight).toFloat()))
        val barParams = bar.layoutParams as FrameLayout.LayoutParams
        if (barParams.width != barWidth) {
            barParams.width = barWidth
            bar.layoutParams = barParams
        }
        bar.translationX = (originX + geometry.left + offsetX).coerceIn(0f, max(0f, (room.width - barWidth).toFloat()))
        bar.translationY = barTop
        if (reveal) {
            reveal = false
            if (stage != null) return onReveal()
            val viewHeight = editor.height
            if (rect.top + offsetY < dp(56)) {
                editor.scrollBy(0, (rect.top + offsetY - dp(56)).toInt())
            } else if (rect.bottom + offsetY > viewHeight - dp(120)) {
                editor.scrollBy(0, (rect.bottom + offsetY - (viewHeight - dp(120))).toInt())
            }
        }
    }

    // ---- writing back ----------------------------------------------------------------------------------------------

    /** The cell text went through the same escaping as on desktop; only the table's own lines are rewritten. */
    private fun commitCell() {
        val found = block() ?: return close()
        val next = found.table.withCell(row, column, escapePipeCell(cell.text.toString()))
        if (next == found.table || write(found, next)) return
        // The text is full: the cell shows what is stored, never letters that are not.
        val shown = cell.text.toString()
        val change = ch.fasrv.fanotes.desk.minimalReplacement(shown, found.table.cell(row, column))
        suppress = true
        try {
            cell.text.replace(change.from, change.to.coerceAtMost(cell.length()), change.insert)
            cell.setSelection((change.from + change.insert.length).coerceAtMost(cell.length()))
        } finally {
            suppress = false
        }
    }

    /** False when the text has no room for it; nothing is changed then. */
    private fun write(found: PipeTableBlock, next: PipeTable): Boolean {
        val text = editor.text?.toString().orEmpty()
        val replaced = text.substring(0, found.from) + next.serialize() + text.substring(found.to)
        if (replaced == text) return true
        selfEdit = true
        try {
            return editor.applyTableEdit(replaced)
        } finally {
            selfEdit = false
        }
    }

    /** A structural edit: rewrites the table and moves the cell editor to [targetRow]/[targetColumn]. */
    private fun change(next: PipeTable, targetRow: Int, targetColumn: Int) {
        val found = block() ?: return close()
        if (write(found, next)) open(startLine, targetRow, targetColumn, selectAll = true)
    }

    private fun align(value: TableAlign) {
        withTable { t ->
            val toggled = if (t.align.getOrNull(column) == value) null else value
            change(t.withAlign(column, toggled), row, column)
        }
    }

    private fun pasteGrid(grid: List<List<String>>) {
        withTable { t -> change(t.withCellsFilled(row, column, grid), row, column) }
    }

    private fun removeTable() {
        val found = block() ?: return
        val text = editor.text?.toString().orEmpty()
        val to = min(text.length, found.to + 1)
        close()
        selfEdit = true
        try {
            editor.applyTableEdit(text.substring(0, found.from) + text.substring(to))
        } finally {
            selfEdit = false
        }
        editor.requestFocus()
        editor.setSelection(found.from.coerceIn(0, editor.text?.length ?: 0))
    }

    private fun editSource() {
        val found = block() ?: return
        close()
        editor.requestFocus()
        editor.setSelection(found.from.coerceIn(0, editor.text?.length ?: 0))
        (context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)?.showSoftInput(editor, 0)
    }

    /** Leaves the table downwards: the caret lands on the line after it (a new one at the end of the note). */
    private fun exitDown() {
        val found = block() ?: return close()
        close()
        val text = editor.text?.toString().orEmpty()
        if (found.to >= text.length) {
            selfEdit = true
            try {
                editor.applyTableEdit(text + "\n")
            } finally {
                selfEdit = false
            }
        }
        editor.requestFocus()
        editor.setSelection((found.to + 1).coerceIn(0, editor.text?.length ?: 0))
    }

    // ---- keyboard --------------------------------------------------------------------------------------------------

    fun next() {
        withTable { t ->
            when {
                column < t.columnCount - 1 -> open(startLine, row, column + 1, true)
                row < t.rowCount - 1 -> open(startLine, row + 1, 0, true)
                else -> change(t.withRowInserted(t.rowCount), t.rowCount, 0)
            }
        }
    }

    private fun previous() {
        withTable { t ->
            when {
                column > 0 -> open(startLine, row, column - 1, true)
                row > 0 -> open(startLine, row - 1, t.columnCount - 1, true)
            }
        }
    }

    private fun down() {
        withTable { t ->
            if (row < t.rowCount - 1) open(startLine, row + 1, column, true)
            else change(t.withRowInserted(t.rowCount), t.rowCount, column)
        }
    }

    private fun onKey(keyCode: Int, event: KeyEvent): Boolean {
        if (!active) return false
        val down = event.action == KeyEvent.ACTION_DOWN
        // The input method owns keys while it composes (accents, umlauts, CJK).
        if (BaseInputConnection.getComposingSpanStart(cell.text) >= 0 && keyCode != KeyEvent.KEYCODE_ESCAPE) return false
        val control = event.isCtrlPressed || event.isMetaPressed
        if (control && !event.isAltPressed) {
            when (keyCode) {
                KeyEvent.KEYCODE_Z, KeyEvent.KEYCODE_Y -> {
                    if (down) {
                        if (keyCode == KeyEvent.KEYCODE_Y || event.isShiftPressed) editor.redoFromTable() else editor.undoFromTable()
                    }
                    return true
                }
                KeyEvent.KEYCODE_B, KeyEvent.KEYCODE_I -> {
                    if (down) wrapSelection(if (keyCode == KeyEvent.KEYCODE_B) "**" to "fett" else "*" to "kursiv")
                    return true
                }
            }
            return false
        }
        when (keyCode) {
            KeyEvent.KEYCODE_TAB -> {
                if (down) if (event.isShiftPressed) previous() else next()
                return true
            }
            KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                if (down) {
                    if (event.isShiftPressed) {
                        // A Shift+Arrow selection made backwards has its start after its end (#1923).
                        val start = min(cell.selectionStart, cell.selectionEnd).coerceAtLeast(0)
                        val end = max(cell.selectionStart, cell.selectionEnd).coerceAtLeast(0)
                        cell.text.replace(start, end, "<br>")
                    } else {
                        down()
                    }
                }
                return true
            }
            KeyEvent.KEYCODE_ESCAPE -> {
                if (down) exitDown()
                return true
            }
        }
        if (event.isShiftPressed || event.isAltPressed || cell.selectionStart != cell.selectionEnd) return false
        val offset = cell.selectionStart
        val length = cell.length()
        val table = block()?.table ?: return false
        when (keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> if (offset == 0) {
                if (down) {
                    if (column > 0) open(startLine, row, column - 1, false)
                    else if (row > 0) open(startLine, row - 1, table.columnCount - 1, false)
                }
                return column > 0 || row > 0
            }
            KeyEvent.KEYCODE_DPAD_RIGHT -> if (offset == length) {
                if (down) {
                    if (column < table.columnCount - 1) openAtStart(row, column + 1)
                    else if (row < table.rowCount - 1) openAtStart(row + 1, 0)
                }
                return column < table.columnCount - 1 || row < table.rowCount - 1
            }
            KeyEvent.KEYCODE_DPAD_UP -> {
                if (down) {
                    if (row > 0) open(startLine, row - 1, column, false)
                    else exitUp()
                }
                return true
            }
            KeyEvent.KEYCODE_DPAD_DOWN -> {
                if (down) {
                    if (row < table.rowCount - 1) open(startLine, row + 1, column, false) else exitDown()
                }
                return true
            }
        }
        return false
    }

    private fun openAtStart(targetRow: Int, targetColumn: Int) {
        open(startLine, targetRow, targetColumn, false)
        cell.setSelection(0)
    }

    private fun exitUp() {
        val found = block() ?: return close()
        close()
        val text = editor.text?.toString().orEmpty()
        if (found.from == 0) {
            selfEdit = true
            try {
                editor.applyTableEdit("\n$text")
            } finally {
                selfEdit = false
            }
            editor.requestFocus()
            editor.setSelection(0)
            return
        }
        editor.requestFocus()
        editor.setSelection((found.from - 1).coerceIn(0, text.length))
    }

    private fun wrapSelection(mark: Pair<String, String>) {
        val start = min(cell.selectionStart, cell.selectionEnd).coerceAtLeast(0)
        val end = max(cell.selectionStart, cell.selectionEnd).coerceAtLeast(0)
        val selected = cell.text.substring(start, end).ifEmpty { mark.second }
        cell.text.replace(start, end, mark.first + selected + mark.first)
    }

    private companion object {
        const val INK = 0xFF252630.toInt()
        const val DANGER = 0xFFB3261E.toInt()
        const val RULE = 0xFFD8D6D0.toInt()
    }
}

/** The cell-sized editor. Pasting a spreadsheet grid fills cells; other text loses its line breaks. */
internal class CellEditText(context: Context) : EditText(context) {
    var onPasteGrid: (List<List<String>>) -> Unit = {}

    override fun onTextContextMenuItem(id: Int): Boolean {
        if (id == android.R.id.paste || id == android.R.id.pasteAsPlainText) {
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            val pasted = clipboard?.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString()
            if (pasted != null) {
                val grid = tabularText(pasted)
                if (grid != null && (grid.size > 1 || grid[0].size > 1)) {
                    onPasteGrid(grid)
                    return true
                }
                val flat = pasted.replace(Regex("\\s*\\r?\\n\\s*"), " ")
                text.replace(minOf(selectionStart, selectionEnd).coerceAtLeast(0), maxOf(selectionStart, selectionEnd).coerceAtLeast(0), flat)
                return true
            }
        }
        return super.onTextContextMenuItem(id)
    }
}
