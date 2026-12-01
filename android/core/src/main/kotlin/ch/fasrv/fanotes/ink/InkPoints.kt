package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import java.util.concurrent.atomic.AtomicLong

/*
 * Compact point storage. A stroke keeps its points in primitive arrays (one per channel) instead of one object per
 * point: x and y as doubles, the other channels as one value for the whole stroke, as floats when every value of the
 * stroke is a float exactly, or as doubles otherwise. Nothing is rounded, so a stroke written back gives the numbers
 * it was read with. A typical pen stroke takes 20 to 36 bytes per point (an object per point took about 64, its JSON
 * tree about 800).
 */

/** One number per point, stored as compactly as its values allow without changing any of them. */
class NumberColumn private constructor(
    private val constant: Double,
    private val floats: FloatArray?,
    private val doubles: DoubleArray?,
) {
    operator fun get(index: Int): Double {
        val wide = doubles
        if (wide != null) return wide[index]
        val narrow = floats
        if (narrow != null) return narrow[index].toDouble()
        return constant
    }

    /** Heap bytes of the values (array headers included). */
    val bytes: Long get() = (doubles?.let { 16L + 8L * it.size } ?: 0L) + (floats?.let { 16L + 4L * it.size } ?: 0L)

    companion object {
        /** The first [count] values of [values]; the array may be kept as it is. */
        fun of(values: DoubleArray, count: Int): NumberColumn {
            if (count == 0) return NumberColumn(0.0, null, null)
            val first = java.lang.Double.doubleToRawLongBits(values[0])
            var same = true
            var narrow = true
            for (index in 0 until count) {
                val value = values[index]
                val bits = java.lang.Double.doubleToRawLongBits(value)
                if (bits != first) same = false
                if (narrow && java.lang.Double.doubleToRawLongBits(value.toFloat().toDouble()) != bits) narrow = false
                if (!same && !narrow) break
            }
            return when {
                same -> NumberColumn(values[0], null, null)
                narrow -> NumberColumn(0.0, FloatArray(count) { values[it].toFloat() }, null)
                else -> NumberColumn(0.0, null, if (values.size == count) values else values.copyOf(count))
            }
        }
    }
}

/** The pointer type of every point: one name for the stroke (nearly always), a dictionary code, or a name per point. */
class PointerColumn private constructor(
    private val single: String?,
    private val codes: ByteArray?,
    private val names: Array<String>?,
) {
    operator fun get(index: Int): String {
        val one = single
        if (one != null) return one
        val table = codes ?: return names!![index]
        return names!![table[index].toInt() and 0xFF]
    }

    /** The one pointer type of every point, or null when they differ. */
    val shared: String? get() = single

    val bytes: Long get() = (codes?.let { 16L + it.size } ?: 0L) + (names?.let { 16L + 8L * it.size } ?: 0L)

    companion object {
        fun of(values: Array<String?>, count: Int): PointerColumn {
            if (count == 0) return PointerColumn("pen", null, null)
            val first = values[0]!!
            var same = true
            for (at in 1 until count) if (values[at] != first) { same = false; break }
            if (same) return PointerColumn(first, null, null)
            val dictionary = ArrayList<String>()
            val index = HashMap<String, Int>()
            val codes = ByteArray(count)
            for (at in 0 until count) {
                val name = values[at]!!
                var code = index[name]
                if (code == null) {
                    // More than 256 names in one stroke: one name per point (never seen in practice).
                    if (dictionary.size == 256) return PointerColumn(null, null, Array(count) { values[it]!! })
                    code = dictionary.size
                    dictionary += name
                    index[name] = code
                }
                codes[at] = code.toByte()
            }
            return PointerColumn(null, codes, dictionary.toTypedArray())
        }
    }
}

/**
 * The points of a stroke, immutable. [minX] … [maxY] bound the stored coordinates (NaN-free strokes only; a stroke
 * with a non-finite coordinate has NaN bounds and is never culled).
 */
class PointBlock internal constructor(
    val size: Int,
    private val xs: DoubleArray,
    private val ys: DoubleArray,
    private val ts: NumberColumn,
    private val pressures: NumberColumn,
    private val tiltXs: NumberColumn,
    private val tiltYs: NumberColumn,
    private val pointers: PointerColumn,
    /** Sorted indices of the points that have [StrokePoint.extras], and those extras. Null for nearly every stroke. */
    private val extraIndex: IntArray?,
    private val extraValues: Array<JsonValue.Obj>?,
) {
    val minX: Double
    val minY: Double
    val maxX: Double
    val maxY: Double

    init {
        var left = Double.POSITIVE_INFINITY
        var top = Double.POSITIVE_INFINITY
        var right = Double.NEGATIVE_INFINITY
        var bottom = Double.NEGATIVE_INFINITY
        var finite = true
        for (index in 0 until size) {
            val x = xs[index]
            val y = ys[index]
            if (!x.isFinite() || !y.isFinite()) finite = false
            if (x < left) left = x
            if (x > right) right = x
            if (y < top) top = y
            if (y > bottom) bottom = y
        }
        if (!finite || size == 0) {
            left = Double.NaN; top = Double.NaN; right = Double.NaN; bottom = Double.NaN
        }
        minX = left; minY = top; maxX = right; maxY = bottom
    }

    fun x(index: Int): Double = xs[index]
    fun y(index: Int): Double = ys[index]
    fun t(index: Int): Double = ts[index]
    fun pressure(index: Int): Double = pressures[index]
    fun tiltX(index: Int): Double = tiltXs[index]
    fun tiltY(index: Int): Double = tiltYs[index]
    fun pointerType(index: Int): String = pointers[index]

    /** The one pointer type of every point, or null when they differ. */
    val sharedPointerType: String? get() = pointers.shared

    val hasExtras: Boolean get() = extraIndex != null

    fun extras(index: Int): JsonValue.Obj? {
        val keys = extraIndex ?: return null
        val at = java.util.Arrays.binarySearch(keys, index)
        return if (at >= 0) extraValues!![at] else null
    }

    /** Heap bytes of the point data (estimate: arrays exact, extras counted per object). */
    val bytes: Long
        get() = 64L + 2 * (16L + 8L * size) + ts.bytes + pressures.bytes + tiltXs.bytes + tiltYs.bytes + pointers.bytes +
            (extraIndex?.let { 16L + 4L * it.size + 64L * it.size } ?: 0L)

    companion object {
        val EMPTY = PointBlockBuilder(0).build()
    }
}

