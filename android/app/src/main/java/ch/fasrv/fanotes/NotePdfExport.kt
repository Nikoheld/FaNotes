package ch.fasrv.fanotes

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import ch.fasrv.fanotes.desk.AnchoredBox
import ch.fasrv.fanotes.desk.AnchoredHighlight
import ch.fasrv.fanotes.desk.NoteLinkMark
import ch.fasrv.fanotes.desk.PDF_EXPORT_MAX_PAGES
import ch.fasrv.fanotes.desk.PDF_PAGE_HEIGHT_PT
import ch.fasrv.fanotes.desk.PDF_PAGE_MARGIN_PT
import ch.fasrv.fanotes.desk.PDF_PAGE_WIDTH_PT
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.PageFrame
import ch.fasrv.fanotes.desk.boxOnFrame
import ch.fasrv.fanotes.desk.worksheetCardHeightPx
import ch.fasrv.fanotes.desk.worksheetCharsPerLine
import ch.fasrv.fanotes.desk.wrapBoxLines
import ch.fasrv.fanotes.desk.highlightFrameToSheet
import ch.fasrv.fanotes.desk.highlightToSheet
import ch.fasrv.fanotes.desk.WorksheetPageSpec
import ch.fasrv.fanotes.desk.layoutWorksheetPages
import ch.fasrv.fanotes.desk.noteLinkAppearanceToken
import ch.fasrv.fanotes.desk.noteLinkToSheet
import ch.fasrv.fanotes.desk.noteTextFieldOrigin
import ch.fasrv.fanotes.desk.noteTextFieldWidthFraction
import ch.fasrv.fanotes.desk.PdfPageSlice
import ch.fasrv.fanotes.desk.pdfPageSlices
import ch.fasrv.fanotes.desk.pdfPaperText
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.hiddenSectionPictureIds
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.brushOpacity
import ch.fasrv.fanotes.ink.ribbonOutline
import java.io.OutputStream
import kotlin.math.max

private const val TEXT_PAD_X = 72f
private const val TEXT_PAD_Y = 78f

/** A text box of the sheet ready to draw: its place and layout in sheet px. */
internal class SheetTextBox(val field: NoteTextField, val left: Float, val top: Float, val layout: NoteTextBoxPainter.BoxLayout)

/** Where the text boxes of a note stand on its sheet, laid out as on screen (tables, tasks, formulas). Empty ones are left out. */
internal fun layoutSheetTextBoxes(
    fields: List<NoteTextField>,
    frames: List<PageFrame>,
    sourceWidth: Double,
    sourceHeight: Double,
    accent: Int,
): List<SheetTextBox> {
    val painter = NoteTextBoxPainter().also { it.accent = accent }
    return fields.filter { it.text.isNotBlank() }.map { field ->
        val (x, y) = noteTextFieldOrigin(field, frames, sourceWidth, sourceHeight)
        val width = max(96.0, noteTextFieldWidthFraction(field, frames, sourceWidth) * sourceWidth).toFloat()
        val layout = painter.layout(field, width, field.fontSize.toFloat().coerceAtLeast(12f), 38f, Typeface.DEFAULT, 48f)
        SheetTextBox(field, (x * sourceWidth).toFloat(), (y * sourceHeight).toFloat(), layout)
    }
}

/**
 * The pages of the PDF, ended a little earlier where the lower edge would cut a line of a text box in two: the whole line
 * then stands on the next page. A line that would leave more than a quarter of the page empty is cut as before.
 */
internal fun slicesBetweenLines(slices: List<PdfPageSlice>, boxes: List<SheetTextBox>): List<PdfPageSlice> {
    val tall = slices.firstOrNull()?.sourceHeight ?: return slices
    val end = slices.last().run { sourceTop + sourceHeight }
    if (slices.size < 2 || boxes.isEmpty()) return slices
    val pages = ArrayList<PdfPageSlice>()
    var top = 0.0
    while (end - top > 0.01 && pages.size < PDF_EXPORT_MAX_PAGES) {
        val full = minOf(top + tall, end)
        val least = top + tall * 0.75
        fun above(y: Double) = if (y >= end) null else boxes.mapNotNull { it.lineTopAt(y) }.minOrNull()
        val first = above(full)?.takeIf { it >= least } ?: full
        // A box beside it may have a line there: further up, until no line is cut. Without such a place the first one is kept.
        var cut = first
        while (true) {
            cut = above(cut) ?: break
            if (cut < least) {
                cut = first
                break
            }
        }
        pages += PdfPageSlice(pages.size, top, cut - top)
        top = cut
    }
    return pages
}

