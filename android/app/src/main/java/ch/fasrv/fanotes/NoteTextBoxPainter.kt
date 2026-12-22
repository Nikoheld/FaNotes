package ch.fasrv.fanotes

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.ForegroundColorSpan
import android.text.style.UnderlineSpan
import ch.fasrv.fanotes.desk.FollowedLink
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.followedLinkAt
import ch.fasrv.fanotes.desk.openableNoteTextLink
import kotlin.math.ceil
import kotlin.math.max

/** Where a box was tapped: in fractions of its text size from its top left corner, and the drawn table cell there. */
internal data class NoteTextTap(val id: String, val x: Float, val y: Float, val cell: NoteTextBoxPainter.Cell?)

/**
 * Draws a note text box at rest with the live preview of the note editor, without a caret: headings, lists, tables,
 * formulas, foldable blocks and links look as in a note, and nothing moves when the box opens, because its editor
 * ([SplitEditorView]) lays out the same text with the same spans. Layouts are cached per box until its text, width,
 * size or style changes.
 */
internal class NoteTextBoxPainter {
    /** A drawn table cell: which table of the box, its row (0 is the header) and column. */
    data class Cell(val table: Int, val row: Int, val column: Int)

    /** Box-local hit areas: a task's 1-based source line, an openable link, or the header of a foldable block. */
    data class Hit(val rect: RectF, val taskLine: Int = 0, val link: FollowedLink? = null, val foldAt: Int = -1)

    class BoxLayout(
        val width: Float,
        val height: Float,
        internal val text: StaticLayout,
        internal val padX: Float,
        internal val padY: Float,
        val hits: List<Hit>,
    ) {
        /** The table cell under a box-local point; known once the box has been drawn. */
        fun cellAt(x: Float, y: Float): Cell? {
            val shown = text.text as? Spanned ?: return null
            val tables = shown.getSpans(0, shown.length, TableBlockSpan::class.java).sortedBy { shown.getSpanStart(it) }
            tables.forEachIndexed { index, table ->
                table.geometry?.cellAt(x - padX, y - padY)?.let { (row, column) -> return Cell(index, row, column) }
            }
            return null
        }
    }

    private data class Key(val text: String, val width: Float, val font: Float, val color: String?, val bold: Boolean, val minHeight: Float, val face: Typeface, val accent: Int)

    private val cache = HashMap<String, Pair<Key, BoxLayout>>()
    private val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { isLinearText = true; isSubpixelText = true }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val dashed = DashPathEffect(floatArrayOf(6f, 4f), 0f)

    /** The app's accent, for bullets, links and task boxes. */
    var accent: Int = 0xFF2A6F97.toInt()

    fun clear() = cache.clear()

    /** Drops cached layouts of boxes that are gone. */
    fun retain(ids: Set<String>) {
        cache.keys.retainAll(ids)
    }

    /** [touchPx] is the smallest hit area of a task box (48 dp on the caller's screen). */
    fun layout(field: NoteTextField, widthPx: Float, fontPx: Float, minHeightPx: Float, typeface: Typeface, touchPx: Float): BoxLayout {
        // Compared field by field: this runs every frame for every box, also while the pen writes.
        cache[field.id]?.let { (stamp, layout) ->
            if (stamp.text === field.text || stamp.text == field.text) {
                if (stamp.width == widthPx && stamp.font == fontPx && stamp.color == field.color && stamp.bold == field.bold &&
                    stamp.minHeight == minHeightPx && stamp.face == typeface && stamp.accent == accent
                ) {
                    return layout
                }
            }
        }
        val key = Key(field.text, widthPx, fontPx, field.color, field.bold, minHeightPx, typeface, accent)
        val built = build(field, widthPx, fontPx, minHeightPx, typeface, touchPx)
        cache[field.id] = key to built
        return built
    }

    private fun ink(field: NoteTextField): Int = field.color?.let { runCatching { Color.parseColor(it) }.getOrNull() } ?: INK

    private fun build(field: NoteTextField, widthPx: Float, fontPx: Float, minHeightPx: Float, typeface: Typeface, touchPx: Float): BoxLayout {
        val padX = padXPx(fontPx).toFloat()
        val padY = padYPx(fontPx).toFloat()
        val inner = (widthPx.toInt() - padX * 2).coerceAtLeast(fontPx * 2).toInt()
        paint.color = ink(field)
        paint.textSize = fontPx
        paint.typeface = if (field.bold) Typeface.create(typeface, Typeface.BOLD) else typeface
        val source = field.text
        // The preview shows the source of the line the caret is in; a line of its own below the text keeps it away.
        val shown = SpannableStringBuilder(source).append('\n')
        applyLivePreview(shown, shown.length, shown.length, accent, fontPx, focused = false, lineSpacing = 1f)
        markBareLinks(shown, source)
        val layout = StaticLayout.Builder.obtain(shown, 0, shown.length, TextPaint(paint), inner)
            .setLineSpacing(lineGapPx(paint, fontPx), 1f)
            .setIncludePad(false)
            .setUseLineSpacingFromFallbacks(true) // as a text field does
            .build()
        val textHeight = layout.getLineTop(layout.lineCount - 1)
        val height = max(minHeightPx, ceil(textHeight + padY * 2))
        return BoxLayout(widthPx, height, layout, padX, padY, hits(shown, source, layout, padX, padY, touchPx, inner))
    }

