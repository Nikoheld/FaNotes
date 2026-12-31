package ch.fasrv.fanotes

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.Process
import ch.fasrv.fanotes.desk.PdfPageLru
import ch.fasrv.fanotes.desk.PdfPageWant
import ch.fasrv.fanotes.desk.PdfRenderJob
import ch.fasrv.fanotes.desk.nextPdfRenderJob
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The pages of one open PDF, drawn on demand on one background thread and kept in a memory-bounded LRU.
 *
 * Views say which pages they show ([want], from their draw pass); the thread draws what they need next (see
 * [nextPdfRenderJob]: placeholders for blank visible pages, then sharp visible pages, then the prefetch window) and
 * asks them to redraw. A page that left every view's window is not drawn: that is the cancellation, since a
 * PdfRenderer page render cannot be interrupted once started.
 *
 * One thread, one [PdfRenderer]: the renderer is not thread-safe, it allows one open page at a time, and the
 * platform serialises all PDFium calls of the process behind one lock anyway, so a second worker would only wait.
 *
 * Bitmaps the LRU drops are reused for the next page of the same size (most PDFs have one page size), so steady
 * scrolling allocates nothing. A bitmap is dropped only after it has not been drawn for a few frames
 * ([PdfPageLru.SAFE_FRAMES]), so the render thread never draws one that is being reused or recycled.
 *
 * [aspects] are height over width of every page as the note shows it.
 */
