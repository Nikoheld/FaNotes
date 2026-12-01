package ch.fasrv.fanotes.companion

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import ch.fasrv.fanotes.ink.PdfInkPage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlin.math.ceil
import kotlin.math.ln
import kotlin.math.pow

/** What the ink view draws under the ink: the paper, or the pages of a PDF. Drawn in sheet px (the canvas is scaled). */
interface InkBackdrop {
    /** Fills the viewport [left]..[right] × [top]..[bottom] (sheet px) at [scale] screen px per sheet px. */
    fun draw(canvas: Canvas, scale: Float, left: Float, top: Float, right: Float, bottom: Float, settled: Boolean)

    /** The view left the window: drop every bitmap and stop rendering (a later [draw] starts over). */
    fun release()
}

/**
 * The pages of a PDF note under its ink, each in its box on the sheet ([pages], sheet px) and turned by [turns] the way
 * the note's ink frame shows it. Pages are rendered in the background at the zoom shown, in steps (a pinch shows the
 * older bitmap scaled until it ends), only the pages on screen and one on each side, without ink: the ink view draws
 * the ink over them from its tiles. Bitmaps come from and go back to [PdfPageCache] / [PdfBitmapPool]; one held for
 * drawing is retained in the pool so it is never reused while shown.
 */
class PdfSheetBackdrop(
    private val source: PdfPageSource,
    private val pages: List<PdfInkPage>,
    private val turns: List<Int>,
    private val onReady: () -> Unit,
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
) : InkBackdrop {
    private val sheetPaint = Paint().apply { color = 0xFFE9EAEE.toInt() }
    private val pagePaint = Paint().apply { color = android.graphics.Color.WHITE }
    private val edgePaint = Paint().apply { color = 0x2620222B; style = Paint.Style.STROKE }
    private val bitmapPaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val box = RectF()
    /** The bitmap drawn for each page and its width; retained in [PdfBitmapPool] while held. */
    private val shown = HashMap<Int, Pair<Bitmap, Int>>()
    private var job: Job? = null
    private var wanted: List<Pair<Int, Int>> = emptyList()

    /** Pages rendered so far (tests). */
    @Volatile var renders = 0
        private set

    override fun draw(canvas: Canvas, scale: Float, left: Float, top: Float, right: Float, bottom: Float, settled: Boolean) {
        canvas.drawRect(left, top, right, bottom, sheetPaint)
        if (pages.isEmpty()) return
        val first = firstPageBelow(top.toDouble())
        val visible = ArrayList<Int>()
        var index = first
        while (index < pages.size && pages[index].top <= bottom) {
            val page = pages[index]
            if (page.left <= right && page.left + page.width >= left) visible += index
            index += 1
        }
        edgePaint.strokeWidth = 1f / scale.coerceAtLeast(1e-3f)
        for (at in visible) {
            val page = pages[at]
            box.set(page.left.toFloat(), page.top.toFloat(), (page.left + page.width).toFloat(), (page.top + page.height).toFloat())
            canvas.drawRect(box, pagePaint)
            shown[at]?.first?.takeIf { !it.isRecycled }?.let { canvas.drawBitmap(it, null, box, bitmapPaint) }
            canvas.drawRect(box, edgePaint)
        }
        // Pages far from the view let go of their bitmaps.
        val keep = (visible.minOrNull() ?: first) - 2..(visible.maxOrNull() ?: first) + 2
        val iterator = shown.entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (entry.key !in keep) { PdfBitmapPool.release(entry.value.first); iterator.remove() }
        }
        if (!settled) return
        val around = buildList {
            addAll(visible)
            visible.minOrNull()?.let { if (it > 0) add(it - 1) }
            visible.maxOrNull()?.let { if (it + 1 < pages.size) add(it + 1) }
        }
        val next = around.map { it to targetWidth(pages[it], scale) }.filter { (at, width) -> shown[at]?.second != width }
        if (next.isEmpty() || next == wanted && job?.isActive == true) return
        wanted = next
        job?.cancel()
        job = scope.launch { renderAll(next) }
    }

    /** The bitmap width for [page] shown at [scale]: the next step of 1.25× up from its size on screen, capped. */
    private fun targetWidth(page: PdfInkPage, scale: Float): Int {
        val onScreen = (page.width * scale).coerceAtLeast(64.0)
        val step = ceil(ln(onScreen / 256.0) / ln(1.25)).coerceAtLeast(0.0)
        val bucket = 256.0 * 1.25.pow(step)
        val aspect = (page.height / page.width).toFloat()
        return ReaderZoomMath.renderWidth(bucket.toFloat(), aspect)
    }

    private suspend fun renderAll(list: List<Pair<Int, Int>>) {
        for ((index, width) in list) {
            if (shown[index]?.second == width) continue
            val turn = turns.getOrElse(index) { 0 }
            val key = pdfPageKey(source.id, index, width, "edit:$turn")
            val bitmap = PdfPageCache.get(key) ?: try {
                // Off the main thread: a turned page is rotated into a new bitmap after it is drawn.
                kotlinx.coroutines.withContext(Dispatchers.Default) { source.renderTurned(index, width, emptyList(), 0, turn) }.bitmap.also {
                    PdfPageCache.put(key, it)
                    renders += 1
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: OutOfMemoryError) {
                PdfPageCache.clear()
                null
            } catch (_: Throwable) {
                null
            } ?: continue
            PdfBitmapPool.retain(bitmap)
            shown.put(index, bitmap to width)?.let { PdfBitmapPool.release(it.first) }
            onReady()
        }
    }

    private fun firstPageBelow(y: Double): Int {
        var low = 0
        var high = pages.size - 1
        var found = 0
        while (low <= high) {
            val mid = (low + high) ushr 1
            if (pages[mid].top + pages[mid].height < y) low = mid + 1 else { found = mid; high = mid - 1 }
        }
        return if (low >= pages.size) pages.size else found
    }

    override fun release() {
        job?.cancel()
        job = null
        wanted = emptyList()
        for ((bitmap, _) in shown.values) PdfBitmapPool.release(bitmap)
        shown.clear()
    }
}
