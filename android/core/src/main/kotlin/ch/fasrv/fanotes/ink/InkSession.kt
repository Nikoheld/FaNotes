package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.desk.formatTranscriptLine
import ch.fasrv.fanotes.desk.mergeRecognizedTranscript
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.recognition.recognizeSchoolScript
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.sqrt

/** Corridor filter from `inkSampleMap.ts`. A leap is not a real stroke. */
const val INK_JUMP_DY = 0.08
const val INK_JUMP_HYPOT = 0.12
const val INK_FIRST_POINT_RESTART_Y = 0.05
/**
 * How far one sample must fall into the top band to count as a leap there (desktop `INK_TOP_BAND_LEAP_DY`). A pen
 * writing up into the band moves a little per sample; a stray one lands from far below. Without this limit every
 * sample over the band's edge was dropped, and on a long note or a PDF that edge is in the middle of the writing.
 */
const val INK_TOP_BAND_LEAP_DY = 0.03

fun isInkCorridorLeap(previous: StrokePoint?, next: StrokePoint, topIsPaper: Boolean = false): Boolean {
    if (previous == null) return false
    if (!topIsPaper) {
        if (previous.y >= INK_FIRST_POINT_RESTART_Y && next.y < INK_FIRST_POINT_RESTART_Y && previous.y - next.y > INK_TOP_BAND_LEAP_DY) return true
        // Right half: a sample slammed into the band counts even when it falls less than INK_JUMP_DY.
        if (previous.x >= 0.5 && next.x >= 0.45 && next.y < INK_FIRST_POINT_RESTART_Y && previous.y >= 0.08) return true
    }
    val dy = abs(next.y - previous.y)
    return dy > INK_JUMP_DY || hypot(next.x - previous.x, next.y - previous.y) > INK_JUMP_HYPOT
}

/** [LASER] points without inking (desktop `laser` tool). */
enum class InkTool { PEN, ERASER, SELECT, LASSO, LASER }

data class NormalizedRect(val x: Double, val y: Double, val width: Double, val height: Double) {
    val right get() = x + width
    val bottom get() = y + height
}

/**
 * Editable ink page. Each gesture is one undo step, kept as what it changed: the strokes it removed and the strokes it
 * added, with their places in the list (see [InkChange]). The history is bounded by the memory those strokes take
 * ([HISTORY_BUDGET_BYTES]), not by a count of copies of the page. A page grow changes no stored point: the strokes are
 * read through it (see [InkStroke]), and a stroke an undo brings back is read through the grows since it left.
 * Coordinates stay 0–1 of [InkDocument.sourceWidth] × [InkDocument.sourceHeight].
 */
class InkSession(document: InkDocument) {
    var document: InkDocument = document
        private set
    /**
     * The stroke under the pen. Appending a sample adds to one buffer instead of copying every sample before it.
     * A list read from [livePoints] keeps growing while the stroke goes on (copy it for a snapshot); a restart,
     * snap, regrow or the end of the stroke starts a fresh buffer, so the committed stroke's list never changes.
     */
    private var liveBuffer = ArrayList<StrokePoint>()
    val livePoints: List<StrokePoint> get() = liveBuffer
    var selection: Set<Int> = emptySet()
        private set
    private val undo = ArrayDeque<InkChange>()
    private val redo = ArrayDeque<InkChange>()
    /** What the page steps hold of folded ink; null until the first [pageStep]. */
    private var folded: FoldedInk? = null
    /** Heap the strokes of [undo] and [redo] hold (an estimate that counts shared strokes in full). */
    private var historyBytes = 0L
    /**
     * The open undo step: the stroke list before it and its id. It becomes an [InkChange] once the step is over (the
     * next step, an undo or a redo), so a gesture of many frames (the eraser) is one step.
     */
    private var pendingBefore: List<InkStroke>? = null
    private var pendingEpoch = 0
    private var pendingId = 0L
    /** Every page grow of this history, in order; a stroke kept at epoch e is read through `frameLog[e until size]`. */
    private val frameLog = ArrayList<FrameOp>()
    /** Ids of [undo] / [redo] entries are the changes' own ids, so other histories (PDF marks) can interleave. */
    private var nextUndoId = 1L
    private var eraseCheckpoint = false
    private class Move(val start: GestureStart, val held: Set<Int>) {
        var step = 0L
        var left = start.page
        var interrupted = false
    }
    private var move: Move? = null
    /** Where the previous [eraseSamples] call of this gesture ended; see [eraserSweep]. */
    private var eraseCarry: EraserCarry? = null
    /** An eraser gesture is running ([beginErase]); a page read from the file waits for its end like for the end of a stroke. */
    var erasing = false
        private set
    /** What the running erase took off the page (by key, with the page it lay on), and the pieces it left, each with the key of its stroke; see [cancelErase]. */
    private val rubbedOut = LinkedHashMap<Long, RubbedOut>()
    private val rubbedPieces = HashMap<Long, Long>()
    /** The keys of all strokes the running erase has seen, in the order of the page: places in the list shift with every sample. */
    private var eraseOrder: List<Long> = emptyList()
    /** The list the latest rub left; another one on the page may hold strokes [eraseOrder] does not know yet. */
    private var eraseLeft: List<InkStroke>? = null
    private var eraseStep = 0L
    /** The page and the counters at the start of the running erase ([beginErase]). */
    private var eraseStart: GestureStart? = null
    /** Redo waits while a drag or erase may be a palm. Only cancellation on the original page can release it. */
    private var setAside: GestureStart? = null
    /** Palms whose step is gone without a trace: [changeCount] does not count them, their ids are never used again. */
    private var forgotten = 0L

    private class GestureStart(val page: InkDocument, val stamp: Long, val changes: Long)

    private class RubbedOut(val stroke: InkStroke, val page: InkDocument)

    /**
     * Box [left, top, right, bottom] in page px that the ink changed by the latest [eraseSamples] call lies in,
     * for repainting the tiles under it. Only meaningful right after a call that returned true; null before the first.
     */
    var erasedBounds: DoubleArray? = null
        private set
    /**
     * What the latest [undo] or [redo] changed: the strokes it took out and the strokes it put in, read from the
     * undo step itself, so a renderer repaints only those. Null before the first undo or redo.
     */
    var lastDelta: InkDelta? = null
        private set
    val canUndo get() = pendingBefore != null || undo.isNotEmpty()
    val canRedo get() = redo.isNotEmpty() && setAside == null
    /** A gesture is holding the redo until it ends. Until then [canRedo] is false. */
    val redoSetAside: Boolean get() = setAside != null && redo.isNotEmpty()
    /** Id of the newest undo entry (0: none). It changes with every new change, undo and redo. */
    val undoStamp: Long get() = if (pendingBefore != null) pendingId else undo.lastOrNull()?.id ?: 0L

    /** The page before the newest undo step when that step put another whole page in place (a section edit); right after a redo of it, the page left. */
    internal val pageBehind: InkDocument? get() = if (pendingBefore != null) null else undo.lastOrNull()?.swap?.document
    /** Right after an undo of such a step: the page that was left. */
    internal val pageAhead: InkDocument? get() = redo.lastOrNull()?.swap?.document

    /** Undo steps held right now (tests and diagnostics). */
    val undoDepth: Int get() = undo.size + (if (pendingBefore != null) 1 else 0)

    /** Estimated heap the undo and redo history holds, in bytes (tests and diagnostics). */
    val historyHeapBytes: Long get() { countFolded(); return historyBytes }

    /** True while the step [id] can still be undone or redone. Under a [pageStep]'s id its owner keeps what lies beside the ink. */
    fun holds(id: Long): Boolean = (pendingBefore != null && id == pendingId) ||
        undo.binarySearchBy(id) { it.id } >= 0 || redo.binarySearchBy(-id) { -it.id } >= 0

    /**
     * Count of changes pushed so far; a new change also empties the redo list. When a palm gives the redo back, the count
     * is the one before the gesture again: other histories compare it to know whether their own redo still belongs to this page.
     */
    val changeCount: Long get() = nextUndoId - 1 - forgotten
    /** Counts [replace] calls: each one starts a new history. */
    var generation: Long = 0
        private set

    /**
     * True on a PDF note: the sheet keeps its size. Its pages sit in a column centred in the sheet and 18 px below its
     * top (the desktop layout every client reads), so a grow at the top or the sides would move the pages under the
     * ink, and a grow below them would hide the column width the sheet height records.
     */
    var fixedSheet: Boolean = false
    /**
     * True when the top of the page is ordinary paper for this pen (Kanti+): only a jump counts as a stray sample
     * there, as everywhere else.
     */
    var topIsPaper: Boolean = false

    fun replace(next: InkDocument) {
        document = next
        liveBuffer = ArrayList()
        selection = emptySet()
        undo.clear()
        redo.clear()
        setAside = null
        historyBytes = 0L
        folded = null
        pendingBefore = null
        frameLog.clear()
        generation += 1
        lastDelta = null
        endErase()
        endMove()
    }

