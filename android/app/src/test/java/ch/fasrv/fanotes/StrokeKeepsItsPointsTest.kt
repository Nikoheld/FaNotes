package ch.fasrv.fanotes

import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.newInkDocument
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.annotation.Config

/** Every sample of a real pen stroke is stored, wherever on the page it is drawn and however fast. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class StrokeKeepsItsPointsTest {
    /** [height]: the sheet in source px. */
    private class Page(val name: String, val height: Double, val pdf: Boolean)
    private val pages = listOf(Page("short note", 1273.0, false), Page("long note", 20_000.0, false), Page("PDF", 26_000.0, true))
    /** Main view and split of a 1280 x 800 dp tablet. */
    private val panes = listOf("main" to 1280, "split" to 640)

    private fun open(page: Page, paneWidth: Int, zoomOut: Boolean = false): InkSurfaceView {
        val activity = Robolectric.buildActivity(android.app.Activity::class.java).create().start().resume().visible().get()
        val view = InkSurfaceView(activity)
        view.session = InkSession(newInkDocument("T", "plain", "2026-12-24T00:00:00.000Z").copy(sourceHeight = page.height)).also { it.fixedSheet = page.pdf }
        activity.setContentView(view)
        view.measure(View.MeasureSpec.makeMeasureSpec(paneWidth, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(740, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, paneWidth, 740)
        if (zoomOut) view.restoreCamera(0.5, 0.0, 0.0, 0.0, null, false)
        return view
    }

    private fun event(action: Int, at: List<Triple<Long, Float, Float>>, down: Long): MotionEvent {
        val props = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_STYLUS })
        fun coords(p: Triple<Long, Float, Float>) = arrayOf(MotionEvent.PointerCoords().apply { x = p.second; y = p.third; pressure = 0.6f })
        val first = MotionEvent.obtain(down, at[0].first, action, 1, props, coords(at[0]), 0, 0, 1f, 1f, 0, 0, 0x4002, 0)
        for (p in at.drop(1)) first.addBatch(p.first, coords(p), 0)
        return first
    }

    private class Result(val sent: Int, val stored: List<StrokePoint>, val height: Double)

    /** A pen at [speed] dp/s and [rate] samples/s; the samples of one 60 Hz frame come as one event with history. */
    private fun draw(view: InkSurfaceView, x: Float, fromY: Float, toY: Float, speed: Double, rate: Int): Result {
        val down = SystemClock.uptimeMillis()
        val count = kotlin.math.ceil(kotlin.math.abs(toY - fromY) / speed * rate).toInt().coerceAtLeast(1)
        val samples = (0..count).map { i -> Triple(down + i * 1000L / rate, x + i * 0.1f, fromY + (toY - fromY) * i / count) }
        view.dispatchTouchEvent(event(MotionEvent.ACTION_DOWN, samples.take(1), down))
        for (frame in samples.drop(1).chunked((rate / 60).coerceAtLeast(1))) view.dispatchTouchEvent(event(MotionEvent.ACTION_MOVE, frame, down))
        val session = view.session!!
        val stored = session.livePoints.toList()
        view.dispatchTouchEvent(event(MotionEvent.ACTION_CANCEL, samples.takeLast(1), down))
        return Result(samples.size, stored, session.document.sourceHeight)
    }

    /** Writing and quick strokes, at normal zoom up to about 1 m/s (6300 dp/s), up and down over the line 5 % below the top of the sheet. */
    @Test
    fun aStrokeOverTheTopBandKeepsEverySample() {
        for (page in pages) for ((pane, width) in panes) for (zoomOut in listOf(false, true)) for (speed in if (zoomOut) listOf(200.0, 2000.0) else listOf(200.0, 2000.0, 6300.0)) for (up in listOf(true, false)) {
            val r = across(page, width, zoomOut, speed, 240, up)
            assertEquals("${page.name}, $pane, zoomed out $zoomOut, $speed dp/s, up $up", r.sent, r.stored.size)
        }
    }

    /** The 5 % line comes to the middle of the pane; a stroke of 440 dp goes across it. */
    private fun across(page: Page, width: Int, zoomOut: Boolean, speed: Double, rate: Int, up: Boolean): Result {
        val view = open(page, width, zoomOut)
        val scale = (width - 48) / 900.0 * (if (zoomOut) 0.5 else 1.0)
        view.panBy(0f, (view.height / 2 - page.height * 0.05 * scale - 20).toFloat())
        val low = view.height / 2f + 220f
        val high = view.height / 2f - 220f
        return if (up) draw(view, width * 0.6f, low, high, speed, rate) else draw(view, width * 0.6f, high, low, speed, rate)
    }

    /** One sample at the corner of the screen or far up is no part of the stroke: it is dropped and the stroke goes on. */
    @Test
    fun aStraySampleDrawsNoLineToTheTop() {
        val view = open(pages[0], 1280)
        val down = SystemClock.uptimeMillis()
        val at = listOf(400f, 404f, 408f, 0f, 412f, 416f).mapIndexed { i, y -> Triple(down + i * 4L, if (y == 0f) 0f else 700f, y) }
        view.dispatchTouchEvent(event(MotionEvent.ACTION_DOWN, at.take(1), down))
        view.dispatchTouchEvent(event(MotionEvent.ACTION_MOVE, at.drop(1), down))
        val stored = view.session!!.livePoints
        assertEquals(5, stored.size)
        assertTrue(stored.maxOf { it.y } - stored.minOf { it.y } < 0.02)
    }
}
