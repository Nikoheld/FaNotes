package ch.fasrv.fanotes.companion

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.util.LruCache
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.PdfInkPage
import ch.fasrv.fanotes.ink.StrokeGrid
import ch.fasrv.fanotes.ink.pressureWidth
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.max

/** Decoded images and ink list thumbnails. Previews never redraw every stroke on the UI thread. */
object CompanionImageCache {
    private val bitmaps = object : LruCache<String, Bitmap>(12 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount.coerceAtLeast(1)
    }

    fun ink(key: String, width: Int, height: Int): Bitmap? =
        synchronized(bitmaps) { bitmaps.get("ink:$key:${width}x$height") }

    fun putInk(key: String, width: Int, height: Int, bitmap: Bitmap) {
        synchronized(bitmaps) { bitmaps.put("ink:$key:${width}x$height", bitmap) }
    }

    /** Drops the list thumbnails (not the decoded photos) so a note that opens has the most room. */
    fun clearInk() {
        synchronized(bitmaps) { bitmaps.snapshot().keys.filter { it.startsWith("ink:") }.forEach { bitmaps.remove(it) } }
    }

    fun image(path: String, modifiedAt: Long): Bitmap? =
        synchronized(bitmaps) { bitmaps.get("img:$path:$modifiedAt") }

    fun putImage(path: String, modifiedAt: Long, bitmap: Bitmap) {
        synchronized(bitmaps) { bitmaps.put("img:$path:$modifiedAt", bitmap) }
    }
}

suspend fun rasterizeInkThumbnail(document: InkDocument, widthPx: Int, heightPx: Int): Bitmap = withContext(Dispatchers.Default) {
    val width = widthPx.coerceAtLeast(1)
    val height = heightPx.coerceAtLeast(1)
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val scale = width / document.sourceWidth.toFloat().coerceAtLeast(1f)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    document.strokes.take(400).forEach { stroke -> drawThumbnailStroke(canvas, document, stroke, scale, paint) }
    bitmap
}

suspend fun decodeNoteImage(file: File): Bitmap? = withContext(Dispatchers.IO) {
    val cached = CompanionImageCache.image(file.path, file.lastModified())
    if (cached != null) return@withContext cached
    val bitmap = runCatching {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, options)
        var sample = 1
        while (options.outWidth / sample > 1600 || options.outHeight / sample > 2400) sample *= 2
        BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
    }.getOrNull()
    if (bitmap != null) CompanionImageCache.putImage(file.path, file.lastModified(), bitmap)
    bitmap
}

private fun drawThumbnailStroke(canvas: Canvas, document: InkDocument, stroke: InkStroke, scale: Float, paint: Paint) =
    drawInkStroke(canvas, document, stroke, scale, scale, 0.0, paint, maxSegments = 200)

/** Parsed stroke colours, shared by every thread that draws ink into a bitmap (thumbnails, PDF pages). */
private val inkColors = java.util.concurrent.ConcurrentHashMap<String, Int>()

/** [android.graphics.Color.parseColor] of [value], parsed once; an unreadable colour is the default pen colour. */
internal fun inkColor(value: String): Int = inkColors[value] ?: run {
    val parsed = runCatching { android.graphics.Color.parseColor(value) }.getOrDefault(0xFF202333.toInt())
    if (inkColors.size < 4096) inkColors[value] = parsed
    parsed
}

/**
 * Draws one stroke. Ink x runs 0..[InkDocument.sourceWidth], is shifted left by [offsetX] ink units and multiplied by
 * [scaleX]; ink y is shifted up by [offsetY] ink units and multiplied by [scaleY]. A thumbnail passes a [maxSegments]
 * limit, a page of a PDF draws every segment (0).
 */
