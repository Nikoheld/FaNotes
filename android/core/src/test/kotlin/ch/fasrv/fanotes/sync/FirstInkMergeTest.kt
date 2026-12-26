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
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The first ink of a note from two devices. The cases are shared with the desktop's test. */
class FirstInkMergeTest {
    private val file = generateSequence(File("").absoluteFile) { it.parentFile }
        .map { File(it, "fanotes/scripts/fixtures/first-ink-cases.json") }.first { it.isFile }

    private fun note(id: String, part: JsonValue.Obj, encoding: String) = serializeFamd(
        "# Notiz\n<!-- fanotes-ink:$id -->\n",
        emptyFamdPayload("2026-12-25T10:00:00.000Z").also { it.fields.putAll(part.fields) },
        encoding,
    ).encodeToByteArray()

    @Test
    fun theSharedCasesGiveTheSameResultAsOnTheDesktop() {
        val cases = (parseJson(file.readText()) as JsonValue.Obj).array("cases")!!.items.map { it as JsonValue.Obj }
        assertTrue(cases.size >= 22)
        for (case in cases) for (encoding in listOf("v1", "v2")) {
            val name = "${case.string("id")} ${case.string("title")} ($encoding)"
            val merged = mergeFirstFamd("# Notiz\n", null, note("l", case.obj("local")!!, encoding), note("r", case.obj("remote")!!, encoding))
            val expected = case.obj("expected")
            if (expected == null) {
                assertEquals("refuse", case.string("expected"), name)
                assertNull(merged, name)
                continue
            }
            val read = parseFamd(assertNotNull(merged, name).decodeToString())
            assertTrue(read.markdown.contains("<!-- fanotes-ink:r -->") && !read.markdown.contains("fanotes-ink:l"), name)
            val ink = read.payload!!.obj("ink")!!
            for (key in listOf("sourceWidth", "sourceHeight", "sourceOriginX", "sourceOriginY")) assertEquals(expected.double(key) ?: 0.0, ink.double(key) ?: 0.0, "$name: $key")
            for ((key, holder) in listOf("noteLinks" to read.payload!!, "sections" to ink)) {
                val ids = holder.array(key)?.items.orEmpty().map { (it as JsonValue.Obj).string("id") }
                assertEquals(expected.array(key)?.items.orEmpty().map { (it as JsonValue.Str).value }, ids, "$name: $key")
            }
            fun strokes(from: JsonValue.Obj) = from.array("strokes")!!.items.map { stroke ->
                (stroke as JsonValue.Obj).array("points")!!.items.map { point -> (point as JsonValue.Obj).double("x")!! to point.double("y")!! }
            }
            val want = strokes(expected)
            val got = strokes(ink)
            assertEquals(want.map { it.size }, got.map { it.size }, name)
            for ((a, b) in want.flatten().zip(got.flatten())) assertTrue(abs(a.first - b.first) <= 1.0 / 65_535 && abs(a.second - b.second) <= 1.0 / 65_535, "$name: $a, $b")
        }
    }

    /** Two pages that together are larger than the paper can get stay two notes (the desktop has no such limit). */
    @Test
    fun aCommonPageOverThePaperLimitIsRefused() {
        fun page(width: Double, originX: Double, y: Double) = JsonValue.Obj().also {
            it.fields["ink"] = parseJson("""{"schemaVersion":1,"title":"Notiz","paperStyle":"dots","sourceWidth":$width,"sourceHeight":1273,"sourceOriginX":$originX,"createdAt":"2026-12-25T10:00:00.000Z","updatedAt":"2026-12-25T10:00:00.000Z","strokes":[{"points":[{"x":0.5,"y":$y,"t":7,"pressure":0.5}],"color":"#000000","baseWidth":2,"pressureEnabled":true}]}""")
        }
        val cap = ch.fasrv.fanotes.ink.WRITE_CAP_WIDTH.toDouble()
        // Paper added on the left here, on the right there: the common page needs both.
        fun merged(right: Double) = mergeFirstFamd("# Notiz\n", null, note("l", page(900.0 + 1_800.0, 1_800.0, 0.2), "v2"), note("r", page(right, 0.0, 0.6), "v2"))
        assertNotNull(merged(cap - 1_800.0), "just fits")
        assertNull(merged(cap - 1_799.0), "one pixel too wide")
    }

    /** The drawing of a PDF has no name of its own: it is united only when both lie on the same pages. */
    @Test
    fun theFirstInkOfAPdfIsUnitedOnTheSamePages() {
        fun note(y: Double, column: Int) = serializeFamd("", emptyFamdPayload("2026-12-25T10:00:00.000Z").also {
            it.fields["ink"] = parseJson("""{"schemaVersion":1,"title":"Blatt","paperStyle":"blank","sourceWidth":900,"sourceHeight":1273,"pdfLayout":{"column":$column,"top":0},"createdAt":"2026-12-25T10:00:00.000Z","updatedAt":"2026-12-25T10:00:00.000Z","strokes":[{"points":[{"x":0.1,"y":$y,"t":0,"pressure":0.5}],"color":"#000000","baseWidth":2,"pressureEnabled":true}]}""")
        }).encodeToByteArray()
        val merged = assertNotNull(mergeFirstFamd(null, null, note(0.2, 700), note(0.6, 700)))
        assertEquals(2, parseFamd(merged.decodeToString()).payload!!.obj("ink")!!.array("strokes")!!.items.size)
        assertNull(mergeFirstFamd(null, null, note(0.2, 700), note(0.6, 640)))
    }
}
