package ch.fasrv.fanotes

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.MarkerCommand
import ch.fasrv.fanotes.ink.POLYGON_MITER_LIMIT
import ch.fasrv.fanotes.ink.brushPasses
import ch.fasrv.fanotes.ink.closedPolygonCorners
import ch.fasrv.fanotes.ink.markerCenterline
import ch.fasrv.fanotes.ink.pressureWidth

/**
 * Constant-width marker centerline with the desktop corner fillet. A recognized triangle, square or rectangle
 * (see [closedPolygonCorners]) is one closed path with mitred corners, as on the desktop.
 */
fun drawMarkerStroke(
    canvas: Canvas,
    paint: Paint,
    stroke: InkStroke,
    scale: Float,
    sourceWidth: Double,
    sourceHeight: Double,
    smoothing: Double,
    color: Int,
) {
    // Read from the stroke's arrays: no point object per sample.
    val count = stroke.pointCount
    if (count == 0) return
    val pressure = (stroke.pressure(0) + stroke.pressure(if (count > 1) 1 else 0)) / 2.0
    val width = pressureWidth(stroke.baseWidth, pressure, stroke.pressureEnabled) * brushPasses("marker").single().widthFactor
    val xs = DoubleArray(count) { stroke.x(it) * sourceWidth }.asList()
    val ys = DoubleArray(count) { stroke.y(it) * sourceHeight }.asList()
    val corners = closedPolygonCorners(xs, ys)
    val commands = if (corners == null) markerCenterline(xs, ys, width, smoothing) else emptyList()
    if (corners == null && commands.isEmpty()) return
    val path = if (corners != null) polygonPath(corners, scale) else Path()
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
    val previousMiter = paint.strokeMiter
    val previousWidth = paint.strokeWidth
    val previousAlpha = paint.alpha
    val previousColor = paint.color
    val base = if (stroke.purpose == "art") (stroke.opacity ?: 1.0) else 1.0
    paint.style = Paint.Style.STROKE
    paint.strokeCap = Paint.Cap.ROUND
    paint.strokeJoin = if (corners != null) Paint.Join.MITER else Paint.Join.ROUND
    paint.strokeMiter = POLYGON_MITER_LIMIT.toFloat()
    paint.strokeWidth = (width * scale).toFloat().coerceAtLeast(1f)
    paint.color = color
    paint.alpha = (base * brushPasses("marker").single().alpha * 255.0).toInt().coerceIn(0, 255)
    canvas.drawPath(path, paint)
    paint.style = previousStyle
    paint.strokeCap = previousCap
    paint.strokeJoin = previousJoin
    paint.strokeMiter = previousMiter
    paint.strokeWidth = previousWidth
    paint.alpha = previousAlpha
    paint.color = previousColor
}

/** Closed path through [corners] (page pixels) at [scale]: a recognized figure has no start or end cap. */
internal fun polygonPath(corners: List<Pair<Double, Double>>, scale: Float): Path {
    val path = Path()
    path.moveTo((corners[0].first * scale).toFloat(), (corners[0].second * scale).toFloat())
    for (index in 1 until corners.size) {
        path.lineTo((corners[index].first * scale).toFloat(), (corners[index].second * scale).toFloat())
    }
    path.close()
    return path
}
