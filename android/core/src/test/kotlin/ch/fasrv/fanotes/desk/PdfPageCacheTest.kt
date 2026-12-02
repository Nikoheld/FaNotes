package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Guards of the on-demand PDF page rendering (app: PdfPageStore, InkSurfaceView.drawPdfPages). Each test pins one
 * of the root causes of the old laggy scrolling so it cannot come back unnoticed:
 * every page drawn up front, all of them kept, a walk over all pages per frame, and redraws on every zoom step.
 */
class PdfPageCacheTest {
    /** A 200-page Letter PDF in the desktop frame: 820 px column, 16 px gaps. */
    private val pages = 200
    private val pageHeight = 820.0 * 792.0 / 612.0
    private val tops = DoubleArray(pages) { 18.0 + it * (pageHeight + 16.0) }
    private val heights = DoubleArray(pages) { pageHeight }

    @Test
    fun onlyThePagesInTheBandAreFound() {
        assertEquals(0..1, pdfPagesIn(tops, heights, 0.0, pageHeight + 100.0))
        assertEquals(0..0, pdfPagesIn(tops, heights, 0.0, pageHeight + 30.0))
        assertEquals(IntRange.EMPTY, pdfPagesIn(tops, heights, tops.last() + pageHeight + 1.0, tops.last() + 2 * pageHeight))
        // In the gap between two pages: none.
        assertEquals(IntRange.EMPTY, pdfPagesIn(tops, heights, tops[5] + pageHeight + 2.0, tops[6] - 2.0))
        val middle = pdfPagesIn(tops, heights, tops[120] + 10.0, tops[120] + 2000.0)
        assertEquals(120, middle.first)
        assertTrue(middle.last - middle.first <= 2, "a phone screen shows two or three pages, not $middle")
        // Same answer as the obvious linear scan, everywhere along the stack.
        var y = -500.0
        while (y < tops.last() + 2 * pageHeight) {
            val linear = (0 until pages).filter { tops[it] + heights[it] >= y && tops[it] <= y + 1400.0 }
            val found = pdfPagesIn(tops, heights, y, y + 1400.0)
            assertEquals(if (linear.isEmpty()) IntRange.EMPTY else linear.first()..linear.last(), found, "band at $y")
            y += 137.0
        }
    }

    @Test
    fun pageAtTheCentreMatchesTheListVersion() {
        val frames = (0 until pages).map { tops[it] to heights[it] }
        var y = -300.0
        while (y < tops.last() + 2 * pageHeight) {
            assertEquals(pdfPageAt(y, frames), pdfPageAt(y, tops, heights), "centre $y")
            y += 41.0
        }
        assertEquals(1, pdfPageAt(Double.NaN, tops, heights))
        assertEquals(1, pdfPageAt(10.0, DoubleArray(0), DoubleArray(0)))
    }

    @Test
    fun renderWidthFollowsTheScreenInSteps() {
        assertEquals(1152, pdfRenderWidth(1080f))
        assertEquals(1152, pdfRenderWidth(1100f))
        assertEquals(PDF_RENDER_MIN_WIDTH, pdfRenderWidth(40f))
        assertEquals(PDF_RENDER_MAX_WIDTH, pdfRenderWidth(9000f))
        assertEquals(PDF_RENDER_MIN_WIDTH, pdfRenderWidth(Float.NaN))
        assertTrue(pdfPlaceholderWidth(1152) <= 1152 / 4)
    }

    @Test
    fun budgetScalesWithTheDeviceAndStaysBounded() {
        assertEquals(64L shl 20, pdfCacheBudgetBytes(256, lowRam = false))
        assertEquals(96L shl 20, pdfCacheBudgetBytes(1024, lowRam = false))
        assertEquals(24L shl 20, pdfCacheBudgetBytes(64, lowRam = false))
        assertEquals(24L shl 20, pdfCacheBudgetBytes(512, lowRam = true))
        // The old renderer kept 40 pages of 1200 px: ~325 MB. The budget is a fraction of that.
        assertTrue(pdfCacheBudgetBytes(512, false) < 40 * pdfBitmapBytes(1200, 792.0 / 612.0) / 2)
    }

    @Test
    fun visiblePagesGetAPlaceholderFirstThenTheSharpPageThenThePrefetchNearestFirst() {
        val have = HashMap<Int, Int>()
        val want = PdfPageWant(visible = 10..11, prefetch = 8..14, keep = 6..16, width = 1152)
        val order = ArrayList<PdfRenderJob>()
        while (true) {
            val job = nextPdfRenderJob(want, { have[it] ?: 0 }) ?: break
            order += job
            have[job.page] = maxOf(have[job.page] ?: 0, job.width)
            assertTrue(order.size < 50, "the queue must end")
        }
        val placeholder = pdfPlaceholderWidth(1152)
        assertEquals(
            listOf(
                PdfRenderJob(10, placeholder), PdfRenderJob(11, placeholder),
                PdfRenderJob(10, 1152), PdfRenderJob(11, 1152),
                PdfRenderJob(12, 1152), PdfRenderJob(9, 1152), PdfRenderJob(13, 1152), PdfRenderJob(8, 1152), PdfRenderJob(14, 1152),
            ),
            order,
        )
        // Nothing outside the prefetch window is ever drawn: a page scrolled away is cancelled by not being picked.
        assertTrue(order.all { it.page in want.prefetch })
    }

