package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.famd.isPaperStyle
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import kotlin.math.max
import kotlin.math.min

/** Drawing document stored as `payload.ink` and as `.fanotes/assets/<id>.json`. */
const val INK_SCHEMA_VERSION = 1
const val PAGE_START_WIDTH = 900.0
const val PAGE_START_HEIGHT = 1273.0
const val WRITE_MARGIN_X = 108.0
const val WRITE_MARGIN_Y = 144.0
const val GROW_STEP_X = WRITE_MARGIN_X
const val GROW_STEP_Y = WRITE_MARGIN_Y
const val WRITE_CAP_WIDTH = PAGE_START_WIDTH * 20
const val WRITE_CAP_HEIGHT = PAGE_START_HEIGHT * 40
const val OVERLAY_QUALITY = 1.75
const val OVERLAY_QUALITY_ZOOM = 6.0
const val DEFAULT_PEN_COLOR = "#000000"
const val DEFAULT_PEN_WIDTH = 3.5
const val DEFAULT_PAPER = "dots"

/** Icon-space stroke used when a math figure has no separate line thickness. */
const val FIGURE_ICON_STROKE = 1.75

/**
 * Stroke width inside the 24×24 stamp. `figureLineWidth` is page units, so the
 * stamp size and the line thickness stay independent. A missing width keeps 1.75.
 */
fun figureStampStrokeWidth(baseWidth: Double, figureLineWidth: Double?): Double {
    if (figureLineWidth == null || !figureLineWidth.isFinite() || figureLineWidth <= 0.0 || baseWidth <= 0.0) {
        return FIGURE_ICON_STROKE
    }
    return figureLineWidth * 24.0 / baseWidth
}

/** Matches `pressureWidth` in `inkStrokePaint.ts`. */
fun pressureWidth(baseWidth: Double, pressure: Double, pressureEnabled: Boolean): Double {
    if (!pressureEnabled) return baseWidth
    return baseWidth * (0.4 + max(0.08, pressure) * 1.12)
}

data class StrokePoint(
    val x: Double,
    val y: Double,
    val t: Double,
    val pressure: Double,
    val tiltX: Double,
    val tiltY: Double,
    val pointerType: String,
    /**
     * Fields of the stored point this client does not use, and the stored value of a known field it could not take
     * as it is (a pressure outside 0–1, a time that is no number). Written back unchanged; null for nearly every point.
     */
    val extras: JsonValue.Obj? = null,
)

/** A stored stroke this client cannot draw (no points, a point without coordinates, no object). Kept as it is. */
data class OpaqueStroke(
    /** Its position in the stored stroke list. */
    val index: Int,
    val raw: JsonValue,
)

/**
 * One stroke. Its points live in a [PointBlock] (primitive arrays, see `InkPoints.kt`), read with [x], [y], [pressure] …
 * or, for code that wants objects, through [points]: a read-only view that builds a [StrokePoint] per access and holds
 * none. A stroke drawn before a page grow keeps its stored numbers plus the grows since ([frames]); every reader sees
 * the coordinates of the current page, exactly as a rewrite of every point would have stored them.
 *
 * Immutable. Equality is by value, as with the data class it replaces.
 */