    /**
     * Puts [next] in place of the page and keeps the history (a section folded or inserted, a transcript word
     * corrected). [replace] is for loading another note. A change of the strokes or the page size is one undo step
     * that restores the whole page as it was; anything else (the transcript) is no step of its own.
     */
    fun updateDocument(next: InkDocument) {
        if (next === document) return
        if (next.strokes === document.strokes && next.sourceWidth == document.sourceWidth && next.sourceHeight == document.sourceHeight) {
            document = next
            return
        }
        closeStep()
        val swap = PageSwap(document, frameLog.toList())
        val step = InkChange(nextUndoId++, IntArray(0), emptyArray(), frameLog.size, IntArray(0), emptyArray(), frameLog.size, swap)
        swap.bytes = pageSwapBytes(swap.document, next)
        dropRedo()
        undo.addLast(step)
        historyBytes += step.bytes
        trimHistory()
        val before = document.strokes
        document = next
        lastDelta = deltaAt(before, next.strokes, IntArray(before.size) { it }, IntArray(next.strokes.size) { it })
        selection = emptySet()
        eraseCarry = null
        // A running erase goes on as a step of its own.
        eraseCheckpoint = false
    }

    /**
     * [next] in place of the page as exactly one undo step, also when no ink moved (a title, a header, text boxes alone).
     * Undo and redo give the ink, the sheet and what this step changed of [InkDocument.extras] back as they were on that side.
     * What was no part of the step stays as it is then: other extras (the transcript), the paper style, and paper the sheet
     * gained since, as after an undone stroke. [InkDocument.updatedAt] never goes back.
     *
     * Returns the id of the step: [undoStamp] is it right before its undo and right after its redo. Under it the owner keeps
     * what lies beside the ink (text boxes).
     *
     * A stroke under the pen goes on at its place on the paper. An eraser gesture goes on as a step of its own; what it took
     * before ink moved is a finished step then, which [cancelErase] no longer puts back on the changed page (undo does), so
     * the owner takes a palm's rubbing back first.
     */
    fun pageStep(next: InkDocument): Long {
        closeStep()
        // Section edits write every folded body anew. What is the same as before is the same JSON again, so a step holds only
        // the bodies it changed; also what the page got a copy of since the last step (it grew, a transcript came).
        val last = lastPage()
        shareFolded()
        val before = document
        val next = next.copy(extras = sharedExtras(before.extras, next.extras).let { if (last == null) it else sharedExtras(last, it) })
        val same = before.strokes === next.strokes
        val keys = (before.extras.fields.keys + next.extras.fields.keys).filterTo(HashSet()) { key ->
            !sameJson(before.extras.fields[key], next.extras.fields[key])
        }
        val swap = PageSwap(before, frameLog.toList(), keys).also { it.epoch = frameLog.size }
        // The very same list holds no stroke more.
        swap.bytes = if (same) 64L else pageSwapBytes(before, next)
        val step = InkChange(nextUndoId++, IntArray(0), emptyArray(), frameLog.size, IntArray(0), emptyArray(), frameLog.size, swap)
        dropRedo()
        undo.addLast(step)
        historyBytes += step.bytes
        document = next.copy(updatedAt = maxOf(before.updatedAt, next.updatedAt))
        folded = (folded ?: FoldedInk()).also { it.stale = true }
        trimHistory()
        pageTurned(before)
        return step.id
    }

    /** Undo or redo of a [pageStep]. */
    private fun turnPage(swap: PageSwap, keys: Set<String>) {
        val before = document
        var other = swap.document
        val otherLog = ArrayList(swap.frameLog)
        for (at in swap.epoch until frameLog.size) {
            val grow = frameLog[at]
            val width = other.sourceWidth
            val height = other.sourceHeight
            other = growInkPage(other, width + grow.nextWidth - grow.prevWidth, height + grow.nextHeight - grow.prevHeight, grow.padX, grow.padY)
            otherLog += FrameOp(width, other.sourceWidth, grow.padX, height, other.sourceHeight, grow.padY)
        }
        if (other !== swap.document) other = other.copy(extras = sharedExtras(before.extras, other.extras))
        swap.document = before
        folded?.stale = true
        swap.frameLog = frameLog.toList()
        frameLog.clear()
        frameLog.addAll(otherLog)
        swap.epoch = frameLog.size
        val extras = JsonValue.Obj(LinkedHashMap(before.extras.fields))
        for (key in keys) other.extras.fields[key].let { if (it == null) extras.fields.remove(key) else extras.fields[key] = it }
        document = before.copy(
            sourceWidth = other.sourceWidth, sourceHeight = other.sourceHeight, originX = other.originX, originY = other.originY,
            strokes = other.strokes, opaqueStrokes = other.opaqueStrokes, extras = extras, updatedAt = maxOf(before.updatedAt, other.updatedAt),
        )
        pageTurned(before)
    }

    /** What a [pageStep], its undo or its redo means for the gestures and the renderer; [before] was the page until now. */
    private fun pageTurned(before: InkDocument) {
        val moved = before.strokes !== document.strokes
        val delta = { after: List<InkStroke> ->
            if (moved) deltaAt(before.strokes, after, IntArray(before.strokes.size) { it }, IntArray(after.size) { it }) else deltaAt(after, after, IntArray(0), IntArray(0))
        }
        lastDelta = delta(document.strokes)
        selection = emptySet()
        // Goes on as a step of its own.
        eraseCarry = null
        eraseCheckpoint = false
        if (moved) { val running = erasing; endErase(); erasing = running }
        if (liveBuffer.isEmpty() || sameSheet(before, document)) return
        // The pen is still down: its stroke keeps its place on the paper, which grows where the page has become too small.
        val live = liveBuffer
        val left = live.map { it.x * before.sourceWidth - before.originX }
        val top = live.map { it.y * before.sourceHeight - before.originY }
        if (!fixedSheet) for (i in live.indices) {
            val from = document
            val grown = growDocument(from, left[i] + from.originX, top[i] + from.originY)
            if (grown.document === from) continue
            frameLog += FrameOp(from.sourceWidth, grown.document.sourceWidth, grown.padX, from.sourceHeight, grown.document.sourceHeight, grown.padY)
            document = grown.document
        }
        lastDelta = delta(document.strokes)
        liveBuffer = live.indices.mapTo(ArrayList(live.size + 64)) { i ->
            live[i].copy(x = (left[i] + document.originX) / document.sourceWidth, y = (top[i] + document.originY) / document.sourceHeight)
        }
    }

    private fun sameJson(a: JsonValue?, b: JsonValue?): Boolean = when {
        a === b -> true
        a is JsonValue.Obj && b is JsonValue.Obj -> a.fields.size == b.fields.size && a.fields.all { (key, value) -> key in b.fields && sameJson(value, b.fields[key]) }
        a is JsonValue.Arr && b is JsonValue.Arr -> a.items.size == b.items.size && a.items.indices.all { sameJson(a.items[it], b.items[it]) }
        else -> a == b
    }

    /** The same page but for its edit time: the same strokes, by id and content, in the same order, and nothing else changed. */
    private fun samePage(a: InkDocument, b: InkDocument) = a.strokes.size == b.strokes.size &&
        a.strokes.indices.all { val one = a.strokes[it]; val other = b.strokes[it]; one === other || (one.key == other.key && one == other) } &&
        sameSheet(a, b) && a.title == b.title && a.paperStyle == b.paperStyle && a.opaqueStrokes == b.opaqueStrokes && sameJson(a.extras, b.extras)

    private fun sameSheet(a: InkDocument, b: InkDocument) =
        a.sourceWidth == b.sourceWidth && a.sourceHeight == b.sourceHeight && a.originX == b.originX && a.originY == b.originY

    /** Undo or redo of a step with a whole page: the page and its grow log trade places with the ones in the step. */
    private fun swapPage(swap: PageSwap) {
        swap.keys?.let { turnPage(swap, it); return }
        val before = document.strokes
        val other = swap.document
        val otherLog = swap.frameLog
        swap.document = document
        swap.frameLog = frameLog.toList()
        document = other
        frameLog.clear()
        frameLog.addAll(otherLog)
        lastDelta = deltaAt(before, other.strokes, IntArray(before.size) { it }, IntArray(other.strokes.size) { it })
        selection = emptySet()
        eraseCarry = null
    }

    /** A selection drag starts: all its frames ([moveSelection]) become one undo step. */
    fun beginMove() {
        dropSetAsideRedo()
        move = Move(GestureStart(document, undoStamp, changeCount), selection)
    }

    fun endMove() {
        if (move?.start === setAside) dropSetAsideRedo()
        move = null
    }

    /** A stale frame, especially a turn computed from the original page, must never overwrite a newer edit. */
    private fun applyMove(next: List<InkStroke>, now: String): Boolean {
        val drag = move
        if (drag == null) pushUndo() else {
            if (document !== drag.left || selection != drag.held) return false
            if (drag.step == 0L) {
                // Even with no ink redo, a picture redo may be waiting on changeCount.
                pushGesture(drag.start.takeUnless { drag.interrupted })
                drag.step = undoStamp
            }
        }
        document = document.copy(strokes = next, updatedAt = now)
        drag?.left = document
        return true
    }

