package ch.fasrv.fanotes.ink

import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Turning a lasso selection, the same rule as the desktop (fanotes/src/lib/inkSelect.ts `rotateInkSelection`):
 * x counts sheet widths and y sheet heights, so y is converted with the sheet aspect (height / width) first and the ink
 * turns as it looks on paper. The points turn; width, pressure, timing and colour stay. Symbol and figure stamps add
 * the angle to their `symbolRotation` (drawn around their first point); a function graph keeps its axes upright.
 * A turn that pushes ink over an edge shifts the whole selection back onto the sheet; nothing is squashed.
 */
object SelectionRotate {
    /** An angle in -180..180, the range a stored stamp rotation is read in. */
    fun normalize(degrees: Double): Double {
        var angle = degrees % 360.0
        if (angle > 180.0) angle -= 360.0
        if (angle <= -180.0) angle += 360.0
        return if (angle == 0.0) 0.0 else angle
    }

    /** The nearest multiple of [step] degrees. */
    fun snap(degrees: Double, step: Double = 15.0): Double = normalize((degrees / step).roundToInt() * step)

    /** The angle (degrees, clockwise on screen) of (x, y) seen from (centerX, centerY), y in sheet heights. */
    fun angleAt(x: Double, y: Double, centerX: Double, centerY: Double, aspect: Double): Double =
        atan2((y - centerY) * aspect, x - centerX) * 180.0 / PI

    /** Exact sine and cosine for quarter turns, so four 90 degree turns give back the very same points. */
    private fun turnOf(degrees: Double): Pair<Double, Double> {
        val quarter = degrees / 90.0
        if (quarter == Math.rint(quarter)) {
            return when (((quarter.toInt() % 4) + 4) % 4) {
                0 -> 1.0 to 0.0
                1 -> 0.0 to 1.0
                2 -> -1.0 to 0.0
                else -> 0.0 to -1.0
            }
        }
        val radians = degrees * PI / 180.0
        return cos(radians) to sin(radians)
    }

    /**
     * The pivot of a turn: the middle of the selection box as the desktop draws it (`boundsOfInkIndexes` with the
     * stamps' drawn extent): the points and every stamp's drawn box, padded by 10 source px a side (at least 0.012
     * wide and tall). Null for an empty selection.
     */
    fun center(strokes: List<InkStroke>, selection: Set<Int>, sheetWidth: Double, sheetHeight: Double): Pair<Double, Double>? {
        var minX = Double.POSITIVE_INFINITY
        var minY = Double.POSITIVE_INFINITY
        var maxX = Double.NEGATIVE_INFINITY
        var maxY = Double.NEGATIVE_INFINITY
        for (index in selection) {
            val stroke = strokes.getOrNull(index) ?: continue
            StampExtent.extent(stroke, sheetWidth, sheetHeight)?.let { box ->
                minX = minOf(minX, box[0]); minY = minOf(minY, box[1])
                maxX = maxOf(maxX, box[2]); maxY = maxOf(maxY, box[3])
            }
            for (point in stroke.points) {
                if (point.x < minX) minX = point.x
                if (point.x > maxX) maxX = point.x
                if (point.y < minY) minY = point.y
                if (point.y > maxY) maxY = point.y
            }
        }
        if (minX > maxX) return null
        val padX = 10.0 / 900.0
        val padY = 10.0 / 1273.0
        val width = maxOf(0.012, maxX - minX + padX * 2)
        val height = maxOf(0.012, maxY - minY + padY * 2)
        return (minX - padX) + width / 2.0 to (minY - padY) + height / 2.0
    }

    private fun isStamp(stroke: InkStroke) = stroke.symbolId != null || stroke.extras["figureId"] != null

    /**
     * The strokes with the selection of [base] turned by [degrees] about (centerX, centerY) and shifted onto the sheet
     * (x and y 0..1). Null when the turned selection is wider or taller than the sheet.
     */
    fun rotate(
        base: List<InkStroke>,
        selection: Set<Int>,
        centerX: Double,
        centerY: Double,
        degrees: Double,
        aspect: Double,
    ): List<InkStroke>? {
        val ratio = if (aspect > 0.0 && aspect.isFinite()) aspect else 1273.0 / 900.0
        val (c, s) = turnOf(degrees)
        val turned = HashMap<Int, List<StrokePoint>>()
        var minX = Double.POSITIVE_INFINITY
        var minY = Double.POSITIVE_INFINITY
        var maxX = Double.NEGATIVE_INFINITY
        var maxY = Double.NEGATIVE_INFINITY
        for (index in selection) {
            val stroke = base.getOrNull(index) ?: continue
            turned[index] = stroke.points.map { point ->
                val px = point.x - centerX
                val py = (point.y - centerY) * ratio
                val x = centerX + px * c - py * s
                val y = centerY + (px * s + py * c) / ratio
                if (x < minX) minX = x
                if (x > maxX) maxX = x
                if (y < minY) minY = y
                if (y > maxY) maxY = y
                point.copy(x = x, y = y)
            }
        }
        if (turned.isEmpty() || maxX - minX > 1.0 || maxY - minY > 1.0) return null
        val dx = if (minX < 0.0) -minX else if (maxX > 1.0) 1.0 - maxX else 0.0
        val dy = if (minY < 0.0) -minY else if (maxY > 1.0) 1.0 - maxY else 0.0
        return base.mapIndexed { index, stroke ->
            val points = turned[index] ?: return@mapIndexed stroke
            val placed = if (dx == 0.0 && dy == 0.0) points else points.map {
                it.copy(x = (it.x + dx).coerceIn(0.0, 1.0), y = (it.y + dy).coerceIn(0.0, 1.0))
            }
            if (isStamp(stroke)) stroke.copy(points = placed, symbolRotation = normalize(stroke.symbolRotation + degrees))
            else stroke.copy(points = placed)
        }
    }
}
