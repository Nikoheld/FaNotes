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