class InkStroke internal constructor(
    internal val block: PointBlock,
    internal val frames: Array<FrameOp>,
    val baseWidth: Double,
    val pressureEnabled: Boolean,
    val color: String,
    val purpose: String? = "handwriting",
    val brush: String? = null,
    val opacity: Double? = null,
    val colorEffect: String? = null,
    val symbolId: String? = null,
    val symbolRotation: Double = 0.0,
    /** Math-figure line thickness in page units. Null keeps the desktop 1.75 icon stroke. */
    val figureLineWidth: Double? = null,
    /** SVG paths of a math figure, in the same 24×24 box as an art symbol. */
    val figurePaths: List<String> = emptyList(),
    /** Fields this client does not edit, preserved on save. */
    val extras: JsonValue.Obj = JsonValue.Obj(),
    /** Stays the same through a page grow (see [reframed]); every other change makes a new id. Used by the undo history. */
    internal val id: Long = nextStrokeId(),
) {
    constructor(
        points: List<StrokePoint>,
        baseWidth: Double,
        pressureEnabled: Boolean,
        color: String,
        purpose: String? = "handwriting",
        brush: String? = null,
        opacity: Double? = null,
        colorEffect: String? = null,
        symbolId: String? = null,
        symbolRotation: Double = 0.0,
        figureLineWidth: Double? = null,
        figurePaths: List<String> = emptyList(),
        extras: JsonValue.Obj = JsonValue.Obj(),
    ) : this(
        blockOf(points), NO_FRAMES, baseWidth, pressureEnabled, color, purpose, brush, opacity, colorEffect, symbolId,
        symbolRotation, figureLineWidth, figurePaths, extras,
    )

    /**
     * Where this stroke's text sits in the note file it was last read from or written to; a save copies that text
     * instead of encoding the stroke again (see `FamdInkWriter`). Null for a stroke that was drawn or changed here.
     */
    @Volatile
    internal var origin: StrokeOrigin? = null

    private var view: List<StrokePoint>? = null

    /**
     * Identity of this stroke for caches (tiles, paths, indexes): the same through a page grow, new for every other
     * change, never reused within the process. Not stored in the note.
     */
    val key: Long get() = id

    /** Read-only view of the points; each access builds a [StrokePoint]. Prefer [x], [y] … in loops over many points. */
    val points: List<StrokePoint>
        get() = view ?: PointsView(this).also { view = it }

    /** Number of points. */
    val pointCount: Int get() = block.size

    fun x(index: Int): Double {
        var value = block.x(index)
        for (frame in frames) value = frame.x(value)
        return value
    }

    fun y(index: Int): Double {
        var value = block.y(index)
        for (frame in frames) value = frame.y(value)
        return value
    }

    fun t(index: Int): Double = block.t(index)
    fun pressure(index: Int): Double = block.pressure(index)
    fun tiltX(index: Int): Double = block.tiltX(index)
    fun tiltY(index: Int): Double = block.tiltY(index)
    fun pointerType(index: Int): String = block.pointerType(index)
    fun pointExtras(index: Int): JsonValue.Obj? = block.extras(index)

    fun point(index: Int): StrokePoint = StrokePoint(
        x(index), y(index), block.t(index), block.pressure(index), block.tiltX(index), block.tiltY(index),
        block.pointerType(index), block.extras(index),
    )

    /** True when some point carries [StrokePoint.extras]. */
    val hasPointExtras: Boolean get() = block.hasExtras

    /** The pointer type every point shares, or null when they differ. */
    val sharedPointerType: String? get() = block.sharedPointerType

    @Volatile
    private var boundsCache: DoubleArray? = null

    /**
     * Bounds of the points in 0–1 page coordinates: [minX, minY, maxX, maxY]. NaN when the stroke has no points or a
     * coordinate that is no finite number. Computed once from the stored bounds (a grow maps them exactly, it is
     * monotonic), never by walking the points.
     */
    fun bounds(): DoubleArray {
        boundsCache?.let { return it }
        var left = block.minX
        var top = block.minY
        var right = block.maxX
        var bottom = block.maxY
        for (frame in frames) {
            left = frame.x(left); right = frame.x(right); top = frame.y(top); bottom = frame.y(bottom)
        }
        return doubleArrayOf(left, top, right, bottom).also { boundsCache = it }
    }

    /** Approximate heap bytes of the point data (shared with every stroke that has the same block). */
    val pointBytes: Long get() = block.bytes

    /** The same stroke read through one more page grow (or several). Shares the points; keeps [id]. */
    internal fun reframed(ops: List<FrameOp>): InkStroke {
        val live = ops.filterNot { it.identity }
        if (live.isEmpty()) return this
        val all = frames + live
        val next = if (all.size > MAX_PENDING_FRAMES) {
            InkStroke(materialize(block, all), NO_FRAMES, baseWidth, pressureEnabled, color, purpose, brush, opacity, colorEffect, symbolId, symbolRotation, figureLineWidth, figurePaths, extras, id)
        } else {
            InkStroke(block, all, baseWidth, pressureEnabled, color, purpose, brush, opacity, colorEffect, symbolId, symbolRotation, figureLineWidth, figurePaths, extras, id)
        }
        return next
    }

    fun copy(
        points: List<StrokePoint> = this.points,
        baseWidth: Double = this.baseWidth,
        pressureEnabled: Boolean = this.pressureEnabled,
        color: String = this.color,
        purpose: String? = this.purpose,
        brush: String? = this.brush,
        opacity: Double? = this.opacity,
        colorEffect: String? = this.colorEffect,
        symbolId: String? = this.symbolId,
        symbolRotation: Double = this.symbolRotation,
        figureLineWidth: Double? = this.figureLineWidth,
        figurePaths: List<String> = this.figurePaths,
        extras: JsonValue.Obj = this.extras,
    ): InkStroke {
        val samePoints = points === view
        return InkStroke(
            if (samePoints) block else blockOf(points),
            if (samePoints) frames else NO_FRAMES,
            baseWidth, pressureEnabled, color, purpose, brush, opacity, colorEffect, symbolId, symbolRotation,
            figureLineWidth, figurePaths, extras,
        )
    }

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is InkStroke) return false
        if (baseWidth != other.baseWidth || pressureEnabled != other.pressureEnabled || color != other.color ||
            purpose != other.purpose || brush != other.brush || opacity != other.opacity ||
            colorEffect != other.colorEffect || symbolId != other.symbolId || symbolRotation != other.symbolRotation ||
            figureLineWidth != other.figureLineWidth || figurePaths != other.figurePaths || extras != other.extras
        ) return false
        if (block === other.block && frames.contentEquals(other.frames)) return true
        return points == other.points
    }

    override fun hashCode(): Int {
        var result = baseWidth.hashCode()
        result = 31 * result + color.hashCode()
        result = 31 * result + pointCount
        if (pointCount > 0) {
            result = 31 * result + x(0).hashCode()
            result = 31 * result + y(0).hashCode()
        }
        return result
    }

    override fun toString(): String =
        "InkStroke(points=$pointCount, baseWidth=$baseWidth, color=$color, purpose=$purpose, brush=$brush, symbolId=$symbolId)"
}

