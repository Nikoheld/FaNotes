package ch.fasrv.fanotes

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.PDF_KEEP_SCREENS
import ch.fasrv.fanotes.desk.PDF_PREFETCH_SCREENS
import ch.fasrv.fanotes.desk.PdfPageWant
import ch.fasrv.fanotes.desk.pdfBitmapBytes
import ch.fasrv.fanotes.desk.pdfPagesIn
import ch.fasrv.fanotes.desk.pdfRenderWidth
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The on-demand PDF pages ([PdfPageStore]) and the background ink tiles ([TileRaster]) with synthetic pages and
 * strokes. These pin what made long PDFs lag: every page drawn and kept up front, a new bitmap per page, and ink
 * rasterized inside the frame.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PdfPageStoreTest {
    /** A synthetic PDF: each page a flat colour, so a test can tell pages apart. */
    private class FakePages : PdfPageSource {
        val drawn: MutableList<Int> = Collections.synchronizedList(ArrayList())
        @Volatile var closed = false

        override fun render(index: Int, width: Int, obtain: (Int, Int) -> Bitmap?): Bitmap? {
            val bitmap = obtain(width, (width * 792L / 612L).toInt()) ?: return null
            bitmap.eraseColor(Color.rgb(index % 256, 255 - index % 256, 128))
            drawn += index
            return bitmap
        }

        override fun close() {
            closed = true
        }
    }

    private val pages = 200
    private val pageHeight = 820.0 * 792.0 / 612.0
    private val tops = DoubleArray(pages) { 18.0 + it * (pageHeight + 16.0) }
    private val heights = DoubleArray(pages) { pageHeight }
    private val aspects = List(pages) { 792.0 / 612.0 }
    private val budget = 48L shl 20

    private fun waitFor(what: String, condition: () -> Boolean) {
        val until = System.currentTimeMillis() + 5_000
        while (!condition()) {
            shadowOf(Looper.getMainLooper()).idle()
            assertTrue("timed out waiting for $what", System.currentTimeMillis() < until)
            Thread.sleep(2)
        }
        shadowOf(Looper.getMainLooper()).idle()
    }

    /** What InkSurfaceView.drawPdfPages asks for when the view shows sheet px [top] .. [top] + [screen]. */
    private fun want(top: Double, screen: Double, width: Int) = PdfPageWant(
        pdfPagesIn(tops, heights, top, top + screen),
        pdfPagesIn(tops, heights, top - screen * PDF_PREFETCH_SCREENS, top + screen * (1 + PDF_PREFETCH_SCREENS)),
        pdfPagesIn(tops, heights, top - screen * PDF_KEEP_SCREENS, top + screen * (1 + PDF_KEEP_SCREENS)),
        width,
    )

    @Test
    fun firstFrameWhileThePdfIsWarmingGetsRedrawnWithoutScrolling() {
        val started = CountDownLatch(1)
        val finish = CountDownLatch(1)
        val pages = FakePages()
        val source = object : PdfPageSource by pages {
            override fun render(index: Int, width: Int, obtain: (Int, Int) -> Bitmap?): Bitmap? {
                started.countDown()
                if (!finish.await(5, TimeUnit.SECONDS)) return null
                return pages.render(index, width, obtain)
            }
        }
        val store = PdfPageStore(source, listOf(aspects.first()), budget)
        val warming = thread { store.warm(0, 1024) }
        try {
            assertTrue(started.await(5, TimeUnit.SECONDS))
            val painted = mutableSetOf<String>()
            fun show(view: String, height: Double, width: Int) {
                assertTrue("first frame is still blank", store.bitmap(0) == null)
                val visible = pdfPagesIn(doubleArrayOf(18.0), doubleArrayOf(pageHeight), 0.0, height)
                store.want(view, PdfPageWant(visible, visible, visible, width)) {
                    if (store.bitmap(0) != null) painted.add(view)
                }
            }
            // The banner changes height. Another view closes and the PDF opens again before the render finishes.
            show("read only", 700.0, 768)
            show("read only", 600.0, 768)
            show("split", 700.0, 384)
            show("closed", 700.0, 1024)
            store.release("closed")
            show("reopened", 700.0, 1024)
            finish.countDown()
            warming.join(5_000)
            assertNotNull("the page reached the cache", store.bitmap(0))
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(setOf("read only", "split", "reopened"), painted)
            assertEquals(listOf(0), pages.drawn)
        } finally {
            finish.countDown()
            store.close()
        }
    }

    @Test
    fun scrollingTwoHundredPagesDrawsEachOnceNearTheViewAndStaysInBudget() {
        val source = FakePages()
        val store = PdfPageStore(source, aspects, budget)
        val client = Any()
        var redraws = 0
        val width = pdfRenderWidth(1080f)
        val screen = 2200.0
        var top = 0.0
        var maxBytes = 0L
        while (top < tops.last()) {
            val asked = want(top, screen, width)
            for (page in asked.visible) store.bitmap(page)
            store.want(client, asked) { redraws += 1 }
            // Every visible page shows something soon, and at a reading pace the window ahead gets drawn in time.
            waitFor("pages ${asked.visible}") { asked.visible.all { store.bitmap(it) != null } }
            waitFor("prefetch ${asked.prefetch}") { asked.prefetch.all { (store.bitmap(it)?.width ?: 0) >= width } }
            maxBytes = maxOf(maxBytes, store.cachedBytes)
            top += 300.0
        }
        waitFor("the last prefetch") { source.drawn.size >= pages }
        val sharp = pdfBitmapBytes(width, 792.0 / 612.0)
        // Never more than the budget plus the keep window (five screens of pages), far below 200 pages in memory.
        assertTrue("cache peaked at ${maxBytes shr 20} MB", maxBytes <= budget + 12 * sharp)
        // Each page drawn about once (a placeholder for the first screen only), nothing drawn twice later on.
        val counts = source.drawn.groupingBy { it }.eachCount()
        assertTrue("pages drawn twice: ${counts.filter { it.key > 6 && it.value > 1 }}", counts.filter { it.key > 6 }.values.all { it == 1 })
        // Bitmaps of dropped pages are reused: a steady scroll does not allocate a bitmap per page.
        assertTrue("allocations ${store.allocations} for ${store.renders} renders", store.allocations * 2 < store.renders)
        assertTrue(redraws > 0)

        // The export draws its own copy, never one the view may still be drawing.
        var copy: Bitmap? = null
        val export = Thread { copy = store.renderCopy(150, 1200) }
        export.start()
        waitFor("the export copy") { !export.isAlive }
        assertNotNull(copy)
        assertEquals(1200, copy!!.width)
        assertNotSame(store.bitmap(150), copy)

        store.release(client)
        store.close()
        waitFor("the renderer to close") { source.closed }
    }

    @Test
    fun aJumpDrawsTheTargetPagesFirstAndNeverThePagesScrolledPast() {
        val source = FakePages()
        val store = PdfPageStore(source, aspects, budget)
        val client = Any()
        val width = pdfRenderWidth(1080f)
        store.want(client, want(0.0, 2200.0, width)) {}
        waitFor("first screen") { store.bitmap(0) != null }
        // Jump to page 150 (the page field, a search hit): the pages in between are never drawn.
        val far = want(tops[150], 2200.0, width)
        store.want(client, far) {}
        waitFor("page 150") { store.bitmap(150) != null }
        waitFor("prefetch around 150") { far.prefetch.all { store.bitmap(it) != null } }
        val drawn = source.drawn.toSet()
        assertTrue("drew pages between: ${drawn.filter { it in 10..140 }}", drawn.none { it in 10..140 })
        store.close()
        waitFor("close") { source.closed }
    }

    // ---- ink tiles drawn off the UI thread -----------------------------------------------------------------------

    private val sheetW = 1114.0
    private val sheetH = 1500.0

    private fun strokes(): List<InkStroke> {
        val brushes = listOf(null, "pencil", "marker", "calligraphy", "highlighter", "brush", "watercolor")
        return brushes.flatMapIndexed { b, brush ->
            List(4) { s ->
                val points = List(30) { i ->
                    StrokePoint(0.05 + 0.02 * i + 0.01 * s, 0.05 + 0.1 * b + 0.01 * s + 0.01 * sin(i * 0.6 + s), i * 5.0, 0.2 + 0.7 * ((i * 13 + s) % 9) / 8.0, 0.0, 0.0, "pen")
                }
                InkStroke(points, 3.0 + s, s % 2 == 0, if (s % 2 == 0) "#202333" else "#c4554d", brush = brush, opacity = if (brush == "highlighter") 0.4 else null)
            }
        }
    }

    /** The view's stroke dispatch as it was before ink tiles moved to [TileRaster] (kept verbatim for this test). */
    private fun oldDrawStroke(canvas: Canvas, paint: Paint, stroke: InkStroke, scale: Float, smoothing: Double) {
        if (stroke.pointCount == 0) return
        paint.color = Color.parseColor(stroke.color)
        paint.alpha = 255
        if (drawMathFigure(canvas, paint, stroke, scale, sheetW, sheetH)) return
        if (stroke.symbolId != null) {
            drawArtSymbol(canvas, paint, stroke, scale, sheetW, sheetH)
            return
        }
        if (stroke.brush == "spray") {
            drawSpray(canvas, paint, stroke, scale, sheetW, sheetH)
            return
        }
        if (stroke.brush == "marker") {
            drawMarkerStroke(canvas, paint, stroke, scale, sheetW, sheetH, smoothing, Color.parseColor(stroke.color))
            return
        }
        if (stroke.brush == "calligraphy") {
            drawCalligraphyStroke(canvas, paint, stroke, scale, sheetW, sheetH, Color.parseColor(stroke.color))
            return
        }
        drawBrushPasses(canvas, paint, stroke, sheetW, sheetH, scale, smoothing, Color.parseColor(stroke.color))
    }

    @Test
    fun aTileFromTheBackgroundThreadHasTheSamePixelsAsOneDrawnInTheFrame() {
        val strokes = strokes()
        val raster = 1.35f
        val side = ch.fasrv.fanotes.desk.tileBitmapSide(192, raster)
        for ((x, y) in listOf(0 to 0, 192 to 0, 0 to 192, 192 to 384, 384 to 576)) {
            val reach = strokes.indices.toList().toIntArray()
            val tile = requireNotNull(TileRaster.rasterize(strokes, reach, x, y, raster, side, sheetW, sheetH, 0.68, antiAlias = true))
            val old = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(old)
            canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
            canvas.translate(-x * raster, -y * raster)
            canvas.scale(raster, raster)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL; strokeCap = Paint.Cap.ROUND }
            strokes.forEach { oldDrawStroke(canvas, paint, it, 1f, 0.68) }
            var differ = 0
            var inked = 0
            for (py in 0 until side) for (px in 0 until side) {
                if (old.getPixel(px, py) != tile.getPixel(px, py)) differ++
                if (Color.alpha(old.getPixel(px, py)) != 0) inked++
            }
            if (x == 0 && y == 0) assertTrue("the test tile has ink", inked > 0)
            assertEquals("tile ($x, $y): pixels that differ", 0, differ)
        }
    }
}
