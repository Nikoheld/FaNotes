package ch.fasrv.fanotes.companion

import android.graphics.Bitmap
import android.graphics.Paint
import android.graphics.RectF
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.ink.InkDocument
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Pure geometry of the handwriting in the read view ("Lesen"). The ink block is the column width times the reader's
 * one zoom wide (centred when narrower, panned sideways when wider), split into [TILE]-px bands that are list items,
 * and drawn from [TILE]-px tiles rendered at the block's own pixel size, so it is sharp at every zoom while only the
 * visible tiles live in memory. Unit-tested without a device.
 */
object InkReadMath {
    /** Edge of one tile and height of one band, in pixels. */
    const val TILE = 256

    /** Bytes of the tile cache: an eighth of the heap, at least 16 MB and at most 32 MB. */
    fun tileBudget(maxMemory: Long): Long = (maxMemory / 8).coerceIn(16L * 1024 * 1024, 32L * 1024 * 1024)

    /** Sheet height over width, clamped the way [rasterizeInkPage] clamps it. */
    fun ratio(sourceWidth: Double, sourceHeight: Double): Double {
        val r = sourceHeight / sourceWidth.coerceAtLeast(1.0)
        return if (r.isFinite()) r.coerceIn(0.05, 400.0) else 1.0
    }

    /** The ink block at one zoom: its size, its left edge in the column (when narrower), the largest pan, the bands. */
    data class Block(val width: Int, val height: Int, val left: Float, val maxPan: Float, val bands: Int) {
        /** Height of band [index]: [TILE], the last one the rest. */
        fun bandHeight(index: Int): Int = (height - index * TILE).coerceIn(0, TILE)
    }

    fun block(column: Int, zoom: Float, ratio: Double): Block {
        val col = column.coerceAtLeast(1)
        val width = (col * ReaderZoomMath.clampText(zoom)).roundToInt().coerceAtLeast(1)
        val height = (width * ratio).roundToInt().coerceAtLeast(1)
        return Block(width, height, max(0f, (col - width) / 2f), ReaderZoomMath.maxPan(col.toFloat(), width / col.toFloat()), (height + TILE - 1) / TILE)
    }

    /** Height of the sheet drawn [levelWidth] px wide. Equal to [Block.height] when the level is the block's width. */
    fun levelHeight(levelWidth: Int, ratio: Double): Int = (levelWidth * ratio).roundToInt().coerceAtLeast(1)

    /** Pixels of tile [index] along an edge [size] px long: [TILE], the last one the rest, 0 past the end. */
    fun tileSize(index: Int, size: Int): Int = (size - index * TILE).coerceIn(0, TILE)

    /** Bytes of the tiles that cover a visible [w] x [h] px part of a level, with one tile of overhang each way. */
    fun visibleTileBytes(w: Int, h: Int): Long = (w.toLong() + TILE) * (h.toLong() + TILE) * 4L

    /**
     * The width the tiles of [block] are rendered at: the block's own width (one tile pixel per screen pixel), unless
     * the tiles covering a [viewportW] x [viewportH] window would not fit in [budget] bytes; then narrower (and drawn
     * scaled up), so the visible tiles always fit and never evict each other.
     */
    fun levelWidth(block: Block, viewportW: Int, viewportH: Int, budget: Long, ratio: Double): Int {
        var level = block.width
        while (level > 64) {
            val f = level.toDouble() / block.width
            val w = min(level, ceil(viewportW * f).toInt())
            val h = min(levelHeight(level, ratio), ceil(viewportH * f).toInt())
            if (visibleTileBytes(w, h) <= budget) break
            level = (level * 0.9).toInt()
        }
        return level
    }

    /** Tiles are only worth it when they are sharper than the one-bitmap preview ([baseWidth] px wide, null: none). */
    fun useTiles(levelWidth: Int, baseWidth: Int?): Boolean = baseWidth == null || levelWidth > baseWidth