    /** A palm lets go. Restore only strokes still carrying the keys produced by this drag. */
    fun cancelMove(now: String): Boolean {
        val drag = move ?: return false
        move = null
        if (drag.step == 0L) return false
        // Discard an open drag directly. Charging it against the history budget could evict real undo steps.
        if (pendingBefore != null && pendingId == drag.step && document.strokes === drag.left.strokes) {
            if (document !== drag.left) dropSetAsideRedo()
            document = document.copy(strokes = drag.start.page.strokes)
            pendingBefore = null
            restoreRedo(drag.start)
            return true
        }
        val held = selection
        if (takeBackPalm(drag.step, drag.start)) {
            selection = held
            return true
        }
        // Another step came in between. Keep it, including strokes changed or deleted since the drag.
        val page = drag.start.page
        val grow = FrameOp(page.sourceWidth, document.sourceWidth, document.originX - page.originX,
            page.sourceHeight, document.sourceHeight, document.originY - page.originY)
        val originals = drag.held.filter { it in page.strokes.indices }.associate { drag.left.strokes[it].key to page.strokes[it] }
        if (document.strokes.none { it.key in originals }) return false
        val restored = document.strokes.map { originals[it.key]?.reframed(listOf(grow)) ?: it }
        updateDocument(document.copy(strokes = restored, updatedAt = now))
        return true
    }

    /** A drag of the rotate handle starts: all its frames turn the original strokes. */
    fun beginRotate() = beginMove()

    /** Sheet height in sheet-width units: a turn converts y with it, so the ink turns as it looks on paper. */
    private fun sheetAspect() = document.sourceHeight / document.sourceWidth.coerceAtLeast(1.0)

    /** The middle of the selection box (stamps with their drawn size), the pivot of a turn, or null without a selection. */
    fun selectionCenter(): Pair<Double, Double>? =
        SelectionRotate.center(document.strokes, selection, document.sourceWidth, document.sourceHeight)

    /** The angle of (x, y) about [center] (degrees, clockwise), measured on paper. */
    fun selectionAngleAt(x: Double, y: Double, center: Pair<Double, Double>): Double =
        SelectionRotate.angleAt(x, y, center.first, center.second, sheetAspect())

    /**
     * Turns the selection, as the rotate drag found it, by [degrees] about [center]. One undo step per drag.
     * False when the turned selection would not fit the sheet (the last turn that fitted stays).
     */
    fun rotateSelectionTo(degrees: Double, center: Pair<Double, Double>, now: String): Boolean {
        val base = move?.start?.page?.strokes ?: return false
        if (selection.isEmpty()) return false
        val next = SelectionRotate.rotate(base, selection, center.first, center.second, degrees, sheetAspect()) ?: return false
        return applyMove(next, now)
    }

    /** Turns the selection by [degrees] (90: clockwise) about its middle as one undo step. False when it cannot fit. */
    fun rotateSelection(degrees: Double, now: String): Boolean {
        val center = selectionCenter() ?: return false
        val next = SelectionRotate.rotate(document.strokes, selection, center.first, center.second, degrees, sheetAspect()) ?: return false
        pushUndo()
        document = document.copy(strokes = next, updatedAt = now)
        return true
    }

    fun beginStroke() {
        liveBuffer = ArrayList()
    }

    /** Replaces the stroke still under the pen, used when a figure snaps clean. */
    fun replaceLive(points: List<StrokePoint>) {
        liveBuffer = ArrayList(points)
    }

    /**
     * Adds a sample in the current 0–1 space. Returns false when the sample
     * is a corridor leap and was dropped. [onSheet]: see [growDocument]; asked only when the page would grow.
     */
    fun addSample(point: StrokePoint, onSheet: ((Double, Double) -> Boolean)? = null): Boolean {
        val prevWidth = document.sourceWidth
        val prevHeight = document.sourceHeight
        val pageX = point.x * prevWidth
        val pageY = point.y * prevHeight
        val grown = if (fixedSheet) GrownInk(document, 0.0, 0.0) else growDocument(document, pageX, pageY, onSheet)
        if (grown.document !== document) {
            frameLog += FrameOp(prevWidth, grown.document.sourceWidth, grown.padX, prevHeight, grown.document.sourceHeight, grown.padY)
            liveBuffer = liveBuffer.mapTo(ArrayList(liveBuffer.size + 64)) { sample ->
                sample.copy(
                    x = keepMarkOnPage(sample.x, prevWidth, grown.document.sourceWidth, grown.padX),
                    y = keepMarkOnPage(sample.y, prevHeight, grown.document.sourceHeight, grown.padY),
                )
            }
            document = grown.document
        }
        val mapped = point.copy(
            x = keepMarkOnPage(point.x, prevWidth, document.sourceWidth, grown.padX),
            y = keepMarkOnPage(point.y, prevHeight, document.sourceHeight, grown.padY),
            pressure = point.pressure.coerceIn(0.0, 1.0),
        )
        val action = classify(livePoints, mapped)
        when (action) {
            "start", "append" -> liveBuffer.add(mapped)
            "restart" -> liveBuffer = arrayListOf(mapped)
            else -> return false
        }
        return true
    }

    /**
     * Places synthesized handwriting in one undo step. Existing ink stays on
     * the same page pixels when the sheet has to grow.
     */
    fun insertSynthesized(result: HandwritingSynthesisResult, now: String): Boolean {
        if (result.strokes.isEmpty()) return false
        val prevWidth = document.sourceWidth
        val prevHeight = document.sourceHeight
        // A fixed sheet (PDF note) keeps its size; text that does not fit is clamped to it.
        val extended = if (fixedSheet) document else extendPage(document, result.pageWidth, result.pageHeight)
        if (extended !== document) frameLog += FrameOp(prevWidth, extended.sourceWidth, 0.0, prevHeight, extended.sourceHeight, 0.0)
        document = extended
        val scaleX = if (extended.sourceWidth > 0.0) result.pageWidth / extended.sourceWidth else 1.0
        val scaleY = if (extended.sourceHeight > 0.0) result.pageHeight / extended.sourceHeight else 1.0
        val placed = result.strokes.map { stroke ->
            stroke.copy(points = stroke.points.map { point ->
                point.copy(
                    x = (point.x * scaleX).coerceIn(0.0, 1.0),
                    y = (point.y * scaleY).coerceIn(0.0, 1.0),
                )
            })
        }
        val anchorY = placed.flatMap { it.points }.minOfOrNull { it.y } ?: 0.0
        val extras = extended.extras.deepCopy() as JsonValue.Obj
        val previous = extras.string("searchTranscript").orEmpty().trim()
        val line = formatTranscriptLine(anchorY, result.normalizedText)
        val transcript = listOf(previous, line).filter { it.isNotEmpty() }.joinToString("\n")
        extras.put("searchTranscript", jsonString(transcript))
        pushUndo()
        document = extended.copy(strokes = extended.strokes + placed, extras = extras, updatedAt = now)
        return true
    }

    /** A constructed shape (compass circle, arc) bypasses the pointer corridor filter. */
    fun commitShape(points: List<StrokePoint>, style: StrokeStyle, now: String): InkStroke? {
        if (points.size < 2) return null
        val width0 = document.sourceWidth
        val height0 = document.sourceHeight
        val originX0 = document.originX
        val originY0 = document.originY
        var doc = document
        for (point in points) {
            val normX = keepMarkOnPage(point.x, width0, doc.sourceWidth, doc.originX - originX0)
            val normY = keepMarkOnPage(point.y, height0, doc.sourceHeight, doc.originY - originY0)
            if (!fixedSheet) {
                val grown = growDocument(doc, normX * doc.sourceWidth, normY * doc.sourceHeight)
                if (grown.document !== doc) {
                    frameLog += FrameOp(doc.sourceWidth, grown.document.sourceWidth, grown.padX, doc.sourceHeight, grown.document.sourceHeight, grown.padY)
                    doc = grown.document
                }
            }
        }
        val mapped = points.map { point ->
            point.copy(
                x = keepMarkOnPage(point.x, width0, doc.sourceWidth, doc.originX - originX0),
                y = keepMarkOnPage(point.y, height0, doc.sourceHeight, doc.originY - originY0),
                pressure = point.pressure.coerceIn(0.0, 1.0),
            )
        }
        val stroke = InkStroke(
            points = mapped,
            baseWidth = style.baseWidth,
            pressureEnabled = style.pressureEnabled,
            color = style.color,
            purpose = style.purpose,
            brush = style.brush,
            opacity = style.opacity ?: brushOpacity(style.brush) ?: 1.0,
            colorEffect = style.colorEffect,
        )
        document = doc
        pushUndo()
        document = doc.copy(strokes = doc.strokes + stroke, updatedAt = now)
        return stroke
    }

    fun placeSymbol(
        x: Double,
        y: Double,
        style: StrokeStyle,
        symbolId: String,
        now: String,
        size: Double = ART_SYMBOL_SIZE,
        rotation: Double = 0.0,
        opacity: Double = 1.0,
    ): InkStroke? {
        if (artSymbol(symbolId) == null) return null
        val stroke = InkStroke(
            points = listOf(StrokePoint(x, y, 0.0, 0.5, 0.0, 0.0, "pen")),
            baseWidth = snapArtSymbolSize(size),
            pressureEnabled = false,
            color = style.color,
            purpose = "art",
            brush = "fineliner",
            opacity = snapArtSymbolOpacity(opacity),
            colorEffect = style.colorEffect,
            symbolId = symbolId,
            symbolRotation = snapArtSymbolRotation(rotation),
        )
        pushUndo()
        document = document.copy(strokes = document.strokes + stroke, updatedAt = now)
        return stroke
    }

