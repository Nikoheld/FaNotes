package ch.fasrv.fanotes.companion

import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils
import kotlin.math.max
import kotlin.math.min

/**
 * A merge being picked: the [picks], the band that would stay ([keeperId], core's `planSectionMerge`) and the bands
 * that would go ([removeIds], picked or not). The painter only draws it.
 */
class SectionMergeShow(val picks: List<String>, val keeperId: String?, val removeIds: Set<String>)


/**
 * Draws handwriting sections (desktop `lw-ink-section*`, DrawingBoard.tsx): header bands, typed titles and the
 * collapsed look in sheet space, and the touch chrome (arrow, grip, menu, edges, height bar, merge checks) in screen
 * space in dp, shrunk with a header that is short on screen (see [SectionChrome.unit]). The editor and the read view share it; the reader draws no chrome but a static chevron.
 * Not thread-safe: one drawing thread per instance (the read view makes one per painter).
 */
class SectionPainter(var accent: Int = TextBoxPainter.ACCENT) {
    companion object {
        /** A pill whose text would be smaller than this on screen is left out. */
        const val PILL_TEXT_MIN_DP = 7f
    }

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val text = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { typeface = Typeface.DEFAULT_BOLD }
    private val rect = RectF()
    private val path = Path()
    private val matrix = Matrix()
    private val dash = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private var collapsedDash: DashPathEffect? = null
    private var collapsedDashHair = -1f
    private var guideDash: DashPathEffect? = null
    private var guideDashDensity = -1f
    private var shaderAccent = 0
    // Strings and the pill text are looked up once per language, not once per frame.
    private val labels = HashMap<Int, String>()
    private val pills = HashMap<Int, String>()
    private var labelTag = ""
    private var labelLocale: java.util.Locale? = null

    private fun checkLanguage() {
        val tag = AppLanguage.currentTag
        val locale = java.util.Locale.getDefault()
        if (tag != labelTag || locale != labelLocale) { labels.clear(); pills.clear(); labelTag = tag; labelLocale = locale }
    }

    /** The string [id], cached for the current language. */
    fun label(id: Int): String = labels.getOrPut(id) { t(id) }
    private var shaders: Array<LinearGradient> = emptyArray()

    private fun alpha(color: Int, a: Float): Int = (color and 0x00FFFFFF) or ((a.coerceIn(0f, 1f) * 255).toInt() shl 24)

    /** Unit-width gradients (top-level, subsection, collapsed); the desktop's three header backgrounds. */
    private fun shader(kind: Int): LinearGradient {
        if (shaders.isEmpty() || shaderAccent != accent) {
            shaderAccent = accent
            fun make(a: Float, b: Float, c: Float, mid: Float) =
                LinearGradient(0f, 0f, 1f, 0f, intArrayOf(alpha(accent, a), alpha(accent, b), alpha(accent, c)), floatArrayOf(0f, mid, 1f), Shader.TileMode.CLAMP)
            shaders = arrayOf(make(.11f, .045f, .02f, .55f), make(.18f, .07f, .03f, .72f), make(.16f, .06f, .03f, .55f))
        }
        return shaders[kind]
    }

    /**
     * Band fills and borders, in sheet space ([canvas] scaled by [scale]). Drawn before the ink so the handwriting lies
     * over them. [merge] is the merge being picked (null: not merging).
     */
    fun drawBands(canvas: Canvas, bands: List<SectionBand>, sheetWidth: Double, scale: Float, top: Float, bottom: Float, merge: SectionMergeShow? = null) {
        if (bands.isEmpty()) return
        val hair = 1f / scale.coerceAtLeast(1e-6f)
        for (band in bands) {
            if (band.bodyTop < top || band.top > bottom) continue
            val l = (band.left * sheetWidth).toFloat()
            val r = (band.right * sheetWidth).toFloat()
            val t = band.top.toFloat()
            val b = band.bodyTop.toFloat()
            val kind = if (band.collapsed) 2 else if (band.isSubsection) 1 else 0
            matrix.setScale(r - l, 1f)
            matrix.postTranslate(l, 0f)
            val gradient = shader(kind)
            gradient.setLocalMatrix(matrix)
            fill.shader = gradient
            canvas.drawRect(l, t, r, b, fill)
            fill.shader = null
            line.strokeWidth = hair * 1.2f
            line.color = alpha(accent, .3f)
            canvas.drawLine(l, t, r, t, line)
            if (band.collapsed) {
                dash.strokeWidth = hair * 2f
                dash.color = alpha(accent, .45f)
                if (collapsedDash == null || collapsedDashHair != hair) { collapsedDash = DashPathEffect(floatArrayOf(hair * 7f, hair * 5f), 0f); collapsedDashHair = hair }
                dash.pathEffect = collapsedDash
                canvas.drawLine(l, b, r, b, dash)
                dash.pathEffect = null
            } else {
                canvas.drawLine(l, b, r, b, line)
            }
            if (band.isSubsection) {
                line.strokeWidth = 3f
                line.color = alpha(accent, .55f)
                canvas.drawLine(l + 1.5f, t, l + 1.5f, b, line)
            }
            if (merge != null && band.id in merge.removeIds && band.id !in merge.picks) {
                // Dropped by the merge though not picked: tinted.
                fill.color = alpha(accent, .12f)
                canvas.drawRect(l, t, r, b, fill)
            }
            if (merge != null && band.id in merge.picks) {
                line.strokeWidth = 2f
                line.color = alpha(accent, if (band.id == merge.keeperId) .95f else .5f)
                rect.set(l + 1f, t + 1f, r - 1f, b - 1f)
                canvas.drawRect(rect, line)
            }
        }
    }

