package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.stringify
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class InkSectionsTest {
    @Test
    fun collapsingHidesTheBodyAndExpandingRestoresIt() {
        val stroke = InkStroke(
            points = listOf(StrokePoint(0.2, 0.6, 0.0, 0.5, 0.0, 0.0, "pen")),
            baseWidth = 3.0,
            pressureEnabled = false,
            color = "#202333",
        )
        val document = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(strokes = listOf(stroke))
        val inserted = insertSection(document, 0.2)
        val section = sectionsOf(inserted).single()
        val collapsed = toggleSection(inserted, section.id)
        assertTrue(collapsed.strokes.isEmpty())
        assertTrue(sectionsOf(collapsed).single().collapsed)
        val expanded = toggleSection(collapsed, section.id)
        assertEquals(1, expanded.strokes.size)
        assertTrue(!sectionsOf(expanded).single().collapsed)
        val again = insertSection(inserted, (section.top + section.bodyTop) / 2)
        assertEquals(SECTION_PLACE_BLOCKED, sectionInsertNotice(inserted, again))
        assertEquals(1, sectionsOf(again).size)
        val second = insertSection(inserted, 0.8)
        assertEquals(SECTION_PLACE_DONE, sectionInsertNotice(inserted, second))
        assertEquals(2, sectionsOf(second).size)
    }

    @Test
    fun lassoSelectsTheStrokeInsideTheLoop() {
        val stroke = InkStroke(listOf(StrokePoint(0.5, 0.5, 0.0, 0.4, 0.0, 0.0, "pen")), 2.0, false, "#000000")
        val loop = listOf(
            StrokePoint(0.2, 0.2, 0.0, 0.0, 0.0, 0.0, "pen"),
            StrokePoint(0.8, 0.2, 0.0, 0.0, 0.0, 0.0, "pen"),
            StrokePoint(0.8, 0.8, 0.0, 0.0, 0.0, 0.0, "pen"),
            StrokePoint(0.2, 0.8, 0.0, 0.0, 0.0, 0.0, "pen"),
        )
        assertEquals(setOf(0), lassoHits(listOf(stroke), loop))
        val half = InkStroke(
            listOf(
                StrokePoint(0.5, 0.5, 0.0, 0.4, 0.0, 0.0, "pen"),
                StrokePoint(0.0, 0.0, 0.0, 0.4, 0.0, 0.0, "pen"),
                StrokePoint(0.0, 1.0, 0.0, 0.4, 0.0, 0.0, "pen"),
            ),
            2.0,
            false,
            "#000000",
        )
        assertEquals(emptySet(), lassoHits(listOf(half), loop))
        val moved = applyLasso(listOf(stroke), setOf(0), "move")
        assertEquals(0.54, moved.single().points.single().x, 1e-9)
        val copied = applyLasso(listOf(stroke), setOf(0), "copy")
        assertEquals(2, copied.size)
        assertEquals("#2457d6", applyLasso(listOf(stroke), setOf(0), "recolor", color = "#2457d6").single().color)
        assertEquals(emptyList(), applyLasso(listOf(stroke), setOf(0), "delete"))
        assertEquals("Auswahl verschoben.", lassoActionNotice("move"))
        assertEquals(SELECT_DRAG_NOTICE, SELECT_DRAG_NOTICE)
    }
}

class InkSectionsInsertGeometryTest {
    private fun stroke(vararg ys: Double) = InkStroke(
        points = ys.map { StrokePoint(0.3, it, 0.0, 0.5, 0.0, 0.0, "pen") },
        baseWidth = 3.0,
        pressureEnabled = false,
        color = "#202333",
    )

    private fun docWith(vararg strokes: InkStroke) =
        newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(strokes = strokes.toList())

