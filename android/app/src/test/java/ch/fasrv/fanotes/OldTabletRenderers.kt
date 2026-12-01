package ch.fasrv.fanotes

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import androidx.core.graphics.PathParser
import ch.fasrv.fanotes.ink.CALLIGRAPHY_ANGLE
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.MarkerCommand
import ch.fasrv.fanotes.ink.artSymbol
import ch.fasrv.fanotes.ink.brushPasses
import ch.fasrv.fanotes.ink.calligraphyDotRadii
import ch.fasrv.fanotes.ink.calligraphyNibOffset
import ch.fasrv.fanotes.ink.constantWidthStroke
import ch.fasrv.fanotes.ink.figureStampStrokeWidth
import ch.fasrv.fanotes.ink.markerCenterline
import ch.fasrv.fanotes.ink.pressureWidth
import ch.fasrv.fanotes.ink.sprayDots
import ch.fasrv.fanotes.ink.strokeDotRadius

/*
 * The tablet renderers as they were before they read points by index (copied verbatim, renamed), so the pixel tests
 * can compare the old and the new output of the same strokes.
 */

fun oldDrawCalligraphyStroke(
    canvas: Canvas,
    paint: Paint,
    stroke: InkStroke,
    scale: Float,
    sourceWidth: Double,
    sourceHeight: Double,
    color: Int,
) {
    if (stroke.points.isEmpty()) return
    val previousStyle = paint.style
    val previousAlpha = paint.alpha
    val previousColor = paint.color
    val base = if (stroke.purpose == "art") (stroke.opacity ?: 1.0) else 1.0
    paint.style = Paint.Style.FILL
    paint.color = color
    paint.alpha = (base * 255.0).toInt().coerceIn(0, 255)
    val points = stroke.points
    if (points.size == 1) {
        val point = points[0]
        val nib = pressureWidth(stroke.baseWidth, point.pressure, stroke.pressureEnabled)
        val (rx, ry) = calligraphyDotRadii(nib)
        val cx = (point.x * sourceWidth * scale).toFloat()
        val cy = (point.y * sourceHeight * scale).toFloat()
        canvas.save()
        canvas.translate(cx, cy)
        canvas.rotate(Math.toDegrees(CALLIGRAPHY_ANGLE).toFloat())
        canvas.drawOval(RectF((-rx * scale).toFloat(), (-ry * scale).toFloat(), (rx * scale).toFloat(), (ry * scale).toFloat()), paint)
        canvas.restore()
    } else {
        val path = Path()
        for (index in 1 until points.size) {
            val previous = points[index - 1]
            val point = points[index]
            val nib = pressureWidth(
                stroke.baseWidth,
                (previous.pressure + point.pressure) / 2.0,
                stroke.pressureEnabled,
            )
            val offset = calligraphyNibOffset(nib)
            val ox = offset.x * scale
            val oy = offset.y * scale
            val x0 = previous.x * sourceWidth * scale
            val y0 = previous.y * sourceHeight * scale
            val x1 = point.x * sourceWidth * scale
            val y1 = point.y * sourceHeight * scale
            path.moveTo((x0 + ox).toFloat(), (y0 + oy).toFloat())
            path.lineTo((x1 + ox).toFloat(), (y1 + oy).toFloat())
            path.lineTo((x1 - ox).toFloat(), (y1 - oy).toFloat())
            path.lineTo((x0 - ox).toFloat(), (y0 - oy).toFloat())
            path.close()
        }
        canvas.drawPath(path, paint)
    }
    paint.style = previousStyle
    paint.alpha = previousAlpha
    paint.color = previousColor
}

