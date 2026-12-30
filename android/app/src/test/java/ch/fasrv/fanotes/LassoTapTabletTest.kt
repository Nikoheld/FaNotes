package ch.fasrv.fanotes

import android.app.Application
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.InkTool
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.json.JsonValue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The lasso without a loop: a tap picks one stroke, a colour paints it, and pen and finger drag it wherever it lies. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w1280dp-h800dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LassoTapTabletTest {
    private val activity by lazy { Robolectric.buildActivity(android.app.Activity::class.java).create().start().resume().visible().get() }
    private var tool = InkTool.LASSO
    private var style = StrokeStyle()
    private var fingerDraws = false
    private var clock = 0L

    private fun line(x1: Double, y1: Double, x2: Double, y2: Double, extras: JsonValue.Obj = JsonValue.Obj()) = InkStroke(
        points = (0..20).map { StrokePoint(x1 + (x2 - x1) * it / 20, y1 + (y2 - y1) * it / 20, it * 8.0, 0.5, 0.0, 0.0, "pen") },
        color = "#112233", pressureEnabled = false, baseWidth = 4.0, extras = extras,
    )

    private fun bar(x: Double, y: Double) = line(x, y, x + 0.1, y)

    private fun area(x1: Double, y1: Double, x2: Double, y2: Double) = InkStroke(
        points = listOf(x1 to y1, x2 to y1, x2 to y2, x1 to y2).map { StrokePoint(it.first, it.second, 0.0, 0.5, 0.0, 0.0, "pen") },
        color = "#ffee00", pressureEnabled = false, baseWidth = 1.0, brush = "fill",
    )

    /** A square figure: one point, drawn 120 page px wide and high around it. */
    private fun figure(x: Double, y: Double) = InkStroke(
        points = listOf(StrokePoint(x, y, 0.0, 0.5, 0.0, 0.0, "pen")),
        color = "#112233", pressureEnabled = false, baseWidth = 120.0, figurePaths = listOf("M2 2L22 2L22 22L2 22Z"),
    )

    private fun page(vararg strokes: InkStroke): NotePageView {
        val page = NotePageView(activity)
        activity.setContentView(android.widget.FrameLayout(activity).apply { addView(page, 1280, 800) })
        page.attachSession(InkSession(newInkDocument("T", "plain", isoNow()).copy(strokes = strokes.toList())))
        page.onTool = { tool = it; show(page) }
        page.onStyle = { style = it; show(page) }
        show(page)
        idle()
        return page
    }

    private fun show(page: NotePageView) = page.apply("N.md", "", tool, style, "dots", fingerDraws, false, "", false, false, false, false)

    private fun idle() = Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()

    private fun screen(page: NotePageView, x: Double, y: Double): Pair<Float, Float> {
        val at = InkSurfaceView::class.java.getDeclaredMethod("normToScreen", Double::class.java, Double::class.java).apply { isAccessible = true }.invoke(page.ink, x, y) as Pair<*, *>
        return at.first as Float to at.second as Float
    }

    private fun send(page: NotePageView, action: Int, pointers: List<Triple<Int, Int, Pair<Float, Float>>>, down: Long) {
        clock += 8
        val props = pointers.map { p -> MotionEvent.PointerProperties().apply { id = p.first; toolType = p.second } }.toTypedArray()
        val coords = pointers.map { p -> MotionEvent.PointerCoords().apply { x = p.third.first; y = p.third.second; pressure = 0.6f } }.toTypedArray()
        val source = if (pointers.any { it.second == MotionEvent.TOOL_TYPE_STYLUS }) 0x4002 else 0x1002
        page.ink.dispatchTouchEvent(MotionEvent.obtain(down, clock, action, pointers.size, props, coords, 0, 0, 1f, 1f, 0, 0, source, 0))
    }

    /** From place to place on the screen with one pointer. */
    private fun stroke(page: NotePageView, kind: Int, points: List<Pair<Float, Float>>) {
        // The post-pen pause for palms is over.
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(3))
        clock = SystemClock.uptimeMillis()
        val down = clock
        send(page, MotionEvent.ACTION_DOWN, listOf(Triple(0, kind, points.first())), down)
        for ((a, b) in points.zipWithNext()) for (i in 1..12) {
            send(page, MotionEvent.ACTION_MOVE, listOf(Triple(0, kind, a.first + (b.first - a.first) * i / 12 to a.second + (b.second - a.second) * i / 12)), down)
        }
        send(page, MotionEvent.ACTION_UP, listOf(Triple(0, kind, points.last())), down)
        idle()
    }

    private val pen = MotionEvent.TOOL_TYPE_STYLUS
    private val finger = MotionEvent.TOOL_TYPE_FINGER

    private fun tap(page: NotePageView, x: Double, y: Double, kind: Int = pen, beside: Float = 0f) {
        val at = screen(page, x, y)
        stroke(page, kind, listOf(at.first to at.second + beside, at.first + 1f to at.second + beside))
    }

    private fun drag(page: NotePageView, from: Pair<Double, Double>, to: Pair<Double, Double>, kind: Int = pen) =
        stroke(page, kind, listOf(screen(page, from.first, from.second), screen(page, to.first, to.second)))

    private fun held(page: NotePageView) = page.ink.session!!.selection
    private fun strokes(page: NotePageView) = page.ink.session!!.document.strokes
    private fun left(page: NotePageView, index: Int) = strokes(page)[index].points.first().x

    private fun button(page: View, description: String): View? {
        if (page.contentDescription?.toString() == description && page.isClickable) return page
        if (page is ViewGroup) for (i in 0 until page.childCount) button(page.getChildAt(i), description)?.let { return it }
        return null
    }

    private fun words(view: View): List<String> =
        listOfNotNull(view.contentDescription?.toString(), (view as? android.widget.TextView)?.text?.toString()) +
            if (view is ViewGroup) (0 until view.childCount).flatMap { words(view.getChildAt(it)) } else emptyList()

    @Test fun aTapPicksTheStrokeAndEmptyPaperClears() {
        for (kind in listOf(pen, finger)) {
            tool = InkTool.LASSO
            val page = page(bar(0.2, 0.1), bar(0.2, 0.2), bar(0.6, 0.1))
            tap(page, 0.25, 0.1, kind)
            assertEquals("the tapped line", setOf(0), held(page))
            tap(page, 0.65, 0.1, kind)
            assertEquals("another one instead", setOf(2), held(page))
            tap(page, 0.65, 0.1, kind)
            assertEquals("a tap inside keeps it", setOf(2), held(page))
            tap(page, 0.45, 0.3, kind)
            assertEquals("empty paper clears", emptySet<Int>(), held(page))
            assertFalse("none of it is a change", page.ink.session!!.canUndo)
        }
    }

    @Test fun aFingerThatDrawsTapsLikeThePen() {
        fingerDraws = true
        val page = page(bar(0.2, 0.1), bar(0.6, 0.1))
        tap(page, 0.65, 0.1, finger)
        assertEquals(setOf(1), held(page))
        drag(page, 0.65 to 0.1, 0.65 to 0.2, finger)
        assertEquals(0.2, strokes(page)[1].points.first().y, 0.005)
        tap(page, 0.45, 0.3, finger)
        assertEquals(emptySet<Int>(), held(page))
    }

    @Test fun theUppermostOneCounts() {
        val page = page(line(0.2, 0.1, 0.4, 0.2), line(0.4, 0.1, 0.2, 0.2), area(0.5, 0.1, 0.7, 0.2), bar(0.55, 0.15))
        tap(page, 0.3, 0.15)
        assertEquals("where two cross, the later one", setOf(1), held(page))
        tap(page, 0.6, 0.15)
        assertEquals("the line on the area", setOf(3), held(page))
        tap(page, 0.45, 0.3)
        tap(page, 0.6, 0.15, beside = 6f)
        assertEquals("missed by a hair: still the line", setOf(3), held(page))
        tap(page, 0.45, 0.3)
        tap(page, 0.52, 0.12)
        assertEquals("the area itself", setOf(2), held(page))
    }

    @Test fun theReachIsTheSameAtEveryZoom() {
        for (zoom in listOf(1f, 2.5f)) {
            tool = InkTool.LASSO
            val page = page(bar(0.2, 0.1))
            InkSurfaceView::class.java.getDeclaredField("zoom").apply { isAccessible = true }.setFloat(page.ink, zoom)
            val half = 2f * (InkSurfaceView::class.java.getDeclaredMethod("pixelsPerPageUnit").apply { isAccessible = true }.invoke(page.ink) as Float)
            tap(page, 0.22, 0.1, beside = half + 6f)
            assertEquals("6 px beside at $zoom", setOf(0), held(page))
            tap(page, 0.22, 0.1, beside = half + 60f)
            assertEquals(emptySet<Int>(), held(page))
            tap(page, 0.22, 0.1, beside = half + 11f)
            assertEquals("11 px is beside it for the pen at $zoom", emptySet<Int>(), held(page))
            tap(page, 0.22, 0.1, finger, beside = half + 11f)
            assertEquals("a finger has more room", setOf(0), held(page))
        }
    }

    @Test fun aFigureIsHeldByItsWholeBox() {
        for (kind in listOf(pen, finger)) {
            tool = InkTool.LASSO
            val page = page(figure(0.5, 0.2))
            val session = page.ink.session!!
            val corner = 0.5 + 45 / session.document.sourceWidth to 0.2 + 45 / session.document.sourceHeight
            tap(page, corner.first, corner.second, kind)
            assertEquals(setOf(0), held(page))
            drag(page, corner, corner.first + 0.1 to corner.second + 0.1, kind)
            assertEquals("dragged by its corner", 0.6, left(page, 0), 0.005)
            assertEquals(1, strokes(page).size)
        }
    }

    @Test fun aFingerThatOnlyMovesThePageStillDragsTheInk() {
        val page = page(bar(0.2, 0.1), line(0.6, 0.1, 0.602, 0.1), bar(0.6, 0.25))
        // A dot: the finger comes down beside it, within the 48 dp it may take hold of.
        tap(page, 0.601, 0.1)
        assertEquals(setOf(1), held(page))
        val dot = screen(page, 0.601, 0.1)
        val camera = screen(page, 0.0, 0.0)
        stroke(page, finger, listOf(dot.first + 18f to dot.second + 18f, dot.first + 118f to dot.second + 18f))
        assertEquals("the dot moved with the finger", dot.first + 100f, screen(page, strokes(page)[1].points.first().x + 0.001, 0.1).first, 3f)
        assertEquals("the page stayed", camera, screen(page, 0.0, 0.0))
        assertEquals("still selected", setOf(1), held(page))
        assertEquals(0.2, left(page, 0), 0.0)
        assertEquals(0.6, left(page, 2), 0.0)
        page.ink.session!!.undo()
        assertEquals("one undo", 0.6, left(page, 1), 1e-9)
        assertFalse(page.ink.session!!.canUndo)
    }

    @Test fun twoFingersOnTheInkZoomAndMoveNothing() {
        val page = page(bar(0.4, 0.2))
        tap(page, 0.45, 0.2)
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(3))
        clock = SystemClock.uptimeMillis()
        val down = clock
        val a = screen(page, 0.45, 0.2)
        val b = a.first + 80f to a.second
        send(page, MotionEvent.ACTION_DOWN, listOf(Triple(0, finger, a)), down)
        send(page, MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), listOf(Triple(0, finger, a), Triple(1, finger, b)), down)
        for (i in 1..20) send(page, MotionEvent.ACTION_MOVE, listOf(Triple(0, finger, a.first - 4f * i to a.second), Triple(1, finger, b.first + 4f * i to b.second)), down)
        val width = screen(page, 1.0, 0.0).first - screen(page, 0.0, 0.0).first
        send(page, MotionEvent.ACTION_POINTER_UP or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), listOf(Triple(0, finger, a.first - 80f to a.second), Triple(1, finger, b.first + 80f to b.second)), down)
        send(page, MotionEvent.ACTION_UP, listOf(Triple(0, finger, a.first - 80f to a.second)), down)
        idle()
        assertTrue("zoomed: $width", width > 1500f)
        assertEquals("the ink stays", 0.4, left(page, 0), 0.0)
        assertFalse(page.ink.session!!.canUndo)
        assertEquals("and stays selected", setOf(0), held(page))
    }

    @Test fun aPalmThatTookTheInkAlongGivesItBackToThePen() {
        val page = page(bar(0.4, 0.2))
        val session = page.ink.session!!
        session.selectIndices(setOf(0))
        session.deleteSelection(isoNow())
        assertTrue(session.undo())
        val changes = session.changeCount
        tap(page, 0.45, 0.2)
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(3))
        clock = SystemClock.uptimeMillis()
        val down = clock
        val a = screen(page, 0.45, 0.2)
        send(page, MotionEvent.ACTION_DOWN, listOf(Triple(0, finger, a)), down)
        for (i in 1..10) send(page, MotionEvent.ACTION_MOVE, listOf(Triple(0, finger, a.first + 4f * i to a.second)), down)
        assertTrue("the palm moved it", left(page, 0) > 0.41)
        val palm = Triple(0, finger, a.first + 40f to a.second)
        send(page, MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), listOf(palm, Triple(1, pen, screen(page, 0.2, 0.3))), down)
        assertEquals("back at its place", 0.4, left(page, 0), 1e-9)
        send(page, MotionEvent.ACTION_CANCEL, listOf(palm, Triple(1, pen, screen(page, 0.2, 0.3))), down)
        assertEquals(changes, session.changeCount)
        assertFalse(session.canUndo)
        assertTrue(session.redo())
        assertTrue(strokes(page).isEmpty())
        assertFalse(session.canRedo)
    }

    @Test fun cancellingATurnInTheSplitLeavesTheRedoAlone() {
        val page = page(bar(0.4, 0.2))
        page.ink.splitPane = true
        val session = page.ink.session!!
        session.selectIndices(setOf(0))
        session.deleteSelection(isoNow())
        assertTrue(session.undo())
        session.selectIndices(setOf(0))
        val before = strokes(page)
        val handle = InkSurfaceView::class.java.getDeclaredMethod("rotateHandlePoint").apply { isAccessible = true }.invoke(page.ink) as Pair<*, *>
        val start = handle.first as Float to handle.second as Float
        clock = SystemClock.uptimeMillis()
        val down = clock
        send(page, MotionEvent.ACTION_DOWN, listOf(Triple(0, finger, start)), down)
        val turned = Triple(0, finger, start.first + 50f to start.second)
        send(page, MotionEvent.ACTION_MOVE, listOf(turned), down)
        assertTrue(strokes(page).first().points.first().y != 0.2)
        send(page, MotionEvent.ACTION_CANCEL, listOf(turned), down)
        assertEquals(before, strokes(page))
        assertEquals(setOf(0), held(page))
        assertTrue(session.redo())
        assertTrue(strokes(page).isEmpty())
    }

    @Test fun inkOnATextBoxIsDraggedAndATapOpensTheBox() {
        val page = page(bar(0.25, 0.22))
        var opened = 0
        page.ink.noteTextFields = listOf(NoteTextField(id = "a", page = 1, x = 0.2, y = 0.2, width = 0.4, text = "Eins\nZwei\nDrei\nVier", fontSize = 24))
        page.ink.onEditTextField = { opened += 1 }
        idle()
        pagePicture(page)
        // Without selected ink a tap on the box does what it did.
        tap(page, 0.3, 0.22)
        assertEquals("the box opens", 1, opened)
        assertEquals(emptySet<Int>(), held(page))
        for (kind in listOf(pen, finger)) {
            page.ink.session!!.selectIndices(setOf(0))
            val before = left(page, 0)
            val y = strokes(page)[0].points.first().y
            drag(page, before + 0.05 to y, before + 0.1 to y, kind)
            assertEquals("a drag moves the ink", before + 0.05, left(page, 0), 0.005)
            val count = opened
            tap(page, left(page, 0) + 0.05, y, kind)
            assertEquals("a tap opens the box below", count + 1, opened)
            assertEquals(before + 0.05, left(page, 0), 0.005)
        }
    }

    private fun pagePicture(page: NotePageView) {
        val picture = android.graphics.Bitmap.createBitmap(1280, 800, android.graphics.Bitmap.Config.ARGB_8888)
        page.draw(android.graphics.Canvas(picture))
        idle()
    }

    @Test fun aColourPaintsTheSelectedInkAndThePenKeepsItsOwn() {
        val page = page(bar(0.2, 0.1), bar(0.6, 0.1), line(0.2, 0.3, 0.3, 0.3, JsonValue.Obj().apply { put("construction", JsonValue.Bool(true)) }))
        val session = page.ink.session!!
        val mine = style.color
        val other = ch.fasrv.fanotes.ink.PEN_COLOR_CHOICES.first { !it.equals(mine, true) }
        tap(page, 0.25, 0.1)
        button(page, "Farbe $other")!!.performClick()
        idle()
        assertEquals(listOf(other.lowercase(), "#112233", "#112233"), strokes(page).map { it.color.lowercase() })
        assertEquals("it stays selected", setOf(0), held(page))
        assertEquals("the lasso stays in hand", InkTool.LASSO, tool)
        assertEquals("the pen keeps its colour", mine, style.color)
        button(page, "Farbe $other")!!.performClick()
        idle()
        session.undo()
        assertEquals("one undo step", listOf("#112233", "#112233", "#112233"), strokes(page).map { it.color })
        assertFalse(session.canUndo)
        // A construction line keeps the colour of its layer.
        session.selectIndices(setOf(1, 2))
        button(page, "Farbe $other")!!.performClick()
        idle()
        assertEquals(listOf("#112233", other.lowercase(), "#112233"), strokes(page).map { it.color.lowercase() })
        assertEquals(setOf(1, 2), held(page))
        // Nothing selected: the colour is the pen's, as before.
        tap(page, 0.45, 0.35)
        assertEquals(emptySet<Int>(), held(page))
        button(page, "Farbe $other")!!.performClick()
        idle()
        assertEquals(other.lowercase(), style.color.lowercase())
        assertEquals(InkTool.PEN, tool)
    }

    @Test fun anotherVersionOfThePageMeansNothingIsPainted() {
        val page = page(bar(0.2, 0.1), bar(0.6, 0.1))
        val session = page.ink.session!!
        tap(page, 0.65, 0.1)
        assertEquals(setOf(1), held(page))
        // Another device put a line below the others: the places have shifted.
        session.updateDocument(session.document.copy(strokes = listOf(bar(0.2, 0.3)) + strokes(page)))
        page.ink.refresh()
        idle()
        assertEquals("no line is taken for another", emptySet<Int>(), held(page))
        button(page, "Farbe ${ch.fasrv.fanotes.ink.PEN_COLOR_CHOICES.first { !it.equals(style.color, true) }}")!!.performClick()
        idle()
        assertEquals(listOf("#112233", "#112233", "#112233"), strokes(page).map { it.color })
    }

    @Test fun theMoveButtonIsGone() {
        val page = page(bar(0.2, 0.1))
        tap(page, 0.25, 0.1)
        assertNotNull(button(page, "Kopieren"))
        assertNull(button(page, "Verschieben"))
        assertTrue(words(page).none { it == "Verschieben" })
    }
}
