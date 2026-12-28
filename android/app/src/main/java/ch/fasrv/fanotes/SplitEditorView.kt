package ch.fasrv.fanotes

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.widget.EditText
import android.graphics.Bitmap
import ch.fasrv.fanotes.desk.paperDetailsBox
import ch.fasrv.fanotes.desk.selectionWashArgb
import ch.fasrv.fanotes.desk.editorLineNumberLabels
import ch.fasrv.fanotes.desk.findDetailsBlocks
import ch.fasrv.fanotes.desk.bracketTyping
import ch.fasrv.fanotes.desk.insertMarkdownNewlineIndent
import ch.fasrv.fanotes.desk.toggleTasksInNote
import ch.fasrv.fanotes.desk.applyMarkdownFormat
import ch.fasrv.fanotes.desk.markdownFormatShortcut
import ch.fasrv.fanotes.desk.matchingBracketJump
import ch.fasrv.fanotes.desk.selectMarkdownLine
import ch.fasrv.fanotes.desk.bracketsOnCursorLine
import ch.fasrv.fanotes.desk.copyMarkdownLines
import ch.fasrv.fanotes.desk.deleteMarkdownLines
import ch.fasrv.fanotes.desk.toggleMarkdownBlockComment
import ch.fasrv.fanotes.desk.toggleMarkdownComment
import ch.fasrv.fanotes.desk.indentMarkdownLines
import ch.fasrv.fanotes.desk.moveMarkdownLines
import ch.fasrv.fanotes.desk.pasteUrlAsMarkdownLink
import ch.fasrv.fanotes.desk.lineNumberColumnPx
import ch.fasrv.fanotes.desk.lineStartOffsets
import ch.fasrv.fanotes.desk.nextEditorOccurrence
import ch.fasrv.fanotes.desk.nextOccurrenceShortcut
import ch.fasrv.fanotes.desk.toggleDetailsOpen
import ch.fasrv.fanotes.desk.toggleTaskMarker
import kotlin.math.abs

/**
 * Text mode for the second column. It uses the same live preview as the open
 * note: markers hide off the cursor line, and a tap checks a task or folds a
 * details block.
 */
class SplitEditorView(context: Context, private val embedded: Boolean = false) : EditText(context) {
    /** Longest text this editor may hold; an edit the app derives from a key (a list mark, a table row) stops there too. */
    var maxChars: Int = Int.MAX_VALUE
        set(value) {
            if (field == value) return
            field = value
            filters = if (value == Int.MAX_VALUE) emptyArray() else arrayOf(android.text.InputFilter.LengthFilter(value))
        }
    /** Escape with nothing selected, for an editor inside something that can close (a text box on the sheet). */
    var onEscape: (() -> Unit)? = null
    private var escapeArmed = false
    internal var onFocusLeft: () -> Unit = {}
    val spelling = SpellingController(this)

    /** As in the main view: Android's own spell checker holds up the main thread in a large note; [spelling] goes on. */
    override fun isSuggestionsEnabled(): Boolean = !ch.fasrv.fanotes.desk.isLargeNote(length()) && super.isSuggestionsEnabled()
    private var touchX = 0f
    private var touchY = 0f
    var onVisibleEdit: (String, String) -> Unit = { _, _ -> }
    /** The caret was moved here, not by text that came from elsewhere ([show]). */
    internal var onCaret: () -> Unit = {}
    var onFollowLink: (String, Boolean, String?) -> Unit = { _, _, _ -> }
    var paperImages: Map<String, Bitmap> = emptyMap()
        set(value) {
            if (field === value) return
            field = value
            paintPreview()
        }
    var onToggleFold: (Int) -> Unit = {}
    var onEditorFold: (String, Int) -> Unit = { _, _ -> }
    var foldSource: String = ""
    var foldState: Set<Int> = emptySet()
    private var pendingCursor: Int? = null
    var foldMarkers: List<String> = emptyList()
        set(value) {
            if (field == value) return
            field = value
            applyGutter()
            invalidate()
        }
    var accent: Int = 0xFF2A6F97.toInt()
        set(value) {
            if (field == value) return
            field = value
            highlightColor = selectionWashArgb(value)
            invalidate()
        }
    private var tabFocusMode = false
    /** Kept by the screen per split note, so switching the pane to the pen and back keeps the steps (A-85). */
    var history = ch.fasrv.fanotes.desk.EditorHistory()
    private var filled = false
    private var shownFolds: Set<Int>? = null
    private var cursorBeforeEdit = 0
    private var applyingHistory = false
    private val activeLinePaint = Paint()
    var showLineNumbers: Boolean = false
        set(value) {
            if (field == value) return
            field = value
            applyGutter()
        }
    private var writing = false
    private var tags: HtmlTagAssist? = null
    private var painting = false
    private var previewHeld = 0
    private var previewDue = false
    /** Counts the changes of the text, so a caret report that follows one does not draw the same preview again. */
    private var revision = 0
    private var painted: Painted? = null

    private data class Painted(val revision: Int, val start: Int, val end: Int, val focused: Boolean)
    private var ready = false
    private var downX = 0f
    private var downY = 0f
    private val linkPointer = PreviewLinkPointer()
    /** The table grid editor (cell overlay and toolbar); set by [SplitEditorHost]. */
    internal var tables: TableCellEditor? = null
    private var editBefore = ""
    private var changeStart = 0
    private var changeDeleted = 0
    private val closedBrackets = mutableSetOf<Int>()

