package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.json.JsonValue
import kotlin.math.abs
import kotlin.math.floor

/*
 * What a stroke is when two versions of a note are compared (fanotes/docs/INK_MERGE.md, "When two strokes are the same"; the
 * desktop's strokeForm.ts). The desktop fills in defaults and limits when it reads a page and writes them with the next
 * save; this app leaves out what it does not set. Compared as they are written, every stroke of a page that was saved once
 * on the desktop would be a new one: an erased stroke came back and a moved one was there twice.
 * Only for comparing. What is written is a stroke as one of the sides has it.
 */

/** A number other than 0, else the default. */
private fun JsonValue.Obj.numberOr(key: String, fallback: Double): Double = double(key)?.takeIf { it.isFinite() && it != 0.0 } ?: fallback
private fun JsonValue.Obj.filledText(key: String): String? = (fields[key] as? JsonValue.Str)?.value?.takeIf { it.isNotEmpty() }
private fun JsonValue.Obj.isTrue(key: String) = (fields[key] as? JsonValue.Bool)?.value == true

/** Derived from the other fields at every load (paths of a figure or a graph), without a meaning in a file, or read below. */
private val READ_APART = setOf(
    "points", "baseWidth", "pressureEnabled", "purpose", "colorEffect", "opacity", "textureSeed", "keepColor", "construction", "layerId",
    "synthesis", "symbolRotation", "figurePaths", "graphPaths", "liveSheet", "symbolPaths",
)

/** Numbers as text: 1 and 1.0 are the same, and so are 0 and -0. */
private fun number(value: Double) = (value + 0.0).toString()

/** One point without its place. Fields a point has beside these are not kept by the desktop and do not count. */
private fun pointForm(point: JsonValue.Obj): String = listOf(
    number(timeOf(point)),
    number(point.numberOr("pressure", 0.5).coerceIn(0.0, 1.0)),
    number(point.numberOr("tiltX", 0.0).coerceIn(-90.0, 90.0)),
    number(point.numberOr("tiltY", 0.0).coerceIn(-90.0, 90.0)),
    stable((point.fields["pointerType"] as? JsonValue.Str) ?: JsonValue.Str("pen")),
).joinToString(",")

private fun timeOf(point: JsonValue.Obj) = point.double("t")?.takeIf { it.isFinite() } ?: 0.0

/** The points of a stroke this version reads: each has a place. */
private fun pointsOf(stroke: JsonValue?): List<JsonValue.Obj>? {
    val points = (stroke as? JsonValue.Obj)?.array("points")?.items?.takeIf { it.isNotEmpty() } ?: return null
    return points.map { point -> (point as? JsonValue.Obj)?.takeIf { it.double("x") != null && it.double("y") != null } ?: return null }
}

/** A missing seed and seed 1 are the same. */
internal fun seedOf(stroke: JsonValue.Obj): Long = floor(abs(stroke.numberOr("textureSeed", 1.0)).coerceIn(1.0, 2_147_483_647.0) + 0.5).toLong()

/** The pen's times of a stroke's points. */
internal fun strokeTimes(stroke: JsonValue.Obj): List<Double> = stroke.array("points")!!.items.map { timeOf(it as JsonValue.Obj) }

/** The stroke's fields with the defaults filled in, without its points. */
private fun fieldsForm(stroke: JsonValue.Obj): String {
    val symbol = stroke.filledText("symbolId") != null
    val figure = stroke.filledText("figureId") != null
    val expression = stroke.filledText("graphExpression") != null
    val graph = expression || stroke.fields["graphPaths"] is JsonValue.Arr
    val layer = stroke.filledText("layerId")?.takeIf { it.length <= 64 }
    val form = JsonValue.Obj()
    for ((key, value) in stroke.fields) if (value != JsonValue.Null && key !in READ_APART) form.fields[key] = value
    fun put(key: String, value: String) { form.fields[key] = JsonValue.Str(value) }
    put("baseWidth", number(stroke.numberOr("baseWidth", 4.0).coerceIn(0.1, if (figure || graph) 320.0 else if (symbol) 180.0 else 48.0)))
    put("pressureEnabled", ((stroke.fields["pressureEnabled"] as? JsonValue.Bool)?.value != false).toString())
    put("purpose", if ((stroke.fields["purpose"] as? JsonValue.Str)?.value == "art") "art" else "handwriting")
    put("colorEffect", (stroke.fields["colorEffect"] as? JsonValue.Str)?.value ?: "solid")
    put("opacity", number(stroke.numberOr("opacity", 1.0).coerceIn(0.08, 1.0)))
    put("textureSeed", seedOf(stroke).toString())
    if (stroke.isTrue("keepColor")) put("keepColor", "true")
    if (stroke.isTrue("construction") || layer != null) put("construction", "true")
    if (layer != null) put("layerId", layer)
    if (stroke.fields["synthesis"] is JsonValue.Obj) put("synthesis", "true")
    if (symbol || figure) put("symbolRotation", number(stroke.numberOr("symbolRotation", 0.0).coerceIn(-180.0, 180.0)))
    fun paths(key: String) = stroke.array(key)?.takeIf { it.items.isNotEmpty() }
    if (!figure) paths("figurePaths")?.let { form.fields["figurePaths"] = it }
    if (!expression) paths("graphPaths")?.let { form.fields["graphPaths"] = it }
    return stable(form)
}

/** What a stroke is without its place; null for one this version cannot read. */
internal fun strokeLook(stroke: JsonValue?): String? {
    val points = pointsOf(stroke) ?: return null
    return points.joinTo(StringBuilder(fieldsForm(stroke as JsonValue.Obj)), ";", " ") { pointForm(it) }.toString()
}

/** A coordinate as a file keeps it: within the page, in steps of 1/65535. */
private fun inPage(value: Double): Long = floor(value.coerceIn(0.0, 1.0) * 65_535 + 0.5).toLong()

/** The whole stroke as one text: equal texts are the same stroke at the same place of the same page. */
internal fun strokeForm(stroke: JsonValue): String {
    val points = pointsOf(stroke) ?: return "raw ${stable(stroke)}"
    return points.joinTo(StringBuilder(fieldsForm(stroke as JsonValue.Obj)), ";", " ") {
        "${inPage(it.double("x")!!)},${inPage(it.double("y")!!)},${pointForm(it)}"
    }.toString()
}
