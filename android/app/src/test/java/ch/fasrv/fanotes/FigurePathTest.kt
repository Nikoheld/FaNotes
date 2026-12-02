package ch.fasrv.fanotes

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** QA A-27: a figure whose synced path data does not parse is skipped instead of crashing every draw. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = android.app.Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class FigurePathTest {
    @Test
    fun malformedPathDataIsSkipped() {
        assertNull(figurePath("M1e 1L2 2"))
        assertNotNull(figurePath("M1 1L10 10"))
        val stroke = InkStroke(listOf(StrokePoint(0.5, 0.5, 0.0, 0.5, 0.0, 0.0, "pen")), 24.0, false, "#000000")
            .copy(figurePaths = listOf("M1e 1L2 2", "M1 1L10 10"))
        val canvas = Canvas(Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888))
        assertTrue(drawMathFigure(canvas, Paint(), stroke, 1f, 64.0, 64.0))
    }
}