/** The read-only point list of a stroke. Holds no points: each [get] builds one. */
private class PointsView(val stroke: InkStroke) : AbstractList<StrokePoint>(), RandomAccess {
    override val size: Int get() = stroke.pointCount
    override fun get(index: Int): StrokePoint {
        if (index < 0 || index >= stroke.pointCount) throw IndexOutOfBoundsException("$index of ${stroke.pointCount}")
        return stroke.point(index)
    }
}

/**
 * x, y and pressure of point [index] of a point list without building the point when the list is a stroke's view
 * ([InkStroke.points]); for the renderers' loops, which read each point several times.
 */
fun List<StrokePoint>.xAt(index: Int): Double = if (this is PointsView) stroke.x(index) else this[index].x
fun List<StrokePoint>.yAt(index: Int): Double = if (this is PointsView) stroke.y(index) else this[index].y
fun List<StrokePoint>.pressureAt(index: Int): Double = if (this is PointsView) stroke.pressure(index) else this[index].pressure

/** A block for [points]: shared when they are another stroke's unframed view, built otherwise. */
private fun blockOf(points: List<StrokePoint>): PointBlock {
    if (points is PointsView && points.stroke.frames.isEmpty()) return points.stroke.block
    if (points is PointsView) return materialize(points.stroke.block, points.stroke.frames)
    val builder = PointBlockBuilder(points.size)
    for (point in points) builder.add(point)
    return builder.build()
}

/** [block] with [frames] applied to its coordinates, in order. */
private fun materialize(block: PointBlock, frames: Array<FrameOp>): PointBlock {
    val builder = PointBlockBuilder(block.size)
    for (index in 0 until block.size) {
        var x = block.x(index)
        var y = block.y(index)
        for (frame in frames) { x = frame.x(x); y = frame.y(y) }
        builder.add(x, y, block.t(index), block.pressure(index), block.tiltX(index), block.tiltY(index), block.pointerType(index), block.extras(index))
    }
    return builder.build()
}

