package ch.fasrv.fanotes.ink

import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.sqrt

/**
 * The drawn box of a stamp (a symbol, math figure or graph: one point drawn in a 24x24 icon box scaled to
 * `baseWidth` and turned by `symbolRotation`), as the desktop computes it (fanotes/src/lib/inkStamp.ts
 * `inkStampExtent` and `svgPathSamples`). The lasso turn pivots about the middle of the selection including these
 * boxes, so a quarter turn of a selection holding a figure lands on the same points on both apps.
 */
object StampExtent {
    private const val ICON = 24.0
    private const val CURVE_STEPS = 12
    private val TOKENS = Regex("[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?")
    private val cache = HashMap<String, DoubleArray>()

    /** True for a stroke drawn as a stamp around its first point. */
    fun isStamp(stroke: InkStroke) = stroke.pointCount > 0 && (stroke.symbolId != null || stroke.figurePaths.isNotEmpty())

    /** Samples one SVG path (lines, curves and arcs walked) into x,y pairs in icon space. */
    fun svgPathSamples(d: String): DoubleArray {
        synchronized(cache) { cache[d]?.let { return it } }
        val out = ArrayList<Double>()
        val tokens = TOKENS.findAll(d).map { it.value }.toList()
        var index = 0
        var command = ""
        var x = 0.0
        var y = 0.0
        var startX = 0.0
        var startY = 0.0
        var lastControlX = 0.0
        var lastControlY = 0.0
        var lastCurve = ""
        fun isCommand(token: String?) = token != null && token.length == 1 && token[0].isLetter()
        fun number(): Double = tokens.getOrNull(index++)?.toDoubleOrNull() ?: Double.NaN
        fun add(px: Double, py: Double) { if (px.isFinite() && py.isFinite()) { out += px; out += py } }
        fun cubic(x1: Double, y1: Double, x2: Double, y2: Double, x3: Double, y3: Double) {
            for (step in 1..CURVE_STEPS) {
                val t = step.toDouble() / CURVE_STEPS
                val u = 1 - t
                add(
                    u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
                    u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
                )
            }
        }
        fun quad(x1: Double, y1: Double, x2: Double, y2: Double) {
            for (step in 1..CURVE_STEPS) {
                val t = step.toDouble() / CURVE_STEPS
                val u = 1 - t
                add(u * u * x + 2 * u * t * x1 + t * t * x2, u * u * y + 2 * u * t * y1 + t * t * y2)
            }
        }
        // SVG 1.1 F.6.5: endpoint to centre parameterisation, then walk the arc.
        fun arc(rxIn: Double, ryIn: Double, angle: Double, large: Boolean, sweep: Boolean, x2: Double, y2: Double) {
            var rx = abs(rxIn)
            var ry = abs(ryIn)
            if (rx == 0.0 || ry == 0.0 || rx.isNaN() || ry.isNaN() || (x == x2 && y == y2)) { add(x2, y2); return }
            val phi = angle * Math.PI / 180
            val cos = StrictMath.cos(phi)
            val sin = StrictMath.sin(phi)
            val dx = (x - x2) / 2
            val dy = (y - y2) / 2
            val x1p = cos * dx + sin * dy
            val y1p = -sin * dx + cos * dy
            val lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
            if (lambda > 1) { rx *= sqrt(lambda); ry *= sqrt(lambda) }
            val num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
            val den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
            val factor = (if (large == sweep) -1 else 1) * sqrt(max(0.0, num / den))
            val cxp = factor * rx * y1p / ry
            val cyp = -factor * ry * x1p / rx
            val cx = cos * cxp - sin * cyp + (x + x2) / 2
            val cy = sin * cxp + cos * cyp + (y + y2) / 2
            val theta = atan2((y1p - cyp) / ry, (x1p - cxp) / rx)
            var delta = atan2((-y1p - cyp) / ry, (-x1p - cxp) / rx) - theta
            if (!sweep && delta > 0) delta -= Math.PI * 2
            if (sweep && delta < 0) delta += Math.PI * 2
            val steps = max(4, ceil(abs(delta) / (Math.PI / 16)).toInt())
            for (step in 1..steps) {
                val t = theta + delta * step / steps
                add(
                    cx + rx * StrictMath.cos(t) * cos - ry * StrictMath.sin(t) * sin,
                    cy + rx * StrictMath.cos(t) * sin + ry * StrictMath.sin(t) * cos,
                )
            }
        }
        while (index < tokens.size) {
            if (isCommand(tokens[index])) command = tokens[index++]
            else if (command.isEmpty()) { index += 1; continue }
            val relative = command == command.lowercase()
            val ox = if (relative) x else 0.0
            val oy = if (relative) y else 0.0
            val before = index
            val upper = command.uppercase()
            when (upper) {
                "M" -> {
                    x = ox + number(); y = oy + number()
                    startX = x; startY = y
                    add(x, y)
                    // Further pairs after a moveto are linetos.
                    command = if (relative) "l" else "L"
                }
                "L" -> { x = ox + number(); y = oy + number(); add(x, y) }
                "H" -> { x = ox + number(); add(x, y) }
                "V" -> { y = oy + number(); add(x, y) }
                "C" -> {
                    val x1 = ox + number(); val y1 = oy + number()
                    val x2 = ox + number(); val y2 = oy + number()
                    val x3 = ox + number(); val y3 = oy + number()
                    cubic(x1, y1, x2, y2, x3, y3)
                    lastControlX = x2; lastControlY = y2
                    x = x3; y = y3
                }
                "S" -> {
                    val x1 = if (lastCurve == "C") 2 * x - lastControlX else x
                    val y1 = if (lastCurve == "C") 2 * y - lastControlY else y
                    val x2 = ox + number(); val y2 = oy + number()
                    val x3 = ox + number(); val y3 = oy + number()
                    cubic(x1, y1, x2, y2, x3, y3)
                    lastControlX = x2; lastControlY = y2
                    x = x3; y = y3
                }
                "Q" -> {
                    val x1 = ox + number(); val y1 = oy + number()
                    val x2 = ox + number(); val y2 = oy + number()
                    quad(x1, y1, x2, y2)
                    lastControlX = x1; lastControlY = y1
                    x = x2; y = y2
                }
                "T" -> {
                    val x1 = if (lastCurve == "Q") 2 * x - lastControlX else x
                    val y1 = if (lastCurve == "Q") 2 * y - lastControlY else y
                    val x2 = ox + number(); val y2 = oy + number()
                    quad(x1, y1, x2, y2)
                    lastControlX = x1; lastControlY = y1
                    x = x2; y = y2
                }
                "A" -> {
                    val rx = number(); val ry = number(); val angle = number()
                    val large = number() != 0.0; val sweep = number() != 0.0
                    val x2 = ox + number(); val y2 = oy + number()
                    arc(rx, ry, angle, large, sweep, x2, y2)
                    x = x2; y = y2
                }
                "Z" -> { x = startX; y = startY }
                else -> index += 1
            }
            val after = command.uppercase()
            lastCurve = if (after == "C" || after == "S") "C" else if (after == "Q" || after == "T") "Q" else ""
            // A Z takes no numbers; a malformed path must not loop forever.
            if (after == "Z" && !isCommand(tokens.getOrNull(index))) command = ""
            if (index == before && after != "Z") index += 1
        }
        val samples = out.toDoubleArray()
        synchronized(cache) {
            if (cache.size >= 400) cache.clear()
            cache[d] = samples
        }
        return samples
    }