    /** Adds a finished stamp (math figure, function graph) as one undo step. */
    fun placeStamp(stroke: InkStroke, now: String): InkStroke {
        pushUndo()
        document = document.copy(strokes = document.strokes + stroke, updatedAt = now)
        return stroke
    }

    /**
     * Adds a fill (see [FILL_BRUSH]) as one undo step: earlier fills of the same area are replaced, the new one sits
     * behind the other fills and under all ink. [points] are 0-1 page coordinates (the joined outline).
     */
    fun commitFill(points: List<StrokePoint>, style: StrokeStyle, now: String): InkStroke? {
        if (points.size < 3) return null
        val stroke = InkStroke(
            points = points.map { it.copy(pressure = 0.5, t = 0.0, tiltX = 0.0, tiltY = 0.0, pointerType = "pen") },
            baseWidth = 1.0,
            pressureEnabled = false,
            color = style.color,
            purpose = "art",
            brush = FILL_BRUSH,
            opacity = style.opacity ?: 1.0,
            colorEffect = style.colorEffect,
        )
        pushUndo()
        selection = emptySet()
        document = document.copy(strokes = withFill(document.strokes, stroke), updatedAt = now)
        return stroke
    }

    /** Adds several strokes (the midpoint "x" mark) as one undo step. */
    fun placeStrokes(strokes: List<InkStroke>, now: String): Boolean {
        if (strokes.isEmpty()) return false
        pushUndo()
        document = document.copy(strokes = document.strokes + strokes, updatedAt = now)
        return true
    }

    fun endStroke(style: StrokeStyle, now: String): InkStroke? {
        val points = liveBuffer
        liveBuffer = ArrayList()
        if (points.isEmpty()) return null
        points.trimToSize()
        val stroke = InkStroke(
            points = points,
            baseWidth = style.baseWidth,
            pressureEnabled = style.pressureEnabled,
            color = style.color,
            purpose = style.purpose,
            brush = style.brush,
            opacity = style.opacity ?: brushOpacity(style.brush) ?: 1.0,
            colorEffect = style.colorEffect,
        )
        pushUndo()
        document = document.copy(strokes = document.strokes + stroke, updatedAt = now)
        appendRecognizedTranscript(document.strokes, recognizeSchoolScript(document.strokes))
        return stroke
    }

    /** Commits one handwriting gesture. Readable school-script words join the search transcript. */
    fun commitHandwriting(strokes: List<InkStroke>, now: String): String {
        if (strokes.isEmpty()) return ""
        val recognized = recognizeSchoolScript(strokes)
        pushUndo()
        document = document.copy(strokes = document.strokes + strokes, updatedAt = now)
        appendRecognizedTranscript(strokes, recognized)
        return recognized
    }

    fun cancelStroke() {
        liveBuffer = ArrayList()
    }

    /** Marks an eraser gesture so every sample shares one undo step. */
    fun beginErase() {
        endErase()
        erasing = true
        eraseStart = GestureStart(document, undoStamp, changeCount)
    }

    /** The erase is over and meant: a redo it set aside is gone, as after every change. */
    fun endErase() {
        dropSetAsideRedo()
        forgetErase()
    }

    private fun forgetErase() {
        erasing = false
        eraseStart = null
        eraseCheckpoint = false
        eraseCarry = null
        rubbedOut.clear()
        rubbedPieces.clear()
        eraseOrder = emptyList()
        eraseLeft = null
        eraseStep = 0L
    }

    /**
     * Ends an eraser gesture that was none (a palm): what it took comes back, and nothing else changes. Its own undo step is taken
     * back while it is the latest one. When something else changed the page meanwhile, only the strokes it took are put back, as a
     * step of their own. False when nothing had to come back: then undo would take back somebody's last work.
     * On exactly the page the erase began on, with nothing else done since, the redo of before is there again.
     */
    fun cancelErase(now: String): Boolean {
        if (rubbedOut.isNotEmpty() && document.strokes !== eraseLeft) learnEraseOrder(document.strokes)
        val lost = HashMap(rubbedOut)
        val pieces = rubbedPieces.keys.toSet()
        val order = eraseOrder
        val step = eraseStep
        val start = eraseStart
        forgetErase()
        if (lost.isEmpty()) return false
        if (takeBackPalm(step, start)) return true
        val page = document
        val left = page.strokes.filter { it.key !in pieces }
        val there = left.mapTo(HashSet()) { it.key }
        // Each goes right behind the nearest stroke before it that is still on the page; the others keep their places.
        val back = HashMap<Long?, MutableList<InkStroke>>()
        var before: Long? = null
        for (key in order) {
            if (key in there) { before = key; continue }
            val one = lost[key] ?: continue
            val then = one.page
            val grow = FrameOp(then.sourceWidth, page.sourceWidth, page.originX - then.originX, then.sourceHeight, page.sourceHeight, page.originY - then.originY)
            back.getOrPut(before) { ArrayList() } += one.stroke.reframed(listOf(grow))
        }
        // Undone by hand meanwhile: all of it is there.
        if (back.isEmpty() && left.size == page.strokes.size) return false
        updateDocument(page.copy(strokes = putBehind(left, back) { it.key }, updatedAt = now))
        return true
    }

    /** Takes the strokes of [strokes] the running erase has not seen into its order: behind the one before it there and what was rubbed out after that one. */
    private fun learnEraseOrder(strokes: List<InkStroke>) {
        val there = strokes.mapTo(HashSet()) { rubbedPieces[it.key] ?: it.key }
        // For each stroke still there (null: the front of the page) the last of those rubbed out right after it.
        val last = HashMap<Long?, Long?>()
        var at: Long? = null
        for (key in eraseOrder) { if (key in there) at = key; last[at] = key }
        val known = eraseOrder.toHashSet()
        val news = HashMap<Long?, MutableList<Long>>()
        var before: Long? = null
        for (stroke in strokes) {
            val key = rubbedPieces[stroke.key] ?: stroke.key
            if (key in known) before = key else news.getOrPut(last[before]) { ArrayList() } += key
        }
        if (news.isNotEmpty()) eraseOrder = putBehind(eraseOrder, news) { it }
    }

    /** [list] with the groups of [more] behind the item of their key; the group of null comes first. */
    private fun <T> putBehind(list: List<T>, more: Map<Long?, List<T>>, keyOf: (T) -> Long): List<T> {
        val all = ArrayList<T>(list.size + more.values.sumOf { it.size })
        more[null]?.let(all::addAll)
        for (item in list) { all += item; more[keyOf(item)]?.let(all::addAll) }
        return all
    }

    /** Object eraser: drops or splits strokes the nib passes through. */
    /** Drops the strokes a scribble covered. One undo step restores them. */
    fun dropStrokes(indexes: Set<Int>, now: String): Boolean {
        if (indexes.isEmpty() || indexes.none { it in document.strokes.indices }) return false
        pushUndo()
        document = document.copy(
            strokes = document.strokes.filterIndexed { index, _ -> index !in indexes },
            updatedAt = now,
        )
        selection = emptySet()
        return true
    }

    fun erase(samples: List<StrokePoint>, radiusPagePx: Double, now: String): Boolean {
        beginErase()
        val changed = eraseSamples(samples, radiusPagePx, now)
        endErase()
        return changed
    }

    /**
     * One frame of an eraser gesture. The nib is swept from where the previous call of the gesture ended
     * through [samples], so the stretch between two frames is erased too. Strokes whose box cannot reach the
     * swept box are skipped without being walked; [splitStroke] decides where the others are cut.
     */
    fun eraseSamples(samples: List<StrokePoint>, radiusPagePx: Double, now: String): Boolean {
        if (samples.isEmpty() || radiusPagePx <= 0) return false
        val width = document.sourceWidth
        val height = document.sourceHeight
        val path = eraserSweep(eraseCarry, samples, width, height)
        eraseCarry = eraserCarryOf(samples, width, height) ?: eraseCarry
        val sweep = sweepBounds(path, width, height) ?: return false
        val strokes = document.strokes
        // The new list is only built once a stroke is actually cut; a frame that touches nothing allocates nothing.
        var next: MutableList<InkStroke>? = null
        var widest = 0.0
        // Every stroke taken out or cut, in full: a symbol or figure goes whole while ink of it lies far past the
        // nib, and a cut piece is drawn anew from its own first samples (marker width, grain), not only near the cut.
        var changedBox: DoubleArray? = null
        for (index in strokes.indices) {
            val stroke = strokes[index]
            val pieces = if (stroke.isFill()) {
                // A fill is erased whole when a sample is inside it and touches no ink (never cut into pieces).
                if (fillErasedBy(stroke, strokes, path, radiusPagePx, width, height)) emptyList() else null
            } else if (strokeMayBeTouched(stroke, sweep, radiusPagePx, width, height)) {
                splitStroke(stroke, path, radiusPagePx, width, height)
            } else {
                null
            }
            if (pieces == null) {
                next?.add(stroke)
                continue
            }
            if (next == null) {
                next = ArrayList<InkStroke>(strokes.size + pieces.size).also { it.addAll(strokes.subList(0, index)) }
                if (strokes !== eraseLeft) learnEraseOrder(strokes)
            }
            // A piece this erase had left is no stroke of the page before it.
            val whole = rubbedPieces.remove(stroke.key) ?: stroke.key.also { rubbedOut.putIfAbsent(it, RubbedOut(stroke, document)) }
            for (piece in pieces) rubbedPieces[piece.key] = whole
            widest = max(widest, maxRibbonHalfWidth(stroke))
            val mine = strokePaintBounds(stroke, width, height)
            if (mine != null) {
                val old = changedBox
                changedBox = if (old == null) mine else doubleArrayOf(min(old[0], mine[0]), min(old[1], mine[1]), max(old[2], mine[2]), max(old[3], mine[3]))
            }
            next.addAll(pieces)
        }
        if (next == null) return false
        if (!eraseCheckpoint) {
            // The first it takes: until the erase ends nobody knows whether it was a palm.
            pushGesture(eraseStart?.takeIf { eraseStep == 0L && redo.isNotEmpty() })
            eraseCheckpoint = true
            if (eraseStep == 0L) eraseStep = undoStamp
        }
        selection = emptySet()
        document = document.copy(strokes = next, updatedAt = now)
        eraseLeft = document.strokes
        val erased = erasedBox(sweep, radiusPagePx, widest)
        val changed = changedBox
        erasedBounds = if (changed == null) erased else doubleArrayOf(min(erased[0], changed[0]), min(erased[1], changed[1]), max(erased[2], changed[2]), max(erased[3], changed[3]))
        return true
    }