data class InkDocument(
    val title: String,
    val paperStyle: String,
    val sourceWidth: Double,
    val sourceHeight: Double,
    val strokes: List<InkStroke>,
    val createdAt: String,
    val updatedAt: String,
    /** Paper already inserted on the left and top. Stored as `sourceOriginX` / `sourceOriginY`. */
    val originX: Double = 0.0,
    val originY: Double = 0.0,
    val extras: JsonValue.Obj = JsonValue.Obj(),
    /** Stored strokes this client cannot draw; written back at their place (see [OpaqueStroke]). */
    val opaqueStrokes: List<OpaqueStroke> = emptyList(),
) {
    /**
     * A known field whose stored value this client could not take (a frame under 64 px, an unknown paper) was read
     * with a fallback for drawing; its stored value waits in [extras] and is written back as long as the field still
     * holds that fallback. A real change (the page grew) writes the new value.
     */
    fun toJson(): JsonValue.Obj {
        val obj = toJsonShell(JsonValue.Null)
        val list = ArrayList<JsonValue>(strokes.size + opaqueStrokes.size)
        for (item in storedOrder()) list.add(if (item is InkStroke) item.toJson() else (item as JsonValue).deepCopy())
        obj.put("strokes", JsonValue.Arr(list))
        return obj
    }

    /**
     * The strokes in their stored order: each an [InkStroke] or, for an [OpaqueStroke], its raw value, put back at its
     * place as [toJson] does.
     */
    fun storedOrder(): List<Any> {
        if (opaqueStrokes.isEmpty()) return strokes
        val list = ArrayList<Any>(strokes.size + opaqueStrokes.size)
        list.addAll(strokes)
        for (opaque in opaqueStrokes.sortedBy { it.index }) list.add(opaque.index.coerceIn(0, list.size), opaque.raw)
        return list
    }

    /** [toJson] with [strokesValue] as the value of `strokes` (always the last key). */
    fun toJsonShell(strokesValue: JsonValue): JsonValue.Obj {
        // Other keys first, then the document's own keys in one fixed order, wherever their value comes from, so a
        // second save writes the same bytes as the first.
        val obj = JsonValue.Obj()
        for ((key, value) in extras.fields) if (key !in INK_KEY_ORDER) obj.fields[key] = value.deepCopy()
        fun stored(key: String): JsonValue? = extras.fields[key]?.deepCopy()
        obj.put("schemaVersion", stored("schemaVersion") ?: jsonNumber(INK_SCHEMA_VERSION.toDouble()))
        obj.put("title", jsonString(title))
        obj.put("paperStyle", stored("paperStyle")?.takeIf { parsePaper(it, paperStyle) == paperStyle } ?: jsonString(paperStyle))
        obj.put("sourceWidth", stored("sourceWidth")?.takeIf { parseFrame(it, PAGE_START_WIDTH) == sourceWidth } ?: jsonNumber(sourceWidth))
        obj.put("sourceHeight", stored("sourceHeight")?.takeIf { parseFrame(it, PAGE_START_HEIGHT) == sourceHeight } ?: jsonNumber(sourceHeight))
        obj.put("sourceOriginX", if (originX > 0.0) jsonNumber(originX) else stored("sourceOriginX")?.takeIf { parseOrigin(it) == 0.0 })
        obj.put("sourceOriginY", if (originY > 0.0) jsonNumber(originY) else stored("sourceOriginY")?.takeIf { parseOrigin(it) == 0.0 })
        obj.put("createdAt", stored("createdAt")?.takeIf { it !is JsonValue.Str } ?: jsonString(createdAt))
        obj.put("updatedAt", jsonString(updatedAt))
        obj.put("overlayQuality", stored("overlayQuality") ?: jsonNumber(OVERLAY_QUALITY))
        obj.put("overlayQualityZoom", stored("overlayQualityZoom") ?: jsonNumber(OVERLAY_QUALITY_ZOOM))
        obj.put("strokes", strokesValue)
        return obj
    }
}

/** The document keys [InkDocument.toJson] writes itself, in its order. */
private val INK_KEY_ORDER = setOf(
    "schemaVersion", "title", "paperStyle", "sourceWidth", "sourceHeight", "sourceOriginX", "sourceOriginY",
    "createdAt", "updatedAt", "overlayQuality", "overlayQualityZoom", "strokes",
)

/**
 * Puts a known field, unless [extras][JsonValue.Obj] already holds its stored value and [unchanged] says the field
 * still holds what that stored value reads as: then the stored value stays.
 */
private inline fun JsonValue.Obj.putKnown(key: String, value: JsonValue, unchanged: (JsonValue) -> Boolean) {
    val raw = fields[key]
    if (raw != null && unchanged(raw)) return
    put(key, value)
}

/** Drops a stored value that no longer matches its field (the field was cleared on purpose). */
private inline fun JsonValue.Obj.keepRaw(key: String, unchanged: (JsonValue) -> Boolean) {
    val raw = fields[key] ?: return
    if (!unchanged(raw)) fields.remove(key)
}

private fun parsePaper(raw: JsonValue?, fallback: String): String =
    (raw as? JsonValue.Str)?.value?.takeIf { isPaperStyle(it) } ?: fallback

private fun parseFrame(raw: JsonValue?, fallback: Double): Double =
    (raw as? JsonValue.Num)?.value?.takeIf { it >= 64 } ?: fallback

private fun parseOrigin(raw: JsonValue?): Double =
    (raw as? JsonValue.Num)?.value?.takeIf { it.isFinite() && it > 0.0 } ?: 0.0

/**
 * Known fields are written from the stroke. A stored value this client could not take (an unknown art symbol, a width
 * of 0, figure paths it does not draw) sits in [InkStroke.extras] under its own key and is written back as long as
 * the field still holds what that value reads as.
 */
fun InkStroke.toJson(): JsonValue.Obj =
    toJsonWith(JsonValue.Arr((0 until pointCount).mapTo(ArrayList(pointCount)) { point(it).toJson() }))

