package ch.fasrv.fanotes.recognition

import ch.fasrv.fanotes.desk.replaceTranscriptWord
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

/** The same cases as `fanotes/scripts/check-page-reading.mjs`: both apps keep corrected words and name ink the same way. */
class PageReadingTest {
    private val cases: JsonValue.Obj by lazy {
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, "fanotes/scripts/fixtures/page-reading-cases.json") }.first { it.isFile }
        parseJson(file.readText()) as JsonValue.Obj
    }

    private fun stroke(points: List<List<Double>>) = InkStroke(
        points = points.mapIndexed { index, (x, y) -> StrokePoint(x, y, index * 8.0, 0.5, 0.0, 0.0, "pen") },
        baseWidth = 2.6, pressureEnabled = false, color = "#202333", purpose = "handwriting",
    )

    private fun each(name: String) = cases.array(name)!!.items.map { it as JsonValue.Obj }

    @Test
    fun theUsersWordsWinOverANewReading() {
        for (case in each("merge")) {
            val fresh = case.array("fresh")!!.items.map { it as JsonValue.Obj }.map { ReadLine(it.double("y")!!, it.double("half")!!, it.string("text")!!) }
            val strokes = case.array("strokeYs")!!.items.map { (it as JsonValue.Num).value }
            assertEquals(case.string("expected"), mergeReadLines(case.string("existing")!!, fresh, strokes), case.string("name"))
        }
    }

    @Test
    fun theSearchHasTheReadingAndWhatTheNoteSaysElse() {
        for (case in each("search")) assertEquals(case.string("expected"), searchableTranscript(case.string("stored")!!, case.string("reading")), case.string("name"))
    }

    @Test
    fun aCorrectedLineIsMarked() {
        for (case in each("margin")) {
            assertEquals(
                case.string("expected"),
                replaceTranscriptWord(case.string("transcript")!!, case.string("from")!!, case.string("to")!!, case.double("line")!!.toInt()),
                case.string("name"),
            )
        }
        val kept = mergeTranscript("0.10000\tMaus\n0.2000\talt", listOf(TranscriptEntry(0.5, "Neu", "text")), replace = true)
        assertEquals("0.10000\tMaus\n0.5000\tNeu", kept)
    }

    @Test
    fun inkHasTheDesktopsName() {
        val key = cases.obj("key")!!
        val strokes = key.array("strokes")!!.items.map { points -> stroke((points as JsonValue.Arr).items.map { point -> (point as JsonValue.Arr).items.map { (it as JsonValue.Num).value } }) }
        assertEquals(key.string("expected"), inkReadingKey(strokes, 1))
        assertNotEquals(key.string("expected"), inkReadingKey(strokes, 2))
    }

    @Test
    fun aConversionNeverDropsStoredLinesOfInkThatIsStillThere() {
        fun lines(vararg text: String) = text.map { TranscriptEntry(0.1, it, "text") }
        val stored = "0.1000\tMilch kaufen\n0.2000\tHoile steht dort"
        val page = "Milch kaufen\nHoile steht dort"
        // The user took the first line out and corrected the second.
        assertEquals("0.1000\tHaus steht dort\n0.1000\tMilch kaufen", transcriptAfterConversion(stored, lines("Haus steht dort"), page))
        assertEquals("0.1000\tHaus", transcriptAfterConversion("0.1000\tHoile", lines("Haus"), "Hoile"))
        // A selection or a formula: nothing goes.
        assertEquals("$stored\n0.1000\tNeu", transcriptAfterConversion(stored, lines("Neu"), null))
    }

    @Test
    fun aPartialReadingSaysSo() {
        fun page(json: String) = parsePageReading(ch.fasrv.fanotes.json.parseJson(json))
        assertEquals(true, page("""{"page":[{"y":0.2,"half":0.01,"text":"Hallo"}],"lines":[]}""").whole)
        assertEquals(false, page("""{"page":[],"lines":[],"whole":false}""").whole)
        assertEquals("", page("""{"page":[],"lines":[]}""").transcript())
    }
}
