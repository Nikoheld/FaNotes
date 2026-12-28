package ch.fasrv.fanotes.companion

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Handler
import android.os.Looper
import ch.fasrv.fanotes.ink.InkDelta
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokeGrid
import ch.fasrv.fanotes.ink.inkDelta
import ch.fasrv.fanotes.ink.maxRibbonHalfWidth
import ch.fasrv.fanotes.ink.pressureWidth
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Draws a stroke of the phone ink view: one round-capped line per segment, its width from the pressure of the
 * segment's end point, a dot for a single point. Colours are parsed once per colour string, not per draw.
 * One painter per thread (a [Paint] is not thread-safe).
 */
class InkStrokePainter {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val colors = HashMap<String, Int>()

    fun color(value: String): Int = colors.getOrPut(value) { runCatching { android.graphics.Color.parseColor(value) }.getOrDefault(0xFF202333.toInt()) }

    private val path = android.graphics.Path()

    /** Draws [stroke] in page px of a [sourceWidth] × [sourceHeight] page into [canvas] (already scaled to the view). */
    fun draw(canvas: Canvas, stroke: InkStroke, sourceWidth: Double, sourceHeight: Double) {
        val count = stroke.pointCount
        if (count == 0) return
        paint.color = color(stroke.color)
        paint.alpha = (inkStrokeAlpha(stroke) * 255).toInt().coerceIn(0, 255)
        if (stroke.brush == ch.fasrv.fanotes.ink.FILL_BRUSH) {
            // A fill: one closed even-odd path, no outline (holes are rings of the stored outline).
            if (count < 3) return
            path.rewind()
            path.fillType = android.graphics.Path.FillType.EVEN_ODD
            path.moveTo((stroke.x(0) * sourceWidth).toFloat(), (stroke.y(0) * sourceHeight).toFloat())
            for (i in 1 until count) path.lineTo((stroke.x(i) * sourceWidth).toFloat(), (stroke.y(i) * sourceHeight).toFloat())
            path.close()
            paint.style = Paint.Style.FILL
            canvas.drawPath(path, paint)
            paint.style = Paint.Style.STROKE
            path.rewind()
            path.fillType = android.graphics.Path.FillType.WINDING
            return
        }
        if (isHighlighterStroke(stroke) && count > 1) {
            // One translucent path of constant width with flat ends, so its own overlaps never darken (desktop paint).
            path.rewind()
            path.moveTo((stroke.x(0) * sourceWidth).toFloat(), (stroke.y(0) * sourceHeight).toFloat())
            for (i in 1 until count) path.lineTo((stroke.x(i) * sourceWidth).toFloat(), (stroke.y(i) * sourceHeight).toFloat())
            paint.strokeWidth = stroke.baseWidth.toFloat()
            paint.strokeCap = Paint.Cap.BUTT
            canvas.drawPath(path, paint)
            paint.strokeCap = Paint.Cap.ROUND
            return
        }
        var px = (stroke.x(0) * sourceWidth).toFloat()
        var py = (stroke.y(0) * sourceHeight).toFloat()
        for (i in 1 until count) {
            val x = (stroke.x(i) * sourceWidth).toFloat()
            val y = (stroke.y(i) * sourceHeight).toFloat()
            paint.strokeWidth = pressureWidth(stroke.baseWidth, stroke.pressure(i), stroke.pressureEnabled).toFloat()
            canvas.drawLine(px, py, x, y, paint)
            px = x
            py = y
        }
        if (count == 1) {
            paint.style = Paint.Style.FILL
            canvas.drawCircle(px, py, max(1f, stroke.baseWidth.toFloat() / 2), paint)
            paint.style = Paint.Style.STROKE
        }
    }

