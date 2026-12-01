package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** Text boxes sit where the desktop puts them: the basis of y on note sheets, the centred column on PDFs. */
class NoteTextFieldFrameTest {
    @Test
    fun aBoxPlacedOnANoteSheetRecordsTheSheet() {
        val placed = commitArmedTextFieldTap(true, 0.2, 0.4, emptyList(), 900.0, 1800.0, emptyList(), id = "tf-a").placed!!
        assertEquals(2.0, placed.aspect)
        // The sheet grows with typed text; the box stays the same distance from the top.
        val (_, y) = noteTextFieldOrigin(placed, emptyList(), 900.0, 3600.0)
        assertEquals(0.4 * 1800.0, y * 3600.0, 1e-9)
    }

    @Test
    fun aBoxPlacedOnAPdfPageHasNoBasis() {
        val frames = listOf(PageFrame(1, 19.0, 1158.0, 818.0, left = 77.0))
        val placed = commitArmedTextFieldTap(true, (77.0 + 409.0) / 972.0, (19.0 + 579.0) / 1500.0, frames, 972.0, 1500.0, emptyList(), id = "tf-b").placed!!
        assertNull(placed.aspect)
        assertEquals(0.5, placed.x, 1e-9)
        assertEquals(0.5, placed.y, 1e-9)
    }

    @Test
    fun theCentredColumnMovesTheBoxRight() {
        val field = commitArmedTextFieldTap(true, 0.5, 0.5, emptyList(), 900.0, 900.0, emptyList(), id = "tf-c").placed!!.copy(x = 0.25, y = 0.5, aspect = null)
        val frames = listOf(PageFrame(1, 19.0, 1158.0, 818.0, left = 148.0))
        val (x, y) = noteTextFieldOrigin(field, frames, 1114.0, 1300.0)
        assertEquals(148.0 + 0.25 * 818.0, x * 1114.0, 1e-9)
        assertEquals(19.0 + 0.5 * 1158.0, y * 1300.0, 1e-9)
        val link = noteLinkPointOnSheet(x, y, frames, 1114.0, 1300.0)
        assertEquals(0.25, link.x, 1e-9)
    }

    @Test
    fun aGrowKeepsTheBoxAndGivesItTheNewBasis() {
        val box = commitArmedTextFieldTap(true, 0.2, 0.5, emptyList(), 900.0, 1000.0, emptyList(), id = "tf-d").placed!!
        val grown = noteTextFieldsAfterOriginGrow(listOf(box), 900.0, 1000.0, 900.0, 1144.0, 0.0, 144.0).single()
        assertEquals(1144.0 / 900.0, grown.aspect!!, 1e-6)
        assertEquals(500.0 + 144.0, noteTextFieldOrigin(grown, emptyList(), 900.0, 1144.0).second * 1144.0, 1e-3)
        // An old box without a basis keeps its paper too, and gets one.
        val old = box.copy(aspect = null)
        val grownOld = noteTextFieldsAfterOriginGrow(listOf(old), 900.0, 1000.0, 900.0, 1144.0, 0.0, 144.0).single()
        assertEquals(644.0, grownOld.y * 1144.0, 1e-9)
    }

    @Test
    fun highlightsAndLinksUseTheFrameLeft() {
        val frames = listOf(PageFrame(1, 19.0, 1158.0, 818.0, left = 148.0))
        val rect = highlightToSheet(WorksheetHighlight("h", 1, 0.5, 0.5, 0.1, 0.1), frames, 1114.0, 1300.0)
        assertEquals(148.0 + 409.0, rect.x * 1114.0, 1e-9)
        val back = highlightFromDrag(rect.x, rect.y, rect.width, rect.height, frames, 1114.0, 1300.0, "h")!!
        assertEquals(0.5, back.x, 1e-9)
    }
}
