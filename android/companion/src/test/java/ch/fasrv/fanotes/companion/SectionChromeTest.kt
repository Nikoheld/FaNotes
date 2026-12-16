package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.ink.SUBSECTION_WIDTH_MIN
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SectionChromeTest {
    private val density = 2f

    private fun band(id: String, top: Double, bodyTop: Double, bodyEnd: Double, left: Double = 0.0, right: Double = 1.0, collapsed: Boolean = false, parent: String? = null, resizable: Boolean = true) =
        SectionBand(id, parent, top, bodyTop, bodyEnd, left, right, "", collapsed, 0, false, resizable)

    private fun view(scale: Float = 2f, pageY: Float = 0f, density: Float = this.density, viewHeight: Float = 800f) =
        SectionView(scale, 0f, pageY, density, 900.0, 1800.0, 900f * scale, viewHeight)

    private val bands = listOf(band("a", 100.0, 172.0, 700.0), band("b", 700.0, 772.0, 1800.0, resizable = false))

    private fun geo(id: String, v: SectionView = view(), merge: Boolean = false, list: List<SectionBand> = bands) =
        sectionChrome(list.first { it.id == id }, v, merge)

    private fun hit(box: SectionBox, v: SectionView = view(), merge: Boolean = false, list: List<SectionBand> = bands) =
        hitSection(list, box.centerX, box.centerY, v, merge)

    @Test
    fun aTallHeaderKeepsTheFullDpSize() {
        // 72 sheet px: at these zooms the header is at least 40 dp on screen.
        for (scale in listOf(1.2f, 2f, 3f)) {
            val g = geo("a", view(scale))
            assertEquals(1f, g.unit, 0f)
            assertEquals(32f * density, g.arrow.width, 0.01f)
            assertEquals(32f * density, g.arrow.height, 0.01f)
            assertEquals(28f * density, g.grip!!.width, 0.01f)
            assertEquals(32f * density, g.menu!!.width, 0.01f)
            // The header follows the zoom, the chrome does not.
            assertEquals(72f * scale, g.header.height, 0.01f)
            // Centred in the header.
            assertEquals(g.header.centerY, g.arrow.centerY, 0.01f)
            // The arrow sits 6 dp inside the band, the grip right of it.
            assertEquals(g.header.left + 6f * density, g.arrow.left, 0.01f)
            assertTrue(g.grip!!.left > g.arrow.right)
            assertEquals(g.header.right - 6f * density, g.menu!!.right, 0.01f)
        }
    }

    /** Every drawn part of [g] lies within its header's height (the height bar sits on the body's end instead). */
    private fun assertInsideHeader(g: SectionChrome) {
        for (box in listOfNotNull(g.arrow, g.grip, g.menu, g.pick, g.leftEdge, g.rightEdge)) {
            assertTrue("${g.band.id} part above its header", box.top >= g.header.top - 0.01f)
            assertTrue("${g.band.id} part below its header", box.bottom <= g.header.bottom + 0.01f)
        }
    }

    @Test
    fun aShortHeaderShrinksItsChromeSoItNeverReachesTheNextBand() {
        // Zoomed out (a wide desktop sheet at the phone's width): the header gets short on screen, the chrome with it.
        for (scale in listOf(0.02f, 0.1f, 0.3f, 0.5f, 0.8f, 1.1f, 2f)) {
            for (merge in listOf(false, true)) {
                val g = geo("a", view(scale), merge)
                assertInsideHeader(g)
                assertEquals((g.header.height / (40f * density)).coerceAtMost(1f), g.unit, 0.001f)
                assertEquals(g.arrow.height, 32f * density * g.unit, 0.01f)
            }
        }
    }

    @Test
    fun aCompactHeaderShowsTheArrowAndItsRestOpensTheMenu() {
        // 72 sheet px at 0.4 = 28.8 px = 14.4 dp: under the 20 dp compact limit.
        val v = view(0.4f)
        val g = geo("a", v)
        assertTrue(g.compact)
        assertNull(g.grip); assertNull(g.menu); assertNull(g.heightBar); assertNull(g.leftEdge); assertNull(g.rightEdge)
        // The left 44 dp of the header fold or open the band, the rest opens the menu with every other action.
        assertEquals(SectionChromeHit.Arrow("a"), hitSection(bands, g.header.left + 2f, g.header.centerY, v))
        assertEquals(SectionChromeHit.Arrow("a"), hitSection(bands, g.header.left + 40f * density, g.header.centerY, v))
        assertEquals(SectionChromeHit.Menu("a"), hitSection(bands, g.header.left + 60f * density, g.header.centerY, v))
        assertEquals(SectionChromeHit.Menu("a"), hitSection(bands, g.header.right - 2f, g.header.centerY, v))
        // Nothing reaches the body below the header.
        assertNull(hitSection(bands, g.header.centerX, g.header.bottom + 3f, v))
        // While merging, the whole header still picks.
        assertEquals(SectionChromeHit.Pick("a"), hitSection(bands, g.header.right - 2f, g.header.centerY, v, mergePicking = true))
        // Just at the limit the chrome is complete again.
        assertTrue(!geo("a", view(20f * density / 72f + 0.01f)).compact)
    }

    @Test
    fun stackedFoldedHeadersEachKeepTheirOwnChrome() {
        // Eleven folded sections right below each other, as a desktop note shows on a phone.
        val stack = (0 until 11).map { i -> band("f$i", 100.0 + i * 44.0, 144.0 + i * 44.0, 144.0 + i * 44.0, left = 0.1, right = 0.44, collapsed = true, resizable = false) }
        for (scale in listOf(0.2f, 0.45f, 0.9f, 1.5f, 3f)) {
            val v = view(scale, viewHeight = 4000f)
            val geos = stack.map { sectionChrome(it, v) }
            geos.forEach(::assertInsideHeader)
            for (g in geos) {
                // A tap on a band's own arrow (or arrow zone) is that band's, never a neighbour's.
                assertEquals("scale $scale", SectionChromeHit.Arrow(g.band.id), hitSection(stack, g.arrow.centerX, g.header.centerY, v))
            }
        }
    }

    @Test
    fun densityScalesTheChromeButNotTheSheet() {
        val low = geo("a", view(density = 1f))
        val high = geo("a", view(density = 3f))
        assertEquals(32f, low.arrow.width, 0.01f)
        assertEquals(96f, high.arrow.width, 0.01f)
        assertEquals(low.header.height, high.header.height, 0.01f)
    }

    @Test
    fun hitOrderPicksTheSmallControlsBeforeTheTitle() {
        val g = geo("a")
        assertEquals(SectionChromeHit.Arrow("a"), hit(g.arrow))
        assertEquals(SectionChromeHit.Grip("a"), hit(g.grip!!))
        assertEquals(SectionChromeHit.Menu("a"), hit(g.menu!!))
        assertEquals(SectionChromeHit.Title("a"), hit(g.title!!))
        assertNull(hitSection(bands, 200f, view().screenY(300.0), view()))
    }

    @Test
    fun theHeightBarSitsOnTheBodyEdgeOfAnExpandedBandOnly() {
        val g = geo("a")
        val bar = g.heightBar!!
        assertEquals(48f * density, bar.width, 0.01f)
        assertEquals(16f * density, bar.height, 0.01f)
        assertEquals(view().screenY(700.0), bar.centerY, 0.01f)
        assertEquals(g.header.centerX, bar.centerX, 0.01f)
        assertEquals(SectionChromeHit.HeightBar("a"), hit(bar))
        // A collapsed band has no body: no bar, nothing to hit at its old body edge.
        val folded = listOf(band("a", 100.0, 172.0, 172.0, collapsed = true), bands[1])
        assertNull(geo("a", list = folded).heightBar)
        // The last body runs to the end of the sheet: no next header, nothing to move.
        assertNull(geo("b").heightBar)
    }

    @Test
    fun widthEdgesSitOnTheHeaderAtBothSides() {
        val list = listOf(band("a", 100.0, 172.0, 700.0, left = 0.1, right = 0.7))
        val g = geo("a", list = list)
        assertEquals(SectionChromeHit.LeftEdge("a"), hitSection(list, g.header.left - 6f, g.header.centerY, view()))
        assertEquals(SectionChromeHit.RightEdge("a"), hitSection(list, g.header.right + 6f, g.header.centerY, view()))
        assertEquals(20f * density, g.leftEdge!!.width, 0.01f)
        // Beside the body the strip does not grab ink: only the header carries it.
        assertNull(hitSection(list, g.header.left - 6f, view().screenY(400.0), view()))
    }

    @Test
    fun aSubsectionIsIndentedByItsOwnLeftEdge() {
        val list = listOf(band("a", 100.0, 172.0, 700.0), band("s", 300.0, 348.0, 500.0, left = 0.1, right = 0.9, parent = "a"))
        val top = geo("a", list = list)
        val sub = geo("s", list = list)
        assertEquals(0.1f * 900f * 2f, sub.header.left - top.header.left, 0.01f)
        assertEquals(sub.header.left + 6f * density, sub.arrow.left, 0.01f)
        assertEquals(48f * 2f, sub.header.height, 0.01f)
        assertEquals(SectionChromeHit.Arrow("s"), hit(sub.arrow, list = list))
    }

    @Test
    fun smallHitsArePaddedToFortyDp() {
        val g = geo("a", view(density = 1f))
        // Taps are padded (the arrow is 32 dp wide, so 40 dp reaches past it) but never out of their header.
        assertEquals(SectionChromeHit.Arrow("a"), hitSection(bands, g.arrow.right + 3f, g.arrow.centerY, view(density = 1f)))
        // A drag target (the grip) keeps its visible size: a point just past it is not the grip.
        assertTrue(hitSection(bands, g.grip!!.centerX, g.grip!!.top - 5f, view(density = 1f)) != SectionChromeHit.Grip("a"))
        // The menu likewise.
        assertEquals(SectionChromeHit.Menu("a"), hitSection(bands, g.menu!!.left - 3f, g.menu!!.centerY, view(density = 1f)))
    }

    @Test
    fun bandsEntirelyOffScreenAreSkipped() {
        val v = view(pageY = 2000f)
        assertTrue(visibleSectionGeometries(bands, v).isEmpty())
        assertNull(hitSection(bands, 100f, 50f, v))
        val near = view(pageY = 600f)
        assertEquals(listOf("a", "b"), visibleSectionGeometries(bands, near).map { it.band.id })
        // Only the body bar of "a" reaches this view: the header is above it, the bar at 700 sheet px is not.
        val onlyBar = visibleSectionGeometries(bands, view(pageY = 690f, viewHeight = 100f))
        assertTrue(onlyBar.any { it.band.id == "a" })
    }

    @Test
    fun mergePickingMakesEveryHeaderTapAPickAndShowsTheCheck() {
        val g = geo("a", merge = true)
        val pick = g.pick!!
        assertEquals(28f * density, pick.width, 0.01f)
        assertEquals(SectionChromeHit.Pick("a"), hit(pick, merge = true))
        // The title area is a pick now, the arrow still works.
        assertEquals(SectionChromeHit.Pick("a"), hit(g.title!!, merge = true))
        assertEquals(SectionChromeHit.Arrow("a"), hit(g.arrow, merge = true))
        assertNull(geo("a", merge = false).pick)
    }

    @Test
    fun placingHitsNothingSoTheTapPlaces() {
        val g = geo("a")
        assertNull(hitSection(bands, g.arrow.centerX, g.arrow.centerY, view(), placing = true))
    }

    @Test
    fun edgeDragsStayWithinTheDesktopLimits() {
        val b = band("a", 100.0, 172.0, 700.0, left = 0.1, right = 0.7)
        // Left edge dragged far right: the span stays at least the minimum; the right edge stays.
        val l = draggedLeftEdge(b, 900.0, 900.0)
        assertEquals(0.7 - SUBSECTION_WIDTH_MIN, l.first, 1e-9)
        assertEquals(0.7, l.second, 1e-9)
        // Left edge dragged off the sheet: stops at 0.
        val l2 = draggedLeftEdge(b, -50.0, 900.0)
        assertEquals(0.0, l2.first, 1e-9)
        assertEquals(0.7, l2.second, 1e-9)
        // Right edge dragged beyond the sheet: stops at the sheet's right edge, the left edge stays.
        val r = draggedRightEdge(b, 2000.0, 900.0)
        assertEquals(0.1, r.first, 1e-9)
        assertEquals(1.0, r.second, 1e-9)
        // Dragged left past the minimum span: the span stays at the minimum.
        val r2 = draggedRightEdge(b, 0.0, 900.0)
        assertEquals(0.1 + SUBSECTION_WIDTH_MIN, r2.second, 1e-9)
        assertNotNull(r2)
    }
}