internal fun drawInkStroke(canvas: Canvas, document: InkDocument, stroke: InkStroke, scaleX: Float, scaleY: Float, offsetY: Double, paint: Paint, maxSegments: Int, offsetX: Double = 0.0) {
    val count = stroke.pointCount
    if (count == 0) return
    paint.style = Paint.Style.STROKE
    paint.color = inkColor(stroke.color)
    paint.alpha = (inkStrokeAlpha(stroke) * 255).toInt().coerceIn(0, 255)
    if (stroke.brush == ch.fasrv.fanotes.ink.FILL_BRUSH) {
        // A fill: one closed even-odd path, painted without an outline.
        if (count < 3) return
        val fill = android.graphics.Path()
        fill.fillType = android.graphics.Path.FillType.EVEN_ODD
        fill.moveTo(((stroke.x(0) * document.sourceWidth - offsetX) * scaleX).toFloat(), ((stroke.y(0) * document.sourceHeight - offsetY) * scaleY).toFloat())
        for (i in 1 until count) fill.lineTo(((stroke.x(i) * document.sourceWidth - offsetX) * scaleX).toFloat(), ((stroke.y(i) * document.sourceHeight - offsetY) * scaleY).toFloat())
        fill.close()
        paint.style = Paint.Style.FILL
        canvas.drawPath(fill, paint)
        paint.style = Paint.Style.STROKE
        return
    }
    if (isHighlighterStroke(stroke) && count > 1 && maxSegments == 0) {
        // Translucent and flat-ended, one path so its own overlaps never darken (as the tiles draw it).
        val path = android.graphics.Path()
        path.moveTo(((stroke.x(0) * document.sourceWidth - offsetX) * scaleX).toFloat(), ((stroke.y(0) * document.sourceHeight - offsetY) * scaleY).toFloat())
        for (i in 1 until count) path.lineTo(((stroke.x(i) * document.sourceWidth - offsetX) * scaleX).toFloat(), ((stroke.y(i) * document.sourceHeight - offsetY) * scaleY).toFloat())
        paint.strokeWidth = (stroke.baseWidth * scaleX).toFloat().coerceAtLeast(0.6f)
        paint.strokeCap = Paint.Cap.BUTT
        canvas.drawPath(path, paint)
        paint.strokeCap = Paint.Cap.ROUND
        return
    }
    val stride = if (maxSegments > 0) (count / maxSegments).coerceAtLeast(1) else 1
    fun px(x: Double) = ((x * document.sourceWidth - offsetX) * scaleX).toFloat()
    fun py(y: Double) = ((y * document.sourceHeight - offsetY) * scaleY).toFloat()
    var i = stride
    while (i < count) {
        paint.strokeWidth = (pressureWidth(stroke.baseWidth, stroke.pressure(i), stroke.pressureEnabled) * scaleX).toFloat().coerceAtLeast(0.6f)
        canvas.drawLine(px(stroke.x(i - stride)), py(stroke.y(i - stride)), px(stroke.x(i)), py(stroke.y(i)), paint)
        i += stride
    }
    if (count == 1) {
        paint.style = Paint.Style.FILL
        canvas.drawCircle(px(stroke.x(0)), py(stroke.y(0)), max(1f, (stroke.baseWidth * scaleX).toFloat() / 2), paint)
        paint.style = Paint.Style.STROKE
    }
}

/**
 * Draws the strokes of [document] that lie on [page] (see [ch.fasrv.fanotes.ink.desktopPdfInkPages]) into [bitmap],
 * which holds that page rendered at any resolution.
 */
