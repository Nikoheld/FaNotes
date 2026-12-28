package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.MotionEvent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.insertSection
import ch.fasrv.fanotes.ink.moveSectionHeaderWithPictures
import ch.fasrv.fanotes.ink.removeSection
import ch.fasrv.fanotes.ink.reorderSectionWithPictures
import ch.fasrv.fanotes.ink.resizeSectionBodyWithPictures
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.toggleSection
import ch.fasrv.fanotes.ink.withSections
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ErrorCollector
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * When the sheet changes together with the ink (a section folded, moved, resized, a grow, an undo of one of these), the
 * tiled view shows what a view shows that never held a tile: no ink left where it was, none missing where it is now.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class InkTilesSheetChangeTest {
    private val w = 720
    private val h = 1280

    /** Every way and side that shows the wrong ink is listed, not only the first. */
    @get:Rule
    val faults = ErrorCollector()

    @Before
    fun setUp() = AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())

    private fun line(y: Double, x: Double = 180.0, height: Double = HEIGHT) =
        InkStroke(List(30) { i -> StrokePoint((x + i * 9.0) / 900.0, y / height, i * 8.0, 0.6, 0.0, 0.0, "pen") }, 6.0, false, "#202333")

    /** Section a (header 100..180) with ink at 700, section b (header 900..980) with ink at 1200, ink above both. */
    private fun page(): InkDocument = withSections(
        InkDocument("T", "lines", 900.0, HEIGHT, listOf(line(40.0), line(700.0), line(1200.0, x = 360.0)), DATE, DATE),
        listOf(InkSection("a", 100.0 / HEIGHT, 180.0 / HEIGHT), InkSection("b", 900.0 / HEIGHT, 980.0 / HEIGHT)),
    )

    private class Shown(val session: InkSession, val view: CompanionInkView)

    private fun open(document: InkDocument): Shown {
        val session = InkSession(document)
        val view = inkView(session, w, h)
        shot(view)
        return Shown(session, view)
    }

    private fun shot(view: CompanionInkView): Bitmap {
        awaitTiles(view)
        return frame(view)
    }

    private fun frame(view: CompanionInkView): Bitmap {
        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(out))
        return out
    }

    private fun light(pixel: Int) = Color.red(pixel) + Color.green(pixel) + Color.blue(pixel)

    /** Whether [bitmap] is about as dark as [level] somewhere within [reach] px of ([x], [y]). */
    private fun darkNear(bitmap: Bitmap, x: Int, y: Int, reach: Int, level: Int): Boolean {
        for (ny in maxOf(0, y - reach)..minOf(h - 1, y + reach)) for (nx in maxOf(0, x - reach)..minOf(w - 1, x + reach)) {
            if (light(bitmap.getPixel(nx, ny)) <= level + FAINT) return true
        }
        return false
    }

    /**
     * Pixels of [shown] that are clearly darker (ink left over) and clearly lighter (ink missing) than in [fresh].
     * [reach] px of play only for a frame that shows tiles of another scale, whose edges are resampled.
     */
    private fun assertSame(label: String, fresh: Bitmap, shown: Bitmap, reach: Int = 0) {
        var leftOver = 0
        var missing = 0
        for (y in 0 until h) for (x in 0 until w) {
            val now = light(shown.getPixel(x, y))
            val right = light(fresh.getPixel(x, y))
            if (now - right < -FAINT) {
                if (reach == 0 || !darkNear(fresh, x, y, reach, now)) leftOver++
            } else if (now - right > FAINT) {
                if (reach == 0 || !darkNear(shown, x, y, reach, right)) missing++
            }
        }
        faults.checkSucceeds { assertEquals("$label: pixels of ink left over / missing against a fresh view", "0 / 0", "$leftOver / $missing") }
    }

    /** What the view shows now against the same view, at the same camera, after it dropped every tile. */
    private fun Shown.assertFresh(label: String) {
        val now = shot(view)
        view.tiles.release()
        val fresh = shot(view)
        assertTrue("$label: the fresh view shows ink", inked(fresh) > 100)
        assertSame(label, fresh, now)
    }

    private fun inked(bitmap: Bitmap): Int {
        var count = 0
        for (y in 0 until h step 2) for (x in 0 until w step 2) if (light(bitmap.getPixel(x, y)) < 300) count++
        return count
    }

    private fun Shown.put(next: InkDocument) {
        assertNotEquals("the edit changed the page", session.document, next)
        session.updateDocument(next)
        view.syncFromSession()
    }

    private fun Shown.undo() {
        assertTrue(session.undo())
        view.syncFromSession()
    }

    private fun Shown.redo() {
        assertTrue(session.redo())
        view.syncFromSession()
    }

    /** [edit] on [before], then undo and redo, each shown like a fresh view. */
    private fun editUndoRedo(label: String, before: InkDocument, edit: (InkDocument) -> InkDocument) {
        val shown = open(before)
        shown.put(edit(before))
        shown.assertFresh(label)
        shown.undo()
        shown.assertFresh("undo of $label")
        shown.redo()
        shown.assertFresh("redo of $label")
    }

    /**
     * One stroke under section b's header or in a's body, nothing else: with more ink around, the tiles redrawn for it
     * can cover the old spot by chance. A view tile shows 640 sheet px here, and [y] lies close to such a border.
     */
    private fun lone(y: Double): InkDocument = withSections(
        InkDocument("T", "lines", 900.0, HEIGHT, listOf(line(y)), DATE, DATE),
        listOf(InkSection("a", 100.0 / HEIGHT, 180.0 / HEIGHT), InkSection("b", 900.0 / HEIGHT, 980.0 / HEIGHT)),
    )

    @Test
    fun foldingAwayTheOnlyInkLeavesNothingOnTheScreen() {
        val before = withSections(
            InkDocument("T", "lines", 900.0, HEIGHT, listOf(line(1400.0)), DATE, DATE),
            listOf(InkSection("a", 360.0 / HEIGHT, 440.0 / HEIGHT), InkSection("b", 1500.0 / HEIGHT, 1580.0 / HEIGHT)),
        )
        val shown = open(before)
        shown.put(toggleSection(before, "a"))
        val now = shot(shown.view)
        val fresh = shot(open(shown.session.document).view)
        assertSame("fold", fresh, now)
    }

    @Test
    fun fold() {
        editUndoRedo("fold", page()) { toggleSection(it, "a") }
        editUndoRedo("fold, one stroke", lone(1320.0)) { toggleSection(it, "a") }
    }

    @Test
    fun unfold() {
        editUndoRedo("unfold", toggleSection(page(), "a")) { toggleSection(it, "a") }
        editUndoRedo("unfold, one stroke", toggleSection(lone(1320.0), "a")) { toggleSection(it, "a") }
    }

    /** A move keeps the sheet's height; checked so that it stays right in both directions. */
    @Test
    fun moveASection() {
        editUndoRedo("move b above a", page()) { reorderSectionWithPictures(it, "b", 0).document }
        editUndoRedo("move a below b", page()) { reorderSectionWithPictures(it, "a", 1).document }
    }

    @Test
    fun insertASection() {
        editUndoRedo("insert", page()) { insertSection(it, 600.0 / HEIGHT) }
        editUndoRedo("insert, one stroke", lone(634.0)) { insertSection(it, 300.0 / HEIGHT) }
    }

    @Test
    fun removeAFoldedSection() {
        editUndoRedo("remove", toggleSection(page(), "a")) { removeSection(it, "a") }
        editUndoRedo("remove, one stroke", toggleSection(lone(1320.0), "a")) { removeSection(it, "a") }
    }

    @Test
    fun changeABodyHeight() {
        editUndoRedo("taller", page()) { resizeSectionBodyWithPictures(it, "a", 300.0).document }
        editUndoRedo("taller, one stroke", lone(1240.0)) { resizeSectionBodyWithPictures(it, "a", 300.0).document }
        editUndoRedo("shorter", page()) { resizeSectionBodyWithPictures(it, "a", -150.0).document }
        editUndoRedo("shorter, one stroke", lone(1300.0)) { resizeSectionBodyWithPictures(it, "a", -150.0).document }
    }

    @Test
    fun dragAHeaderDownAndUp() {
        editUndoRedo("header down", page()) { moveSectionHeaderWithPictures(it, "b", 260.0).document }
        editUndoRedo("header down, one stroke", lone(1240.0)) { moveSectionHeaderWithPictures(it, "b", 260.0).document }
        editUndoRedo("header up", page()) { moveSectionHeaderWithPictures(it, "b", -120.0).document }
        editUndoRedo("header up, one stroke", lone(1300.0)) { moveSectionHeaderWithPictures(it, "b", -120.0).document }
    }

    /** With pictures on the sheet a section edit puts the page in place without an undo step (`InkSession.replace`). */
    @Test
    fun aSectionEditThatReplacesThePage() {
        for ((label, before) in listOf("fold" to lone(1320.0), "unfold" to toggleSection(lone(1320.0), "a"))) {
            val shown = open(before)
            shown.session.replace(toggleSection(before, "a"))
            shown.view.syncFromSession()
            shown.assertFresh("$label without an undo step")
        }
    }

    @Test
    fun zoomedInOnOneStroke() {
        val shown = open(lone(1320.0))
        shown.view.focusSheet(0f, 600f, 450f)
        shot(shown.view)
        shown.put(toggleSection(shown.session.document, "a"))
        shown.assertFresh("fold, zoomed in")
        shown.undo()
        shown.assertFresh("undo of the fold, zoomed in")
    }

    @Test
    fun zoomedInAndBackOut() {
        val shown = open(page())
        shown.view.focusSheet(0f, 300f, 450f)
        shot(shown.view)
        shown.put(toggleSection(shown.session.document, "a"))
        shown.assertFresh("fold, zoomed in")
        // Tiles of both zooms exist; the edit happens at one and is looked at in the other.
        shown.view.focusSheet(0f, 0f, 900f)
        shot(shown.view)
        shown.view.focusSheet(0f, 300f, 450f)
        shot(shown.view)
        shown.put(toggleSection(shown.session.document, "a"))
        shot(shown.view)
        shown.view.focusSheet(0f, 0f, 900f)
        shown.assertFresh("unfold zoomed in, seen zoomed out")
        shown.view.focusSheet(0f, 300f, 450f)
        shot(shown.view)
        shown.view.focusSheet(0f, 0f, 900f)
        shown.undo()
        shot(shown.view)
        shown.view.focusSheet(0f, 300f, 450f)
        shown.assertFresh("undo zoomed out, seen zoomed in")
    }

    @Test
    fun aNoteReadAgain() {
        val shown = open(page())
        shown.view.bindDocument(toggleSection(page(), "a"))
        shown.assertFresh("reload")
    }

    private fun Shown.write(x0: Float, y0: Float, x1: Float, y1: Float) {
        val pen = TouchScript()
        view.onTouchEvent(pen.one(MotionEvent.ACTION_DOWN, x0, y0, MotionEvent.TOOL_TYPE_STYLUS))
        for (i in 1..12) view.onTouchEvent(pen.one(MotionEvent.ACTION_MOVE, x0 + (x1 - x0) * i / 12, y0 + (y1 - y0) * i / 12, MotionEvent.TOOL_TYPE_STYLUS))
        view.onTouchEvent(pen.one(MotionEvent.ACTION_UP, x1, y1, MotionEvent.TOOL_TYPE_STYLUS))
    }

    /** Pen strokes that grow the page at one side. */
    private enum class Side(val x0: Float, val y0: Float, val x1: Float, val y1: Float) {
        LEFT(60f, 300f, 4f, 340f),
        TOP(300f, 60f, 360f, 4f),
        RIGHT(660f, 300f, 716f, 340f),
        BOTTOM(300f, 1220f, 360f, 1276f),
    }

    private fun Shown.grow(side: Side) {
        val before = session.document
        write(side.x0, side.y0, side.x1, side.y1)
        val after = session.document
        assertTrue("$side grew", after.sourceWidth > before.sourceWidth || after.sourceHeight > before.sourceHeight)
    }

    /** [page] cut off below the view for the bottom, so the pen reaches its edge. */
    private fun growable(side: Side): InkDocument {
        if (side != Side.BOTTOM) return page()
        val short = 1600.0
        return InkDocument("T", "lines", 900.0, short, listOf(line(40.0, height = short), line(700.0, height = short), line(1200.0, x = 360.0, height = short)), DATE, DATE)
    }

    @Test
    fun growAtEachSideThenUndoAndRedo() {
        for (side in Side.entries) {
            val shown = open(growable(side))
            shown.grow(side)
            shown.assertFresh("grow $side")
            shown.undo()
            shown.assertFresh("undo of grow $side")
            shown.redo()
            shown.assertFresh("redo of grow $side")
        }
    }

    /** Undoing the section edit under a grow puts the smaller sheet back: its tiles are from before the grow. */
    @Test
    fun undoASectionEditFromUnderAGrow() {
        for (side in Side.entries) {
            val shown = open(growable(side))
            val start = shown.session.document
            val sectioned = if (sectionsOf(start).isEmpty()) withSections(start, listOf(InkSection("a", 0.05, 0.1), InkSection("b", 0.6, 0.65))) else start
            shown.put(insertSection(sectioned, 300.0 / sectioned.sourceHeight))
            shot(shown.view)
            shown.grow(side)
            shot(shown.view)
            shown.undo()
            shot(shown.view)
            shown.undo()
            shown.assertFresh("undo of the insert after a grow $side")
            shown.redo()
            shown.assertFresh("redo of the insert, $side")
            shown.redo()
            shown.assertFresh("redo of the stroke, $side")
        }
    }

    /** The sheet grows, shrinks back by undo, and grows the same way again: the tiles of the first grow are old. */
    @Test
    fun growTwiceTheSameWayWithOtherInkBetween() {
        for (side in Side.entries) {
            val shown = open(growable(side))
            shown.put(insertSection(shown.session.document, 300.0 / shown.session.document.sourceHeight))
            shot(shown.view)
            shown.grow(side)
            shot(shown.view)
            shown.undo()
            shot(shown.view)
            shown.undo()
            // The view kept the pan of the grow; back to the corner, where the pen reaches the edges.
            shown.view.focusSheet(0f, 0f, 900f)
            shot(shown.view)
            // Ink written while the sheet is small, far from where it grows.
            shown.write(200f, 620f, 420f, 660f)
            shot(shown.view)
            val small = shown.session.document
            shown.grow(side)
            assertTrue(shown.session.document.sourceWidth > small.sourceWidth || shown.session.document.sourceHeight > small.sourceHeight)
            shown.assertFresh("second grow $side")
        }
    }

    /**
     * A stroke whose tiles are not drawn yet lies over the old tiles. When the next stroke grows the sheet, it has to
     * stay where it was written.
     */
    @Test
    fun aStrokeStillOverTheTilesStaysPutWhenTheSheetGrows() {
        for (side in listOf(Side.BOTTOM, Side.RIGHT)) {
            val shown = open(growable(side))
            shown.write(200f, 500f, 420f, 520f)
            shown.view.draw(Canvas(Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)))
            shown.grow(side)
            // No tile has reached the view since the first stroke: the main looper has not run.
            val first = frame(shown.view)
            assertTrue("both strokes are over the tiles", shown.view.tiles.pendingStrokes.size == 2)
            // A wider sheet is shown at another scale: the old tiles are resampled for this frame.
            assertSame("first frame after the grow $side", shot(shown.view), first, reach = if (side == Side.RIGHT) 2 else 0)
        }
    }

    private companion object {
        const val HEIGHT = 3600.0
        const val DATE = "2026-12-01T08:00:00.000Z"
        /** A step of anti-aliasing (three channels summed); ink against paper is several hundred. */
        const val FAINT = 120
    }
}
