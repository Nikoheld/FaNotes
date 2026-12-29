package ch.fasrv.fanotes

import android.app.Application
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.SheetImagePlacement
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.newInkDocument
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A sheet is drawn relative to the page's width and corner, so a page that grows there moves the print under the ink. In
 * a note with a sheet or picture the page grows only at the bottom, wherever the pen is; without one it grows as before.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PageKeepsItsSizeOnASheetTest {
    private lateinit var view: InkSurfaceView
    private lateinit var session: InkSession
    private var left = 0f
    private var top = 0f
    private var scale = 1f

    private fun pen(action: Int, x: Double, y: Double, time: Long, tool: Int = MotionEvent.TOOL_TYPE_STYLUS): MotionEvent {
        val props = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = tool })
        val coords = arrayOf(MotionEvent.PointerCoords().apply { this.x = left + (x * scale).toFloat(); this.y = top + (y * scale).toFloat(); pressure = 0.6f })
        return MotionEvent.obtain(time, time, action, 1, props, coords, 0, 0, 1f, 1f, 0, 0, 0x4002, 0)
    }

    private fun paper(vararg sheets: SheetImagePlacement?) {
        val activity = Robolectric.buildActivity(android.app.Activity::class.java).create().start().resume().visible().get()
        view = InkSurfaceView(activity)
        session = InkSession(newInkDocument("T", "plain", isoNow()))
        view.session = session
        activity.setContentView(view)
        view.onCamera = { x, y, s -> left = x; top = y; scale = s }
        view.measure(View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1500, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, 1000, 1500)
        view.backdrop = sheets.mapIndexed { index, placement ->
            BackdropSlice(0f, 400f, 600f, Bitmap.createBitmap(60, 40, Bitmap.Config.ARGB_8888), worksheetId = "blatt-$index", placement = placement)
        }
        view.draw(android.graphics.Canvas(Bitmap.createBitmap(1000, 1500, Bitmap.Config.ARGB_8888)))
    }

    /** One pen stroke between two points in page px of the page as it is now. */
    private fun stroke(fromX: Double, toX: Double, y: Double, toY: Double = y) {
        val had = session.document.strokes.size
        val t = SystemClock.uptimeMillis()
        val (x0, y0, s0) = Triple(left, top, scale)
        view.dispatchTouchEvent(pen(MotionEvent.ACTION_DOWN, fromX, y, t))
        for (i in 1..12) {
            left = x0; top = y0; scale = s0
            view.dispatchTouchEvent(pen(MotionEvent.ACTION_MOVE, fromX + (toX - fromX) * i / 12, y + (toY - y) * i / 12, t + i * 8L))
        }
        left = x0; top = y0; scale = s0
        view.dispatchTouchEvent(pen(MotionEvent.ACTION_UP, toX, toY, t + 110))
        assertEquals("the stroke is kept", had + 1, session.document.strokes.size)
        // The whole stroke, on the page: nothing cut at the edge.
        val drawn = session.document.strokes.last().points.map { it.x * session.document.sourceWidth - session.document.originX }
        assertEquals(minOf(fromX, toX), drawn.min(), 6.0)
        assertEquals(maxOf(fromX, toX), drawn.max(), 6.0)
    }

    private fun size() = listOf(session.document.sourceWidth, session.document.originX, session.document.sourceHeight, session.document.originY)

    @Test fun writingUpToTheEdgesOfASheetKeepsThePage() {
        // The sheet runs from 72 to 828 page px and from 46 to 550.
        paper(null)
        val before = size()
        val at = view.sheetTops()
        stroke(700.0, 824.0, 300.0)
        assertEquals("right edge", before, size())
        stroke(200.0, 76.0, 340.0)
        assertEquals("left edge", before, size())
        stroke(400.0, 500.0, 60.0)
        assertEquals("top", before, size())
        assertEquals(at, view.sheetTops())
    }

    @Test fun theGapBetweenTwoSheetsBelongsToThem() {
        paper(null, null)
        val before = size()
        stroke(810.0, 815.0, 500.0, 640.0)
        assertEquals(before, size())
    }

    @Test fun writingOnAPlacedPictureKeepsThePage() {
        paper(SheetImagePlacement(0.35, 0.05, 0.6))
        val before = size()
        stroke(700.0, 850.0, 200.0)
        assertEquals("right edge", before, size())
        stroke(400.0, 500.0, 60.0)
        assertEquals("top", before, size())
    }

    private val placed = SheetImagePlacement(0.3, 0.4, 0.4)

    /** The page, the picture's corner and its width stay; a sheet between the lines and a placed picture. */
    private fun nothingMoves(edge: String, write: () -> Unit) {
        for (sheet in listOf(placed, null)) {
            paper(sheet)
            val before = size()
            val at = view.sheetBoxes()
            write()
            assertEquals("$edge, ${if (sheet == null) "between the lines" else "placed"}: the page", before, size())
            assertEquals("$edge, ${if (sheet == null) "between the lines" else "placed"}: the sheet", at, view.sheetBoxes())
        }
    }

    @Test fun besideASheetTheLeftEdgeStays() = nothingMoves("left") { stroke(200.0, 40.0, 700.0) }
    @Test fun besideASheetTheRightEdgeStays() = nothingMoves("right") { stroke(700.0, 870.0, 700.0) }
    @Test fun besideASheetTheTopEdgeStays() = nothingMoves("top") { stroke(400.0, 500.0, 20.0) }

    /** The strokes as page px. */
    private fun ink() = session.document.run { strokes.map { stroke -> stroke.points.map { it.x * sourceWidth to it.y * sourceHeight } } }

    /**
     * Draws through [spots] (page px). [fast]: few events far apart, with the samples between them in the events' history,
     * as a fast pen sends them. Answers the samples.
     */
    private fun draw(spots: List<Pair<Double, Double>>, fast: Boolean): List<Pair<Double, Double>> {
        val samples = spots.zipWithNext { a, b -> (0 until 8).map { a.first + (b.first - a.first) * it / 8 to a.second + (b.second - a.second) * it / 8 } }.flatten() + spots.last()
        val t = SystemClock.uptimeMillis()
        view.dispatchTouchEvent(pen(MotionEvent.ACTION_DOWN, samples[0].first, samples[0].second, t))
        samples.withIndex().drop(1).chunked(if (fast) 4 else 1).forEach { batch ->
            val event = pen(MotionEvent.ACTION_MOVE, batch[0].value.first, batch[0].value.second, t + batch[0].index * 2L)
            for ((i, spot) in batch.drop(1)) event.addBatch(t + i * 2L, arrayOf(MotionEvent.PointerCoords().apply { x = left + (spot.first * scale).toFloat(); y = top + (spot.second * scale).toFloat(); pressure = 0.6f }), 0)
            view.dispatchTouchEvent(event)
        }
        view.dispatchTouchEvent(pen(MotionEvent.ACTION_UP, samples.last().first, samples.last().second, t + samples.size * 2L))
        return samples
    }

    /** Out over an edge and back in: every sample on the paper is saved, each piece ends on the edge, one undo takes both. */
    @Test fun aStrokeOverAnEdgeIsCutThere() {
        val turns = listOf(
            Triple("left", listOf(130.0 to 700.0, -60.0 to 700.0, -60.0 to 730.0, 130.0 to 730.0)) { p: Pair<Double, Double> -> p.first },
            Triple("right", listOf(770.0 to 700.0, 960.0 to 700.0, 960.0 to 730.0, 770.0 to 730.0)) { p: Pair<Double, Double> -> 900 - p.first },
            Triple("top", listOf(400.0 to 130.0, 400.0 to -60.0, 430.0 to -60.0, 430.0 to 130.0)) { p: Pair<Double, Double> -> p.second },
        )
        for ((edge, spots, inside) in turns) for (fast in listOf(false, true)) nothingMoves("$edge, fast $fast") {
            val samples = draw(spots, fast)
            val pieces = ink()
            assertEquals("$edge: out and back", 2, pieces.size)
            assertEquals(0.0, inside(pieces[0].last()), 0.01)
            assertEquals(0.0, inside(pieces[1].first()), 0.01)
            fun near(a: Pair<Double, Double>, b: Pair<Double, Double>) = kotlin.math.hypot(a.first - b.first, a.second - b.second) < 0.6
            for (sample in samples.filter { inside(it) > 0 }) assertTrue("$edge, fast $fast: $sample is kept", pieces.any { piece -> piece.any { near(it, sample) } })
            for (point in pieces.flatten()) assertTrue("$edge: $point is on the paper", inside(point) > -0.01)
            assertEquals("nothing gathers on the edge", 2, pieces.flatten().count { inside(it) < 0.5 })
            assertTrue(session.undo())
            assertEquals("one undo takes the whole stroke", 0, session.document.strokes.size)
            assertTrue(session.redo())
            assertEquals(pieces, ink())
        }
    }

    private val edges = listOf(
        Triple("left", 100.0 to 700.0) { p: Pair<Double, Double> -> p.first },
        Triple("right", 800.0 to 700.0) { p: Pair<Double, Double> -> 900 - p.first },
        Triple("top", 400.0 to 100.0) { p: Pair<Double, Double> -> p.second },
    )

    /** A circle of 150 px round a point 100 px from the edge, from its innermost point once around. */
    private fun around(centre: Pair<Double, Double>, inside: (Pair<Double, Double>) -> Double, count: Int): List<Pair<Double, Double>> {
        fun at(angle: Double) = centre.first + 150 * kotlin.math.cos(angle) to centre.second + 150 * kotlin.math.sin(angle)
        val start = (0 until 4).map { it * Math.PI / 2 }.maxBy { inside(at(it)) }
        return (0..count).map { at(start + it * 2 * Math.PI / count) }
    }

    private fun staysOnThePaper(edge: String, inside: (Pair<Double, Double>) -> Double, centre: Pair<Double, Double>) {
        val pieces = ink()
        assertEquals("$edge: cut where it leaves the paper and where it comes back", 2, pieces.sumOf { piece -> listOf(piece.first(), piece.last()).count { inside(it) in -0.01..0.01 } })
        assertEquals("nothing gathers on the edge", 2, pieces.flatten().count { inside(it) < 0.5 })
        for (point in pieces.flatten()) {
            assertTrue("$edge: $point is on the paper", inside(point) > -0.01)
            assertEquals("$edge: $point is on the circle", 150.0, kotlin.math.hypot(point.first - centre.first, point.second - centre.second), 3.0)
        }
        assertTrue(session.undo())
        assertEquals("one undo takes the whole circle", 0, session.document.strokes.size)
    }

    /** The compass, with few samples: the arc between them is filled in. */
    @Test fun aCompassCircleOverAnEdgeIsCutThere() {
        for ((edge, centre, inside) in edges) nothingMoves("compass, $edge") {
            view.compassPose = ch.fasrv.fanotes.ink.DraftingPose(centre.first / 900, centre.second / 1273, 0.0, radiusMm = 150 / ch.fasrv.fanotes.ink.mmToSourcePx(1.0))
            val spots = around(centre, inside, 40)
            val t = SystemClock.uptimeMillis()
            for ((i, spot) in spots.withIndex()) view.dispatchTouchEvent(pen(if (i == 0) MotionEvent.ACTION_DOWN else MotionEvent.ACTION_MOVE, spot.first, spot.second, t + i * 8L))
            view.dispatchTouchEvent(pen(MotionEvent.ACTION_UP, spots.last().first, spots.last().second, t + 400))
            staysOnThePaper(edge, inside, centre)
        }
    }

    /** A circle drawn by hand and held until it snaps clean. */
    @Test fun aSnappedCircleOverAnEdgeIsCutThere() {
        for ((edge, centre, inside) in edges) nothingMoves("snapped, $edge") {
            val notices = ArrayList<String>()
            view.onInkNotice = { notices += it.kind }
            val spots = around(centre, inside, 60)
            for ((i, spot) in spots.withIndex()) {
                view.dispatchTouchEvent(pen(if (i == 0) MotionEvent.ACTION_DOWN else MotionEvent.ACTION_MOVE, spot.first, spot.second, SystemClock.uptimeMillis()))
                org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(8))
            }
            org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(3000))
            view.dispatchTouchEvent(pen(MotionEvent.ACTION_UP, spots.last().first, spots.last().second, SystemClock.uptimeMillis()))
            assertTrue("$edge: it snapped: $notices", "success" in notices)
            staysOnThePaper(edge, inside, centre)
        }
    }

    @Test fun aStrokeBesideThePaperWritesNothing() = nothingMoves("beside") {
        draw(listOf(-20.0 to 700.0, -40.0 to 760.0), false)
        assertEquals(0, session.document.strokes.size)
        assertEquals("nothing to undo", 0, session.undoDepth)
    }

    @Test fun theEraserAtAnEdgeTakesOnlyWhatItTouches() {
        for ((edge, border, inner) in listOf(Triple("left", 0.0, 200.0), Triple("right", 900.0, 700.0))) nothingMoves("eraser, $edge") {
            stroke(inner, border + (inner - border) / 50, 700.0)
            val t = SystemClock.uptimeMillis()
            // Along the edge, half of the eraser beyond the paper, and off it.
            fun rub(action: Int, i: Int) = view.dispatchTouchEvent(pen(action, border + (border - inner) * i / 40, 660.0 + i * 10, t + i * 8L, MotionEvent.TOOL_TYPE_ERASER))
            rub(MotionEvent.ACTION_DOWN, 0)
            for (i in 1..8) rub(MotionEvent.ACTION_MOVE, i)
            rub(MotionEvent.ACTION_UP, 8)
            val rest = ink().single().map { it.first }
            assertTrue("the end at the edge is gone: $rest", rest.none { kotlin.math.abs(it - border) < 5 })
            assertTrue("the rest is there: $rest", rest.any { kotlin.math.abs(it - inner) < 2 } && rest.any { kotlin.math.abs(it - border) < 60 })
        }
    }

    /** While the pen is down the page shows what is saved when it lifts: nothing beyond the edge, everything up to it. */
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Test fun whatIsSeenIsWhatIsSaved() {
        paper(placed)
        fun seen(): Triple<Int, Int, Int> {
            val bitmap = Bitmap.createBitmap(1000, 1500, Bitmap.Config.ARGB_8888)
            view.draw(android.graphics.Canvas(bitmap))
            var first = Int.MAX_VALUE; var last = 0; var beyond = 0
            for (y in (top + 690 * scale).toInt()..(top + 710 * scale).toInt()) for (x in 0 until (left + 100 * scale).toInt()) {
                val c = bitmap.getPixel(x, y)
                // A round end reaches half a line over the edge.
                if (android.graphics.Color.alpha(c) > 200 && android.graphics.Color.red(c) + android.graphics.Color.green(c) + android.graphics.Color.blue(c) < 200) { first = minOf(first, x); last = maxOf(last, x); if (x < left - 5 * scale) beyond += 1 }
            }
            return Triple(first, last, beyond)
        }
        val t = SystemClock.uptimeMillis()
        view.dispatchTouchEvent(pen(MotionEvent.ACTION_DOWN, 90.0, 700.0, t))
        for (i in 1..11) view.dispatchTouchEvent(pen(MotionEvent.ACTION_MOVE, 90.0 - i * 10, 700.0, t + i * 8L))
        val during = seen()
        view.dispatchTouchEvent(pen(MotionEvent.ACTION_UP, -20.0, 700.0, t + 100))
        val after = seen()
        assertEquals("beyond it: $during, $after", 0 to 0, during.third to after.third)
        for (line in listOf(during, after)) {
            assertEquals("up to the edge: $during, $after", left, line.first.toFloat(), 5 * scale)
            assertEquals("from the start: $during, $after", left + 90 * scale, line.second.toFloat(), 5 * scale)
        }
    }

    /** The picture has not arrived, cannot be read or is folded away: the note still names it. */
    @Test fun aSheetThatIsNotOnTheScreenCounts() {
        paper()
        view.notesSheet = { true }
        val before = size()
        stroke(200.0, 40.0, 300.0)
        stroke(700.0, 870.0, 300.0)
        stroke(400.0, 500.0, 20.0)
        assertEquals(before, size())
    }

    /** The desktop made paper at the top, the left and the right: it stays as it is. */
    @Test fun aPageThatHasGrownElsewhereStays() {
        paper(placed)
        session = InkSession(newInkDocument("T", "plain", isoNow()).copy(sourceWidth = 1262.0, sourceHeight = 1420.0, originX = 108.0, originY = 144.0))
        view.session = session
        view.draw(android.graphics.Canvas(Bitmap.createBitmap(1000, 1500, Bitmap.Config.ARGB_8888)))
        val before = size()
        for ((from, to) in listOf(200.0 to 40.0, 1000.0 to 1240.0)) {
            val t = SystemClock.uptimeMillis()
            view.dispatchTouchEvent(pen(MotionEvent.ACTION_DOWN, from, 700.0, t))
            for (i in 1..12) view.dispatchTouchEvent(pen(MotionEvent.ACTION_MOVE, from + (to - from) * i / 12, 700.0, t + i * 8L))
            view.dispatchTouchEvent(pen(MotionEvent.ACTION_UP, to, 700.0, t + 110))
        }
        assertEquals(2, session.document.strokes.size)
        assertEquals(before, size())
    }

    @Test fun theBottomStillGrowsUnderATallSheet() {
        paper(null, null)
        val height = session.document.sourceHeight
        stroke(400.0, 500.0, 1100.0)
        assertEquals(height, session.document.sourceHeight, 0.0)
        stroke(400.0, 500.0, 1200.0)
        assertTrue(session.document.sourceHeight > height)
        assertEquals(900.0, session.document.sourceWidth, 0.0)
    }

    @Test fun withoutASheetThePageGrowsAsBefore() {
        paper()
        stroke(700.0, 820.0, 300.0)
        assertTrue(session.document.sourceWidth > 900.0)
        stroke(200.0, 80.0, 340.0)
        assertEquals(108.0, session.document.originX, 0.0)
    }
}
