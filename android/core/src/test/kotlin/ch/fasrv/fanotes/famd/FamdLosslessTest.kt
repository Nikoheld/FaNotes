package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * Read → save of a note this client did not edit must lose nothing, and encode → decode → encode must be a fixed
 * point. The notes are generated (seeded), with what other clients may write: unknown keys on every level, unknown
 * art symbols, strokes without points, odd frames, points outside 0–1, raw values the model cannot hold.
 */
class FamdLosslessTest {
    private val now = "2026-12-01T08:00:00.000Z"

    /** What NoteStore.save does with an unedited note, at the codec level. */
    private fun resave(text: String): String {
        val parsed = parseFamd(text)
        val payload = assertNotNull(parsed.payload, "the file must read back")
        val document = parseInkDocument(payload.obj("ink"), "Notiz", payload.string("paperStyle") ?: "dots", now)
        val next = JsonValue.Obj(LinkedHashMap(payload.fields))
        next.put("ink", document.toJson())
        return serializeFamd(parsed.markdown, next, famdEncodingForSave(text))
    }

    private fun documentOf(text: String): InkDocument {
        val payload = parseFamd(text).payload!!
        return parseInkDocument(payload.obj("ink"), "Notiz", payload.string("paperStyle") ?: "dots", now)
    }

    @Test
    fun generatedNotesRoundTripByteIdenticallyAndLoseNothing() {
        repeat(250) { seed ->
            val random = Random(seed)
            val ink = randomInk(random)
            val payload = jsonObject(
                "schema" to jsonString(FAMD_SCHEMA),
                "updatedAt" to jsonString(now),
                "ink" to ink,
                "worksheets" to jsonArray(),
                "pdfFrame" to jsonNumber(2.0),
                "futureTopLevel" to jsonObject("nested" to jsonArray(jsonString("kept"), jsonNumber(7.0))),
            )
            val encoding = if (random.nextBoolean()) "v2" else "v1"
            val original = serializeFamd("# Notiz $seed\n\nText.", payload, encoding)
            val rawInk = parseFamd(original).payload!!.obj("ink")

            val first = resave(original)
            val second = resave(first)
            assertEquals(first, second, "seed $seed: encode → decode → encode is not byte-identical")
            assertEquals(documentOf(first).toJson().stringify(), documentOf(second).toJson().stringify(), "seed $seed: decode differs")

            val saved = parseFamd(first).payload!!
            assertEquals(jsonObject("nested" to jsonArray(jsonString("kept"), jsonNumber(7.0))).stringify(), saved["futureTopLevel"]!!.stringify())
            if (rawInk != null) assertSubset(rawInk, saved.obj("ink")!!, "seed $seed: ink")
        }
    }

    /** Every key of [raw] (on every level) is in [saved] with the same value; `updatedAt` and `title` are the save's own. */
    private fun assertSubset(raw: JsonValue.Obj, saved: JsonValue.Obj, where: String) {
        for ((key, value) in raw.fields) {
            if (key == "updatedAt" || key == "title") continue
            val kept = saved[key]
            assertNotNull(kept, "$where: $key was dropped")
            if (key == "strokes") {
                val before = (value as JsonValue.Arr).items
                val after = (kept as JsonValue.Arr).items
                assertEquals(before.size, after.size, "$where: a stroke was dropped")
                before.zip(after).forEachIndexed { index, (a, b) ->
                    if (a is JsonValue.Obj && b is JsonValue.Obj) assertStroke(a, b, "$where stroke $index") else assertEquals(a.stringify(), b.stringify(), "$where stroke $index")
                }
            } else {
                assertEquals(value.stringify(), kept.stringify(), "$where: $key changed")
            }
        }
    }

    private fun assertStroke(raw: JsonValue.Obj, saved: JsonValue.Obj, where: String) {
        for ((key, value) in raw.fields) {
            val kept = saved[key]
            assertNotNull(kept, "$where: $key was dropped")
            if (key == "points" && value is JsonValue.Arr && kept is JsonValue.Arr) {
                assertEquals(value.items.size, kept.items.size, "$where: a point was dropped")
                value.items.zip(kept.items).forEachIndexed { index, (a, b) ->
                    for ((pointKey, pointValue) in (a as JsonValue.Obj).fields) {
                        val keptValue = (b as JsonValue.Obj)[pointKey]
                        assertNotNull(keptValue, "$where point $index: $pointKey was dropped")
                        if (pointValue is JsonValue.Num && keptValue is JsonValue.Num) {
                            assertEquals(pointValue.value, keptValue.value, "$where point $index: $pointKey changed")
                        } else {
                            assertEquals(pointValue.stringify(), keptValue.stringify(), "$where point $index: $pointKey changed")
                        }
                    }
                }
            } else {
                assertEquals(value.stringify(), kept.stringify(), "$where: $key changed")
            }
        }
    }

