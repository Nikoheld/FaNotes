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
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.schulnetz.NotifyLink
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import java.time.Duration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** What is under the pen or the finger while something else happens: the stroke is saved, the page does not move. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PenStaysTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val app = ApplicationProvider.getApplicationContext<Application>()
    private lateinit var fixture: ReaderFixture

    @Before fun setUp() { AppLanguage.install(app); fixture = ReaderFixture(app) }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun advance(ms: Long) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
        repeat(8) { Thread.sleep(5); idle() }
    }

    private fun settle(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(5) }
        assertTrue("timed out: $what", done())
    }

    /** The model with the notes [names], `B` open and its sheet on screen. */
    private fun open(vararg names: String, tools: InkTools = InkTools()): CompanionModel {
        for (name in names) fixture.writeInkNote(name, "# $name\n", SectionFixtures.base(listOf(SectionFixtures.stroke(0.1))))
        val model = fixture.model()
        model.selectNav("notes")
        idle()
        model.openNote("B.md")
        settle("B shown") { model.editor?.loading == false }
        val editor = model.editor!!
        compose.setContent { CompanionTheme(themeId = "system", systemDark = false) { MarkdownInkPane(editor, tools, Modifier.fillMaxSize()) } }
        compose.waitForIdle()
        return model
    }

    private fun inkView(view: View = compose.activity.window.decorView): CompanionInkView? = view as? CompanionInkView
        ?: (view as? ViewGroup)?.let { group -> (0 until group.childCount).firstNotNullOfOrNull { inkView(group.getChildAt(it)) } }

    private fun pen(view: CompanionInkView, action: Int, x: Float, y: Float) {
        val now = SystemClock.uptimeMillis()
        val event = MotionEvent.obtain(now, now, action, 1,
            arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_STYLUS }),
            arrayOf(MotionEvent.PointerCoords().apply { this.x = x; this.y = y; pressure = 0.5f }), 0, 0, 1f, 1f, 0, 0, 0, 0)
        view.onTouchEvent(event)
        event.recycle()
    }

    /** The pen goes down and draws a short line, and stays down. */
    private fun penHeld(view: CompanionInkView) {
        pen(view, MotionEvent.ACTION_DOWN, view.width * 0.3f, view.height * 0.5f)
        for (i in 1..4) pen(view, MotionEvent.ACTION_MOVE, view.width * (0.3f + i * 0.02f), view.height * 0.5f)
    }

    private fun strokes(path: String) = NoteStore(DirectoryVault(fixture.vault.toPath())).readNote(path).document.strokes

    /** The pen goes on after the note is gone: nothing more arrives in it. */
    private fun lift(view: CompanionInkView) {
        pen(view, MotionEvent.ACTION_MOVE, view.width * 0.6f, view.height * 0.5f)
        pen(view, MotionEvent.ACTION_UP, view.width * 0.6f, view.height * 0.5f)
        repeat(20) { idle(); Thread.sleep(5) }
    }

    @Test
    fun aNotificationTappedUnderThePenKeepsTheStroke() {
        val model = open("B")
        val view = inkView()!!
        penHeld(view)
        model.applyNotify(NotifyLink("grade"))
        settle("left") { model.editor == null }
        lift(view)
        assertEquals(listOf(2, 5), strokes("B.md").map { it.points.size })
    }

    @Test
    fun backUnderThePenKeepsTheStroke() {
        val model = open("B")
        val view = inkView()!!
        penHeld(view)
        val closing = model.closeEditor()!!
        settle("closed") { closing.isCompleted }
        lift(view)
        assertEquals(listOf(2, 5), strokes("B.md").map { it.points.size })
    }

    @Test
    fun aNoteTakingOverUnderThePenKeepsTheStroke() {
        val model = open("A", "B")
        val first = model.editor!!
        val view = inkView()!!
        penHeld(view)
        model.openNote("A.md")
        settle("A shown") { model.editor !== first && model.editor?.loading == false }
        lift(view)
        assertEquals(listOf(2, 5), strokes("B.md").map { it.points.size })
        assertEquals(listOf(2), strokes("A.md").map { it.points.size })
    }

    @Test
    fun aSheetReadAnewIsTheOneWhoseStrokeIsKept() {
        val model = open("B")
        val editor = model.editor!!
        val old = inkView()!!
        val session = editor.session
        editor.load()
        settle("read again") { !editor.loading && editor.session !== session }
        compose.waitForIdle()
        val view = inkView()!!
        assertTrue("a new view for the new page", view !== old)
        penHeld(view)
        val closing = model.closeEditor()!!
        settle("closed") { closing.isCompleted }
        assertEquals(listOf(2, 5), strokes("B.md").map { it.points.size })
    }

    /** The page grows left, right or up under the pen: every sample is kept and lies where the pen was on the paper. */
    private fun atAGrowingEdge(from: (Float, Float) -> Pair<Float, Float>, to: (Float, Float) -> Pair<Float, Float>) {
        val base = SectionFixtures.base()
        val view = inkView(InkSession(base), 800, 1280)
        val scale = view.width / base.sourceWidth
        val (x0, y0) = from(800f, 1280f)
        val (x1, y1) = to(800f, 1280f)
        val spots = (0..8).map { x0 + (x1 - x0) * it / 8f to y0 + (y1 - y0) * it / 8f }
        val script = TouchScript()
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, spots.first().first, spots.first().second, MotionEvent.TOOL_TYPE_STYLUS))
        for (spot in spots.drop(1)) view.onTouchEvent(script.one(MotionEvent.ACTION_MOVE, spot.first, spot.second, MotionEvent.TOOL_TYPE_STYLUS))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, spots.last().first, spots.last().second, MotionEvent.TOOL_TYPE_STYLUS))
        val doc = view.session.document
        assertTrue("the page grew", doc.sourceWidth > base.sourceWidth || doc.originY > 0.0)
        val points = doc.strokes.single().points
        val samples = spots + spots.last()
        assertEquals("no sample is lost", samples.size, points.size)
        samples.zip(points).forEachIndexed { i, (spot, point) ->
            assertEquals("x of sample $i", spot.first / scale, point.x * doc.sourceWidth - doc.originX, 0.5)
            assertEquals("y of sample $i", spot.second / scale, point.y * doc.sourceHeight - doc.originY, 0.5)
        }
        assertEquals("the whole width shows again", 1f, view.shownCamera.zoom, 0.001f)
    }

    @Test
    fun aStrokeAtTheRightEdgeStaysUnderThePen() = atAGrowingEdge({ w, h -> w - 2f to h * 0.5f }, { w, h -> w - 34f to h * 0.5f })

    @Test
    fun aStrokeAtTheLeftEdgeStaysUnderThePen() = atAGrowingEdge({ _, h -> 2f to h * 0.5f }, { _, h -> 34f to h * 0.5f })

    @Test
    fun aStrokeAtTheTopEdgeStaysUnderThePen() = atAGrowingEdge({ w, _ -> w * 0.5f to 2f }, { w, _ -> w * 0.5f + 32f to 18f })

    /** A save fails while something is held on the sheet: the banner waits until it is let go. */
    private fun bannerWaits(tools: InkTools = InkTools(), prepare: (NoteEditorController) -> Unit = {}) {
        val model = open("B", tools = tools)
        val editor = model.editor!!
        val view = inkView()!!
        prepare(editor)
        editor.editText("# B\n\nMehr\n")
        assertTrue(fixture.vault.setWritable(false))
        try {
            pen(view, MotionEvent.ACTION_DOWN, view.width * 0.5f, view.height * 0.6f)
            pen(view, MotionEvent.ACTION_MOVE, view.width * 0.5f, view.height * 0.7f)
            advance(750)
            settle("the failed save") { editor.error != null }
            assertNull("a banner would move the page under the drag", editor.bannerError)
            pen(view, MotionEvent.ACTION_CANCEL, view.width * 0.5f, view.height * 0.7f)
            assertNotNull("once let go, the banner shows", editor.bannerError)
        } finally {
            fixture.vault.setWritable(true)
        }
    }

    @Test
    fun theBannerWaitsForADragInTextMode() = bannerWaits(InkTools(tool = "text"))

    @Test
    fun theBannerWaitsForASectionGesture() = bannerWaits { editor ->
        editor.beginSectionPlacing(false)
        compose.waitForIdle()
        assertNotNull(editor.sectionPlacing)
    }
}