fun oldDrawMarkerStroke(
    canvas: Canvas,
    paint: Paint,
    stroke: InkStroke,
    scale: Float,
    sourceWidth: Double,
    sourceHeight: Double,
    smoothing: Double,
    color: Int,
) {
    if (stroke.points.isEmpty()) return
    val first = stroke.points.first()
    val second = stroke.points.getOrNull(1) ?: first
    val pressure = (first.pressure + second.pressure) / 2.0
    val width = pressureWidth(stroke.baseWidth, pressure, stroke.pressureEnabled) * brushPasses("marker").single().widthFactor
    val commands = markerCenterline(
        stroke.points.map { it.x * sourceWidth },
        stroke.points.map { it.y * sourceHeight },
        width,
        smoothing,
    )
    if (commands.isEmpty()) return
    val path = Path()
    for (command in commands) {
        when (command) {
            is MarkerCommand.Move -> path.moveTo((command.x * scale).toFloat(), (command.y * scale).toFloat())
            is MarkerCommand.Line -> path.lineTo((command.x * scale).toFloat(), (command.y * scale).toFloat())
            is MarkerCommand.Quad -> path.quadTo(
                (command.cx * scale).toFloat(),
                (command.cy * scale).toFloat(),
                (command.x * scale).toFloat(),
                (command.y * scale).toFloat(),
            )
        }
    }
    val previousStyle = paint.style
    val previousCap = paint.strokeCap
    val previousJoin = paint.strokeJoin
    val previousWidth = paint.strokeWidth
    val previousAlpha = paint.alpha
    val previousColor = paint.color
    val base = if (stroke.purpose == "art") (stroke.opacity ?: 1.0) else 1.0
    paint.style = Paint.Style.STROKE
    paint.strokeCap = Paint.Cap.ROUND
    paint.strokeJoin = Paint.Join.ROUND
    paint.strokeWidth = (width * scale).toFloat().coerceAtLeast(1f)
    paint.color = color
    paint.alpha = (base * brushPasses("marker").single().alpha * 255.0).toInt().coerceIn(0, 255)
    canvas.drawPath(path, paint)
    paint.style = previousStyle
    paint.strokeCap = previousCap
    paint.strokeJoin = previousJoin
    paint.strokeWidth = previousWidth
    paint.alpha = previousAlpha
    paint.color = previousColor
}