    fun selectRect(rect: NormalizedRect) {
        if (rect.width <= 0 || rect.height <= 0) {
            selection = emptySet()
            return
        }
        selection = document.strokes.mapIndexedNotNull { index, stroke ->
            if (strokeHitsRect(stroke, rect)) index else null
        }.toSet()
    }

    fun selectIndices(indices: Set<Int>) {
        selection = indices
    }

    /**
     * Selects those of [captured] that are still on the page. Indexes taken earlier shift when a stroke before them goes
     * (eraser, undo, deleting another selection), so a panel that stays open while the writer keeps working holds strokes.
     */
    fun selectStrokes(captured: Collection<InkStroke>) {
        selection = strokeIndexesOf(document.strokes, captured)
    }

    /** Delete, nudge, copy, or recolor the current selection as one undo step. */
    fun commitLasso(action: String, now: String, color: String): Boolean {
        if (selection.isEmpty() || action !in setOf("delete", "move", "copy", "recolor")) return false
        pushUndo()
        document = document.copy(
            strokes = applyLasso(document.strokes, selection, action, color = color),
            updatedAt = now,
        )
        if (action == "delete" || action == "copy") selection = emptySet()
        return true
    }

    fun selectAt(x: Double, y: Double, slop: Double) {
        val hit = document.strokes.indexOfLast { stroke ->
            val box = stroke.bounds()
            // Only strokes whose box comes within the slop are walked.
            (box[0].isNaN() || (box[0] - slop <= x && box[2] + slop >= x && box[1] - slop <= y && box[3] + slop >= y)) &&
                (0 until stroke.pointCount).any { index -> hypot(stroke.x(index) - x, stroke.y(index) - y) <= slop }
        }
        selection = if (hit >= 0) setOf(hit) else emptySet()
    }

    fun moveSelection(wantedDx: Double, wantedDy: Double, now: String) {
        if (selection.isEmpty() || (wantedDx == 0.0 && wantedDy == 0.0)) return
        // The selection stays on the page: past the edge its strokes are no longer drawn or reachable (A-65).
        var minX = Double.POSITIVE_INFINITY
        var maxX = Double.NEGATIVE_INFINITY
        var minY = Double.POSITIVE_INFINITY
        var maxY = Double.NEGATIVE_INFINITY
        document.strokes.forEachIndexed { index, stroke ->
            if (index !in selection) return@forEachIndexed
            for (point in stroke.points) {
                if (point.x < minX) minX = point.x
                if (point.x > maxX) maxX = point.x
                if (point.y < minY) minY = point.y
                if (point.y > maxY) maxY = point.y
            }
        }
        if (minX > maxX) return
        val dx = wantedDx.coerceIn(-maxOf(minX, 0.0), maxOf(1.0 - maxX, 0.0))
        val dy = wantedDy.coerceIn(-maxOf(minY, 0.0), maxOf(1.0 - maxY, 0.0))
        if (dx == 0.0 && dy == 0.0) return
        applyMove(document.strokes.mapIndexed { index, stroke ->
            if (index !in selection) stroke
            else stroke.copy(points = stroke.points.map { it.copy(x = it.x + dx, y = it.y + dy) })
        }, now)
    }

    fun duplicateSelection(now: String) {
        if (selection.isEmpty()) return
        pushUndo()
        val chosen = document.strokes.filterIndexed { index, _ -> index in selection }
        val points = chosen.flatMap { it.points }
        // One offset for the whole selection (clamped as a whole, so no shape is squashed against the edge); a selection
        // with no room to the right or below is copied to the left or above instead.
        val dx = duplicateOffset(points.maxOfOrNull { it.x }, points.minOfOrNull { it.x })
        val dy = duplicateOffset(points.maxOfOrNull { it.y }, points.minOfOrNull { it.y })
        val copies = chosen.map { stroke ->
            stroke.copy(points = stroke.points.map { it.copy(x = it.x + dx, y = it.y + dy) })
        }
        val first = document.strokes.size
        document = document.copy(strokes = document.strokes + copies, updatedAt = now)
        selection = copies.indices.map { first + it }.toSet()
    }

    private fun duplicateOffset(max: Double?, min: Double?): Double {
        if (max == null || min == null) return 0.0
        return when {
            max + DUPLICATE_STEP <= DUPLICATE_LIMIT -> DUPLICATE_STEP
            min - DUPLICATE_STEP >= 1.0 - DUPLICATE_LIMIT -> -DUPLICATE_STEP
            else -> (DUPLICATE_LIMIT - max).coerceAtLeast(-DUPLICATE_STEP).coerceAtMost(DUPLICATE_STEP)
        }
    }

    fun clearInk(now: String) {
        if (document.strokes.isEmpty()) return
        pushUndo()
        document = document.copy(strokes = emptyList(), updatedAt = now)
        selection = emptySet()
    }

    fun deleteSelection(now: String) {
        if (selection.isEmpty()) return
        pushUndo()
        document = document.copy(
            strokes = document.strokes.filterIndexed { index, _ -> index !in selection },
            updatedAt = now,
        )
        selection = emptySet()
    }

    fun clearSelection() {
        selection = emptySet()
    }

    fun setPaperStyle(style: String, now: String) {
        document = document.copy(paperStyle = style, updatedAt = now)
    }

    fun undo(): Boolean {
        dropSetAsideRedo()
        return takeBack()
    }

    private fun takeBack(): Boolean {
        closeStep()
        val change = undo.removeLastOrNull() ?: return false
        change.swap?.let { swap ->
            swapPage(swap)
            redo.addLast(change)
            return true
        }
        // The page as it was before the step: its added strokes out, its removed strokes back at their places.
        val before = document.strokes
        val strokes = rebuild(before, change.addedAt, change.removedAt, change.removed, change.removedEpoch) ?: return dropHistory()
        document = document.copy(strokes = strokes)
        lastDelta = deltaAt(before, strokes, change.addedAt, change.removedAt)
        redo.addLast(change)
        selection = emptySet()
        eraseCarry = null
        return true
    }

    fun redo(): Boolean {
        if (setAside != null) return false
        closeStep()
        val change = redo.removeLastOrNull() ?: return false
        change.swap?.let { swap ->
            swapPage(swap)
            undo.addLast(change)
            return true
        }
        val before = document.strokes
        val strokes = rebuild(before, change.removedAt, change.addedAt, change.added, change.addedEpoch) ?: return dropHistory()
        document = document.copy(strokes = strokes)
        lastDelta = deltaAt(before, strokes, change.removedAt, change.addedAt)
        undo.addLast(change)
        selection = emptySet()
        eraseCarry = null
        return true
    }

    private fun pushGesture(start: GestureStart?) {
        val keep = start?.takeIf { it.page === document && it.stamp == undoStamp && it.changes == changeCount }
        pushUndo(keepRedo = keep != null)
        setAside = keep
    }

    private fun takeBackPalm(step: Long, start: GestureStart?): Boolean {
        if (undoStamp != step || !takeBack()) {
            if (setAside === start) dropSetAsideRedo()
            return false
        }
        // The palm itself is never a redo. The budget may already have dropped the old redo.
        redo.removeLastOrNull()?.let { historyBytes -= it.bytes }
        restoreRedo(start)
        return true
    }

    private fun restoreRedo(start: GestureStart?) {
        if (start != null && setAside === start) {
            if (undoStamp == start.stamp && changeCount == start.changes + 1 && samePage(document, start.page)) {
                setAside = null
                forgotten++
            } else dropRedo()
        }
    }

    private fun pushUndo(keepRedo: Boolean = false) {
        closeStep()
        pendingBefore = document.strokes
        pendingEpoch = frameLog.size
        pendingId = nextUndoId++
        if (!keepRedo) dropRedo()
    }

