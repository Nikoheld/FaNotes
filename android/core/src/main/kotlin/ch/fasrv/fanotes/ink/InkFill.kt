package ch.fasrv.fanotes.ink

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Fill tool core, a 1:1 port of `fanotes/src/lib/inkFill.ts`: find the area around a tap that ink fully
 * encloses and turn it into one closed outline (rings joined with zero-width bridges, painted even-odd).
 *
 * Input is a barrier mask in raster cells (1 = ink). Steps: close small gaps ([FillOptions.gapRadius]), flood
 * from the tap (touching the border means open), grow back through the gap band and [FillOptions.tuckRadius]
 * under the ink, trace every boundary, simplify and join.
 */
class FillPoint(val x: Double, val y: Double) {
    override fun equals(other: Any?) = other is FillPoint && other.x == x && other.y == y
    override fun hashCode() = x.hashCode() * 31 + y.hashCode()
    override fun toString() = "($x, $y)"
}

data class FillOptions(
    /** Cells around ink that count as wall while flooding. */
    val gapRadius: Double = 3.0,
    /** Extra cells the final area reaches under the ink. */
    val tuckRadius: Double = 1.5,
    /** Douglas-Peucker tolerance in cells. */
    val simplify: Double = 0.6,
    /** Upper bound for the output point count; the tolerance grows to meet it. */
    val maxPoints: Int = 6000,
)

data class FillBounds(val x0: Int, val y0: Int, val x1: Int, val y1: Int)

sealed class FillResult {
    class Filled(val points: List<FillPoint>, val rings: Int, val area: Int, val bounds: FillBounds) : FillResult()
    object Open : FillResult()
    object OnInk : FillResult()
    object Outside : FillResult()
}

object InkFill {
    private const val FAR = 0x3fffffff

    /** Chamfer (3-4) distance to the nearest set cell, in thirds of a cell. Two linear passes, no allocation per cell. */
    fun chamferDistance(mask: ByteArray, width: Int, height: Int): IntArray {
        val dist = IntArray(width * height)
        for (i in dist.indices) dist[i] = if (mask[i].toInt() != 0) 0 else FAR
        for (y in 0 until height) {
            for (x in 0 until width) {
                val i = y * width + x
                var d = dist[i]
                if (d == 0) continue
                if (x > 0) d = min(d, dist[i - 1] + 3)
                if (y > 0) {
                    d = min(d, dist[i - width] + 3)
                    if (x > 0) d = min(d, dist[i - width - 1] + 4)
                    if (x < width - 1) d = min(d, dist[i - width + 1] + 4)
                }
                dist[i] = d
            }
        }
        for (y in height - 1 downTo 0) {
            for (x in width - 1 downTo 0) {
                val i = y * width + x
                var d = dist[i]
                if (d == 0) continue
                if (x < width - 1) d = min(d, dist[i + 1] + 3)
                if (y < height - 1) {
                    d = min(d, dist[i + width] + 3)
                    if (x < width - 1) d = min(d, dist[i + width + 1] + 4)
                    if (x > 0) d = min(d, dist[i + width - 1] + 4)
                }
                dist[i] = d
            }
        }
        return dist
    }

    private fun nearestFree(wall: ByteArray, width: Int, height: Int, sx: Int, sy: Int, radius: Int): Int {
        var best = -1
        var bestD = Int.MAX_VALUE
        for (dy in -radius..radius) {
            val y = sy + dy
            if (y < 0 || y >= height) continue
            for (dx in -radius..radius) {
                val x = sx + dx
                if (x < 0 || x >= width) continue
                val d = dx * dx + dy * dy
                if (d > radius * radius || d >= bestD) continue
                if (wall[y * width + x].toInt() != 0) continue
                best = y * width + x
                bestD = d
            }
        }
        return best
    }