/** The upper edge of the line of this box that [y] of the sheet goes through; null between two lines and outside the box. */
private fun SheetTextBox.lineTopAt(y: Double): Double? {
    val text = layout.text
    val first = (top + layout.padY).toDouble()
    val at = y - first
    // The last line is the painter's own empty one.
    if (at <= 0.0 || at >= text.getLineTop(text.lineCount - 1)) return null
    val line = text.getLineForVertical(at.toInt())
    val upper = text.getLineTop(line)
    // Below its letters a line has a gap, which may be cut.
    val letters = text.getLineBottom(line) - text.spacingAdd
    return if (at - upper < 0.5 || at >= letters) null else first + upper
}

/** Draws the boxes that touch the sheet between [from] and [to] on their paper; the words stay text in the PDF. */
internal fun drawSheetTextBoxes(canvas: Canvas, boxes: List<SheetTextBox>, scale: Float, from: Double, to: Double) {
    val painter = NoteTextBoxPainter()
    for (box in boxes) {
        if (box.top > to || box.top + box.layout.height < from) continue
        canvas.save()
        canvas.scale(scale, scale)
        painter.drawCard(canvas, box.layout, empty = false, box.left, box.top, 1f)
        canvas.translate(box.left + box.layout.padX, box.top + box.layout.padY)
        box.layout.text.draw(canvas)
        canvas.restore()
    }
}

/**
 * Prints the open note the way the desktop does: paper, text, handwriting,
 * a worksheet or PDF backdrop, highlights, and note links. One A4 page per
 * vertical slice of the paper.
 */