    /** The paths a stamp draws: its own figure (or graph) paths, else its symbol's catalogue paths. */
    private fun pathsOf(stroke: InkStroke): List<String> =
        stroke.figurePaths.ifEmpty { artSymbol(stroke.symbolId)?.paths ?: emptyList() }

    /**
     * The sheet box [minX, minY, maxX, maxY] (0–1 of [sheetWidth] × [sheetHeight]) the stamp is drawn in: every path
     * sample turned by its rotation, scaled to its size and centred on its point, plus half its line. Null for a
     * stroke that is not a stamp. Without paths (an unknown symbol) the whole 24x24 box counts.
     */
    fun extent(stroke: InkStroke, sheetWidth: Double, sheetHeight: Double): DoubleArray? {
        if (!isStamp(stroke)) return null
        val center = stroke.points.firstOrNull() ?: return null
        val size = stroke.baseWidth
        if (!(size > 0.0) || !(sheetWidth > 0.0) || !(sheetHeight > 0.0)) return null
        val unit = size / ICON
        val turn = stroke.symbolRotation * Math.PI / 180
        val cos = StrictMath.cos(turn)
        val sin = StrictMath.sin(turn)
        var minU = Double.POSITIVE_INFINITY
        var minV = Double.POSITIVE_INFINITY
        var maxU = Double.NEGATIVE_INFINITY
        var maxV = Double.NEGATIVE_INFINITY
        fun take(px: Double, py: Double) {
            val u = px - ICON / 2
            val v = py - ICON / 2
            val ru = u * cos - v * sin
            val rv = u * sin + v * cos
            if (ru < minU) minU = ru
            if (ru > maxU) maxU = ru
            if (rv < minV) minV = rv
            if (rv > maxV) maxV = rv
        }
        for (path in pathsOf(stroke)) {
            val samples = svgPathSamples(path)
            var at = 0
            while (at + 1 < samples.size) { take(samples[at], samples[at + 1]); at += 2 }
        }
        if (!minU.isFinite()) { take(0.0, 0.0); take(ICON, 0.0); take(0.0, ICON); take(ICON, ICON) }
        val pad = figureStampStrokeWidth(size, stroke.figureLineWidth) / 2
        val sx = unit / sheetWidth
        val sy = unit / sheetHeight
        return doubleArrayOf(
            center.x + (minU - pad) * sx,
            center.y + (minV - pad) * sy,
            center.x + (maxU + pad) * sx,
            center.y + (maxV + pad) * sy,
        )
    }
}