class PdfPageStore(
    private val source: PdfPageSource,
    val aspects: List<Double>,
    budgetBytes: Long,
) {
    val pageCount: Int get() = aspects.size

    private val lock = Object()
    private val cache = PdfPageLru<Bitmap>(budgetBytes)
    private val wants = LinkedHashMap<Any, PdfPageWant>()
    private val listeners = LinkedHashMap<Any, () -> Unit>()
    private val failed = HashSet<PdfRenderJob>()
    private val pool = ArrayList<Bitmap>()
    private val main = Handler(Looper.getMainLooper())
    private var frame = 0L
    private var closed = false
    private var notifyPosted = false
    /** Blocking jobs for other threads ([warm], [renderCopy]); they go before the views' pages. */
    private val oneOff = ArrayList<() -> Unit>()

    /** Pages drawn since the store opened, for tests and the benchmark log. */
    @Volatile var renders = 0
        private set

    /** Bitmaps allocated (not taken from the reuse pool). */
    @Volatile var allocations = 0
        private set

    val cachedBytes: Long get() = synchronized(lock) { cache.bytes }

    /** The sharpest drawn bitmap of [page] (0-based), or null while it is not drawn yet. Main thread, per frame. */
    fun bitmap(page: Int): Bitmap? = synchronized(lock) {
        cache.best(page, frame)?.takeIf { !it.isRecycled }
    }

    private class Tones(val from: Int, val tones: ch.fasrv.fanotes.desk.PdfPageTones?)
    private val tones = HashMap<Int, Tones>()
    private val tonesAsked = HashSet<Int>()

    /**
     * Where [page] (0-based) is dark, for its marks. Null until the page is drawn; the views redraw once it is known.
     * Read on the store's thread from the bitmap that is shown, once, and again when only a rough one was there.
     */
    fun tones(page: Int): ch.fasrv.fanotes.desk.PdfPageTones? = synchronized(lock) {
        val known = tones[page]
        val width = cache.widest(page)
        val better = width > 0 && (known == null || (known.from < ch.fasrv.fanotes.desk.PDF_TONE_WIDTH && width > known.from))
        if (better && !closed && tonesAsked.add(page)) {
            oneOff += { readTones(page) }
            lock.notifyAll()
        }
        known?.tones
    }

    /** Store thread only: no bitmap is reused or recycled meanwhile. */
    private fun readTones(page: Int) {
        val (width, bitmap) = synchronized(lock) { cache.widest(page) to cache.best(page, frame)?.takeIf { !it.isRecycled } }
        val read = bitmap?.let(::pageTones)
        synchronized(lock) {
            tonesAsked.remove(page)
            if (bitmap == null) return
            tones[page] = Tones(width, read)
            postReady()
        }
    }

    /**
     * [client] (a view) shows [want] now; [onReady] redraws it when a page it wants is drawn. Called once per frame:
     * it also advances the frame clock the LRU uses to know which bitmaps are no longer drawn.
     */
    fun want(client: Any, want: PdfPageWant, onReady: () -> Unit) {
        synchronized(lock) {
            if (closed) return
            frame += 1
            val before = wants[client]
            wants[client] = want
            listeners[client] = onReady
            if (before != want) lock.notifyAll()
        }
    }

    /** [client] no longer shows this PDF. */
    fun release(client: Any) {
        synchronized(lock) {
            wants.remove(client)
            listeners.remove(client)
            lock.notifyAll()
        }
    }

    /**
     * Draws [page] [width] px wide now and returns a bitmap the caller owns (PDF export). Runs on the store's thread
     * between view renders; blocks the caller (never the main thread) until it is drawn. Null when it fails.
     */
    fun renderCopy(page: Int, width: Int): Bitmap? {
        check(Looper.myLooper() != Looper.getMainLooper()) { "renderCopy blocks; call it off the main thread" }
        val latch = CountDownLatch(1)
        var result: Bitmap? = null
        synchronized(lock) {
            if (closed) return null
            oneOff += {
                result = draw(page, width, reuse = false)
                latch.countDown()
            }
            lock.notifyAll()
        }
        latch.await(60, TimeUnit.SECONDS)
        return result
    }

    /** Draws [page] [width] px wide into the cache now (the first page on open), blocking the caller until done. */
    fun warm(page: Int, width: Int) {
        check(Looper.myLooper() != Looper.getMainLooper()) { "warm blocks; call it off the main thread" }
        val latch = CountDownLatch(1)
        synchronized(lock) {
            if (closed) return
            oneOff += {
                if (synchronized(lock) { cache.widest(page) } < width) {
                    val bitmap = draw(page, width, reuse = true)?.let(::forScreen)
                    if (bitmap != null) synchronized(lock) {
                        cache.put(page, width, pixelBytes(bitmap), bitmap, frame)?.let { recycleDropped(listOf(it)) }
                        // A view may already have drawn a blank frame. No further render is needed at this width.
                        postReady()
                    }
                }
                latch.countDown()
            }
            lock.notifyAll()
        }
        latch.await(30, TimeUnit.SECONDS)
    }

    /** Stops the thread and closes the renderer once a render in progress is done. Bitmaps go to the GC. */
    fun close() {
        synchronized(lock) {
            if (closed) return
            closed = true
            wants.clear()
            listeners.clear()
            lock.notifyAll()
        }
    }

    private fun combinedWant(): PdfPageWant? {
        if (wants.isEmpty()) return null
        if (wants.size == 1) return wants.values.first()
        // Two panes on one PDF: the union of their windows at the wider width.
        val all = wants.values
        fun union(ranges: List<IntRange>): IntRange {
            val real = ranges.filter { !it.isEmpty() }
            if (real.isEmpty()) return IntRange.EMPTY
            return real.minOf { it.first }..real.maxOf { it.last }
        }
        return PdfPageWant(
            union(all.map { it.visible }),
            union(all.map { it.prefetch }),
            union(all.map { it.keep }),
            all.maxOf { it.width },
        )
    }

    private fun runWorker() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_DEFAULT + Process.THREAD_PRIORITY_LESS_FAVORABLE)
        try {
            while (true) {
                var job: PdfRenderJob? = null
                var task: (() -> Unit)? = null
                synchronized(lock) {
                    while (true) {
                        if (closed) return
                        if (oneOff.isNotEmpty()) {
                            task = oneOff.removeAt(0)
                            break
                        }
                        val want = combinedWant()
                        if (want != null) {
                            recycleDropped(cache.trim(want.keep, frame))
                            job = nextPdfRenderJob(want, { cache.widest(it) }, { it in failed })
                            if (job != null) break
                        }
                        lock.wait()
                    }
                }
                task?.let {
                    it()
                    continue
                }
                val next = job ?: continue
                val bitmap = draw(next.page, next.width, reuse = true)?.let(::forScreen)
                synchronized(lock) {
                    if (closed) {
                        bitmap?.let { pool += it }
                        return
                    }
                    if (bitmap == null) {
                        failed += next
                    } else {
                        val bytes = pixelBytes(bitmap)
                        cache.put(next.page, next.width, bytes, bitmap, frame)?.let { recycleDropped(listOf(it)) }
                        val want = combinedWant()
                        if (want != null) recycleDropped(cache.trim(want.keep, frame))
                    }
                    postReady()
                }
            }
        } finally {
            synchronized(lock) {
                closed = true
                oneOff.toList().also { oneOff.clear() }
            }.forEach { it() }
            runCatching { source.close() }
            synchronized(lock) {
                pool.clear()
                cache.clear()
            }
        }
    }

    /** Keeps one dropped bitmap per size for reuse; the rest are recycled (none is on screen any more). */
    private fun recycleDropped(dropped: List<Bitmap>) {
        for (bitmap in dropped) {
            if (bitmap.isRecycled) continue
            // Only plain, writable bitmaps can be drawn into again; a graphics-memory copy is released.
            val reusable = bitmap.isMutable && (android.os.Build.VERSION.SDK_INT < 26 || bitmap.config != Bitmap.Config.HARDWARE)
            if (reusable && pool.size < POOL_SIZE && pool.none { it.width == bitmap.width && it.height == bitmap.height }) pool += bitmap
            else bitmap.recycle()
        }
    }

    /** Pixel bytes of a page bitmap as ARGB_8888, also for a HARDWARE one (whose pixels are in graphics memory). */
    private fun pixelBytes(bitmap: Bitmap): Long = bitmap.width.toLong() * bitmap.height * 4L

    private fun takePooled(width: Int, height: Int): Bitmap? = synchronized(lock) {
        val index = pool.indexOfFirst { it.width == width && it.height == height && !it.isRecycled }
        if (index < 0) null else pool.removeAt(index)
    }

    private fun postReady() {
        if (notifyPosted) return
        notifyPosted = true
        main.post {
            val callbacks = synchronized(lock) {
                notifyPosted = false
                listeners.values.toList()
            }
            callbacks.forEach { it() }
        }
    }

    /**
     * A copy of a drawn page in graphics memory (a HARDWARE bitmap), made here on the store's thread: the texture
     * upload of a ~7 MB page then happens off the render thread instead of in the frame that first shows the page.
     * The drawn bitmap goes back to the pool for the next page. Where that is not possible, the drawn bitmap is shown.
     */
    private fun forScreen(drawn: Bitmap): Bitmap {
        if (!HARDWARE_PAGES || android.os.Build.VERSION.SDK_INT < 26) return drawn
        val copy = try {
            drawn.copy(Bitmap.Config.HARDWARE, false)
        } catch (_: Throwable) {
            null
        } ?: return drawn
        synchronized(lock) { recycleDropped(listOf(drawn)) }
        return copy
    }

    /** Store thread only. */
    private fun draw(page: Int, width: Int, reuse: Boolean): Bitmap? {
        if (page !in aspects.indices) return null
        return try {
            renders += 1
            source.render(page, width) { w, h ->
                (if (reuse) takePooled(w, h) else null) ?: try {
                    allocations += 1
                    Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                } catch (_: OutOfMemoryError) {
                    null
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    init {
        // Started last, once every field above is set: the thread reads them at once.
        Thread({ runWorker() }, "fanotes-pdf-pages").apply {
            isDaemon = true
            start()
        }
    }

    companion object {
        private const val POOL_SIZE = 3

        /** Shown pages live in graphics memory (see [forScreen]); false keeps them as plain bitmaps. */
        @Volatile var HARDWARE_PAGES = true
    }
}

/** Where a drawn page is dark; null when its pixels cannot be read. */
internal fun pageTones(page: Bitmap): ch.fasrv.fanotes.desk.PdfPageTones? = try {
    // A bitmap in graphics memory has to come back before it can be read.
    val readable = if (android.os.Build.VERSION.SDK_INT >= 26 && page.config == Bitmap.Config.HARDWARE) page.copy(Bitmap.Config.ARGB_8888, false) else page
    val width = ch.fasrv.fanotes.desk.PDF_TONE_WIDTH
    val height = (width.toLong() * readable.height / readable.width.coerceAtLeast(1)).toInt().coerceIn(1, ch.fasrv.fanotes.desk.PDF_TONE_HEIGHT_MAX)
    val small = Bitmap.createScaledBitmap(readable, width, height, true)
    val pixels = IntArray(width * height)
    small.getPixels(pixels, 0, width, 0, 0, width, height)
    if (small !== readable) small.recycle()
    if (readable !== page) readable.recycle()
    ch.fasrv.fanotes.desk.tonesOfPixels(pixels, width, height)
} catch (_: Exception) {
    null
} catch (_: OutOfMemoryError) {
    null
}

/** What a [PdfPageStore] draws pages from. Called on the store's thread only, one page at a time. */
interface PdfPageSource : java.io.Closeable {
    /**
     * Draws page [index] (0-based) [width] px wide on white, shaped as the note shows it, into a bitmap from [obtain]
     * (width, height; reused or new, null when memory runs out). Null when it cannot be drawn.
     */
    fun render(index: Int, width: Int, obtain: (Int, Int) -> Bitmap?): Bitmap?
}

/**
 * The note PDF through Android's [PdfRenderer], on a private copy ([file], deleted on close). [turns] is how far
 * each page's bitmap turns to show as the desktop shows it.
 */
class RendererPageSource(
    private val renderer: PdfRenderer,
    private val descriptor: ParcelFileDescriptor,
    private val file: File?,
    private val turns: List<Int>,
) : PdfPageSource {
    override fun render(index: Int, width: Int, obtain: (Int, Int) -> Bitmap?): Bitmap? = renderer.openPage(index).use { page ->
        val turn = turns.getOrElse(index) { 0 }
        // Turned pages keep the plain path (rare): draw, then turn into a new bitmap.
        if (turn % 360 != 0) return@use renderPdfPageInFrame(page, width, turn)
        val height = (width.toLong() * page.height / page.width.coerceAtLeast(1)).toInt().coerceAtLeast(1)
        val bitmap = obtain(width, height) ?: return@use null
        bitmap.eraseColor(Color.WHITE)
        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
        bitmap
    }

    override fun close() {
        runCatching { renderer.close() }
        runCatching { descriptor.close() }
        file?.delete()
    }
}
