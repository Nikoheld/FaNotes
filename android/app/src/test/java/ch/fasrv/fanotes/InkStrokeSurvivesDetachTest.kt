package ch.fasrv.fanotes

import android.app.Application
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.newInkDocument
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.annotation.Config

/** Ink drawn with the pen when the window goes away (activity destroyed, app killed behind it) must not be dropped. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class InkStrokeSurvivesDetachTest {
    private fun pen(action: Int, x: Float, y: Float, time: Long): MotionEvent {
        val props = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_STYLUS })
        val coords = arrayOf(MotionEvent.PointerCoords().apply { this.x = x; this.y = y; pressure = 0.6f })
        return MotionEvent.obtain(time, time, action, 1, props, coords, 0, 0, 1f, 1f, 0, 0, 0x4002, 0)
    }

    @Test
    fun aPenStrokeInProgressIsKeptWhenTheViewIsDetached() {
        val activity = Robolectric.buildActivity(android.app.Activity::class.java).create().start().resume().visible().get()
        val view = InkSurfaceView(activity)
        val session = InkSession(newInkDocument("T", "plain", isoNow()))
        view.session = session
        var strokes = 0
        view.onStroke = { strokes += 1 }
        activity.setContentView(view)
        view.measure(View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1400, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, 1000, 1400)
        val t = SystemClock.uptimeMillis()
        view.dispatchTouchEvent(pen(MotionEvent.ACTION_DOWN, 200f, 300f, t))
        for (i in 1..12) view.dispatchTouchEvent(pen(MotionEvent.ACTION_MOVE, 200f + i * 20f, 300f + i * 9f, t + i * 8L))
        assertEquals(true, view.isAttachedToWindow)
        assertEquals(true, session.livePoints.size > 3)
        // The window goes away while the pen is still down.
        (view.parent as android.view.ViewGroup).removeView(view)
        assertEquals(1, session.document.strokes.size)
        assertEquals(1, strokes)
    }
}