    private fun dropRedo() {
        for (change in redo) historyBytes -= change.bytes
        redo.clear()
        setAside = null
    }

    /** The owner changed something beside the ink (a text box): a redo that is set aside does not come back. */
    fun dropSetAsideRedo() {
        move?.interrupted = true
        if (setAside != null) dropRedo()
    }

    /** Forgets every undo and redo step; returns false (nothing was undone). */
    private fun dropHistory(): Boolean {
        undo.clear()
        redo.clear()
        setAside = null
        historyBytes = 0L
        folded = null
        pendingBefore = null
        return false
    }

    /** Turns the open step into an [InkChange] (what it removed and added) and trims the history to its budget. */
    private fun closeStep() {
        val before = pendingBefore ?: return
        pendingBefore = null
        val change = inkChange(pendingId, before, pendingEpoch, document.strokes, frameLog.size)
        undo.addLast(change)
        historyBytes += change.bytes
        trimHistory()
    }

    /** Counts the folded ink of the page steps again when the page or a step has other JSON than at the last count. */
    private fun countFolded() {
        val folded = folded ?: return
        historyBytes += folded.count(document, undo, redo)
    }

    /** Extras of the page the newest [pageStep] keeps; null without one. */
    private fun lastPage(): JsonValue.Obj? = undo.lastOrNull { it.swap?.keys != null }?.swap?.document?.extras

    /** A page that grew at the bottom or the right wrote the same folded ink anew: the page and the history hold one copy again. */
    private fun shareFolded() {
        if (folded?.isNew(document) != true) return
        val last = lastPage() ?: return
        val shared = sharedExtras(last, document.extras)
        if (shared !== document.extras) document = document.copy(extras = shared)
    }

    private fun trimHistory() {
        shareFolded()
        countFolded()
        // Work that is there goes before work that may come back.
        if (historyBytes > HISTORY_BUDGET_BYTES) dropSetAsideRedo()
        // The newest step always stays, however large (clearing a big page must be undoable).
        while (undo.size > 1 && (historyBytes > HISTORY_BUDGET_BYTES || undo.size > MAX_UNDO_STEPS)) {
            historyBytes -= undo.removeFirst().bytes
        }
    }

    /**
     * [current] without the strokes at [dropAt] (sorted indices in [current]), with [insert] at [insertAt] (sorted
     * indices in the result). Inserted strokes kept at epoch [insertEpoch] are read through the grows since.
     */
    private fun rebuild(current: List<InkStroke>, dropAt: IntArray, insertAt: IntArray, insert: Array<InkStroke>, insertEpoch: Int): List<InkStroke>? {
        val grows = if (insertEpoch < frameLog.size) frameLog.subList(insertEpoch, frameLog.size).toList() else emptyList()
        val size = current.size - dropAt.size + insertAt.size
        // A step that no longer fits the page (never expected): the history is dropped rather than the page broken.
        if (size < 0 || dropAt.any { it !in current.indices } || insertAt.any { it !in 0 until size }) return null
        val out = ArrayList<InkStroke>(size)
        var from = 0
        var dropped = 0
        var inserted = 0
        for (at in 0 until size) {
            if (inserted < insertAt.size && insertAt[inserted] == at) {
                val stroke = insert[inserted++]
                out.add(if (grows.isEmpty()) stroke else stroke.reframed(grows))
                continue
            }
            while (dropped < dropAt.size && dropAt[dropped] == from) {
                from++
                dropped++
            }
            out.add(current[from++])
        }
        return out
    }

    /**
     * Replaces the invisible search transcript (model recognition after a save). Strokes, undo and
     * redo stay as they are; returns false when nothing changed.
     */
    fun setSearchTranscript(transcript: String): Boolean {
        if (document.extras.string("searchTranscript").orEmpty() == transcript) return false
        val extras = document.extras.deepCopy() as JsonValue.Obj
        extras.put("searchTranscript", jsonString(transcript))
        document = document.copy(extras = extras)
        return true
    }

    /** Keeps an unreadable stroke, and does not repeat a line already stored. */
    private fun appendRecognizedTranscript(strokes: List<InkStroke>, recognized: String) {
        if (recognized.count { it.isLetterOrDigit() } < 2) return
        val extras = document.extras.deepCopy() as JsonValue.Obj
        val previous = extras.string("searchTranscript").orEmpty()
        val anchorY = strokes.flatMap { it.points }.minOfOrNull { it.y } ?: 0.0
        val transcript = mergeRecognizedTranscript(previous, anchorY, recognized) ?: return
        extras.put("searchTranscript", jsonString(transcript))
        document = document.copy(extras = extras)
    }

    private fun classify(points: List<StrokePoint>, next: StrokePoint): String {
        val previous = points.lastOrNull() ?: return "start"
        if (!isInkCorridorLeap(previous, next, topIsPaper)) return "append"
        if (points.size == 1 && previous.y < INK_FIRST_POINT_RESTART_Y) return "restart"
        return "skip"
    }
}

data class StrokeStyle(
    val color: String = DEFAULT_PEN_COLOR,
    val baseWidth: Double = DEFAULT_PEN_WIDTH,
    val pressureEnabled: Boolean = true,
    val brush: String = "fineliner",
    val opacity: Double? = null,
    val colorEffect: String = "solid",
    /** "art" for the drawing mode (Zeichnen), so recognition and search skip it like on the desktop. */
    val purpose: String = "handwriting",
)

/**
 * True when an eraser sample of [path] lies inside the [fill] and that sample reaches no non-fill stroke, so ink
 * over a fill is erased first and the fill stays until the nib is on bare fill.
 */
internal fun fillErasedBy(
    fill: InkStroke,
    strokes: List<InkStroke>,
    path: List<StrokePoint>,
    radiusPagePx: Double,
    width: Double,
    height: Double,
): Boolean {
    val box = fill.bounds()
    for (sample in path) {
        val x = sample.x * width
        val y = sample.y * height
        if (!box[0].isNaN() && (x < box[0] * width || x > box[2] * width || y < box[1] * height || y > box[3] * height)) continue
        if (!pointInFillStroke(fill, width, height, x, y)) continue
        val single = listOf(sample)
        val sweep = doubleArrayOf(x, y, x, y)
        var touchesInk = false
        for (other in strokes) {
            if (other.isFill() || other === fill) continue
            if (strokeMayBeTouched(other, sweep, radiusPagePx, width, height) && splitStroke(other, single, radiusPagePx, width, height) != null) {
                touchesInk = true
                break
            }
        }
        if (!touchesInk) return true
    }
    return false
}

fun brushOpacity(brush: String?): Double? = when (brush) {
    "pencil" -> 0.85
    "marker" -> 0.55
    "highlighter" -> 0.35
    "watercolor" -> 0.45
    "spray" -> 0.7
    else -> null
}

fun brushWidthScale(brush: String?): Double = when (brush) {
    "pencil" -> 0.85
    "marker" -> 1.7
    "highlighter" -> 3.4
    "calligraphy" -> 1.15
    "paintbrush" -> 1.35
    "watercolor" -> 1.2
    "spray" -> 1.6
    else -> 1.0
}

private fun strokeHitsRect(stroke: InkStroke, rect: NormalizedRect): Boolean {
    val box = stroke.bounds()
    // A stroke whose box misses the rectangle has no point in it (NaN bounds: walk the points).
    if (!box[0].isNaN() && (box[2] < rect.x || box[0] > rect.right || box[3] < rect.y || box[1] > rect.bottom)) return false
    for (index in 0 until stroke.pointCount) {
        val x = stroke.x(index)
        val y = stroke.y(index)
        if (x >= rect.x && x <= rect.right && y >= rect.y && y <= rect.bottom) return true
    }
    return false
}

/*
 * Erasing. The eraser is a disk swept along the samples of one gesture, and a
 * stroke's ink is its centre line thickened by half the stroke width. So a
 * point of a stroke is erased when it lies within `reach` (eraser radius plus
 * half the stroke width) of the eraser path. The cut is closed-form geometry,
 * the same as `cutPageStroke` in `inkPieces.ts` on the desktop: the circle and
 * slab intersections are solved on each stroke segment, so cut points sit
 * exactly on the rim of the eraser however sparse the stroke is, and a sweep
 * that crosses a long segment between two vertices still cuts it.
 */

/** Rounding level: squared px for a segment length, px for a change along an axis. */
private const val ERASE_EPSILON = 1e-12

/** A stretch shorter than this many px is the rim of an earlier cut met again through rounding. */
private const val ERASE_MIN_CUT_LENGTH = 1e-3

/** A cut this close (in "vertex index + fraction") to a vertex is that vertex. */
private const val ERASE_VERTEX_SNAP = 1e-9

/**
 * Shortest piece worth keeping after a cut, in px. A shorter remainder is a
 * crumb: a dot as wide as the stroke that nobody drew and nobody can erase.
 */
private fun eraseCrumbLength(baseWidth: Double) = max(0.5, (if (baseWidth.isFinite()) baseWidth else 0.0) / 4.0)