fun writeNotePdf(
    output: OutputStream,
    markdown: String,
    document: InkDocument,
    allBackdrops: List<BackdropSlice>,
    boxes: List<AnchoredBox>,
    highlights: List<AnchoredHighlight>,
    links: List<NoteLinkMark>,
    fontSizePx: Float = 16f,
    lineHeight: Float = 1.72f,
    contentWidthPx: Float = 820f,
    smoothing: Float = 0.68f,
    editorTypeface: Typeface = Typeface.create("sans-serif", Typeface.NORMAL),
    showLineNumbers: Boolean = false,
    textFields: List<NoteTextField> = emptyList(),
    accent: Int = 0xFF2A6F97.toInt(),
) {
    // A picture folded away in a collapsed section stays out of the print, as on screen.
    val folded = hiddenSectionPictureIds(document)
    val backdrops = if (folded.isEmpty()) allBackdrops else allBackdrops.filter { it.worksheetId !in folded }
    val sourceWidth = document.sourceWidth.coerceAtLeast(1.0)
    val sourceHeight = document.sourceHeight.coerceAtLeast(1.0)
    val worksheetPages = backdrops.mapNotNull { slice ->
        val bitmap = slice.bitmap ?: return@mapNotNull null
        if (slice.worksheetId.isEmpty() || bitmap.isRecycled || bitmap.width <= 0 || bitmap.height <= 0) return@mapNotNull null
        WorksheetPageSpec(slice.worksheetId, slice.page, slice.storedAspect ?: (bitmap.height.toDouble() / bitmap.width.toDouble()), slice.placement)
    }
    val placements = if (worksheetPages.isEmpty()) {
        emptyList()
    } else {
        layoutWorksheetPages(sourceWidth, pdfTextBottom(markdown, fontSizePx, lineHeight, contentWidthPx, document.originY), worksheetPages)
    }
    val contentWidth = (PDF_PAGE_WIDTH_PT - PDF_PAGE_MARGIN_PT * 2).toFloat()
    val scale = (contentWidth / sourceWidth).toFloat()
    val pageWidth = (sourceWidth * scale).toFloat()
    val frames = if (placements.isNotEmpty()) {
        emptyList()
    } else {
        pdfPageFrames(backdrops)
    }
    val sheetBoxes = layoutSheetTextBoxes(textFields, frames, sourceWidth, sourceHeight, accent)
    val virtualHeight = maxOf(
        sourceHeight,
        placements.maxOfOrNull { it.top + it.height + 36.0 } ?: 0.0,
        sheetBoxes.maxOfOrNull { (it.top + it.layout.height).toDouble() } ?: 0.0,
    )
    val slices = slicesBetweenLines(pdfPageSlices(sourceWidth, virtualHeight), sheetBoxes)
    val pageHeight = (virtualHeight * scale).toFloat()
    val paper = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; style = Paint.Style.FILL }
    val ruling = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    val text = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#252630")
        typeface = editorTypeface
    }
    val highlightPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    val linkPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#2A6F97"); style = Paint.Style.FILL }
    val pdf = PdfDocument()
    try {
        for (slice in slices) {
            val info = PdfDocument.PageInfo.Builder(
                PDF_PAGE_WIDTH_PT.toInt(),
                PDF_PAGE_HEIGHT_PT.toInt(),
                slice.index + 1,
            ).create()
            val page = pdf.startPage(info)
            val canvas = page.canvas
            canvas.drawColor(Color.WHITE)
            canvas.save()
            canvas.translate(
                PDF_PAGE_MARGIN_PT.toFloat(),
                PDF_PAGE_MARGIN_PT.toFloat() - (slice.sourceTop * scale).toFloat(),
            )
            canvas.clipRect(
                0f,
                (slice.sourceTop * scale).toFloat(),
                contentWidth,
                ((slice.sourceTop + slice.sourceHeight) * scale).toFloat(),
            )
            canvas.drawRect(0f, 0f, pageWidth, pageHeight, paper)
            // PDF pages drawn on demand for this sheet only (never the whole PDF per sheet); released after finishPage.
            val drawnCopies = ArrayList<Bitmap>()
            if (placements.isEmpty()) backdrops.forEach { backdrop ->
                val top = backdrop.topPagePx.toDouble()
                if (top > slice.sourceTop + slice.sourceHeight || top + backdrop.heightPagePx < slice.sourceTop) return@forEach
                drawBackdrop(canvas, backdrop, scale, drawnCopies)
            }
            else drawWorksheetColumn(canvas, backdrops, placements, scale)
            if (backdrops.none { it.bitmap != null || it.pdf != null }) {
                drawRuling(canvas, document.paperStyle, pageWidth, (sourceHeight * scale).toFloat(), scale, ruling)
            }
            drawMarkdown(canvas, markdown, scale, text, document.originX, document.originY, fontSizePx, lineHeight, contentWidthPx, showLineNumbers)
            highlights.forEach { anchored ->
                val rect = if (placements.isEmpty()) {
                    highlightToSheet(anchored.mark, frames, sourceWidth, sourceHeight)
                } else {
                    val frame = placements.firstOrNull { it.id == anchored.worksheetId && it.page == anchored.mark.page.coerceAtLeast(1) } ?: return@forEach
                    highlightFrameToSheet(anchored.mark, frame, sourceWidth, sourceHeight)
                }
                highlightPaint.color = parsePdfColor(anchored.mark.color)
                highlightPaint.alpha = 96
                canvas.drawRect(
                    (rect.x * sourceWidth * scale).toFloat(),
                    (rect.y * sourceHeight * scale).toFloat(),
                    ((rect.x + rect.width) * sourceWidth * scale).toFloat(),
                    ((rect.y + rect.height) * sourceHeight * scale).toFloat(),
                    highlightPaint,
                )
            }
            document.strokes.forEach { stroke -> drawStroke(canvas, stroke, sourceWidth, sourceHeight, scale, ink, smoothing) }
            boxes.forEach { anchored ->
                val (x, y) = if (placements.isEmpty()) {
                    anchored.box.x to anchored.box.y
                } else {
                    val frame = placements.firstOrNull { it.id == anchored.worksheetId && it.page == anchored.box.page.coerceAtLeast(1) } ?: return@forEach
                    boxOnFrame(anchored.box, frame, sourceWidth, sourceHeight)
                }
                val sx = (x * sourceWidth * scale).toFloat()
                val sy = (y * sourceHeight * scale).toFloat()
                val frameWidth = if (placements.isEmpty()) sourceWidth else {
                    placements.firstOrNull { it.id == anchored.worksheetId && it.page == anchored.box.page.coerceAtLeast(1) }?.width ?: sourceWidth
                }
                val boxWidth = (anchored.box.width * frameWidth * scale).toFloat().coerceAtLeast(48f * scale)
                val fontSize = (anchored.box.fontSize * scale).toFloat().coerceAtLeast(8f)
                val chars = worksheetCharsPerLine(boxWidth, fontSize, scale)
                val lines = wrapBoxLines(anchored.box.text.ifEmpty { "Text" }, chars)
                val lineHeight = fontSize * 1.35f
                val boxHeight = worksheetCardHeightPx(anchored.box.text, boxWidth, fontSize, scale)
                val top = sy
                val card = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(184, 255, 255, 255) }
                canvas.drawRect(sx, top, sx + boxWidth, sy + boxHeight, card)
                text.color = if (anchored.box.text.isEmpty()) Color.parseColor("#747887") else Color.parseColor("#202333")
                text.textSize = fontSize
                var baseline = top + 6f * scale + fontSize
                for (line in lines) {
                    canvas.drawText(line, sx + 6f * scale, baseline, text)
                    baseline += lineHeight
                }
            }
            drawSheetTextBoxes(canvas, sheetBoxes, scale, slice.sourceTop, slice.sourceTop + slice.sourceHeight)
            links.forEach { link ->
                val sheet = noteLinkToSheet(link, frames, sourceWidth, sourceHeight)
                val x = (sheet.first * sourceWidth * scale).toFloat()
                val y = (sheet.second * sourceHeight * scale).toFloat()
                val appearance = noteLinkAppearanceToken(link.style)
                if (appearance != "text") canvas.drawCircle(x, y, 6f, linkPaint)
                if (appearance != "symbol") {
                    text.color = Color.parseColor("#2A6F97")
                    text.textSize = 11f
                    canvas.drawText(link.label.ifBlank { "Notiz" }, x + if (appearance == "text") 0f else 8f, y + 4f, text)
                }
            }
            canvas.restore()
            pdf.finishPage(page)
            drawnCopies.forEach { it.recycle() }
        }
        pdf.writeTo(output)
    } finally {
        pdf.close()
    }
}