    /** Tile indices along one axis covering display px [from] until [to] of a level [levelSize] px long, [factor] level px per display px. */
    fun tileSpan(from: Float, to: Float, factor: Float, levelSize: Int): IntRange {
        if (to <= from || levelSize <= 0) return IntRange.EMPTY
        val first = floor(from * factor / TILE).toInt().coerceAtLeast(0)
        val last = min(ceil(to * factor / TILE).toInt() - 1, (levelSize - 1) / TILE)
        return first..last
    }

    /**
     * The pan after the block changed from [old] to [new], keeping the ink that was under [focalStart] (x from the
     * column's left) under [focalEnd]. Clamped to the new block's range.
     */
    fun refocusPan(pan: Float, focalStart: Float, focalEnd: Float, old: Block, new: Block): Float =
        ReaderZoomMath.refocus(pan - old.left, focalStart, focalEnd - new.left, new.width / old.width.toFloat(), new.maxPan)

    /**
     * The band and the offset into it to scroll to so the ink at [inkY] (block px of a block [oldHeight] tall) sits
     * [focal] px below the top of the list's content area in the [new] block. Null when that would put the top of the
     * block below the top of the list (the text above it decides then).
     */
    fun anchorScroll(inkY: Float, oldHeight: Int, new: Block, focal: Float): Pair<Int, Int>? {
        val top = inkY * new.height / oldHeight.coerceAtLeast(1) - focal
        if (top < 0f) return null
        val band = min((top / TILE).toInt(), new.bands - 1)
        return band to (top - band * TILE).roundToInt().coerceAtLeast(0)
    }
}

/**
 * The tiles of one note's handwriting at the current [level]: [render]ed one at a time off the main thread, newest
 * request first, kept within [budget] bytes (least recently drawn dropped first).
 *
 * Safe from any thread. The bands draw (and ask for tiles) on the main thread while [run] takes requests and stores
 * tiles on whatever thread its caller's dispatcher resumes it on, so every access to the two maps, the byte count and
 * the level holds [lock]. Even a [get] changes the tile map: it is kept in drawing order. Rendering and the snapshot
 * state writes happen outside the lock, so drawing never waits for a tile.
 */
internal class InkReadTiles(val budget: Long, private val render: (level: Int, tx: Int, ty: Int) -> Bitmap?) {
    data class Key(val level: Int, val tx: Int, val ty: Int)

    private val lock = Any()
    private val tiles = LinkedHashMap<Key, Bitmap>(64, 0.75f, true)
    private val pending = LinkedHashMap<Key, Int>()
    private var storedBytes = 0L
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private val ticks = AtomicInteger()

    /** Changes whenever a tile arrives or the level changes; the bands read it while drawing. */
    var version by mutableIntStateOf(0); private set
    /** Width the tiles are rendered at now; 0 before the first. */
    @Volatile var level = 0; private set
    /** The previous level, whose tiles stand in until the new ones arrive. */
    @Volatile var fallback = 0; private set

    /** Bytes of the stored tiles, at most [budget] (unless a single tile is larger). */
    val bytes: Long get() = synchronized(lock) { storedBytes }

    /** The stored tiles, for tests. */
    internal fun stored(): Map<Key, Bitmap> = synchronized(lock) { LinkedHashMap(tiles) }

    fun get(key: Key): Bitmap? = synchronized(lock) { tiles[key] }

    /** Asks for a tile of the current level, on behalf of band [band]. Safe to call while drawing. */
    fun request(key: Key, band: Int) {
        synchronized(lock) {
            if (key.level != level || key in tiles || key in pending) return
            pending[key] = band
        }
        wake.trySend(Unit)
    }

    /** Band [band] left the screen: its tiles that are not rendered yet are no longer wanted. */
    fun forget(band: Int) { synchronized(lock) { pending.values.removeAll { it == band } } }

    fun setLevel(next: Int) {
        synchronized(lock) {
            if (next == level) return
            fallback = level
            level = next
            pending.clear()
        }
        changed()
    }

    suspend fun run() {
        while (true) {
            wake.receive()
            while (true) {
                val key = takeNewest() ?: break
                val bitmap = withContext(Dispatchers.Default) { render(key.level, key.tx, key.ty) }
                if (bitmap != null) put(key, bitmap)
                changed()
            }
        }
    }

