package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.os.SystemClock
import android.view.View
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.ink.InkSession
import org.robolectric.Shadows.shadowOf
import android.view.MotionEvent
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import kotlin.math.sin

/**
 * A synthetic handwritten note: rows of wavy strokes every 24 page px down a page [pages] screens tall,
 * [pointsPerStroke] points each, about [totalPoints] points in all. Deterministic; no real note data.
 */
fun syntheticBigInk(totalPoints: Int = 720_000, pointsPerStroke: Int = 100, pages: Int = 12, pressure: Boolean = true): InkDocument {
    val width = 900.0
    val height = 1273.0 * pages
    val strokes = ArrayList<InkStroke>(totalPoints / pointsPerStroke + 1)
    val rows = ((height - 60.0) / 24.0).toInt()
    val perRow = ((totalPoints / pointsPerStroke) + rows - 1) / rows
    val colors = listOf("#202333", "#2a6f97", "#c4554d", "#0f7b6c")
    var made = 0
    var row = 0
    while (made < totalPoints) {
        val baseY = 40.0 + (row % rows) * 24.0
        val column = row / rows
        for (s in 0 until perRow) {
            if (made >= totalPoints) break
            val left = 60.0 + s * (780.0 / perRow) + column * 3.0
            val span = 780.0 / perRow * 0.85
            val points = ArrayList<StrokePoint>(pointsPerStroke)
            for (i in 0 until pointsPerStroke) {
                val f = i / (pointsPerStroke - 1.0)
                val x = left + f * span
                val y = baseY + sin(f * 12.0 + s + row) * 6.0
                points += StrokePoint(x / width, y / height, i * 4.0, 0.3 + 0.5 * f, 0.0, 0.0, "pen")
            }
            strokes += InkStroke(points, 3.5, pressure, colors[(s + row) % colors.size])
            made += pointsPerStroke
        }
        row++
    }
    return InkDocument("Bench", "dots", width, height, strokes, "2026-11-01T08:00:00.000Z", "2026-11-01T08:00:00.000Z")
}

/** Builds touch events for one or two pointers, finger or stylus. */
class TouchScript {
    private val downTime = SystemClock.uptimeMillis()
    var time = downTime

    fun event(action: Int, xs: FloatArray, ys: FloatArray, tool: Int = MotionEvent.TOOL_TYPE_FINGER, buttons: Int = 0): MotionEvent {
        val count = xs.size
        val props = Array(count) { i -> MotionEvent.PointerProperties().apply { id = i; toolType = tool } }
        val coords = Array(count) { i -> MotionEvent.PointerCoords().apply { x = xs[i]; y = ys[i]; pressure = 0.6f; size = 0.1f } }
        time += 8
        return MotionEvent.obtain(downTime, time, action, count, props, coords, 0, buttons, 1f, 1f, 0, 0, 0, 0)
    }

    fun one(action: Int, x: Float, y: Float, tool: Int = MotionEvent.TOOL_TYPE_FINGER) = event(action, floatArrayOf(x), floatArrayOf(y), tool)

    fun two(action: Int, x0: Float, y0: Float, x1: Float, y1: Float) = event(action, floatArrayOf(x0, x1), floatArrayOf(y0, y1))
}

/** Per-frame UI-thread milliseconds of one phase. */
class FrameTimes(val name: String) {
    val frames = ArrayList<Double>()
    inline fun <T> time(block: () -> T): T {
        val start = System.nanoTime()
        val result = block()
        frames += (System.nanoTime() - start) / 1e6
        return result
    }
    val max: Double get() = frames.maxOrNull() ?: 0.0
    val mean: Double get() = if (frames.isEmpty()) 0.0 else frames.average()
    override fun toString() = "%-14s frames=%3d mean=%8.2f ms max=%8.2f ms".format(name, frames.size, mean, max)
}

/** A laid-out phone ink view over [session]. */
fun inkView(session: InkSession, w: Int, h: Int): CompanionInkView {
    val view = CompanionInkView(ApplicationProvider.getApplicationContext<Application>(), session) {}
    view.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
    view.layout(0, 0, w, h)
    return view
}

/** Draws [view] until the render thread has drawn every tile it asks for; returns the milliseconds that took. */
fun awaitTiles(view: CompanionInkView, canvas: Canvas = Canvas(Bitmap.createBitmap(view.width.coerceAtLeast(1), view.height.coerceAtLeast(1), Bitmap.Config.ARGB_8888))): Double {
    val start = System.nanoTime()
    repeat(5000) {
        shadowOf(Looper.getMainLooper()).idle()
        if (!view.tiles.busy) {
            view.draw(canvas)
            shadowOf(Looper.getMainLooper()).idle()
            if (!view.tiles.busy) return (System.nanoTime() - start) / 1e6
        }
        Thread.sleep(2)
    }
    error("tiles never finished")
}
