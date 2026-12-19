package ch.fasrv.fanotes

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.PDF_MARK_COLORS
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A mark looks like a text marker: the paper takes the colour, the letters keep theirs. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PdfMarkPaintTest {
    @Test fun blackTextStaysBlackUnderEveryColour() {
        for (hex in PDF_MARK_COLORS) {
            val page = Bitmap.createBitmap(20, 10, Bitmap.Config.ARGB_8888)
            page.eraseColor(Color.WHITE)
            for (x in 0 until 10) for (y in 0 until 10) page.setPixel(x, y, Color.BLACK)
            Canvas(page).drawRect(0f, 0f, 20f, 10f, markerPaint(Color.parseColor(hex), 0.55f))
            assertEquals("$hex: the letters", Color.BLACK, page.getPixel(5, 5))
            val paper = page.getPixel(15, 5)
            assertEquals("$hex: the paper stays opaque", 255, Color.alpha(paper))
            assertNotEquals("$hex: the paper takes the colour", Color.WHITE, paper)
        }
    }
}
