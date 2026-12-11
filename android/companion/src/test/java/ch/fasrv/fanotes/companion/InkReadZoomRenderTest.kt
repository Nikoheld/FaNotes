package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.json.stringify
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The zoomed handwriting of the read view puts every stroke and text box where the 1x preview puts it, scaled: the
 * tiles of a zoom level, laid side by side, are the whole page drawn at that width pixel for pixel, and a stroke and a
 * text box sit at twice their 1x pixel position at 2x. Rendering never changes the document.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class InkReadZoomRenderTest {
    @Before fun setUp() = AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())

    private fun stroke(color: String, width: Double, vararg xy: Pair<Double, Double>) =
        InkStroke(xy.map { StrokePoint(it.first, it.second, 0.0, 0.7, 0.0, 0.0, "pen") }, width, true, color)

    /** A synthetic sheet: a red cross, a blue diagonal across many tiles, a green dot, and a dark-blue text box. */
    private fun sheet(): Pair<InkDocument, List<NoteTextField>> {
        val doc = newInkDocument("Synthetisch", "blank", "2026-12-11T08:00:00.000Z").copy(
            sourceWidth = 900.0, sourceHeight = 1300.0,
            strokes = listOf(
                stroke("#d01010", 6.0, 0.30 to 0.20, 0.40 to 0.20),
                stroke("#d01010", 6.0, 0.35 to 0.17, 0.35 to 0.23),
                stroke("#1030d0", 3.0, 0.05 to 0.05, 0.52 to 0.51, 0.95 to 0.95),
                stroke("#10a030", 8.0, 0.80 to 0.30),
            ),
        )
        val box = NoteTextField("tf-1", 0, 0.55, 0.62, 0.3, "Mitose", 28, color = "#102060", bold = true)
        return doc to listOf(box)
    }

    /** The tiles of [level] laid out into one bitmap the size of the level. */
    private fun assembled(painter: InkSheetPainter, doc: InkDocument, level: Int): Bitmap {
        val ratio = InkReadMath.ratio(doc.sourceWidth, doc.sourceHeight)
        val height = InkReadMath.levelHeight(level, ratio)
        val out = Bitmap.createBitmap(level, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val cols = (level + InkReadMath.TILE - 1) / InkReadMath.TILE
        val rows = (height + InkReadMath.TILE - 1) / InkReadMath.TILE
        for (ty in 0 until rows) for (tx in 0 until cols) {
            val tile = painter.tile(level, tx, ty)
            assertNotNull("tile $tx,$ty", tile)
            canvas.drawBitmap(tile!!, (tx * InkReadMath.TILE).toFloat(), (ty * InkReadMath.TILE).toFloat(), null)
        }
        return out
    }

    /** Centre of the pixels that [match] picks, and how many there are. */
    private fun centroid(bitmap: Bitmap, match: (Int) -> Boolean): Triple<Double, Double, Int> {
        var sx = 0.0; var sy = 0.0; var n = 0
        for (y in 0 until bitmap.height) for (x in 0 until bitmap.width) {
            if (match(bitmap.getPixel(x, y))) { sx += x; sy += y; n++ }
        }
        return Triple(sx / n.coerceAtLeast(1), sy / n.coerceAtLeast(1), n)
    }

    private fun isRed(c: Int) = Color.alpha(c) > 200 && Color.red(c) > 150 && Color.green(c) < 80 && Color.blue(c) < 80
    private fun isGreen(c: Int) = Color.alpha(c) > 200 && Color.green(c) > 120 && Color.red(c) < 80 && Color.blue(c) < 100
    private fun isBoxText(c: Int) = Color.alpha(c) > 200 && Color.blue(c) in 60..140 && Color.red(c) < 50 && Color.green(c) < 60

    /** Whether [bitmap] has ink (any alpha) within one pixel of ([x], [y]). */
    private fun inkNear(bitmap: Bitmap, x: Int, y: Int): Boolean {
        for (dy in -1..1) for (dx in -1..1) {
            val px = x + dx; val py = y + dy
            if (px in 0 until bitmap.width && py in 0 until bitmap.height && Color.alpha(bitmap.getPixel(px, py)) > 0) return true
        }
        return false
    }

    /**
     * The tiles of a level laid side by side are the whole page drawn at that width: every inked pixel of one has ink
     * within one pixel in the other, both ways, and the ink coverage agrees within 1 %. (Edge pixels of a stroke may differ
     * a little in antialiasing: tile-local coordinates round differently in the last float bit.)
     */
    @Test fun theTilesOfALevelAreTheWholePageAtThatWidth() {
        val (doc, boxes) = sheet()
        for (level in listOf(700, 1400, 2100)) {
            val whole = runBlocking { rasterizeInkPage(doc, level, maxBytes = 64L * 1024 * 1024, boxes = boxes) }!!
            val tiles = assembled(InkSheetPainter(doc, boxes), doc, level)
            assertEquals(whole.width, tiles.width); assertEquals(whole.height, tiles.height)
            var differing = 0; var worstAlpha = 0; var strayInTiles = 0; var missingInTiles = 0
            var coverageWhole = 0L; var coverageTiles = 0L
            for (y in 0 until whole.height) for (x in 0 until whole.width) {
                val a = whole.getPixel(x, y); val b = tiles.getPixel(x, y)
                coverageWhole += Color.alpha(a); coverageTiles += Color.alpha(b)
                if (a == b) continue
                differing++
                worstAlpha = maxOf(worstAlpha, kotlin.math.abs(Color.alpha(a) - Color.alpha(b)))
                if (Color.alpha(b) > 0 && !inkNear(whole, x, y)) strayInTiles++
                if (Color.alpha(a) > 0 && !inkNear(tiles, x, y)) missingInTiles++
            }
            println("level $level: differing=$differing of ${whole.width * whole.height} worstAlpha=$worstAlpha coverage=$coverageWhole/$coverageTiles")
            assertEquals("tile ink with no ink near it in the whole page at level $level", 0, strayInTiles)
            assertEquals("whole-page ink with no ink near it in the tiles at level $level", 0, missingInTiles)
            assertEquals("ink coverage at level $level", coverageWhole.toDouble(), coverageTiles.toDouble(), coverageWhole * 0.01)
        }
    }

    @Test fun strokesAndTextBoxesSitAtTheSameRelativePlaceAtOneAndTwoTimes() {
        val (doc, boxes) = sheet()
        val one = runBlocking { rasterizeInkPage(doc, 600, boxes = boxes) }!!
        val two = assembled(InkSheetPainter(doc, boxes), doc, 1200)
        for ((name, match) in listOf<Pair<String, (Int) -> Boolean>>("red cross" to ::isRed, "green dot" to ::isGreen, "text box" to ::isBoxText)) {
            val (x1, y1, n1) = centroid(one, match)
            val (x2, y2, n2) = centroid(two, match)
            assertTrue("$name drawn at 1x", n1 > 4); assertTrue("$name drawn at 2x", n2 > 4 * 3)
            // Pixel centres: (p + 0.5) scales by two.
            assertEquals("$name x", (x1 + 0.5) * 2, x2 + 0.5, 1.0)
            assertEquals("$name y", (y1 + 0.5) * 2, y2 + 0.5, 1.0)
        }
        // And where the sheet says: the cross at (0.35, 0.20) of the sheet, the dot at (0.80, 0.30).
        val (cx, cy, _) = centroid(two, ::isRed)
        assertEquals(0.35 * 1200, cx + 0.5, 1.5); assertEquals(0.20 * 1300 * 1200 / 900, cy + 0.5, 1.5)
        val (gx, gy, _) = centroid(two, ::isGreen)
        assertEquals(0.80 * 1200, gx + 0.5, 1.5); assertEquals(0.30 * 1300 * 1200 / 900, gy + 0.5, 1.5)
    }

    @Test fun nothingIsDrawnWhereNothingWasWritten() {
        // Only the green dot: every tile but the one(s) under it stays fully transparent.
        val doc = newInkDocument("Punkt", "blank", "2026-12-11T08:00:00.000Z").copy(sourceWidth = 900.0, sourceHeight = 1300.0, strokes = listOf(stroke("#10a030", 8.0, 0.80 to 0.30)))
        val level = 1800
        val painter = InkSheetPainter(doc, emptyList())
        val dotX = 0.80 * level; val dotY = 0.30 * 1300 * level / 900
        val ratio = InkReadMath.ratio(doc.sourceWidth, doc.sourceHeight)
        val rows = (InkReadMath.levelHeight(level, ratio) + 255) / 256
        var inked = 0
        for (ty in 0 until rows) for (tx in 0 until (level + 255) / 256) {
            val tile = painter.tile(level, tx, ty)!!
            var any = false
            for (y in 0 until tile.height) for (x in 0 until tile.width) if (Color.alpha(tile.getPixel(x, y)) != 0) {
                any = true
                val px = tx * 256 + x; val py = ty * 256 + y
                // Within the dot's radius (8 sheet px at 2x scale) plus antialiasing.
                assertTrue("ink at $px,$py", kotlin.math.hypot(px - dotX, py - dotY) < 8.0 * level / 900 + 2)
            }
            if (any) inked++
        }
        assertTrue(inked in 1..4)
    }

    @Test fun renderingNeverChangesTheDocument() {
        val (doc, boxes) = sheet()
        val before = doc.toJson().stringify()
        val beforeBoxes = boxes.toList()
        runBlocking { rasterizeInkPage(doc, 600, boxes = boxes) }
        assembled(InkSheetPainter(doc, boxes), doc, 1500)
        assertEquals(before, doc.toJson().stringify())
        assertEquals(beforeBoxes, boxes)
    }
}
