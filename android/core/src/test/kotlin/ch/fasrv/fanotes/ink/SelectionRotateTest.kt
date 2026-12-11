package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

class SelectionRotateTest {
    private val aspect = 1273.0 / 900.0

    private fun line(vararg xy: Triple<Double, Double, Double>) = InkStroke(
        points = xy.map { (x, y, pressure) -> StrokePoint(x, y, 0.0, pressure, 0.0, 0.0, "pen") },
        baseWidth = 6.0,
        pressureEnabled = true,
        color = "#ff00ff",
    )

    private fun near(a: Double, b: Double) = abs(a - b) < 1e-9

    @Test
    fun fourQuarterTurnsGiveBackThePoints() {
        val strokes = listOf(
            line(Triple(0.3, 0.3, 0.2), Triple(0.4, 0.32, 0.8)),
            line(Triple(0.35, 0.28, 0.5), Triple(0.36, 0.35, 0.6)),
            line(Triple(0.8, 0.8, 0.5)),
        )
        val selection = setOf(0, 1)
        val (cx, cy) = assertNotNull(SelectionRotate.center(strokes, selection, 900.0, 1273.0))
        var turned = strokes
        repeat(4) { turned = assertNotNull(SelectionRotate.rotate(turned, selection, cx, cy, 90.0, aspect)) }
        for (index in 0..1) {
            strokes[index].points.forEachIndexed { k, point ->
                val back = turned[index].points[k]
                assertTrue(near(back.x, point.x) && near(back.y, point.y))
                assertEquals(point.pressure, back.pressure)
            }
            assertEquals(strokes[index].baseWidth, turned[index].baseWidth)
        }
        assertSame(strokes[2], SelectionRotate.rotate(strokes, selection, cx, cy, 90.0, aspect)!![2])
    }

    @Test
    fun aTurnIsMeasuredOnPaper() {
        val strokes = listOf(line(Triple(0.3, 0.3, 0.5), Triple(0.4, 0.3, 0.5)))
        val turned = assertNotNull(SelectionRotate.rotate(strokes, setOf(0), 0.35, 0.3, 90.0, aspect))
        val (a, b) = turned[0].points
        assertTrue(near(a.x, 0.35) && near(b.x, 0.35))
        // 0.1 sheet widths of ink become 0.1 / aspect sheet heights: the same length on paper.
        assertTrue(near((b.y - a.y) * aspect, 0.1))
        val free = assertNotNull(SelectionRotate.rotate(strokes, setOf(0), 0.35, 0.3, 37.0, aspect))[0].points
        assertTrue(near(hypot(free[1].x - free[0].x, (free[1].y - free[0].y) * aspect), 0.1))
    }

    @Test
    fun aTurnOverAnEdgeShiftsTheWholeSelection() {
        val strokes = listOf(line(Triple(0.9, 0.01, 0.5), Triple(0.98, 0.01, 0.5)))
        val turned = assertNotNull(SelectionRotate.rotate(strokes, setOf(0), 0.94, 0.01, 90.0, aspect))[0].points
        assertTrue(near(turned.minOf { it.y }, 0.0))
        assertTrue(near((turned.maxOf { it.y } - turned.minOf { it.y }) * aspect, 0.08))
        val tall = listOf(line(Triple(0.5, 0.0, 0.5), Triple(0.5, 1.0, 0.5)))
        assertNull(SelectionRotate.rotate(tall, setOf(0), 0.5, 0.5, 90.0, aspect))
    }

    @Test
    fun stampsTurnWithTheInkAndGraphsStayUpright() {
        val figureExtras = JsonValue.Obj().apply { put("figureId", JsonValue.Str("triangle")) }
        val graphExtras = JsonValue.Obj().apply { put("graphExpression", JsonValue.Str("x")) }
        val dot = StrokePoint(0.5, 0.5, 0.0, 0.5, 0.0, 0.0, "pen")
        val strokes = listOf(
            InkStroke(listOf(dot), 72.0, false, "#000000", purpose = "art", symbolId = "star", symbolRotation = 170.0),
            InkStroke(listOf(dot.copy(x = 0.6)), 72.0, false, "#000000", purpose = "art", extras = figureExtras),
            InkStroke(listOf(dot.copy(y = 0.6)), 72.0, false, "#000000", purpose = "art", extras = graphExtras),
        )
        val turned = assertNotNull(SelectionRotate.rotate(strokes, setOf(0, 1, 2), 0.55, 0.55, 30.0, aspect))
        assertEquals(-160.0, turned[0].symbolRotation, 1e-9)
        assertEquals(30.0, turned[1].symbolRotation, 1e-9)
        assertEquals(0.0, turned[2].symbolRotation)
        assertEquals(15.0, SelectionRotate.snap(22.0))
        assertEquals(180.0, SelectionRotate.snap(-176.0))
    }