    /** A number never used before, so each change redraws the bands even when two threads report one at once. */
    private fun changed() { version = ticks.incrementAndGet() }

    /** Takes the newest request that is still wanted; null when there is none. */
    private fun takeNewest(): Key? = synchronized(lock) {
        while (pending.isNotEmpty()) {
            val key = pending.keys.last()
            pending.remove(key)
            if (key.level == level && key !in tiles) return key
        }
        null
    }

    /** Stores [bitmap] unless the level moved on while it rendered, then drops the least recently drawn over budget. */
    private fun put(key: Key, bitmap: Bitmap): Unit = synchronized(lock) {
        if (key.level != level) return
        tiles.put(key, bitmap)?.let { storedBytes -= it.byteCount }
        storedBytes += bitmap.byteCount
        val entries = tiles.entries.iterator()
        while (storedBytes > budget && tiles.size > 1 && entries.hasNext()) {
            val eldest = entries.next()
            if (eldest.key == key) continue
            storedBytes -= eldest.value.byteCount
            entries.remove()
        }
    }
}

/** Pan, pinch and the vertical anchor of the read view's ink block, shared by the pinch handler and the bands. */
@Stable
internal class InkReadState {
    var pan by mutableFloatStateOf(0f)
    var pinching by mutableStateOf(false)

    /** The ink point a zoom keeps in place: block px [inkY] of a block [height] tall; the index of band 0. */
    class Anchor(val inkY: Float, val height: Int, val bandStart: Int)

    /** The ink under [focalY] (px from the list's top edge) in [block], from the list's last layout; null when no band is there. */
    fun anchorAt(focalY: Float, list: LazyListState, block: InkReadMath.Block?): Anchor? {
        if (block == null) return null
        val info = list.layoutInfo
        val y = focalY + info.viewportStartOffset
        for (item in info.visibleItemsInfo) {
            val band = inkBandIndex(item.key) ?: continue
            if (y >= item.offset && y < item.offset + item.size) return Anchor(band * InkReadMath.TILE + (y - item.offset), block.height, item.index - band)
        }
        return null
    }

    /**
     * Moves from [old] to [new] about a focal point that went from [from] to [to] (x from the column's left, y from the
     * list's top edge): the pan keeps the ink under the fingers, and with an [anchor] the list scrolls so the anchored
     * ink stays under them too, in the same frame as the new layout.
     */
    fun refocus(old: InkReadMath.Block?, new: InkReadMath.Block?, fromX: Float, toX: Float, toY: Float, anchor: Anchor?, list: LazyListState) {
        if (old == null || new == null) return
        pan = InkReadMath.refocusPan(pan, fromX, toX, old, new)
        if (anchor == null) return
        val focal = toY + list.layoutInfo.viewportStartOffset
        InkReadMath.anchorScroll(anchor.inkY, anchor.height, new, focal)?.let { (band, offset) -> list.requestScrollToItem(anchor.bandStart + band, offset) }
    }
}

internal fun inkBandKey(index: Int): String = "inkband:$index"
internal fun inkBandIndex(key: Any): Int? = (key as? String)?.takeIf { it.startsWith("inkband:") }?.removePrefix("inkband:")?.toIntOrNull()

private val tilePaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)

/**
 * One [InkReadMath.TILE]-px band of the ink block: paper, then the tiles of the current level, then for a tile not
 * rendered yet the previous level's tiles or the one-bitmap preview, scaled (briefly blurry). One finger pans it
 * sideways when the block is wider than the column; a tap opens the canvas ([onOpen], null when read-only).
 */