    init {
        tags = HtmlTagAssist(this) { block ->
            val origin = text?.toString().orEmpty()
            val cursor = selectionEnd.coerceAtLeast(0)
            writing = true
            try {
                block()
            } finally {
                writing = false
            }
            val after = text?.toString().orEmpty()
            rememberChange(origin, after, cursor)
            // The insert ran under `writing`, which skips the forward in afterTextChanged; without this the split
            // model never learns the tag and the next show() overwrites it.
            if (after != origin) {
                editBefore = after
                onVisibleEdit(origin, after)
            }
        }
        background = null
        setTextColor(0xFF252630.toInt())
        highlightColor = selectionWashArgb(accent)
        setHintTextColor(0xFF8A8D98.toInt())
        hint = "Text auf dem Papier"
        gravity = Gravity.TOP or Gravity.START
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        setPadding(0, 0, 0, 0)
        setOnFocusChangeListener { _, focused ->
            paintPreview()
            if (!focused) tags?.hide() else tables?.close()
            if (!focused) onFocusLeft()
        }
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {
                if (!writing) {
                    editBefore = s?.toString().orEmpty()
                    changeStart = start
                    changeDeleted = count
                    cursorBeforeEdit = selectionEnd.coerceAtLeast(0)
                }
            }
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                spelling.schedule(360)
                if (!ready) return
                revision += 1
                // The edits this key brings along (a bracket, a list mark, a correction) are drawn with it, not after it.
                val typed = onePreview {
                    paintPreview()
                    applyTyped(s)
                }
                tables?.onDocumentChanged()
                if (typed != null) onVisibleEdit(typed.first, typed.second)
                if (!writing) tags?.onUserEdit()
            }
        })
        ready = true
    }

    /** What this key adds by itself, and the change of the text to report; null for a change that this editor makes. */
    private fun applyTyped(s: Editable?): Pair<String, String>? {
        if (writing) {
            closedBrackets.clear()
            return null
        } else {
            val next = s?.toString().orEmpty()
            val bracket = bracketTyping(editBefore, changeStart, changeDeleted, next, closedBrackets)
                ?: ch.fasrv.fanotes.desk.htmlAutoClose(editBefore, changeStart, changeDeleted, next)?.let {
                    ch.fasrv.fanotes.desk.BracketEdit(it.text, it.selectionStart, it.selectionEnd, emptySet())
                }
            if (bracket != null && fits(bracket.text)) {
                writing = true
                replaceText(next, bracket.text)
                setSelection(bracket.selectionStart, bracket.selectionEnd)
                writing = false
                closedBrackets.clear()
                closedBrackets.addAll(bracket.closedAt)
                val origin = editBefore
                editBefore = bracket.text
                rememberChange(origin, bracket.text)
                return origin to bracket.text
            } else {
                val replacement = ch.fasrv.fanotes.desk.markdownEnterReplacement(editBefore, next)
                    ?: ch.fasrv.fanotes.desk.markdownBackspaceReplacement(editBefore, next)
                if (replacement != null && fits(replacement.text)) {
                    writing = true
                    replaceText(next, replacement.text)
                    setSelection(replacement.cursor.coerceIn(0, replacement.text.length))
                    writing = false
                    closedBrackets.clear()
                    val origin = editBefore
                    editBefore = replacement.text
                    rememberChange(origin, replacement.text)
                    return origin to replacement.text
                } else {
                    val inserted = next.length - editBefore.length + changeDeleted
                    val shifted = ch.fasrv.fanotes.desk.shiftClosedBrackets(
                        closedBrackets,
                        changeStart,
                        changeDeleted,
                        inserted.coerceAtLeast(0),
                    )
                    closedBrackets.clear()
                    closedBrackets.addAll(bracketsOnCursorLine(next, selectionStart, shifted))
                    val corrected = spelling.autocorrectEdit(editBefore, next, changeStart, changeDeleted)
                    if (corrected != null && fits(corrected.text)) {
                        writing = true
                        replaceText(next, corrected.text)
                        setSelection(corrected.cursor.coerceIn(0, corrected.text.length))
                        writing = false
                        val origin = editBefore
                        editBefore = corrected.text
                        val boundaryCursor = (changeStart + 1).coerceIn(0, next.length)
                        if (corrected.splitHistory) {
                            rememberChange(origin, next, cursorAfter = boundaryCursor)
                            rememberChange(next, corrected.text, boundaryCursor, corrected.cursor)
                        } else {
                            rememberChange(origin, corrected.text, cursorAfter = corrected.cursor)
                        }
                        return origin to corrected.text
                    } else {
                        rememberChange(editBefore, next)
                        return editBefore to next
                    }
                }
            }
        }
    }

    override fun onDetachedFromWindow() {
        tags?.hide()
        super.onDetachedFromWindow()
    }

    override fun onScrollChanged(horiz: Int, vert: Int, oldHoriz: Int, oldVert: Int) {
        super.onScrollChanged(horiz, vert, oldHoriz, oldVert)
        tags?.onCaretMoved()
    }

    private fun rememberChange(
        before: String,
        after: String,
        cursorBefore: Int = cursorBeforeEdit,
        cursorAfter: Int = selectionEnd.coerceAtLeast(0),
    ) {
        history.record(before, after, cursorBefore, cursorAfter, System.currentTimeMillis())
    }

    private fun undoTyping(): Boolean = restoreHistory(history.undo(text?.toString().orEmpty()))

    private fun redoTyping(): Boolean = restoreHistory(history.redo(text?.toString().orEmpty()))

    private fun undoSelectionMove(): Boolean = moveSelectionHistory(history.undoSelection(selectionStart, selectionEnd, text?.length ?: 0))

    private fun redoSelectionMove(): Boolean = moveSelectionHistory(history.redoSelection(selectionStart, selectionEnd, text?.length ?: 0))

    private fun moveSelectionHistory(mark: Pair<Int, Int>?): Boolean {
        if (mark == null) return false
        applyingHistory = true
        setSelection(mark.first, mark.second)
        applyingHistory = false
        return true
    }

    private fun restoreHistory(edit: ch.fasrv.fanotes.desk.MarkdownEdit?): Boolean {
        if (edit == null) return false
        val origin = text?.toString().orEmpty()
        writing = true
        applyingHistory = true
        onePreview {
            setText(edit.text)
            setSelection(
                edit.selectionStart.coerceIn(0, edit.text.length),
                edit.selectionEnd.coerceIn(0, edit.text.length),
            )
            paintPreview()
        }
        applyingHistory = false
        writing = false
        editBefore = edit.text
        onVisibleEdit(origin, edit.text)
        return true
    }

    private fun fits(next: String): Boolean = next.length <= maxChars || next.length <= (text?.length ?: 0)

    /** Replaces only the changed range (A-51): setText re-laid out the note and restarted the keyboard. */
    private fun replaceText(current: String, next: String) {
        val editable = text
        val change = ch.fasrv.fanotes.desk.minimalReplacement(current, next)
        if (editable == null || change.from == 0 && change.to == current.length) setText(next)
        else editable.replace(change.from, change.to.coerceAtMost(editable.length), change.insert)
    }

    fun show(markdown: String) {
        val pending = pendingCursor
        if (text?.toString() == markdown && pending == null) {
            filled = true
            shownFolds = foldState
            paintPreview()
            return
        }
        val current = text?.toString().orEmpty()
        when {
            // A new view of the same note (pen and back) keeps the history it was given.
            !filled -> Unit
            foldState != shownFolds -> history.reset()
            // A change made by the app (replace all, a reload) is one undo step (A-8).
            else -> history.record(current, markdown, selectionEnd.coerceAtLeast(0), selectionEnd.coerceAtLeast(0), System.currentTimeMillis())
        }
        filled = true
        shownFolds = foldState
        val selection = if (pending != null) {
            val cursor = pending.coerceIn(0, markdown.length)
            cursor to cursor
        } else {
            ch.fasrv.fanotes.desk.mapSelectionThroughReplacement(current, markdown, selectionStart, selectionEnd)
        }
        pendingCursor = null
        writing = true
        onePreview {
            val change = ch.fasrv.fanotes.desk.minimalReplacement(current, markdown)
            if (change.from == 0 && change.to == current.length) setText(markdown)
            else text?.replace(change.from, change.to.coerceAtMost(text?.length ?: 0), change.insert)
            setSelection(selection.first, selection.second)
            paintPreview()
        }
        writing = false
        editBefore = markdown
    }

    fun selectNext() {
        val value = text?.toString().orEmpty()
        val start = selectionStart.coerceAtLeast(0)
        val end = selectionEnd.coerceAtLeast(start)
        val next = nextEditorOccurrence(value, start, end) ?: return
        requestFocus()
        setSelection(next.first, next.second)
        post {
            val layout = layout ?: return@post
            val safe = next.first.coerceAtMost(layout.text.length)
            val top = layout.getLineTop(layout.getLineForOffset(safe))
            scrollTo(0, (top - paddingTop).coerceAtLeast(0))
        }
    }

    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
        super.onSelectionChanged(selStart, selEnd)
        // The constructor reports a selection before history and spelling exist.
        if (!ready) return
        if (!applyingHistory) history.noteSelection(selStart, selEnd, text?.length ?: 0, System.currentTimeMillis())
        spelling.schedule(220)
        invalidate()
        if (!painting && painted != previewState()) paintPreview()
        tags?.onCaretMoved()
        if (!writing) onCaret()
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        touchX = event.x
        touchY = event.y
        if (event.actionMasked == MotionEvent.ACTION_DOWN && event.buttonState and MotionEvent.BUTTON_SECONDARY != 0) {
            if (spelling.showAt(getOffsetForPosition(event.x, event.y))) return true
        }
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = event.x
                downY = event.y
                followPreviewLinkPointer(linkPointer, event, true)
            }
            MotionEvent.ACTION_MOVE -> followPreviewLinkPointer(linkPointer, event, true)
            MotionEvent.ACTION_UP -> {
                val tapped = abs(event.x - downX) < 24f && abs(event.y - downY) < 24f
                val fold = tapped && event.x < foldColumn() && toggleFoldAt(event.y)
                val handled = fold || (tapped && (toggleAt(event.x, event.y) || tables?.onTap(event.x, event.y) == true))
                followPreviewLinkPointer(linkPointer, event, false)
                if (handled) return true
            }
            MotionEvent.ACTION_CANCEL -> followPreviewLinkPointer(linkPointer, event, false)
        }
        return super.onTouchEvent(event)
    }

    override fun onHoverEvent(event: MotionEvent): Boolean {
        followPreviewLinkPointer(linkPointer, event, event.actionMasked != MotionEvent.ACTION_HOVER_EXIT)
        return super.onHoverEvent(event)
    }

    override fun onTextContextMenuItem(id: Int): Boolean {
        if ((id == android.R.id.paste || id == android.R.id.pasteAsPlainText) && applyPastedLink(clipboardPlainText(context))) {
            return true
        }
        // The note is Markdown: formatting spans of pasted rich text would show but never be saved (A-54).
        return super.onTextContextMenuItem(if (id == android.R.id.paste) android.R.id.pasteAsPlainText else id)
    }

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
        val base = super.onCreateInputConnection(outAttrs) ?: return null
        return object : InputConnectionWrapper(base, true) {
            override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
                if (writing) return true
                val pasted = text?.toString().orEmpty()
                if (pasted.length > 1 && applyPastedLink(pasted)) return true
                return super.commitText(text, newCursorPosition)
            }
        }
    }

    override fun performLongClick(): Boolean {
        if (spelling.showAt(getOffsetForPosition(touchX, touchY))) return true
        return super.performLongClick()
    }

    override fun onKeyPreIme(keyCode: Int, event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN && keyCode == KeyEvent.KEYCODE_PERIOD &&
            (event.isCtrlPressed || event.isMetaPressed) && !event.isAltPressed
        ) {
            if (spelling.showAtCursor()) return true
        }
        if (keyCode == KeyEvent.KEYCODE_ESCAPE && !event.isCtrlPressed && !event.isAltPressed &&
            !event.isMetaPressed && !event.isShiftPressed
        ) {
            val head = ch.fasrv.fanotes.desk.simplifyEditorSelection(
                selectionStart,
                selectionEnd,
                text?.length ?: 0,
            )
            if (head != null) {
                if (event.action == KeyEvent.ACTION_DOWN) setSelection(head)
                return true
            }
        }
        if (tags?.onKey(keyCode, event) == true) return true
        val escape = onEscape
        if (escape != null && keyCode == KeyEvent.KEYCODE_ESCAPE && !event.isCtrlPressed && !event.isAltPressed &&
            !event.isMetaPressed && !event.isShiftPressed
        ) {
            // Closing on the release keeps the key-up away from the page below; the press that only dropped a
            // selection does not close.
            if (event.action == KeyEvent.ACTION_DOWN) {
                escapeArmed = true
            } else if (escapeArmed) {
                escapeArmed = false
                escape()
            }
            return true
        }
        val historyKey = when (keyCode) {
            KeyEvent.KEYCODE_Z -> "z"
            KeyEvent.KEYCODE_Y -> "y"
            KeyEvent.KEYCODE_U -> "u"
            else -> ""
        }
        val historyCommand = ch.fasrv.fanotes.desk.editorHistoryCommand(
            event.isCtrlPressed,
            event.isShiftPressed,
            event.isAltPressed,
            event.isMetaPressed,
            historyKey,
        )
        val selectionCommand = ch.fasrv.fanotes.desk.editorSelectionCommand(
            event.isCtrlPressed,
            event.isShiftPressed,
            event.isAltPressed,
            event.isMetaPressed,
            historyKey,
        )
        if (historyCommand != null || selectionCommand != null) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                tags?.hide()
                when {
                    historyCommand == "undo" -> undoTyping()
                    historyCommand == "redo" -> redoTyping()
                    selectionCommand == "undo-selection" -> undoSelectionMove()
                    selectionCommand == "redo-selection" -> redoSelectionMove()
                }
            }
            return true
        }
        if (ch.fasrv.fanotes.desk.togglesEditorTabFocus(
                event.isCtrlPressed,
                event.isShiftPressed,
                event.isAltPressed,
                event.isMetaPressed,
                if (keyCode == KeyEvent.KEYCODE_M) "m" else "",
            )
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                tabFocusMode = !tabFocusMode
                @Suppress("DEPRECATION")
                announceForAccessibility(ch.fasrv.fanotes.desk.editorTabFocusAnnouncement(tabFocusMode))
            }
            return true
        }
        if (!event.isCtrlPressed && !event.isMetaPressed && !event.isAltPressed &&
            (keyCode == KeyEvent.KEYCODE_PAGE_UP || keyCode == KeyEvent.KEYCODE_PAGE_DOWN)
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) moveByPage(keyCode == KeyEvent.KEYCODE_PAGE_DOWN, event.isShiftPressed)
            return true
        }
        if ((event.isCtrlPressed || event.isMetaPressed) && !event.isAltPressed &&
            (keyCode == KeyEvent.KEYCODE_MOVE_HOME || keyCode == KeyEvent.KEYCODE_MOVE_END)
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) moveToDocumentEdge(keyCode == KeyEvent.KEYCODE_MOVE_END, event.isShiftPressed)
            return true
        }
        if (!event.isCtrlPressed && !event.isMetaPressed && !event.isAltPressed &&
            (keyCode == KeyEvent.KEYCODE_MOVE_HOME || keyCode == KeyEvent.KEYCODE_MOVE_END)
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                moveByLineBoundary(keyCode == KeyEvent.KEYCODE_MOVE_END, event.isShiftPressed)
            }
            return true
        }
        if (event.isAltPressed && !event.isCtrlPressed && !event.isMetaPressed &&
            (keyCode == KeyEvent.KEYCODE_DPAD_LEFT || keyCode == KeyEvent.KEYCODE_DPAD_RIGHT)
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) moveBySyntax(keyCode == KeyEvent.KEYCODE_DPAD_RIGHT, event.isShiftPressed)
            return true
        }
        if ((event.isCtrlPressed || event.isMetaPressed) && !event.isAltPressed &&
            (keyCode == KeyEvent.KEYCODE_DPAD_LEFT || keyCode == KeyEvent.KEYCODE_DPAD_RIGHT)
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) moveByEditorGroup(keyCode == KeyEvent.KEYCODE_DPAD_RIGHT, event.isShiftPressed)
            return true
        }
        if ((event.isCtrlPressed || event.isMetaPressed) && !event.isShiftPressed && !event.isAltPressed &&
            (keyCode == KeyEvent.KEYCODE_DEL || keyCode == KeyEvent.KEYCODE_FORWARD_DEL)
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) deleteByEditorGroup(keyCode == KeyEvent.KEYCODE_FORWARD_DEL)
            return true
        }
        if (event.isAltPressed && !event.isCtrlPressed && !event.isMetaPressed &&
            (keyCode == KeyEvent.KEYCODE_DPAD_UP || keyCode == KeyEvent.KEYCODE_DPAD_DOWN)
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                val forward = keyCode == KeyEvent.KEYCODE_DPAD_DOWN
                val edit = if (event.isShiftPressed) {
                    copyMarkdownLines(text?.toString().orEmpty(), selectionStart, selectionEnd, forward)
                } else {
                    moveMarkdownLines(text?.toString().orEmpty(), selectionStart, selectionEnd, forward)
                }
                applyLineEdit(edit)
            }
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_BACKSLASH && event.isCtrlPressed && event.isShiftPressed &&
            !event.isAltPressed && !event.isMetaPressed
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                val edit = matchingBracketJump(text?.toString().orEmpty(), selectionStart, selectionEnd)
                if (edit != null) setSelection(edit.selectionStart.coerceIn(0, edit.text.length))
            }
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_L && event.isAltPressed && !event.isCtrlPressed && !event.isMetaPressed) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                val edit = selectMarkdownLine(text?.toString().orEmpty(), selectionStart, selectionEnd)
                setSelection(
                    edit.selectionStart.coerceIn(0, edit.text.length),
                    edit.selectionEnd.coerceIn(0, edit.text.length),
                )
            }
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_ENTER && event.isShiftPressed && !event.isCtrlPressed &&
            !event.isAltPressed && !event.isMetaPressed
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                applyLineEdit(insertMarkdownNewlineIndent(text?.toString().orEmpty(), selectionStart, selectionEnd))
            }
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER) {
            val command = ch.fasrv.fanotes.desk.deskShortcut(
                event.isCtrlPressed,
                event.isShiftPressed,
                event.isAltPressed,
                event.isMetaPressed,
                "enter",
            )
            if (command == "toggle-task") {
                if (event.action == KeyEvent.ACTION_DOWN) applyTaskToggle()
                return true
            }
        }
        if (keyCode == KeyEvent.KEYCODE_K && event.isCtrlPressed && event.isShiftPressed &&
            !event.isAltPressed && !event.isMetaPressed
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                applyLineEdit(deleteMarkdownLines(text?.toString().orEmpty(), selectionStart, selectionEnd))
            }
            return true
        }
        if (event.isCtrlPressed && !event.isAltPressed && !event.isMetaPressed &&
            (keyCode == KeyEvent.KEYCODE_SLASH || event.unicodeChar == '/'.code)
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                applyLineEdit(toggleMarkdownComment(text?.toString().orEmpty(), selectionStart, selectionEnd))
            }
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_A && event.isAltPressed && event.isShiftPressed &&
            !event.isCtrlPressed && !event.isMetaPressed
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                applyLineEdit(toggleMarkdownBlockComment(text?.toString().orEmpty(), selectionStart, selectionEnd))
            }
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_D && nextOccurrenceShortcut(
                event.isCtrlPressed,
                event.isShiftPressed,
                event.isAltPressed,
                event.isMetaPressed,
                'd',
            )
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) selectNext()
            return true
        }
        val formatLetter = when (keyCode) {
            KeyEvent.KEYCODE_B -> 'b'
            KeyEvent.KEYCODE_I -> 'i'
            KeyEvent.KEYCODE_K -> 'k'
            else -> null
        }
        if (formatLetter != null) {
            val action = markdownFormatShortcut(
                event.isCtrlPressed,
                event.isShiftPressed,
                event.isAltPressed,
                event.isMetaPressed,
                formatLetter,
            )
            if (action != null) {
                if (event.action == KeyEvent.ACTION_DOWN) {
                    val start = selectionStart.coerceAtLeast(0)
                    val end = selectionEnd.coerceAtLeast(start)
                    applyLineEdit(applyMarkdownFormat(text?.toString().orEmpty(), start, end, action))
                }
                return true
            }
        }
        val bracket = when (keyCode) {
            KeyEvent.KEYCODE_LEFT_BRACKET -> '['
            KeyEvent.KEYCODE_RIGHT_BRACKET -> ']'
            else -> null
        }
        if (bracket != null) {
            val command = ch.fasrv.fanotes.desk.foldShortcut(
                event.isCtrlPressed,
                event.isShiftPressed,
                event.isAltPressed,
                event.isMetaPressed,
                bracket,
            )
            if (command != null) {
                if (event.action == KeyEvent.ACTION_DOWN) foldKeys(command)
                return true
            }
            val outdent = ch.fasrv.fanotes.desk.indentBracketShortcut(
                event.isCtrlPressed,
                event.isShiftPressed,
                event.isAltPressed,
                event.isMetaPressed,
                bracket,
            )
            if (outdent != null) {
                if (event.action == KeyEvent.ACTION_DOWN) indentSelection(outdent)
                return true
            }
        }
        if (keyCode == KeyEvent.KEYCODE_TAB && ch.fasrv.fanotes.desk.editorIndentsOnTab(
                tabFocusMode,
                event.isCtrlPressed,
                event.isAltPressed,
                event.isMetaPressed,
            )
        ) {
            if (event.action == KeyEvent.ACTION_DOWN) indentSelection(event.isShiftPressed)
            return true
        }
        return super.onKeyPreIme(keyCode, event)
    }

    private fun foldKeys(command: String) {
        val offset = selectionEnd.coerceAtLeast(0)
        val next = ch.fasrv.fanotes.desk.headingFoldCommand(foldSource, foldState, command, offset) ?: return
        pendingCursor = ch.fasrv.fanotes.desk.visibleCursorAfterFold(foldSource, foldState, next, offset)
        onEditorFold(command, offset)
    }

    private fun moveToDocumentEdge(forward: Boolean, extend: Boolean) {
        val value = text?.toString().orEmpty()
        val (anchor, head) = ch.fasrv.fanotes.desk.editorDocumentSelection(value, selectionStart, forward, extend)
        val length = value.length
        val nextHead = head.coerceIn(0, length)
        setSelection(anchor.coerceIn(0, length), nextHead)
        val metrics = layout ?: return
        if (metrics.lineCount == 0) return
        val line = metrics.getLineForOffset(nextHead.coerceAtMost(metrics.getLineEnd(metrics.lineCount - 1)))
        scrollTo(scrollX, (metrics.getLineTop(line) - height / 3).coerceAtLeast(0))
    }

    private fun moveByPage(forward: Boolean, extend: Boolean) {
        val value = text?.toString().orEmpty()
        val metrics = layout
        val lineHeight = if (metrics != null && metrics.lineCount > 0) {
            (metrics.getLineBottom(0) - metrics.getLineTop(0)).coerceAtLeast(1)
        } else this.lineHeight.coerceAtLeast(1)
        val lines = ch.fasrv.fanotes.desk.editorPageLineCount(height, lineHeight)
        val headNow = selectionEnd.coerceIn(0, value.length)
        val before = metrics?.getLineTop(metrics.getLineForOffset(headNow)) ?: 0
        val (anchor, head) = ch.fasrv.fanotes.desk.editorPageSelection(
            value,
            selectionStart,
            selectionEnd,
            forward,
            extend,
            lines,
        )
        val length = value.length
        setSelection(anchor.coerceIn(0, length), head.coerceIn(0, length))
        val afterLayout = layout ?: return
        val after = afterLayout.getLineTop(afterLayout.getLineForOffset(head.coerceIn(0, length)))
        scrollBy(0, after - before)
    }

    private fun moveByLineBoundary(forward: Boolean, extend: Boolean) {
        val value = text?.toString().orEmpty()
        val (anchor, head) = ch.fasrv.fanotes.desk.editorLineBoundarySelection(
            value,
            selectionStart,
            selectionEnd,
            forward,
            extend,
        )
        val length = value.length
        setSelection(anchor.coerceIn(0, length), head.coerceIn(0, length))
    }

    private fun moveBySyntax(forward: Boolean, extend: Boolean) {
        val value = text?.toString().orEmpty()
        val (anchor, head) = ch.fasrv.fanotes.desk.editorSyntaxSelection(
            value,
            selectionStart,
            selectionEnd,
            forward,
            extend,
        )
        val length = value.length
        setSelection(anchor.coerceIn(0, length), head.coerceIn(0, length))
    }

    private fun moveByEditorGroup(forward: Boolean, extend: Boolean) {
        val value = text?.toString().orEmpty()
        val (anchor, head) = ch.fasrv.fanotes.desk.editorGroupSelection(
            value,
            selectionStart,
            selectionEnd,
            forward,
            extend,
        )
        val length = value.length
        setSelection(anchor.coerceIn(0, length), head.coerceIn(0, length))
    }

    private fun deleteByEditorGroup(forward: Boolean) {
        val edit = ch.fasrv.fanotes.desk.deleteEditorGroup(
            text?.toString().orEmpty(),
            selectionStart,
            selectionEnd,
            forward,
        )
        if (edit.text == text?.toString()) return
        applyLineEdit(edit)
    }

    private fun applyTaskToggle() {
        val before = text?.toString().orEmpty()
        val edit = toggleTasksInNote(before, selectionStart, selectionEnd)
        if (edit.text == before || !fits(edit.text)) return
        val cursor = selectionEnd.coerceAtLeast(0)
        writing = true
        setText(edit.text)
        setSelection(
            edit.selectionStart.coerceIn(0, edit.text.length),
            edit.selectionEnd.coerceIn(0, edit.text.length),
        )
        writing = false
        editBefore = edit.text
        rememberChange(before, edit.text, cursor)
        onVisibleEdit(before, edit.text)
        paintPreview()
    }

    private fun applyLineEdit(edit: ch.fasrv.fanotes.desk.MarkdownEdit?) {
        if (writing || edit == null || !fits(edit.text)) return
        setText(edit.text)
        setSelection(
            edit.selectionStart.coerceIn(0, edit.text.length),
            edit.selectionEnd.coerceIn(0, edit.text.length),
        )
    }

    private fun indentSelection(outdent: Boolean) {
        if (writing) return
        val edit = indentMarkdownLines(text?.toString().orEmpty(), selectionStart, selectionEnd, outdent)
        if (edit.text == text?.toString() || !fits(edit.text)) return
        setText(edit.text)
        setSelection(
            edit.selectionStart.coerceIn(0, edit.text.length),
            edit.selectionEnd.coerceIn(0, edit.text.length),
        )
    }

    private fun applyPastedLink(pasted: String?): Boolean {
        if (pasted.isNullOrEmpty() || writing || selectionStart == selectionEnd) return false
        val edit = pasteUrlAsMarkdownLink(text?.toString().orEmpty(), selectionStart, selectionEnd, pasted) ?: return false
        if (!fits(edit.text)) return false
        val origin = text?.toString().orEmpty()
        val cursor = selectionEnd.coerceAtLeast(0)
        writing = true
        setText(edit.text)
        setSelection(edit.selectionStart, edit.selectionEnd)
        writing = false
        editBefore = edit.text
        rememberChange(origin, edit.text, cursor)
        onVisibleEdit(origin, edit.text)
        return true
    }

    private fun toggleAt(x: Float, y: Float): Boolean {
        val editable = text ?: return false
        if (editable.isEmpty()) return false
        val offset = getOffsetForPosition(x, y).coerceIn(0, editable.length)
        val probeStart = (offset - 1).coerceAtLeast(0)
        val probeEnd = (offset + 1).coerceAtMost(editable.length)
        val before = editable.toString()
        if (editable.getSpans(probeStart, probeEnd, LinkSpan::class.java).isNotEmpty()) {
            val link = ch.fasrv.fanotes.desk.followedLinkAt(before, offset)
            if (link != null) {
                onFollowLink(link.target, link.web, link.anchor)
                return true
            }
        }
        val detailsSpans = editable.getSpans(probeStart, probeEnd, DetailsSummarySpan::class.java)
        val details = detailsSpans.isNotEmpty()
        if (details && ch.fasrv.fanotes.desk.detailsTapAction((layout?.width ?: width).toFloat(), x, textSize) == "edit") {
            val block = findDetailsBlocks(before).firstOrNull { offset >= it.from && offset < it.to } ?: return false
            setSelection((block.from + 1).coerceAtMost(before.length))
            return true
        }
        if (details) {
            val layoutX = x - totalPaddingLeft + scrollX
            val layoutY = y - totalPaddingTop + scrollY
            val jump = detailsSpans.firstNotNullOfOrNull { it.footnoteJumpTop(layoutX, layoutY) }
            if (jump != null) {
                scrollTo(scrollX, ch.fasrv.fanotes.desk.revealScrollTop(kotlin.math.round(jump).toInt(), paddingTop))
                return true
            }
            val followed = detailsSpans.firstNotNullOfOrNull { it.linkAt(layoutX, layoutY) }
            if (followed != null) {
                onFollowLink(followed.target, followed.web, followed.anchor)
                return true
            }
        }
        val next = when {
            details -> toggleDetailsOpen(before, offset)
            editable.getSpans(probeStart, probeEnd, TaskSpan::class.java).isNotEmpty() -> toggleTaskMarker(before, offset)
            else -> null
        } ?: return false
        val start = if (details) {
            findDetailsBlocks(before).firstOrNull { offset >= it.from && offset < it.to }?.from ?: 0
        } else {
            selectionStart.coerceAtLeast(0)
        }
        val end = if (details) start else selectionEnd.coerceAtLeast(start)
        val caret = selectionEnd.coerceAtLeast(0)
        writing = true
        setText(next)
        setSelection(start.coerceIn(0, next.length), end.coerceIn(0, next.length))
        writing = false
        rememberChange(before, next, caret)
        paintPreview()
        onVisibleEdit(before, next)
        return true
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (w != oldw && paperImages.isNotEmpty()) paintPreview()
    }

    /** Tables, formulas and check boxes are drawn for one text size: a box that is zoomed needs them drawn again. */
    override fun setTextSize(unit: Int, size: Float) {
        val before = textSize
        super.setTextSize(unit, size)
        if (ready && textSize != before) paintPreview()
    }

    private fun previewState() = Painted(revision, selectionStart, selectionEnd, isFocused)

    /** Runs [edit], which may change text and caret several times, and draws the preview once, at its end. */
    private inline fun <T> onePreview(edit: () -> T): T {
        previewHeld += 1
        try {
            return edit()
        } finally {
            previewHeld -= 1
            if (previewHeld == 0 && previewDue) paintPreview()
        }
    }

    private fun paintPreview() {
        if (painting) return
        if (previewHeld > 0) {
            previewDue = true
            return
        }
        previewDue = false
        val editable = text ?: return
        painting = true
        try {
            val box = paperDetailsBox(textSize)
            val textWidth = layout?.width?.toFloat()
                ?: (width - paddingLeft - paddingRight).toFloat()
            val imageColumn = (textWidth - box.border * 2f - box.padX * 2f).coerceAtLeast(0f)
            applyLivePreview(
                editable,
                selectionStart,
                selectionEnd,
                accent,
                textSize,
                isFocused,
                paperImages,
                imageColumn,
                // A box adds its line gap instead of stretching the lines, so a table needs no correction there.
                lineSpacing = if (embedded) 1f else EDITOR_LINE_SPACING_MULT,
            )
            editable.bindPreviewLinkPointer(linkPointer)
            // While a word is composed nothing is drawn, so the next report has to draw it.
            painted = if (android.view.inputmethod.BaseInputConnection.getComposingSpanStart(editable) >= 0) null else previewState()
        } finally {
            painting = false
        }
        applyGutter()
        remeasureBox()
    }

    /** Height of the text this view was last measured with. */
    private var measuredText = -1

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        measuredText = layout?.height ?: -1
    }

    /**
     * A text field that is given its height does not ask for a new measure when its text grows, and a view answers the
     * same question again from memory: the box kept the height it had before the new line, and the caret stood below it.
     */
    private fun remeasureBox() {
        if (embedded && layout != null && layout.height != measuredText) requestLayout()
    }

    /** A box on the sheet has no gutter: its text stands where the drawn box shows it. */
    private fun foldColumn() = if (embedded) 0 else dp(18)

    /** A box is as tall as its text, so nothing in it may scroll (the caret keys would push the first lines out). */
    override fun scrollTo(x: Int, y: Int) = if (embedded) super.scrollTo(0, 0) else super.scrollTo(x, y)

    /** The line of the caret in this view's own pixels; null while the text is not laid out. */
    internal fun caretRect(): android.graphics.RectF? {
        val layout = layout ?: return null
        val at = selectionEnd.coerceIn(0, layout.text.length)
        val line = layout.getLineForOffset(at)
        val x = layout.getPrimaryHorizontal(at) + totalPaddingLeft
        return android.graphics.RectF(x, (layout.getLineTop(line) + totalPaddingTop).toFloat(), x, (layout.getLineBottom(line) + totalPaddingTop).toFloat())
    }

    /** Puts the caret where a tap on the drawn box was, in this view's own pixels. */
    internal fun placeCaretAt(x: Float, y: Float) {
        if (layout == null) return
        setSelection(getOffsetForPosition(x, y).coerceIn(0, text?.length ?: 0))
    }

    private fun applyGutter() {
        val gap = dp(4)
        val numbers = if (!showLineNumbers) 0 else lineNumberColumnPx(text?.toString().orEmpty(), textSize, dp(18)) + gap
        if (embedded) return
        val next = foldColumn() + numbers
        if (next == paddingLeft) return
        setPadding(next, paddingTop, paddingRight, paddingBottom)
    }

    override fun onDraw(canvas: Canvas) {
        val layout = layout
        if (layout != null && !embedded) {
            canvas.drawEditorActiveLine(
                layout,
                text?.length ?: 0,
                selectionEnd,
                activeLinePaint,
                scrollY,
                paddingLeft,
                paddingTop,
                paddingRight,
                width,
                height,
            )
        }
        if (layout != null && paddingLeft > 0 && (showLineNumbers || foldMarkers.any { it.isNotEmpty() })) {
            val value = text?.toString().orEmpty()
            val starts = lineStartOffsets(value)
            val mark = paint
            val oldColor = mark.color
            val oldSize = mark.textSize
            val oldAlign = mark.textAlign
            mark.color = 0xFF8A8D98.toInt()
            mark.textAlign = Paint.Align.RIGHT
            mark.textSize = textSize
            for (index in foldMarkers.indices) {
                if (foldMarkers[index].isEmpty() || index >= starts.size) continue
                val visual = layout.getLineForOffset(starts[index].coerceAtMost(value.length))
                val baseline = paddingTop + layout.getLineBaseline(visual) - scrollY
                if (baseline < 0 || baseline > height + mark.textSize) continue
                canvas.drawText(foldMarkers[index], (foldColumn() - dp(2)).toFloat(), baseline.toFloat(), mark)
            }
            if (showLineNumbers) {
                val labels = editorLineNumberLabels(value)
                mark.textSize = textSize * 0.82f
                val right = (paddingLeft - dp(4)).toFloat()
                for (index in starts.indices) {
                    if (index >= labels.size) break
                    val visual = layout.getLineForOffset(starts[index].coerceAtMost(value.length))
                    val baseline = paddingTop + layout.getLineBaseline(visual) - scrollY
                    if (baseline < 0 || baseline > height + mark.textSize) continue
                    canvas.drawText(labels[index], right, baseline.toFloat(), mark)
                }
            }
            mark.color = oldColor
            mark.textSize = oldSize
            mark.textAlign = oldAlign
        }
        super.onDraw(canvas)
        spelling.draw(canvas)
        tables?.onDrawn()
    }

    /**
     * Writes a table edit made by the cell editor: only the changed range is replaced, the caret stays where it was,
     * and the step goes into the editor's own history like typing does (so undo and redo cover it).
     */
    internal fun applyTableEdit(next: String): Boolean {
        val editable = text ?: return false
        val before = editable.toString()
        if (before == next || !fits(next)) return false
        val change = ch.fasrv.fanotes.desk.minimalReplacement(before, next)
        val caretBefore = selectionEnd.coerceAtLeast(0)
        writing = true
        try {
            onePreview {
                editable.replace(change.from, change.to.coerceAtMost(editable.length), change.insert)
                paintPreview()
            }
        } finally {
            writing = false
        }
        editBefore = next
        rememberChange(before, next, caretBefore, selectionEnd.coerceAtLeast(0))
        onVisibleEdit(before, next)
        return true
    }

    internal fun undoFromTable(): Boolean = undoTyping()

    internal fun redoFromTable(): Boolean = redoTyping()

    private fun toggleFoldAt(y: Float): Boolean {
        val layout = layout ?: return false
        val visual = layout.getLineForVertical((y + scrollY - paddingTop).toInt()).coerceAtLeast(0)
        val value = text?.toString().orEmpty()
        val starts = lineStartOffsets(value)
        var logical = 1
        for (index in starts.indices) {
            val line = layout.getLineForOffset(starts[index].coerceAtMost(value.length))
            if (line <= visual) logical = index + 1 else break
        }
        onToggleFold(logical)
        return true
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}
