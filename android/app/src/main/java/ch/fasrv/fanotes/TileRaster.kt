package ch.fasrv.fanotes

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.os.Process
import ch.fasrv.fanotes.ink.FILL_BRUSH
import ch.fasrv.fanotes.ink.InkStroke
import java.util.concurrent.Executors

/**
 * Paints one committed stroke the way the paper shows it. The paper's frame draw, the tile cache and the background
 * tile thread all use this one function, so a tile drawn on either thread has the same pixels.
 */
fun paintCommittedStroke(
    canvas: Canvas,
    paint: Paint,
    stroke: InkStroke,
    scale: Float,
    sheetWidth: Double,
    sheetHeight: Double,
    smoothing: Double,
    color: Int,
) {
    if (stroke.pointCount == 0) return
    paint.color = color
    paint.alpha = 255
    if (drawMathFigure(canvas, paint, stroke, scale, sheetWidth, sheetHeight)) return
    if (stroke.symbolId != null) {
        drawArtSymbol(canvas, paint, stroke, scale, sheetWidth, sheetHeight)
        return
    }
    when (stroke.brush) {
        FILL_BRUSH -> drawFillStroke(canvas, paint, stroke, sheetWidth, sheetHeight, scale, color)
        "spray" -> drawSpray(canvas, paint, stroke, scale, sheetWidth, sheetHeight)
        "marker" -> drawMarkerStroke(canvas, paint, stroke, scale, sheetWidth, sheetHeight, smoothing, color)
        "calligraphy" -> drawCalligraphyStroke(canvas, paint, stroke, scale, sheetWidth, sheetHeight, color)
        else -> drawBrushPasses(canvas, paint, stroke, sheetWidth, sheetHeight, scale, smoothing, color)
    }
}

/**
 * The background thread that rasterizes ink tiles ahead of the scroll (see InkSurfaceView.requestTile). One thread
 * for the app, below the UI thread's priority: tiles are prefetch work and must never take the frame's CPU.
 * Strokes are immutable and their lazily cached fields are volatile, so reading them here while the UI thread
 * draws the same strokes is safe; each job gets its own Paint and Canvas.
 */
object TileRaster {
    private val executor = Executors.newSingleThreadExecutor { job ->
        Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
            job.run()
        }, "fanotes-ink-tiles").apply { isDaemon = true }
    }

    fun submit(job: () -> Unit) {
        executor.execute(job)
    }

    /**
     * The tile at page px ([x], [y]) [side] px square at [raster] px per page px, with the strokes at [reach] (indices
     * into [strokes], in document order). Null when memory runs out (the frame draw builds it then, as before).
     */
    fun rasterize(
        strokes: List<InkStroke>,
        reach: IntArray,
        x: Int,
        y: Int,
        raster: Float,
        side: Int,
        sheetWidth: Double,
        sheetHeight: Double,
        smoothing: Double,
        antiAlias: Boolean,
    ): Bitmap? {
        val bitmap = try {
            Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
        } catch (_: OutOfMemoryError) {
            return null
        }
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
        canvas.translate(-x * raster, -y * raster)
        canvas.scale(raster, raster)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            strokeCap = Paint.Cap.ROUND
            isAntiAlias = antiAlias
        }
        var colorText: String? = null
        var color = Color.BLACK
        for (index in reach) {
            val stroke = strokes[index]
            if (stroke.color != colorText) {
                colorText = stroke.color
                color = try {
                    Color.parseColor(stroke.color)
                } catch (_: IllegalArgumentException) {
                    Color.BLACK
                }
            }
            paintCommittedStroke(canvas, paint, stroke, 1f, sheetWidth, sheetHeight, smoothing, color)
        }
        return bitmap
    }
}
