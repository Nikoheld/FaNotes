package ch.fasrv.fanotes

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Point
import android.graphics.PointF
import android.graphics.Rect
import android.graphics.RectF
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import ch.fasrv.fanotes.desk.PageFrame
import ch.fasrv.fanotes.desk.PdfMarkRange
import ch.fasrv.fanotes.desk.PdfTextMark
import ch.fasrv.fanotes.study.PdfTextApi
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Most PDF words read as text from an area chosen for the AI. */
private const val AREA_WORD_LIMIT = 2000

/**
 * On-page text selection and painted text marks of a PDF note (desktop: the pdf.js text layer of `PdfNoteView`,
 * "Auswahl markieren", the eraser on highlights).
 *
 * - A finger long press on text selects the word; dragging on extends it. With "Text markieren" armed, the pen drags
 *   a selection directly (a finger still pans). Handles at both ends adjust it, with pen or finger.
 * - The selection opens the system's floating text toolbar: Markieren, Unterstreichen, Markierung entfernen (when the
 *   selection lies on marks) and Kopieren. Marks are written to the note's `fanotes-pdf-marks-v1` block, the same
 *   one the desktop reads.
 * - Marks are painted under the ink, quote-anchored through the page text, so they follow zoom and rotation.
 * - The eraser takes the highlight off the words it touches, the way the desktop eraser does.
 *
 * Geometry is in PDF points of each page; [Host] maps it to the sheet.
 */
internal class PdfSelectionLayer(private val host: Host, private val pages: PdfTextPages) {
    interface Host {
        fun pdfFrames(): List<PageFrame>
        /** Sheet point (page units) to canvas pixels, before the sheet rotation. */
        fun unitToCanvas(x: Double, y: Double): PointF
        /** Only the vertical part of [unitToCanvas], without an allocation (runs per page and frame). */
        fun unitToCanvasY(y: Double): Float
        /** Screen pixels of the view to sheet page units, the sheet rotation undone. */
        fun screenToUnit(x: Float, y: Float): PointF
        /** Where the page is dark; null while it is not drawn yet. */
        fun pageTones(page: Int): ch.fasrv.fanotes.desk.PdfPageTones?
        fun selectionView(): View
        fun density(): Float
        fun accent(): Int
        fun redraw()
        /** The layer took over a finger gesture; the view drops its pan state for it. */
        fun releaseFingerGesture()
    }

    /** The exact passage the selection covers (quote, its occurrence and the text around it), in [color] (null: yellow). */
    var onMark: (page: Int, anchor: ch.fasrv.fanotes.desk.PdfSelectionAnchor, kind: String, color: String?) -> Unit = { _, _, _, _ -> }
    /** The colour "Markieren" uses: the one picked last. */
    var markColor: String = ch.fasrv.fanotes.desk.PDF_MARK_COLORS[0]
    var onColorChosen: (String) -> Unit = {}
    var onUnmark: (page: Int, pageText: String, ranges: List<IntRange>) -> Unit = { _, _, _ -> }
    var onCopy: (String) -> Unit = {}
    var onNotice: (String) -> Unit = {}

    /** "Text markieren": the pen (and a finger) select text instead of writing. */
    var armed = false
        private set

    var marks: List<PdfTextMark> = emptyList()
        set(value) {
            if (field == value) return
            field = value
            host.redraw()
        }

