package ch.fasrv.fanotes

import android.app.Application
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.SheetImagePlacement
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.newInkDocument
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.annotation.Config

/**
 * A sheet is drawn relative to the page width, so a page that gets wider moves the print under the ink. Writing on the
 * sheet, up to its edges, must not widen the page; beside the sheet, below it and without one the page grows as before.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PageKeepsItsSizeOnASheetTest {
    private lateinit var view: InkSurfaceView
    private lateinit var session: InkSession
    private var left = 0f
    private var top = 0f
    private var scale = 1f

    private fun pen(action: Int, x: Double, y: Double, time: Long): MotionEvent {
        val props = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_STYLUS })
        val coords = arrayOf(MotionEvent.PointerCoords().apply { this.x = left + (x * scale).toFloat(); this.y = top + (y * scale).toFloat(); pressure = 0.6f })
        return MotionEvent.obtain(time, time, action, 1, props, coords, 0, 0, 1f, 1f, 0, 0, 0x4002, 0)
    }

    private fun paper(vararg sheets: SheetImagePlacement?) {
        val activity = Robolectric.buildActivity(android.app.Activity::class.java).create().start().resume().visible().get()
        view = InkSurfaceView(activity)
        session = InkSession(newInkDocument("T", "plain", isoNow()))
        view.session = session
        activity.setContentView(view)
        view.onCamera = { x, y, s -> left = x; top = y; scale = s }
        view.measure(View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1500, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, 1000, 1500)
        view.backdrop = sheets.mapIndexed { index, placement ->
            BackdropSlice(0f, 400f, 600f, Bitmap.createBitmap(60, 40, Bitmap.Config.ARGB_8888), worksheetId = "blatt-$index", placement = placement)
        }
        view.draw(android.graphics.Canvas(Bitmap.createBitmap(1000, 1500, Bitmap.Config.ARGB_8888)))
    }

    /** One pen stroke between two points in page px of the page as it is now. */
    private fun stroke(fromX: Double, toX: Double, y: Double, toY: Double = y) {
        val had = session.document.strokes.size
        val t = SystemClock.uptimeMillis()
        val (x0, y0, s0) = Triple(left, top, scale)
        view.dispatchTouchEvent(pen(MotionEvent.ACTION_DOWN, fromX, y, t))
        for (i in 1..12) {
            left = x0; top = y0; scale = s0
            view.dispatchTouchEvent(pen(MotionEvent.ACTION_MOVE, fromX + (toX - fromX) * i / 12, y + (toY - y) * i / 12, t + i * 8L))
        }
        left = x0; top = y0; scale = s0
        view.dispatchTouchEvent(pen(MotionEvent.ACTION_UP, toX, toY, t + 110))
        assertEquals("the stroke is kept", had + 1, session.document.strokes.size)
        // The whole stroke, on the page: nothing cut at the edge.
        val drawn = session.document.strokes.last().points.map { it.x * session.document.sourceWidth - session.document.originX }
        assertEquals(minOf(fromX, toX), drawn.min(), 6.0)
        assertEquals(maxOf(fromX, toX), drawn.max(), 6.0)
    }

    private fun size() = listOf(session.document.sourceWidth, session.document.originX, session.document.sourceHeight, session.document.originY)

    @Test fun writingUpToTheEdgesOfASheetKeepsThePage() {
        // The sheet runs from 72 to 828 page px and from 46 to 550.
        paper(null)
        val before = size()
        val at = view.sheetTops()
        stroke(700.0, 824.0, 300.0)
        assertEquals("right edge", before, size())
        stroke(200.0, 76.0, 340.0)
        assertEquals("left edge", before, size())
        stroke(400.0, 500.0, 60.0)
        assertEquals("top", before, size())
        assertEquals(at, view.sheetTops())
    }

    @Test fun theGapBetweenTwoSheetsBelongsToThem() {
        paper(null, null)
        val before = size()
        stroke(810.0, 815.0, 500.0, 640.0)
        assertEquals(before, size())
    }

    @Test fun writingOnAPlacedPictureKeepsThePage() {
        paper(SheetImagePlacement(0.35, 0.05, 0.6))
        val before = size()
        stroke(700.0, 850.0, 200.0)
        assertEquals("right edge", before, size())
        stroke(400.0, 500.0, 60.0)
        assertEquals("top", before, size())
    }

    @Test fun besideASheetThePageGrowsAsBefore() {
        paper(null)
        stroke(700.0, 870.0, 300.0)
        assertTrue("right margin", session.document.sourceWidth > 900.0)
        paper(null)
        stroke(200.0, 40.0, 300.0)
        assertEquals("left margin", 108.0, session.document.originX, 0.0)
        paper(null)
        stroke(700.0, 820.0, 800.0)
        assertTrue("below the sheet", session.document.sourceWidth > 900.0)
    }

    @Test fun theBottomStillGrowsUnderATallSheet() {
        paper(null, null)
        val height = session.document.sourceHeight
        stroke(400.0, 500.0, 1100.0)
        assertEquals(height, session.document.sourceHeight, 0.0)
        stroke(400.0, 500.0, 1200.0)
        assertTrue(session.document.sourceHeight > height)
        assertEquals(900.0, session.document.sourceWidth, 0.0)
    }

    @Test fun withoutASheetThePageGrowsAsBefore() {
        paper()
        stroke(700.0, 820.0, 300.0)
        assertTrue(session.document.sourceWidth > 900.0)
        stroke(200.0, 80.0, 340.0)
        assertEquals(108.0, session.document.originX, 0.0)
    }
}
