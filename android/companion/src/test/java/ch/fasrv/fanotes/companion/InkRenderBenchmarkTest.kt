package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.view.MotionEvent
import android.view.View
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkSession
import java.time.Duration
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** UI-thread time per frame of the phone ink view on a 720k-point note (pan, zoom, draw, erase). Prints its numbers. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class InkRenderBenchmarkTest {
    private val w = 1080
    private val h = 2000

    /** One frame on the UI thread: the tile results that came in, then the draw. */
    private fun frame(view: View, canvas: Canvas) {
        shadowOf(Looper.getMainLooper()).idle()
        view.draw(canvas)
    }


    private fun idle(ms: Long = 0) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    @Test
    fun bigNoteFrames() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        warmUp()
        val document = syntheticBigInk()
        val session = InkSession(document)
        val view = CompanionInkView(ApplicationProvider.getApplicationContext<Application>(), session) {}
        view.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, w, h)
        val target = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(target)
        val open = FrameTimes("open")
        val ready = FrameTimes("tiles ready")
        open.time { frame(view, canvas) }
        ready.frames += awaitTiles(view, canvas)

        val pan = FrameTimes("pan")
        view.panning = true
        val touch = TouchScript()
        view.onTouchEvent(touch.one(MotionEvent.ACTION_DOWN, 500f, 1500f))
        var y = 1500f
        repeat(30) { pan.time { y -= 20f; view.onTouchEvent(touch.one(MotionEvent.ACTION_MOVE, 500f, y)); frame(view, canvas) } }
        view.onTouchEvent(touch.one(MotionEvent.ACTION_UP, 500f, y))
        idle(200)
        pan.time { frame(view, canvas) }
        ready.frames += awaitTiles(view, canvas)

        val zoom = FrameTimes("zoom")
        val pinch = TouchScript()
        view.onTouchEvent(pinch.one(MotionEvent.ACTION_DOWN, 400f, 1000f))
        view.onTouchEvent(pinch.two(MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), 400f, 1000f, 600f, 1000f))
        var spread = 0f
        repeat(20) { zoom.time { spread += 15f; view.onTouchEvent(pinch.two(MotionEvent.ACTION_MOVE, 400f - spread, 1000f, 600f + spread, 1000f)); frame(view, canvas) } }
        view.onTouchEvent(pinch.two(MotionEvent.ACTION_POINTER_UP or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), 400f - spread, 1000f, 600f + spread, 1000f))
        view.onTouchEvent(pinch.one(MotionEvent.ACTION_UP, 400f - spread, 1000f))
        idle(200)
        zoom.time { frame(view, canvas) }
        ready.frames += awaitTiles(view, canvas)
        view.panning = false

        val draw = FrameTimes("draw")
        val commit = FrameTimes("commit")
        val commitTouch = FrameTimes("commit touch")
        repeat(3) { stroke ->
            val pen = TouchScript()
            val top = 600f + stroke * 120f
            draw.time { view.onTouchEvent(pen.one(MotionEvent.ACTION_DOWN, 200f, top, MotionEvent.TOOL_TYPE_STYLUS)); frame(view, canvas) }
            var x = 200f
            repeat(60) { i -> draw.time { x += 8f; view.onTouchEvent(pen.one(MotionEvent.ACTION_MOVE, x, top + (i % 7) * 3f, MotionEvent.TOOL_TYPE_STYLUS)); frame(view, canvas) } }
            commit.time { commitTouch.time { view.onTouchEvent(pen.one(MotionEvent.ACTION_UP, x, top, MotionEvent.TOOL_TYPE_STYLUS)) }; frame(view, canvas) }
            ready.frames += awaitTiles(view, canvas)
        }
        val strokesAfterDraw = session.document.strokes.size

        val erase = FrameTimes("erase")
        view.eraser = true
        val rubber = TouchScript()
        erase.time { view.onTouchEvent(rubber.one(MotionEvent.ACTION_DOWN, 100f, 900f, MotionEvent.TOOL_TYPE_STYLUS)); frame(view, canvas) }
        var ex = 100f
        repeat(30) { i -> erase.time { ex += 25f; view.onTouchEvent(rubber.one(MotionEvent.ACTION_MOVE, ex, 900f + (i % 5) * 10f, MotionEvent.TOOL_TYPE_STYLUS)); frame(view, canvas) } }
        erase.time { view.onTouchEvent(rubber.one(MotionEvent.ACTION_UP, ex, 900f, MotionEvent.TOOL_TYPE_STYLUS)); frame(view, canvas) }
        ready.frames += awaitTiles(view, canvas)
        view.eraser = false

        val undo = FrameTimes("undo")
        undo.time { session.undo(); view.syncFromSession(); frame(view, canvas) }
        ready.frames += awaitTiles(view, canvas)
        val rendered = view.tiles.rendered

        // The commit frame's own share in the session (the stroke, the undo step, the search transcript): not rendering.
        val sessionCommit = FrameTimes("session commit")
        repeat(3) {
            val probe = InkSession(document)
            probe.beginStroke()
            repeat(60) { i -> probe.addSample(ch.fasrv.fanotes.ink.StrokePoint(0.2 + i * 0.005, 0.05, i * 8.0, 0.5, 0.0, 0.0, "pen")) }
            sessionCommit.time { probe.endStroke(ch.fasrv.fanotes.ink.StrokeStyle(), "2026-12-01T08:00:00.000Z") }
        }
        println("InkRenderBenchmark $sessionCommit (InkSession.endStroke, not rendering)")

        val all = listOf(open, pan, zoom, draw, commit, commitTouch, erase, undo)
        all.forEach { println("InkRenderBenchmark $it") }
        println("InkRenderBenchmark $ready (background, not UI thread)")
        println("InkRenderBenchmark tiles rendered=$rendered held=${view.tiles.heldBytes / 1024 / 1024} MB budget=${view.tiles.budgetBytes / 1024 / 1024} MB levels=${view.tiles.levelCount}")
        assertTrue("the strokes were committed", strokesAfterDraw == document.strokes.size + 3)
        assertTrue("tile memory stays within its budget", view.tiles.heldBytes <= view.tiles.budgetBytes)
        // Generous CI budgets (a loaded JVM, software rendering); the printed numbers are what to compare.
        all.forEach { assertTrue("${it.name} UI frame ${it.max} ms", it.max < FRAME_BUDGET_MS) }
    }

    /** Loads the classes and the native canvas once, so the first measured frame is not the JVM's first. */
    private fun warmUp() {
        val small = syntheticBigInk(totalPoints = 2_000, pages = 1)
        val view = CompanionInkView(ApplicationProvider.getApplicationContext<Application>(), InkSession(small)) {}
        view.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, w, h)
        val canvas = Canvas(Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888))
        repeat(3) { frame(view, canvas) }
        awaitTiles(view, canvas)
    }

    private companion object {
        const val FRAME_BUDGET_MS = 120.0
    }
}