    /** Where a title may be drawn and whether to write the "Titel" hint, for [drawTitle]. */
    private fun ellipsized(value: String, available: Float): String {
        if (available <= 0f) return ""
        if (text.measureText(value) <= available) return value
        return TextUtils.ellipsize(value, text, available, TextUtils.TruncateAt.END).toString()
    }

    /**
     * The typed title of [band] (or, with no title and no handwritten one, the hint [placeholder]) between [left] and
     * [right] in sheet space, centred on the header. Sizes follow the desktop: 22 for a section, 18 for a subsection.
     */
    fun drawTitle(canvas: Canvas, band: SectionBand, left: Float, right: Float, placeholder: String?) {
        val shown = band.title.ifEmpty { if (!band.headerInk) placeholder.orEmpty() else "" }
        if (shown.isEmpty()) return
        text.textSize = if (band.isSubsection) 18f else 22f
        text.color = if (band.title.isEmpty()) alpha(accent, .45f) else 0xFF252630.toInt()
        val fitted = ellipsized(shown, right - left)
        if (fitted.isEmpty()) return
        val cy = ((band.top + band.bodyTop) / 2.0).toFloat()
        canvas.drawText(fitted, left, cy - (text.ascent() + text.descent()) / 2f, text)
    }

    /** The "Eingeklappt" pill with the hidden stroke count, right edge at [right], centred on [cy]; [unit] scales it. Returns its left edge. */
    fun drawPill(canvas: Canvas, label: String, right: Float, cy: Float, unit: Float): Float {
        text.textSize = 12f * unit
        text.color = accent
        val w = text.measureText(label) + 18f * unit
        val h = 22f * unit
        rect.set(right - w, cy - h / 2f, right, cy + h / 2f)
        fill.color = alpha(accent, .14f)
        canvas.drawRoundRect(rect, h / 2f, h / 2f, fill)
        canvas.drawText(label, rect.left + 9f * unit, cy - (text.ascent() + text.descent()) / 2f, text)
        return rect.left
    }

    /** The shortest pill text: the folded stroke count alone, or "" when nothing is folded away. */
    private fun shortPill(band: SectionBand): String = if (band.hiddenStrokes > 0) band.hiddenStrokes.toString() else ""

    /** The pill text of [band]: "Eingeklappt" and, when ink is folded away, "N Striche". */
    fun pillLabel(band: SectionBand): String {
        checkLanguage()
        return pills.getOrPut(band.hiddenStrokes) {
            if (band.hiddenStrokes > 0) t(R.string.section_collapsed) + " · " + tp(R.plurals.section_strokes, band.hiddenStrokes, band.hiddenStrokes) else t(R.string.section_collapsed)
        }
    }

    private fun pillWidth(label: String, unit: Float): Float {
        text.textSize = 12f * unit
        return text.measureText(label) + 18f * unit
    }

    // ---- editor: titles in sheet space, chrome in screen space ----------------------------------------------------

    /**
     * The collapsed pill that fits [geo]'s title room: the full text, else the count alone, else none (""). Its text is
     * at least [PILL_TEXT_MIN_DP] tall; a header too short for that shows no pill.
     */
    fun fittedPill(geo: SectionChrome, view: SectionView): String {
        val band = geo.band
        val box = geo.title ?: return ""
        if (!band.collapsed) return ""
        val unit = view.density * geo.unit
        if (12f * unit < PILL_TEXT_MIN_DP * view.density) return ""
        // The pill may take at most two thirds of the room, so a title keeps some.
        val room = box.width * 2f / 3f
        val full = pillLabel(band)
        if (pillWidth(full, unit) <= room) return full
        val short = shortPill(band)
        return if (short.isNotEmpty() && pillWidth(short, unit) <= room) short else ""
    }