    @Test
    fun pointsOutsideThePageAreKeptByWritingVersionOne() {
        val stroke = jsonObject(
            "points" to jsonArray(point(-0.25, 0.5), point(1.5, 1.0000001)),
            "baseWidth" to jsonNumber(3.5),
            "color" to jsonString("#202333"),
        )
        val ink = jsonObject("schemaVersion" to jsonNumber(1.0), "sourceWidth" to jsonNumber(900.0), "sourceHeight" to jsonNumber(1273.0), "strokes" to jsonArray(stroke))
        val payload = jsonObject("schema" to jsonString(FAMD_SCHEMA), "updatedAt" to jsonString(now), "ink" to ink, "worksheets" to jsonArray())
        val text = serializeFamd("", payload, "v2")
        assertTrue(text.contains("fanotes-famd:v1"), "v2 would clamp these points")
        val points = parseFamd(text).payload!!.obj("ink")!!.array("strokes")!!.items.single().let { (it as JsonValue.Obj).array("points")!!.items }
        assertEquals(-0.25, (points[0] as JsonValue.Obj).double("x"))
        assertEquals(1.0000001, (points[1] as JsonValue.Obj).double("y"))
        // An ordinary page still goes to v2.
        val inside = jsonObject("strokes" to jsonArray(jsonObject("points" to jsonArray(point(0.25, 0.5)))))
        assertTrue(serializeFamd("", JsonValue.Obj(LinkedHashMap(payload.fields)).put("ink", inside), "v2").contains("fanotes-famd:v2"))
    }

    @Test
    fun aPayloadOverTheReadersCapIsRefusedBeforeAnythingIsWritten() {
        val payload = jsonObject(
            "schema" to jsonString(FAMD_SCHEMA),
            "updatedAt" to jsonString(now),
            "ink" to JsonValue.Null,
            "worksheets" to jsonArray(),
            "futureBlob" to jsonString("a".repeat(MAX_FAMD_PAYLOAD_CHARS)),
        )
        assertFailsWith<FamdTooLargeException> { serializeFamd("", payload, "v2") }
        assertFailsWith<FamdTooLargeException> { serializeFamd("", payload, "v1") }
        // Just under the cap is written and reads back.
        val fits = JsonValue.Obj(LinkedHashMap(payload.fields)).put("futureBlob", jsonString("a".repeat(MAX_FAMD_PAYLOAD_CHARS - 400)))
        val text = serializeFamd("", fits, "v2")
        assertEquals(FamdIntegrity.INTACT, famdIntegrity(text.encodeToByteArray()))
        assertNotNull(parseFamd(text).payload)
    }

    @Test
    fun integrityCheckFollowsTheReaders() {
        val payload = jsonObject(
            "schema" to jsonString(FAMD_SCHEMA),
            "updatedAt" to jsonString(now),
            "ink" to jsonObject("strokes" to jsonArray(jsonObject("points" to jsonArray(point(0.1, 0.2))))),
            "worksheets" to jsonArray(),
            "textFields" to jsonArray(jsonObject("text" to jsonString("Grüezi 😀 – ok"))),
        )
        for (encoding in listOf("v1", "v2")) {
            val bytes = serializeFamd("# Über\n\nText 😀", payload, encoding).encodeToByteArray()
            assertEquals(FamdIntegrity.INTACT, famdIntegrity(bytes), encoding)
            assertEquals(FamdIntegrity.CORRUPT, famdIntegrity(bytes.copyOf(bytes.size - 10)), "$encoding cut off")
        }
        val v2 = serializeFamd("", payload, "v2").encodeToByteArray()
        val flipped = v2.copyOf().also { it[it.size - 20] = 'Z'.code.toByte() }
        assertEquals(FamdIntegrity.CORRUPT, famdIntegrity(flipped))
        assertEquals(FamdIntegrity.NO_PAYLOAD, famdIntegrity("# Nur Text\n".encodeToByteArray()))
    }

    private fun point(x: Double, y: Double) = jsonObject(
        "x" to jsonNumber(x), "y" to jsonNumber(y), "t" to jsonNumber(1.0), "pressure" to jsonNumber(0.5),
        "tiltX" to jsonNumber(0.0), "tiltY" to jsonNumber(0.0), "pointerType" to jsonString("pen"),
    )

    private fun randomInk(random: Random): JsonValue {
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

    private fun frameValue(random: Random, normal: Double): JsonValue = when (random.nextInt(6)) {
        0 -> jsonNumber(10.0)
        1 -> jsonNumber(0.0)
        2 -> jsonString("wide")
        else -> jsonNumber(normal + random.nextInt(0, 20) * 108.0)
    }

    private fun randomStroke(random: Random): JsonValue {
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

    private fun randomPoint(random: Random): JsonValue {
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

    @Test
    fun theModelKeepsPointExtrasThroughEdits() {
        val raw = parseJson("""{"strokes":[{"points":[{"x":0.1,"y":0.2,"t":1,"pressure":0.5,"tiltX":0,"tiltY":0,"pointerType":"pen","w":3}],"color":"#000000"}]}""") as JsonValue.Obj
        val document = parseInkDocument(raw, "Notiz", "dots", now)
        val moved = document.copy(strokes = document.strokes.map { stroke -> stroke.copy(points = stroke.points.map { it.copy(x = 0.3) }) })
        val point = (moved.toJson().array("strokes")!!.items.single() as JsonValue.Obj).array("points")!!.items.single() as JsonValue.Obj
        assertEquals(0.3, point.double("x"))
        assertEquals(3.0, point.double("w"))
        // The public shape is unchanged: a point is still built from its seven fields.
        assertEquals(null, StrokePoint(0.1, 0.2, 0.0, 0.5, 0.0, 0.0, "pen").extras)
    }
}
