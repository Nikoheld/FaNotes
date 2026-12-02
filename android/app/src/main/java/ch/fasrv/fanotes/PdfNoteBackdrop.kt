package ch.fasrv.fanotes

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import ch.fasrv.fanotes.desk.PageFrame
import ch.fasrv.fanotes.ink.PdfInkPage
import ch.fasrv.fanotes.ink.PdfRenderedPage

/*
 * The pages of a PDF note on the tablet, placed where the desktop shows them (see ch.fasrv.fanotes.ink.PdfInkFrame):
 * every page is laid out for the ink, whatever the page count, and a [PdfPageStore] draws the pages near the view.
 */

/** Every page's size as PdfRenderer measures it, with the page's own /Rotate from the file (0 when it cannot be read). */
fun readRenderedPdfPages(renderer: PdfRenderer, bytes: ByteArray): List<PdfRenderedPage> {
    val count = renderer.pageCount
    val turns = ch.fasrv.fanotes.desk.pdfPageTurns(bytes)?.takeIf { it.size == count }
    return (0 until count).map { index ->
        renderer.openPage(index).use { page -> PdfRenderedPage(page.width.toDouble(), page.height.toDouble(), turns?.getOrNull(index) ?: 0) }
    }
}

/**
 * Draws [page] [width] px wide in the note's frame: PdfRenderer draws it with its /Rotate, and [turn] (clockwise)
 * turns that bitmap so the page shows as the desktop shows it. Null when memory runs out.
 */
fun renderPdfPageInFrame(page: PdfRenderer.Page, width: Int, turn: Int): Bitmap? {
    val turned = turn % 180 != 0
    // The bitmap PdfRenderer fills has the rotated page's shape; after a quarter turn its height becomes the width.
    val renderWidth = if (turned) (width.toLong() * page.width / page.height.coerceAtLeast(1)).toInt().coerceAtLeast(1) else width
    val renderHeight = (renderWidth.toLong() * page.height / page.width.coerceAtLeast(1)).toInt().coerceAtLeast(1)
    val bitmap = try {
        Bitmap.createBitmap(renderWidth, renderHeight, Bitmap.Config.ARGB_8888)
    } catch (_: OutOfMemoryError) {
        return null
    }
    bitmap.eraseColor(android.graphics.Color.WHITE)
    page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
    if (turn % 360 == 0) return bitmap
    return try {
        val matrix = android.graphics.Matrix().apply { postRotate(turn.toFloat()) }
        Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true).also { if (it !== bitmap) bitmap.recycle() }
    } catch (_: OutOfMemoryError) {
        bitmap.recycle()
        null
    }
}

/**
 * One backdrop slice per page box, in sheet px. Pages without a bitmap are laid out all the same; with [store], a
 * view draws each page from it on demand instead.
 */
fun placePdfSlices(bitmaps: List<Bitmap?>, pages: List<PdfInkPage>, store: PdfPageStore? = null): List<BackdropSlice> =
    pages.mapIndexed { index, page ->
        BackdropSlice(
            topPagePx = page.top.toFloat(),
            heightPagePx = page.height.toFloat(),
            widthPagePx = page.width.toFloat(),
            bitmap = bitmaps.getOrNull(index),
            leftPagePx = page.left.toFloat(),
            page = index + 1,
            pdf = store,
        )
    }

/** Height over width of every page box: the shape [PdfPageStore] draws each page in. */
fun pdfPageAspects(pages: List<PdfInkPage>): List<Double> = pages.map { it.height / it.width.coerceAtLeast(1.0) }

/** True for a page of the note PDF (drawn or drawn on demand), false for a worksheet card. */
fun BackdropSlice.isPdfPage(): Boolean = worksheetId.isEmpty() && (bitmap != null || pdf != null)

/** The page frames of a PDF backdrop (worksheet cards excluded), with each page's left edge. */
fun pdfPageFrames(backdrop: List<BackdropSlice>): List<PageFrame> =
    backdrop.filter { it.worksheetId.isEmpty() }.mapIndexed { index, slice ->
        PageFrame(index + 1, slice.topPagePx.toDouble(), slice.heightPagePx.toDouble(), slice.widthPagePx.toDouble(), slice.leftPagePx.toDouble())
    }
