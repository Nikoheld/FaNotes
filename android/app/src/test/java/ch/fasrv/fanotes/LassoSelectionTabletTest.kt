package ch.fasrv.fanotes

import android.app.Application
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.InkTool
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.newInkDocument
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The lasso with a real pen: circle, drag the selection, copy it and drag the copy, and the buttons of the bar. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w1280dp-h800dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LassoSelectionTabletTest {
    private val activity by lazy { Robolectric.buildActivity(android.app.Activity::class.java).create().start().resume().visible().get() }
    private var tool = InkTool.LASSO
    private var style = StrokeStyle()

    private fun bar(x: Double, y: Double) = InkStroke(
        points = (0..20).map { StrokePoint(x + it * 0.005, y, it * 8.0, 0.5, 0.0, 0.0, "pen") },
        color = "#112233",
        pressureEnabled = false,
        baseWidth = 4.0,
    )

    private fun page(vararg strokes: InkStroke, width: Int = 1280): NotePageView {
        val page = NotePageView(activity)
        activity.setContentView(android.widget.FrameLayout(activity).apply { addView(page, width, 800) })
        page.attachSession(InkSession(newInkDocument("T", "plain", isoNow()).copy(strokes = strokes.toList())))
        page.onTool = { tool = it; show(page) }
        page.onStyle = { style = it; show(page) }
        show(page)
        idle()
        return page
    }

    private fun show(page: NotePageView) = page.apply("N.md", "", tool, style, "dots", false, false, "", false, false, false, false)

    private fun idle() = Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()

    private fun screen(page: NotePageView, x: Double, y: Double): Pair<Float, Float> {
        val at = InkSurfaceView::class.java.getDeclaredMethod("normToScreen", Double::class.java, Double::class.java).apply { isAccessible = true }.invoke(page.ink, x, y) as Pair<*, *>
        return at.first as Float to at.second as Float
    }

    private fun pen(page: NotePageView, vararg corners: Pair<Double, Double>) {
        val start = SystemClock.uptimeMillis()
        var t = start
        fun send(action: Int, at: Pair<Float, Float>) {
            val props = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_STYLUS })
            val coords = arrayOf(MotionEvent.PointerCoords().apply { x = at.first; y = at.second; pressure = 0.6f })
            page.ink.dispatchTouchEvent(MotionEvent.obtain(start, t, action, 1, props, coords, 0, 0, 1f, 1f, 0, 0, 0x4002, 0))
            t += 8
        }
        val points = corners.map { screen(page, it.first, it.second) }
        send(MotionEvent.ACTION_DOWN, points.first())
        for ((a, b) in points.zipWithNext()) for (i in 1..12) send(MotionEvent.ACTION_MOVE, a.first + (b.first - a.first) * i / 12 to a.second + (b.second - a.second) * i / 12)
        send(MotionEvent.ACTION_UP, points.last())
        idle()
    }

    private fun circle(page: NotePageView) = pen(page, 0.17 to 0.07, 0.34 to 0.07, 0.34 to 0.16, 0.17 to 0.16, 0.17 to 0.07)

    private fun button(page: View, description: String): View? {
        if (page.contentDescription?.toString() == description && page.isClickable) return page
        if (page is ViewGroup) for (i in 0 until page.childCount) button(page.getChildAt(i), description)?.let { return it }
        return null
    }

    private fun left(page: NotePageView, index: Int) = page.ink.session!!.document.strokes[index].points.first().x

    @Test fun draggingInsideTheSelectionMovesIt() {
        val page = page(bar(0.2, 0.1), bar(0.2, 0.13), bar(0.6, 0.1))
        circle(page)
        assertEquals(setOf(0, 1), page.ink.session!!.selection)
        // Between the two lines, on neither of them.
        pen(page, 0.25 to 0.115, 0.35 to 0.165)
        assertEquals("first line", 0.3, left(page, 0), 0.005)
        assertEquals("second line", 0.3, left(page, 1), 0.005)
        assertEquals("the line outside stays", 0.6, left(page, 2), 0.0)
        assertEquals("still selected, for another drag", setOf(0, 1), page.ink.session!!.selection)
        page.ink.session!!.undo()
        assertEquals("one undo takes the drag back", 0.2, left(page, 0), 1e-9)
    }

    @Test fun aTapInsideKeepsTheInkWhereItIs() {
        val page = page(bar(0.2, 0.1), bar(0.2, 0.13))
        circle(page)
        val before = page.ink.session!!.document.strokes
        pen(page, 0.25 to 0.115, 0.2505 to 0.1152)
        assertTrue("a trembling tap moves nothing", page.ink.session!!.document.strokes == before)
        assertEquals("and leaves no undo step", false, page.ink.session!!.canUndo)
    }

    @Test fun aLoopOutsideSelectsAnew() {
        val page = page(bar(0.2, 0.1), bar(0.6, 0.1))
        circle(page)
        pen(page, 0.55 to 0.07, 0.75 to 0.07, 0.75 to 0.16, 0.55 to 0.16, 0.55 to 0.07)
        assertEquals(setOf(1), page.ink.session!!.selection)
        assertEquals(0.2, left(page, 0), 0.0)
    }

    @Test fun aCopyStaysSelectedAndCanBeDragged() {
        val page = page(bar(0.2, 0.1), bar(0.2, 0.13))
        circle(page)
        button(page, "Kopieren")!!.performClick()
        idle()
        assertEquals(4, page.ink.session!!.document.strokes.size)
        assertEquals("the copies are selected", setOf(2, 3), page.ink.session!!.selection)
        val from = left(page, 2)
        pen(page, from + 0.05 to 0.155, from + 0.25 to 0.255)
        assertEquals("the copy moves", from + 0.2, left(page, 2), 0.005)
        assertEquals("the original stays", 0.2, left(page, 0), 0.0)
    }

    @Test fun theButtonsOfTheSelectionAreInTheBar() {
        for (width in listOf(1280, 960)) {
            tool = InkTool.LASSO
            val page = page(bar(0.2, 0.1), bar(0.2, 0.13), width = width)
            circle(page)
            assertEquals(width, page.width)
            System.getenv("QOL_SHOTS")?.let { dir ->
                val picture = android.graphics.Bitmap.createBitmap(width, 800, android.graphics.Bitmap.Config.ARGB_8888)
                page.draw(android.graphics.Canvas(picture))
                java.io.File(dir, "tablet-selection-$width.png").outputStream().use { picture.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
            }
            for (name in listOf("Kopieren", "Färben", "Löschen", "Lasso: Handschrift frei umfahren und auswählen", "Rückgängig")) {
                val view = button(page, name)
                assertEquals("$name at $width dp", View.VISIBLE, view?.visibility)
            }
        }
    }

    @Test fun theEraserButtonGoesBackToThePen() {
        tool = InkTool.PEN
        val page = page()
        val eraser = "Radierer: löscht den Buchstaben, den er wirklich berührt"
        button(page, eraser)!!.performClick()
        assertEquals(InkTool.ERASER, tool)
        button(page, eraser)!!.performClick()
        assertEquals(InkTool.PEN, tool)
    }
}