    /**
     * Draws the stroke under the pen from [live] (page px and widths, see [LiveStrokeBuffer]) exactly as [draw] draws
     * the same points once they are a stroke.
     */
    fun drawLive(canvas: Canvas, live: LiveStrokeBuffer, color: String, baseWidth: Double, highlighter: Boolean = false) {
        val count = live.size
        if (count == 0) return
        paint.color = color(color)
        paint.alpha = if (highlighter) (HIGHLIGHTER_ALPHA * 255).toInt() else 255
        if (highlighter && count > 1) {
            path.rewind()
            path.moveTo(live.x(0), live.y(0))
            for (i in 1 until count) path.lineTo(live.x(i), live.y(i))
            paint.strokeWidth = baseWidth.toFloat()
            paint.strokeCap = Paint.Cap.BUTT
            canvas.drawPath(path, paint)
            paint.strokeCap = Paint.Cap.ROUND
            return
        }
        for (i in 1 until count) {
            paint.strokeWidth = live.width(i)
            canvas.drawLine(live.x(i - 1), live.y(i - 1), live.x(i), live.y(i), paint)
        }
        if (count == 1) {
            paint.style = Paint.Style.FILL
            canvas.drawCircle(live.x(0), live.y(0), max(1f, baseWidth.toFloat() / 2), paint)
            paint.style = Paint.Style.STROKE
        }
    }
}

/** The desktop's highlighter pass alpha (`brushPasses`, inkStrokePaint.ts). */
const val HIGHLIGHTER_ALPHA = 0.34

/** A desktop Textmarker stroke: drawn translucent with flat ends. The desktop only honours brushes on `art` strokes. */
fun isHighlighterStroke(stroke: InkStroke): Boolean = stroke.brush == "highlighter" && stroke.purpose == "art"

/** How opaque [stroke] is drawn: its opacity, times the highlighter pass for a Textmarker stroke. */
fun inkStrokeAlpha(stroke: InkStroke): Double = (stroke.opacity ?: 1.0) * (if (isHighlighterStroke(stroke)) HIGHLIGHTER_ALPHA else 1.0)

/**
 * The stroke under the pen in growable primitive arrays: page px and line width per sample, appended as the session's
 * live samples grow. Nothing is copied per frame; a restart, snap or page grow (a new sample list, or a new page
 * size) rebuilds it once.
 */
class LiveStrokeBuffer {
    private var xs = FloatArray(256)
    private var ys = FloatArray(256)
    private var widths = FloatArray(256)
    var size = 0
        private set
    private var source: List<ch.fasrv.fanotes.ink.StrokePoint>? = null
    private var pageWidth = Double.NaN
    private var pageHeight = Double.NaN
    private var baseWidth = Double.NaN
    private var pressureEnabled = false

    fun x(i: Int) = xs[i]
    fun y(i: Int) = ys[i]
    fun width(i: Int) = widths[i]

    /** Catches up with [points] (the session's live list); O(new samples) per call. */
    fun sync(points: List<ch.fasrv.fanotes.ink.StrokePoint>, sourceWidth: Double, sourceHeight: Double, baseWidth: Double, pressureEnabled: Boolean) {
        if (points !== source || points.size < size || sourceWidth != pageWidth || sourceHeight != pageHeight ||
            baseWidth != this.baseWidth || pressureEnabled != this.pressureEnabled
        ) {
            source = points
            size = 0
            pageWidth = sourceWidth
            pageHeight = sourceHeight
            this.baseWidth = baseWidth
            this.pressureEnabled = pressureEnabled
        }
        val count = points.size
        if (count > xs.size) {
            val capacity = max(count, xs.size * 2)
            xs = xs.copyOf(capacity); ys = ys.copyOf(capacity); widths = widths.copyOf(capacity)
        }
        while (size < count) {
            val point = points[size]
            xs[size] = (point.x * sourceWidth).toFloat()
            ys[size] = (point.y * sourceHeight).toFloat()
            widths[size] = pressureWidth(baseWidth, point.pressure, pressureEnabled).toFloat()
            size++
        }
    }

    fun clear() {
        source = null
        size = 0
    }
}

/**
 * Committed ink of the phone view in fixed-size tiles, rendered on a background thread. The UI thread only blits tiles
 * (and draws the stroke under the pen); a tile is keyed by its level (the scale it is drawn at and the page origin)
 * and its column and row, never by stroke objects.
 *
 * - A level is one exact display scale. A pinch shows the nearest level scaled until it ends; then the new scale's
 *   tiles are rendered, and a tile not ready yet shows the nearest other level under it (clipped to the tile), so the
 *   paper never flashes blank where ink was shown before.
 * - A change of the stroke list (a finished stroke, an erase, an undo) re-renders only the tiles under the strokes it
 *   removed or added ([InkDelta]); the old tile stays on screen until its new one is ready. A page grow that keeps the
 *   page origin keeps every tile; a grow at the left or the top (a new origin) keeps the old tiles as fallback.
 * - Tiles live in an LRU bounded by bytes; evicted bitmaps are reused for the next tiles.
 * - Which strokes a tile draws comes from a [StrokeGrid] of the current list, built on the render thread.
 */