    @Test
    fun aFigureTurnsAboutTheSameBoxAsOnTheDesktop() {
        // The same case through the desktop code (inkSelect boundsOfInkIndexes with inkStampExtent, planInkRotation,
        // rotateInkSelection), its numbers pinned in check-select-lasso.mjs too. The figure's drawn box moves the
        // pivot well away from the middle of the bare points (0.40, 0.33).
        val extras = JsonValue.Obj().apply { put("figureId", JsonValue.Str("triangle")) }
        val strokes = listOf(
            InkStroke(
                listOf(StrokePoint(0.30, 0.30, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.42, 0.33, 0.0, 0.5, 0.0, 0.0, "pen")),
                4.0, false, "#000000",
            ),
            InkStroke(
                listOf(StrokePoint(0.5, 0.36, 0.0, 0.5, 0.0, 0.0, "pen")), 120.0, false, "#000000", purpose = "art",
                symbolRotation = 30.0, figureLineWidth = 3.0,
                figurePaths = listOf("M4 12a8 8 0 1 0 16 0", "M3 3C6 9 18 9 21 3", "M2 20Q12 14 22 21", "M5 5h4v6H5z"),
                extras = extras,
            ),
        )
        val extent = assertNotNull(StampExtent.extent(strokes[1], 900.0, 1273.0))
        val desktopExtent = doubleArrayOf(0.42799858867864227, 0.3105332732362139, 0.5699679368558886, 0.41143059164988194)
        desktopExtent.forEachIndexed { k, value -> assertEquals(value, extent[k], 1e-12) }
        val (cx, cy) = assertNotNull(SelectionRotate.center(strokes, setOf(0, 1), 900.0, 1273.0))
        assertEquals(0.4349839684279443, cx, 1e-12)
        assertEquals(0.355715295824941, cy, 1e-12)
        val turned = assertNotNull(SelectionRotate.rotate(strokes, setOf(0, 1), cx, cy, 90.0, aspect))
        val desktop = listOf(
            listOf(0.5137901590781109 to 0.2602827965435978, 0.47135682574477744 to 0.34512175962293795),
            listOf(0.4289234924114442 to 0.40168106834249806),
        )
        desktop.forEachIndexed { index, points ->
            points.forEachIndexed { k, (x, y) ->
                assertEquals(x, turned[index].points[k].x, 1e-12)
                assertEquals(y, turned[index].points[k].y, 1e-12)
            }
        }
        assertEquals(120.0, turned[1].symbolRotation, 1e-12)
        // The session uses the same pivot.
        val session = InkSession(newInkDocument("Turn", "dots", "2026-12-11T00:00:00Z").copy(strokes = strokes, sourceWidth = 900.0, sourceHeight = 1273.0))
        session.selectIndices(setOf(0, 1))
        val pivot = assertNotNull(session.selectionCenter())
        assertEquals(cx, pivot.first, 1e-12)
        assertEquals(cy, pivot.second, 1e-12)
    }

    @Test
    fun aRotateDragIsOneUndoStep() {
        val doc = newInkDocument("Turn", "dots", "2026-12-10T00:00:00Z")
        val session = InkSession(doc.copy(strokes = listOf(line(Triple(0.3, 0.3, 0.5), Triple(0.4, 0.3, 0.5)))))
        session.selectIndices(setOf(0))
        val before = session.document.strokes
        val center = assertNotNull(session.selectionCenter())
        session.beginRotate()
        assertTrue(session.rotateSelectionTo(30.0, center, "t1"))
        assertTrue(session.rotateSelectionTo(60.0, center, "t2"))
        assertTrue(session.rotateSelectionTo(90.0, center, "t3"))
        session.endMove()
        assertTrue(session.undo())
        assertEquals(before.map { it.points }, session.document.strokes.map { it.points })
        // Undo drops the selection, as every undo does.
        session.selectIndices(setOf(0))
        assertTrue(session.rotateSelection(90.0, "t4"))
        assertTrue(session.rotateSelection(-90.0, "t5"))
        session.document.strokes[0].points.forEachIndexed { k, point ->
            assertTrue(near(point.x, before[0].points[k].x) && near(point.y, before[0].points[k].y))
        }
    }
}