fun drawInkOnPdfPage(bitmap: Bitmap, document: InkDocument, page: PdfInkPage) {
    if (document.strokes.isEmpty() || page.height <= 0.0 || page.width <= 0.0) return
    val canvas = Canvas(bitmap)
    val scaleX = bitmap.width / page.width.toFloat()
    val scaleY = bitmap.height / page.height.toFloat()
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    val bottom = page.top + page.height
    // Only the strokes the grid files near this page are looked at (in their drawing order); the test below is the
    // same as before, so the same strokes are drawn.
    val strokes = document.strokes
    val grid = pdfInkGrid(document)
    for (index in grid.query(-Double.MAX_VALUE, page.top, Double.MAX_VALUE, bottom)) {
        val stroke = strokes[index]
        var low = Double.MAX_VALUE
        var high = -Double.MAX_VALUE
        val box = stroke.bounds()
        if (!box[1].isNaN()) {
            // The stroke's stored bounds (no walk); the walk only for a coordinate that is no finite number.
            low = box[1] * document.sourceHeight
            high = box[3] * document.sourceHeight
        } else {
            for (i in 0 until stroke.pointCount) { val y = stroke.y(i) * document.sourceHeight; if (y < low) low = y; if (y > high) high = y }
        }
        val margin = stroke.baseWidth * 2
        if (stroke.pointCount > 0 && high + margin >= page.top && low - margin <= bottom) {
            drawInkStroke(canvas, document, stroke, scaleX, scaleY, page.top, paint, maxSegments = 0, offsetX = page.left)
        }
    }
}

/** The grid of the last document whose ink was drawn on PDF pages; every page of one render pass shares it. */
private object PdfInkGridCache {
    var strokes: List<InkStroke>? = null
    var width = 0.0
    var height = 0.0
    var grid: StrokeGrid? = null
}

/**
 * The [StrokeGrid] of [document]'s strokes, padded by at least the reach [drawInkOnPdfPage] tests with (twice the
 * base width), so a query for a page returns every stroke that test can accept.
 */
internal fun pdfInkGrid(document: InkDocument): StrokeGrid = synchronized(PdfInkGridCache) {
    val cache = PdfInkGridCache
    val known = cache.grid
    if (known != null && cache.strokes === document.strokes && cache.width == document.sourceWidth && cache.height == document.sourceHeight) return known
    val grid = StrokeGrid.build(document.strokes, document.sourceWidth, document.sourceHeight, pad = { stroke ->
        val reach = stroke.baseWidth * 2
        (if (reach.isFinite()) kotlin.math.abs(reach) else 0.0) + 1.0
    })
    cache.strokes = document.strokes
    cache.width = document.sourceWidth
    cache.height = document.sourceHeight
    cache.grid = grid
    grid
}

/**
 * The whole page of [document] for the read view, [widthPx] wide, shrunk so the bitmap stays within [maxBytes]
 * (a long handwritten page would otherwise need a bitmap many screens tall). Null when even that does not fit.
 */
suspend fun rasterizeInkPage(document: InkDocument, widthPx: Int, maxBytes: Long = 16L * 1024 * 1024, boxes: List<ch.fasrv.fanotes.desk.NoteTextField> = emptyList()): Bitmap? = withContext(Dispatchers.Default) {
    val ratio = (document.sourceHeight / document.sourceWidth.coerceAtLeast(1.0)).coerceIn(0.05, 400.0)
    var width = widthPx.coerceAtLeast(1)
    while (width > 64 && width.toLong() * (width * ratio).toLong() * 4L > maxBytes) width = (width * 0.8).toInt()
    val height = (width * ratio).toInt().coerceIn(1, 32_000)
    try {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        InkSheetPainter(document, boxes).draw(Canvas(bitmap), inkSheetScale(document, width), 0.0, 0.0, width, height, cull = false)
        bitmap
    } catch (_: OutOfMemoryError) { null }
}

/** Bitmap px per sheet px when the sheet of [document] is drawn [widthPx] wide. */
internal fun inkSheetScale(document: InkDocument, widthPx: Int): Float = widthPx / document.sourceWidth.toFloat().coerceAtLeast(1f)

/**
 * Draws a note sheet's strokes and, over them, its text boxes (where the desktop shows them on the sheet) into any
 * region at any scale. The 1x read preview and every zoomed tile of the read view go through [draw], so strokes and
 * boxes share one mapping at every zoom. Read only: it never changes [document]. Not thread-safe; one caller at a time.
 */