/** [toJson] with [points] as the value of `points`. */
fun InkStroke.toJsonWith(points: JsonValue): JsonValue.Obj {
    val obj = extras.deepCopy() as JsonValue.Obj
    obj.put("points", points)
    obj.putKnown("baseWidth", jsonNumber(baseWidth)) { strokeBaseWidth(it) == baseWidth }
    obj.putKnown("pressureEnabled", jsonBool(pressureEnabled)) { strokePressureEnabled(it) == pressureEnabled }
    obj.putKnown("color", jsonString(color)) { strokeColor(it) == color }
    if (purpose != null) obj.put("purpose", jsonString(purpose)) else obj.keepRaw("purpose") { it !is JsonValue.Str }
    if (brush != null) obj.put("brush", jsonString(brush)) else obj.keepRaw("brush") { it !is JsonValue.Str }
    if (opacity != null) obj.put("opacity", jsonNumber(opacity)) else obj.keepRaw("opacity") { it !is JsonValue.Num }
    if (colorEffect != null) obj.put("colorEffect", jsonString(colorEffect)) else obj.keepRaw("colorEffect") { it !is JsonValue.Str }
    if (symbolId != null) {
        obj.put("symbolId", jsonString(symbolId))
        obj.put("symbolRotation", jsonNumber(symbolRotation))
    } else if (figurePaths.isNotEmpty() || figureLineWidth != null) {
        obj.putKnown("symbolRotation", jsonNumber(symbolRotation)) { strokeSymbolRotation(it) == symbolRotation }
    }
    if (figureLineWidth != null) obj.put("figureLineWidth", jsonNumber(figureLineWidth)) else obj.keepRaw("figureLineWidth") { strokeFigureLineWidth(it) == null }
    // Graph strokes keep their own `graphPaths` (in extras); figurePaths only mirrors them for drawing.
    if (figurePaths.isNotEmpty() && !extras.fields.containsKey("graphPaths") && !extras.fields.containsKey("graphExpression")) {
        obj.putKnown("figurePaths", JsonValue.Arr(figurePaths.map { jsonString(it) }.toMutableList())) { figurePathsOf(it) == figurePaths }
    }
    return obj
}

fun StrokePoint.toJson(): JsonValue.Obj = JsonValue.Obj().also { obj ->
    obj.put("x", jsonNumber(x))
    obj.put("y", jsonNumber(y))
    obj.put("t", jsonNumber(t))
    obj.put("pressure", jsonNumber(pressure))
    obj.put("tiltX", jsonNumber(tiltX))
    obj.put("tiltY", jsonNumber(tiltY))
    obj.put("pointerType", jsonString(pointerType))
    val more = extras ?: return@also
    for ((key, raw) in more.fields) {
        val unchanged = when (key) {
            "t" -> pointNumber(raw, 0.0) == t
            "pressure" -> pointPressure(raw) == pressure
            "tiltX" -> pointNumber(raw, 0.0) == tiltX
            "tiltY" -> pointNumber(raw, 0.0) == tiltY
            "pointerType" -> pointPointer(raw) == pointerType
            "x", "y" -> false
            else -> true
        }
        if (unchanged) obj.fields[key] = raw.deepCopy()
    }
}

private fun pointNumber(raw: JsonValue?, fallback: Double): Double = (raw as? JsonValue.Num)?.value ?: fallback
private fun pointPressure(raw: JsonValue?): Double = ((raw as? JsonValue.Num)?.value ?: 0.5).coerceIn(0.0, 1.0)
private fun pointPointer(raw: JsonValue?): String = (raw as? JsonValue.Str)?.value ?: "pen"
private fun strokeBaseWidth(raw: JsonValue?): Double = (raw as? JsonValue.Num)?.value?.takeIf { it > 0 } ?: DEFAULT_PEN_WIDTH
private fun strokePressureEnabled(raw: JsonValue?): Boolean = (raw as? JsonValue.Bool)?.value ?: true
private fun strokeColor(raw: JsonValue?): String = (raw as? JsonValue.Str)?.value ?: DEFAULT_PEN_COLOR
private fun strokeSymbolRotation(raw: JsonValue?): Double = (raw as? JsonValue.Num)?.value?.takeIf { it.isFinite() } ?: 0.0
private fun strokeFigureLineWidth(raw: JsonValue?): Double? = (raw as? JsonValue.Num)?.value?.takeIf { it.isFinite() && it > 0.0 }

private val KNOWN_STROKE_KEYS = setOf(
    "points", "baseWidth", "pressureEnabled", "color", "purpose", "brush", "opacity", "colorEffect",
    "symbolId", "symbolRotation", "figureLineWidth", "figurePaths",
)

