package ch.fasrv.fanotes

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import androidx.core.graphics.PathParser
import ch.fasrv.fanotes.icons.LucideIcons

/**
 * Toolbar icons: the Lucide glyphs the desktop toolbar uses; the path data lives in core ([LucideIcons]) and is shared with
 * Kanti+. Parsed once per name.
 */
internal object PenIcons {
    private val parsed = HashMap<String, List<Path>>()

    fun paths(name: String): List<Path> = parsed.getOrPut(name) {
        LucideIcons.paths(name).mapNotNull { runCatching { PathParser.createPathFromPathData(it) }.getOrNull() }
    }

    fun has(name: String) = LucideIcons.has(name)
}

/** A Lucide icon drawn with a 2-unit round stroke in [color], scaled to its bounds. */
internal class PenIconDrawable(private val name: String, color: Int, private val strokeUnits: Float = 2f) : Drawable() {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        this.color = color
    }

    var color: Int
        get() = paint.color
        set(value) {
            paint.color = value
            invalidateSelf()
        }

    override fun draw(canvas: Canvas) {
        val box = bounds
        if (box.isEmpty) return
        val scale = minOf(box.width(), box.height()) / 24f
        canvas.save()
        canvas.translate(box.exactCenterX() - 12f * scale, box.exactCenterY() - 12f * scale)
        canvas.scale(scale, scale)
        paint.strokeWidth = strokeUnits
        for (path in PenIcons.paths(name)) canvas.drawPath(path, paint)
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
