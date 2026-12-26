package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** A page of one size that one app saved again, with its defaults written out, and the other one changed. Shared with the desktop's test. */
class SamePageMergeTest {
    private val file = generateSequence(File("").absoluteFile) { it.parentFile }
        .map { File(it, "fanotes/scripts/fixtures/same-page-cases.json") }.first { it.isFile }

    private fun note(part: JsonValue.Obj, encoding: String) = serializeFamd(
        "# Notiz\n<!-- fanotes-ink:n -->\n",
        emptyFamdPayload("2026-12-25T10:00:00.000Z").also { it.fields.putAll(part.fields) },
        encoding,
    ).encodeToByteArray()

    private fun strokes(from: JsonValue.Obj?) = from?.array("strokes")?.items.orEmpty().map { it as JsonValue.Obj }

    /** A stroke without the places of its points, as it is spelled. */
    private fun spelling(stroke: JsonValue.Obj): String {
        val copy = JsonValue.Obj(LinkedHashMap(stroke.fields))
        copy.fields["points"] = JsonValue.Arr(stroke.array("points")!!.items.mapTo(ArrayList<JsonValue>()) { point ->
            JsonValue.Obj(LinkedHashMap((point as JsonValue.Obj).fields)).also { it.fields.remove("x"); it.fields.remove("y") }
        })
        return stable(copy)
    }

    @Test
    fun anErasedStrokeStaysErasedAndAMovedOneIsThereOnce() {
        val cases = (parseJson(file.readText()) as JsonValue.Obj).array("cases")!!.items.map { it as JsonValue.Obj }
        assertTrue(cases.size >= 11)
        val wrong = ArrayList<String>()
        for (case in cases) for (encoding in listOf("v1", "v2")) {
            val name = "${case.string("id")} ${case.string("title")} ($encoding)"
            val merged = mergeNoteStrict(note(case.obj("base")!!, encoding), note(case.obj("local")!!, encoding), note(case.obj("remote")!!, encoding))
            if (merged == null) { wrong.add("$name: refused"); continue }
            val got = strokes(parseFamd(merged.decodeToString()).payload!!.obj("ink"))
            // What the format itself leaves of the wanted strokes.
            val expected = JsonValue.Obj(LinkedHashMap(case.obj("base")!!.obj("ink")!!.fields)).also { it.fields["strokes"] = case.obj("expected")!!.array("strokes")!! }
            val want = strokes(parseFamd(note(JsonValue.Obj().also { it.fields["ink"] = expected }, encoding).decodeToString()).payload!!.obj("ink"))
            if (got.map(::spelling) != want.map(::spelling)) { wrong.add("$name: ${got.size} strokes, ${want.size} wanted, or spelled differently"); continue }
            for ((a, b) in got.zip(want)) for ((p, q) in a.array("points")!!.items.zip(b.array("points")!!.items)) for (axis in listOf("x", "y")) {
                if (abs((p as JsonValue.Obj).double(axis)!! - (q as JsonValue.Obj).double(axis)!!) > 1.0 / 65_535) wrong.add("$name: a point moved")
            }
        }
        assertEquals(emptyList(), wrong)
    }

    private fun stroke(more: String, x: String = "0.5") = parseJson("""{"points":[{"x":$x,"y":0.5,"t":7}],"color":"#000000"$more}""")

    @Test
    fun whatOneAppLeavesOutIsNoDifferenceAndAnythingElseIs() {
        val plain = strokeForm(stroke(""))
        for (same in listOf(
            ""","baseWidth":4,"pressureEnabled":true,"purpose":"handwriting","colorEffect":"solid","opacity":1,"textureSeed":1""",
            ""","textureSeed":0""", ""","textureSeed":-1""", ""","keepColor":false,"construction":false,"layerId":"","label":null""",
            ""","symbolRotation":20,"liveSheet":[1],"symbolPaths":[1]""",
        )) assertEquals(plain, strokeForm(stroke(same)), same)
        for (other in listOf(
            ""","baseWidth":5""", ""","opacity":0.5""", ""","textureSeed":2""", ""","purpose":"art"""", ""","colorEffect":"neon"""", ""","unknown":1""", ""","id":"a"""",
            ""","layerId":"l"""", ""","construction":true""", ""","synthesis":{}""", ""","figurePaths":[[1]]""", ""","symbolId":"s"""",
        )) assertTrue(plain != strokeForm(stroke(other)), other)
        assertEquals(plain, strokeForm(stroke("", "0.500001")), "one stored step")
        assertTrue(plain != strokeForm(stroke("", "0.5001")))
        assertEquals(strokeForm(stroke(""","symbolId":"s","baseWidth":500""")), strokeForm(stroke(""","symbolId":"s","baseWidth":180,"symbolRotation":0""")))
        assertNotNull(strokeLook(stroke("")))
        assertEquals("raw", strokeForm(parseJson("""{"points":[{"x":0.5}],"color":"#000000"}""")).take(3))
    }
}
