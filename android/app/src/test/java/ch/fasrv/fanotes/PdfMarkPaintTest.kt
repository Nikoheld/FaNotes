package ch.fasrv.fanotes

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.PDF_MARK_COLORS
import ch.fasrv.fanotes.desk.PdfMarkLook
import ch.fasrv.fanotes.desk.PdfPageWant
import ch.fasrv.fanotes.desk.pdfMarkLook
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A mark looks like a text marker on light and on dark paper: the paper takes the colour, the letters keep theirs. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PdfMarkPaintTest {
    /** A page [W] x [H]: lines of "letters" (every fifth column) on [paper] of each row. */
    private fun page(paper: (Int) -> Int): Bitmap = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888).also { page ->
        for (y in 0 until H) for (x in 0 until W) {
            val ground = paper(y)
            page.setPixel(x, y, if (x / 10 % 5 == 0) (if (ground == Color.WHITE) Color.BLACK else Color.WHITE) else ground)
        }
    }

    private fun difference(a: Int, b: Int) = abs(Color.red(a) - Color.red(b)) + abs(Color.green(a) - Color.green(b)) + abs(Color.blue(a) - Color.blue(b))

    /** Marks rows [top] until [bottom] with every colour and checks letters and paper. */
    private fun check(what: String, page: Bitmap, top: Int, bottom: Int, expected: PdfMarkLook) {
        val look = pdfMarkLook(pageTones(page), 0.1, top.toDouble() / H, 0.9, bottom.toDouble() / H)
        assertEquals(what, expected, look)
        val y = (top + bottom) / 2
        for (hex in PDF_MARK_COLORS) {
            val marked = page.copy(Bitmap.Config.ARGB_8888, true)
            Canvas(marked).drawRect(W * 0.1f, top.toFloat(), W * 0.9f, bottom.toFloat(), markerPaint(Color.parseColor(hex), look))
            val letter = W / 2 / 50 * 50 + 5
            assertEquals("$what, $hex: the letters keep their colour", page.getPixel(letter, y), marked.getPixel(letter, y))
            val paper = marked.getPixel(letter + 25, y)
            assertTrue("$what, $hex: the mark shows on the paper", difference(paper, page.getPixel(letter + 25, y)) > 60)
            assertEquals("$what, $hex: the page stays opaque", 255, Color.alpha(paper))
        }
    }

    @Test fun aWhitePage() = check("white page", page { Color.WHITE }, 300, 340, PdfMarkLook.ON_LIGHT)

    @Test fun aBlackPage() = check("black page", page { Color.BLACK }, 300, 340, PdfMarkLook.ON_DARK)

    @Test fun aDarkHeaderOverALightBody() {
        val page = page { y -> if (y < 200) Color.rgb(10, 20, 60) else Color.WHITE }
        check("header", page, 80, 120, PdfMarkLook.ON_DARK)
        check("body", page, 400, 440, PdfMarkLook.ON_LIGHT)
    }

    @Test fun thePageIsReadOnceFromTheBitmapThatIsShown() {
        val dark = page { Color.BLACK }
        val store = PdfPageStore(
            object : PdfPageSource {
                override fun render(index: Int, width: Int, obtain: (Int, Int) -> Bitmap?): Bitmap? =
                    obtain(width, width * H / W)?.also { Canvas(it).drawBitmap(dark, null, android.graphics.Rect(0, 0, it.width, it.height), null) }
                override fun close() = Unit
            },
            List(3) { H.toDouble() / W },
            48L shl 20,
        )
        var redraws = 0
        assertNull("not drawn yet", store.tones(0))
        store.want(this, PdfPageWant(0..0, 0..0, 0..0, 800)) { redraws += 1 }
        val until = System.currentTimeMillis() + 5_000
        fun settle(done: () -> Boolean) {
            while (!done()) {
                assertTrue("timed out", System.currentTimeMillis() < until)
                shadowOf(Looper.getMainLooper()).idle()
                Thread.sleep(2)
            }
        }
        settle { (store.bitmap(0)?.width ?: 0) >= 800 && store.tones(0) != null && redraws > 0 }
        // A rough first page may have been read before the sharp one; after that nothing is read again.
        Thread.sleep(50)
        store.tones(0)
        Thread.sleep(50)
        val tones = store.tones(0)
        assertEquals(PdfMarkLook.ON_DARK, pdfMarkLook(tones, 0.1, 0.5, 0.9, 0.6))
        repeat(20) { assertTrue("read again", store.tones(0) === tones) }
        Thread.sleep(50)
        assertTrue("read again later", store.tones(0) === tones)
        store.close()
    }

    private companion object {
        const val W = 600
        const val H = 800
    }
}