    /** Titles of the visible bands in sheet space; [canvas] is scaled by the view's scale. */
    fun drawTitles(canvas: Canvas, geos: List<SectionChrome>, view: SectionView) {
        checkLanguage()
        for (geo in geos) {
            val box = geo.title ?: continue
            val band = geo.band
            var right = box.right
            val pill = fittedPill(geo, view)
            if (pill.isNotEmpty()) right = min(right, box.right - pillWidth(pill, view.density * geo.unit) - SectionDp.TITLE_GAP * view.density * geo.unit)
            val placeholder = label(R.string.section_title_hint)
            drawTitle(canvas, band, view.sheetX(box.left).toFloat(), view.sheetX(right).toFloat(), placeholder)
        }
    }

    /** The chrome of the visible bands in screen space (canvas unscaled). */
    fun drawChrome(canvas: Canvas, geos: List<SectionChrome>, view: SectionView, merge: SectionMergeShow?) {
        checkLanguage()
        for (geo in geos) {
            val band = geo.band
            // Every size follows the header: d * unit (unit 1 for a header that is tall enough on screen).
            val d = view.density * geo.unit
            val pill = fittedPill(geo, view)
            if (pill.isNotEmpty()) drawPill(canvas, pill, geo.title!!.right, geo.header.centerY, d)
            geo.leftEdge?.let { drawEdge(canvas, it.centerX + 3.5f * d, geo.header.centerY, d) }
            geo.rightEdge?.let { drawEdge(canvas, it.centerX - 3.5f * d, geo.header.centerY, d) }
            geo.heightBar?.let { bar ->
                rect.set(bar.centerX - SectionDp.HEIGHT_PILL_W * d / 2f, bar.centerY - 6f * d - SectionDp.HEIGHT_PILL_H * d / 2f,
                    bar.centerX + SectionDp.HEIGHT_PILL_W * d / 2f, bar.centerY - 6f * d + SectionDp.HEIGHT_PILL_H * d / 2f)
                fill.color = alpha(accent, .7f)
                canvas.drawRoundRect(rect, 2f * d, 2f * d, fill)
            }
            drawArrow(canvas, geo.arrow, !band.collapsed, d)
            geo.grip?.let { drawGrip(canvas, it, d) }
            geo.menu?.let { drawMenu(canvas, it, d) }
            geo.pick?.let { drawCheck(canvas, it, merge?.picks?.contains(band.id) == true, band.id == merge?.keeperId, d) }
        }
    }

    private fun drawEdge(canvas: Canvas, cx: Float, cy: Float, d: Float) {
        rect.set(cx - SectionDp.EDGE_PILL_W * d / 2f, cy - SectionDp.EDGE_PILL_H * d / 2f, cx + SectionDp.EDGE_PILL_W * d / 2f, cy + SectionDp.EDGE_PILL_H * d / 2f)
        fill.color = alpha(accent, .7f)
        canvas.drawRoundRect(rect, 1.5f * d, 1.5f * d, fill)
    }

    private fun plate(canvas: Canvas, box: SectionBox, radius: Float, d: Float, border: Boolean) {
        rect.set(box.left, box.top, box.right, box.bottom)
        fill.color = alpha(0xFFFFFFFF.toInt(), .94f)
        canvas.drawRoundRect(rect, radius * d, radius * d, fill)
        if (border) {
            line.strokeWidth = 1f * d
            line.color = alpha(accent, .36f)
            canvas.drawRoundRect(rect, radius * d, radius * d, line)
        }
    }

    private fun drawArrow(canvas: Canvas, box: SectionBox, expanded: Boolean, d: Float) {
        plate(canvas, box, 8f, d, border = true)
        val s = 5f * d
        path.reset()
        if (expanded) {
            path.moveTo(box.centerX - s, box.centerY - s / 2f); path.lineTo(box.centerX, box.centerY + s / 2f); path.lineTo(box.centerX + s, box.centerY - s / 2f)
        } else {
            path.moveTo(box.centerX - s / 2f, box.centerY - s); path.lineTo(box.centerX + s / 2f, box.centerY); path.lineTo(box.centerX - s / 2f, box.centerY + s)
        }
        line.strokeWidth = 2f * d
        line.strokeCap = Paint.Cap.ROUND
        line.strokeJoin = Paint.Join.ROUND
        line.color = accent
        canvas.drawPath(path, line)
        line.strokeCap = Paint.Cap.BUTT
    }

    private fun drawGrip(canvas: Canvas, box: SectionBox, d: Float) {
        plate(canvas, box, 6f, d, border = false)
        fill.color = alpha(accent, .72f)
        for (col in -1..0) for (row in -1..1) {
            canvas.drawCircle(box.centerX + (col + .5f) * 6f * d, box.centerY + row * 6f * d, 1.5f * d, fill)
        }
    }

