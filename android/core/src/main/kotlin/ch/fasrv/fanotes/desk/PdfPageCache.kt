package ch.fasrv.fanotes.desk

import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/*
 * The pure part of the tablet's on-demand PDF page rendering (app: PdfPageStore). A PDF note used to draw every page
 * (up to 40) as a 1200 px bitmap when it opened and keep them all: ~8 MB of pixels per page, a texture upload for
 * every page that scrolled into view, and nothing at all past page 40. Pages are now drawn only near the viewport,
 * at the width they are shown, kept in a memory-bounded LRU, and dropped again when far away.
 */

/** Render widths are rounded up to this step, so a small zoom change does not draw a page again. */
const val PDF_RENDER_WIDTH_STEP = 128

/** The narrowest page bitmap; also the floor of a placeholder. */
const val PDF_RENDER_MIN_WIDTH = 256

/** The widest page bitmap (A4 at 2048 px is ~11.6 MB); a deeper zoom scales that bitmap up. */
const val PDF_RENDER_MAX_WIDTH = 2048

/** Placeholders are this fraction of the full width: quick to draw, shown until the sharp page is ready. */
const val PDF_PLACEHOLDER_DIVISOR = 4

/** Pages drawn ahead above and below the viewport, in viewport heights. */
const val PDF_PREFETCH_SCREENS = 1.0

/** Pages kept beyond the prefetch window before the LRU may drop them, in viewport heights. */
const val PDF_KEEP_SCREENS = 2.0

/**
 * The width to draw a page at when it is shown [displayedPx] wide: rounded up to [PDF_RENDER_WIDTH_STEP] and kept
 * within [PDF_RENDER_MIN_WIDTH] .. [maxPx].
 */
fun pdfRenderWidth(displayedPx: Float, maxPx: Int = PDF_RENDER_MAX_WIDTH): Int {
    val cap = max(PDF_RENDER_MIN_WIDTH, maxPx)
    if (!displayedPx.isFinite() || displayedPx <= 0f) return PDF_RENDER_MIN_WIDTH
    val stepped = ceil(displayedPx / PDF_RENDER_WIDTH_STEP).toInt() * PDF_RENDER_WIDTH_STEP
    return stepped.coerceIn(PDF_RENDER_MIN_WIDTH, cap)
}

/** Width of the quick placeholder for a page drawn [width] wide. */
fun pdfPlaceholderWidth(width: Int): Int = max(PDF_RENDER_MIN_WIDTH / 2, width / PDF_PLACEHOLDER_DIVISOR)

/**
 * How many bytes of page bitmaps a PDF note may hold, from the app's heap class ([memoryClassMb], what
 * `ActivityManager.getMemoryClass` reports). Bitmap pixels live outside the Java heap, but the heap class is how
 * Android says how much this device expects one app to use: a quarter of it, 24 MB at least and 96 MB at most
 * (a 256 MB phone keeps ~11 pages of 1080 px). Low-RAM devices get the floor.
 */
fun pdfCacheBudgetBytes(memoryClassMb: Int, lowRam: Boolean): Long {
    val mb = if (lowRam) 24 else (memoryClassMb / 4).coerceIn(24, 96)
    return mb * 1024L * 1024L
}

/** ARGB_8888 bytes of a page bitmap [width] wide with [aspect] height over width. */
fun pdfBitmapBytes(width: Int, aspect: Double): Long = width.toLong() * pdfBitmapHeight(width, aspect) * 4L

fun pdfBitmapHeight(width: Int, aspect: Double): Int {
    val ratio = if (aspect.isFinite() && aspect > 0.0) aspect else 1.414
    return max(1, (width * ratio).toInt())
}

/**
 * The 0-based pages whose box meets the sheet band [top] .. [bottom] (sheet px). [tops] and [heights] are the page
 * boxes in page order (tops ascending). Empty when none does. A binary search: no walk over a 300-page stack per frame.
 */
fun pdfPagesIn(tops: DoubleArray, heights: DoubleArray, top: Double, bottom: Double): IntRange {
    val count = min(tops.size, heights.size)
    if (count == 0 || !(bottom >= top)) return IntRange.EMPTY
    // First page whose bottom reaches [top].
    var lo = 0
    var hi = count
    while (lo < hi) {
        val mid = (lo + hi) ushr 1
        if (tops[mid] + heights[mid] < top) lo = mid + 1 else hi = mid
    }
    val first = lo
    // Last page whose top is above [bottom].
    lo = first
    hi = count
    while (lo < hi) {
        val mid = (lo + hi) ushr 1
        if (tops[mid] <= bottom) lo = mid + 1 else hi = mid
    }
    val last = lo - 1
    return if (first > last) IntRange.EMPTY else first..last
}

/** What one view wants drawn now: the [visible] pages, the [prefetch] window around them, at [width] px. */
data class PdfPageWant(val visible: IntRange, val prefetch: IntRange, val keep: IntRange, val width: Int) {
    companion object {
        val NONE = PdfPageWant(IntRange.EMPTY, IntRange.EMPTY, IntRange.EMPTY, PDF_RENDER_MIN_WIDTH)
    }
}

/** One render job: draw [page] (0-based) [width] px wide. */
data class PdfRenderJob(val page: Int, val width: Int)