private fun pdfTextBottom(
    markdown: String,
    fontSizePx: Float,
    lineHeight: Float,
    contentWidthPx: Float,
    originY: Double,
): Double {
    val body = pdfPaperText(markdown)
    if (body.isEmpty()) return max(0.0, originY)
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG)
    paint.textSize = fontSizePx
    val layout = StaticLayout.Builder.obtain(body, 0, body.length, paint, contentWidthPx.toInt().coerceAtLeast(1))
        .setAlignment(Layout.Alignment.ALIGN_NORMAL)
        .setIncludePad(false)
        .setLineSpacing(0f, lineHeight)
        .build()
    return TEXT_PAD_Y.toDouble() + originY + layout.height.toDouble()
}

private fun drawWorksheetColumn(
    canvas: Canvas,
    backdrops: List<BackdropSlice>,
    placements: List<ch.fasrv.fanotes.desk.WorksheetPlacement>,
    scale: Float,
) {
    val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = Color.parseColor("#2E3848")
        alpha = 46
        strokeWidth = max(0.6f, scale)
    }
    val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; style = Paint.Style.FILL }
    val label = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#282A34")
        textSize = 11f
    }
    for (place in placements) {
        val slice = backdrops.firstOrNull { it.worksheetId == place.id && it.page == place.page } ?: continue
        val bitmap = slice.bitmap ?: continue
        if (bitmap.isRecycled) continue
        val dest = RectF(
            (place.left * scale).toFloat(),
            (place.top * scale).toFloat(),
            ((place.left + place.width) * scale).toFloat(),
            ((place.top + place.height) * scale).toFloat(),
        )
        canvas.drawRect(dest, fill)
        canvas.drawBitmap(bitmap, null, dest, null)
        canvas.drawRect(dest, edge)
        if (place.captionTop >= 0.0 && slice.label.isNotEmpty()) {
            canvas.drawText(slice.label, dest.left, (place.captionTop * scale).toFloat() + 12f, label)
        }
    }
}