    private fun drawMenu(canvas: Canvas, box: SectionBox, d: Float) {
        fill.color = alpha(accent, .7f)
        for (i in -1..1) canvas.drawCircle(box.centerX + i * 6f * d, box.centerY, 1.7f * d, fill)
    }

    private fun drawCheck(canvas: Canvas, box: SectionBox, picked: Boolean, keeper: Boolean, d: Float) {
        val radius = 10f * d
        if (picked) {
            fill.color = accent
            canvas.drawCircle(box.centerX, box.centerY, radius, fill)
            path.reset()
            path.moveTo(box.centerX - 4f * d, box.centerY); path.lineTo(box.centerX - 1f * d, box.centerY + 3f * d); path.lineTo(box.centerX + 4.5f * d, box.centerY - 3.5f * d)
            line.strokeWidth = 2f * d
            line.strokeCap = Paint.Cap.ROUND
            line.strokeJoin = Paint.Join.ROUND
            line.color = 0xFFFFFFFF.toInt()
            canvas.drawPath(path, line)
            line.strokeCap = Paint.Cap.BUTT
        } else {
            fill.color = alpha(0xFFFFFFFF.toInt(), .96f)
            canvas.drawCircle(box.centerX, box.centerY, radius, fill)
            line.strokeWidth = 1.5f * d
            line.color = alpha(accent, .55f)
            canvas.drawCircle(box.centerX, box.centerY, radius, line)
        }
        if (keeper) {
            line.strokeWidth = 2f * d
            line.color = alpha(accent, .95f)
            canvas.drawCircle(box.centerX, box.centerY, radius + 3f * d, line)
        }
    }

    /** A dashed guide at screen [y] with a label chip (placing, height and reorder drags). */
    fun drawGuide(canvas: Canvas, y: Float, label: String, viewWidth: Float, d: Float) {
        dash.strokeWidth = 2f * d
        dash.color = accent
        if (guideDash == null || guideDashDensity != d) { guideDash = DashPathEffect(floatArrayOf(8f * d, 5f * d), 0f); guideDashDensity = d }
        dash.pathEffect = guideDash
        canvas.drawLine(0f, y, viewWidth, y, dash)
        dash.pathEffect = null
        text.textSize = 12f * d
        text.color = 0xFFFFFFFF.toInt()
        val w = text.measureText(label) + 14f * d
        val h = 22f * d
        rect.set(14f * d, y + 4f * d, 14f * d + w, y + 4f * d + h)
        fill.color = accent
        canvas.drawRoundRect(rect, 6f * d, 6f * d, fill)
        canvas.drawText(label, rect.left + 7f * d, rect.centerY() - (text.ascent() + text.descent()) / 2f, text)
    }

    // ---- reader: no chrome, a static chevron ------------------------------------------------------------------------

    /**
     * Bands, titles, the collapsed pill and a static chevron into the bitmap region drawn by the read view. [canvas]
     * is scaled by [scale] and translated so sheet px are drawn directly. [over] false draws the fills (under the
     * ink); true draws titles, pill and chevron (over it).
     */
    fun drawReader(canvas: Canvas, bands: List<SectionBand>, sheetWidth: Double, scale: Float, top: Float, bottom: Float, over: Boolean) {
        checkLanguage()
        if (!over) { drawBands(canvas, bands, sheetWidth, scale, top, bottom); return }
        for (band in bands) {
            if (band.bodyTop < top || band.top > bottom) continue
            val l = (band.left * sheetWidth).toFloat()
            val r = (band.right * sheetWidth).toFloat()
            val cy = ((band.top + band.bodyTop) / 2.0).toFloat()
            var right = r - 14f
            if (band.collapsed) {
                // The pill only where it fits right of the chevron, as in the editor: full, else the count, else none.
                val room = (right - (l + 40f)) * 2f / 3f
                val label = pillLabel(band).takeIf { pillWidth(it, 1.25f) <= room }
                    ?: shortPill(band).takeIf { it.isNotEmpty() && pillWidth(it, 1.25f) <= room }
                if (label != null) right = drawPill(canvas, label, right, cy, 1.25f) - 10f
            }
            val s = 6f
            path.reset()
            if (band.collapsed) { path.moveTo(l + 14f - s / 2f, cy - s); path.lineTo(l + 14f + s / 2f, cy); path.lineTo(l + 14f - s / 2f, cy + s) }
            else { path.moveTo(l + 14f - s, cy - s / 2f); path.lineTo(l + 14f, cy + s / 2f); path.lineTo(l + 14f + s, cy - s / 2f) }
            line.strokeWidth = 2.4f
            line.strokeCap = Paint.Cap.ROUND
            line.strokeJoin = Paint.Join.ROUND
            line.color = accent
            canvas.drawPath(path, line)
            line.strokeCap = Paint.Cap.BUTT
            drawTitle(canvas, band, l + 40f, max(l + 40f, right), null)
        }
    }
}
