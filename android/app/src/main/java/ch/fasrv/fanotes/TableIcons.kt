package ch.fasrv.fanotes

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import androidx.core.graphics.PathParser

/**
 * The Lucide glyphs of the desktop table toolbar (between-horizontal/vertical-start/end, align-*, trash-2, file-code-2),
 * as 24-unit path data with rectangles already converted. Kept apart from the pen icon set.
 */
internal object TableIcons {
    private val data: Map<String, List<String>> = mapOf(
        "row-above" to listOf("M9 3h11a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z", "m2 9 3 3-3 3", "M9 14h11a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z"),
        "row-below" to listOf("M4 3h11a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z", "m22 15-3-3 3-3", "M4 14h11a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z"),
        "col-left" to listOf("M4 8h5a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z", "m15 2-3 3-3-3", "M15 8h5a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z"),
        "col-right" to listOf("M4 3h5a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z", "m9 22 3-3 3 3", "M15 3h5a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z"),
        "align-left" to listOf("M15 12H3", "M17 18H3", "M21 6H3"),
        "align-center" to listOf("M17 12H7", "M19 18H5", "M21 6H3"),
        "align-right" to listOf("M21 12H9", "M21 18H7", "M21 6H3"),
        "trash" to listOf("M3 6h18", "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6", "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2", "M10 11v6", "M14 11v6"),
        "source" to listOf("M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4", "M14 2v4a2 2 0 0 0 2 2h4", "m5 12-3 3 3 3", "m9 18 3-3-3-3"),
    )
    private val parsed = HashMap<String, List<Path>>()

    fun paths(name: String): List<Path> = parsed.getOrPut(name) {
        data[name].orEmpty().mapNotNull { runCatching { PathParser.createPathFromPathData(it) }.getOrNull() }
    }
}

internal class TableIconDrawable(private val name: String, color: Int) : Drawable() {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        strokeWidth = 2f
        this.color = color
    }

    override fun draw(canvas: Canvas) {
        val box = bounds
        if (box.isEmpty) return
        val scale = minOf(box.width(), box.height()) / 24f
        canvas.save()
        canvas.translate(box.exactCenterX() - 12f * scale, box.exactCenterY() - 12f * scale)
        canvas.scale(scale, scale)
        for (path in TableIcons.paths(name)) canvas.drawPath(path, paint)
        canvas.restore()
    }

    override fun setAlpha(alpha: Int) {
        paint.alpha = alpha
        invalidateSelf()
    }

    override fun setColorFilter(colorFilter: ColorFilter?) {
        paint.colorFilter = colorFilter
        invalidateSelf()
    }

    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
}
