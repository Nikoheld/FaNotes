package ch.fasrv.fanotes

import android.app.Application
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.SeekBar
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkTool
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.newInkDocument
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import java.util.concurrent.TimeUnit

/** Every brush of the drawing pen keeps the width it was last used with, also after the page is made anew. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w1280dp-h800dp-mdpi")
class BrushWidthsTest {
    private val activity by lazy { Robolectric.buildActivity(android.app.Activity::class.java).create().start().resume().visible().get() }
    private var tool = InkTool.PEN
    private var style = StrokeStyle()
    private val desk = HashMap<String, String>()

    private fun page(): NotePageView {
        val page = NotePageView(activity)
        activity.setContentView(android.widget.FrameLayout(activity).apply { addView(page, 1280, 800) })
        page.attachSession(InkSession(newInkDocument("T", "plain", isoNow())))
        page.onTool = { tool = it; show(page) }
        page.onStyle = { style = it; show(page) }
        page.onToolMemory = { desk["tool-memory"] = it }
        page.onBrushWidths = { desk["brush-widths"] = it }
        page.toolMemoryRaw = desk["tool-memory"]
        page.brushWidthsRaw = desk["brush-widths"]
        show(page)
        idle()
        return page
    }

    private fun show(page: NotePageView) = page.apply("N.md", "", tool, style, "dots", false, false, "", false, false, false, false)

    private fun idle() = Shadows.shadowOf(android.os.Looper.getMainLooper()).idleFor(600, TimeUnit.MILLISECONDS)

    private fun find(view: View, starts: String): View? {
        if (view.isClickable && view.contentDescription?.startsWith(starts) == true) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) find(view.getChildAt(i), starts)?.let { return it }
        return null
    }

    private fun tap(page: View, starts: String) {
        (find(page, starts) ?: error("no button $starts")).performClick()
        idle()
    }

    private fun slider(view: View): SeekBar? {
        if (view is SeekBar && view.isShown) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) slider(view.getChildAt(i))?.let { return it }
        return null
    }

    /** The width button of the bar, then a finger drags the slider of its card to this part of its length. Gives the width set. */
    private fun width(page: NotePageView, part: Float): Double {
        tap(page, "Breite")
        val slider = slider(page) ?: error("no slider")
        val start = SystemClock.uptimeMillis()
        val span = slider.width - slider.paddingLeft - slider.paddingRight
        fun finger(action: Int, at: Float, t: Long) = slider.dispatchTouchEvent(MotionEvent.obtain(start, start + t, action, slider.paddingLeft + span * at, slider.height / 2f, 0))
        finger(MotionEvent.ACTION_DOWN, 0.5f, 0)
        for (step in 1..10) finger(MotionEvent.ACTION_MOVE, 0.5f + (part - 0.5f) * step / 10, step * 16L)
        finger(MotionEvent.ACTION_UP, part, 176)
        idle()
        tap(page, "Breite")
        return style.baseWidth
    }

    private fun brush(page: NotePageView, label: String) {
        tap(page, "Zeichenstudio")
        tap(page, "$label: ")
        tap(page, "Zeichenstudio")
    }

    @Test fun aBrushKeepsItsWidthWhileOthersAreUsed() {
        val page = page()
        tap(page, "Marker: ")
        assertEquals("a brush never used starts with its default", 9.0, style.baseWidth, 0.0)
        val wide = width(page, 0.8f)
        assertTrue("the slider makes it wide: $wide", wide > 25)
        brush(page, "Bleistift")
        assertEquals("the pencil has its own", 3.5, style.baseWidth, 0.0)
        val thin = width(page, 0.05f)
        assertTrue("the slider makes it thin: $thin", thin < 3.4)
        tap(page, "Marker: ")
        assertEquals("marker", style.brush)
        assertEquals("the marker is as wide as before", wide, style.baseWidth, 0.0)
        brush(page, "Bleistift")
        assertEquals("and so is the pencil", thin, style.baseWidth, 0.0)

        // The next note, or the app started again: the desk settings are all that is left.
        val next = page()
        tap(next, "Marker: ")
        assertEquals("kept for the next page", wide, style.baseWidth, 0.0)
        brush(next, "Textmarker")
        assertEquals("untouched brushes stay at their default", 22.0, style.baseWidth, 0.0)
    }

    @Test fun theWritingPenIsNotTouched() {
        val before = style.baseWidth
        val page = page()
        tap(page, "Marker: ")
        width(page, 0.8f)
        tap(page, "Handschrift schreiben")
        assertEquals(before, style.baseWidth, 0.0)
    }

    @Test fun aDamagedSettingIsLeftOut() {
        assertEquals(mapOf("marker" to 14.0, "spray" to 42.0), decodeBrushWidths("marker=14;pencil=x;foo=3;spray=900;;=2;watercolor=NaN"))
        assertEquals(emptyMap<String, Double>(), decodeBrushWidths(null))
        assertEquals("marker=14.25", encodeBrushWidths(decodeBrushWidths("marker=14.25")))
    }
}