    @Test
    fun insertingKeepsInkAboveInPlaceAndMovesInkBelowByExactlyTheHeader() {
        val doc = docWith(stroke(0.2), stroke(0.8))
        val h = doc.sourceHeight
        val out = insertSection(doc, 0.5)
        val newH = out.sourceHeight
        assertEquals(h + SECTION_HEADER_PX, newH, 1e-9)
        assertEquals(0.2 * h, out.strokes[0].points[0].y * newH, 1e-6)
        assertEquals(0.8 * h + SECTION_HEADER_PX, out.strokes[1].points[0].y * newH, 1e-6)
        val section = sectionsOf(out).single()
        assertEquals(0.5 * h, section.top * newH, 1e-6)
        assertEquals(0.5 * h + SECTION_HEADER_PX, section.bodyTop * newH, 1e-6)
    }

    @Test
    fun existingHeadersMoveLikeInk() {
        val doc = docWith()
        val h = doc.sourceHeight
        val first = insertSection(doc, 0.2)
        val second = insertSection(first, 0.7)
        val newH = second.sourceHeight
        val sections = sectionsOf(second)
        // The first header stays on its paper pixel; the second sits where the tap was, in the first insert's sheet.
        assertEquals(0.2 * h, sections[0].top * newH, 1e-6)
        assertEquals(0.2 * h + SECTION_HEADER_PX, sections[0].bodyTop * newH, 1e-6)
        assertEquals(0.7 * first.sourceHeight, sections[1].top * newH, 1e-6)
        // A header below the tap moves down by exactly the grow.
        val third = insertSection(second, 0.1)
        val growth = third.sourceHeight - second.sourceHeight
        val after = sectionsOf(third)
        assertEquals(sections[0].top * second.sourceHeight + growth, after[1].top * third.sourceHeight, 1e-6)
        assertEquals(sections[1].top * second.sourceHeight + growth, after[2].top * third.sourceHeight, 1e-6)
    }

    @Test
    fun aHeaderRightAboveAnotherLeavesRoomForTheBody() {
        val first = insertSection(docWith(), 0.5)
        val existing = sectionsOf(first).single()
        val out = insertSection(first, existing.top - 0.02)
        val (added, next) = sectionsOf(out)
        assertTrue((next.top - added.bodyTop) * out.sourceHeight >= 144.0 - 1e-6)
        assertEquals(SECTION_HEADER_PX, (added.bodyTop - added.top) * out.sourceHeight, 1e-6)
    }

    @Test
    fun collapsingKeepsTheTailOfAStrokeThatCrossesTheNextHeader() {
        val long = stroke(0.3, 0.45, 0.6)
        var doc = insertSection(docWith(long), 0.1)
        doc = insertSection(doc, 0.5 * 1.0)
        val sections = sectionsOf(doc)
        val a = sections.first()
        val collapsed = toggleSection(doc, a.id)
        val hidden = sectionsOf(collapsed).first { it.id == a.id }.hidden!!
        // No clamp: the tail below the body end keeps its place relative to the body.
        val tail = hidden.strokes.single().points.maxOf { it.y }
        assertTrue(tail > 1.0, "tail was clamped to $tail")
        val expanded = toggleSection(collapsed, a.id)
        val back = expanded.strokes.single().points.map { it.y * expanded.sourceHeight }
        val before = doc.strokes.single().points.map { it.y * doc.sourceHeight }
        before.zip(back).forEach { (x, y) -> assertEquals(x, y, 1e-6) }
    }
}

class InkSectionsCorruptInkTest {
    private fun documentWith(sectionsJson: String): InkDocument {
        val base = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z")
        val extras = base.extras.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj
        extras.put("sections", ch.fasrv.fanotes.json.parseJson(sectionsJson))
        return base.copy(extras = extras)
    }

    private val goodStroke = """{"points":[{"x":0.1,"y":0.5,"t":0,"pressure":0.5}],"baseWidth":3,"pressureEnabled":false,"color":"#000000"}"""