fun parseInkDocument(value: JsonValue.Obj?, title: String, paperStyle: String, now: String): InkDocument {
    if (value == null) return newInkDocument(title, paperStyle, now)
    val style = parsePaper(value["paperStyle"], paperStyle)
    val strokes = ArrayList<InkStroke>()
    val opaque = ArrayList<OpaqueStroke>()
    (value.array("strokes")?.items ?: emptyList()).forEachIndexed { index, item ->
        val stroke = (item as? JsonValue.Obj)?.let(::parseStroke)
        // Nothing is dropped: a stroke this client cannot draw stays in the file at its place.
        if (stroke != null) strokes += stroke else opaque += OpaqueStroke(index, item.deepCopy())
    }
    val extras = JsonValue.Obj()
    for ((key, item) in value.fields) {
        if (key !in DOCUMENT_KEYS) extras.fields[key] = item.deepCopy()
    }
    // Stored values read with a fallback are kept as they are (see InkDocument.toJson).
    fun keepIf(key: String, differs: Boolean) {
        val raw = value[key] ?: return
        if (differs) extras.fields[key] = raw.deepCopy()
    }
    val width = parseFrame(value["sourceWidth"], PAGE_START_WIDTH)
    val height = parseFrame(value["sourceHeight"], PAGE_START_HEIGHT)
    val originX = parseOrigin(value["sourceOriginX"])
    val originY = parseOrigin(value["sourceOriginY"])
    keepIf("paperStyle", (value["paperStyle"] as? JsonValue.Str)?.value != style)
    keepIf("sourceWidth", (value["sourceWidth"] as? JsonValue.Num)?.value != width)
    keepIf("sourceHeight", (value["sourceHeight"] as? JsonValue.Num)?.value != height)
    // An origin of 0 is not written (see toJson), so any stored value then stays as it is.
    keepIf("sourceOriginX", originX == 0.0)
    keepIf("sourceOriginY", originY == 0.0)
    keepIf("createdAt", value["createdAt"] !is JsonValue.Str)
    return InkDocument(
        title = value.string("title")?.takeIf { it.isNotBlank() } ?: title,
        paperStyle = style,
        sourceWidth = width,
        sourceHeight = height,
        strokes = strokes,
        originX = originX,
        originY = originY,
        createdAt = value.string("createdAt") ?: now,
        updatedAt = value.string("updatedAt") ?: now,
        extras = extras,
        opaqueStrokes = opaque,
    )
}

/** Fields [InkDocument] holds itself. schemaVersion and the overlay quality stay in extras as stored. */
private val DOCUMENT_KEYS = setOf(
    "title", "paperStyle", "sourceWidth", "sourceHeight",
    "sourceOriginX", "sourceOriginY",
    "createdAt", "updatedAt", "strokes",
)

/**
 * A stroke, or null when this client cannot draw it: no points, or a point that is no object or has no numeric
 * x and y. The caller keeps such a stroke as an [OpaqueStroke].
 */
internal fun parseStroke(obj: JsonValue.Obj): InkStroke? {
    val items = obj.array("points")?.items ?: return null
    if (items.isEmpty()) return null
    val points = PointBlockBuilder(items.size)
    for (item in items) {
        val point = item as? JsonValue.Obj ?: return null
        if (!addJsonPoint(points, point)) return null
    }
    return strokeFromFields(obj, points.build())
}

/**
 * Adds a stored point object to [points] the way the model reads it, or returns false when it has no numeric x and y.
 * Values this client could not take as they are stay in the point's extras (see [StrokePoint.extras]).
 */
internal fun addJsonPoint(points: PointBlockBuilder, point: JsonValue.Obj): Boolean {
    val x = point.double("x") ?: return false
    val y = point.double("y") ?: return false
    var more: JsonValue.Obj? = null
    for ((key, raw) in point.fields) {
        val keep = when (key) {
            "x", "y" -> false
            "t", "tiltX", "tiltY" -> raw !is JsonValue.Num
            "pressure" -> (raw as? JsonValue.Num)?.value?.let { it < 0.0 || it > 1.0 } ?: true
            "pointerType" -> raw !is JsonValue.Str
            else -> true
        }
        if (keep) (more ?: JsonValue.Obj().also { more = it }).fields[key] = raw.deepCopy()
    }
    points.add(
        x, y,
        pointNumber(point["t"], 0.0),
        pointPressure(point["pressure"]),
        pointNumber(point["tiltX"], 0.0),
        pointNumber(point["tiltY"], 0.0),
        pointPointer(point["pointerType"]),
        more,
    )
    return true
}

/**
 * The stroke fields of a stored stroke object [obj] (its points are read separately into [points]). Keys of the
 * packed v2 form are not fields; the caller passes a stroke without them or one they were removed from.
 */