internal class InkSheetPainter(val document: InkDocument, private val boxes: List<ch.fasrv.fanotes.desk.NoteTextField>) {
    private val grid by lazy { StrokeGrid.build(document.strokes, document.sourceWidth, document.sourceHeight) }
    private val text = TextBoxPainter()
    /** The handwriting sections of the sheet (bands, titles, collapsed pills); empty on a sheet without any. */
    private val bands: List<SectionBand> by lazy { sectionBands(document) }
    private val sectionPainter by lazy { SectionPainter() }
    private class Placed(val field: ch.fasrv.fanotes.desk.NoteTextField, val box: ch.fasrv.fanotes.desk.NoteTextFieldBox, val layout: TextBoxPainter.BoxLayout)
    private val placed: List<Placed> by lazy {
        if (boxes.isEmpty()) emptyList() else {
            val surface = ch.fasrv.fanotes.desk.NoteTextFieldSurface.sheet(document.sourceWidth, document.sourceHeight)
            boxes.mapNotNull { field ->
                val box = surface.box(field) ?: return@mapNotNull null
                Placed(field, box, text.layout(field, box.width.toFloat(), box.fontPx.toFloat(), (ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_MIN_HEIGHT_EM * box.fontPx).toFloat()))
            }
        }
    }

    /**
     * Draws the sheet at [scale] (bitmap px per sheet px) with the scaled point ([originX], [originY]) at the canvas
     * origin. With [cull], only strokes and boxes that can reach the [width] x [height] region are drawn (the same
     * pixels: the rest would land outside it); without, every stroke is drawn, as the whole-page preview always did.
     */
    fun draw(canvas: Canvas, scale: Float, originX: Double, originY: Double, width: Int, height: Int, cull: Boolean) {
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
        val offsetX = originX / scale
        val offsetY = originY / scale
        // The region in sheet px, grown by two bitmap px for antialiasing (the grid already pads by the ribbon width).
        val margin = 2.0 / scale
        val left = offsetX - margin; val top = offsetY - margin
        val right = offsetX + width / scale + margin; val bottom = offsetY + height / scale + margin
        val strokes = document.strokes
        // Section bands lie under the ink; their titles and chevrons over it. No chrome in the read view.
        if (bands.isNotEmpty()) {
            canvas.save()
            canvas.translate(-originX.toFloat(), -originY.toFloat())
            canvas.scale(scale, scale)
            sectionPainter.drawReader(canvas, bands, document.sourceWidth, scale, top.toFloat(), bottom.toFloat(), over = false)
            canvas.restore()
        }
        if (cull) {
            for (index in grid.query(left, top, right, bottom)) drawInkStroke(canvas, document, strokes[index], scale, scale, offsetY, paint, maxSegments = 0, offsetX = offsetX)
        } else {
            strokes.forEach { stroke -> drawInkStroke(canvas, document, stroke, scale, scale, offsetY, paint, maxSegments = 0, offsetX = offsetX) }
        }
        if (bands.isNotEmpty()) {
            canvas.save()
            canvas.translate(-originX.toFloat(), -originY.toFloat())
            canvas.scale(scale, scale)
            sectionPainter.drawReader(canvas, bands, document.sourceWidth, scale, top.toFloat(), bottom.toFloat(), over = true)
            canvas.restore()
        }
        if (boxes.isEmpty()) return
        canvas.save()
        canvas.translate(-originX.toFloat(), -originY.toFloat())
        canvas.scale(scale, scale)
        for (item in placed) {
            val box = item.box
            if (cull) {
                val reach = box.fontPx + margin
                if (box.left + item.layout.width + reach < left || box.left - reach > right || box.top + item.layout.height + reach < top || box.top - reach > bottom) continue
            }
            text.draw(canvas, item.layout, item.field, box.left.toFloat(), box.top.toFloat(), 1f / scale, "", box.fontPx.toFloat())
        }
        canvas.restore()
    }

