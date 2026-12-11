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
        val (cx, cy) = assertNotNull(SelectionRotate.center(strokes, selection))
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