internal fun strokeFromFields(obj: JsonValue.Obj, points: PointBlock): InkStroke {
    val extras = JsonValue.Obj()
    for ((key, item) in obj.fields) {
        if (key !in KNOWN_STROKE_KEYS) extras.fields[key] = item.deepCopy()
    }
    val rawSymbol = obj["symbolId"]
    val symbolId = (rawSymbol as? JsonValue.Str)?.value?.takeIf { artSymbol(it) != null }
    val paths = figurePathsOf(obj).ifEmpty { if (obj.fields.containsKey("graphPaths") || obj.fields.containsKey("graphExpression")) graphPathsOf(obj) else emptyList() }
    // Stored values this client reads with a fallback stay as they are (see InkStroke.toJson).
    fun keep(key: String, differs: (JsonValue) -> Boolean) {
        val raw = obj[key] ?: return
        if (differs(raw)) extras.fields[key] = raw.deepCopy()
    }
    keep("baseWidth") { (it as? JsonValue.Num)?.value?.let { width -> width <= 0 } ?: true }
    keep("pressureEnabled") { it !is JsonValue.Bool }
    keep("color") { it !is JsonValue.Str }
    keep("purpose") { it !is JsonValue.Str }
    keep("brush") { it !is JsonValue.Str }
    keep("opacity") { it !is JsonValue.Num }
    keep("colorEffect") { it !is JsonValue.Str }
    // An art symbol of a newer client: drawn as plain ink here, written back with its id and rotation.
    if (rawSymbol != null && symbolId == null) {
        extras.fields["symbolId"] = rawSymbol.deepCopy()
        obj["symbolRotation"]?.let { extras.fields["symbolRotation"] = it.deepCopy() }
    } else {
        val figureLine = strokeFigureLineWidth(obj["figureLineWidth"])
        // A plain stroke does not write its rotation, so a stored one stays as it is.
        val writesRotation = symbolId != null || paths.isNotEmpty() || figureLine != null
        keep("symbolRotation") { !writesRotation || strokeSymbolRotation(it) != (it as? JsonValue.Num)?.value }
    }
    keep("figureLineWidth") { strokeFigureLineWidth(it) == null }
    val graph = obj.fields.containsKey("graphPaths") || obj.fields.containsKey("graphExpression")
    // A graph writes its own paths, never figurePaths: a stored list stays as it is, as does one with entries not drawn here.
    keep("figurePaths") { raw -> graph || figurePathsOf(raw) != (raw as? JsonValue.Arr)?.items?.map { (it as? JsonValue.Str)?.value } }
    return InkStroke(
        block = points,
        frames = NO_FRAMES,
        baseWidth = strokeBaseWidth(obj["baseWidth"]),
        pressureEnabled = strokePressureEnabled(obj["pressureEnabled"]),
        color = strokeColor(obj["color"]),
        purpose = obj.string("purpose"),
        brush = obj.string("brush"),
        opacity = obj.double("opacity"),
        colorEffect = obj.string("colorEffect"),
        symbolId = symbolId,
        symbolRotation = strokeSymbolRotation(obj["symbolRotation"]),
        figureLineWidth = strokeFigureLineWidth(obj["figureLineWidth"]),
        // A desktop function graph has no figurePaths; draw its graph paths the same way.
        figurePaths = paths,
        extras = extras,
    )
}

private fun figurePathsOf(obj: JsonValue.Obj): List<String> = figurePathsOf(obj["figurePaths"])

private fun figurePathsOf(raw: JsonValue?): List<String> {
    val items = (raw as? JsonValue.Arr)?.items ?: return emptyList()
    return items.mapNotNull { item ->
        (item as? JsonValue.Str)?.value?.takeIf { it.isNotEmpty() && it.length <= 64_000 }
    }.take(128)
}

fun newInkDocument(title: String, paperStyle: String, now: String) = InkDocument(
    title = title,
    paperStyle = if (isPaperStyle(paperStyle)) paperStyle else DEFAULT_PAPER,
    sourceWidth = PAGE_START_WIDTH,
    sourceHeight = PAGE_START_HEIGHT,
    strokes = emptyList(),
    createdAt = now,
    updatedAt = now,
)

/**
 * Grows the page around a sample in current page pixels. A mark inside the
 * left or top margin inserts origin paper; a mark inside the right or bottom
 * margin extends that edge. Existing strokes keep their page-pixel position.
 *
 * [onSheet] says whether page px lie on a sheet or picture of the note. There only the bottom grows: the print is laid
 * out from the page's width and corner, so any other growth moves it under the ink. Null: the page grows everywhere.
 */
fun growDocument(document: InkDocument, pageX: Double, pageY: Double, onSheet: ((Double, Double) -> Boolean)? = null): GrownInk {
    val width = document.sourceWidth
    val height = document.sourceHeight
    if (width < 1.0 || height < 1.0 || !pageX.isFinite() || !pageY.isFinite()) return GrownInk(document, 0.0, 0.0)
    var grown = growPageFromMark(width, height, document.originX, document.originY, pageX / width, pageY / height)
    val movesPrint = grown.width != width || grown.padX != 0.0 || grown.padY != 0.0
    if (movesPrint && onSheet != null && onSheet(pageX, pageY)) {
        val bottom = growWriteExtent(pageY / height, height, WRITE_MARGIN_Y, GROW_STEP_Y)
        grown = GrownPage(width, max(height, min(WRITE_CAP_HEIGHT, bottom)), 0.0, 0.0)
    }
    if (grown.padX == 0.0 && grown.padY == 0.0 && grown.width == width && grown.height == height) {
        return GrownInk(document, 0.0, 0.0)
    }
    return GrownInk(growInkPage(document, grown.width, grown.height, grown.padX, grown.padY), grown.padX, grown.padY)
}

