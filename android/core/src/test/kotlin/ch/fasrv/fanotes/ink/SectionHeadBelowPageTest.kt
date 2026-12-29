package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * A fold could make the page shorter than the head of the folded section, when the lowest ink was close to the end of the
 * page: past one and a half pages no client read the section, and the handwriting folded away in it was not shown.
 */
class SectionHeadBelowPageTest {
    private val width = 900.0

    private fun stroke(x: Double, top: Double, bottom: Double, height: Double) = InkStroke(
        baseWidth = 3.0,
        color = "#111111",
        pressureEnabled = false,
        points = listOf(
            StrokePoint(x, top / height, 0.0, 0.5, 0.0, 0.0, "pen"),
            StrokePoint(x + 0.1, bottom / height, 12.0, 0.5, 0.0, 0.0, "pen"),
        ),
    )

    private fun emptyDocument(height: Double) =
        newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(sourceWidth = width, sourceHeight = height)

    private fun saved(document: InkDocument): InkDocument =
        parseInkDocument(parseJson(document.toJson().stringify()) as JsonValue.Obj, "Seite", "dots", "2026-01-01T00:00:00.000Z")

    /** Top and bottom of every stroke on the page, in paper px. */
    private fun places(document: InkDocument): List<Pair<Double, Double>> =
        document.strokes.map { stroke -> stroke.points.minOf { it.y } * document.sourceHeight to stroke.points.maxOf { it.y } * document.sourceHeight }

    private fun assertSamePlaces(expected: InkDocument, actual: InkDocument) {
        assertEquals(expected.strokes.size, actual.strokes.size)
        for ((want, got) in places(expected).zip(places(actual))) {
            assertTrue(abs(want.first - got.first) < 0.01 && abs(want.second - got.second) < 0.01, "$want became $got")
        }
    }

    private fun assertHeadsOnPage(document: InkDocument) {
        for (section in sectionsOf(document)) {
            assertTrue(section.bodyTop * document.sourceHeight <= document.sourceHeight + 1e-3, "${section.id}: ${section.bodyTop}")
        }
    }

    /**
     * Ink down to the last row of the page under a header near the top of it: the smallest case. The body reaches past
     * the end of the page. Built as stored, because a section edit would make the page longer below the ink first.
     */
    private fun inkAtTheEnd() = withSections(
        emptyDocument(1273.0).copy(strokes = listOf(stroke(0.2, 600.0, 1270.0, 1273.0))),
        listOf(InkSection("a", 180 / 1273.0, 252 / 1273.0)),
    )

    @Test
    fun foldingTheLastSectionKeepsItsHeadOnThePage() {
        val open = inkAtTheEnd()
        val id = sectionsOf(open).single().id
        val folded = saved(toggleSection(open, id))
        assertHeadsOnPage(folded)
        val section = sectionsOf(folded).single()
        assertEquals(1, section.hidden!!.strokes.size)
        assertTrue(abs(section.top * folded.sourceHeight - 180) < 0.01, "the head stays where it was on the paper")
        // Folded, the page is only as tall as the head needs.
        assertEquals(252.0, folded.sourceHeight)
        var page = saved(toggleSection(folded, id))
        // The first unfold leaves the write margin below the ink (1270 + 144). The body ends 108 below it, so from the
        // second fold on the folded page keeps the 36 between the two, and both heights stay.
        assertEquals(1414.0, page.sourceHeight)
        repeat(10) {
            val again = saved(toggleSection(page, id))
            assertEquals(288.0, again.sourceHeight)
            assertHeadsOnPage(again)
            page = saved(toggleSection(again, id))
            assertEquals(1414.0, page.sourceHeight)
        }
        assertSamePlaces(open, page)
    }

    @Test
    fun aSectionMovedBelowTheLastInkStaysOnThePage() {
        // Two headers at the top, ink under the second down to the end of the page; the first one moves below it all.
        val one = insertSectionWithPictures(emptyDocument(400.0), 0.0, id = "a").document
        val two = insertSectionWithPictures(one, 73 / one.sourceHeight, id = "b").document
        val height = two.sourceHeight
        val written = two.copy(strokes = listOf(stroke(0.2, height - 100, height - 4, height)))
        val moved = reorderSectionWithPictures(written, "a", 1)
        assertTrue(moved.changed)
        assertTrue(moved.document.sourceHeight > height)
        assertHeadsOnPage(saved(moved.document))
        assertEquals(listOf("b", "a"), sectionsOf(saved(moved.document)).map { it.id })
    }

    @Test
    fun atTheMaximumHeightThePageStaysAndTheSectionIsStillRead() {
        val blank = emptyDocument(WRITE_CAP_HEIGHT)
        val edit = insertSectionWithPictures(blank, 1.0, id = "a")
        assertEquals(WRITE_CAP_HEIGHT, edit.document.sourceHeight)
        assertEquals(listOf("a"), sectionsOf(saved(edit.document)).map { it.id })
        val folded = saved(toggleSection(edit.document, "a"))
        assertTrue(folded.sourceHeight <= WRITE_CAP_HEIGHT)
        assertEquals(listOf("a"), sectionsOf(folded).map { it.id })
    }

    /** A page [height] with one open section whose head ends at [bodyTop], then folded: nothing to hide, so no shrink. */
    private fun foldedAt(height: Double, bodyTop: Double): InkDocument {
        val page = withSections(emptyDocument(height), listOf(InkSection("a", bodyTop - 72 / height, bodyTop)))
        val folded = toggleSection(page, "a")
        assertTrue(sectionsOf(folded).single().collapsed)
        return folded
    }

    @Test
    fun aHeadAtTheVeryEndOfAPageOfFractionalHeightDoesNotGrowIt() {
        assertEquals(1273.4, foldedAt(1273.4, 1.0).sourceHeight)
    }

    @Test
    fun aHeadOnAWholePxWithRoundingNoiseGetsNoPxMore() {
        // A hair past the end of the page: it is on it.
        assertEquals(1000.0, foldedAt(1000.0, 1.0 + 1e-13).sourceHeight)
        // Below the end, on px 500 and a hair: the page ends at 500, not at 501.
        assertEquals(500.0, foldedAt(400.0, (500 + 1e-10) / 400).sourceHeight)
    }

    @Test
    fun aPdfSheetDoesNotGrowForAHead() {
        val open = inkAtTheEnd()
        val extras = open.extras.deepCopy() as JsonValue.Obj
        extras.put(PDF_INK_LAYOUT_KEY, JsonValue.Obj())
        val id = sectionsOf(open).single().id
        val pdf = toggleSection(open.copy(extras = extras), id)
        assertTrue(pdf.sourceHeight < toggleSection(open, id).sourceHeight)
    }
}
