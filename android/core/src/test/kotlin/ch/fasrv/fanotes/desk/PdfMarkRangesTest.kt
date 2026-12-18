package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

class PdfMarkRangesTest {
    // PDFium breaks lines with \r\n; pdf.js joins runs with single spaces. Quotes match either way.
    private val page = "Die Zelle ist die kleinste\r\nEinheit des Lebens. Die Zelle teilt sich."

    private fun painted(marks: List<PdfTextMark>) = pdfMarkRanges(page, marks, 1).map { page.substring(it.start, it.end) }

    @Test
    fun aQuoteIsFoundAcrossLineBreaksAndPaintsEveryOccurrenceWithoutNth() {
        assertEquals(listOf("kleinste\r\nEinheit"), painted(listOf(PdfTextMark("m", 1, "kleinste Einheit", "highlight"))))
        assertEquals(listOf("Zelle", "Zelle"), painted(listOf(PdfTextMark("m", 1, "Zelle", "highlight"))))
        assertEquals(listOf("Zelle"), painted(listOf(PdfTextMark("m", 1, "Zelle", "highlight", nth = 1))))
        assertEquals(emptyList(), painted(listOf(PdfTextMark("m", 1, "Zelle", "highlight", nth = 7))))
        assertEquals(emptyList(), painted(listOf(PdfTextMark("m", 2, "Zelle", "highlight"))), "other pages are not painted")
        assertEquals(emptyList(), painted(listOf(PdfTextMark("m", 1, "D", "highlight"))), "under two characters paints nothing")
        assertEquals(emptyList(), painted(listOf(PdfTextMark("m", 1, "zelle", "highlight"))), "case-sensitive like the desktop")
    }

    @Test
    fun aSelectionStoresItsExactOccurrenceEvenWhenTheQuoteIsUnique() {
        val second = page.lastIndexOf("Zelle")
        val anchor = pdfSelectionAnchor(page, second, second + 5)!!
        assertEquals(1, anchor.nth)
        val unique = page.indexOf("Einheit")
        assertEquals(0, pdfSelectionAnchor(page, unique, unique + 7)!!.nth, "a unique quote is pinned too, so a later copy of the words stays plain")
        val stored = addPdfMark(emptyList(), 1, anchor.quote, nth = anchor.nth, pre = anchor.pre, post = anchor.post)
        assertEquals(listOf("Zelle"), painted(stored))
        assertEquals(second, pdfMarkRanges(page, stored, 1).single().start)
    }

    @Test
    fun oneLetterAndAPartOfAWordAreMarkedExactly() {
        val letter = page.indexOf("e", page.indexOf("Einheit") + 2) // the "e" in "Einheit": E-i-n-h-e-i-t
        val anchor = pdfSelectionAnchor(page, letter, letter + 1)!!
        val marks = addPdfMark(emptyList(), 1, anchor.quote, nth = anchor.nth, pre = anchor.pre, post = anchor.post)
        assertEquals(listOf(letter), pdfMarkRanges(page, marks, 1).map { it.start })
        assertEquals(1, pdfMarkRanges(page, marks, 1).single().end - letter)
        // Part of a word: "elle" of the second "Zelle" only.
        val second = page.lastIndexOf("Zelle")
        val part = pdfSelectionAnchor(page, second + 1, second + 5)!!
        val partMark = addPdfMark(emptyList(), 1, part.quote, nth = part.nth, pre = part.pre, post = part.post)
        assertEquals(listOf(second + 1), pdfMarkRanges(page, partMark, 1).map { it.start })
        assertEquals(second + 5, pdfMarkRanges(page, partMark, 1).single().end)
    }

    @Test
    fun theLaterMarkIsOnTopWhereMarksOverlap() {
        val marks = listOf(
            PdfTextMark("a", 1, "Die Zelle ist", "highlight", nth = 0, color = "#f97316"),
            PdfTextMark("b", 1, "Zelle ist die", "highlight", nth = 0, color = "#38bdf8"),
        )
        val ranges = pdfMarkRanges(page, marks, 1)
        assertEquals(listOf("Die", "Zelle ist die"), ranges.map { page.substring(it.start, it.end) })
        assertEquals(listOf("#f97316", "#38bdf8"), ranges.map { it.color })
    }