    /**
     * Directed cell-edge loops around [mask]. Vertices are cell corners (x in 0..width, y in 0..height).
     * The edge set is exact, so even-odd painting of all loops reproduces the mask.
     */
    fun traceMaskLoops(mask: ByteArray, width: Int, height: Int): List<List<FillPoint>> {
        val stride = width + 1
        fun inside(x: Int, y: Int) = x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x].toInt() == 1
        val nextA = IntArray(stride * (height + 1)) { -1 }
        val nextB = IntArray(stride * (height + 1)) { -1 }
        var edges = 0
        fun add(from: Int, to: Int) {
            if (nextA[from] == -1) nextA[from] = to else nextB[from] = to
            edges += 1
        }
        for (y in 0 until height) {
            for (x in 0 until width) {
                if (!inside(x, y)) continue
                if (!inside(x, y - 1)) add(y * stride + x, y * stride + x + 1)
                if (!inside(x + 1, y)) add(y * stride + x + 1, (y + 1) * stride + x + 1)
                if (!inside(x, y + 1)) add((y + 1) * stride + x + 1, (y + 1) * stride + x)
                if (!inside(x - 1, y)) add((y + 1) * stride + x, y * stride + x)
            }
        }
        val loops = ArrayList<List<FillPoint>>()
        if (edges == 0) return loops
        for (start in nextA.indices) {
            while (nextA[start] != -1) {
                val loop = ArrayList<FillPoint>()
                var v = start
                var guard = edges + 4
                do {
                    loop.add(FillPoint((v % stride).toDouble(), (v / stride).toDouble()))
                    var to = nextA[v]
                    if (nextB[v] != -1) {
                        to = nextB[v]
                        nextB[v] = -1
                    } else nextA[v] = -1
                    v = to
                    guard -= 1
                } while (v != start && v != -1 && guard > 0)
                if (loop.size >= 4) loops.add(loop)
            }
        }
        return loops
    }

    private fun dropCollinear(loop: List<FillPoint>): List<FillPoint> {
        val out = ArrayList<FillPoint>()
        val n = loop.size
        for (index in 0 until n) {
            val a = loop[(index - 1 + n) % n]
            val b = loop[index]
            val c = loop[(index + 1) % n]
            if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) != 0.0) out.add(b)
        }
        return out
    }

    private fun segmentDistance(p: FillPoint, a: FillPoint, b: FillPoint): Double {
        val dx = b.x - a.x
        val dy = b.y - a.y
        val length = dx * dx + dy * dy
        if (length == 0.0) return hypot(p.x - a.x, p.y - a.y)
        val t = max(0.0, min(1.0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length))
        return hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
    }

    private fun simplifyOpen(points: List<FillPoint>, tolerance: Double): List<FillPoint> {
        if (points.size < 3) return points.toList()
        val keep = BooleanArray(points.size)
        keep[0] = true
        keep[points.size - 1] = true
        val stack = ArrayList<IntArray>()
        stack.add(intArrayOf(0, points.size - 1))
        while (stack.isNotEmpty()) {
            val range = stack.removeAt(stack.size - 1)
            val from = range[0]
            val to = range[1]
            var worst = -1
            var worstD = tolerance
            for (index in from + 1 until to) {
                val d = segmentDistance(points[index], points[from], points[to])
                if (d > worstD) { worst = index; worstD = d }
            }
            if (worst >= 0) {
                keep[worst] = true
                stack.add(intArrayOf(from, worst))
                stack.add(intArrayOf(worst, to))
            }
        }
        return points.filterIndexed { index, _ -> keep[index] }
    }

    /** Closed-ring Douglas-Peucker: split at the corner farthest from the first. */
    fun simplifyRing(ring: List<FillPoint>, tolerance: Double): List<FillPoint> {
        if (ring.size <= 4 || tolerance <= 0.0) return ring.toList()
        var far = 0
        var farD = -1.0
        for (index in 1 until ring.size) {
            val d = hypot(ring[index].x - ring[0].x, ring[index].y - ring[0].y)
            if (d > farD) { far = index; farD = d }
        }
        val first = simplifyOpen(ring.subList(0, far + 1), tolerance)
        val second = simplifyOpen(ring.subList(far, ring.size) + ring[0], tolerance)
        val out = first + second.subList(1, second.size - 1)
        return if (out.size >= 3) out else ring.toList()
    }

    fun ringArea(ring: List<FillPoint>): Double {
        var sum = 0.0
        for (index in ring.indices) {
            val a = ring[index]
            val b = ring[(index + 1) % ring.size]
            sum += a.x * b.y - b.x * a.y
        }
        return sum / 2
    }

    /** All rings as one point list: ring 0, back to its start, then each other ring from and back to ring 0's start. */
    fun joinRings(rings: List<List<FillPoint>>): List<FillPoint> {
        if (rings.isEmpty()) return emptyList()
        val anchor = rings[0][0]
        val out = ArrayList<FillPoint>(rings.sumOf { it.size + 2 })
        out.addAll(rings[0])
        out.add(anchor)
        for (index in 1 until rings.size) {
            val ring = rings[index]
            out.addAll(ring)
            out.add(ring[0])
            out.add(anchor)
        }
        return out
    }

    /**
     * The enclosed area around ([seedX], [seedY]) in a barrier raster (1 = ink). Coordinates of the result are
     * in cells; cell (x, y) spans x..x+1, y..y+1.
     */
    fun findEnclosedFill(
        barrier: ByteArray,
        width: Int,
        height: Int,
        seedX: Double,
        seedY: Double,
        options: FillOptions = FillOptions(),
    ): FillResult {
        val gapRadius = max(0.0, options.gapRadius)
        val tuckRadius = max(0.0, options.tuckRadius)
        val sx = floor(seedX).toInt()
        val sy = floor(seedY).toInt()
        if (sx < 0 || sy < 0 || sx >= width || sy >= height) return FillResult.Outside
        val size = width * height
        val toInk = chamferDistance(barrier, width, height)
        val gapLimit = (gapRadius * 3).roundToInt()
        val wall = ByteArray(size)
        for (index in 0 until size) wall[index] = if (toInk[index] <= gapLimit) 1 else 0

        var seed = sy * width + sx
        if (barrier[seed].toInt() != 0) return FillResult.OnInk
        if (wall[seed].toInt() != 0) {
            seed = nearestFree(wall, width, height, sx, sy, ceil(gapRadius).toInt() + 2)
            if (seed < 0) return FillResult.OnInk
        }

        // 2. Flood (4-connected).
        val region = ByteArray(size)
        val queue = IntArray(size)
        var head = 0
        var tail = 0
        region[seed] = 1
        queue[tail++] = seed
        while (head < tail) {
            val i = queue[head++]
            val x = i % width
            val y = (i - x) / width
            if (x == 0 || y == 0 || x == width - 1 || y == height - 1) return FillResult.Open
            val n0 = i - 1
            val n1 = i + 1
            val n2 = i - width
            val n3 = i + width
            if (region[n0].toInt() == 0 && wall[n0].toInt() == 0) { region[n0] = 1; queue[tail++] = n0 }
            if (region[n1].toInt() == 0 && wall[n1].toInt() == 0) { region[n1] = 1; queue[tail++] = n1 }
            if (region[n2].toInt() == 0 && wall[n2].toInt() == 0) { region[n2] = 1; queue[tail++] = n2 }
            if (region[n3].toInt() == 0 && wall[n3].toInt() == 0) { region[n3] = 1; queue[tail++] = n3 }
        }

        // 3a. Grow through the gap band (non-ink cells only).
        val grown = region
        val reach = IntArray(size) { -1 }
        head = 0
        tail = 0
        for (i in 0 until size) if (region[i].toInt() != 0) { reach[i] = 0; queue[tail++] = i }
        val bandSteps = ceil(gapRadius).toInt() + 1
        while (head < tail) {
            val i = queue[head++]
            if (reach[i] >= bandSteps) continue
            val x = i % width
            for (k in 0 until 4) {
                val n = when (k) {
                    0 -> if (x > 0) i - 1 else -1
                    1 -> if (x < width - 1) i + 1 else -1
                    2 -> i - width
                    else -> i + width
                }
                if (n < 0 || n >= size || reach[n] != -1 || barrier[n].toInt() != 0) continue
                reach[n] = reach[i] + 1
                grown[n] = 1
                queue[tail++] = n
            }
        }
        // 3b. Tuck under the ink edge.
        var final = grown
        if (tuckRadius > 0) {
            val toArea = chamferDistance(grown, width, height)
            val tuckLimit = (tuckRadius * 3).roundToInt()
            final = ByteArray(size)
            for (i in 0 until size) final[i] = if (toArea[i] <= tuckLimit) 1 else 0
        }

        var area = 0
        var x0 = width
        var y0 = height
        var x1 = 0
        var y1 = 0
        for (i in 0 until size) {
            if (final[i].toInt() == 0) continue
            area += 1
            val x = i % width
            val y = (i - x) / width
            if (x < x0) x0 = x
            if (y < y0) y0 = y
            if (x + 1 > x1) x1 = x + 1
            if (y + 1 > y1) y1 = y + 1
        }

        // 4. Trace, simplify, join.
        val loops = traceMaskLoops(final, width, height)
            .map { dropCollinear(it) }
            .filter { it.size >= 3 && abs(ringArea(it)) >= 2 }
            .sortedByDescending { abs(ringArea(it)) }
        val maxPoints = max(32, options.maxPoints)
        var tolerance = max(0.0, options.simplify)
        var rings = loops.map { simplifyRing(it, tolerance) }
        var total = rings.sumOf { it.size + 2 }
        while (total > maxPoints && tolerance < 64) {
            tolerance *= 1.6
            val t = tolerance
            rings = loops.map { simplifyRing(it, t) }
            total = rings.sumOf { it.size + 2 }
        }
        rings = rings.filter { it.size >= 3 }
        if (rings.isEmpty()) return FillResult.OnInk
        return FillResult.Filled(joinRings(rings), rings.size, area, FillBounds(x0, y0, x1, y1))
    }

    /** Even-odd point test against a joined fill outline: a fill is hit anywhere inside, not only on its edge. */
    fun pointInFill(points: List<FillPoint>, x: Double, y: Double): Boolean {
        var inside = false
        var prev = points.size - 1
        for (index in points.indices) {
            val a = points[index]
            val b = points[prev]
            if ((a.y > y) != (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside
            prev = index
        }
        return inside
    }
}
