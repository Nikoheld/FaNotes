package ch.fasrv.fanotes.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The pure geometry of the zoomable handwriting in the read view: size, pan, focal point, tiles and memory budget. */
class InkReadMathTest {
    private val m = InkReadMath
    private val a4 = 1.414
    private val mb = 1024L * 1024

    @Test fun theBlockIsTheColumnTimesTheZoomAndKeepsTheSheetRatio() {
        val one = m.block(1000, 1f, a4)
        assertEquals(1000, one.width); assertEquals(1414, one.height); assertEquals(0f, one.maxPan, 0f); assertEquals(0f, one.left, 0f)
        val two = m.block(1000, 2.5f, a4)
        assertEquals(2500, two.width); assertEquals(3535, two.height)
        // Panned across the whole extra width, no further.
        assertEquals(1500f, two.maxPan, 0.01f)
        // Smaller than the column at 80 %: centred, no pan.
        val small = m.block(1000, 0.8f, a4)
        assertEquals(800, small.width); assertEquals(100f, small.left, 0f); assertEquals(0f, small.maxPan, 0f)
        // The zoom is the reader's one clamp (0.8..3).
        assertEquals(3000, m.block(1000, 9f, a4).width)
    }

    @Test fun theBandsCoverTheBlockExactly() {
        for (zoom in listOf(0.8f, 1f, 1.37f, 2.5f, 3f)) {
            val block = m.block(1376, zoom, 3.7)
            assertEquals(block.height, (0 until block.bands).sumOf { block.bandHeight(it) })
            assertTrue((0 until block.bands).all { block.bandHeight(it) in 1..m.TILE })
        }
    }

    @Test fun theRatioIsClampedLikeTheOneBitmapPreview() {
        assertEquals(400.0, m.ratio(10.0, 1e9), 0.0)
        assertEquals(0.05, m.ratio(1e9, 10.0), 0.0)
        assertEquals(1.0, m.ratio(1000.0, Double.NaN), 0.0)
    }

    @Test fun thePinchFocusStaysUnderTheFingersSideways() {
        val column = 1000
        for ((zoomA, zoomB, focal, pan) in listOf(Case(1f, 2.5f, 300f, 0f), Case(2f, 3f, 700f, 400f), Case(2.5f, 1.5f, 500f, 900f), Case(1.2f, 1.3f, 50f, 100f))) {
            val a = m.block(column, zoomA, a4); val b = m.block(column, zoomB, a4)
            val next = m.refocusPan(pan, focal, focal, a, b)
            // The same sheet x (block px / block width) under the finger before and after.
            val before = (pan + focal - a.left) / a.width
            val after = (next + focal - b.left) / b.width
            assertEquals("zoom $zoomA -> $zoomB", before, after, 0.0005f)
        }
        // At the edges the pan is clamped into the new range.
        val wide = m.block(column, 3f, a4); val narrow = m.block(column, 1f, a4)
        assertEquals(0f, m.refocusPan(1800f, 500f, 500f, wide, narrow), 0f)
        assertEquals(0f, m.refocusPan(0f, 0f, 0f, narrow, m.block(column, 0.8f, a4)), 0f)
        assertEquals(wide.maxPan, m.refocusPan(10_000f, 900f, 900f, m.block(column, 2.9f, a4), wide), 0f)
    }

    @Test fun thePinchFocusStaysUnderTheFingersVertically() {
        val old = m.block(1000, 1f, a4); val new = m.block(1000, 2f, a4)
        // Ink at y 700 of the 1x block (just under half way) under a finger 300 px below the list's top.
        val (band, offset) = m.anchorScroll(700f, old.height, new, 300f)!!
        val topOfScreen = band * m.TILE + offset
        // The point under the finger is the same fraction of the sheet.
        assertEquals(700f / old.height, (topOfScreen + 300f) / new.height, 0.001f)
        assertTrue(offset in 0 until m.TILE)
        // The block's top would come below the list's top: no scroll from the ink, the text above decides.
        assertNull(m.anchorScroll(100f, old.height, new, 600f))
    }

    @Test fun tilesRenderAtTheBlockWidthWhileTheVisibleOnesFitTheBudget() {
        val budget = m.tileBudget(512 * mb)
        assertEquals(32 * mb, budget)
        // A 1440 px phone at 3x: sharp tiles, and a screenful of them fits.
        val big = m.block(1376, 3f, a4)
        assertEquals(big.width, m.levelWidth(big, 1376, 3000, budget, a4))
        assertTrue(m.visibleTileBytes(1376, 3000) <= budget)
        // A tall page (ten sheets) at 3x: still only the window counts, never the page.
        val tall = m.block(1376, 3f, a4 * 10)
        assertEquals(tall.width, m.levelWidth(tall, 1376, 3000, budget, a4 * 10))
        // A tablet-sized window that would pass the budget gets a narrower level whose window does fit.
        val small = 16 * mb
        val level = m.levelWidth(big, 2560, 4000, small, a4)
        assertTrue(level < big.width)
        val f = level.toDouble() / big.width
        assertTrue(m.visibleTileBytes(kotlin.math.ceil(2560 * f).toInt(), kotlin.math.ceil(4000 * f).toInt()) <= small)
        // The budget: an eighth of the heap within 16..32 MB.
        assertEquals(16 * mb, m.tileBudget(64 * mb))
        assertEquals(24 * mb, m.tileBudget(192 * mb))
    }

    @Test fun tilesOnlyWhenSharperThanTheOneBitmapPreview() {
        assertFalse(m.useTiles(1000, 1000))
        assertFalse(m.useTiles(800, 1000))
        assertTrue(m.useTiles(2500, 1000))
        assertTrue(m.useTiles(1000, null))
    }

    @Test fun theTileSpanCoversTheVisibleRegionAndStaysInTheLevel() {
        // Display px 300..1300 at one level px per display px: tiles 1..5.
        assertEquals(1..5, m.tileSpan(300f, 1300f, 1f, 4000))
        // At the last tile, never past it.
        assertEquals(14..15, m.tileSpan(3700f, 9000f, 1f, 4000))
        // A level half the display: half the tiles.
        assertEquals(0..2, m.tileSpan(0f, 1300f, 0.5f, 2000))
        assertTrue(m.tileSpan(10f, 10f, 1f, 4000).isEmpty())
        assertEquals(256, m.tileSize(0, 4000)); assertEquals(4000 - 15 * 256, m.tileSize(15, 4000)); assertEquals(0, m.tileSize(16, 4000))
    }

    private data class Case(val zoomA: Float, val zoomB: Float, val focal: Float, val pan: Float)
}
