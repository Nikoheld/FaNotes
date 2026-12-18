package ch.fasrv.fanotes

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.method.LinkMovementMethod
import android.text.style.BackgroundColorSpan
import android.text.style.LeadingMarginSpan
import android.text.style.RelativeSizeSpan
import android.text.style.ReplacementSpan
import android.text.style.StrikethroughSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.text.style.URLSpan
import android.view.View
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView
import ch.fasrv.fanotes.desk.AI_FORMULA_BASE
import ch.fasrv.fanotes.desk.AiAnswerPart
import ch.fasrv.fanotes.desk.NoteTextBlock
import ch.fasrv.fanotes.desk.NoteTextInline
import ch.fasrv.fanotes.desk.NoteTextInlineStyle
import ch.fasrv.fanotes.desk.aiAnswerParts
import ch.fasrv.fanotes.desk.aiAnswerSpoken
import ch.fasrv.fanotes.desk.layoutDisplayMath
import kotlin.math.ceil

/** An AI answer with its Markdown and formulas laid out: the note's own text parser and formula painter, in any colour. */
internal class AiAnswerView(context: Context) : LinearLayout(context) {
    private var shown: Pair<String, Int>? = null
    private val unit = resources.displayMetrics.density
    private val size = 15f * resources.displayMetrics.scaledDensity

    init { orientation = VERTICAL }

    fun show(markdown: String, color: Int) {
        if (shown == markdown to color) return
        shown = markdown to color
        removeAllViews()
        for (part in aiAnswerParts(markdown)) when (part) {
            is AiAnswerPart.Formula -> addView(
                HorizontalScrollView(context).apply { isHorizontalScrollBarEnabled = false; isFillViewport = true; addView(FormulaView(context, part.source, color, size * 1.1f)) },
                LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = (4 * unit).toInt(); bottomMargin = (8 * unit).toInt() },
            )
            is AiAnswerPart.Text -> ch.fasrv.fanotes.desk.parseNoteTextMarkdown(part.markdown).forEach { block -> addView(textView(render(block, part.formulas, color), part.formulas, color)) }
        }
    }

    private fun textView(content: CharSequence, formulas: List<String>, color: Int) = TextView(context).apply {
        setTextColor(color)
        setLinkTextColor(color)
        setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, this@AiAnswerView.size)
        setLineSpacing(0f, 1.25f)
        setTextIsSelectable(true)
        text = content
        // A formula inside a sentence stands as one character with a drawing over it: read its source aloud instead.
        aiAnswerSpoken(content, formulas)?.let { contentDescription = it }
        if ((content as? Spanned)?.getSpans(0, content.length, URLSpan::class.java)?.isNotEmpty() == true) movementMethod = LinkMovementMethod.getInstance()
        setPadding(0, 0, 0, (6 * unit).toInt())
    }

    private fun render(block: NoteTextBlock, formulas: List<String>, color: Int): CharSequence = when (block) {
        is NoteTextBlock.Heading -> spanned(block.inline, formulas, color).apply {
            setSpan(StyleSpan(Typeface.BOLD), 0, length, Spanned.SPAN_INCLUSIVE_INCLUSIVE)
            setSpan(RelativeSizeSpan(if (block.level <= 2) 1.2f else 1.08f), 0, length, Spanned.SPAN_INCLUSIVE_INCLUSIVE)
        }
        is NoteTextBlock.Paragraph -> spanned(block.inline, formulas, color)
        is NoteTextBlock.Item -> SpannableStringBuilder(itemMark(block)).append(spanned(block.inline, formulas, color)).apply {
            val first = (18 * unit * block.depth).toInt()
            setSpan(LeadingMarginSpan.Standard(first, first + (20 * unit).toInt()), 0, length, Spanned.SPAN_INCLUSIVE_INCLUSIVE)
        }
        is NoteTextBlock.Code -> SpannableStringBuilder(block.text).apply { setSpan(TypefaceSpan("monospace"), 0, length, Spanned.SPAN_INCLUSIVE_INCLUSIVE) }
        is NoteTextBlock.Rule -> "⸻"
        is NoteTextBlock.Table -> SpannableStringBuilder().apply {
            (listOf(block.header) + block.rows).forEachIndexed { row, cells ->
                if (row > 0) append("\n")
                val from = length
                cells.forEachIndexed { index, cell -> if (index > 0) append("  |  "); append(spanned(cell, formulas, color)) }
                if (row == 0) setSpan(StyleSpan(Typeface.BOLD), from, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        }
    }

    /** "• ", "3. " or a task's box in front of a list line. */
    private fun itemMark(item: NoteTextBlock.Item): String = when {
        item.task != null -> if (item.task == true) "☑ " else "☐ "
        item.number != null -> "${item.number}. "
        else -> "• "
    }

    private fun spanned(inline: NoteTextInline, formulas: List<String>, color: Int): SpannableStringBuilder {
        val text = SpannableStringBuilder(inline.text)
        for (span in inline.spans) {
            val start = span.start.coerceIn(0, text.length)
            val end = span.end.coerceIn(start, text.length)
            if (start == end) continue
            val styles: List<Any> = when (span.style) {
                NoteTextInlineStyle.BOLD -> listOf(StyleSpan(Typeface.BOLD))
                NoteTextInlineStyle.ITALIC -> listOf(StyleSpan(Typeface.ITALIC))
                NoteTextInlineStyle.STRIKE -> listOf(StrikethroughSpan())
                NoteTextInlineStyle.CODE -> listOf(TypefaceSpan("monospace"), BackgroundColorSpan(Color.argb(28, Color.red(color), Color.green(color), Color.blue(color))))
                NoteTextInlineStyle.LINK -> span.href?.takeIf { it.startsWith("https://") || it.startsWith("http://") }?.let { listOf(URLSpan(it)) } ?: emptyList()
            }
            styles.forEach { text.setSpan(it, start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }
        }
        for (index in text.indices) {
            val formula = formulas.getOrNull(text[index] - AI_FORMULA_BASE) ?: continue
            text.setSpan(InlineFormula(formula, color, size), index, index + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        return text
    }

    private class InlineFormula(source: String, private val color: Int, private val size: Float) : ReplacementSpan() {
        private val node = layoutDisplayMath(source)
        override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
            val extent = measureMath(paint, node, size)
            if (fm != null) {
                fm.ascent = minOf(fm.ascent, -ceil(extent.ascent).toInt())
                fm.descent = maxOf(fm.descent, ceil(extent.descent).toInt())
                fm.top = fm.ascent
                fm.bottom = fm.descent
            }
            return ceil(extent.width + size * 0.2f).toInt()
        }
        override fun draw(canvas: Canvas, text: CharSequence, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, paint: Paint) {
            val before = paint.color
            paint.color = color
            drawMath(canvas, paint, node, x + size * 0.1f, y.toFloat(), size)
            paint.color = before
        }
    }

    private class FormulaView(context: Context, source: String, color: Int, private val size: Float) : View(context) {
        private val node = layoutDisplayMath(source)
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color }
        private val extent = measureMath(paint, node, size)
        init { contentDescription = source }
        override fun onMeasure(widthSpec: Int, heightSpec: Int) {
            val wanted = ceil(extent.width + size).toInt()
            setMeasuredDimension(maxOf(wanted, MeasureSpec.getSize(widthSpec)), ceil(extent.height + size * 0.8f).toInt())
        }
        override fun onDraw(canvas: Canvas) = drawMath(canvas, paint, node, (width - extent.width) / 2f, size * 0.4f + extent.ascent, size)
    }
}
