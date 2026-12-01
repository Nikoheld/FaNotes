package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.PdfInkPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.desktopPdfInkPages
import ch.fasrv.fanotes.ink.pressureWidth
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.max
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Long PDFs: the reader shows the first pages before every page was measured, page bitmaps stay within their budget
 * and are reused, and ink over a page is found through the stroke grid with the same result as the walk of every
 * stroke. Synthetic pages; PdfRenderer does not run on the JVM, so measuring a page costs a fixed sleep here.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PdfReaderScaleTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Before fun language() {
        PdfPageCache.clear()
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        AppLanguage.choose("en")
    }

    private fun settle(limitMs: Long = 20_000, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < limitMs) { rule.waitForIdle(); shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
        rule.waitForIdle()
    }

    /** Page [i] is A4 portrait, every seventh landscape. */
    private fun aspectOf(i: Int) = if (i % 7 == 3) 595f / 842f else 842f / 595f

    /** A long document whose pages cost [measureMs] each to measure, like opening a PdfRenderer page. */
    private inner class LongSource(pages: Int, private val measureMs: Long = 2, eager: Boolean = false) : PdfPageSource {
        override val id = "long-$pages-${if (eager) "eager" else "lazy"}"
        val measures = AtomicInteger()
        val renders = AtomicInteger()
        @Volatile var renderedBeforeComplete = 0
        val sizes = LazyPageSizes(pages, if (eager) pages else 1) { measure(it) }
        private fun measure(i: Int): Float { measures.incrementAndGet(); Thread.sleep(measureMs); return aspectOf(i) }
        override val aspects: List<Float> get() = sizes.aspects
        override val aspectsComplete: Boolean get() = sizes.complete
        override suspend fun loadAllAspects(onBatch: () -> Unit) = sizes.loadAll(onBatch) { i -> kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { measure(i) } }
        override suspend fun render(index: Int, widthPx: Int, words: List<String>, mark: Int): PdfPageRender {
            renders.incrementAndGet()
            if (!sizes.complete) renderedBeforeComplete++
            sizes.learn(index, aspectOf(index))
            val height = (widthPx * aspectOf(index)).toInt().coerceAtLeast(1)
            val bitmap = PdfBitmapPool.obtain(widthPx, height) ?: Bitmap.createBitmap(widthPx, height, Bitmap.Config.ARGB_8888)
            bitmap.eraseColor(Color.WHITE)
            return PdfPageRender(bitmap)
        }
    }

    /** The open before this change, for comparison: every page measured before the reader shows anything. */
    @Test
    fun beforeEveryPageWasMeasuredAtOpen() {
        val start = System.nanoTime()
        val source = LongSource(500, eager = true)
        val opened = (System.nanoTime() - start) / 1e6
        rule.setContent { Surface(Modifier.fillMaxSize()) { PdfReaderContent(source) } }
        settle { source.renders.get() > 0 }
        println("PdfReaderScale first page of 500, every size measured at open (before): %.0f ms (measuring took %.0f ms of it)".format((System.nanoTime() - start) / 1e6, opened))
        assertEquals(500, source.measures.get())
    }

    @Test
    fun aLongDocumentShowsItsFirstPageBeforeEveryPageIsMeasured() {
        val pages = 500
        val start = System.nanoTime()
        val source = LongSource(pages)
        val opened = (System.nanoTime() - start) / 1e6
        var firstPageMs = -1.0
        var shown by androidx.compose.runtime.mutableStateOf(true)
        rule.setContent { if (shown) Surface(Modifier.fillMaxSize()) { PdfReaderContent(source) } }
        settle { source.renders.get() > 0 }
        firstPageMs = (System.nanoTime() - start) / 1e6
        val measuredAtFirstPage = source.measures.get()
        settle(60_000) { source.sizes.complete }
        println("PdfReaderScale first page of $pages, sizes measured lazily (after): %.0f ms (measuring at open took %.0f ms), %d of %d pages measured by then".format(firstPageMs, opened, measuredAtFirstPage, pages))
        assertTrue("the first page rendered before every page was measured ($measuredAtFirstPage)", source.renderedBeforeComplete > 0 && measuredAtFirstPage < pages)
        assertTrue("every page gets measured in the background", source.sizes.complete)
        assertEquals(pages, source.aspects.size)
        assertEquals(aspectOf(3), source.aspects[3], 0f)
        assertEquals(aspectOf(499), source.aspects[499], 0f)
        shown = false
        rule.waitForIdle()
    }

    @Test
    fun estimatesComeFromTheFirstPageAndAreReplacedWhenMeasured() {
        val sizes = LazyPageSizes(2000, 1) { aspectOf(it) }
        assertEquals(1, sizes.measured)
        assertEquals(2000, sizes.aspects.size)
        assertEquals(aspectOf(0), sizes.aspects[3], 0f)
        val batches = AtomicInteger()
        runBlocking { sizes.loadAll({ batches.incrementAndGet() }) { aspectOf(it) } }
        assertTrue(sizes.complete)
        assertEquals(aspectOf(3), sizes.aspects[3], 0f)
        assertEquals((2000 + LazyPageSizes.BATCH - 1) / LazyPageSizes.BATCH, batches.get())
    }

    @Test
    fun pageBitmapsStayWithinTheBudgetAndAreReused() {
        PdfPageCache.clear()
        PdfBitmapPool.clear()
        val budget = PdfPageCache.budgetBytes
        val width = 1080
        val shownOne = Bitmap.createBitmap(width, 1527, Bitmap.Config.ARGB_8888)
        PdfPageCache.put("shown", shownOne)
        PdfBitmapPool.retain(shownOne)
        val reusedBefore = PdfBitmapPool.reused
        var most = 0
        for (page in 0 until 500) {
            val bitmap = PdfBitmapPool.obtain(width, 1527) ?: Bitmap.createBitmap(width, 1527, Bitmap.Config.ARGB_8888)
            assertTrue("a bitmap still on screen is never handed out again", bitmap !== shownOne)
            PdfPageCache.put("page-$page", bitmap)
            most = max(most, PdfPageCache.heldBytes)
        }
        println("PdfReaderScale 500 pages through the cache: held at most ${most / 1024 / 1024} MB of ${budget / 1024 / 1024} MB, ${PdfBitmapPool.reused - reusedBefore} bitmaps reused")
        assertTrue(most <= budget)
        assertTrue("evicted pages are reused", PdfBitmapPool.reused - reusedBefore > 400)
        assertTrue("the shown page was never recycled", !shownOne.isRecycled)
        PdfBitmapPool.release(shownOne)
        PdfPageCache.clear()
        PdfBitmapPool.clear()
    }

    /** [drawInkOnPdfPage] before the grid: every stroke tested, Color.parseColor per stroke. */
    private fun oldDrawInkOnPdfPage(bitmap: Bitmap, document: InkDocument, page: PdfInkPage) {
        if (document.strokes.isEmpty() || page.height <= 0.0 || page.width <= 0.0) return
        val canvas = Canvas(bitmap)
        val scaleX = bitmap.width / page.width.toFloat()
        val scaleY = bitmap.height / page.height.toFloat()
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
        val bottom = page.top + page.height
        document.strokes.forEach { stroke ->
            var low = Double.MAX_VALUE
            var high = -Double.MAX_VALUE
            val box = stroke.bounds()
            if (!box[1].isNaN()) { low = box[1] * document.sourceHeight; high = box[3] * document.sourceHeight }
            else for (i in 0 until stroke.pointCount) { val y = stroke.y(i) * document.sourceHeight; if (y < low) low = y; if (y > high) high = y }
            val margin = stroke.baseWidth * 2
            if (stroke.pointCount > 0 && high + margin >= page.top && low - margin <= bottom) {
                val count = stroke.pointCount
                paint.style = Paint.Style.STROKE
                paint.color = runCatching { Color.parseColor(stroke.color) }.getOrDefault(0xFF202333.toInt())
                paint.alpha = ((stroke.opacity ?: 1.0) * 255).toInt().coerceIn(0, 255)
                fun px(x: Double) = ((x * document.sourceWidth - page.left) * scaleX).toFloat()
                fun py(y: Double) = ((y * document.sourceHeight - page.top) * scaleY).toFloat()
                var i = 1
                while (i < count) {
                    paint.strokeWidth = (pressureWidth(stroke.baseWidth, stroke.pressure(i), stroke.pressureEnabled) * scaleX).toFloat().coerceAtLeast(0.6f)
                    canvas.drawLine(px(stroke.x(i - 1)), py(stroke.y(i - 1)), px(stroke.x(i)), py(stroke.y(i)), paint)
                    i += 1
                }
                if (count == 1) {
                    paint.style = Paint.Style.FILL
                    canvas.drawCircle(px(stroke.x(0)), py(stroke.y(0)), max(1f, (stroke.baseWidth * scaleX).toFloat() / 2), paint)
                    paint.style = Paint.Style.STROKE
                }
            }
        }
    }

    @Test
    fun inkOnAPdfPageIsTheSameWithTheGrid() {
        val ratios = List(40) { aspectOf(it).toDouble() }
        val width = 1114.0
        val height = width * ratios.sum() + 16.0 * ratios.size + 18.0
        val pages = desktopPdfInkPages(width, height, ratios)
        val random = kotlin.random.Random(5)
        val strokes = ArrayList<InkStroke>()
        repeat(3000) { s ->
            val x = random.nextDouble(0.0, 0.95)
            val y = random.nextDouble(0.0, 0.999)
            strokes += InkStroke(List(2 + random.nextInt(30)) { i -> StrokePoint(x + i * 0.002, y + random.nextDouble(-0.0005, 0.0005), i * 4.0, random.nextDouble(), 0.0, 0.0, "pen") },
                1.0 + random.nextDouble(8.0), random.nextBoolean(), listOf("#202333", "#c4554d", "bogus", "#2a6f97")[s % 4], opacity = if (s % 5 == 0) 0.4 else null)
        }
        // Edge cases: a dot, a stroke across a page boundary, a stroke with a coordinate that is no number.
        strokes += InkStroke(listOf(StrokePoint(0.5, pages[2].top / height, 0.0, 0.5, 0.0, 0.0, "pen")), 9.0, false, "#000000")
        strokes += InkStroke(listOf(StrokePoint(0.3, (pages[4].top - 3) / height, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.32, (pages[4].top + 3) / height, 0.0, 0.5, 0.0, 0.0, "pen")), 4.0, false, "#000000")
        strokes += InkStroke(listOf(StrokePoint(Double.NaN, (pages[6].top + 50) / height, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.4, (pages[6].top + 60) / height, 0.0, 0.5, 0.0, 0.0, "pen")), 4.0, false, "#000000")
        val document = InkDocument("PDF", "blank", width, height, strokes, "", "")
        var oldMs = 0.0
        var newMs = 0.0
        for ((index, page) in pages.withIndex()) {
            val old = Bitmap.createBitmap(600, (600 * ratios[index]).toInt(), Bitmap.Config.ARGB_8888).apply { eraseColor(Color.WHITE) }
            val new = Bitmap.createBitmap(600, (600 * ratios[index]).toInt(), Bitmap.Config.ARGB_8888).apply { eraseColor(Color.WHITE) }
            var t = System.nanoTime()
            oldDrawInkOnPdfPage(old, document, page)
            oldMs += (System.nanoTime() - t) / 1e6
            t = System.nanoTime()
            drawInkOnPdfPage(new, document, page)
            newMs += (System.nanoTime() - t) / 1e6
            assertTrue("page $index is the same", old.sameAs(new))
        }
        println("PdfReaderScale ink on ${pages.size} pages (${strokes.size} strokes): old %.1f ms, grid %.1f ms".format(oldMs, newMs))
    }
}
