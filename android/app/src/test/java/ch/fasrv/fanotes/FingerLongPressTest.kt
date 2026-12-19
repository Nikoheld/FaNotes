package ch.fasrv.fanotes

import android.app.Application
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.newInkDocument
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A finger selects by holding still. A tap that is over, or a pinch, must not turn into a long press afterwards. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class FingerLongPressTest {
    private val line = listOf(320f to 354f)

    private fun touch(view: View, action: Int, points: List<Pair<Float, Float>>, tool: Int, down: Long) {
        val props = Array(points.size) { MotionEvent.PointerProperties().apply { id = it; toolType = tool } }
        val coords = Array(points.size) { MotionEvent.PointerCoords().apply { x = points[it].first; y = points[it].second; pressure = 0.6f; size = 0.1f } }
        val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, points.size, props, coords, 0, 0, 1f, 1f, 0, 0, 0, 0)
        view.dispatchTouchEvent(event)
        event.recycle()
    }

    private fun pass(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(ms, TimeUnit.MILLISECONDS)

    /** A sheet with one pen stroke from (200, 300) to (440, 408), long enough ago that the finger counts again. */
    private fun sheet(): Pair<InkSurfaceView, InkSession> {
        // Not in a window: one would lay the view out again in its own size while time passes.
        val view = InkSurfaceView(ApplicationProvider.getApplicationContext())
        val session = InkSession(newInkDocument("T", "plain", isoNow()))
        view.session = session
        view.fingerDraws = false
        view.measure(View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1400, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, 1000, 1400)
        val down = SystemClock.uptimeMillis()
        touch(view, MotionEvent.ACTION_DOWN, listOf(200f to 300f), MotionEvent.TOOL_TYPE_STYLUS, down)
        for (i in 1..12) {
            pass(8)
            touch(view, MotionEvent.ACTION_MOVE, listOf(200f + i * 20f to 300f + i * 9f), MotionEvent.TOOL_TYPE_STYLUS, down)
        }
        touch(view, MotionEvent.ACTION_UP, listOf(440f to 408f), MotionEvent.TOOL_TYPE_STYLUS, down)
        pass(2_000)
        assertEquals(1, session.document.strokes.size)
        assertEquals(0, session.selection.size)
        return view to session
    }

    @Test fun holdingSelects() {
        val (view, session) = sheet()
        touch(view, MotionEvent.ACTION_DOWN, line, MotionEvent.TOOL_TYPE_FINGER, SystemClock.uptimeMillis())
        pass(1_500)
        assertEquals(1, session.selection.size)
    }

    @Test fun aTapDoesNotSelectAfterTheFingerIsGone() {
        val (view, session) = sheet()
        val down = SystemClock.uptimeMillis()
        touch(view, MotionEvent.ACTION_DOWN, line, MotionEvent.TOOL_TYPE_FINGER, down)
        pass(60)
        touch(view, MotionEvent.ACTION_UP, line, MotionEvent.TOOL_TYPE_FINGER, down)
        pass(1_500)
        assertEquals(0, session.selection.size)
    }

    @Test fun aPinchDoesNotSelect() {
        val (view, session) = sheet()
        val down = SystemClock.uptimeMillis()
        val two = line + listOf(600f to 700f)
        touch(view, MotionEvent.ACTION_DOWN, line, MotionEvent.TOOL_TYPE_FINGER, down)
        pass(40)
        touch(view, MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), two, MotionEvent.TOOL_TYPE_FINGER, down)
        pass(1_500)
        assertEquals(0, session.selection.size)
    }
}