/**
 * The next page to draw for [want], or null when everything wanted is drawn. [have] gives the widest bitmap the
 * cache holds for a page (0 for none); [failed] says a page/width pair could not be drawn (out of memory) and must
 * not be tried again in a loop.
 *
 * Order: a placeholder for every visible page that shows nothing yet (the screen fills fast, top to bottom), then
 * the sharp visible pages, then the prefetch window nearest the viewport first (so steady scrolling finds the next
 * page already sharp). Pages that left the window are simply never picked: that is the cancellation.
 */
fun nextPdfRenderJob(want: PdfPageWant, have: (Int) -> Int, failed: (PdfRenderJob) -> Boolean = { false }): PdfRenderJob? {
    val width = want.width
    val placeholder = pdfPlaceholderWidth(width)
    if (!want.visible.isEmpty()) {
        for (page in want.visible) {
            if (have(page) > 0) continue
            val job = PdfRenderJob(page, placeholder)
            if (!failed(job)) return job
        }
        for (page in want.visible) {
            if (have(page) >= width) continue
            val job = PdfRenderJob(page, width)
            if (!failed(job)) return job
        }
    }
    if (want.prefetch.isEmpty()) return null
    // Nearest first, alternating below and above the viewport (below first: reading goes down).
    var down = if (want.visible.isEmpty()) want.prefetch.first else want.visible.last + 1
    var up = if (want.visible.isEmpty()) want.prefetch.first - 1 else want.visible.first - 1
    while (down <= want.prefetch.last || up >= want.prefetch.first) {
        if (down <= want.prefetch.last) {
            if (have(down) < width) {
                val job = PdfRenderJob(down, width)
                if (!failed(job)) return job
            }
            down += 1
        }
        if (up >= want.prefetch.first) {
            if (have(up) < width) {
                val job = PdfRenderJob(up, width)
                if (!failed(job)) return job
            }
            up -= 1
        }
    }
    return null
}

/**
 * A byte-bounded LRU of page bitmaps ([B] is `android.graphics.Bitmap` in the app; anything in tests).
 *
 * Every page may hold a few widths (a placeholder and the sharp one). [best] returns the widest and marks it used
 * in [frame]. [trim] drops entries until the cache fits [budgetBytes]: first placeholders of pages that have a
 * sharp bitmap, then pages outside the keep window, least recently used first. An entry drawn in one of the
 * last [SAFE_FRAMES] frames is never dropped, so a bitmap the render thread may still be drawing is never reused or
 * recycled under it. Pages in the keep window stay even over budget: the window is a few screens, so it is bounded.
 */
class PdfPageLru<B : Any>(var budgetBytes: Long) {
    private class Entry<B>(val page: Int, val width: Int, val bytes: Long, val bitmap: B, var used: Long)

    private val entries = ArrayList<Entry<B>>()
    var bytes: Long = 0
        private set

    val size: Int get() = entries.size

    fun widest(page: Int): Int {
        var best = 0
        for (entry in entries) if (entry.page == page && entry.width > best) best = entry.width
        return best
    }

    fun best(page: Int, frame: Long): B? {
        var best: Entry<B>? = null
        for (entry in entries) if (entry.page == page && (best == null || entry.width > best.width)) best = entry
        best?.used = frame
        return best?.bitmap
    }

    /** Adds a drawn page; an older bitmap of the same page and width is returned for release. */
    fun put(page: Int, width: Int, bytes: Long, bitmap: B, frame: Long): B? {
        var replaced: B? = null
        val iterator = entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (entry.page == page && entry.width == width) {
                replaced = entry.bitmap
                this.bytes -= entry.bytes
                iterator.remove()
            }
        }
        entries += Entry(page, width, bytes, bitmap, frame)
        this.bytes += bytes
        return replaced
    }

    /** Drops entries as described on the class; returns what was dropped, for reuse or release. */
    fun trim(keep: IntRange, frame: Long): List<B> {
        val dropped = ArrayList<B>()
        // Placeholders hidden by a sharp bitmap of the same page are never shown again while that one is cached.
        val iterator = entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (entry.used >= frame - SAFE_FRAMES) continue
            if (entries.any { it !== entry && it.page == entry.page && it.width > entry.width }) {
                dropped += entry.bitmap
                bytes -= entry.bytes
                iterator.remove()
            }
        }
        if (bytes <= budgetBytes) return dropped
        // Least recently used first; pages outside the keep window before pages inside it.
        val order = entries.sortedWith(compareBy<Entry<B>>({ it.page in keep }, { it.used }))
        for (entry in order) {
            if (bytes <= budgetBytes) break
            if (entry.used >= frame - SAFE_FRAMES) continue
            // The window the view is about to show stays, even over budget: it is bounded by the screen size.
            if (entry.page in keep) continue
            entries.remove(entry)
            bytes -= entry.bytes
            dropped += entry.bitmap
        }
        return dropped
    }

    /** Drops everything (the note closed); returns the bitmaps. */
    fun clear(): List<B> {
        val all = entries.map { it.bitmap }
        entries.clear()
        bytes = 0
        return all
    }

    companion object {
        /** Frames (view draws) after its last draw before a bitmap may be dropped: the render thread draws a frame behind. */
        const val SAFE_FRAMES = 4L
    }
}
