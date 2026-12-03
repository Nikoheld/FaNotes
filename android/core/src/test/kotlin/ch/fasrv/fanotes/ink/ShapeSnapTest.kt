package ch.fasrv.fanotes.ink

import kotlin.math.cos
import kotlin.math.sin
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ShapeSnapTest {
    @Test
    fun aStraightStrokeBecomesALineAndArtDoesNotSnap() {
        val points = (0 until 18).map { index ->
            val t = index / 17.0
            StrokePoint(0.12 + t * 0.62, 0.42, index.toDouble(), 0.5, 0.0, 0.0, "pen")
        }
        val snapped = snapStrokeToShape(points, 1000.0, 800.0, 50)
        assertEquals("line", snapped?.kind)
        val ys = snapped!!.points.map { it.y }.distinct()
        assertEquals(1, ys.size)
        assertTrue(inkStrokeAllowsShapeSnap("handwriting", null))
        assertTrue(!inkStrokeAllowsShapeSnap("art", null))
        assertTrue(!shapeSnapAllowsLiveSample(true))
    }

    @Test
    fun aClosedLoopBecomesACircleAndAScribbleStaysFreehand() {
        val points = (0 until 40).map { index ->
            val angle = index / 39.0 * Math.PI * 2
            StrokePoint(
                (500 + cos(angle) * 90) / 1000.0,
                (400 + sin(angle) * 90) / 800.0,
                index.toDouble(),
                0.5,
                0.0,
                0.0,
                "pen",
            )
        }
        val circle = snapStrokeToShape(points, 1000.0, 800.0, 50)
        assertEquals("circle", circle?.kind)
        val scribble = (0 until 24).map { index ->
            StrokePoint(0.2 + (index % 5) * 0.04, 0.2 + (index % 3) * 0.07, index.toDouble(), 0.4, 0.0, 0.0, "pen")
        }
        assertNull(snapStrokeToShape(scribble, 1000.0, 800.0, 50))
        assertTrue(strokeLooksLikeShape(points, 1000.0, 800.0, 50))
        assertEquals("Kreis erkannt · Stift heben übernimmt die saubere Form.", shapeRecognizedNotice("circle"))
    }

    @Test
    fun aHandDrawnCircleSnapsDespiteUnevenSpeedAndAnOvershoot() {
        // The pen eases in and out of the ring and runs 60 degrees past its start.
        val points = (0..60).map { index ->
            val eased = (1 - cos(Math.PI * index / 60)) / 2
            val angle = eased * Math.toRadians(420.0)
            StrokePoint(
                (500 + cos(angle) * 90) / 1000.0,
                (400 + sin(angle) * 90) / 800.0,
                index.toDouble(),
                0.5,
                0.0,
                0.0,
                "pen",
            )
        }
        val circle = snapStrokeToShape(points, 1000.0, 800.0, 50)
        assertEquals("circle", circle?.kind)
        val xs = circle!!.points.map { it.x * 1000 }
        assertEquals(410.0, xs.min(), 1.0)
        assertEquals(590.0, xs.max(), 1.0)
    }

    @Test
    fun aHoldHintsBeforeItSnapsAndAMoveRestartsTheClock() {
        val profile = shapeSnapProfile(50)
        assertEquals(700, profile.dwellMs)
        assertEquals(260, profile.hintMs)
        val watch = ShapeSnapWatch()
        watch.begin(0)
        assertEquals(260L, watch.onSample(0, 12.0, canArm = true, profile))
        val hint = watch.onDue(260, profile, looksLikeShape = true)
        assertTrue(hint.showHint)
        assertTrue(!hint.trySnap)
        assertEquals(440L, hint.waitMs)
        val early = watch.onDue(400, profile, looksLikeShape = true)
        assertTrue(!early.trySnap)
        assertEquals(300L, early.waitMs)
        val snap = watch.onDue(700, profile, looksLikeShape = true)
        assertTrue(snap.trySnap)
        assertEquals(null, watch.noteSnap(success = true, 700))
        watch.begin(1_000)
        assertEquals(260L, watch.onSample(1_000, 8.0, canArm = true, profile))
        assertEquals(260L, watch.onSample(1_100, 4.0, canArm = true, profile))
        val restarted = watch.onDue(1_360, profile, looksLikeShape = false)
        assertTrue(!restarted.showHint)
        assertEquals(440L, restarted.waitMs)
    }

    private fun tiltedLine(degrees: Double) = (0 until 40).map { index ->
        val t = index / 39.0
        val rad = Math.toRadians(degrees)
        StrokePoint((200 + cos(rad) * 400 * t) / 1000.0, (500 - sin(rad) * 400 * t) / 800.0, index.toDouble(), 0.5, 0.0, 0.0, "pen")
    }

    private fun angleOf(snap: ShapeSnap): Double {
        val a = snap.points.first()
        val b = snap.points.last()
        return Math.toDegrees(kotlin.math.atan2(-(b.y - a.y) * 800.0, (b.x - a.x) * 1000.0))
    }

    @Test
    fun aSlantedLineOnlyGoesFlatWhenReallyCloseToTheAxis() {
        for (sensitivity in listOf(0, 50, 100)) {
            for (degrees in listOf(6.0, 10.0, 15.0)) {
                val snapped = snapStrokeToShape(tiltedLine(degrees), 1000.0, 800.0, sensitivity)
                assertEquals("line", snapped?.kind, "$degrees° at $sensitivity")
                assertTrue(kotlin.math.abs(angleOf(snapped!!) - degrees) < 0.5, "$degrees° keeps its slant at $sensitivity")
            }
            val flat = snapStrokeToShape(tiltedLine(1.5), 1000.0, 800.0, sensitivity)
            assertTrue(kotlin.math.abs(angleOf(flat!!)) < 1e-6, "1.5° goes flat at $sensitivity")
        }
    }

    @Test
    fun aRoughRectangleSnapsAtMaxSensitivity() {
        // Sides bow in and out by 6 % of their length and the pen stops a little past the start.
        // The earlier max setting read this as an ellipse.
        val corners = listOf(260.0 to 300.0, 640.0 to 300.0, 640.0 to 520.0, 260.0 to 520.0, 260.0 to 300.0)
        val points = ArrayList<StrokePoint>()
        for (side in 1 until corners.size) {
            val (ax, ay) = corners[side - 1]
            val (bx, by) = corners[side]
            val length = kotlin.math.hypot(bx - ax, by - ay)
            val nx = -(by - ay) / length
            val ny = (bx - ax) / length
            for (step in (if (side == 1) 0 else 1)..40) {
                val t = step / 40.0
                val off = length * 0.06 * sin(Math.PI * t) * (if (side % 2 == 0) 1 else -1)
                points += StrokePoint((ax + (bx - ax) * t + nx * off) / 1000.0, (ay + (by - ay) * t + ny * off) / 800.0, points.size.toDouble(), 0.5, 0.0, 0.0, "pen")
            }
        }
        points += StrokePoint(272.0 / 1000.0, 296.0 / 800.0, points.size.toDouble(), 0.5, 0.0, 0.0, "pen")
        assertEquals("rectangle", snapStrokeToShape(points, 1000.0, 800.0, 100)?.kind)
    }
}