class InkTileCache(
    private val onTileReady: () -> Unit,
    val budgetBytes: Long = defaultTileBudget(),
    val tileSize: Int = TILE_SIZE,
    private val executor: Executor = sharedTileExecutor,
    private val post: (Runnable) -> Unit = { mainHandler.post(it) },
) {
    private class Snapshot(
        val stamp: Long,
        val strokes: List<InkStroke>,
        val width: Double,
        val height: Double,
        val originX: Double,
        val originY: Double,
    ) {
        @Volatile private var built: StrokeGrid? = null
        fun grid(): StrokeGrid = built ?: synchronized(this) {
            built ?: StrokeGrid.build(strokes, width, height, pad = { maxRibbonHalfWidth(it) + 2.0 }).also { built = it }
        }
    }

    private class Level(val id: Int, val scale: Float, val originX: Double, val originY: Double) {
        var lastUsed = 0L
        var tiles = 0
    }

    private data class Key(val level: Int, val tx: Int, val ty: Int)

    private class Tile(val bitmap: Bitmap, val stamp: Long) {
        var dirty = false
        var frame = 0L
    }

    /** One change of the stroke list: its stamp and the page box (px, current origin) of the ink it touched. */
    private class Change(val stamp: Long, val left: Double, val top: Double, val right: Double, val bottom: Double)

    private class Job(val key: Key, val scale: Float, val originX: Double, val originY: Double)

    private class Result(val key: Key, val bitmap: Bitmap?, val stamp: Long)

    @Volatile private var snapshot = Snapshot(0L, emptyList(), 1.0, 1.0, 0.0, 0.0)
    private var stamp = 0L
    private val levels = ArrayList<Level>()
    private var nextLevelId = 1
    private val tiles = LinkedHashMap<Key, Tile>(64, 0.75f, true)
    private var bytes = 0L
    private var frame = 0L
    private val changes = ArrayDeque<Change>()
    /** The oldest stamp [changes] still describe; a result older than that is re-rendered when it is dirty anyway. */
    private var changesFrom = 0L
    /** Tiles being rendered (guarded by [lock]); they are not queued again until their result is in. */
    private val inFlight = HashSet<Key>()
    private val lock = Object()
    private val queue = ArrayList<Job>()
    private var pumping = false
    private val pool = ArrayDeque<Bitmap>()
    private val blit = Paint(Paint.FILTER_BITMAP_FLAG)
    private val clipBuffer = android.graphics.RectF()

    /** Strokes the last change added that some tile on screen does not show yet; the view draws them over the tiles. */
    var pendingStrokes: List<InkStroke> = emptyList()
        private set
    private var pendingStamp = 0L

    val heldBytes: Long get() = bytes
    val tileCount: Int get() = tiles.size
    val levelCount: Int get() = levels.size
    val strokes: List<InkStroke> get() = snapshot.strokes

    /** Counts tiles rendered so far (tests and diagnostics). */
    @Volatile var rendered = 0L
        private set

    /**
     * Sets the strokes. [delta] describes the change from the previous list when the caller knows it (an undo); else
     * it is worked out by stroke key. Only tiles under the change are re-rendered.
     */
    fun setContent(next: List<InkStroke>, width: Double, height: Double, originX: Double, originY: Double, delta: InkDelta? = null) {
        val current = snapshot
        val sameFrame = current.width == width && current.height == height && current.originX == originX && current.originY == originY
        if (next === current.strokes && sameFrame) return
        stamp += 1
        snapshot = Snapshot(stamp, next, width, height, originX, originY)
        if (current.originX != originX || current.originY != originY) {
            // The ink moved on the page: the old levels stay as fallback only (drawn shifted), no tile is reused. A level
            // already at the new origin is from an earlier state of the page (an undone grow): it would pass for current.
            levels.filter { it.originX == originX && it.originY == originY }.forEach(::dropLevel)
            changes.clear()
            changesFrom = stamp
            pendingStrokes = emptyList()
            return
        }
        // The view draws the pending strokes on the sheet of now, so they have to be the strokes of now: a grow keeps a
        // stroke's key and reads its points through a new frame.
        if (pendingStrokes.isNotEmpty() && (current.width != width || current.height != height)) {
            val keys = pendingStrokes.mapTo(HashSet()) { it.key }
            pendingStrokes = next.filter { it.key in keys }
        }
        if (next === current.strokes) return
        val change = delta?.takeIf { it.before === current.strokes && it.after === next } ?: inkDelta(current.strokes, next)
        var left = Double.POSITIVE_INFINITY
        var top = Double.POSITIVE_INFINITY
        var right = Double.NEGATIVE_INFINITY
        var bottom = Double.NEGATIVE_INFINITY
        var unknown = false
        // A stroke's points are fractions of its sheet, so each is measured on the sheet it lies on.
        fun cover(stroke: InkStroke, sheetWidth: Double, sheetHeight: Double) {
            val box = stroke.bounds()
            if (stroke.pointCount == 0) return
            if (box.any { !it.isFinite() }) { unknown = true; return }
            val pad = maxRibbonHalfWidth(stroke) + 2.0
            left = minOf(left, box[0] * sheetWidth - pad); right = maxOf(right, box[2] * sheetWidth + pad)
            top = minOf(top, box[1] * sheetHeight - pad); bottom = maxOf(bottom, box[3] * sheetHeight + pad)
        }
        change.removed.forEach { cover(it, current.width, current.height) }
        change.added.forEach { cover(it, width, height) }
        if (unknown) { left = -1e12; top = -1e12; right = 1e12; bottom = 1e12 }
        if (left > right) return
        val record = Change(stamp, left, top, right, bottom)
        changes.addLast(record)
        while (changes.size > MAX_CHANGES) { changesFrom = changes.removeFirst().stamp }
        for ((key, tile) in tiles) if (!tile.dirty && touches(key, record)) tile.dirty = true
        val removedKeys = change.removed.mapTo(HashSet()) { it.key }
        val kept = if (removedKeys.isEmpty()) pendingStrokes else pendingStrokes.filter { it.key !in removedKeys }
        // A pen stroke just added at the end is drawn over the tiles until they show it, so it never blinks out
        // between pen-up and its tiles. Only for a few strokes over tiles that exist: a whole new page waits for its tiles.
        pendingStrokes = if (change.appendedOnly && tiles.isNotEmpty() && kept.size + change.added.size <= MAX_PENDING_STROKES &&
            (kept + change.added).sumOf { it.pointCount } <= MAX_PENDING_POINTS
        ) kept + change.added else if (change.appendedOnly) emptyList() else kept
        pendingStamp = stamp
    }

    private fun level(id: Int): Level? = levels.firstOrNull { it.id == id }

    private fun touches(key: Key, change: Change): Boolean {
        val level = level(key.level) ?: return false
        if (level.originX != snapshot.originX || level.originY != snapshot.originY) return false
        val side = tileSize / level.scale.toDouble()
        val left = key.tx * side
        val top = key.ty * side
        return change.right >= left && change.left <= left + side && change.bottom >= top && change.top <= top + side
    }

    /**
     * Blits the committed ink for a view at [scale] px per page px whose top-left shows page px ([cameraX], [cameraY]).
     * [settled] is false during a pinch: then no level is made for the passing scale and the nearest one is scaled.
     */
    fun draw(canvas: Canvas, scale: Float, cameraX: Float, cameraY: Float, viewW: Int, viewH: Int, settled: Boolean) {
        frame += 1
        val snap = snapshot
        var target = levels.firstOrNull { it.scale == scale && it.originX == snap.originX && it.originY == snap.originY }
        if (target == null && settled) target = newLevel(scale, snap.originX, snap.originY)
        val shown = target ?: nearestLevel(scale) ?: return
        shown.lastUsed = frame
        val wanted = ArrayList<Job>()
        val live = shown === target
        drawLevel(canvas, shown, scale, cameraX, cameraY, viewW, viewH, if (live) wanted else null, fallback = true)
        if (live) {
            // Prefetch one ring of tiles around the view, after the visible ones, when the budget holds the view and
            // the ring together (otherwise ring tiles would be evicted and drawn again over and over).
            val outer = tileRange(shown, scale, cameraX, cameraY, viewW, viewH, 1)
            val ringBytes = (outer[2] - outer[0] + 1).toLong() * (outer[3] - outer[1] + 1) * tileSize * tileSize * 4
            if (ringBytes <= budgetBytes) ring(shown, scale, cameraX, cameraY, viewW, viewH, wanted)
        }
        schedule(wanted)
        refreshPending(shown, scale, cameraX, cameraY, viewW, viewH)
    }

    private fun tileRange(level: Level, scale: Float, cameraX: Float, cameraY: Float, viewW: Int, viewH: Int, margin: Int): IntArray {
        val snap = snapshot
        val shiftX = snap.originX - level.originX
        val shiftY = snap.originY - level.originY
        val ls = level.scale.toDouble()
        val left = (cameraX - shiftX) * ls
        val top = (cameraY - shiftY) * ls
        val right = (cameraX + viewW / scale.toDouble() - shiftX) * ls
        val bottom = (cameraY + viewH / scale.toDouble() - shiftY) * ls
        val maxCol = ceil(snap.width * ls / tileSize).toInt() - 1
        val maxRow = ceil(snap.height * ls / tileSize).toInt() - 1
        return intArrayOf(
            (floor(left / tileSize).toInt() - margin).coerceAtLeast(0),
            (floor(top / tileSize).toInt() - margin).coerceAtLeast(0),
            (floor((right - 1e-6) / tileSize).toInt() + margin).coerceAtMost(maxCol.coerceAtLeast(0)),
            (floor((bottom - 1e-6) / tileSize).toInt() + margin).coerceAtMost(maxRow.coerceAtLeast(0)),
        )
    }

    private fun drawLevel(canvas: Canvas, level: Level, scale: Float, cameraX: Float, cameraY: Float, viewW: Int, viewH: Int, wanted: MutableList<Job>?, fallback: Boolean) {
        val snap = snapshot
        val range = tileRange(level, scale, cameraX, cameraY, viewW, viewH, 0)
        val ratio = scale / level.scale
        val side = tileSize / level.scale.toDouble()
        val shiftX = snap.originX - level.originX
        val shiftY = snap.originY - level.originY
        for (ty in range[1]..range[3]) for (tx in range[0]..range[2]) {
            val key = Key(level.id, tx, ty)
            val left = ((tx * side + shiftX - cameraX) * scale).toFloat()
            val top = ((ty * side + shiftY - cameraY) * scale).toFloat()
            val tile = tiles[key]
            if (tile != null) {
                tile.frame = frame
                blitTile(canvas, tile.bitmap, left, top, ratio)
                if (tile.dirty && wanted != null) wanted += Job(key, level.scale, level.originX, level.originY)
            } else {
                if (fallback) {
                    val right = left + (tileSize * ratio)
                    val bottom = top + (tileSize * ratio)
                    drawFallback(canvas, level, scale, cameraX, cameraY, viewW, viewH, left, top, right, bottom)
                }
                if (wanted != null) wanted += Job(key, level.scale, level.originX, level.originY)
            }
        }
    }

    private fun blitTile(canvas: Canvas, bitmap: Bitmap, left: Float, top: Float, ratio: Float) {
        val roundLeft = left.roundToInt().toFloat()
        val roundTop = top.roundToInt().toFloat()
        if (ratio == 1f && abs(left - roundLeft) < 0.01f && abs(top - roundTop) < 0.01f) {
            // On the pixel grid at the scale it was drawn: copied as it is, no resampling.
            canvas.drawBitmap(bitmap, roundLeft, roundTop, null)
            return
        }
        canvas.save()
        canvas.translate(left, top)
        canvas.scale(ratio, ratio)
        canvas.drawBitmap(bitmap, 0f, 0f, blit)
        canvas.restore()
    }

    /** What another level holds under a tile that is not ready yet, clipped to that tile. */
    private fun drawFallback(canvas: Canvas, missing: Level, scale: Float, cameraX: Float, cameraY: Float, viewW: Int, viewH: Int, left: Float, top: Float, right: Float, bottom: Float) {
        val others = levels.filter { it !== missing && it.tiles > 0 }
        if (others.isEmpty()) return
        val best = others.minByOrNull { abs(ln(it.scale / missing.scale.toDouble())) + if (it.scale > missing.scale) 0.001 else 0.0 } ?: return
        canvas.save()
        clipBuffer.set(left.coerceAtLeast(0f), top.coerceAtLeast(0f), right.coerceAtMost(viewW.toFloat()), bottom.coerceAtMost(viewH.toFloat()))
        if (clipBuffer.width() > 0f && clipBuffer.height() > 0f) {
            canvas.clipRect(clipBuffer)
            drawLevel(canvas, best, scale, cameraX, cameraY, viewW, viewH, null, fallback = false)
        }
        canvas.restore()
    }

    private fun ring(level: Level, scale: Float, cameraX: Float, cameraY: Float, viewW: Int, viewH: Int, wanted: MutableList<Job>) {
        val inner = tileRange(level, scale, cameraX, cameraY, viewW, viewH, 0)
        val outer = tileRange(level, scale, cameraX, cameraY, viewW, viewH, 1)
        for (ty in outer[1]..outer[3]) for (tx in outer[0]..outer[2]) {
            if (tx in inner[0]..inner[2] && ty in inner[1]..inner[3]) continue
            val key = Key(level.id, tx, ty)
            val tile = tiles[key]
            if (tile == null || tile.dirty) wanted += Job(key, level.scale, level.originX, level.originY)
        }
    }

    private fun nearestLevel(scale: Float): Level? =
        levels.filter { it.tiles > 0 }.minByOrNull { abs(ln(it.scale / scale.toDouble())) }

    private fun newLevel(scale: Float, originX: Double, originY: Double): Level {
        // Few levels: the least recently shown one goes with its tiles.
        while (levels.size >= MAX_LEVELS) dropLevel(levels.minByOrNull { it.lastUsed }!!)
        return Level(nextLevelId++, scale, originX, originY).also { levels += it }
    }

    private fun dropLevel(level: Level) {
        levels.remove(level)
        val iterator = tiles.entries.iterator()
        while (iterator.hasNext()) {
            val (key, tile) = iterator.next()
            if (key.level != level.id) continue
            iterator.remove()
            bytes -= tile.bitmap.byteCount
            recycle(tile.bitmap)
        }
    }

    /** Replaces the render queue with [wanted] (visible tiles first), so tiles scrolled away are never rendered. */
    private fun schedule(wanted: List<Job>) {
        synchronized(lock) {
            queue.clear()
            for (job in wanted) if (job.key !in inFlight) queue += job
            if (queue.isEmpty() || pumping) return
            pumping = true
        }
        executor.execute(::pump)
    }

    private fun pump() {
        val painter = InkStrokePainter()
        while (true) {
            val job: Job
            synchronized(lock) {
                if (queue.isEmpty()) { pumping = false; return }
                job = queue.removeAt(0)
                inFlight += job.key
            }
            val result = try { render(job, painter) } catch (_: OutOfMemoryError) { Result(job.key, null, 0L) }
            post(Runnable { accept(result) })
        }
    }

    private fun render(job: Job, painter: InkStrokePainter): Result {
        val snap = snapshot
        // A level made for another origin is a fallback only; it gets no new tiles.
        if (snap.originX != job.originX || snap.originY != job.originY) return Result(job.key, null, snap.stamp)
        val bitmap = synchronized(pool) { pool.removeFirstOrNull() } ?: Bitmap.createBitmap(tileSize, tileSize, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(0)
        val canvas = Canvas(bitmap)
        val scale = job.scale
        canvas.translate(-job.key.tx * tileSize.toFloat(), -job.key.ty * tileSize.toFloat())
        canvas.scale(scale, scale)
        val side = tileSize / scale.toDouble()
        val left = job.key.tx * side
        val top = job.key.ty * side
        val grid = snap.grid()
        for (index in grid.query(left, top, left + side, top + side)) painter.draw(canvas, snap.strokes[index], snap.width, snap.height)
        rendered += 1
        return Result(job.key, bitmap, snap.stamp)
    }

    private fun accept(result: Result) {
        synchronized(lock) { inFlight -= result.key }
        val bitmap = result.bitmap
        val level = level(result.key.level)
        if (bitmap == null) return
        if (level == null) { recycle(bitmap); return }
        val old = tiles[result.key]
        if (old != null && old.stamp >= result.stamp) { recycle(bitmap); return }
        val tile = Tile(bitmap, result.stamp)
        // A change after the snapshot this tile was drawn from, over this tile: it is drawn again.
        tile.dirty = result.stamp < changesFrom || changes.any { it.stamp > result.stamp && touches(result.key, it) }
        if (old != null) {
            bytes -= old.bitmap.byteCount
            recycle(old.bitmap)
        } else {
            level.tiles += 1
        }
        tile.frame = frame
        tiles[result.key] = tile
        bytes += bitmap.byteCount
        trim()
        onTileReady()
    }

    /** Evicts least recently shown tiles beyond the budget; tiles shown in the latest frame stay. */
    private fun trim() {
        if (bytes <= budgetBytes) return
        val iterator = tiles.entries.iterator()
        while (bytes > budgetBytes && iterator.hasNext()) {
            val (key, tile) = iterator.next()
            if (tile.frame >= frame) continue
            iterator.remove()
            bytes -= tile.bitmap.byteCount
            level(key.level)?.let { it.tiles -= 1 }
            recycle(tile.bitmap)
        }
    }

    private fun recycle(bitmap: Bitmap) {
        // Kept for reuse by the next tile; never Bitmap.recycle(): a frame still on its way may show it.
        synchronized(pool) { if (pool.size < POOL_SIZE && bitmap.width == tileSize && bitmap.height == tileSize) pool.addLast(bitmap) }
    }

    /** Drops the strokes the view draws over the tiles once every tile on screen under them shows them. */
    private fun refreshPending(level: Level, scale: Float, cameraX: Float, cameraY: Float, viewW: Int, viewH: Int) {
        if (pendingStrokes.isEmpty()) return
        val range = tileRange(level, scale, cameraX, cameraY, viewW, viewH, 0)
        for (ty in range[1]..range[3]) for (tx in range[0]..range[2]) {
            // Tiles the change did not touch keep their older stamp; only a missing or dirty tile may lack the strokes.
            val tile = tiles[Key(level.id, tx, ty)] ?: return
            if (tile.dirty) return
        }
        pendingStrokes = emptyList()
    }

    /** True while tiles are queued or being rendered (tests). */
    val busy: Boolean get() = synchronized(lock) { pumping || queue.isNotEmpty() || inFlight.isNotEmpty() }

    /** Drops every tile and level (the view left the window); a later [draw] starts over. */
    fun release() {
        synchronized(lock) { queue.clear() }
        tiles.clear()
        levels.clear()
        bytes = 0
        pendingStrokes = emptyList()
        synchronized(pool) { pool.clear() }
    }

    companion object {
        const val TILE_SIZE = 512
        const val MAX_LEVELS = 3
        private const val MAX_CHANGES = 256
        private const val POOL_SIZE = 6
        private const val MAX_PENDING_STROKES = 64
        private const val MAX_PENDING_POINTS = 50_000

        private val mainHandler by lazy { Handler(Looper.getMainLooper()) }

        /** One render thread for every ink view (one is on screen at a time). */
        val sharedTileExecutor: Executor by lazy {
            Executors.newSingleThreadExecutor { runnable -> Thread(runnable, "ink-tiles").apply { isDaemon = true; priority = Thread.NORM_PRIORITY - 1 } }
        }

        /** An eighth of the heap, at least 24 MB (two screens of tiles) and at most 96 MB. */
        fun defaultTileBudget(): Long = (Runtime.getRuntime().maxMemory() / 8).coerceIn(24L * 1024 * 1024, 96L * 1024 * 1024)
    }
}
