package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.companion.SectionFixtures.decorate
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.readSectionTitle
import ch.fasrv.fanotes.ink.withSections
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SectionBandsTest {
    private val h = SectionFixtures.H

    @Test
    fun aSheetWithoutSectionsHasNoBands() {
        assertTrue(sectionBands(SectionFixtures.base()).isEmpty())
    }

    @Test
    fun bandsCarryCoreGeometryAndTheStoredDesktopFields() {
        var doc = withSections(
            SectionFixtures.base(listOf(SectionFixtures.stroke(0.062), SectionFixtures.stroke(0.4))),
            listOf(InkSection("a", 0.05, 0.09), InkSection("b", 0.3, 0.33), InkSection("c", 0.6, 0.64)),
        )
        doc = decorate(doc, "a", title = "Zellteilung", left = 0.1, right = 0.7)
        doc = decorate(doc, "b", parentId = "a", left = 0.1, right = 0.7)
        val bands = sectionBands(doc)
        assertEquals(listOf("a", "b", "c"), bands.map { it.id })
        val a = bands[0]
        assertEquals("Zellteilung", a.title)
        assertEquals(0.1, a.left, 1e-9)
        // Stored `width` 0.7 is the right edge: the band spans 0.1 .. 0.7.
        assertEquals(0.7, a.right, 1e-9)
        assertEquals(0.6, a.span, 1e-9)
        assertEquals(0.05 * h, a.top, 1e-6)
        assertEquals(0.09 * h, a.bodyTop, 1e-6)
        assertNull(a.parentId)
        // A stroke starting in the header is a handwritten title; the stroke at 0.4 is in b's body, not a header.
        assertTrue(a.headerInk)
        assertFalse(bands[1].headerInk)
        // Core's body of a runs to the first header below it, its own subsection b included.
        assertEquals("a", bands[1].parentId)
        assertEquals(0.3 * h, a.bodyEnd, 1e-6)
        // The subsection ends at the next top-level band.
        assertEquals(0.6 * h, bands[1].bodyEnd, 1e-6)
        // The last band runs to the end of the sheet; defaults are the full width.
        assertEquals(h, bands[2].bodyEnd, 1e-6)
        assertEquals(0.0, bands[2].left, 0.0)
        assertEquals(1.0, bands[2].right, 0.0)
        assertEquals("", bands[2].title)
    }

    @Test
    fun aCollapsedBandCountsItsHiddenStrokesAndHasNoBody() {
        val band = sectionBands(SectionFixtures.collapsedWithInk()).single()
        assertTrue(band.collapsed)
        assertEquals(2, band.hiddenStrokes)
        assertEquals(band.bodyTop, band.bodyEnd, 0.0)
    }

    @Test
    fun edgesAreClampedLikeTheDesktop() {
        var doc = withSections(SectionFixtures.base(), listOf(InkSection("a", 0.1, 0.14), InkSection("b", 0.3, 0.34), InkSection("c", 0.5, 0.54)))
        doc = decorate(doc, "a", left = 0.95, right = 0.5)
        doc = decorate(doc, "b", left = -2.0, right = 0.01)
        doc = decorate(doc, "c", left = 0.2, right = 9.0)
        val bands = sectionBands(doc).associateBy { it.id }
        // Right edge 0.5, left pulled back to 0.22: the span is the minimum.
        assertEquals(0.22, bands.getValue("a").left, 1e-9)
        assertEquals(0.5, bands.getValue("a").right, 1e-9)
        // Right edge raised to 0.28, left to the sheet edge.
        assertEquals(0.0, bands.getValue("b").left, 1e-9)
        assertEquals(0.28, bands.getValue("b").right, 1e-9)
        // Right edge capped at the sheet's right edge.
        assertEquals(0.2, bands.getValue("c").left, 1e-9)
        assertEquals(1.0, bands.getValue("c").right, 1e-9)
    }

    @Test
    fun anOpenBodyWithAHeaderBelowIsResizableAndTheLastIsNot() {
        val bands = sectionBands(SectionFixtures.twoSections())
        assertTrue(bands[0].resizable)
        assertFalse(bands[1].resizable)
        assertFalse(sectionBands(SectionFixtures.collapsedWithInk()).single().resizable)
    }

    @Test
    fun malformedEntriesAreIgnoredAndNeverThrow() {
        val doc = SectionFixtures.base()
        val extras = JsonValue.Obj()
        extras.put("sections", JsonValue.Arr(mutableListOf(
            JsonValue.Str("not an object"),
            jsonObject("id" to jsonString("no-top")),
            jsonObject("id" to jsonString("backwards"), "top" to ch.fasrv.fanotes.json.jsonNumber(0.5), "bodyTop" to ch.fasrv.fanotes.json.jsonNumber(0.4)),
            jsonObject("id" to jsonString("ok"), "top" to ch.fasrv.fanotes.json.jsonNumber(0.2), "bodyTop" to ch.fasrv.fanotes.json.jsonNumber(0.24),
                "title" to ch.fasrv.fanotes.json.jsonNumber(5.0), "left" to jsonString("x"), "width" to jsonString("y")),
        )))
        val bands = sectionBands(doc.copy(extras = extras))
        assertEquals(listOf("ok"), bands.map { it.id })
        assertEquals("", bands[0].title)
        assertEquals(0.0, bands[0].left, 0.0)
        assertEquals(1.0, bands[0].right, 0.0)
        val broken = JsonValue.Obj().also { it.put("sections", JsonValue.Str("x")) }
        assertTrue(sectionBands(doc.copy(extras = broken)).isEmpty())
    }

    @Test
    fun aTitleIsCappedAtOneHundredTwentyAndStripsControls() {
        val doc = decorate(withSections(SectionFixtures.base(), listOf(InkSection("a", 0.1, 0.14))), "a", title = "x".repeat(200))
        assertEquals(120, sectionBands(doc).single().title.length)
        assertEquals("ab", readSectionTitle("\u0007 a\u0000b \n"))
        // A surrogate pair is never cut in half.
        val emoji = "y".repeat(119) + "😀"
        val cut = readSectionTitle(emoji)
        assertEquals(119, cut.length)
        assertFalse(Character.isHighSurrogate(cut.last()))
        assertEquals("", readSectionTitle(null))
    }
}