/** Width a PDF page is drawn at for the export, as the pages were drawn before they were drawn on demand. */
private const val EXPORT_PDF_PAGE_WIDTH = 1200

private fun drawBackdrop(canvas: Canvas, slice: BackdropSlice, scale: Float, copies: MutableList<Bitmap>) {
    val bitmap: Bitmap = slice.bitmap
        ?: slice.pdf?.renderCopy(slice.page - 1, EXPORT_PDF_PAGE_WIDTH)?.also { copies += it }
        ?: return
    if (bitmap.isRecycled) return
    val dest = RectF(
        slice.leftPagePx * scale,
        slice.topPagePx * scale,
        (slice.leftPagePx + slice.widthPagePx) * scale,
        (slice.topPagePx + slice.heightPagePx) * scale,
    )
    canvas.drawBitmap(bitmap, null, dest, null)
}

private fun drawRuling(canvas: Canvas, style: String, pageWidth: Float, pageHeight: Float, scale: Float, ruling: Paint) {
    if (style == "blank") return
    ruling.strokeWidth = max(0.6f, scale * 0.7f)
    fun stepFor(millimeters: Double) = max(1.5f, (pageWidth * millimeters / 210.0).toFloat())
    when (style) {
        "dots" -> {
            val step = stepFor(7.5)
            ruling.color = Color.parseColor("#5C6B8E")
            ruling.alpha = 70
            val radius = max(0.6f, scale * 1.05f)
            var y = step
            while (y < pageHeight) {
                var x = step
                while (x < pageWidth) {
                    canvas.drawCircle(x, y, radius, ruling)
                    x += step
                }
                y += step
            }
        }
        "squares", "grid" -> {
            val step = stepFor(if (style == "squares") 5.0 else 7.5)
            ruling.color = Color.parseColor(if (style == "squares") "#5C76A8" else "#677493")
            ruling.alpha = if (style == "squares") 56 else 37
            val start = if (style == "squares") 0f else step
            var x = start
            while (x <= pageWidth) {
                canvas.drawLine(x, 0f, x, pageHeight, ruling)
                x += step
            }
            var y = start
            while (y <= pageHeight) {
                canvas.drawLine(0f, y, pageWidth, y, ruling)
                y += step
            }
        }
        "lines" -> {
            val step = stepFor(7.5)
            ruling.color = Color.parseColor("#677493")
            ruling.alpha = 37
            var y = step
            while (y < pageHeight) {
                canvas.drawLine(0f, y, pageWidth, y, ruling)
                y += step
            }
            ruling.color = Color.parseColor("#D25269")
            ruling.alpha = 40
            val margin = step * 1.65f
            canvas.drawLine(margin, 0f, margin, pageHeight, ruling)
        }
        "millimeter" -> {
            val minor = stepFor(1.0)
            val major = stepFor(5.0)
            ruling.color = Color.parseColor("#5C76A8")
            ruling.alpha = 26
            var x = minor
            while (x < pageWidth) {
                canvas.drawLine(x, 0f, x, pageHeight, ruling)
                x += minor
            }
            var y = minor
            while (y < pageHeight) {
                canvas.drawLine(0f, y, pageWidth, y, ruling)
                y += minor
            }
            ruling.alpha = 56
            x = major
            while (x < pageWidth) {
                canvas.drawLine(x, 0f, x, pageHeight, ruling)
                x += major
            }
            y = major
            while (y < pageHeight) {
                canvas.drawLine(0f, y, pageWidth, y, ruling)
                y += major
            }
        }
    }
}

