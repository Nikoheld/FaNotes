package ch.fasrv.fanotes

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import kotlin.math.abs
import kotlin.math.roundToInt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * "Select an area" with the real gesture: a frame is dragged over the page, and the picture that would be sent is compared
 * with what the page shows there. Synthetic notes only; nothing is sent.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AreaPictureTest {
    private val width = 1000
    private val height = 1200

    private fun line(colour: String, x0: Double, y0: Double, x1: Double, y1: Double) =
        InkStroke(List(30) { StrokePoint(x0 + (x1 - x0) * it / 29, y0 + (y1 - y0) * it / 29, it * 8.0, 0.6, 0.0, 0.0, "pen") }, 6.0, false, colour)

    private val red = line("#e01010", 0.2, 0.30, 0.45, 0.36)
    private val magenta = line("#ff00ff", 0.6, 0.30, 0.8, 0.36)

    private class Setup(val page: NotePageView, val session: InkSession, val taken: ArrayList<AreaPicture?>)

    private fun setup(strokes: List<InkStroke> = listOf(red, magenta), style: String = "grid", prepare: (NotePageView) -> Unit = {}): Setup {
        val page = NotePageView(ApplicationProvider.getApplicationContext())
        val session = InkSession(InkDocument("Test", style, 900.0, 1273.0, strokes, "2026-12-18T00:00:00Z", "2026-12-18T00:00:00Z"))
        page.attachSession(session)
        prepare(page)
        layout(page)
        val taken = ArrayList<AreaPicture?>()
        page.onAreaPicture = { taken += it }
        return Setup(page, session, taken)
    }

    private fun layout(page: View) {
        page.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        page.layout(0, 0, width, height)
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun touch(page: View, action: Int, points: List<Pair<Float, Float>>, tool: Int, down: Long) {
        val properties = Array(points.size) { MotionEvent.PointerProperties().apply { id = it; toolType = tool } }
        val coords = Array(points.size) { MotionEvent.PointerCoords().apply { x = points[it].first; y = points[it].second; pressure = 0.6f; size = 0.1f } }
        val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, points.size, properties, coords, 0, 0, 1f, 1f, 0, 0, 0, 0)
        page.dispatchTouchEvent(event)
        event.recycle()
    }

    private fun drag(setup: Setup, area: RectF, tool: Int = MotionEvent.TOOL_TYPE_FINGER, finish: Boolean = true) {
        setup.page.selectArea {}
        layout(setup.page)
        val down = SystemClock.uptimeMillis()
        touch(setup.page, MotionEvent.ACTION_DOWN, listOf(area.left to area.top), tool, down)
        for (step in 1..5) touch(setup.page, MotionEvent.ACTION_MOVE, listOf(area.left + area.width() * step / 5 to area.top + area.height() * step / 5), tool, down)
        if (finish) touch(setup.page, MotionEvent.ACTION_UP, listOf(area.right to area.bottom), tool, down)
    }

    private fun waitPicture(setup: Setup): AreaPicture {
        val until = System.currentTimeMillis() + 20_000
        while (setup.taken.isEmpty()) {
            shadowOf(Looper.getMainLooper()).idle()
            assertTrue("timed out waiting for the picture", System.currentTimeMillis() < until)
            Thread.sleep(5)
        }
        return setup.taken.single().also { assertNotNull("a picture was made", it) }!!
    }

    /** What the window shows of the sheet. */
    private fun screen(setup: Setup): Bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also {
        val canvas = Canvas(it)
        canvas.translate(setup.page.ink.left.toFloat(), setup.page.ink.top.toFloat())
        setup.page.ink.draw(canvas)
    }

    private fun sent(picture: AreaPicture): Bitmap {
        val bytes = Base64.decode(picture.picture.base64, Base64.DEFAULT)
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    }

    private fun count(bitmap: Bitmap, test: (Int) -> Boolean): Int {
        var found = 0
        for (y in 0 until bitmap.height) for (x in 0 until bitmap.width) if (test(bitmap.getPixel(x, y))) found++
        return found
    }

    private val isRed = { p: Int -> Color.red(p) > 180 && Color.green(p) < 90 && Color.blue(p) < 90 }
    private val isMagenta = { p: Int -> Color.red(p) > 180 && Color.green(p) < 110 && Color.blue(p) > 180 }

    /** Mean difference (0-255) of the picture and the same rectangle of the window. */
    private fun difference(picture: Bitmap, window: Bitmap, area: RectF): Double {
        val shown = Bitmap.createBitmap(window, area.left.toInt(), area.top.toInt(), area.width().toInt(), area.height().toInt())
        val small = Bitmap.createScaledBitmap(picture, shown.width, shown.height, true)
        var sum = 0L
        for (y in 0 until shown.height) for (x in 0 until shown.width) {
            val a = small.getPixel(x, y); val b = shown.getPixel(x, y)
            sum += abs(Color.red(a) - Color.red(b)) + abs(Color.green(a) - Color.green(b)) + abs(Color.blue(a) - Color.blue(b))
        }
        return sum / 3.0 / (shown.width * shown.height)
    }

    /** Where ink of one colour is in the window, with room around it. */
    private fun boxOf(window: Bitmap, test: (Int) -> Boolean, pad: Int = 16): RectF {
        var left = window.width; var top = window.height; var right = -1; var bottom = -1
        for (y in 0 until window.height) for (x in 0 until window.width) if (test(window.getPixel(x, y))) {
            left = minOf(left, x); right = maxOf(right, x); top = minOf(top, y); bottom = maxOf(bottom, y)
        }
        assertTrue("the ink is in the window", right >= 0)
        return RectF(maxOf(0, left - pad).toFloat(), maxOf(0, top - pad).toFloat(), minOf(window.width, right + pad).toFloat(), minOf(window.height, bottom + pad).toFloat())
    }

    private fun check(name: String, setup: Setup, tolerance: Double = 8.0, tool: Int = MotionEvent.TOOL_TYPE_FINGER): Bitmap {
        val window = screen(setup)
        val area = boxOf(window, isRed)
        val before = setup.session.document
        drag(setup, area, tool)
        val picture = waitPicture(setup)
        val image = sent(picture)
        assertEquals("$name: width", (area.width() * areaScale(area)).roundToInt(), image.width)
        assertTrue("$name: sharper than the window", image.width > area.width() * 1.5f)
        val off = difference(image, window, area)
        assertTrue("$name: the picture shows the frame as the window does, difference $off", off < tolerance)
        assertTrue("$name: the red stroke is in it", count(image, isRed) > 200)
        assertEquals("$name: nothing from outside the frame", 0, count(image, isMagenta))
        assertEquals("$name: no transparent edge", 0, count(image) { Color.alpha(it) < 255 })
        assertTrue("$name: the note is unchanged", setup.session.document === before)
        assertTrue("$name: at most the allowed size", picture.picture.base64.length <= ch.fasrv.fanotes.desk.AI_PICTURE_MAX_CHARS)
        return image
    }

    @Test fun fingerPenAndMouseFrameTheSameInkAndLeaveNone() {
        for (tool in listOf(MotionEvent.TOOL_TYPE_FINGER, MotionEvent.TOOL_TYPE_STYLUS, MotionEvent.TOOL_TYPE_MOUSE)) check("tool $tool", setup(), tool = tool)
    }

    @Test fun aZoomedSheetIsPaintedSharp() {
        val setup = setup()
        repeat(3) { setup.page.ink.zoomByStep(1) }
        check("zoomed", setup)
    }

    @Test fun aTurnedSheetIsSentAsItIsSeen() {
        val setup = setup()
        setup.page.ink.rotateBy(1)
        check("turned", setup)
    }

    @Test fun theSelectionIsNotInThePicture() {
        val setup = setup()
        val plain = screen(setup)
        val area = boxOf(plain, isRed)
        setup.session.selectStrokes(setup.session.document.strokes.take(1))
        drag(setup, area)
        val off = difference(sent(waitPicture(setup)), plain, area)
        assertTrue("without the selection's frame, difference $off", off < 8.0)
    }

    /** A "printed" page: thin bars all over it, so a page shifted by a few pixels is noticed. [draws] false: that width fails. */
    private class PrintedPage(private val draws: (Int) -> Boolean = { true }) : PdfPageSource {
        val widths: MutableList<Int> = java.util.Collections.synchronizedList(ArrayList<Int>())
        override fun render(index: Int, width: Int, obtain: (Int, Int) -> Bitmap?): Bitmap? {
            widths += width
            if (!draws(width)) return null
            val bitmap = obtain(width, (width * 842L / 595L).toInt()) ?: return null
            bitmap.eraseColor(Color.WHITE)
            val canvas = Canvas(bitmap)
            val paint = Paint().apply { color = Color.BLACK }
            val unit = width / 100f
            for (row in 0 until 60) for (word in 0 until 9) canvas.drawRect((6 + word * 10) * unit, (5 + row * 2.2f) * unit, (12 + word * 10 + row % 3) * unit, (6 + row * 2.2f) * unit, paint)
            return bitmap
        }
        override fun close() = Unit
    }

    /** A note on the PDF page of [source], drawn until the window shows the page at least [shownFrom] px wide. */
    private fun pdfSetup(source: PdfPageSource, shownFrom: Int): Pair<Setup, PdfPageStore> {
        val store = PdfPageStore(source, listOf(842.0 / 595.0), 64L shl 20)
        val setup = setup(style = "blank") { page ->
            page.ink.backdrop = listOf(BackdropSlice(topPagePx = 18f, heightPagePx = 820f * 842f / 595f, widthPagePx = 820f, bitmap = null, page = 1, leftPagePx = 40f, pdf = store))
        }
        val until = System.currentTimeMillis() + 20_000
        while (true) {
            screen(setup)
            if ((store.bitmap(0)?.width ?: 0) >= shownFrom) return setup to store
            assertTrue("the page is drawn", System.currentTimeMillis() < until)
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    // The window first shows a page as a rough placeholder; compare with it only once the sharp page is there.
    private val sharp = 800

    @Test fun aPdfPageIsRenderedForThePictureAndSitsWhereTheWindowShowsIt() {
        val source = PrintedPage()
        val (setup, store) = pdfSetup(source, sharp)
        source.widths.clear()
        val image = check("pdf", setup, tolerance = 14.0)
        assertTrue("the print is in the picture", count(image) { Color.red(it) < 60 && Color.blue(it) < 60 } > image.width * image.height / 12)
        assertTrue("rendered again, wider than the window: ${source.widths}", source.widths.any { it > width })
        store.close()
    }

    @Test fun whileTheWindowShowsARoughPageThePictureIsStillTheSharpPage() {
        val (good, goodStore) = pdfSetup(PrintedPage(), sharp)
        val window = screen(good)
        val area = boxOf(window, isRed)
        // The sharp page of the window never arrives here: only the placeholder and the page for the picture are drawn.
        val (rough, roughStore) = pdfSetup(PrintedPage { it < 400 || it > width + 200 }, 1)
        val shown = screen(rough)
        assertTrue("the window shows the placeholder", roughStore.bitmap(0)!!.width < 400)
        assertEquals("the ink is at the same place", area, boxOf(shown, isRed))
        drag(rough, area)
        val image = sent(waitPicture(rough))
        val off = difference(image, window, area)
        assertTrue("the picture is the sharp page at the same place, difference $off", off < 14.0)
        val blurred = difference(image, shown, area)
        assertTrue("which the rough window does not show yet, difference $blurred", blurred > 20.0)
        println("area picture: sharp window $off, rough window $blurred")
        goodStore.close()
        roughStore.close()
    }

    @Test fun aTapAndASecondFingerSelectNothingAndEscapeEnds() {
        val setup = setup()
        val active = ArrayList<Boolean>()
        setup.page.selectArea { active += it }
        layout(setup.page)
        val down = SystemClock.uptimeMillis()
        touch(setup.page, MotionEvent.ACTION_DOWN, listOf(300f to 500f), MotionEvent.TOOL_TYPE_FINGER, down)
        touch(setup.page, MotionEvent.ACTION_UP, listOf(302f to 501f), MotionEvent.TOOL_TYPE_FINGER, down)
        touch(setup.page, MotionEvent.ACTION_DOWN, listOf(300f to 500f), MotionEvent.TOOL_TYPE_FINGER, down)
        touch(setup.page, MotionEvent.ACTION_MOVE, listOf(500f to 700f), MotionEvent.TOOL_TYPE_FINGER, down)
        touch(setup.page, MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), listOf(500f to 700f, 600f to 800f), MotionEvent.TOOL_TYPE_FINGER, down)
        touch(setup.page, MotionEvent.ACTION_POINTER_UP or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), listOf(500f to 700f, 600f to 800f), MotionEvent.TOOL_TYPE_FINGER, down)
        touch(setup.page, MotionEvent.ACTION_UP, listOf(500f to 700f), MotionEvent.TOOL_TYPE_FINGER, down)
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(listOf(true), active)
        setup.page.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ESCAPE))
        setup.page.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ESCAPE))
        assertEquals("Escape ends it", listOf(true, false), active)
        assertTrue("nothing was taken", setup.taken.isEmpty())
        assertEquals("no ink was drawn", 2, setup.session.document.strokes.size)
        assertFalse(setup.session.livePoints.isNotEmpty())
    }

    @Test fun backInTheMiddleOfADragLeavesNothing() {
        val setup = setup()
        drag(setup, RectF(200f, 300f, 600f, 600f), finish = false)
        setup.page.cancelArea()
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(setup.taken.isEmpty())
        assertEquals(2, setup.session.document.strokes.size)
    }

    @Test fun aPictureTooLargeBecomesAJpegWithinTheLimit() {
        val noise = Bitmap.createBitmap(900, 700, Bitmap.Config.ARGB_8888)
        val random = java.util.Random(7)
        for (y in 0 until noise.height) for (x in 0 until noise.width) noise.setPixel(x, y, Color.rgb(random.nextInt(256), random.nextInt(256), random.nextInt(256)))
        val picture = encodeAreaPicture(noise, 200_000)!!
        assertEquals("image/jpeg", picture.mime)
        assertTrue(picture.base64.length <= 200_000)
    }
}
