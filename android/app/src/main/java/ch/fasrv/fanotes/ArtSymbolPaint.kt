package ch.fasrv.fanotes

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import androidx.core.graphics.PathParser
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.artSymbol
import ch.fasrv.fanotes.ink.figureStampStrokeWidth
import ch.fasrv.fanotes.ink.pressureWidth
import ch.fasrv.fanotes.ink.sprayDots

/** Parsed figure paths, shared by every tile that draws them; a malformed one is remembered as null. */
private val figurePaths = object : LinkedHashMap<String, Path?>(64, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Path?>?) = size > 512
}
private val noPath = Path()

/**
 * Path data from a synced stroke: an older client, a hand edit or a damaged file can hold text the parser rejects
 * (it throws). That figure is skipped; it must not end the app on every open of the note (A-27).
 */
internal fun figurePath(data: String): Path? {
    synchronized(figurePaths) { figurePaths[data]?.let { return it.takeIf { path -> path !== noPath } } }
    val parsed = runCatching { PathParser.createPathFromPathData(data) }.getOrNull()
    synchronized(figurePaths) { figurePaths[data] = parsed ?: noPath }
    return parsed
}

/**
 * Strokes a math figure stored as 24×24 paths. Line thickness is page units
 * and does not follow the stamp size. Returns false when this stroke is not a figure.
 */
fun drawMathFigure(canvas: Canvas, paint: Paint, stroke: InkStroke, scale: Float, sourceWidth: Double, sourceHeight: Double): Boolean {
    if (stroke.figurePaths.isEmpty()) return false
    if (stroke.pointCount == 0) return false
    val previousStyle = paint.style
    val previousAlpha = paint.alpha
    val previousWidth = paint.strokeWidth
    val previousCap = paint.strokeCap
    val previousJoin = paint.strokeJoin
    val symbolScale = (stroke.baseWidth * scale / 24.0).toFloat().coerceAtLeast(0.01f)
    canvas.save()
    canvas.translate((stroke.x(0) * sourceWidth * scale).toFloat(), (stroke.y(0) * sourceHeight * scale).toFloat())
    canvas.rotate(stroke.symbolRotation.toFloat())
    canvas.scale(symbolScale, symbolScale)
    canvas.translate(-12f, -12f)
    paint.style = Paint.Style.STROKE
    paint.alpha = ((stroke.opacity ?: 1.0) * 255.0).toInt().coerceIn(0, 255)
    paint.strokeWidth = figureStampStrokeWidth(stroke.baseWidth, stroke.figureLineWidth).toFloat()
    paint.strokeCap = Paint.Cap.ROUND
    paint.strokeJoin = Paint.Join.ROUND
    for (data in stroke.figurePaths) {
        val path = figurePath(data) ?: continue
        canvas.drawPath(path, paint)
    }
    canvas.restore()
    paint.style = previousStyle
    paint.alpha = previousAlpha
    paint.strokeWidth = previousWidth
    paint.strokeCap = previousCap
    paint.strokeJoin = previousJoin
    return true
}

/** Strokes a desktop art symbol in the 24×24 icon space, scaled by the stroke width. */
fun drawArtSymbol(canvas: Canvas, paint: Paint, stroke: InkStroke, scale: Float, sourceWidth: Double, sourceHeight: Double) {
    val symbol = artSymbol(stroke.symbolId) ?: return
    if (stroke.pointCount == 0) return
    val previousStyle = paint.style
    val previousAlpha = paint.alpha
    val previousWidth = paint.strokeWidth
    val previousCap = paint.strokeCap
    val previousJoin = paint.strokeJoin
    val symbolScale = (stroke.baseWidth * scale / 24.0).toFloat().coerceAtLeast(0.01f)
    canvas.save()
    canvas.translate((stroke.x(0) * sourceWidth * scale).toFloat(), (stroke.y(0) * sourceHeight * scale).toFloat())
    canvas.rotate(stroke.symbolRotation.toFloat())
    canvas.scale(symbolScale, symbolScale)
    canvas.translate(-12f, -12f)
    paint.style = Paint.Style.STROKE
    paint.alpha = ((stroke.opacity ?: 1.0) * 255.0).toInt().coerceIn(0, 255)
    paint.strokeWidth = 1.75f
    paint.strokeCap = Paint.Cap.ROUND
    paint.strokeJoin = Paint.Join.ROUND
    for (data in symbol.paths) {
        val path = figurePath(data) ?: continue
        canvas.drawPath(path, paint)
    }
    canvas.restore()
    paint.style = previousStyle
    paint.alpha = previousAlpha
    paint.strokeWidth = previousWidth
    paint.strokeCap = previousCap
    paint.strokeJoin = previousJoin
}

/** Desktop spray: seeded dots along each segment, not a solid ribbon. */
fun drawSpray(canvas: Canvas, paint: Paint, stroke: InkStroke, scale: Float, sourceWidth: Double, sourceHeight: Double) {
    // Read from the stroke's arrays: segment `index` runs from sample `from` to sample `to` (a dot: 0 to 0).
    val count = stroke.pointCount
    if (count == 0) return
    val previousStyle = paint.style
    paint.style = Paint.Style.FILL
    val opacity = stroke.opacity ?: 0.7
    val segments = if (count == 1) 1 else count - 1
    for (index in 0 until segments) {
        val from = if (count == 1) 0 else index
        val to = if (count == 1) 0 else index + 1
        val width = pressureWidth(stroke.baseWidth, (stroke.pressure(from) + stroke.pressure(to)) / 2.0, stroke.pressureEnabled) * scale
        val dots = sprayDots(
            stroke.x(from) * sourceWidth * scale,
            stroke.y(from) * sourceHeight * scale,
            stroke.x(to) * sourceWidth * scale,
            stroke.y(to) * sourceHeight * scale,
            width / 2.0,
            stroke.baseWidth,
            seed = 1,
            index = index,
            opacity = opacity,
            scale = scale.toDouble(),
        )
        for (dot in dots) {
            paint.alpha = (dot.alpha * 255.0).toInt().coerceIn(1, 255)
            canvas.drawCircle(dot.x.toFloat(), dot.y.toFloat(), dot.radius.toFloat(), paint)
        }
    }
    paint.style = previousStyle
}
