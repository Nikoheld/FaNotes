package ch.fasrv.fanotes

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import ch.fasrv.fanotes.ink.ConstantStroke
import ch.fasrv.fanotes.ink.GrainSegment
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.POLYGON_MITER_LIMIT
import ch.fasrv.fanotes.ink.StrokeCommand
import ch.fasrv.fanotes.ink.brushPasses
import ch.fasrv.fanotes.ink.closedPolygonCorners
import ch.fasrv.fanotes.ink.constantWidthStroke
import ch.fasrv.fanotes.ink.pencilGrainSegmentRange
import ch.fasrv.fanotes.ink.pencilGrainSegments
import ch.fasrv.fanotes.ink.pressureWidth
import ch.fasrv.fanotes.ink.strokeDotRadius

/**
 * Desktop brush paint for every pass that is not a marker, calligraphy nib, or spray.
 * Pressure draws one stroke per sample. A fixed width is one joined path, and a
 * one-sample stroke is a filled dot.
 */
fun drawBrushPasses(
    canvas: Canvas,
    paint: Paint,
    stroke: InkStroke,
    sourceWidth: Double,
    sourceHeight: Double,
    scale: Float,
    smoothing: Double,
    color: Int,
) {
    val count = stroke.pointCount
    if (scale <= 0f || count == 0) return
    paint.color = color
    val pageWidth = (sourceWidth * scale).toFloat()
    val pageHeight = (sourceHeight * scale).toFloat()
    val baseAlpha = if (stroke.purpose == "art") (stroke.opacity ?: 1.0) else 1.0
    if (count == 1) {
        val radius = (strokeDotRadius(stroke.baseWidth, stroke.pressure(0), stroke.pressureEnabled, scale.toDouble()) * scale).toFloat()
        val factor = if (stroke.brush == "highlighter") 0.32 else 1.0
        drawStyled(canvas, paint, stroke.colorEffect, pageWidth, pageHeight, stroke.baseWidth.toFloat() * scale, (baseAlpha * factor * 255.0).toInt().coerceIn(0, 255), Paint.Style.FILL, Paint.Cap.ROUND) {
            canvas.drawCircle((stroke.x(0) * sourceWidth * scale).toFloat(), (stroke.y(0) * sourceHeight * scale).toFloat(), radius, paint)
        }
        return
    }
    val butt = stroke.brush == "highlighter" && !stroke.pressureEnabled
    // A recognized triangle, square or rectangle drawn with the Textmarker: one closed path with mitred corners,
    // no start/end caps meeting on a corner (as on the desktop).
    val corners = if (stroke.brush == "highlighter" && stroke.purpose == "art") {
        closedPolygonCorners(
            DoubleArray(count) { stroke.x(it) * sourceWidth }.asList(),
            DoubleArray(count) { stroke.y(it) * sourceHeight }.asList(),
        )
    } else {
        null
    }
    if (corners != null) {
        val path = polygonPath(corners, scale)
        val lineWidth = pressureWidth(stroke.baseWidth, (stroke.pressure(0) + stroke.pressure(1)) / 2.0, stroke.pressureEnabled)
        for (pass in brushPasses(stroke.brush)) {
            val alpha = (baseAlpha * pass.alpha * 255.0).toInt().coerceIn(0, 255)
            val passWidth = (lineWidth * pass.widthFactor * scale).toFloat()
            drawStyled(canvas, paint, stroke.colorEffect, pageWidth, pageHeight, passWidth, alpha, Paint.Style.STROKE, Paint.Cap.BUTT) {
                val previousMiter = paint.strokeMiter
                paint.strokeJoin = Paint.Join.MITER
                paint.strokeMiter = POLYGON_MITER_LIMIT.toFloat()
                paint.strokeWidth = passWidth
                canvas.drawPath(path, paint)
                paint.strokeMiter = previousMiter
            }
        }
        return
    }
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

internal fun drawSegments(
    canvas: Canvas,
    paint: Paint,
    stroke: InkStroke,
    sourceWidth: Double,
    sourceHeight: Double,
    scale: Float,
    smoothing: Double,
    passIndex: Int,
    jitter: Double,
    widthFactor: Double,
) {
    val segments = pencilGrainSegments(
        stroke.points,
        sourceWidth,
        sourceHeight,
        smoothing,
        stroke.baseWidth,
        stroke.pressureEnabled,
        widthFactor,
        textureSeedOf(stroke),
        passIndex,
        jitter,
        scale.toDouble(),
    )
    paintSegments(canvas, paint, segments, scale)
}

private fun textureSeedOf(stroke: InkStroke): Int =
    stroke.extras.double("textureSeed")?.takeIf { it.isFinite() }?.toInt() ?: 1

private fun paintSegments(canvas: Canvas, paint: Paint, segments: List<GrainSegment>, scale: Float) {
    val path = Path()
    val pixels = scale.toDouble()
    for (segment in segments) {
        path.rewind()
        path.moveTo((segment.startX * pixels).toFloat(), (segment.startY * pixels).toFloat())
        val controlX = segment.controlX
        val controlY = segment.controlY
        if (controlX != null && controlY != null) {
            path.quadTo(
                (controlX * pixels).toFloat(),
                (controlY * pixels).toFloat(),
                (segment.endX * pixels).toFloat(),
                (segment.endY * pixels).toFloat(),
            )
        } else {
            path.lineTo((segment.endX * pixels).toFloat(), (segment.endY * pixels).toFloat())
        }
        paint.strokeWidth = (segment.width * pixels).toFloat()
        canvas.drawPath(path, paint)
    }
}

/** True when [drawBrushPasses] paints [stroke] one segment at a time, so a slice of it can be painted alone. */
fun paintsPerSegment(stroke: InkStroke): Boolean =
    stroke.pressureEnabled && stroke.pointCount >= 2 && stroke.symbolId == null && stroke.figurePaths.isEmpty() &&
        stroke.brush != "spray" && stroke.brush != "marker" && stroke.brush != "calligraphy" &&
        !(stroke.brush == "highlighter" && isClosedPolygon(stroke))

/** A recognized straight-edged figure; the sheet size only scales the closing tolerance. */
private fun isClosedPolygon(stroke: InkStroke): Boolean =
    closedPolygonCorners(
        DoubleArray(stroke.pointCount) { stroke.x(it) * 1000.0 }.asList(),
        DoubleArray(stroke.pointCount) { stroke.y(it) * 1000.0 }.asList(),
    ) != null

/**
 * Grain segments [first]..[last] of every pass, as [drawBrushPasses] computes them for a per-segment stroke
 * (see [paintsPerSegment]). One list per pass, widest pass first.
 */
fun passSegmentRange(
    stroke: InkStroke,
    sourceWidth: Double,
    sourceHeight: Double,
    scale: Float,
    smoothing: Double,
    first: Int,
    last: Int,
): List<List<GrainSegment>> = brushPasses(stroke.brush).mapIndexed { passIndex, pass ->
    pencilGrainSegmentRange(
        stroke.points,
        sourceWidth,
        sourceHeight,
        smoothing,
        stroke.baseWidth,
        stroke.pressureEnabled,
        pass.widthFactor,
        textureSeedOf(stroke),
        passIndex,
        pass.jitter,
        scale.toDouble(),
        first,
        last,
    )
}

/**
 * Paints [passes] (from [passSegmentRange]) with the paint state [drawBrushPasses] gives each pass, so a slice of
 * a per-segment stroke looks the same as that part of the whole stroke.
 */
fun drawPassSegments(
    canvas: Canvas,
    paint: Paint,
    stroke: InkStroke,
    sourceWidth: Double,
    sourceHeight: Double,
    scale: Float,
    color: Int,
    passes: List<List<GrainSegment>>,
) {
    if (scale <= 0f) return
    paint.color = color
    val pageWidth = (sourceWidth * scale).toFloat()
    val pageHeight = (sourceHeight * scale).toFloat()
    val baseAlpha = if (stroke.purpose == "art") (stroke.opacity ?: 1.0) else 1.0
    for ((passIndex, pass) in brushPasses(stroke.brush).withIndex()) {
        val segments = passes.getOrNull(passIndex) ?: continue
        if (segments.isEmpty()) continue
        val alpha = (baseAlpha * pass.alpha * 255.0).toInt().coerceIn(0, 255)
        drawStyled(canvas, paint, stroke.colorEffect, pageWidth, pageHeight, (stroke.baseWidth * pass.widthFactor * scale).toFloat(), alpha, Paint.Style.STROKE, Paint.Cap.ROUND) {
            paintSegments(canvas, paint, segments, scale)
        }
    }
}

internal fun pathOf(stroke: ConstantStroke, scale: Float): Path {
    val path = Path()
    val pixels = scale.toDouble()
    for (command in stroke.commands) {
        when (command) {
            is StrokeCommand.Move -> path.moveTo((command.x * pixels).toFloat(), (command.y * pixels).toFloat())
            is StrokeCommand.Line -> path.lineTo((command.x * pixels).toFloat(), (command.y * pixels).toFloat())
            is StrokeCommand.Quad -> path.quadTo(
                (command.cx * pixels).toFloat(),
                (command.cy * pixels).toFloat(),
                (command.x * pixels).toFloat(),
                (command.y * pixels).toFloat(),
            )
        }
    }
    return path
}

internal fun drawStyled(
    canvas: Canvas,
    paint: Paint,
    effect: String?,
    pageWidth: Float,
    pageHeight: Float,
    baseWidth: Float,
    alpha: Int,
    style: Paint.Style,
    cap: Paint.Cap,
    draw: () -> Unit,
) {
    val previousStyle = paint.style
    val previousCap = paint.strokeCap
    val previousJoin = paint.strokeJoin
    paint.style = style
    paint.strokeCap = cap
    paint.strokeJoin = Paint.Join.ROUND
    paint.alpha = alpha
    applyInkEffect(paint, effect, pageWidth, pageHeight, baseWidth)
    draw()
    if (effect == "neon") {
        paint.maskFilter = null
        draw()
    }
    paint.shader = null
    paint.maskFilter = null
    paint.style = previousStyle
    paint.strokeCap = previousCap
    paint.strokeJoin = previousJoin
}

/**
 * A fill stroke (`brush == "fill"`): the joined outline as one closed path, painted even-odd with the stroke's
 * colour, effect and opacity. No outline, no texture; rings and bridges of the stored outline make the holes.
 */
internal fun drawFillStroke(
    canvas: Canvas,
    paint: Paint,
    stroke: InkStroke,
    sourceWidth: Double,
    sourceHeight: Double,
    scale: Float,
    color: Int,
) {
    val count = stroke.pointCount
    if (scale <= 0f || count < 3) return
    val path = Path()
    path.fillType = Path.FillType.EVEN_ODD
    path.moveTo((stroke.x(0) * sourceWidth * scale).toFloat(), (stroke.y(0) * sourceHeight * scale).toFloat())
    for (index in 1 until count) {
        path.lineTo((stroke.x(index) * sourceWidth * scale).toFloat(), (stroke.y(index) * sourceHeight * scale).toFloat())
    }
    path.close()
    paint.color = color
    val alpha = ((stroke.opacity ?: 1.0) * 255.0).toInt().coerceIn(0, 255)
    drawStyled(canvas, paint, stroke.colorEffect, (sourceWidth * scale).toFloat(), (sourceHeight * scale).toFloat(), 1f, alpha, Paint.Style.FILL, Paint.Cap.BUTT) {
        canvas.drawPath(path, paint)
    }
}
