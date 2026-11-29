package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class NoteChromeTest {
    @Test
    fun topChromeStaysWithinTheBudgetAndSidesAreFree() {
        for (large in listOf(false, true)) {
            val budget = noteChromeBudget(large, focus = false)
            assertTrue(budget.topDp <= 48, "one slim row incl. the pen tools: $large")
            assertEquals(TOOLBAR_PILL_DP, budget.topDp, "the pen pill fills the row")
            assertTrue(budget.topDp >= TOUCH_MIN_DP, "top bar keeps a 48 dp target")
            assertEquals(0, budget.horizontalDp)
            assertEquals(0, budget.bottomDp)
        }
    }

    @Test
    fun focusHidesAllChrome() {
        assertEquals(0, noteTopBarDp(touchLarge = true, focus = true))
        assertEquals(1280 to 800, noteCanvasDp(1280, 800, touchLarge = false, focus = true))
        assertEquals(1280 to 752, noteCanvasDp(1280, 800, touchLarge = false, focus = false))
        assertEquals(1280 to 752, noteCanvasDp(1280, 800, touchLarge = true, focus = false))
        val focus = focusChrome(true)
        assertFalse(focus.topBar || focus.toolbar || focus.systemBars)
        assertTrue(focus.restoreButton)
        val normal = focusChrome(false)
        assertTrue(normal.topBar && normal.toolbar && normal.systemBars)
        assertFalse(normal.restoreButton)
    }

    @Test
    fun sidebarIsPermanentOnlyOnTheBrowseScreen() {
        assertTrue(sidebarPermanent(WidthClass.EXPANDED, noteOpen = false, destination = "notes", focus = false))
        assertFalse(sidebarPermanent(WidthClass.EXPANDED, noteOpen = true, destination = "notes", focus = false))
        assertFalse(sidebarPermanent(WidthClass.MEDIUM, noteOpen = false, destination = "notes", focus = false))
        assertFalse(sidebarPermanent(WidthClass.EXPANDED, noteOpen = false, destination = "notes", focus = true))
        assertFalse(sidebarPermanent(WidthClass.EXPANDED, noteOpen = false, destination = "calendar", focus = false))
        assertTrue(inspectorInline(WidthClass.EXPANDED, noteOpen = false))
        assertFalse(inspectorInline(WidthClass.EXPANDED, noteOpen = true))
    }

    @Test
    fun floatSettingRoundTripsAndFallsBack() {
        assertEquals(0.5f to 0f, parseToolbarFloat(null))
        assertEquals(0.5f to 0f, parseToolbarFloat("junk"))
        assertEquals(0.25f to 0.75f, parseToolbarFloat(formatToolbarFloat(0.25f, 0.75f)))
        assertEquals(1f to 0f, parseToolbarFloat("7,-3"))
        assertEquals("0.250,0.750", formatToolbarFloat(0.25f, 0.75f))
    }

    @Test
    fun dropNearAnEdgeDocksElsewhereFloats() {
        val w = 1280
        val h = 800
        val snap = 64
        val margin = 8
        assertEquals(ToolbarPosition.SIDE, toolbarDrop(20f, 400f, w, h, snap, margin).position)
        assertEquals(ToolbarPosition.SIDE_RIGHT, toolbarDrop(1270f, 400f, w, h, snap, margin).position)
        assertEquals(ToolbarPosition.TOP, toolbarDrop(640f, 10f, w, h, snap, margin).position)
        assertEquals(ToolbarPosition.FLOAT, toolbarDrop(640f, 400f, w, h, snap, margin).position)
        // A corner drop prefers the side rail.
        assertEquals(ToolbarPosition.SIDE, toolbarDrop(10f, 10f, w, h, snap, margin).position)
        val spot = toolbarDrop(644f, 404f, w, h, snap, margin)
        assertEquals(0.5f, spot.fx, 0.01f)
        assertEquals(0.5f, spot.fy, 0.01f)
    }

    @Test
    fun originKeepsTheBarInsideTheWindow() {
        val margin = 8
        val top = toolbarOrigin(ToolbarPlacement(ToolbarPosition.TOP, 0.9f, 0.9f), 1000, 800, 600, 56, margin)
        assertEquals((1000 - 600) / 2 to margin, top)
        val left = toolbarOrigin(ToolbarPlacement(ToolbarPosition.SIDE, 0f, 1f), 1000, 800, 76, 300, margin)
        assertEquals(margin to 800 - 300 - margin, left)
        val right = toolbarOrigin(ToolbarPlacement(ToolbarPosition.SIDE_RIGHT, 0f, 0f), 1000, 800, 76, 300, margin)
        assertEquals(1000 - 76 - margin to margin, right)
        val free = toolbarOrigin(ToolbarPlacement(ToolbarPosition.FLOAT, 1f, 1f), 1000, 800, 600, 56, margin)
        assertEquals(1000 - 600 - margin to 800 - 56 - margin, free)
        // A bar wider than the window sticks to the margin instead of going negative.
        assertEquals(margin to margin, toolbarOrigin(ToolbarPlacement(ToolbarPosition.FLOAT, 0.5f, 0f), 400, 800, 900, 56, margin))
        assertEquals(margin to 700, clampToolbarOrigin(-50, 900, 1000, 800, 600, 92, margin))
    }

    @Test
    fun theSlotBetweenTheIslandsHoldsTheCentredPill() {
        assertEquals(1280 - 300 - 200 - 12, barSlotWidth(1280, 300, 200, 6))
        assertEquals(0, barSlotWidth(400, 300, 200, 6))
        // A narrow pill is centred in the slot, a pill as wide as the slot starts at the slot.
        assertEquals(300 + 6 + (782 - 400) / 2, barSlotOrigin(300, 782, 400, 6))
        assertEquals(306, barSlotOrigin(300, 782, 782, 6))
        assertEquals(306, barSlotOrigin(300, 782, 900, 6))
    }

    @Test
    fun thePageStartsJustBelowTheRowAndNeverLower() {
        assertTrue(PAGE_TOP_GAP_DP in 8..12)
        assertEquals(144f, pageTopStart(96, 48f))
        // A camera restored from another orientation can put the page far down: it is pulled back to the start.
        assertEquals(144f, clampPageTop(740f, 96, 48f))
        // Scrolled up (page top above the start) stays where the user put it.
        assertEquals(-300f, clampPageTop(-300f, 96, 48f))
    }

    @Test
    fun onlyTheSideDocksAreVertical() {
        assertFalse(ToolbarPosition.TOP.vertical)
        assertFalse(ToolbarPosition.FLOAT.vertical)
        assertTrue(ToolbarPosition.SIDE.vertical)
        assertTrue(ToolbarPosition.SIDE_RIGHT.vertical)
    }

    @Test
    fun settingsRoundTripThroughThePlacement() {
        val placement = ToolbarPlacement(ToolbarPosition.FLOAT, 0.4f, 0.6f)
        val (position, float) = toolbarSettings(placement)
        assertEquals("float", position)
        assertEquals(ToolbarPosition.FLOAT, toolbarPosition(position))
        assertEquals(0.4f to 0.6f, parseToolbarFloat(float))
    }

    @Test
    fun shapeScaleIsRounderAndKeepsHairlines() {
        assertEquals(12, SHAPE_SMALL_DP)
        assertEquals(20, SHAPE_MEDIUM_DP)
        assertEquals(28, SHAPE_LARGE_DP)
        assertEquals(2, roundedDp(2))
        assertEquals(12, roundedDp(6))
        assertEquals(16, roundedDp(8))
        assertEquals(20, roundedDp(12))
        assertEquals(28, roundedDp(28))
        assertEquals(PILL_DP, roundedDp(PILL_DP))
        for (r in 4..60) assertTrue(roundedDp(r) >= r, "never squarer than before at $r")
    }

    @Test
    fun revealAtTheTopStaysBelowTheRowInsteadOfHalfAScreenLow() {
        val gap = PAGE_TOP_GAP_DP * 2f
        val start = pageTopStart(96, gap)
        assertEquals(start, revealPageTop(0.0, 1600, 3000.0, 1f, 96, gap), "page one / hit on line 1")
        // A hit far down still centres its line.
        assertEquals(800f - 1500f, revealPageTop(0.5, 1600, 3000.0, 1f, 96, gap))
        assertEquals(start, revealPageTop(-3.0, 1600, 3000.0, 1f, 96, gap))
    }

    @Test
    fun aRestoredCameraFollowsTheRowThatArrivesLater() {
        val old = pageTopStart(0, 24f)
        val new = pageTopStart(96, 24f)
        // Scrolled by the saved camera: moves down with the row only while it was just restored.
        assertEquals(old - 500f + 96f, pageTopAfterInset(old - 500f, old, new, followStart = true))
        assertEquals(old - 500f, pageTopAfterInset(old - 500f, old, new, followStart = false))
        assertEquals(new, pageTopAfterInset(old, old, new, followStart = false))
    }

    @Test
    fun penPillNeverOutgrowsItsSlotAndDocksBelowWhenTheSlotIsTooSmall() {
        assertEquals(90, penPillWidth(600, 90), "no 120 dp floor over a neighbouring island")
        assertEquals(600, penPillWidth(600, 900))
        assertEquals(0, penPillWidth(600, -20))
        assertFalse(penPillFitsRow(barSlotWidth(900, 400, 300, 12), 264 * 2))
        assertTrue(penPillFitsRow(barSlotWidth(1600, 400, 300, 12), 264 * 2))
    }

    @Test
    fun droppedToolbarKeepsItsSpotAfterTheDrop() {
        val w = 1280
        val h = 800
        val barW = 600
        val barH = 96
        val margin = 16
        val snap = 128
        for ((x, y) in listOf(margin to margin, 300 to 400, (w - barW - margin) to (h - barH - margin))) {
            val drop = toolbarDrop(
                x + 20f, y + 20f, w, h, snap, margin, barW = barW, barH = barH, originX = x.toFloat(), originY = y.toFloat(),
            )
            val (ox, oy) = toolbarOrigin(ToolbarPlacement(ToolbarPosition.FLOAT, drop.fx, drop.fy), w, h, barW, barH, margin)
            assertTrue(kotlin.math.abs(ox - x) <= 1 && kotlin.math.abs(oy - y) <= 1, "($x,$y) -> ($ox,$oy)")
        }
    }

    @Test
    fun placementPatchNeedsAPlacedImageThatReallyMoved() {
        val a = SheetImagePlacement(0.1, 0.1, 0.4)
        assertTrue(canPatchSheetPlacement(a, SheetImagePlacement(0.2, 0.1, 0.4)))
        assertFalse(canPatchSheetPlacement(a, a))
        assertFalse(canPatchSheetPlacement(null, a))
    }
}