    /**
     * Tile ([tx], [ty]) of the sheet drawn [levelWidth] px wide ([InkReadMath.TILE] px square, smaller at the right
     * and bottom edges). Null outside the sheet or when memory runs out.
     */
    fun tile(levelWidth: Int, tx: Int, ty: Int): Bitmap? {
        val levelHeight = InkReadMath.levelHeight(levelWidth, InkReadMath.ratio(document.sourceWidth, document.sourceHeight))
        val w = InkReadMath.tileSize(tx, levelWidth)
        val h = InkReadMath.tileSize(ty, levelHeight)
        if (w <= 0 || h <= 0) return null
        return try {
            val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            draw(Canvas(bitmap), inkSheetScale(document, levelWidth), tx.toDouble() * InkReadMath.TILE, ty.toDouble() * InkReadMath.TILE, w, h, cull = true)
            bitmap
        } catch (_: OutOfMemoryError) { null }
    }
}

/** The power-of-two `inSampleSize` that brings an image of [width] x [height] within [maxSide] pixels on its longest side and [maxBytes] of ARGB_8888. */
fun imageSampleSize(width: Int, height: Int, maxSide: Int = 4096, maxBytes: Long = 24L * 1024 * 1024): Int {
    if (width <= 0 || height <= 0) return 1
    var sample = 1
    while ((max(width, height) / sample > maxSide || (width / sample).toLong() * (height / sample) * 4L > maxBytes) && sample < 1 shl 16) sample *= 2
    return sample
}

/** A list thumbnail of an image file, sampled down while decoding and cached like the ink thumbnails. Null when it cannot be decoded. */
suspend fun decodeFileThumbnail(file: File, widthPx: Int, heightPx: Int): Bitmap? = withContext(Dispatchers.IO) {
    val key = "thumb:${file.path}:${widthPx}x$heightPx"
    val modified = file.lastModified()
    CompanionImageCache.image(key, modified)?.let { return@withContext it }
    try {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        var sample = 1
        // Keep at least the tile size, so the crop stays sharp.
        while (bounds.outWidth / (sample * 2) >= widthPx && bounds.outHeight / (sample * 2) >= heightPx) sample *= 2
        val decoded = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = max(sample, imageSampleSize(bounds.outWidth, bounds.outHeight)) })
        decoded?.also { CompanionImageCache.putImage(key, modified, it) }
    } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }
}

/** Most strokes and points a list thumbnail draws; [reduceForThumbnail] keeps no more. */
private const val THUMBNAIL_STROKES = 400
private const val THUMBNAIL_POINTS_PER_STROKE = 200
private const val THUMBNAIL_POINT_BUDGET = 12_000

/**
 * What [rasterizeInkThumbnail] draws of [document] and nothing else: the first 400 strokes, each with its points
 * thinned to at most 200 (and about 12000 in all), no extras. A cached preview holds this, never the whole document.
 */
fun reduceForThumbnail(document: InkDocument): InkDocument {
    val strokes = document.strokes.take(THUMBNAIL_STROKES)
    val perStroke = minOf(THUMBNAIL_POINTS_PER_STROKE, maxOf(8, THUMBNAIL_POINT_BUDGET / strokes.size.coerceAtLeast(1)))
    val reduced = strokes.map { stroke ->
        val count = stroke.pointCount
        // A short stroke keeps its own point block (shared, nothing copied); a long one is thinned through the index
        // accessors in even steps, always ending on the last point.
        val kept = if (count <= perStroke) stroke.points else List(perStroke) { i -> stroke.point((i.toLong() * (count - 1) / (perStroke - 1)).toInt()) }
        stroke.copy(points = kept, figurePaths = emptyList())
    }
    return document.copy(strokes = reduced, extras = ch.fasrv.fanotes.json.JsonValue.Obj())
}