    @Test
    fun theAnchorKeepsTheChosenOccurrenceWhenAnotherReaderExtractsMoreText() {
        val second = page.lastIndexOf("Zelle")
        val anchor = pdfSelectionAnchor(page, second, second + 5)!!
        val mark = PdfTextMark("m", 1, anchor.quote, "highlight", nth = anchor.nth, pre = anchor.pre, post = anchor.post)
        // Another reader reads a running head with the same word first, so nth alone moves to the wrong one.
        val other = "Zelle Skript\n$page"
        val chosen = other.lastIndexOf("Zelle")
        assertEquals(listOf(chosen), pdfMarkRanges(other, listOf(mark), 1).map { it.start })
        val withoutAnchor = mark.copy(pre = null, post = null)
        assertEquals(listOf(other.indexOf("Zelle", 1)), pdfMarkRanges(other, listOf(withoutAnchor), 1).map { it.start }, "nth alone lands on the other one")
    }

    @Test
    fun colourAndAnchorSurviveWritingAndAnOlderAppKeepsTheMarkWithoutThem() {
        val marks = addPdfMark(emptyList(), 1, "Zelle", nth = 1, color = "#22c55e", pre = "istdie", post = "teiltsich")
        val written = writePdfMarks("Text\n", marks)
        val read = readPdfMarks(written).single()
        assertEquals("#22c55e", read.color)
        assertEquals("istdie", read.pre)
        assertEquals("teiltsich", read.post)
        assertEquals(1, read.nth)
        val yellow = writePdfMarks("Text\n", addPdfMark(emptyList(), 1, "Zelle", nth = 1, color = "#facc15"))
        assertFalse(yellow.contains("color"), "the default yellow is stored as no colour")
        val legacy = "x\n<!-- fanotes-pdf-marks-v1\n{\"marks\":[{\"id\":\"a\",\"page\":1,\"quote\":\"Zelle\",\"kind\":\"highlight\"}]}\n-->\n"
        val old = readPdfMarks(legacy).single()
        assertNull(old.color)
        assertNull(old.pre)
        assertEquals(listOf("Zelle", "Zelle"), painted(listOf(old)))
        // Same passage again in another colour changes the colour, it does not add a second mark.
        val recoloured = addPdfMark(marks, 1, "Zelle", nth = 1, color = "#38bdf8")
        assertEquals(1, recoloured.size)
        assertEquals("#38bdf8", recoloured.single().color)
        assertEquals(emptyList(), removePdfMark(recoloured, recoloured.single().id))
        assertEquals(null, recolorPdfMark(recoloured, recoloured.single().id, "#facc15").single().color)
    }

    @Test
    fun unmarkingTheMiddleKeepsBothEndsPinnedToTheirOccurrence() {
        val marks = listOf(PdfTextMark("m", 1, "Die Zelle ist die kleinste Einheit", "underline"))
        val from = page.indexOf("die kleinste")
        val next = unmarkPdfRange(marks, 1, page, from, from + "die kleinste".length)
        assertEquals(listOf("Die Zelle ist", "Einheit"), next.map { it.quote })
        assertEquals(listOf("underline", "underline"), next.map { it.kind })
        assertTrue(next.all { it.nth != null && it.page == 1 })
        assertEquals(listOf("Die Zelle ist", "Einheit"), painted(next))
        assertTrue(next.map { it.id }.toSet().size == 2, "pieces get their own ids")
    }

