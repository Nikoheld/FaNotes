package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Looper
import android.view.MotionEvent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.displayedScale
import ch.fasrv.fanotes.ink.pressureWidth
import java.time.Duration
import kotlin.math.max
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The tiled phone ink view draws exactly what the view drew before tiles: the same stroke pixels (checked against a
 * copy of the old drawing code), and after a stroke, an erase, an undo and a page grow the tiles show the new page.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class InkTileRenderTest {
    private val w = 720
    private val h = 1280

    @Before
    fun setUp() = AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())

    /** The phone view's stroke drawing before this change, verbatim (Color.parseColor per draw, StrokePoint reads). */
    private fun oldDrawStroke(canvas: Canvas, stroke: InkStroke, doc: InkDocument, strokePaint: Paint) {
        val count = stroke.pointCount
        if (count == 0) return
        strokePaint.color = runCatching { android.graphics.Color.parseColor(stroke.color) }.getOrDefault(0xFF202333.toInt())
        strokePaint.alpha = ((stroke.opacity ?: 1.0) * 255).toInt().coerceIn(0, 255)
        for (i in 1 until count) {
            strokePaint.strokeWidth = pressureWidth(stroke.baseWidth, stroke.pressure(i), stroke.pressureEnabled).toFloat()
            canvas.drawLine((stroke.x(i - 1) * doc.sourceWidth).toFloat(), (stroke.y(i - 1) * doc.sourceHeight).toFloat(), (stroke.x(i) * doc.sourceWidth).toFloat(), (stroke.y(i) * doc.sourceHeight).toFloat(), strokePaint)
        }
        if (count == 1) {
            strokePaint.style = Paint.Style.FILL
            canvas.drawCircle((stroke.x(0) * doc.sourceWidth).toFloat(), (stroke.y(0) * doc.sourceHeight).toFloat(), max(1f, stroke.baseWidth.toFloat() / 2), strokePaint)
            strokePaint.style = Paint.Style.STROKE
        }
    }

    private fun oldPaint() = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }

    /** The old settled frame of the committed ink: every stroke into a view-sized bitmap at the camera. */
    private fun oldCommitted(doc: InkDocument, view: CompanionInkView): Bitmap {
        val camera = view.shownCamera
        val scale = displayedScale(w.toFloat(), doc.sourceWidth, camera.zoom)
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val page = Canvas(bmp)
        page.translate(-camera.pageX * scale, -camera.pageY * scale)
        page.scale(scale, scale)
        val paint = oldPaint()
        doc.strokes.forEach { oldDrawStroke(page, it, doc, paint) }
        return bmp
    }

    /** What the old view showed: paper and ruling (from a view without ink at the same camera), then the ink. */
    private fun oldFrame(doc: InkDocument, view: CompanionInkView): Bitmap {
        val blank = inkView(InkSession(doc.copy(strokes = emptyList())), w, h)
        moveCamera(blank, view)
        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        blank.draw(canvas)
        assertEquals("the reference sits at the same camera", view.shownCamera, blank.shownCamera)
        canvas.drawBitmap(oldCommitted(doc, view), 0f, 0f, null)
        return out
    }

    /** Pans [target] by the same finger drag [source] got, so both show the same camera. */
    private val drags = HashMap<CompanionInkView, MutableList<Pair<Float, Float>>>()

    private fun pan(view: CompanionInkView, dx: Float, dy: Float) {
        drags.getOrPut(view) { mutableListOf() } += dx to dy
        val wasPanning = view.panning
        view.panning = true
        val touch = TouchScript()
        view.onTouchEvent(touch.one(MotionEvent.ACTION_DOWN, 300f, 600f))
        view.onTouchEvent(touch.one(MotionEvent.ACTION_MOVE, 300f + dx / 2, 600f + dy / 2))
        view.onTouchEvent(touch.one(MotionEvent.ACTION_MOVE, 300f + dx, 600f + dy))
        view.onTouchEvent(touch.one(MotionEvent.ACTION_CANCEL, 300f + dx, 600f + dy))
        view.panning = wasPanning
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))
    }

    private fun moveCamera(target: CompanionInkView, source: CompanionInkView) {
        drags[source].orEmpty().forEach { (dx, dy) -> pan(target, dx, dy) }
        target.draw(Canvas(Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)))
    }

    private fun shot(view: CompanionInkView): Bitmap {
        awaitTiles(view)
        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(out))
        return out
    }

    /** Pixels that differ; prints where, so a failure says how far off it is. */
    private var worstDelta = 0

    private fun diff(a: Bitmap, b: Bitmap): Int {
        var count = 0
        var worst = 0
        val where = ArrayList<String>()
        for (y in 0 until a.height) for (x in 0 until a.width) {
            val p = a.getPixel(x, y)
            val q = b.getPixel(x, y)
            if (p == q) continue
            count++
            val delta = maxOf(
                kotlin.math.abs(android.graphics.Color.red(p) - android.graphics.Color.red(q)),
                kotlin.math.abs(android.graphics.Color.green(p) - android.graphics.Color.green(q)),
                kotlin.math.abs(android.graphics.Color.blue(p) - android.graphics.Color.blue(q)),
            )
            worst = maxOf(worst, delta)
            if (where.size < 12) where += "($x,$y) %08x/%08x".format(p, q)
        }
        if (count > 0) println("InkTileRenderTest diff: $count px, worst channel delta $worst, at $where")
        worstDelta = worst
        return count
    }

    /**
     * The tiled frame against the old one-bitmap frame. Skia rounds a stroke's outline in device coordinates, so the
     * same stroke drawn at another translation (a tile's origin instead of the view's) can differ by a step of
     * anti-aliasing on a few edge pixels; the old view differed the same way between two camera positions. Allowed:
     * at most one pixel in 10 000, each off by a faint anti-aliasing step. Everything else must be identical.
     */
    private fun assertSameFrame(message: String, old: Bitmap, tiled: Bitmap) {
        val count = diff(old, tiled)
        println("InkTileRenderTest $message: $count of ${old.width * old.height} px differ (worst channel delta $worstDelta)")
        assertTrue("$message: $count px differ", count <= old.width * old.height / 10_000)
        assertTrue("$message: worst channel delta $worstDelta", count == 0 || worstDelta <= 40)
    }

    private fun inkPixels(bitmap: Bitmap): Int {
        var count = 0
        for (y in 0 until bitmap.height step 2) for (x in 0 until bitmap.width step 2) {
            val p = bitmap.getPixel(x, y)
            if (android.graphics.Color.red(p) < 150 || android.graphics.Color.blue(p) < 150) count++
        }
        return count
    }

    private fun strokes(): List<InkStroke> = listOf(
        InkStroke(List(40) { i -> StrokePoint(0.1 + i * 0.01, 0.05 + (i % 5) * 0.002, i * 8.0, (i % 10) / 10.0, 0.0, 0.0, "pen") }, 3.5, true, "#202333"),
        InkStroke(List(30) { i -> StrokePoint(0.2 + i * 0.015, 0.12 - i * 0.001, i * 8.0, 0.6, 0.0, 0.0, "touch") }, 6.0, false, "#c4554d", opacity = 0.45),
        InkStroke(listOf(StrokePoint(0.5, 0.2, 0.0, 0.5, 0.0, 0.0, "pen")), 7.0, false, "#0f7b6c"),
        InkStroke(List(25) { i -> StrokePoint(0.05 + i * 0.03, 0.3 + i * 0.004, i * 8.0, 0.9, 0.0, 0.0, "pen") }, 2.0, true, "not-a-colour"),
        InkStroke(List(60) { i -> StrokePoint(0.3 + 0.2 * kotlin.math.cos(i / 9.0), 0.45 + 0.1 * kotlin.math.sin(i / 9.0), i * 8.0, 0.3, 0.0, 0.0, "pen") }, 4.0, true, "#2a6f97"),
    )

    private fun doc(strokes: List<InkStroke> = strokes(), height: Double = 2546.0) =
        InkDocument("T", "lines", 900.0, height, strokes, "2026-12-01T08:00:00.000Z", "2026-12-01T08:00:00.000Z")

    @Test
    fun thePainterDrawsTheSamePixelsAsTheOldStrokeCode() {
        val document = doc()
        for (scale in listOf(0.8f, 1.0f, 1.37f, 2.5f)) {
            val old = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            val new = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            Canvas(old).apply { translate(-13f, -7f); scale(scale, scale) }.let { c -> val p = oldPaint(); document.strokes.forEach { oldDrawStroke(c, it, document, p) } }
            Canvas(new).apply { translate(-13f, -7f); scale(scale, scale) }.let { c -> val p = InkStrokePainter(); document.strokes.forEach { p.draw(c, it, document.sourceWidth, document.sourceHeight) } }
            assertTrue("ink was drawn at $scale", inkPixels(old) > 100)
            assertEquals("pixels differ at scale $scale", 0, diff(old, new))
        }
    }

    @Test
    fun theLiveStrokeDrawsTheSamePixelsAsTheOldStrokeCopy() {
        val document = doc()
        val samples = ArrayList<StrokePoint>()
        val buffer = LiveStrokeBuffer()
        val painter = InkStrokePainter()
        for (n in listOf(1, 2, 17, 80)) {
            while (samples.size < n) samples += StrokePoint(0.1 + samples.size * 0.008, 0.2 + (samples.size % 6) * 0.003, samples.size * 8.0, (samples.size % 9) / 9.0, 0.0, 0.0, "pen")
            for (pressure in listOf(true, false)) {
                val old = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                val new = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                Canvas(old).apply { scale(0.8f, 0.8f) }.let { c -> oldDrawStroke(c, InkStroke(samples, 3.5, pressure, "#2a6f97", "handwriting", "fineliner"), document, oldPaint()) }
                buffer.sync(samples, document.sourceWidth, document.sourceHeight, 3.5, pressure)
                Canvas(new).apply { scale(0.8f, 0.8f) }.let { c -> painter.drawLive(c, buffer, "#2a6f97", 3.5) }
                assertEquals("live stroke of $n samples (pressure $pressure)", 0, diff(old, new))
            }
        }
    }

    @Test
    fun tilesComposeTheSameFrameAsTheOldFullRender() {
        val document = doc()
        val view = inkView(InkSession(document), w, h)
        val tiled = shot(view)
        val old = oldFrame(document, view)
        assertTrue(inkPixels(old) > 100)
        assertSameFrame("tiled frame", old, tiled)
        // Away from the origin, after a pan: still on whole pixels, still the same pixels.
        view.readOnly = false
        pan(view, -37f, -411f)
        val panned = shot(view)
        assertSameFrame("panned frame differs from the old frame", oldFrame(document, view), panned)
    }

    @Test
    fun afterAStrokeAnEraseAndAnUndoTheTilesShowTheNewPage() {
        val document = doc()
        val session = InkSession(document)
        val view = inkView(session, w, h)
        shot(view)
        val renderedAtOpen = view.tiles.rendered
        // A pen stroke across the top: only the tiles under it are drawn again.
        val pen = TouchScript()
        view.onTouchEvent(pen.one(MotionEvent.ACTION_DOWN, 100f, 120f, MotionEvent.TOOL_TYPE_STYLUS))
        repeat(20) { i -> view.onTouchEvent(pen.one(MotionEvent.ACTION_MOVE, 100f + i * 10f, 120f + (i % 3) * 4f, MotionEvent.TOOL_TYPE_STYLUS)) }
        view.onTouchEvent(pen.one(MotionEvent.ACTION_UP, 300f, 120f, MotionEvent.TOOL_TYPE_STYLUS))
        assertEquals(document.strokes.size + 1, session.document.strokes.size)
        val afterStroke = shot(view)
        assertSameFrame("after a stroke", oldFrame(session.document, view), afterStroke)
        val tilesOnScreen = view.tiles.tileCount
        assertTrue("a stroke redraws only its tiles (${view.tiles.rendered - renderedAtOpen} of $tilesOnScreen)", view.tiles.rendered - renderedAtOpen < tilesOnScreen)
        // The eraser across the second stroke.
        val beforeErase = session.document.strokes
        view.eraser = true
        val rubber = TouchScript()
        view.onTouchEvent(rubber.one(MotionEvent.ACTION_DOWN, 160f, 85f, MotionEvent.TOOL_TYPE_STYLUS))
        repeat(10) { i -> view.onTouchEvent(rubber.one(MotionEvent.ACTION_MOVE, 160f + i * 4f, 85f + i * 2f, MotionEvent.TOOL_TYPE_STYLUS)); view.draw(Canvas(Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888))) }
        view.onTouchEvent(rubber.one(MotionEvent.ACTION_UP, 200f, 105f, MotionEvent.TOOL_TYPE_STYLUS))
        view.eraser = false
        val erased = session.document
        assertTrue("the eraser cut something", erased.strokes != beforeErase)
        assertSameFrame("after erasing", oldFrame(erased, view), shot(view))
        // Undo brings the erased ink back.
        assertTrue(session.undo())
        view.syncFromSession()
        assertSameFrame("after undo", oldFrame(session.document, view), shot(view))
        assertTrue(session.redo())
        view.syncFromSession()
        assertSameFrame("after redo", oldFrame(session.document, view), shot(view))
    }

    @Test
    fun aGrowBelowThePageKeepsEveryTile() {
        val document = doc(height = 1273.0)
        val session = InkSession(document)
        val view = inkView(session, w, h)
        shot(view)
        val before = view.tiles.rendered
        // A stroke at the bottom edge grows the page downwards; the width (and so the scale) stays.
        val pen = TouchScript()
        view.onTouchEvent(pen.one(MotionEvent.ACTION_DOWN, 300f, 1000f, MotionEvent.TOOL_TYPE_STYLUS))
        repeat(8) { i -> view.onTouchEvent(pen.one(MotionEvent.ACTION_MOVE, 300f + i * 6f, 1000f + i * 12f, MotionEvent.TOOL_TYPE_STYLUS)) }
        view.onTouchEvent(pen.one(MotionEvent.ACTION_UP, 350f, 1100f, MotionEvent.TOOL_TYPE_STYLUS))
        assertTrue("the page grew", session.document.sourceHeight > document.sourceHeight)
        assertEquals(document.sourceWidth, session.document.sourceWidth, 0.0)
        val shown = shot(view)
        assertTrue("only the tiles under the new stroke were drawn again (${view.tiles.rendered - before} of ${view.tiles.tileCount})", view.tiles.rendered - before < view.tiles.tileCount)
        assertSameFrame("after the grow", oldFrame(session.document, view), shown)
    }

    @Test
    fun tileMemoryStaysWithinItsBudget() {
        val document = syntheticBigInk(totalPoints = 60_000, pages = 12)
        val tileBytes = InkTileCache.TILE_SIZE.toLong() * InkTileCache.TILE_SIZE * 4
        val cache = InkTileCache(onTileReady = {}, budgetBytes = 12 * tileBytes)
        cache.setContent(document.strokes, document.sourceWidth, document.sourceHeight, 0.0, 0.0)
        val canvas = Canvas(Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888))
        val scale = displayedScale(w.toFloat(), document.sourceWidth, 1f)
        var most = 0L
        for (step in 0 until 14) {
            val y = step * 900f
            repeat(2000) {
                cache.draw(canvas, scale, 0f, y, w, h, settled = true)
                shadowOf(Looper.getMainLooper()).idle()
                most = maxOf(most, cache.heldBytes)
                if (!cache.busy) return@repeat
                Thread.sleep(2)
            }
        }
        println("InkTileRenderTest tile cache held at most ${most / 1024} KB of ${cache.budgetBytes / 1024} KB budget, ${cache.rendered} tiles rendered")
        assertTrue("held $most of ${cache.budgetBytes}", most <= cache.budgetBytes)
        assertTrue("tiles were evicted and drawn again", cache.rendered > 12)
        // Another scale: a new level, and never more than MAX_LEVELS.
        for (zoom in listOf(1.5f, 2f, 2.5f, 3f)) cache.draw(canvas, scale * zoom, 0f, 0f, w, h, settled = true)
        assertTrue(cache.levelCount <= InkTileCache.MAX_LEVELS)
    }
}