    private class PageGeometry(
        val key: String,
        val text: String,
        val width: Float,
        val height: Float,
        val paints: List<Pair<PdfMarkRange, List<RectF>>>,
        val words: List<Pair<IntRange, RectF>>,
    ) {
        private var looksFor: ch.fasrv.fanotes.desk.PdfPageTones? = null
        private var looks: List<List<ch.fasrv.fanotes.desk.PdfMarkLook>>? = null

        /** The look of every box of [paints], worked out once for the page as it was read. */
        fun looks(tones: ch.fasrv.fanotes.desk.PdfPageTones?): List<List<ch.fasrv.fanotes.desk.PdfMarkLook>> {
            looks?.takeIf { looksFor === tones }?.let { return it }
            val w = width.coerceAtLeast(1f).toDouble()
            val h = height.coerceAtLeast(1f).toDouble()
            return paints.map { (_, rects) -> rects.map { ch.fasrv.fanotes.desk.pdfMarkLook(tones, it.left / w, it.top / h, it.right / w, it.bottom / h) } }
                .also { looks = it; looksFor = tones }
        }
    }

    private val geometry = HashMap<Int, PageGeometry>()
    private val pending = HashSet<Int>()
    private val pageSizes = HashMap<Int, Pair<Float, Float>>()
    private var documentKey: String? = null

    private var pick: PdfTextPick? = null
    private var anchorFrom: PointF? = null
    private var anchorTo: PointF? = null
    private var dragPointer = MotionEvent.INVALID_POINTER_ID
    private var dragMode = Drag.NONE
    private var actionMode: ActionMode? = null
    private val erasedThisGesture = HashSet<Long>()

    private enum class Drag { NONE, NEW, START, END }

    private class Tint(val onLight: Paint, val onDark: Paint, val line: Paint)

    /** Paints per stored colour; no colour is the original yellow. */
    private val tints = HashMap<String, Tint>()