/**
 * The page grown to [nextWidth] x [nextHeight] sheet px with [padX] / [padY] px of paper put in at the left / top,
 * as the desktop's page grow does it: ink, section headers and band edges stay on their paper pixel, and the ink
 * of folded sections moves with a left pad.
 */
internal fun growInkPage(document: InkDocument, nextWidth: Double, nextHeight: Double, padX: Double, padY: Double): InkDocument {
    val width = document.sourceWidth
    val height = document.sourceHeight
    val remapped = document.copy(
        sourceWidth = nextWidth,
        sourceHeight = nextHeight,
        originX = document.originX + padX.coerceAtLeast(0.0),
        originY = document.originY + padY.coerceAtLeast(0.0),
        // Every stroke is read through the grow; no point is rewritten (see InkStroke.frames).
        strokes = reframeAll(document.strokes, FrameOp(width, nextWidth, padX, height, nextHeight, padY)),
    )
    val bands = remapSectionBands(remapped, height, nextHeight, padY)
    return remapSectionEdgesX(keepHiddenSectionInkOnPage(bands, padX), width, nextWidth, padX)
}

/** Section headers are y fractions of the sheet: a grow moves them like ink. Every other section field is kept. */
private fun remapSectionBands(document: InkDocument, prevHeight: Double, nextHeight: Double, padY: Double): InkDocument {
    val sections = sectionsOf(document)
    if (sections.isEmpty()) return document
    return withSections(document, sections.map { section ->
        section.copy(
            top = keepMarkOnPage(section.top, prevHeight, nextHeight, padY),
            bodyTop = keepMarkOnPage(section.bodyTop, prevHeight, nextHeight, padY),
        )
    })
}

/** The band edges are x fractions of the sheet: a left pad or a wider sheet remaps them like ink (desktop `setPageExtent`). */
private fun remapSectionEdgesX(document: InkDocument, prevWidth: Double, nextWidth: Double, padX: Double): InkDocument {
    val pad = if (padX.isFinite()) max(0.0, padX) else 0.0
    if (kotlin.math.abs(nextWidth - prevWidth) < STAY_PUT_PAD_EPSILON && pad == 0.0) return document
    return keepSectionEdgesOnPage(document, prevWidth, nextWidth, pad)
}

/**
 * Grow the page to the right or the bottom without moving ink that is already there.
 * Handwriting synthesis uses this when the typed text is taller than the sheet.
 */
fun extendPage(document: InkDocument, targetWidth: Double, targetHeight: Double): InkDocument {
    // Never smaller than the page already is, even past the cap: shrinking would push ink beyond 1.0.
    val width = max(document.sourceWidth, min(WRITE_CAP_WIDTH, max(document.sourceWidth, targetWidth)))
    val height = max(document.sourceHeight, min(WRITE_CAP_HEIGHT, max(document.sourceHeight, targetHeight)))
    if (width == document.sourceWidth && height == document.sourceHeight) return document
    return remapSectionBands(
        document.copy(
            sourceWidth = width,
            sourceHeight = height,
            strokes = reframeAll(document.strokes, FrameOp(document.sourceWidth, width, 0.0, document.sourceHeight, height, 0.0)),
        ),
        document.sourceHeight,
        height,
        0.0,
    ).let { remapSectionEdgesX(it, document.sourceWidth, width, 0.0) }
}

/** [strokes] read through one more page grow [op]; shares every point. */
internal fun reframeAll(strokes: List<InkStroke>, op: FrameOp): List<InkStroke> {
    if (op.identity) return strokes
    val single = listOf(op)
    return strokes.map { it.reframed(single) }
}

fun rescale(document: InkDocument, width: Double, height: Double): InkDocument {
    val scaleX = document.sourceWidth / width
    val scaleY = document.sourceHeight / height
    return document.copy(
        sourceWidth = width,
        sourceHeight = height,
        strokes = document.strokes.map { stroke ->
            stroke.copy(points = stroke.points.map { it.copy(x = it.x * scaleX, y = it.y * scaleY) })
        },
    )
}

fun rescalePoints(points: List<StrokePoint>, scaleX: Double, scaleY: Double) =
    points.map { it.copy(x = it.x * scaleX, y = it.y * scaleY) }