fun oldDrawMathFigure(canvas: Canvas, paint: Paint, stroke: InkStroke, scale: Float, sourceWidth: Double, sourceHeight: Double): Boolean {
    if (stroke.figurePaths.isEmpty()) return false
    val point = stroke.points.firstOrNull() ?: return false
    val previousStyle = paint.style
    val previousAlpha = paint.alpha
    val previousWidth = paint.strokeWidth
    val previousCap = paint.strokeCap
    val previousJoin = paint.strokeJoin
    val symbolScale = (stroke.baseWidth * scale / 24.0).toFloat().coerceAtLeast(0.01f)
    canvas.save()
    canvas.translate((point.x * sourceWidth * scale).toFloat(), (point.y * sourceHeight * scale).toFloat())
    canvas.rotate(stroke.symbolRotation.toFloat())
    canvas.scale(symbolScale, symbolScale)
    canvas.translate(-12f, -12f)
    paint.style = Paint.Style.STROKE
    paint.alpha = ((stroke.opacity ?: 1.0) * 255.0).toInt().coerceIn(0, 255)
    paint.strokeWidth = figureStampStrokeWidth(stroke.baseWidth, stroke.figureLineWidth).toFloat()
    paint.strokeCap = Paint.Cap.ROUND
    paint.strokeJoin = Paint.Join.ROUND
    for (data in stroke.figurePaths) {
        val path = PathParser.createPathFromPathData(data) ?: continue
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
fun oldDrawArtSymbol(canvas: Canvas, paint: Paint, stroke: InkStroke, scale: Float, sourceWidth: Double, sourceHeight: Double) {
    val symbol = artSymbol(stroke.symbolId) ?: return
    val point = stroke.points.firstOrNull() ?: return
    val previousStyle = paint.style
    val previousAlpha = paint.alpha
    val previousWidth = paint.strokeWidth
    val previousCap = paint.strokeCap
    val previousJoin = paint.strokeJoin
    val symbolScale = (stroke.baseWidth * scale / 24.0).toFloat().coerceAtLeast(0.01f)
    canvas.save()
    canvas.translate((point.x * sourceWidth * scale).toFloat(), (point.y * sourceHeight * scale).toFloat())
    canvas.rotate(stroke.symbolRotation.toFloat())
    canvas.scale(symbolScale, symbolScale)
    canvas.translate(-12f, -12f)
    paint.style = Paint.Style.STROKE
    paint.alpha = ((stroke.opacity ?: 1.0) * 255.0).toInt().coerceIn(0, 255)
    paint.strokeWidth = 1.75f
    paint.strokeCap = Paint.Cap.ROUND
    paint.strokeJoin = Paint.Join.ROUND
    for (data in symbol.paths) {
        val path = PathParser.createPathFromPathData(data) ?: continue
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
fun oldDrawSpray(canvas: Canvas, paint: Paint, stroke: InkStroke, scale: Float, sourceWidth: Double, sourceHeight: Double) {
    val points = stroke.points
    if (points.isEmpty()) return
    val previousStyle = paint.style
    paint.style = Paint.Style.FILL
    val opacity = stroke.opacity ?: 0.7
    val pairs = if (points.size == 1) listOf(points[0] to points[0]) else points.zipWithNext()
    pairs.forEachIndexed { index, (previous, point) ->
        val width = pressureWidth(stroke.baseWidth, (previous.pressure + point.pressure) / 2.0, stroke.pressureEnabled) * scale
        val dots = sprayDots(
            previous.x * sourceWidth * scale,
            previous.y * sourceHeight * scale,
            point.x * sourceWidth * scale,
            point.y * sourceHeight * scale,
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

fun oldDrawBrushPasses(
    canvas: Canvas,
    paint: Paint,
    stroke: InkStroke,
    sourceWidth: Double,
    sourceHeight: Double,
    scale: Float,
    smoothing: Double,
    color: Int,
) {
    if (scale <= 0f || stroke.points.isEmpty()) return
    paint.color = color
    val pageWidth = (sourceWidth * scale).toFloat()
    val pageHeight = (sourceHeight * scale).toFloat()
    val baseAlpha = if (stroke.purpose == "art") (stroke.opacity ?: 1.0) else 1.0
    if (stroke.points.size == 1) {
        val point = stroke.points.first()
        val radius = (strokeDotRadius(stroke.baseWidth, point.pressure, stroke.pressureEnabled, scale.toDouble()) * scale).toFloat()
        val factor = if (stroke.brush == "highlighter") 0.32 else 1.0
        drawStyled(canvas, paint, stroke.colorEffect, pageWidth, pageHeight, stroke.baseWidth.toFloat() * scale, (baseAlpha * factor * 255.0).toInt().coerceIn(0, 255), Paint.Style.FILL, Paint.Cap.ROUND) {
            canvas.drawCircle((point.x * sourceWidth * scale).toFloat(), (point.y * sourceHeight * scale).toFloat(), radius, paint)
        }
        return
    }
    val butt = stroke.brush == "highlighter" && !stroke.pressureEnabled
    for ((passIndex, pass) in brushPasses(stroke.brush).withIndex()) {
        val alpha = (baseAlpha * pass.alpha * 255.0).toInt().coerceIn(0, 255)
        if (stroke.pressureEnabled) {
            drawStyled(canvas, paint, stroke.colorEffect, pageWidth, pageHeight, (stroke.baseWidth * pass.widthFactor * scale).toFloat(), alpha, Paint.Style.STROKE, Paint.Cap.ROUND) {
                drawSegments(canvas, paint, stroke, sourceWidth, sourceHeight, scale, smoothing, passIndex, pass.jitter, pass.widthFactor)
            }
        } else {
            val pathStroke = constantWidthStroke(
                stroke.points,
                sourceWidth,
                sourceHeight,
                smoothing,
                stroke.baseWidth,
                false,
                pass.widthFactor,
                scale.toDouble(),
            ) ?: continue
            drawStyled(canvas, paint, stroke.colorEffect, pageWidth, pageHeight, (pathStroke.width * scale).toFloat(), alpha, Paint.Style.STROKE, if (butt) Paint.Cap.BUTT else Paint.Cap.ROUND) {
                paint.strokeWidth = (pathStroke.width * scale).toFloat()
                canvas.drawPath(pathOf(pathStroke, scale), paint)
            }
        }
    }
}

