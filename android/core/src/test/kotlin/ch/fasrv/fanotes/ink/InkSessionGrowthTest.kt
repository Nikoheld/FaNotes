package ch.fasrv.fanotes.ink

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * How a session without a sheet rule grows its page: the way Kanti+ writes, and the tablet beside a sheet. The numbers
 * are written out, so a change for one app cannot move the other unnoticed.
 */
class InkSessionGrowthTest {
    private fun sizeAfter(vararg marks: Pair<Double, Double>): List<Double> {
        val session = InkSession(newInkDocument("T", "plain", "2026-01-01T00:00:00.000Z"))
        for ((x, y) in marks) {
            session.beginStroke()
            // Page px measured from the first page's corner, whatever was added at the left or top since.
            repeat(3) { i ->
                val page = session.document
                session.addSample(StrokePoint((x + i + page.originX) / page.sourceWidth, (y + page.originY) / page.sourceHeight, i * 9.0, 0.5, 0.0, 0.0, "pen"))
            }
            session.endStroke(StrokeStyle(), "2026-01-01T00:00:00.000Z")
        }
        return session.document.let { listOf(it.sourceWidth, it.sourceHeight, it.originX, it.originY) }
    }

    @Test
    fun thePageGrowsTheSameWayWithoutASheetRule() {
        assertEquals(listOf(900.0, 1273.0, 0.0, 0.0), sizeAfter(450.0 to 600.0))
        assertEquals(listOf(900.0, 1273.0, 0.0, 0.0), sizeAfter(789.0 to 600.0))
        assertEquals(listOf(972.0, 1273.0, 0.0, 0.0), sizeAfter(820.0 to 600.0))
        assertEquals(listOf(1080.0, 1273.0, 0.0, 0.0), sizeAfter(820.0 to 600.0, 890.0 to 600.0))
        assertEquals(listOf(1008.0, 1273.0, 108.0, 0.0), sizeAfter(80.0 to 600.0))
        assertEquals(listOf(900.0, 1417.0, 0.0, 144.0), sizeAfter(450.0 to 60.0))
        assertEquals(listOf(900.0, 1440.0, 0.0, 0.0), sizeAfter(450.0 to 1200.0))
        assertEquals(listOf(1080.0, 1417.0, 108.0, 144.0), sizeAfter(80.0 to 60.0, 820.0 to 600.0))
    }

    @Test
    fun onASheetOnlyTheBottomGrows() {
        val document = newInkDocument("T", "plain", "2026-01-01T00:00:00.000Z")
        fun grown(x: Double, y: Double) = growDocument(document, x, y) { _, _ -> true }
        for ((x, y) in listOf(820.0 to 600.0, 80.0 to 600.0, 450.0 to 60.0, 80.0 to 60.0)) {
            assertEquals(document, grown(x, y).document)
        }
        val low = grown(820.0, 1200.0)
        assertEquals(listOf(900.0, 1440.0, 0.0, 0.0), low.document.let { listOf(it.sourceWidth, it.sourceHeight, it.originX, it.originY) })
        assertEquals(listOf(0.0, 0.0), listOf(low.padX, low.padY))
        // Beside the sheet the rule changes nothing.
        assertEquals(growDocument(document, 820.0, 600.0), growDocument(document, 820.0, 600.0) { _, _ -> false })
    }

    @Test
    fun theSheetIsAskedForOnlyWhereThePageWouldGrow() {
        val session = InkSession(newInkDocument("T", "plain", "2026-01-01T00:00:00.000Z"))
        var asked = 0
        session.beginStroke()
        for (i in 0..20) session.addSample(StrokePoint(0.4 + i * 0.01, 0.5, i * 9.0, 0.5, 0.0, 0.0, "pen")) { _, _ -> asked++; true }
        assertEquals(0, asked)
        session.addSample(StrokePoint(0.93, 0.5, 200.0, 0.5, 0.0, 0.0, "pen")) { _, _ -> asked++; true }
        assertTrue(asked > 0)
    }
}