/** Narrows [span] (from, to as t along a segment) to where `start + rate * t` lies between [low] and [high]. */
private fun eraseClipSpan(span: DoubleArray, start: Double, rate: Double, low: Double, high: Double): Boolean {
    if (rate > -ERASE_EPSILON && rate < ERASE_EPSILON) return start >= low && start <= high
    var enter = (low - start) / rate
    var leave = (high - start) / rate
    if (enter > leave) {
        val swap = enter
        enter = leave
        leave = swap
    }
    if (enter > span[0]) span[0] = enter
    if (leave < span[1]) span[1] = leave
    return span[0] <= span[1]
}

/** Where the segment a + t * d (t in 0..1) is inside the disk of radius [reach] around (cx, cy). */
private fun eraseDiskSpan(
    ax: Double,
    ay: Double,
    dx: Double,
    dy: Double,
    cx: Double,
    cy: Double,
    reach: Double,
    span: DoubleArray,
): Boolean {
    val fx = ax - cx
    val fy = ay - cy
    val squared = dx * dx + dy * dy
    if (squared < ERASE_EPSILON) {
        // The segment is a point (a repeated sample).
        if (!(fx * fx + fy * fy <= reach * reach)) return false
        span[0] = 0.0
        span[1] = 1.0
        return true
    }
    val length = sqrt(squared)
    // The closest approach to the centre, and how far the line passes from it.
    val closest = -(fx * dx + fy * dy) / squared
    val offset = (fx * dy - fy * dx) / length
    val rest = reach * reach - offset * offset
    if (!(rest >= 0.0)) return false
    val half = sqrt(rest) / length
    val enter = max(0.0, closest - half)
    val leave = min(1.0, closest + half)
    if (!(enter <= leave)) return false
    span[0] = enter
    span[1] = leave
    return true
}

/**
 * Where the segment a + t * d (t in 0..1) is inside the straight part of a
 * swept disk: the rectangle [reach] to either side of the line from q to e.
 */
private fun eraseSlabSpan(
    ax: Double,
    ay: Double,
    dx: Double,
    dy: Double,
    qx: Double,
    qy: Double,
    ex: Double,
    ey: Double,
    reach: Double,
    span: DoubleArray,
): Boolean {
    val length = hypot(ex - qx, ey - qy)
    if (!(length > ERASE_EPSILON)) return false
    val ux = (ex - qx) / length
    val uy = (ey - qy) / length
    val rx = ax - qx
    val ry = ay - qy
    span[0] = 0.0
    span[1] = 1.0
    return eraseClipSpan(span, rx * ux + ry * uy, dx * ux + dy * uy, 0.0, length) &&
        eraseClipSpan(span, ux * ry - uy * rx, ux * dy - uy * dx, -reach, reach)
}

/** Sorts the first [used] numbers of [spans] (from, to pairs) by `from` and joins the pairs that touch. */
private fun eraseMergeSpans(spans: DoubleArray, used: Int): DoubleArray {
    if (used <= 2) return spans.copyOf(used)
    var index = 2
    while (index < used) {
        val from = spans[index]
        val to = spans[index + 1]
        var before = index - 2
        while (before >= 0 && spans[before] > from) {
            spans[before + 2] = spans[before]
            spans[before + 3] = spans[before + 1]
            before -= 2
        }
        spans[before + 2] = from
        spans[before + 3] = to
        index += 2
    }
    var merged = 2
    index = 2
    while (index < used) {
        if (spans[index] <= spans[merged - 1] + ERASE_EPSILON) {
            if (spans[index + 1] > spans[merged - 1]) spans[merged - 1] = spans[index + 1]
        } else {
            spans[merged] = spans[index]
            spans[merged + 1] = spans[index + 1]
            merged += 2
        }
        index += 2
    }
    return spans.copyOf(merged)
}

/**
 * The parts of the stroke segment (ax, ay) to (bx, by) that lie within [reach]
 * of the eraser path, as ascending, disjoint (from, to) pairs of t in 0..1; null
 * when the segment stays clear. The swept disk is the union of one disk per path
 * vertex and one rectangle per path segment.
 */
private fun eraseSegmentSpans(
    ax: Double,
    ay: Double,
    bx: Double,
    by: Double,
    pathX: DoubleArray,
    pathY: DoubleArray,
    reach: Double,
): DoubleArray? {
    val dx = bx - ax
    val dy = by - ay
    val left = min(ax, bx)
    val right = max(ax, bx)
    val top = min(ay, by)
    val bottom = max(ay, by)
    val span = DoubleArray(2)
    var found: DoubleArray? = null
    var used = 0
    for (index in pathX.indices) {
        val fromX = pathX[index]
        val fromY = pathY[index]
        if (fromX + reach >= left && fromX - reach <= right && fromY + reach >= top && fromY - reach <= bottom &&
            eraseDiskSpan(ax, ay, dx, dy, fromX, fromY, reach, span)
        ) {
            val spans = found ?: DoubleArray(4 * pathX.size).also { found = it }
            spans[used++] = span[0]
            spans[used++] = span[1]
        }
        if (index + 1 >= pathX.size) continue
        val toX = pathX[index + 1]
        val toY = pathY[index + 1]
        if (max(fromX, toX) + reach >= left && min(fromX, toX) - reach <= right &&
            max(fromY, toY) + reach >= top && min(fromY, toY) - reach <= bottom &&
            eraseSlabSpan(ax, ay, dx, dy, fromX, fromY, toX, toY, reach, span)
        ) {
            val spans = found ?: DoubleArray(4 * pathX.size).also { found = it }
            spans[used++] = span[0]
            spans[used++] = span[1]
        }
    }
    return found?.let { eraseMergeSpans(it, used) }
}

private class EraseStretch(
    /** First and last erased position, as "vertex index + fraction of the next segment". */
    var from: Double,
    var to: Double,
    /** Length of ink the stretch covers, in px. */
    var ink: Double,
)

/** Every stretch of the stroke the eraser path reaches, in order and apart. */
private fun erasedStretches(
    stroke: InkStroke,
    sourceWidth: Double,
    sourceHeight: Double,
    pathX: DoubleArray,
    pathY: DoubleArray,
    reach: Double,
): List<EraseStretch> {
    var pathLeft = Double.POSITIVE_INFINITY
    var pathTop = Double.POSITIVE_INFINITY
    var pathRight = Double.NEGATIVE_INFINITY
    var pathBottom = Double.NEGATIVE_INFINITY
    for (index in pathX.indices) {
        if (pathX[index] < pathLeft) pathLeft = pathX[index]
        if (pathX[index] > pathRight) pathRight = pathX[index]
        if (pathY[index] < pathTop) pathTop = pathY[index]
        if (pathY[index] > pathBottom) pathBottom = pathY[index]
    }
    pathLeft -= reach
    pathTop -= reach
    pathRight += reach
    pathBottom += reach

    val stretches = ArrayList<EraseStretch>()
    var ax = stroke.x(0) * sourceWidth
    var ay = stroke.y(0) * sourceHeight
    for (index in 1 until stroke.pointCount) {
        val bx = stroke.x(index) * sourceWidth
        val by = stroke.y(index) * sourceHeight
        // Comparisons are written so that a NaN coordinate never passes.
        val spans = if (
            max(ax, bx) >= pathLeft && min(ax, bx) <= pathRight &&
            max(ay, by) >= pathTop && min(ay, by) <= pathBottom
        ) {
            eraseSegmentSpans(ax, ay, bx, by, pathX, pathY, reach)
        } else {
            null
        }
        if (spans != null) {
            val length = hypot(bx - ax, by - ay)
            var at = 0
            while (at < spans.size) {
                val from = index - 1 + spans[at]
                val to = index - 1 + spans[at + 1]
                // A segment covered end to end counts even when it is a repeated sample.
                val ink = if (spans[at] <= 0.0 && spans[at + 1] >= 1.0) {
                    max(length, ERASE_MIN_CUT_LENGTH)
                } else {
                    (spans[at + 1] - spans[at]) * length
                }
                val previous = stretches.lastOrNull()
                if (previous != null && from <= previous.to + ERASE_VERTEX_SNAP) {
                    if (to > previous.to) previous.to = to
                    previous.ink += ink
                } else {
                    stretches += EraseStretch(from, to, ink)
                }
                at += 2
            }
        }
        ax = bx
        ay = by
    }
    return stretches.filter { it.ink >= ERASE_MIN_CUT_LENGTH }
}