/** Collects points one by one, then [build]s a [PointBlock] in the most compact exact form. */
class PointBlockBuilder(capacity: Int) {
    private var xs = DoubleArray(maxOf(1, capacity))
    private var ys = DoubleArray(maxOf(1, capacity))
    private var ts = DoubleArray(maxOf(1, capacity))
    private var pressures = DoubleArray(maxOf(1, capacity))
    private var tiltXs = DoubleArray(maxOf(1, capacity))
    private var tiltYs = DoubleArray(maxOf(1, capacity))
    private var pointers = arrayOfNulls<String>(maxOf(1, capacity))
    private var extraIndex: IntArray? = null
    private var extraValues: ArrayList<JsonValue.Obj>? = null
    private var extraCount = 0
    var size = 0
        private set

    private fun grow() {
        val next = maxOf(16, xs.size * 2)
        xs = xs.copyOf(next); ys = ys.copyOf(next); ts = ts.copyOf(next)
        pressures = pressures.copyOf(next); tiltXs = tiltXs.copyOf(next); tiltYs = tiltYs.copyOf(next)
        pointers = pointers.copyOf(next)
    }

    fun add(x: Double, y: Double, t: Double, pressure: Double, tiltX: Double, tiltY: Double, pointerType: String, extras: JsonValue.Obj? = null) {
        if (size == xs.size) grow()
        xs[size] = x; ys[size] = y; ts[size] = t; pressures[size] = pressure; tiltXs[size] = tiltX; tiltYs[size] = tiltY
        pointers[size] = pointerType
        if (extras != null) {
            val keys = extraIndex ?: IntArray(4).also { extraIndex = it }
            if (extraCount == keys.size) extraIndex = keys.copyOf(keys.size * 2)
            extraIndex!![extraCount++] = size
            (extraValues ?: ArrayList<JsonValue.Obj>().also { extraValues = it }).add(extras)
        }
        size++
    }

    fun add(point: StrokePoint) = add(point.x, point.y, point.t, point.pressure, point.tiltX, point.tiltY, point.pointerType, point.extras)

    fun build(): PointBlock = PointBlock(
        size,
        if (xs.size == size) xs else xs.copyOf(size),
        if (ys.size == size) ys else ys.copyOf(size),
        NumberColumn.of(ts, size),
        NumberColumn.of(pressures, size),
        NumberColumn.of(tiltXs, size),
        NumberColumn.of(tiltYs, size),
        PointerColumn.of(pointers, size),
        extraIndex?.copyOf(extraCount),
        extraValues?.toTypedArray(),
    )
}

/**
 * One page grow as the stored 0–1 coordinates see it: [keepMarkOnPage] with these extents and pads. A stroke drawn
 * before a grow keeps its stored numbers and the grows since; reading a coordinate applies them in order, so it is
 * exactly the number a rewrite of every point would have stored.
 */
class FrameOp(
    val prevWidth: Double,
    val nextWidth: Double,
    val padX: Double,
    val prevHeight: Double,
    val nextHeight: Double,
    val padY: Double,
) {
    fun x(value: Double): Double = keepMarkOnPage(value, prevWidth, nextWidth, padX)
    fun y(value: Double): Double = keepMarkOnPage(value, prevHeight, nextHeight, padY)

    /** True when the grow moves no stored coordinate. */
    val identity: Boolean
        get() = kotlin.math.abs(nextWidth - prevWidth) < STAY_PUT_PAD_EPSILON && padX <= 0.0 &&
            kotlin.math.abs(nextHeight - prevHeight) < STAY_PUT_PAD_EPSILON && padY <= 0.0
}

internal val NO_FRAMES = emptyArray<FrameOp>()

/** Grows a stroke is read through before its points are rewritten once (bounds the cost of reading a point). */
internal const val MAX_PENDING_FRAMES = 16

private val strokeIds = AtomicLong(1)

internal fun nextStrokeId(): Long = strokeIds.getAndIncrement()

/**
 * Where an unchanged stroke's text sits in a stored note file, so a save copies it instead of encoding it again.
 * Only used when the file on disk is still the exact version [source] describes.
 */
class StrokeOrigin(val source: InkSource, val start: Int, val end: Int)

/** One version of a note file: its SHA-256 and the payload format (`v1` / `v2`) its strokes are written in. */
class InkSource(val sha256: String, val encoding: String)