    /** A web address typed without Markdown around it opens too, as on the desktop. */
    private fun markBareLinks(shown: SpannableStringBuilder, source: String) {
        for (match in BARE_LINK.findAll(source)) {
            val end = match.range.last + 1
            if (shown.getSpans(match.range.first, end, LivePreviewSpan::class.java).isNotEmpty()) continue
            shown.setSpan(BareLinkSpan(match.value), match.range.first, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            shown.setSpan(ForegroundColorSpan(LINK), match.range.first, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            shown.setSpan(UnderlineSpan(), match.range.first, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
    }

    private class BareLinkSpan(val address: String)

    private fun hits(shown: Spanned, source: String, layout: StaticLayout, padX: Float, padY: Float, touchPx: Float, inner: Int): List<Hit> {
        val hits = ArrayList<Hit>()
        fun area(start: Int, end: Int): RectF {
            val path = Path()
            layout.getSelectionPath(start, end, path)
            return RectF().also { path.computeBounds(it, true); it.offset(padX, padY) }
        }
        for (task in shown.getSpans(0, shown.length, TaskSpan::class.java)) {
            val start = shown.getSpanStart(task)
            val drawn = area(start, shown.getSpanEnd(task))
            // A finger needs more than the drawn box.
            val growX = ((touchPx - drawn.width()) / 2f).coerceAtLeast(0f)
            val growY = ((touchPx - drawn.height()) / 2f).coerceAtLeast(0f)
            hits += Hit(
                RectF(drawn.left - growX, drawn.top - growY, drawn.right + growX, drawn.bottom + growY),
                taskLine = source.substring(0, start.coerceAtMost(source.length)).count { it == '\n' } + 1,
            )
        }
        for (link in shown.getSpans(0, shown.length, LinkSpan::class.java)) {
            val start = shown.getSpanStart(link)
            val end = shown.getSpanEnd(link)
            val target = (start until end).firstNotNullOfOrNull { followedLinkAt(source, it) } ?: continue
            hits += Hit(area(start, end), link = target)
        }
        for (link in shown.getSpans(0, shown.length, BareLinkSpan::class.java)) {
            val address = if (link.address.startsWith("www.", ignoreCase = true)) "http://${link.address}" else link.address
            val target = openableNoteTextLink(address) ?: continue
            hits += Hit(area(shown.getSpanStart(link), shown.getSpanEnd(link)), link = FollowedLink(target, true))
        }
        for (block in shown.getSpans(0, shown.length, DetailsSummarySpan::class.java)) {
            val start = shown.getSpanStart(block)
            val top = layout.getLineTop(layout.getLineForOffset(start)) + padY
            hits += Hit(RectF(padX, top, padX + inner, top + layout.paint.textSize * 2.6f), foldAt = start)
        }
        // The nearest of two areas that touch wins: small task boxes stand close together.
        return hits
    }

    /** What a tap at a box-local point does, or null when it opens the box. */
    fun hitAt(layout: BoxLayout, x: Float, y: Float): Hit? =
        layout.hits.filter { it.rect.contains(x, y) }.minByOrNull { kotlin.math.abs(it.rect.centerY() - y) }

    fun draw(canvas: Canvas, layout: BoxLayout, field: NoteTextField, left: Float, top: Float, density: Float, placeholder: String, fontPx: Float) {
        val empty = field.text.isEmpty()
        drawCard(canvas, layout, empty, left, top, density)
        if (empty) {
            paint.color = PLACEHOLDER
            paint.textSize = fontPx
            paint.typeface = Typeface.DEFAULT
            canvas.drawText(placeholder, left + layout.padX, top + layout.padY + fontPx, paint)
            return
        }
        canvas.save()
        canvas.translate(left + layout.padX, top + layout.padY)
        layout.text.draw(canvas)
        canvas.restore()
    }

    /** The paper of a box and its fine edge, on screen and in the PDF: what lies under the box does not run into its words. */
    fun drawCard(canvas: Canvas, layout: BoxLayout, empty: Boolean, left: Float, top: Float, density: Float) {
        val radius = 6f * density
        fill.color = Color.argb(if (empty) 150 else 224, 255, 255, 255)
        canvas.drawRoundRect(left, top, left + layout.width, top + layout.height, radius, radius, fill)
        edge.strokeWidth = max(1f, density)
        edge.color = Color.argb(if (empty) 140 else 64, 32, 34, 43)
        edge.pathEffect = if (empty) dashed else null
        canvas.drawRoundRect(left, top, left + layout.width, top + layout.height, radius, radius, edge)
        edge.pathEffect = null
    }

    companion object {
        const val INK = 0xFF20222B.toInt()
        const val PLACEHOLDER = 0xFF747887.toInt()
        const val LINK = 0xFF2563C9.toInt()
        const val LINE = 1.35f
        private val BARE_LINK = Regex("""(?<![\w@/.(<\[])(?:https?://|www\.)[^\s<>()\[\]]*[^\s<>()\[\].,;:!?'"*_~]""", RegexOption.IGNORE_CASE)

        /**
         * Insets and line gap of a box; its editor uses the same, so the words stay where they are when it opens. A text
         * field leaves out the gap below its last line, so its bottom inset is larger by [lineGapPx].
         */
        fun padXPx(fontPx: Float): Int = (0.4f * fontPx).toInt()
        fun padYPx(fontPx: Float): Int = (0.22f * fontPx).toInt()
        fun lineGapPx(paint: Paint, fontPx: Float): Float {
            val metrics = paint.fontMetrics
            return (LINE * fontPx - (metrics.descent - metrics.ascent)).coerceAtLeast(0f)
        }
    }
}
