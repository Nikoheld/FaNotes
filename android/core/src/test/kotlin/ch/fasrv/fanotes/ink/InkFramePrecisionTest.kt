package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.famd.emptyFamdPayload
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private fun pen(vararg xy: Pair<Double, Double>) = InkStroke(xy.map { (x, y) -> StrokePoint(x, y, 1.0, 0.5, 0.0, 0.0, "pen") }, 3.5, true, "#202333")

class InkFramePrecisionTest {
    private fun cycle(document: InkDocument, encoding: String): InkDocument {
        val payload = emptyFamdPayload("2026-12-01T00:00:00.000Z").also { it.put("ink", document.toJson()) }
        val text = serializeFamd("", payload, encoding)
        return parseInkDocument(parseFamd(text).payload!!.obj("ink"), "t", "blank", "")
    }

    @Test
    fun fiftySaveAndReloadCyclesMoveNoPoint() {
        // A long PDF sheet: a 16-bit step is about 9 px here, so any re-rounding would show.
        val heights = listOf(1273.0, 587_000.0)
        for (height in heights) for (encoding in listOf("v1", "v2")) {
            val start = InkDocument("t", "blank", 972.0, height, listOf(pen(0.123456789 to 0.987654321, 0.5 to 1e-7, 1.0 to 0.0)), "", "")
            val first = cycle(start, encoding)
            var current = first
            repeat(50) { current = cycle(current, encoding) }
            first.strokes.zip(current.strokes).forEach { (a, b) ->
                a.points.zip(b.points).forEach { (p, q) ->
                    assertEquals(p.x, q.x, 0.0, "x after 50 cycles ($encoding, $height)")
                    assertEquals(p.y, q.y, 0.0, "y after 50 cycles ($encoding, $height)")
                }
            }
            if (encoding == "v1") assertEquals(start.strokes.map { it.points }, first.strokes.map { it.points }, "v1 keeps the exact values")
        }
    }

    @Test
    fun growsInOneSessionAreRoundedOnceAtTheSave() {
        // The editor keeps exact values between saves (the session is never reloaded from the saved bytes), so fifty
        // grows cost one rounding at the save, never fifty.
        // Below the write cap (the sheet stops growing at WRITE_CAP_HEIGHT).
        var document = InkDocument("t", "blank", 972.0, 40_000.0, listOf(pen(0.5 to 0.5)), "", "")
        val exactY = 0.5 * 40_000.0
        repeat(50) {
            val grown = growDocument(document, 0.5 * document.sourceWidth, document.sourceHeight - 10.0)
            assertTrue(grown.document.sourceHeight > document.sourceHeight)
            document = grown.document
            assertEquals(exactY, document.strokes[0].points[0].y * document.sourceHeight, 1e-6)
        }
        val saved = cycle(document, "v2")
        val y = saved.strokes[0].points[0].y * saved.sourceHeight
        assertTrue(kotlin.math.abs(y - exactY) <= 0.5 * saved.sourceHeight / 65535.0 + 1e-9, "one rounding: ${y - exactY} px")
        // Reopening and saving that note again moves nothing.
        var again = saved
        repeat(50) { again = cycle(again, "v2") }
        assertEquals(saved.strokes[0].points[0].y, again.strokes[0].points[0].y, 0.0)
    }

    @Test
    fun expandingAfterALeftGrowPutsTheHiddenInkBackOnItsPaper() {
        val stroke = pen(0.3 to 0.6)
        val document = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(strokes = listOf(stroke))
        val section = insertSection(document, 0.2).let { it to sectionsOf(it).single() }
        val collapsed = toggleSection(section.first, section.second.id)
        val xPx = 0.3 * collapsed.sourceWidth
        // A write in the left margin inserts paper on the left while the section is collapsed.
        val grown = growDocument(collapsed, 10.0, 0.5 * collapsed.sourceHeight)
        assertTrue(grown.padX > 0)
        val expanded = toggleSection(grown.document, section.second.id)
        val back = expanded.strokes.single().points.single()
        assertEquals(xPx + grown.padX, back.x * expanded.sourceWidth, 1e-9)
    }
}