    @Test
    fun aSteadyScrollDrawsEachPageOnceAndNeverMoreThanTheWindow() {
        // Scroll the whole 200-page PDF 400 px (about a third of a page) per step, as the view asks every frame.
        val have = HashMap<Int, Int>()
        val drawn = HashMap<Int, Int>()
        val lru = PdfPageLru<String>(pdfCacheBudgetBytes(256, false))
        var frame = 0L
        val screen = 2200.0
        var top = 0.0
        var renders = 0
        while (top < tops.last()) {
            frame += 10
            val visible = pdfPagesIn(tops, heights, top, top + screen)
            val want = PdfPageWant(
                visible,
                pdfPagesIn(tops, heights, top - screen, top + 2 * screen),
                pdfPagesIn(tops, heights, top - 2 * screen, top + 3 * screen),
                1152,
            )
            for (page in visible) lru.best(page, frame)
            // One page drawn per step: a brisk scroll of ~3,000 px/s gives the worker ~130 ms per page.
            repeat(1) {
                lru.trim(want.keep, frame)
                val job = nextPdfRenderJob(want, { lru.widest(it) }) ?: return@repeat
                renders += 1
                drawn[job.page] = (drawn[job.page] ?: 0) + 1
                lru.put(job.page, job.width, pdfBitmapBytes(job.width, pageHeight / 820.0), "p${job.page}w${job.width}", frame)
                have[job.page] = job.width
            }
            top += 400.0
        }
        // Once the scroll is steady (after the first screens, which start with placeholders), the next page is sharp
        // before it shows: no placeholder, one render per page.
        assertTrue(drawn.filterKeys { it > 8 }.values.all { it == 1 }, "pages drawn more than once: ${drawn.filterValues { it > 1 }}")
        assertTrue(renders <= pages + 8, "renders $renders")
        assertTrue(lru.bytes <= pdfCacheBudgetBytes(256, false) + 6 * pdfBitmapBytes(1152, pageHeight / 820.0))
        assertTrue(lru.size <= 16, "cache holds ${lru.size} pages")
    }

    @Test
    fun theLruNeverDropsABitmapDrawnInTheLastFrames() {
        val lru = PdfPageLru<String>(budgetBytes = 10)
        lru.put(1, 100, 8, "a", frame = 0)
        lru.put(2, 100, 8, "b", frame = 0)
        lru.best(1, frame = 9)
        // Frame 10: "a" was drawn one frame ago and must stay although the cache is over budget; "b" goes.
        assertEquals(listOf("b"), lru.trim(IntRange.EMPTY, frame = 10))
        assertEquals("a", lru.best(1, frame = 10))
        assertNull(lru.best(2, frame = 10))
        // Many frames later and outside the keep window, it may go; the page in the keep window stays.
        lru.put(3, 100, 8, "c", frame = 20)
        assertEquals(listOf("a"), lru.trim(3..3, frame = 30))
        assertEquals("c", lru.best(3, frame = 30))
    }

    @Test
    fun placeholdersGoOnceTheSharpPageIsThereAndTheKeepWindowStays() {
        val lru = PdfPageLru<String>(budgetBytes = 1000)
        lru.put(5, 256, 10, "low", frame = 0)
        lru.put(5, 1152, 100, "sharp", frame = 0)
        assertEquals("sharp", lru.best(5, frame = 1))
        assertEquals(listOf("low"), lru.trim(5..5, frame = 20))
        assertEquals(1152, lru.widest(5))
        val small = PdfPageLru<String>(budgetBytes = 50)
        small.put(1, 1152, 100, "kept", frame = 0)
        assertEquals(emptyList(), small.trim(0..2, frame = 20))
        assertEquals(listOf("kept"), small.trim(5..6, frame = 20))
        assertEquals(0L, small.bytes)
    }

    @Test
    fun aPageThatCannotBeDrawnIsNotTriedInALoop() {
        val want = PdfPageWant(0..0, 0..1, 0..1, 1152)
        val failed = setOf(PdfRenderJob(0, pdfPlaceholderWidth(1152)), PdfRenderJob(0, 1152))
        assertEquals(PdfRenderJob(1, 1152), nextPdfRenderJob(want, { 0 }, { it in failed }))
    }
}