@Composable
internal fun InkBand(index: Int, block: InkReadMath.Block, state: InkReadState, base: Bitmap?, tiles: InkReadTiles, tiled: Boolean, paper: Color, label: String, onOpen: (() -> Unit)?) {
    val height = block.bandHeight(index)
    val current by rememberUpdatedState(block)
    DisposableEffect(tiles, index) { onDispose { tiles.forget(index) } }
    val drag = rememberDraggableState { delta -> state.pan = (state.pan - delta).coerceIn(0f, current.maxPan) }
    Box(
        Modifier.fillMaxWidth()
            .layout { measurable, constraints ->
                val width = constraints.maxWidth
                val placeable = measurable.measure(Constraints.fixed(width, height))
                layout(width, height) { placeable.place(0, 0) }
            }
            .clipToBounds()
            .then(if (index == 0) Modifier.semantics { contentDescription = label } else Modifier.clearAndSetSemantics { })
            .draggable(drag, Orientation.Horizontal, enabled = block.maxPan > 0f && !state.pinching)
            .then(if (onOpen != null) Modifier.clickable(role = Role.Button, onClick = onOpen) else Modifier)
            .drawBehind {
                val dx = (block.left - state.pan.coerceIn(0f, block.maxPan)).roundToInt().toFloat()
                val bandTop = index.toFloat() * InkReadMath.TILE
                drawRect(paper, Offset(dx, 0f), Size(block.width.toFloat(), height.toFloat()))
                // The visible part of this band, in block px.
                val region = RectF(max(0f, -dx), bandTop, min(block.width.toFloat(), size.width - dx), bandTop + height)
                if (region.width() <= 0f) return@drawBehind
                @Suppress("UNUSED_VARIABLE") val tick = tiles.version
                drawIntoCanvas { canvas ->
                    val native = canvas.nativeCanvas
                    native.save()
                    native.translate(dx, -bandTop)
                    native.clipRect(region)
                    if (tiled && tiles.level > 0) drawTiles(native, block, tiles, base, region, index)
                    else drawBase(native, block, base)
                    native.restore()
                }
            },
    )
}

/** The one-bitmap preview scaled to the block. */
private fun drawBase(canvas: android.graphics.Canvas, block: InkReadMath.Block, base: Bitmap?) {
    if (base == null || base.width <= 0) return
    val f = block.width / base.width.toFloat()
    canvas.save()
    canvas.scale(f, f)
    canvas.drawBitmap(base, 0f, 0f, tilePaint)
    canvas.restore()
}

private fun drawTiles(canvas: android.graphics.Canvas, block: InkReadMath.Block, tiles: InkReadTiles, base: Bitmap?, region: RectF, band: Int) {
    val ratio = block.height.toDouble() / block.width
    drawLevel(canvas, block, tiles, tiles.level, ratio, region) { key, dst ->
        tiles.request(key, band)
        canvas.save()
        canvas.clipRect(dst)
        val fallback = tiles.fallback
        if (fallback > 0) drawLevel(canvas, block, tiles, fallback, ratio, RectF(dst).apply { intersect(region) }) { _, hole ->
            canvas.save(); canvas.clipRect(hole); drawBase(canvas, block, base); canvas.restore()
        } else drawBase(canvas, block, base)
        canvas.restore()
    }
}

/** Draws the tiles of [level] over [region] (block px); [missing] for each one not rendered. */
private fun drawLevel(canvas: android.graphics.Canvas, block: InkReadMath.Block, tiles: InkReadTiles, level: Int, ratio: Double, region: RectF, missing: (InkReadTiles.Key, RectF) -> Unit) {
    val factor = level / block.width.toFloat()
    val levelHeight = InkReadMath.levelHeight(level, ratio)
    val f = 1f / factor
    for (ty in InkReadMath.tileSpan(region.top, region.bottom, factor, levelHeight)) {
        for (tx in InkReadMath.tileSpan(region.left, region.right, factor, level)) {
            val key = InkReadTiles.Key(level, tx, ty)
            val x = tx * InkReadMath.TILE; val y = ty * InkReadMath.TILE
            val dst = RectF(x * f, y * f, (x + InkReadMath.tileSize(tx, level)) * f, (y + InkReadMath.tileSize(ty, levelHeight)) * f)
            val bitmap = tiles.get(key)
            if (bitmap != null) canvas.drawBitmap(bitmap, null, dst, tilePaint) else missing(key, dst)
        }
    }
}

/** Painter and tiles of [document] for the read view; rendered on demand. */
internal fun inkReadTiles(document: InkDocument, boxes: List<NoteTextField>): InkReadTiles =
    InkReadTiles(InkReadMath.tileBudget(Runtime.getRuntime().maxMemory()), InkSheetPainter(document, boxes)::tile)
