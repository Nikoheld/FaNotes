package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.MotionEvent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.withSections
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.robolectric.Shadows.shadowOf
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The section chrome on the ink view: what a touch does, and that it never draws or moves ink by itself. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SectionGestureTest {
    private val w = 450
    private val h = 800

    private class Host(override var sectionsEnabled: Boolean = true) : SectionHost {
        val toggled = ArrayList<String>()
        val menus = ArrayList<String>()
        val titles = ArrayList<String>()
        val picks = ArrayList<String>()
        val placed = ArrayList<Pair<Double, Boolean>>()
        val resized = ArrayList<Pair<String, Double>>()
        val edges = ArrayList<Triple<String, Double, Double>>()
        val dragged = ArrayList<Triple<String, Double, Double>>()
        val guides = ArrayList<Double>()
        override fun placeSection(y: Double, nested: Boolean) { placed += y to nested }
        override fun toggleSection(id: String) { toggled += id }
        override fun openSectionMenu(id: String) { menus += id }
        override fun editSectionTitle(id: String) { titles += id }
        override fun toggleMergePick(id: String) { picks += id }
        override fun resizeSectionBody(id: String, endY: Double) { resized += id to endY }
        override fun sectionResizeGuide(id: String, endY: Double): Double? { guides += endY; return endY }
        override fun setSectionEdges(id: String, left: Double, right: Double) { edges += Triple(id, left, right) }
        override fun dragSection(id: String, pointerY: Double, topY: Double) { dragged += Triple(id, pointerY, topY) }
        override fun sectionDragGuide(id: String, pointerY: Double, topY: Double): Double? { guides += topY; return topY }
    }

    @Before
    fun setUp() = AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())

    private fun doc() = withSections(SectionFixtures.base(), listOf(InkSection("a", 0.2, 0.24), InkSection("b", 0.5, 0.54)))

    private fun setup(host: Host? = Host(), document: ch.fasrv.fanotes.ink.InkDocument = doc()): Triple<CompanionInkView, InkSession, Host?> {
        val session = InkSession(document)
        val view = inkView(session, w, h)
        view.sectionHost = host
        return Triple(view, session, host)
    }

    private fun sectionView(view: CompanionInkView, document: ch.fasrv.fanotes.ink.InkDocument) =
        SectionView(0.5f, 0f, 0f, view.resources.displayMetrics.density, document.sourceWidth, document.sourceHeight, w.toFloat(), h.toFloat())

    private fun geometry(view: CompanionInkView, id: String): SectionChrome {
        val document = view.session.document
        return sectionChrome(sectionBands(document).first { it.id == id }, sectionView(view, document))
    }

    /** A script whose events lie ten seconds after the last one, past the palm window that follows any pen contact. */
    private var clock = 0L
    private fun script(): TouchScript = TouchScript().also { clock += 10_000; it.time += clock }

    private fun tap(view: CompanionInkView, x: Float, y: Float, tool: Int = MotionEvent.TOOL_TYPE_FINGER) {
        val script = script()
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, x, y, tool))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, x, y, tool))
    }

    private fun drag(view: CompanionInkView, from: Pair<Float, Float>, to: Pair<Float, Float>, tool: Int = MotionEvent.TOOL_TYPE_FINGER) {
        val script = script()
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, from.first, from.second, tool))
        for (step in 1..10) {
            val f = step / 10f
            view.onTouchEvent(script.one(MotionEvent.ACTION_MOVE, from.first + (to.first - from.first) * f, from.second + (to.second - from.second) * f, tool))
        }
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, to.first, to.second, tool))
    }

    @Test
    fun aFingerTapOnTheArrowFoldsTheSectionAndDrawsNothing() {
        val (view, session, host) = setup()
        val arrow = geometry(view, "a").arrow
        tap(view, arrow.centerX, arrow.centerY)
        assertEquals(listOf("a"), host!!.toggled)
        assertEquals(0, session.document.strokes.size)
    }

    @Test
    fun menuAndMergePicksReportTheirTaps() {
        val (view, session, host) = setup()
        val menu = geometry(view, "b").menu!!
        tap(view, menu.centerX, menu.centerY, MotionEvent.TOOL_TYPE_STYLUS)
        assertEquals(listOf("b"), host!!.menus)
        view.sectionMergePicking = true
        val pick = sectionChrome(sectionBands(session.document).first { it.id == "a" }, sectionView(view, session.document), mergePicking = true)
        tap(view, pick.title!!.centerX, pick.title!!.centerY)
        assertEquals(listOf("a"), host.picks)
        assertEquals(0, session.document.strokes.size)
    }

    @Test
    fun theStylusOnTheTitleAreaWritesTheTitleInk() {
        val (view, session, host) = setup()
        val title = geometry(view, "a").title!!
        val script = script()
        val tool = MotionEvent.TOOL_TYPE_STYLUS
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, title.left + 10f, title.centerY, tool))
        for (i in 1..6) view.onTouchEvent(script.one(MotionEvent.ACTION_MOVE, title.left + 10f + i * 12f, title.centerY + (i % 2) * 3f, tool))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, title.left + 90f, title.centerY, tool))
        assertEquals(1, session.document.strokes.size)
        assertTrue(host!!.titles.isEmpty())
    }

    @Test
    fun aFingerOnTheTitleOpensTheTitleEditorOnlyWhenItDoesNotDraw() {
        val (view, session, host) = setup()
        val title = geometry(view, "a").title!!
        // A finger that draws (no stylus seen, not panning): the tap goes to the ink, not to the title.
        tap(view, title.centerX, title.centerY)
        assertTrue(host!!.titles.isEmpty())
        // Once the pen was seen the finger navigates: the same tap edits the title and draws nothing.
        val before = session.document.strokes.size
        val script = script()
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, 300f, 600f, MotionEvent.TOOL_TYPE_STYLUS))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, 300f, 600f, MotionEvent.TOOL_TYPE_STYLUS))
        val strokes = session.document.strokes.size
        tap(view, title.centerX, title.centerY)
        assertEquals(listOf("a"), host.titles)
        assertEquals(strokes, session.document.strokes.size)
        assertTrue(strokes >= before)
    }

    @Test
    fun draggingTheHeightBarResizesOnceOnLift() {
        val (view, session, host) = setup()
        val bar = geometry(view, "a").heightBar!!
        val doc = session.document
        drag(view, bar.centerX to bar.centerY, bar.centerX to bar.centerY + 40f)
        assertEquals(1, host!!.resized.size)
        val (id, end) = host.resized.single()
        assertEquals("a", id)
        // 40 screen px at scale 0.5 are 80 sheet px: the body ends at (900 + 80) / 1800 of the sheet.
        assertEquals((0.5 * doc.sourceHeight + 80.0) / doc.sourceHeight, end, 1e-3)
        // The guide followed the drag through the host.
        assertTrue(host.guides.isNotEmpty())
        assertEquals(0, session.document.strokes.size)
    }

    @Test
    fun draggingAWidthEdgeReportsTheClampedEdgesOnLift() {
        val (view, session, host) = setup()
        val g = geometry(view, "a")
        val y = g.header.centerY
        drag(view, g.header.left + 1f to y, g.header.left + 120f to y)
        val (id, left, right) = host!!.edges.single()
        assertEquals("a", id)
        // The finger moved 119 screen px: 238 sheet px at scale 0.5.
        assertEquals(119f / 0.5 / 900.0, left, 0.02)
        assertEquals(1.0, right, 1e-9)
        assertEquals(0, session.document.strokes.size)
        // A drag beyond the minimum span stops at the minimum.
        host.edges.clear()
        drag(view, g.header.left + 1f to y, w.toFloat() to y)
        assertEquals(1.0 - ch.fasrv.fanotes.ink.SUBSECTION_WIDTH_MIN, host.edges.single().second, 1e-9)
    }

    @Test
    fun theGripDropsTheHeaderWhereTheFingerLifts() {
        val (view, _, host) = setup()
        val grip = geometry(view, "b").grip!!
        drag(view, grip.centerX to grip.centerY, grip.centerX to 200f)
        val (id, pointerY, topY) = host!!.dragged.single()
        assertEquals("b", id)
        // The pointer lifted at screen y 200 = sheet y 400 of 1800; the header top moved by the same 250 px up.
        assertEquals(400.0 / 1800.0, pointerY, 1e-3)
        assertEquals((0.5 * 1800.0 + (400.0 - (grip.centerY / 0.5))) / 1800.0, topY, 1e-3)
    }

    @Test
    fun placingTakesTheTapAnywhereAndReportsTheNormalizedY() {
        val (view, session, host) = setup()
        view.sectionPlacing = SectionPlacing.TOP
        tap(view, 200f, 400f)
        val (y, nested) = host!!.placed.single()
        assertEquals(400.0 / 0.5 / 1800.0, y, 1e-3)
        assertEquals(false, nested)
        assertEquals(null, view.sectionPlacing)
        assertEquals(0, session.document.strokes.size)
        view.sectionPlacing = SectionPlacing.SUB
        // Even on a chrome spot: placing wins.
        val arrow = geometry(view, "a").arrow
        tap(view, arrow.centerX, arrow.centerY)
        assertEquals(true, host.placed.last().second)
        assertTrue(host.toggled.isEmpty())
    }

    @Test
    fun aSecondFingerCancelsTheChromeGesture() {
        val (view, session, host) = setup()
        val arrow = geometry(view, "a").arrow
        val script = script()
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, arrow.centerX, arrow.centerY))
        view.onTouchEvent(script.two(MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), arrow.centerX, arrow.centerY, 300f, 500f))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, arrow.centerX, arrow.centerY))
        assertTrue(host!!.toggled.isEmpty())
        assertEquals(0, session.document.strokes.size)
    }

    @Test
    fun withoutAHostNothingChanges() {
        val withSections = setup(host = null)
        val plain = setup(host = null, document = SectionFixtures.base())
        val arrow = geometry(withSections.first, "a").arrow
        tap(withSections.first, arrow.centerX, arrow.centerY)
        tap(plain.first, arrow.centerX, arrow.centerY)
        // The tap is a plain ink tap on both sheets: the same result with or without sections.
        assertEquals(plain.second.document.strokes.size, withSections.second.document.strokes.size)
        // A host that says it is not enabled (PDF, read only) is ignored the same way.
        val off = setup(host = Host(sectionsEnabled = false))
        tap(off.first, arrow.centerX, arrow.centerY)
        assertTrue(off.third!!.toggled.isEmpty())
        assertEquals(plain.second.document.strokes.size, off.second.document.strokes.size)
    }

    @Test
    fun aReadOnlyViewNeverCallsTheHost() {
        val (view, _, host) = setup()
        view.readOnly = true
        val arrow = geometry(view, "a").arrow
        tap(view, arrow.centerX, arrow.centerY)
        view.sectionPlacing = SectionPlacing.TOP
        tap(view, 100f, 300f)
        assertTrue(host!!.toggled.isEmpty() && host.placed.isEmpty())
    }

    @Test
    fun theViewDrawsBandsChromeAndGuidesWithoutError() {
        val (view, _, _) = setup(document = SectionFixtures.collapsedWithInk())
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        // The band is tinted: a pixel in its header differs from paper below it.
        val band = sectionBands(view.session.document).single()
        val y = ((band.top + band.bodyTop) / 2 * 0.5).toInt()
        assertTrue(bitmap.getPixel(w / 2, y) != bitmap.getPixel(w / 2, y + 120))
        view.sectionMergePicking = true
        view.sectionPicks = listOf(band.id)
        view.draw(Canvas(bitmap))
        view.sectionMergePicking = false
        view.sectionPlacing = SectionPlacing.SUB
        tap(view, 100f, 300f)
        view.draw(Canvas(bitmap))
    }

    private val pen = MotionEvent.TOOL_TYPE_STYLUS

    private fun penTap(view: CompanionInkView) {
        val script = script()
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, 300f, 600f, pen))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, 300f, 600f, pen))
        // The palm window after the pen has passed once the next script starts.
        clock += 10_000
    }

    @Test
    fun aPenStrokeBesideTheHeightBarDrawsInkAndATouchOnTheBarDoesNot() {
        val (view, session, host) = setup()
        val g = geometry(view, "a")
        val bar = g.heightBar!!
        val d = view.resources.displayMetrics.density
        // The bar is 48 x 16 dp (times the header's size unit): 12 dp above its centre is outside it.
        assertEquals(16f * d * g.unit, bar.bottom - bar.top, 0.01f)
        val y = bar.centerY - 12f * d
        val script = script()
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, bar.centerX, y, pen))
        for (i in 1..6) view.onTouchEvent(script.one(MotionEvent.ACTION_MOVE, bar.centerX + i * 12f, y + (i % 2) * 3f, pen))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, bar.centerX + 80f, y, pen))
        assertEquals(1, session.document.strokes.size)
        assertTrue(host!!.resized.isEmpty())
    }

    @Test
    fun aNavigatingFingerQuicklyDraggingTheGripPansInsteadOfDraggingTheSection() {
        val (view, session, host) = setup()
        penTap(view)
        val grip = geometry(view, "b").grip!!
        val top = view.pageTop
        val strokes = session.document.strokes.size
        drag(view, grip.centerX to grip.centerY, grip.centerX to grip.centerY - 60f)
        assertTrue(host!!.dragged.isEmpty())
        assertTrue("the sheet moved: ${view.pageTop} from $top", view.pageTop > top)
        assertEquals(strokes, session.document.strokes.size)
    }

    @Test
    fun aNavigatingFingerHoldingTheGripFirstDragsTheSection() {
        val (view, _, host) = setup()
        penTap(view)
        val grip = geometry(view, "b").grip!!
        val script = script()
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, grip.centerX, grip.centerY))
        script.time += 400
        for (step in 1..10) view.onTouchEvent(script.one(MotionEvent.ACTION_MOVE, grip.centerX, grip.centerY - step * 10f))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, grip.centerX, grip.centerY - 100f))
        assertEquals(1, host!!.dragged.size)
    }

    @Test
    fun aFingerScrollingWhilePlacingPansAndKeepsPlacingArmedAndATapPlaces() {
        val (view, _, host) = setup()
        view.sectionPlacing = SectionPlacing.TOP
        val top = view.pageTop
        drag(view, 200f to 500f, 200f to 440f)
        assertTrue(host!!.placed.isEmpty())
        assertEquals(SectionPlacing.TOP, view.sectionPlacing)
        assertTrue(view.pageTop > top)
        tap(view, 200f, 300f)
        assertEquals(1, host.placed.size)
    }

    @Test
    fun aPenGestureIgnoresAPalmThatLandsBesideIt() {
        val (view, _, host) = setup()
        val grip = geometry(view, "b").grip!!
        val script = script()
        fun event(action: Int, ys: FloatArray, xs: FloatArray, tools: IntArray): MotionEvent {
            val props = Array(xs.size) { i -> MotionEvent.PointerProperties().apply { id = i; toolType = tools[i] } }
            val coords = Array(xs.size) { i -> MotionEvent.PointerCoords().apply { x = xs[i]; y = ys[i]; pressure = 0.6f; size = 0.1f } }
            script.time += 8
            return MotionEvent.obtain(script.time - 100, script.time, action, xs.size, props, coords, 0, 0, 1f, 1f, 0, 0, 0, 0)
        }
        view.onTouchEvent(event(MotionEvent.ACTION_DOWN, floatArrayOf(grip.centerY), floatArrayOf(grip.centerX), intArrayOf(pen)))
        view.onTouchEvent(event(MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), floatArrayOf(grip.centerY - 20f, 700f), floatArrayOf(grip.centerX, 300f), intArrayOf(pen, MotionEvent.TOOL_TYPE_FINGER)))
        for (step in 1..6) view.onTouchEvent(event(MotionEvent.ACTION_MOVE, floatArrayOf(grip.centerY - 20f - step * 10f, 700f), floatArrayOf(grip.centerX, 300f), intArrayOf(pen, MotionEvent.TOOL_TYPE_FINGER)))
        view.onTouchEvent(event(MotionEvent.ACTION_POINTER_UP, floatArrayOf(grip.centerY - 80f, 700f), floatArrayOf(grip.centerX, 300f), intArrayOf(pen, MotionEvent.TOOL_TYPE_FINGER)))
        assertEquals(1, host!!.dragged.size)
    }

    @Test
    fun aDocumentChangedFromAMenuRepaintsTheView() {
        val (view, session, _) = setup()
        view.syncFromSession()
        shadowOf(view).clearWasInvalidated()
        val doc = session.document
        session.updateDocument(doc.copy(updatedAt = "2026-12-02T08:00:00.000Z"))
        view.syncFromSession()
        assertTrue(shadowOf(view).wasInvalidated())
    }

    @Test
    fun aReadOnlyViewWithoutAHostStillShowsTheBands() {
        val (view, _, _) = setup(host = null, document = SectionFixtures.collapsedWithInk())
        view.readOnly = true
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val band = sectionBands(view.session.document).single()
        val y = ((band.top + band.bodyTop) / 2 * 0.5).toInt()
        assertTrue(bitmap.getPixel(w / 2, y) != bitmap.getPixel(w / 2, y + 120))
        // No chrome, no gestures: a tap on the arrow spot calls nothing and changes no section.
        val arrow = sectionChrome(band, sectionView(view, view.session.document)).arrow
        tap(view, arrow.centerX, arrow.centerY)
        assertEquals(1, view.session.document.strokes.size)
    }

    @Test
    fun theViewTellsAboutFinishedPenStrokesOnly() {
        val (view, session, _) = setup(document = SectionFixtures.base())
        val seen = ArrayList<ch.fasrv.fanotes.ink.InkStroke>()
        view.onPenStroke = { seen += it }
        val script = script()
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, 100f, 300f, pen))
        for (i in 1..6) view.onTouchEvent(script.one(MotionEvent.ACTION_MOVE, 100f + i * 12f, 300f + (i % 2) * 3f, pen))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, 180f, 300f, pen))
        assertEquals(1, seen.size)
        assertTrue(session.document.strokes.last() === seen.single())
    }
}
