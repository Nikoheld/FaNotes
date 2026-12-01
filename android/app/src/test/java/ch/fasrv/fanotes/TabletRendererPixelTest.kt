package ch.fasrv.fanotes

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The tablet renderers read points by index now; each draws exactly the pixels it drew when it walked
 * `stroke.points` (the old code is kept verbatim in OldTabletRenderers.kt). Synthetic strokes only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class TabletRendererPixelTest {
    private val w = 900.0
    private val h = 1273.0

    private fun points(n: Int, seed: Int = 0): List<StrokePoint> = List(n) { i ->
        val f = i / maxOf(1.0, n - 1.0)
        StrokePoint(0.15 + 0.6 * f + 0.02 * sin(i * 0.7 + seed), 0.3 + 0.15 * sin(f * 5 + seed) + 0.01 * cos(i * 1.3), i * 8.0, 0.1 + 0.85 * ((i * 37 + seed) % 11) / 10.0, 0.0, 0.0, "pen")
    }

    private fun strokes(brush: String?): List<InkStroke> = listOf(
        InkStroke(points(1), 6.0, true, "#202333", brush = brush),
        InkStroke(points(2, 1), 5.0, false, "#c4554d", brush = brush),
        InkStroke(points(40, 2), 4.0, true, "#2a6f97", brush = brush, opacity = 0.6, purpose = "art"),
        InkStroke(points(120, 3), 8.0, false, "#0f7b6c", brush = brush),
        InkStroke(points(90, 4), 3.0, true, "#202333", brush = brush, colorEffect = "neon"),
    )

    private fun render(scale: Float, block: (Canvas, Paint) -> Unit): Bitmap {
        val bitmap = Bitmap.createBitmap(700, 900, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.WHITE)
        val canvas = Canvas(bitmap)
        canvas.translate(-20f, -30f)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.BLACK; style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
        block(canvas, paint)
        return bitmap
    }

    private fun inked(bitmap: Bitmap): Int {
        var count = 0
        for (y in 0 until bitmap.height step 3) for (x in 0 until bitmap.width step 3) if (bitmap.getPixel(x, y) != Color.WHITE) count++
        return count
    }

    private fun assertSame(name: String, old: Bitmap, new: Bitmap) {
        assertTrue("$name drew something", inked(old) > 0)
        var differ = 0
        for (y in 0 until old.height) for (x in 0 until old.width) if (old.getPixel(x, y) != new.getPixel(x, y)) differ++
        assertEquals("$name: pixels that differ", 0, differ)
    }

    private val scales = listOf(0.55f, 1f, 1.8f)

    @Test
    fun calligraphyIsPixelIdentical() = scales.forEach { scale ->
        val strokes = strokes("calligraphy")
        assertSame("calligraphy at $scale",
            render(scale) { c, p -> strokes.forEach { oldDrawCalligraphyStroke(c, p, it, scale, w, h, Color.rgb(32, 35, 51)) } },
            render(scale) { c, p -> strokes.forEach { drawCalligraphyStroke(c, p, it, scale, w, h, Color.rgb(32, 35, 51)) } })
    }

    @Test
    fun markerIsPixelIdentical() = scales.forEach { scale ->
        val strokes = strokes("marker")
        for (smoothing in listOf(0.0, 0.5)) assertSame("marker at $scale smoothing $smoothing",
            render(scale) { c, p -> strokes.forEach { oldDrawMarkerStroke(c, p, it, scale, w, h, smoothing, Color.rgb(196, 85, 77)) } },
            render(scale) { c, p -> strokes.forEach { drawMarkerStroke(c, p, it, scale, w, h, smoothing, Color.rgb(196, 85, 77)) } })
    }

    @Test
    fun sprayIsPixelIdentical() = scales.forEach { scale ->
        val strokes = strokes("spray")
        assertSame("spray at $scale",
            render(scale) { c, p -> p.color = Color.BLUE; strokes.forEach { oldDrawSpray(c, p, it, scale, w, h) } },
            render(scale) { c, p -> p.color = Color.BLUE; strokes.forEach { drawSpray(c, p, it, scale, w, h) } })
    }

    @Test
    fun symbolsAndFiguresArePixelIdentical() = scales.forEach { scale ->
        val star = InkStroke(points(1, 5), 60.0, false, "#202333", purpose = "art", symbolId = "star", symbolRotation = 15.0)
        val figure = InkStroke(points(1, 6), 80.0, false, "#202333", purpose = "figure", figurePaths = listOf("M2 12h20M12 2v20", "M4 20 Q12 4 20 20"), figureLineWidth = 2.0)
        assertSame("symbols at $scale",
            render(scale) { c, p -> oldDrawArtSymbol(c, p, star, scale, w, h); oldDrawMathFigure(c, p, figure, scale, w, h) },
            render(scale) { c, p -> drawArtSymbol(c, p, star, scale, w, h); drawMathFigure(c, p, figure, scale, w, h) })
    }

    @Test
    fun brushPassesArePixelIdentical() = scales.forEach { scale ->
        for (brush in listOf("fineliner", "pencil", "highlighter", "paintbrush", null)) {
            val strokes = strokes(brush)
            assertSame("$brush at $scale",
                render(scale) { c, p -> strokes.forEach { oldDrawBrushPasses(c, p, it, w, h, scale, 0.4, Color.rgb(15, 123, 108)) } },
                render(scale) { c, p -> strokes.forEach { drawBrushPasses(c, p, it, w, h, scale, 0.4, Color.rgb(15, 123, 108)) } })
        }
    }

    @Test
    fun theFrozenLivePrefixMatchesByValue() {
        val live = ArrayList(points(30))
        val frozen = FrozenSamples()
        // The live stroke is a new InkStroke every frame; its prefix still matches the samples recorded before.
        frozen.extend(InkStroke(live, 3.0, true, "#202333"), 20)
        live += points(31).last()
        assertTrue(frozen.prefixOf(InkStroke(live, 3.0, true, "#202333")))
        // A sample under the frozen part that moved (a snap, a regrow) breaks the prefix.
        live[5] = live[5].copy(x = live[5].x + 0.001)
        assertFalse(frozen.prefixOf(InkStroke(live, 3.0, true, "#202333")))
        assertFalse("a shorter stroke is no continuation", frozen.prefixOf(InkStroke(live.take(10), 3.0, true, "#202333")))
    }
}