/** The ink between the stretches, with new end points exactly where the cuts are. */
private fun keptPieces(
    stroke: InkStroke,
    sourceWidth: Double,
    sourceHeight: Double,
    stretches: List<EraseStretch>,
): List<InkStroke> {
    val minLength = eraseCrumbLength(stroke.baseWidth)
    val pieces = ArrayList<InkStroke>()
    fun vertexAt(position: Double): Int {
        val nearest = round(position)
        return if (abs(position - nearest) <= ERASE_VERTEX_SNAP) nearest.toInt() else -1
    }
    fun pointAt(position: Double): StrokePoint {
        val index = floor(position).toInt()
        return lerpPoint(stroke.point(index), stroke.point(index + 1), position - index)
    }
    fun keep(from: Double, to: Double) {
        if (!(to - from > ERASE_VERTEX_SNAP)) return
        val firstVertex = vertexAt(from)
        val lastVertex = vertexAt(to)
        val kept = ArrayList<StrokePoint>()
        if (firstVertex < 0) kept += pointAt(from)
        val inner = if (lastVertex < 0) floor(to).toInt() else lastVertex
        var index = if (firstVertex < 0) ceil(from).toInt() else firstVertex
        while (index <= inner) {
            kept += stroke.point(index)
            index += 1
        }
        if (lastVertex < 0) kept += pointAt(to)
        if (kept.size < 2) return
        var length = 0.0
        for (at in 1 until kept.size) {
            length += hypot((kept[at].x - kept[at - 1].x) * sourceWidth, (kept[at].y - kept[at - 1].y) * sourceHeight)
        }
        if (length < minLength) return
        pieces += stroke.copy(points = kept)
    }
    var start = 0.0
    for (stretch in stretches) {
        keep(start, stretch.from)
        start = stretch.to
    }
    keep(start, (stroke.pointCount - 1).toDouble())
    return pieces
}

/**
 * Cuts out the ink of [stroke] that lies within the eraser's reach (radius plus
 * half the stroke width) of the path through [samples]. Returns null when the
 * stroke is untouched, or the remaining pieces (possibly none) when the eraser
 * crossed it. A remainder shorter than a crumb (a quarter of the stroke width,
 * at least half a pixel) is dropped.
 */
fun splitStroke(
    stroke: InkStroke,
    samples: List<StrokePoint>,
    radiusPagePx: Double,
    sourceWidth: Double,
    sourceHeight: Double,
): List<InkStroke>? {
    if (stroke.pointCount == 0 || samples.isEmpty()) return null
    val reach = radiusPagePx + stroke.baseWidth / 2.0
    val pathX = DoubleArray(samples.size) { samples[it].x * sourceWidth }
    val pathY = DoubleArray(samples.size) { samples[it].y * sourceHeight }
    if (stroke.pointCount == 1) {
        val x = stroke.x(0) * sourceWidth
        val y = stroke.y(0) * sourceHeight
        var nearest = hypot(x - pathX[0], y - pathY[0])
        for (index in 1 until pathX.size) {
            nearest = min(nearest, pointToSegment(x, y, pathX[index - 1], pathY[index - 1], pathX[index], pathY[index]))
        }
        return if (nearest <= reach) emptyList() else null
    }
    val stretches = erasedStretches(stroke, sourceWidth, sourceHeight, pathX, pathY, reach)
    if (stretches.isEmpty()) return null
    return keptPieces(stroke, sourceWidth, sourceHeight, stretches)
}

private fun pointToSegment(px: Double, py: Double, ax: Double, ay: Double, bx: Double, by: Double): Double {
    val dx = bx - ax
    val dy = by - ay
    val lengthSq = dx * dx + dy * dy
    if (lengthSq <= 1e-12) return hypot(px - ax, py - ay)
    val t = (((px - ax) * dx + (py - ay) * dy) / lengthSq).coerceIn(0.0, 1.0)
    return hypot(px - (ax + dx * t), py - (ay + dy * t))
}

private fun lerpPoint(a: StrokePoint, b: StrokePoint, t: Double) = a.copy(
    x = a.x + (b.x - a.x) * t,
    y = a.y + (b.y - a.y) * t,
    t = a.t + (b.t - a.t) * t,
    pressure = a.pressure + (b.pressure - a.pressure) * t,
    tiltX = a.tiltX + (b.tiltX - a.tiltX) * t,
    tiltY = a.tiltY + (b.tiltY - a.tiltY) * t,
)

/**
 * Closed outline of a pressure-sensitive ribbon, in page pixels.
 * A one-point stroke is a circle. Calligraphy widens across the stroke direction.
 */
/** How far an interior sample is pulled toward the next point. Matches the desktop paint blend. */
fun strokeSmoothFactor(smoothing: Double): Double = smoothing.coerceIn(0.0, 0.92) * 0.35

fun smoothedPagePoint(points: List<StrokePoint>, index: Int, axis: (StrokePoint) -> Double, smoothing: Double): Double {
    val point = axis(points[index])
    if (smoothing <= 0.0 || index <= 0 || index >= points.lastIndex) return point
    val next = axis(points[index + 1])
    val mid = (point + next) / 2.0
    val factor = strokeSmoothFactor(smoothing)
    return point * (1.0 - factor) + mid * factor
}

fun ribbonOutline(
    stroke: InkStroke,
    sourceWidth: Double,
    sourceHeight: Double,
    smoothing: Double = 0.0,
    widthFactor: Double? = null,
): FloatArray {
    // Read straight from the stroke's arrays: no point object per sample.
    val count = stroke.pointCount
    val scale = widthFactor ?: brushWidthScale(stroke.brush)
    val calligraphy = stroke.brush == "calligraphy" && count > 1
    val widths = FloatArray(count) { index ->
        var width = pressureWidth(stroke.baseWidth, stroke.pressure(index), stroke.pressureEnabled) * scale
        if (calligraphy) width *= 0.45 + abs(kotlin.math.sin(directionAt(stroke, index)))
        width.toFloat()
    }
    if (count == 1) {
        return circle(stroke.x(0), stroke.y(0), widths[0], sourceWidth, sourceHeight)
    }
    val xs = DoubleArray(count) { stroke.x(it) }
    val ys = DoubleArray(count) { stroke.y(it) }
    val leftX = FloatArray(count)
    val leftY = FloatArray(count)
    val rightX = FloatArray(count)
    val rightY = FloatArray(count)
    val factor = strokeSmoothFactor(smoothing)
    for (index in 0 until count) {
        val previous = max(0, index - 1)
        val next = min(count - 1, index + 1)
        val dx = (xs[next] - xs[previous]).toFloat()
        val dy = (ys[next] - ys[previous]).toFloat()
        val length = hypot(dx, dy).coerceAtLeast(0.0001f)
        val nx = -dy / length
        val ny = dx / length
        val half = widths[index] / 2f
        val x = smoothed(xs, index, sourceWidth, smoothing, factor).toFloat()
        val y = smoothed(ys, index, sourceHeight, smoothing, factor).toFloat()
        leftX[index] = x + nx * half
        leftY[index] = y + ny * half
        rightX[index] = x - nx * half
        rightY[index] = y - ny * half
    }
    val outline = FloatArray(count * 4)
    var cursor = 0
    for (index in 0 until count) {
        outline[cursor++] = leftX[index]
        outline[cursor++] = leftY[index]
    }
    for (index in count - 1 downTo 0) {
        outline[cursor++] = rightX[index]
        outline[cursor++] = rightY[index]
    }
    return outline
}

/** [smoothedPagePoint] on one coordinate array (page px = value × [extent]). */
private fun smoothed(values: DoubleArray, index: Int, extent: Double, smoothing: Double, factor: Double): Double {
    val point = values[index] * extent
    if (smoothing <= 0.0 || index <= 0 || index >= values.size - 1) return point
    val mid = (point + values[index + 1] * extent) / 2.0
    return point * (1.0 - factor) + mid * factor
}

/** Direction of the stroke at its point [index], from the neighbours on either side. */
private fun directionAt(stroke: InkStroke, index: Int): Double {
    val previous = max(0, index - 1)
    val next = min(stroke.pointCount - 1, index + 1)
    return kotlin.math.atan2(stroke.y(next) - stroke.y(previous), stroke.x(next) - stroke.x(previous))
}

private fun circle(x: Double, y: Double, width: Float, sourceWidth: Double, sourceHeight: Double): FloatArray {
    val cx = (x * sourceWidth).toFloat()
    val cy = (y * sourceHeight).toFloat()
    val radius = width / 2f
    val steps = 12
    val outline = FloatArray(steps * 2)
    for (step in 0 until steps) {
        val angle = (Math.PI * 2 * step / steps).toFloat()
        outline[step * 2] = cx + kotlin.math.cos(angle) * radius
        outline[step * 2 + 1] = cy + kotlin.math.sin(angle) * radius
    }
    return outline
}

/** Bounds of an outline in page pixels: left, top, right, bottom. */
fun outlineBounds(outline: FloatArray): FloatArray {
    var left = Float.POSITIVE_INFINITY
    var top = Float.POSITIVE_INFINITY
    var right = Float.NEGATIVE_INFINITY
    var bottom = Float.NEGATIVE_INFINITY
    var index = 0
    while (index < outline.size) {
        val x = outline[index]
        val y = outline[index + 1]
        if (x < left) left = x
        if (y < top) top = y
        if (x > right) right = x
        if (y > bottom) bottom = y
        index += 2
    }
    return floatArrayOf(left, top, right, bottom)
}

private const val DUPLICATE_STEP = 0.03
private const val DUPLICATE_LIMIT = 0.98

/** The indexes in [strokes] of the very strokes in [captured] (by identity); a stroke that was replaced or removed is not among them. */
fun strokeIndexesOf(strokes: List<InkStroke>, captured: Collection<InkStroke>): Set<Int> {
    if (captured.isEmpty()) return emptySet()
    val wanted = java.util.IdentityHashMap<InkStroke, Boolean>()
    for (stroke in captured) wanted[stroke] = true
    return strokes.indices.filterTo(LinkedHashSet()) { wanted.containsKey(strokes[it]) }
}