private fun drawMarkdown(
    canvas: Canvas,
    markdown: String,
    scale: Float,
    paint: TextPaint,
    originX: Double,
    originY: Double,
    fontSizePx: Float,
    lineHeight: Float,
    contentWidthPx: Float,
    showLineNumbers: Boolean,
) {
    val text = pdfPaperText(markdown)
    if (text.isEmpty()) return
    paint.color = Color.parseColor("#252630")
    paint.textSize = fontSizePx * scale
    val width = (contentWidthPx * scale).toInt().coerceAtLeast(1)
    val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
        .setAlignment(Layout.Alignment.ALIGN_NORMAL)
        .setIncludePad(false)
        .setLineSpacing(0f, lineHeight)
        .setBreakStrategy(Layout.BREAK_STRATEGY_HIGH_QUALITY)
        .setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE)
        .build()
    canvas.save()
    canvas.translate((TEXT_PAD_X + originX.toFloat()) * scale, (TEXT_PAD_Y + originY.toFloat()) * scale)
    if (showLineNumbers) {
        val numbers = TextPaint(paint)
        numbers.color = Color.parseColor("#8A8D98")
        numbers.textAlign = Paint.Align.RIGHT
        numbers.textSize = fontSizePx * scale * 0.82f
        val labels = ch.fasrv.fanotes.desk.editorLineNumberLabels(text)
        val starts = ch.fasrv.fanotes.desk.lineStartOffsets(text)
        labels.forEachIndexed { index, label ->
            val offset = starts[index].coerceIn(0, text.length)
            val visual = layout.getLineForOffset(offset)
            canvas.drawText(label, -8f * scale, layout.getLineBaseline(visual).toFloat(), numbers)
        }
    }
    layout.draw(canvas)
    canvas.restore()
}

private fun drawStroke(canvas: Canvas, stroke: InkStroke, sourceWidth: Double, sourceHeight: Double, scale: Float, paint: Paint, smoothing: Float) {
    if (stroke.pointCount == 0) return
    paint.color = parsePdfColor(stroke.color)
    paint.alpha = 255
    if (drawMathFigure(canvas, paint, stroke, scale, sourceWidth, sourceHeight)) return
    if (stroke.symbolId != null) {
        drawArtSymbol(canvas, paint, stroke, scale, sourceWidth, sourceHeight)
        return
    }
    if (stroke.brush == ch.fasrv.fanotes.ink.FILL_BRUSH) {
        drawFillStroke(canvas, paint, stroke, sourceWidth, sourceHeight, scale, parsePdfColor(stroke.color))
        return
    }
    if (stroke.brush == "spray") {
        drawSpray(canvas, paint, stroke, scale, sourceWidth, sourceHeight)
        return
    }
    if (stroke.brush == "marker") {
        drawMarkerStroke(canvas, paint, stroke, scale, sourceWidth, sourceHeight, smoothing.toDouble(), parsePdfColor(stroke.color))
        return
    }
    if (stroke.brush == "calligraphy") {
        drawCalligraphyStroke(canvas, paint, stroke, scale, sourceWidth, sourceHeight, parsePdfColor(stroke.color))
        return
    }
    drawBrushPasses(canvas, paint, stroke, sourceWidth, sourceHeight, scale, smoothing.toDouble(), parsePdfColor(stroke.color))
}

private fun smoothOutline(path: Path, outline: FloatArray, scale: Float) {
    val count = outline.size / 2
    if (count < 2) return
    fun coord(index: Int, axis: Int) = outline[(index % count) * 2 + axis] * scale
    path.moveTo(coord(0, 0), coord(0, 1))
    if (count == 2) {
        path.lineTo(coord(1, 0), coord(1, 1))
        path.close()
        return
    }
    for (index in 0 until count) {
        val next = index + 1
        val midX = (coord(index, 0) + coord(next, 0)) / 2f
        val midY = (coord(index, 1) + coord(next, 1)) / 2f
        path.quadTo(coord(index, 0), coord(index, 1), midX, midY)
    }
    path.close()
}

private fun parsePdfColor(value: String): Int = try {
    Color.parseColor(value)
} catch (_: IllegalArgumentException) {
    Color.BLACK
}
