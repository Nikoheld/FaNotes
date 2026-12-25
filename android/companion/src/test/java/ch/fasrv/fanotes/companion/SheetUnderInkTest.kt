package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.SheetImagePlacement
import ch.fasrv.fanotes.desk.WorksheetPageSpec
import ch.fasrv.fanotes.desk.layoutWorksheetPages
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.normalizedToScreen
import ch.fasrv.fanotes.ink.preparePdfInkEdit
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.sheetPoint
import ch.fasrv.fanotes.json.JsonValue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Kanti+ does not draw the sheets of a note (worksheets, placed pictures), but the tablet and the desktop lay them out
 * from the page's width and corner. Writing in Kanti+ must therefore not move either under the ink.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SheetUnderInkTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val app = ApplicationProvider.getApplicationContext<Application>()
    private lateinit var fixture: ReaderFixture

    @Before fun setUp() { AppLanguage.install(app); fixture = ReaderFixture(app) }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun settle(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(5) }
        assertTrue("timed out: $what", done())
    }

    private fun picture() = fixture.write(
        ".fanotes/worksheets/bild.json",
        """{"schemaVersion":1,"id":"bild","title":"Bild","kind":"image","mimeType":"image/png","sourceRelativePath":".fanotes/worksheets/bild.png","placement":{"x":0.2,"y":0.3,"width":0.5},"aspect":1.0}""",
    )

    private fun open(markdown: String = BOTH_SHEETS, document: InkDocument = SectionFixtures.base(listOf(SectionFixtures.stroke(0.5)))): NoteEditorController {
        fixture.writeInkNote("A", markdown, document)
        return fixture.open(fixture.model(), "A.md")
    }

    private fun inkView(view: View): CompanionInkView? = view as? CompanionInkView
        ?: (view as? ViewGroup)?.let { group -> (0 until group.childCount).firstNotNullOfOrNull { inkView(group.getChildAt(it)) } }

    /** The open note's sheet as the app shows it. */
    private fun show(editor: NoteEditorController): CompanionInkView {
        compose.setContent { CompanionTheme(themeId = "system", systemDark = false) { MarkdownInkPane(editor, InkTools(), Modifier.fillMaxSize()) } }
        compose.waitForIdle()
        return inkView(compose.activity.window.decorView)!!
    }

    /** A pen gesture through [spots] in view px, joined by samples a few px apart; the samples sent. */
    private fun write(view: CompanionInkView, vararg spots: Pair<Float, Float>): List<Pair<Float, Float>> {
        val samples = ArrayList<Pair<Float, Float>>()
        samples += spots.first()
        for ((from, to) in spots.toList().zipWithNext()) {
            val steps = (maxOf(kotlin.math.abs(to.first - from.first), kotlin.math.abs(to.second - from.second)) / 8f).toInt().coerceAtLeast(1)
            for (i in 1..steps) samples += (from.first + (to.first - from.first) * i / steps) to (from.second + (to.second - from.second) * i / steps)
        }
        fun send(action: Int, at: Pair<Float, Float>) {
            val now = SystemClock.uptimeMillis()
            val event = MotionEvent.obtain(now, now, action, 1,
                arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_STYLUS }),
                arrayOf(MotionEvent.PointerCoords().apply { x = at.first; y = at.second; pressure = 0.5f }), 0, 0, 1f, 1f, 0, 0, 0, 0)
            view.onTouchEvent(event)
            event.recycle()
        }
        send(MotionEvent.ACTION_DOWN, samples.first())
        samples.drop(1).forEach { send(MotionEvent.ACTION_MOVE, it) }
        send(MotionEvent.ACTION_UP, samples.last())
        return samples + samples.last()
    }

    /**
     * Where the two sheets lie relative to the note's first stroke, laid out as the tablet lays them out (core). The
     * typed text above them ends a fixed height below the page's corner.
     */
    private fun sheetsUnderInk(document: InkDocument): List<Double> {
        val placed = layoutWorksheetPages(
            document.sourceWidth, document.originY + 120.0,
            listOf(WorksheetPageSpec("blatt", 1, 1.4), WorksheetPageSpec("bild", 1, 1.0, SheetImagePlacement(0.2, 0.3, 0.5))),
        )
        assertEquals(2, placed.size)
        val ink = document.strokes.first()
        val x = ink.x(0) * document.sourceWidth
        val y = ink.y(0) * document.sourceHeight
        return placed.flatMap { listOf(it.left - x, it.top - y, it.width, it.height) }
    }

    private fun assertSheetsStayed(before: List<Double>, document: InkDocument) =
        sheetsUnderInk(document).forEachIndexed { index, value -> assertEquals("sheet value $index moved under the ink", before[index], value, 0.1) }

    /** [stroke] holds exactly [samples], at the page px they were drawn at. */
    private fun assertStored(view: CompanionInkView, stroke: InkStroke, samples: List<Pair<Float, Float>>) {
        val document = view.session.document
        val scale = view.width / document.sourceWidth
        assertEquals("no sample is lost", samples.size, stroke.pointCount)
        samples.forEachIndexed { index, (x, y) ->
            assertEquals("x of sample $index", x / scale, stroke.x(index) * document.sourceWidth, 0.5)
            assertEquals("y of sample $index", y / scale, stroke.y(index) * document.sourceHeight, 0.5)
        }
    }

    /** One stroke starting at each of [spots] (view fractions from the edge, in px) leaves page and sheets alone. */
    private fun atTheEdge(spots: (w: Float, h: Float) -> List<Pair<Pair<Float, Float>, Pair<Float, Float>>>) {
        picture()
        val view = show(open())
        val session = view.session
        val before = sheetsUnderInk(session.document)
        for ((from, to) in spots(view.width.toFloat(), view.height.toFloat())) {
            val count = session.document.strokes.size
            val samples = write(view, from, to)
            assertEquals(count + 1, session.document.strokes.size)
            assertStored(view, session.document.strokes.last(), samples)
            assertEquals(SectionFixtures.W, session.document.sourceWidth, 0.0)
            assertEquals(0.0, session.document.originX, 0.0)
            assertEquals(0.0, session.document.originY, 0.0)
            assertSheetsStayed(before, session.document)
        }
        // Undo and redo take the strokes back and forth without moving anything.
        repeat(3) { session.undo() }
        repeat(3) { session.redo() }
        assertSheetsStayed(before, session.document)
    }

    @Test
    fun aStrokeAtTheLeftEdge() = atTheEdge { _, h -> listOf((2f to h * 0.5f) to (26f to h * 0.5f)) }

    @Test
    fun aStrokeAtTheRightEdge() = atTheEdge { w, h -> listOf((w - 2f to h * 0.5f) to (w - 26f to h * 0.5f)) }

    @Test
    fun aStrokeAtTheTopEdge() = atTheEdge { w, _ -> listOf((w * 0.5f to 2f) to (w * 0.5f + 24f to 8f)) }

    @Test
    fun aStrokeInEachCorner() = atTheEdge { w, h ->
        listOf(
            (2f to 2f) to (20f to 16f), (w - 2f to 2f) to (w - 20f to 16f),
            (2f to h - 2f) to (20f to h - 16f), (w - 2f to h - 2f) to (w - 20f to h - 16f),
        )
    }

    @Test
    fun aStrokeUpToTheTopOfThePageKeepsEveryPoint() = atTheEdge { w, _ -> listOf((w * 0.5f to 64f) to (w * 0.5f to 2f)) }

    /** Past the edge of the view there is no paper: the stroke ends on the edge and starts again where the pen returns. */
    @Test
    fun aStrokeOffThePaperEndsOnItsEdge() {
        picture()
        val view = show(open())
        val session = view.session
        val before = sheetsUnderInk(session.document)
        val w = view.width.toFloat()
        val h = view.height.toFloat()
        val scale = w / SectionFixtures.W
        // (start, out past one edge, back) and the edge's page coordinate with its axis. No sample falls on the edge itself.
        val turns = listOf(
            Triple(listOf(w * 0.5f to 40f, w * 0.5f to -42f, w * 0.5f + 16f to -42f, w * 0.5f + 16f to 40f), false, 0.0),
            Triple(listOf(40f to h * 0.5f, -42f to h * 0.5f, -42f to h * 0.5f + 16f, 40f to h * 0.5f + 16f), true, 0.0),
            Triple(listOf(w - 40f to h * 0.4f, w + 42f to h * 0.4f, w + 42f to h * 0.4f + 16f, w - 40f to h * 0.4f + 16f), true, SectionFixtures.W),
        )
        for ((spots, sideways, edge) in turns) {
            val count = session.document.strokes.size
            write(view, *spots.toTypedArray())
            val document = session.document
            assertEquals("out and back: two strokes", count + 2, document.strokes.size)
            val out = document.strokes[count]
            val back = document.strokes[count + 1]
            fun across(stroke: InkStroke, i: Int) = if (sideways) stroke.x(i) * document.sourceWidth else stroke.y(i) * document.sourceHeight
            fun along(stroke: InkStroke, i: Int) = if (sideways) stroke.y(i) * document.sourceHeight else stroke.x(i) * document.sourceWidth
            val start = spots.first()
            val end = spots.last()
            assertEquals(edge, across(out, out.pointCount - 1), 0.5)
            assertEquals(edge, across(back, 0), 0.5)
            assertEquals((if (sideways) start.second else start.first) / scale, along(out, out.pointCount - 1), 0.5)
            assertEquals((if (sideways) end.second else end.first) / scale, along(back, 0), 0.5)
            for (stroke in listOf(out, back)) {
                assertEquals("nothing runs along the edge", 1, (0 until stroke.pointCount).count { kotlin.math.abs(across(stroke, it) - edge) < 0.5 })
            }
            assertSheetsStayed(before, document)
        }
    }

    @Test
    fun aSheetWhosePictureHasNotArrivedCounts() {
        val view = show(open("# A\n\n<!-- fanotes-worksheet:blatt -->\n"))
        write(view, 2f to view.height * 0.5f, 26f to view.height * 0.5f)
        assertEquals(SectionFixtures.W, view.session.document.sourceWidth, 0.0)
        assertEquals(0.0, view.session.document.originX, 0.0)
    }

    @Test
    fun aNoteWithoutASheetGrowsAsBefore() {
        val view = show(open("# A\n"))
        write(view, 2f to view.height * 0.5f, 26f to view.height * 0.5f)
        assertTrue(view.session.document.sourceWidth > SectionFixtures.W)
        assertTrue(view.session.document.originX > 0.0)
    }

    @Test
    fun aTextBoxAtTheEdgeLeavesThePageAsItIs() {
        picture()
        val editor = open()
        editor.placeTextField(0.999, 0.001)
        assertEquals(SectionFixtures.W, editor.document!!.sourceWidth, 0.0)
        assertEquals(0.0, editor.document!!.originX + editor.document!!.originY, 0.0)
        assertEquals(1, editor.textFields.size)
    }

    /** A section edit moves ink, and the pictures under it with it; where one lies is only known from its record. */
    @Test
    fun aSectionEditWaitsForASheetThatHasNotArrived() {
        picture()
        val editor = open(document = SectionFixtures.twoSections())
        settle("pictures read") { editor.sectionWorkIdle || editor.sectionNotice != null }
        settle("loaded") { !editor.loading }
        repeat(20) { idle(); Thread.sleep(5) }
        val before = editor.document!!
        editor.placeSection(0.3, false)
        assertEquals(sectionsOf(before).map { it.id }, sectionsOf(editor.document!!).map { it.id })
        assertEquals(t(R.string.section_pictures_loading), editor.sectionNotice)

        fixture.write(".fanotes/worksheets/blatt.json", """{"schemaVersion":1,"id":"blatt","title":"Blatt","kind":"pdf"}""")
        editor.load()
        settle("read again") { !editor.loading && editor.sectionWorkIdle }
        editor.placeSection(0.3, false)
        assertEquals(sectionsOf(before).size + 1, sectionsOf(editor.document!!).size)
    }

    /** On a note a few screens long, 5 % of the page is far more than the room kept free above the ink. */
    @Test
    fun aStrokeUpwardsOnALongNoteIsKept() {
        val base = SectionFixtures.base(listOf(SectionFixtures.stroke(0.5)))
        val view = inkView(InkSession(base.copy(sourceHeight = base.sourceHeight * 4)), 800, 1280)
        val script = TouchScript()
        val spots = (0..20).map { 400f to 420f - it * 8f }
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, spots.first().first, spots.first().second, MotionEvent.TOOL_TYPE_STYLUS))
        for (spot in spots.drop(1)) view.onTouchEvent(script.one(MotionEvent.ACTION_MOVE, spot.first, spot.second, MotionEvent.TOOL_TYPE_STYLUS))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, spots.last().first, spots.last().second, MotionEvent.TOOL_TYPE_STYLUS))
        val stroke = view.session.document.strokes.last()
        assertTrue("kept ${stroke.pointCount} of ${spots.size}", stroke.pointCount >= spots.size)
    }

    /** The top rows of a PDF note's sheet are real paper: 5 % of ten pages is half of the first one. */
    @Test
    fun aStrokeNearTheTopOfAPdfNoteIsKept() {
        val setup = preparePdfInkEdit(newInkDocument("Skript", "blank", ""), JsonValue.Obj(), List(10) { PdfRenderedPage(595.0, 842.0) })
        val view = inkView(InkSession(setup.document).apply { fixedSheet = true }, 800, 1280)
        view.pageClip = setup.pages
        val page = setup.pages[0]
        view.focusSheet((page.left - 8).toFloat(), (page.top - 8).toFloat(), (page.width + 16).toFloat())
        val script = TouchScript()
        val spots = (0..40).map { i ->
            val (x, y) = page.sheetPoint(0.5, 0.7 - 0.6 * i / 40.0)
            val doc = view.session.document
            normalizedToScreen(x / doc.sourceWidth, y / doc.sourceHeight, view.shownCamera, 800f, doc.sourceWidth, doc.sourceHeight)
        }
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, spots.first().first, spots.first().second, MotionEvent.TOOL_TYPE_STYLUS))
        for (spot in spots.drop(1)) view.onTouchEvent(script.one(MotionEvent.ACTION_MOVE, spot.first, spot.second, MotionEvent.TOOL_TYPE_STYLUS))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, spots.last().first, spots.last().second, MotionEvent.TOOL_TYPE_STYLUS))
        val stroke = view.session.document.strokes.single()
        assertTrue("kept ${stroke.pointCount} of ${spots.size}", stroke.pointCount >= spots.size)
    }

    private companion object {
        const val BOTH_SHEETS = "# A\n\n<!-- fanotes-worksheet:blatt -->\n\n<!-- fanotes-worksheet:bild -->\n"
    }
}
