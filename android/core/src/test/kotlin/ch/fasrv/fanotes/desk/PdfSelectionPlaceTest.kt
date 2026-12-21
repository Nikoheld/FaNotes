package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PdfSelectionPlaceTest {
    private val page = (1..4).joinToString("\r\n") { "Aufgabe $it: rechne" }

    /** Every character is 10 wide and every line 20 high, as on a page set in one typewriter size. */
    private fun boxOf(range: IntRange): PdfTextBox {
        val line = page.substring(0, range.first).count { it == '\n' }
        val column = range.first - (page.lastIndexOf('\n', range.first) + 1)
        return PdfTextBox(column * 10f, line * 20f, (column + range.last - range.first + 1) * 10f, line * 20f + 15f)
    }

    @Test
    fun theOccurrenceAtTheSelectedPlaceIsTaken() {
        val all = pdfOccurrences(page, "ufg")
        assertEquals(4, all.size)
        for (wanted in all) {
            assertEquals(wanted, pdfSelectedOccurrence(all, boxOf(wanted), emptyList(), ::boxOf), "without a search result")
            assertEquals(wanted, pdfSelectedOccurrence(all, boxOf(wanted), all.map { it.first to boxOf(it) }, ::boxOf))
            assertEquals(wanted, pdfSelectedOccurrence(all, boxOf(wanted), listOf(0 to boxOf(all[0])), ::boxOf), "a wrong hint costs time, not the place")
        }
    }

    @Test
    fun aHintSparesTheRestOfThePage() {
        val letters = pdfOccurrences(page, "e")
        var asked = 0
        val wanted = letters.last()
        assertEquals(wanted, pdfSelectedOccurrence(letters, boxOf(wanted), letters.map { it.first to boxOf(it) }) { asked += 1; boxOf(it) })
        assertEquals(1, asked)
    }

    @Test
    fun boxesCutDifferentlyStillMeetAndAStrangerIsRefused() {
        val all = pdfOccurrences(page, "ufg")
        val place = boxOf(all[2])
        assertEquals(all[2], pdfSelectedOccurrence(all, place.copy(top = place.top - 4f, bottom = place.bottom + 4f), emptyList(), ::boxOf))
        assertNull(pdfSelectedOccurrence(all, PdfTextBox(500f, 500f, 530f, 515f), emptyList(), ::boxOf), "no mark rather than one on another word")
        assertNull(pdfSelectedOccurrence(all, place, emptyList()) { null })
        assertEquals(all[0], pdfSelectedOccurrence(all.take(1), place, emptyList()) { null }, "the only occurrence needs no place")
    }

    /** The marks the desktop writes for these places are the ones written here, and they are painted where they were made. */
    @Test
    fun tabletAndDesktopAgreeOnRepeatedWords() {
        val fixture = parseJson(File("../../fanotes/scripts/fixtures/pdf-marks/tablet-desktop.json").readText()) as JsonValue.Obj
        fun JsonValue.Obj.number(key: String) = double(key)!!.toInt()
        val text = fixture.string("androidText")!!
        val cases = fixture.array("cases")!!.items.map { it as JsonValue.Obj }
        assertTrue(cases.size >= 5)
        for (case in cases) {
            val mark = case.obj("mark")!!
            val start = case.number("start")
            val end = case.number("end")
            val anchor = pdfSelectionAnchor(text, start, end)!!
            assertEquals(PdfSelectionAnchor(mark.string("quote")!!, mark.number("nth"), mark.string("pre").orEmpty(), mark.string("post").orEmpty()), anchor)
            val stored = PdfTextMark(mark.string("id")!!, 1, mark.string("quote")!!, "highlight", mark.number("nth"), mark.string("color"), mark.string("pre"), mark.string("post"))
            for (quote in listOf(stored.quote, case.string("desktopQuote")!!)) {
                val painted = pdfMarkRanges(text, listOf(stored.copy(quote = quote)), 1).single()
                assertEquals(start to end, painted.start to painted.end, "${stored.id}: $quote")
            }
        }
    }

    @Test
    fun aNoticeKeepsClearOfTheTools() {
        val reach = 128
        assertEquals(NoticeSpot(96, 0, 0), noticeSpot(1000, 96, BarBox(300, 0, 700, 96), vertical = false, reach = reach), "pill in the top row")
        assertEquals(NoticeSpot(200, 0, 0), noticeSpot(1000, 96, BarBox(20, 104, 980, 200), vertical = false, reach = reach), "pill below the row in a narrow window")
        assertEquals(NoticeSpot(96, 0, 0), noticeSpot(1000, 96, BarBox(20, 900, 980, 996), vertical = false, reach = reach), "pill at the bottom")
        assertEquals(NoticeSpot(96, 110, 0), noticeSpot(1000, 96, BarBox(10, 200, 110, 900), vertical = true, reach = reach), "rail on the left")
        assertEquals(NoticeSpot(96, 0, 110), noticeSpot(1000, 96, BarBox(890, 200, 990, 900), vertical = true, reach = reach), "rail on the right")
        assertEquals(NoticeSpot(0, 0, 0), noticeSpot(1000, 0, null, vertical = false, reach = reach), "focus mode")
    }
}