    private fun tintOf(color: String?): Tint = tints.getOrPut(ch.fasrv.fanotes.desk.cleanMarkColor(color).orEmpty()) {
        val base = ch.fasrv.fanotes.desk.cleanMarkColor(color)?.let(Color::parseColor)
        val fill = base ?: Color.rgb(255, 214, 90)
        val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            this.color = base?.let { Color.rgb(Color.red(it) * 7 / 10, Color.green(it) * 7 / 10, Color.blue(it) * 7 / 10) } ?: Color.parseColor("#C48A12")
        }
        Tint(markerPaint(fill, ch.fasrv.fanotes.desk.PdfMarkLook.ON_LIGHT), markerPaint(fill, ch.fasrv.fanotes.desk.PdfMarkLook.ON_DARK), line)
    }
    private val selectFill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val handlePaint = Paint(Paint.ANTI_ALIAS_FLAG)

    val available: Boolean get() = pages.api != PdfTextApi.NONE

    val hasSelection: Boolean get() = pick != null

    init {
        pages.onOpened = { host.redraw() }
    }

    /** The open PDF; [bytes] runs on the text thread. A null [path] closes it. */
    fun setDocument(path: String?, password: String, bytes: () -> ByteArray?) {
        val key = path?.let { "$it|${password.hashCode()}" }
        if (key == documentKey) return
        documentKey = key
        geometry.clear()
        pending.clear()
        pageSizes.clear()
        clearSelection()
        if (key == null) pages.close() else pages.open(key, password, bytes)
    }

    fun release() {
        clearSelection()
        pages.release()
        documentKey = null
    }

    fun arm(enabled: Boolean) {
        if (enabled && !available) {
            onNotice(if (pages.unreadable) UNREADABLE_NOTICE else NO_TEXT_NOTICE)
            armed = false
            return
        }
        armed = enabled
        if (!enabled) clearSelection()
        if (enabled) onNotice(ch.fasrv.fanotes.ink.PDF_SELECT_NOTICE_TEXT)
        host.redraw()
    }

    fun clearSelection() {
        pick = null
        anchorFrom = null
        anchorTo = null
        dragMode = Drag.NONE
        dragPointer = MotionEvent.INVALID_POINTER_ID
        heldAt = null
        actionMode?.finish()
        actionMode = null
        host.redraw()
    }

    /** The camera moved: the floating toolbar follows the selection. */
    fun cameraMoved() {
        actionMode?.invalidateContentRect()
    }

    // ---- geometry --------------------------------------------------------------------------

    private fun frame(page: Int): PageFrame? = host.pdfFrames().firstOrNull { it.page == page }

    private fun pageKey(page: Int): String = marks.filter { it.page == page }.joinToString("\u0001") { "${it.id}|${it.quote}|${it.kind}|${it.nth}|${it.color}|${it.pre}|${it.post}" }

    private fun ptToCanvas(frame: PageFrame, size: Pair<Float, Float>, x: Float, y: Float): PointF =
        host.unitToCanvas(
            frame.left + x / size.first.coerceAtLeast(1f) * frame.width,
            frame.top + y / size.second.coerceAtLeast(1f) * frame.height,
        )

    private fun canvasRect(frame: PageFrame, size: Pair<Float, Float>, rect: RectF): RectF {
        val a = ptToCanvas(frame, size, rect.left, rect.top)
        val b = ptToCanvas(frame, size, rect.right, rect.bottom)
        return RectF(min(a.x, b.x), min(a.y, b.y), max(a.x, b.x), max(a.y, b.y))
    }

    /** Page and PDF point under a screen point, or null off the PDF pages. */
    private fun pagePoint(x: Float, y: Float, clampTo: Int? = null): Pair<Int, PointF>? {
        val unit = host.screenToUnit(x, y)
        val frames = host.pdfFrames()
        val frame = if (clampTo != null) frames.firstOrNull { it.page == clampTo } else frames.firstOrNull { unit.y >= it.top && unit.y <= it.top + it.height && unit.x >= it.left && unit.x <= it.left + it.width }
        frame ?: return null
        val size = pageSizes[frame.page] ?: geometry[frame.page]?.let { it.width to it.height } ?: return frame.page to PointF(Float.NaN, Float.NaN)
        val px = (((unit.x - frame.left) / frame.width) * size.first).toFloat().coerceIn(0f, size.first)
        val py = (((unit.y - frame.top) / frame.height) * size.second).toFloat().coerceIn(0f, size.second)
        return frame.page to PointF(px, py)
    }

    private fun requestGeometry(page: Int) {
        if (page in pending || documentKey == null) return
        val key = pageKey(page)
        pending += page
        val snapshot = marks
        val requestedFor = documentKey
        var painted: List<PdfMarkRange> = emptyList()
        var wordRanges: Set<IntRange> = emptySet()
        pages.boxes(
            page,
            rangesFor = { text ->
                painted = ch.fasrv.fanotes.desk.pdfMarkRanges(text, snapshot, page)
                val words = painted.flatMap { ch.fasrv.fanotes.desk.pdfWordRanges(text, it.start, it.end) }.distinct().take(WORD_BOX_LIMIT)
                wordRanges = words.toSet()
                (painted.map { it.start until it.end } + words).distinct()
            },
            failed = { if (ch.fasrv.fanotes.desk.stillCurrent(requestedFor, documentKey)) pending -= page },
        ) { text, width, height, boxes ->
            // Geometry of a PDF that was closed meanwhile must not land in the one open now.
            if (!ch.fasrv.fanotes.desk.stillCurrent(requestedFor, documentKey)) return@boxes
            pending -= page
            pageSizes[page] = width to height
            val byRange = boxes.associateBy { it.start until it.end }
            val paints = painted.mapNotNull { range -> byRange[range.start until range.end]?.let { range to it.rects } }
            // The eraser tests word by word, like the desktop tests the highlighted spans.
            val words = boxes.filter { (it.start until it.end) in wordRanges }.flatMap { box -> box.rects.map { (box.start until box.end) to it } }
            geometry[page] = PageGeometry(key, text, width, height, paints, words)
            host.redraw()
        }
    }

    /** The printed words of [page] whose middle lies in an area of the sheet (page units), in reading order. */
    fun wordsWhere(page: Int, inside: (Double, Double) -> Boolean, done: (String) -> Unit) {
        val frame = frame(page)
        val requestedFor = documentKey
        if (frame == null || requestedFor == null || !available) return done("")
        pages.boxes(page, rangesFor = { text -> ch.fasrv.fanotes.desk.pdfWordRanges(text, 0, text.length).take(AREA_WORD_LIMIT) }, failed = { done("") }) { text, width, height, boxes ->
            if (!ch.fasrv.fanotes.desk.stillCurrent(requestedFor, documentKey)) return@boxes done("")
            val words = boxes.filter { box ->
                box.rects.any { inside(frame.left + it.centerX() / width.coerceAtLeast(1f) * frame.width, frame.top + it.centerY() / height.coerceAtLeast(1f) * frame.height) }
            }
            done(buildString {
                words.forEachIndexed { index, word ->
                    if (index > 0) append(if (text.substring(words[index - 1].end.coerceAtMost(word.start), word.start).contains('\n')) "\n" else " ")
                    append(text, word.start, word.end)
                }
            })
        }
    }

    /** Text size of a page known so far, asked for once so a later pointer can be placed. */
    private fun ensureSize(page: Int) {
        if (pageSizes.containsKey(page) || page in pending) return
        requestGeometry(page)
    }

    // ---- drawing ---------------------------------------------------------------------------

    /** Marks under the ink. [visibleTop]/[visibleBottom] are canvas pixels. */
    fun drawMarks(canvas: Canvas, visibleTop: Float, visibleBottom: Float) {
        if (documentKey == null || !available) return
        val frames = host.pdfFrames()
        // Nothing to paint and every page size known: no work per frame.
        if (marks.isEmpty() && pageSizes.size >= frames.size) return
        val withMarks = if (marks.isEmpty()) emptySet() else marks.mapTo(HashSet()) { it.page }
        for (frame in frames) {
            val top = host.unitToCanvasY(frame.top)
            val bottom = host.unitToCanvasY(frame.top + frame.height)
            if (bottom < visibleTop || top > visibleBottom) continue
            if (frame.page !in withMarks) {
                // Sizes of visible pages are read ahead, so a long press can be placed at once.
                ensureSize(frame.page)
                continue
            }
            val geo = geometry[frame.page]
            if (geo == null || geo.key != pageKey(frame.page)) requestGeometry(frame.page)
            geo ?: continue
            val size = geo.width to geo.height
            val stroke = max(1f, host.density())
            val looks = geo.looks(host.pageTones(frame.page))
            geo.paints.forEachIndexed { index, (range, rects) ->
                val tint = tintOf(range.color)
                rects.forEachIndexed { at, rect ->
                    val box = canvasRect(frame, size, rect)
                    if (range.kind == "underline") canvas.drawRect(box.left, box.bottom - stroke * 2f, box.right, box.bottom, tint.line)
                    else canvas.drawRect(box, if (looks[index][at] == ch.fasrv.fanotes.desk.PdfMarkLook.ON_DARK) tint.onDark else tint.onLight)
                }
            }
        }
    }

    /** Selection and handles above the ink. */
    fun drawSelection(canvas: Canvas) {
        val current = pick ?: return
        val frame = frame(current.page) ?: return
        val size = pageSizes[current.page] ?: return
        val accent = host.accent()
        selectFill.color = Color.argb(84, Color.red(accent), Color.green(accent), Color.blue(accent))
        current.rects.forEach { canvas.drawRect(canvasRect(frame, size, it), selectFill) }
        handlePaint.color = accent
        val (start, end) = handlePoints(current, frame, size) ?: return
        val radius = HANDLE_DP * host.density()
        for (point in listOf(start, end)) {
            canvas.drawRect(point.x - host.density(), point.y - radius * 1.6f, point.x + host.density(), point.y, handlePaint)
            canvas.drawCircle(point.x, point.y + radius * 0.9f, radius, handlePaint)
        }
    }

    /** Canvas points of the start handle (bottom-left of the first line) and the end handle (bottom-right of the last). */
    private fun handlePoints(current: PdfTextPick, frame: PageFrame, size: Pair<Float, Float>): Pair<PointF, PointF>? {
        val first = current.rects.firstOrNull() ?: return null
        val last = current.rects.lastOrNull() ?: return null
        val a = canvasRect(frame, size, first)
        val b = canvasRect(frame, size, last)
        return PointF(a.left, a.bottom) to PointF(b.right, b.bottom)
    }

    // ---- input -----------------------------------------------------------------------------

    /**
     * Pointer events, before ink and pan. True when the layer used the event; a tap off the selection clears it and
     * lets the event through.
     */
    fun onTouch(event: MotionEvent, unrotate: (Float, Float) -> PointF): Boolean {
        val action = event.actionMasked
        val index = event.actionIndex
        when (action) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                // The first contact of a new gesture: a drag whose end never came must not swallow it.
                if (action == MotionEvent.ACTION_DOWN) {
                    dragPointer = MotionEvent.INVALID_POINTER_ID
                    dragMode = Drag.NONE
                    heldAt = null
                }
                if (dragPointer != MotionEvent.INVALID_POINTER_ID) {
                    // A second finger while selecting: leave the selection as it is and let it pinch.
                    finishDrag(show = true)
                    return false
                }
                if (action == MotionEvent.ACTION_POINTER_DOWN) return false
                if (event.getToolType(index) == MotionEvent.TOOL_TYPE_ERASER) return false
                val x = event.getX(index)
                val y = event.getY(index)
                val current = pick
                if (current != null) {
                    val frame = frame(current.page)
                    val size = pageSizes[current.page]
                    val points = if (frame != null && size != null) handlePoints(current, frame, size) else null
                    if (points != null) {
                        val local = unrotate(x, y)
                        val reach = HANDLE_HIT_DP * host.density()
                        val radius = HANDLE_DP * host.density()
                        val startHit = hypot(local.x - points.first.x, local.y - (points.first.y + radius)) <= reach
                        val endHit = hypot(local.x - points.second.x, local.y - (points.second.y + radius)) <= reach
                        if (startHit || endHit) {
                            dragMode = if (endHit) Drag.END else Drag.START
                            dragPointer = event.getPointerId(index)
                            actionMode?.finish()
                            actionMode = null
                            return true
                        }
                    }
                }
                // Armed, the pen (or a mouse) drags a selection; a finger keeps panning and selects by a long press.
                if (armed && event.getToolType(index) != MotionEvent.TOOL_TYPE_FINGER) {
                    val hit = pagePoint(x, y) ?: run {
                        clearSelection()
                        return true
                    }
                    if (hit.second.x.isNaN()) {
                        ensureSize(hit.first)
                        return true
                    }
                    clearSelection()
                    anchorFrom = hit.second
                    anchorTo = hit.second
                    pickPage = hit.first
                    dragMode = Drag.NEW
                    dragPointer = event.getPointerId(index)
                    return true
                }
                if (current != null) clearSelection()
                return false
            }
            MotionEvent.ACTION_MOVE -> {
                if (dragPointer == MotionEvent.INVALID_POINTER_ID) return false
                val pointer = event.findPointerIndex(dragPointer)
                if (pointer < 0) return true
                extendTo(event.getX(pointer), event.getY(pointer))
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_CANCEL -> {
                if (dragPointer == MotionEvent.INVALID_POINTER_ID) return false
                if (action != MotionEvent.ACTION_CANCEL && event.getPointerId(index) != dragPointer) return true
                if (action != MotionEvent.ACTION_CANCEL) extendTo(event.getX(index), event.getY(index))
                finishDrag(show = action != MotionEvent.ACTION_CANCEL)
                return true
            }
        }
        return false
    }

    private var pickPage = 0

    /** Where a long press began, until the finger moves away: lifting it there keeps the whole word. */
    private var heldAt: PointF? = null

    /** A finger long press: select the word there and follow the finger. False when there is no text there. */
    fun beginLongPress(event: MotionEvent): Boolean {
        if (!available || documentKey == null) return false
        val hit = pagePoint(event.x, event.y) ?: return false
        if (hit.second.x.isNaN()) {
            ensureSize(hit.first)
            return false
        }
        val page = hit.first
        clearSelection()
        pickPage = page
        dragMode = Drag.NEW
        dragPointer = event.getPointerId(event.actionIndex)
        heldAt = PointF(event.x, event.y)
        host.releaseFingerGesture()
        pages.pickWord(page, Point(hit.second.x.toInt(), hit.second.y.toInt())) { found ->
            if (found == null) {
                // No text under the finger: the gesture ends here.
                if (pick == null) {
                    dragPointer = MotionEvent.INVALID_POINTER_ID
                    dragMode = Drag.NONE
                }
                return@pickWord
            }
            if (documentKey == null) return@pickWord
            acceptPick(found)
            val first = found.rects.first()
            val last = found.rects.last()
            anchorFrom = PointF(first.left + 0.5f, first.centerY())
            anchorTo = PointF(last.right - 0.5f, last.centerY())
            if (dragPointer == MotionEvent.INVALID_POINTER_ID) showActions()
        }
        return true
    }

    private fun extendTo(x: Float, y: Float) {
        heldAt?.let { if (hypot(x - it.x, y - it.y) <= HOLD_SLOP_DP * host.density()) return }
        heldAt = null
        val page = pick?.page ?: pickPage
        val hit = pagePoint(x, y, clampTo = page) ?: return
        if (hit.second.x.isNaN()) return
        when (dragMode) {
            Drag.NEW, Drag.END -> anchorTo = hit.second
            Drag.START -> anchorFrom = hit.second
            Drag.NONE -> return
        }
        val from = anchorFrom ?: return
        val to = anchorTo ?: return
        pages.pick(page, Point(from.x.toInt(), from.y.toInt()), Point(to.x.toInt(), to.y.toInt())) { found ->
            // Cleared or marked in the meantime: an answer that comes late must not bring the selection back.
            if (found == null || documentKey == null || anchorFrom == null) return@pick
            acceptPick(found)
            // A short stroke (one letter) is over before its text is found: the actions come with the answer.
            if (dragPointer == MotionEvent.INVALID_POINTER_ID) showActions()
        }
    }

    private fun acceptPick(found: PdfTextPick) {
        pick = found
        choosingColor = false
        host.redraw()
        actionMode?.invalidate()
        actionMode?.invalidateContentRect()
    }

    private fun finishDrag(show: Boolean) {
        dragPointer = MotionEvent.INVALID_POINTER_ID
        dragMode = Drag.NONE
        heldAt = null
        if (show && pick != null) showActions() else if (pick == null) host.redraw()
    }

    // ---- actions ---------------------------------------------------------------------------

    /** "Farbe" was tapped: the bar at the selection offers the colours instead of the actions. */
    private var choosingColor = false

    private fun showActions() {
        choosingColor = false
        if (actionMode != null) {
            actionMode?.invalidate()
            return
        }
        actionMode = host.selectionView().startActionMode(actionCallback, ActionMode.TYPE_FLOATING)
    }

    private fun touchesMarks(current: PdfTextPick): Boolean {
        val ranges = ch.fasrv.fanotes.desk.pdfMarkRanges(current.pageText, marks, current.page)
        return ch.fasrv.fanotes.desk.pdfRangeTouchesMarks(current.pageText, ranges, current.start, current.end)
    }

    private val actionCallback = object : ActionMode.Callback2() {
        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean = fill(menu)

        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
            menu.clear()
            return fill(menu)
        }

        private fun fill(menu: Menu): Boolean {
            val current = pick ?: return false
            if (choosingColor) {
                addColors(menu)
                return true
            }
            menu.add(Menu.NONE, ACTION_MARK, 0, ch.fasrv.fanotes.desk.ChromeText.ui("Markieren"))
            menu.add(Menu.NONE, ACTION_COLOR, 1, ch.fasrv.fanotes.desk.ChromeText.ui("Farbe"))
            menu.add(Menu.NONE, ACTION_UNDERLINE, 2, ch.fasrv.fanotes.desk.ChromeText.ui("Unterstreichen"))
            if (touchesMarks(current)) menu.add(Menu.NONE, ACTION_UNMARK, 3, ch.fasrv.fanotes.desk.ChromeText.ui("Markierung entfernen"))
            menu.add(Menu.NONE, ACTION_COPY, 4, ch.fasrv.fanotes.desk.ChromeText.ui("Kopieren"))
            return true
        }

        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
            val current = pick ?: return false
            if (item.itemId >= ACTION_PICK_COLOR) {
                val hex = ch.fasrv.fanotes.desk.PDF_MARK_COLORS.getOrNull(item.itemId - ACTION_PICK_COLOR) ?: return false
                markColor = hex
                onColorChosen(hex)
                markSelection(current, "highlight", hex)
                mode.finish()
                return true
            }
            when (item.itemId) {
                ACTION_MARK, ACTION_UNDERLINE -> markSelection(current, if (item.itemId == ACTION_UNDERLINE) "underline" else "highlight", markColor)
                ACTION_COLOR -> {
                    // The same bar, at the selection: the system keeps it whole on the screen at any zoom and window size.
                    choosingColor = true
                    mode.invalidate()
                    return true
                }
                ACTION_UNMARK -> {
                    // Exactly the selected characters, not the words they touch.
                    if (current.start < current.end) onUnmark(current.page, current.pageText, listOf(current.start until current.end))
                }
                ACTION_COPY -> onCopy(current.text.replace(Regex("[ \\t]*\\r?\\n[ \\t]*"), "\n").trim())
                else -> return false
            }
            mode.finish()
            return true
        }

        override fun onDestroyActionMode(mode: ActionMode) {
            if (actionMode === mode) {
                choosingColor = false
                actionMode = null
                if (dragPointer == MotionEvent.INVALID_POINTER_ID) {
                    pick = null
                    anchorFrom = null
                    anchorTo = null
                    host.redraw()
                }
            }
        }

        override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
            val current = pick
            val frame = current?.let { frame(it.page) }
            val size = current?.let { pageSizes[it.page] }
            if (current == null || frame == null || size == null) {
                outRect.set(0, 0, view.width, view.height / 3)
                return
            }
            val bounds = RectF()
            current.rects.forEachIndexed { index, rect ->
                val box = canvasRect(frame, size, rect)
                if (index == 0) bounds.set(box) else bounds.union(box)
            }
            outRect.set(bounds.left.toInt(), bounds.top.toInt(), bounds.right.toInt(), bounds.bottom.toInt())
        }
    }

    /** Marks exactly the selected characters in [color]; the selection stays what the user chose, letter for letter. */
    private fun markSelection(current: PdfTextPick, kind: String, color: String?) {
        val anchor = ch.fasrv.fanotes.desk.pdfSelectionAnchor(current.pageText, current.start, current.end) ?: return
        if (!ch.fasrv.fanotes.desk.pdfMarksHaveRoom(marks, current.page, anchor.quote, anchor.nth)) {
            // A full note refuses the new mark; no mark is ever deleted to make room.
            onNotice(ch.fasrv.fanotes.desk.ChromeText.ui(FULL_NOTICE))
            return
        }
        onMark(current.page, anchor, kind, color)
    }

    /** The desktop's five highlighter colours as dots, the one in use with a ring; the names are read aloud. */
    private fun addColors(menu: Menu) {
        ch.fasrv.fanotes.desk.PDF_MARK_COLORS.forEachIndexed { index, hex ->
            val dot = android.text.SpannableString(if (hex == markColor) "\u25C9" else "\u25CF")
            val all = android.text.Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
            dot.setSpan(android.text.style.ForegroundColorSpan(Color.parseColor(hex)), 0, 1, all)
            dot.setSpan(android.text.style.RelativeSizeSpan(1.6f), 0, 1, all)
            val item = menu.add(Menu.NONE, ACTION_PICK_COLOR + index, index, dot)
            val name = ch.fasrv.fanotes.desk.ChromeText.ui(COLOR_NAMES.getOrElse(index) { "Farbe" })
            androidx.core.view.MenuItemCompat.setContentDescription(item, name)
        }
    }

    // ---- eraser ----------------------------------------------------------------------------

    /** The eraser at canvas point ([x], [y]) with [radius] px: takes the highlight off the words it touches. */
    fun eraseAt(x: Float, y: Float, radius: Float): Boolean {
        if (marks.isEmpty() || documentKey == null) return false
        var any = false
        // Geometry being refreshed after the last erase still has the right character ranges.
        for ((page, geo) in geometry) {
            val frame = frame(page) ?: continue
            val size = geo.width to geo.height
            val hits = ArrayList<IntRange>()
            for ((range, rect) in geo.words) {
                val id = (page.toLong() shl 32) or range.first.toLong()
                if (id in erasedThisGesture) continue
                val box = canvasRect(frame, size, rect)
                val dx = max(max(box.left - x, 0f), x - box.right)
                val dy = max(max(box.top - y, 0f), y - box.bottom)
                if (hypot(dx, dy) <= radius) {
                    erasedThisGesture += id
                    hits += range
                }
            }
            if (hits.isNotEmpty()) {
                onUnmark(page, geo.text, hits)
                any = true
            }
        }
        return any
    }

    fun endErase() {
        erasedThisGesture.clear()
    }

    companion object {
        private const val ACTION_MARK = 1
        private const val ACTION_UNDERLINE = 2
        private const val ACTION_UNMARK = 3
        private const val ACTION_COPY = 4
        private const val ACTION_COLOR = 5
        private const val ACTION_PICK_COLOR = 100
        private val COLOR_NAMES = listOf("Gelb", "Orange", "Hellgrün", "Hellblau", "Pink")
        private const val HANDLE_DP = 9f
        private const val HANDLE_HIT_DP = 28f
        private const val HOLD_SLOP_DP = 12f
        private const val WORD_BOX_LIMIT = 600
        const val FULL_NOTICE = "In einer Notiz sind höchstens 300 Markierungen möglich. Entferne zuerst einige."
        const val UNREADABLE_NOTICE = "Das PDF konnte nicht gelesen werden."
        const val NO_TEXT_NOTICE = "Auf diesem Gerät fehlt die PDF-Textfunktion (Android 15 oder das Systemupdate mit der PDF-Erweiterung). Markiere mit dem Textmarker."
    }
}

/**
 * Paint of a text marker. On light paper it darkens what is below instead of covering it, so white paper takes the
 * colour and black letters stay black; on dark paper it lightens, so white letters stay white.
 */
internal fun markerPaint(color: Int, look: ch.fasrv.fanotes.desk.PdfMarkLook): Paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    val light = look == ch.fasrv.fanotes.desk.PdfMarkLook.ON_LIGHT
    // Opaque: the strength is in the colour, mixed with white (multiply) or black (screen), which change nothing.
    fun channel(value: Int) = (if (light) 255 - (255 - value) * look.alpha else value * look.alpha).roundToInt()
    this.color = Color.rgb(channel(Color.red(color)), channel(Color.green(color)), channel(Color.blue(color)))
    blendMode = if (light) android.graphics.BlendMode.MULTIPLY else android.graphics.BlendMode.SCREEN
}