    @Test
    fun aHiddenStrokeThatDoesNotParseSurvivesAReSave() {
        val bad = """{"points":[],"color":"#ff0000","note":"broken"}"""
        val doc = documentWith(
            """[{"id":"s1","top":0.1,"bodyTop":0.2,"collapsed":true,"hidden":{"widthPx":900,"heightPx":300,"strokes":[$goodStroke,$bad]}}]""",
        )
        val resaved = withSections(doc, sectionsOf(doc))
        val text = resaved.extras.stringify()
        assertTrue("\"note\":\"broken\"" in text, text)
        assertEquals(1, sectionsOf(resaved).single().hidden!!.strokes.size)
        assertEquals(1, sectionsOf(resaved).single().hidden!!.rawStrokes.size)
        // Expanding keeps it as an opaque stroke of the page instead of dropping it.
        val expanded = toggleSection(resaved, "s1")
        assertEquals(1, expanded.opaqueStrokes.size)
        assertTrue("broken" in expanded.toJson().stringify())
    }

    @Test
    fun foldedPicturePlacesSurviveSectionEdits() {
        // Desktop keeps the place of a picture folded away with the body in hidden.pictures (and parked subsections
        // in hidden.sections). Android does not read them, but no edit may drop them.
        val doc = documentWith(
            """[{"id":"s1","top":0.1,"bodyTop":0.2,"collapsed":true,"hidden":{"widthPx":900,"heightPx":300,"strokes":[$goodStroke],""" +
                """"pictures":[{"id":"ws1","y":0.25}],"sections":[{"id":"c1","top":0.5,"bodyTop":0.6,"collapsed":false,"hidden":null}]}},""" +
                """{"id":"s2","top":0.6,"bodyTop":0.65,"collapsed":false,"hidden":null}]""",
        )
        val pictures = """"pictures":[{"id":"ws1","y":0.25}]"""
        // A plain re-save.
        val resaved = withSections(doc, sectionsOf(doc))
        assertTrue(pictures in resaved.extras.stringify(), resaved.extras.stringify())
        assertTrue(""""id":"c1"""" in resaved.extras.stringify())
        // Another section folds and unfolds.
        val folded = toggleSection(toggleSection(resaved, "s2"), "s2")
        assertTrue(pictures in folded.extras.stringify(), folded.extras.stringify())
        // A new header and a left-pad grow rewrite every section.
        val inserted = insertSection(folded, 0.9)
        assertTrue(pictures in inserted.extras.stringify(), inserted.extras.stringify())
        val padded = keepHiddenSectionInkOnPage(inserted, 120.0)
        assertTrue(pictures in padded.extras.stringify(), padded.extras.stringify())
        assertEquals(1020.0, sectionsOf(padded).first { it.id == "s1" }.hidden!!.widthPx)
        // Unfolding the section that holds it brings the ink back; the box and its extra fields go with it.
        val expanded = toggleSection(padded, "s1")
        assertTrue(sectionsOf(expanded).first { it.id == "s1" }.hidden == null)
        assertEquals(1, expanded.strokes.size)
    }

    @Test
    fun aSectionWithAnUnreadableHiddenBoxOrBodyIsKept() {
        val doc = documentWith(
            """[{"id":"s1","top":0.1,"bodyTop":0.2,"collapsed":true,"hidden":{"heightPx":300,"strokes":[$goodStroke]}},""" +
                """{"id":"s2","top":0.5},"junk"]""",
        )
        val resaved = withSections(doc, sectionsOf(doc) + InkSection("s3", 0.7, 0.8))
        val text = resaved.extras.stringify()
        assertTrue("\"heightPx\":300" in text, text)
        assertTrue("\"id\":\"s2\"" in text, text)
        assertTrue("\"junk\"" in text, text)
        assertTrue("\"id\":\"s3\"" in text, text)
        val emptied = withSections(doc, emptyList())
        assertTrue("\"id\":\"s2\"" in emptied.extras.stringify())
    }
}
