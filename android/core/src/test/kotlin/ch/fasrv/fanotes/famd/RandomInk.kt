package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import kotlin.random.Random

/** Seeded random ink with what other clients may write (the generator of [FamdLosslessTest], shared). */
object RandomInk {
    private const val now = "2026-12-01T08:00:00.000Z"

    fun randomInk(random: Random): JsonValue {
        if (random.nextInt(20) == 0) return JsonValue.Null
        val ink = JsonValue.Obj()
        if (random.nextBoolean()) ink.put("futureInkKey", jsonObject("a" to jsonNumber(random.nextInt(100).toDouble())))
        when (random.nextInt(4)) {
            0 -> Unit // No schemaVersion stored.
            1 -> ink.put("schemaVersion", jsonNumber(1.0))
            2 -> ink.put("schemaVersion", jsonNumber(2.0))
            else -> ink.put("schemaVersion", jsonString("next"))
        }
        ink.put("title", jsonString("Seite"))
        ink.put("paperStyle", jsonString(listOf("dots", "grid", "hexagons", "lines").random(random)))
        ink.put("sourceWidth", frameValue(random, 900.0))
        ink.put("sourceHeight", frameValue(random, 1273.0))
        if (random.nextBoolean()) ink.put("sourceOriginX", listOf(jsonNumber(108.0), jsonNumber(-12.0), jsonString("x"), jsonNumber(0.0)).random(random))
        if (random.nextBoolean()) ink.put("createdAt", if (random.nextBoolean()) jsonString(now) else jsonNumber(1_700_000_000_000.0))
        if (random.nextBoolean()) ink.put("overlayQuality", jsonNumber(listOf(1.75, 2.0, 3.0).random(random)))
        val strokes = JsonValue.Arr()
        repeat(random.nextInt(0, 7)) { strokes.items.add(randomStroke(random)) }
        ink.put("strokes", strokes)
        return ink
    }

    fun frameValue(random: Random, normal: Double): JsonValue = when (random.nextInt(6)) {
        0 -> jsonNumber(10.0)
        1 -> jsonNumber(0.0)
        2 -> jsonString("wide")
        else -> jsonNumber(normal + random.nextInt(0, 20) * 108.0)
    }

    fun randomStroke(random: Random): JsonValue {
        when (random.nextInt(14)) {
            0 -> return jsonNumber(5.0) // Not even an object.
            1 -> return jsonObject("points" to jsonArray(), "figurePaths" to jsonArray(jsonString("M0 0L24 24")), "futureStroke" to jsonBool(true))
            2 -> return jsonObject("color" to jsonString("#ff0000")) // No points at all.
            3 -> return jsonObject("points" to jsonArray(jsonObject("y" to jsonNumber(0.5))), "baseWidth" to jsonNumber(2.0)) // No x.
        }
        val stroke = JsonValue.Obj()
        if (random.nextBoolean()) stroke.put("futureStroke", jsonObject("k" to jsonString("v")))
        val points = JsonValue.Arr()
        repeat(random.nextInt(1, 6)) { points.items.add(randomPoint(random)) }
        stroke.put("points", points)
        stroke.put("baseWidth", if (random.nextInt(6) == 0) jsonNumber(0.0) else jsonNumber(listOf(1.5, 3.5, 8.0).random(random)))
        stroke.put("pressureEnabled", if (random.nextInt(8) == 0) jsonString("yes") else jsonBool(random.nextBoolean()))
        stroke.put("color", if (random.nextInt(8) == 0) jsonNumber(7.0) else jsonString("#2457d6"))
        if (random.nextBoolean()) stroke.put("purpose", if (random.nextInt(5) == 0) jsonNumber(1.0) else jsonString("handwriting"))
        if (random.nextInt(4) == 0) stroke.put("brush", jsonString("pencil"))
        if (random.nextInt(4) == 0) stroke.put("opacity", if (random.nextBoolean()) jsonNumber(0.5) else jsonString("half"))
        when (random.nextInt(5)) {
            0 -> { stroke.put("symbolId", jsonString("symbol-from-the-future")); stroke.put("symbolRotation", jsonNumber(45.0)) }
            1 -> stroke.put("symbolRotation", jsonNumber(90.0)) // A rotation on a plain stroke.
            2 -> { stroke.put("figurePaths", jsonArray(jsonString("M0 0L24 24"), jsonString(""), jsonNumber(3.0))); stroke.put("figureLineWidth", jsonNumber(-1.0)) }
            3 -> { stroke.put("graphExpression", jsonString("x^2")); stroke.put("graphPaths", jsonArray(jsonString("M0 0L1 1"))); stroke.put("figurePaths", jsonArray(jsonString("M0 0L2 2"))) }
            else -> Unit
        }
        return stroke
    }

    fun randomPoint(random: Random): JsonValue {
        val point = JsonValue.Obj()
        // On the 0–1 grid of v2, so a v2 original is no rounding test; points off the page come in now and then.
        val x = if (random.nextInt(12) == 0) 1.25 else random.nextInt(0, 65536) / 65535.0
        point.put("x", jsonNumber(x))
        point.put("y", jsonNumber(random.nextInt(0, 65536) / 65535.0))
        point.put("t", jsonNumber(random.nextInt(0, 10_000).toDouble()))
        point.put("pressure", jsonNumber(if (random.nextInt(10) == 0) 1.5 else random.nextInt(0, 100) / 100.0))
        if (random.nextBoolean()) point.put("tiltX", jsonNumber(random.nextInt(-60, 60).toDouble()))
        point.put("tiltY", jsonNumber(0.0))
        point.put("pointerType", jsonString(listOf("pen", "touch", "mouse").random(random)))
        if (random.nextInt(4) == 0) point.put("futurePoint", jsonObject("w" to jsonNumber(random.nextInt(9).toDouble())))
        return point
    }

}