    @Test
    fun unmarkingOneOccurrenceKeepsTheOthers() {
        val marks = listOf(PdfTextMark("m", 1, "Zelle", "highlight"), PdfTextMark("o", 2, "Zelle", "highlight"))
        val second = page.lastIndexOf("Zelle")
        val next = unmarkPdfRange(marks, 1, page, second, second + 5)
        assertEquals(listOf(page.indexOf("Zelle")), pdfMarkRanges(page, next, 1).map { it.start })
        assertTrue(next.any { it.page == 2 && it.id == "o" }, "other pages untouched")
        assertSame(marks, unmarkPdfRange(marks, 1, page, page.indexOf("Einheit"), page.indexOf("Einheit") + 7), "nothing marked there")
        assertSame(marks, unmarkPdfRange(marks, 3, page, 0, 5))
    }

    @Test
    fun selectionsWidenToWordsAndKnowWhetherTheyTouchMarks() {
        val inside = page.indexOf("lein")
        val word = pdfWordAlignedRange(page, inside, inside + 2)!!
        assertEquals("kleinste", page.substring(word.first, word.last + 1))
        assertNull(pdfWordAlignedRange(page, 5, 5))
        val words = pdfWordRanges(page, 0, page.indexOf("ist") + 3).map { page.substring(it.first, it.last + 1) }
        assertEquals(listOf("Die", "Zelle", "ist"), words)
        val ranges = pdfMarkRanges(page, listOf(PdfTextMark("m", 1, "Einheit", "highlight")), 1)
        assertTrue(pdfRangeTouchesMarks(page, ranges, page.indexOf("Einheit") - 3, page.indexOf("Einheit") + 1))
        assertFalse(pdfRangeTouchesMarks(page, ranges, 0, 10))
    }

    @Test
    fun nthIsStoredAndReadInTheDesktopFormat() {
        val markdown = writePdfMarks("# PDF\n", listOf(PdfTextMark("mark-a", 3, "Zelle", "highlight", nth = 2), PdfTextMark("mark-b", 1, "alt", "underline")))
        assertTrue(markdown.contains("\"kind\": \"highlight\",\n      \"nth\": 2\n    }"), markdown)
        val back = readPdfMarks(markdown)
        assertEquals(2, back[0].nth)
        assertNull(back[1].nth)
        // A quote with `-->` inside the JSON does not end the block early (desktop `locateEmbeddedJsonComment`).
        val tricky = writePdfMarks("# PDF\n", listOf(PdfTextMark("mark-c", 1, "a --> b", "highlight")))
        assertEquals("a --> b", readPdfMarks(tricky).single().quote)
        assertEquals("# PDF\n\n", writePdfMarks(tricky, emptyList()))
        // Desktop JSON with nth, read as the desktop reads it.
        val desktop = "Notiz\n<!-- fanotes-pdf-marks-v1\n{\"marks\":[{\"id\":\"mark-x\",\"page\":4,\"quote\":\"Satz\",\"kind\":\"highlight\",\"nth\":0},{\"id\":\"mark-y\",\"page\":4,\"quote\":\"Satz\",\"kind\":\"highlight\",\"nth\":-1}]}\n-->\n"
        assertEquals(listOf(0, null), readPdfMarks(desktop).map { it.nth })
    }

    @Test
    fun aFullNoteRefusesTheNewMarkAndNeverDropsAnOldOne() {
        val full = (0 until PDF_MARKS_ADD_MAX).map { PdfTextMark("f$it", 1, "Wort$it", "highlight", nth = 0) }
        val refused = addPdfMark(full, 1, "neu", nth = 0)
        assertEquals(full.map { it.id }, refused.map { it.id }, "the oldest mark is still there")
        assertEquals(full.size, addPdfMark(full.drop(1), 1, "neu", nth = 0).size)
        assertTrue(pdfMarksHaveRoom(full, 1, "Wort3", 0), "a passage that is marked already takes no room")
        assertFalse(pdfMarksHaveRoom(full, 1, "neu", 0))
        // A file with far more marks than anyone can add keeps all of them through read, write, read.
        val many = (0 until 1500).map { PdfTextMark("g$it", 1 + it % 7, "Zitat $it", "highlight") }
        val text = writePdfMarks("x\n", many)
        assertEquals(1500, readPdfMarks(text).size)
        assertEquals(1500, readPdfMarks(writePdfMarks(text, readPdfMarks(text))).size)
    }
}
