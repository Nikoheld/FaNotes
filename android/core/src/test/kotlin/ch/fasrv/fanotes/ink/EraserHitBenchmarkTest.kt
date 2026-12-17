package ch.fasrv.fanotes.ink

import kotlin.math.sin
import kotlin.test.Test
import kotlin.test.assertSame
import kotlin.test.assertTrue

/**
 * Eraser hit-testing on a 720k-point page: what one frame of an eraser gesture costs. Prints its timings; asserts only
 * counts (strokes walked, ink changed), which do not depend on how busy the machine is.
 */
class EraserHitBenchmarkTest {
    private fun bigPage(points: Int = 720_000, perStroke: Int = 100): InkDocument {
        val width = 900.0
        val height = 1273.0 * 12
        val rows = ((height - 60) / 24).toInt()
        val strokes = ArrayList<InkStroke>(points / perStroke)
        val perRow = (points / perStroke + rows - 1) / rows
        var made = 0
        var row = 0
        while (made < points) {
            for (s in 0 until perRow) {
                if (made >= points) break
                val left = 60.0 + s * (780.0 / perRow)
                val y0 = 40.0 + (row % rows) * 24.0
                strokes += InkStroke(List(perStroke) { i ->
                    val f = i / (perStroke - 1.0)
                    StrokePoint((left + f * 780.0 / perRow * 0.85) / width, (y0 + sin(f * 12 + s) * 6) / height, i * 4.0, 0.5, 0.0, 0.0, "pen")
                }, 3.5, true, "#202333")
                made += perStroke
            }
            row++
        }
        return InkDocument("Bench", "dots", width, height, strokes, "2026-12-01T08:00:00.000Z", "2026-12-01T08:00:00.000Z")
    }

    private fun sample(x: Double, y: Double, doc: InkDocument) = StrokePoint(x / doc.sourceWidth, y / doc.sourceHeight, 0.0, 0.5, 0.0, 0.0, "pen")

    /** One eraser frame as [InkSession.eraseSamples] ran it: its time (printed only), whether it changed the page, the strokes it walked. */
    private class Frame(val ms: Double, val changed: Boolean, val walked: Int)

    /**
     * Runs one gesture through [session], one frame of samples per [samplesOf] call. Walked counts the strokes the frame's
     * box reject passed on to [splitStroke], with the carry from frame to frame that [InkSession.eraseSamples] uses: the
     * work a frame does beyond the reject, which a timing would only measure with the load of the machine mixed in.
     */
    private fun gesture(session: InkSession, frames: Int, samplesOf: (Int, InkDocument) -> List<StrokePoint>): List<Frame> {
        session.beginErase()
        var carry: EraserCarry? = null
        val out = ArrayList<Frame>()
        repeat(frames) { f ->
            val before = session.document
            val samples = samplesOf(f, before)
            val sweep = sweepBounds(eraserSweep(carry, samples, before.sourceWidth, before.sourceHeight), before.sourceWidth, before.sourceHeight)!!
            val walked = before.strokes.count { strokeMayBeTouched(it, sweep, RADIUS, before.sourceWidth, before.sourceHeight) }
            carry = eraserCarryOf(samples, before.sourceWidth, before.sourceHeight) ?: carry
            val start = System.nanoTime()
            val changed = session.eraseSamples(samples, RADIUS, "2026-12-01T08:00:00.000Z")
            out += Frame((System.nanoTime() - start) / 1e6, changed, walked)
            // A frame that touches no ink leaves the very same page: nothing is copied for it.
            if (!changed) assertSame(before, session.document, "frame $f")
        }
        session.endErase()
        return out
    }

    @Test
    fun eraserFramesOnABigPage() {
        val doc = bigPage()
        val total = doc.strokes.sumOf { it.pointCount }
        val strokes = doc.strokes.size
        // Frames that touch no ink (the margin) and frames that cut strokes, each one gesture frame of 4 samples.
        val session = InkSession(doc)
        val miss = gesture(session, 60) { f, page -> List(4) { i -> sample(10.0, 100.0 + f * 40 + i * 10, page) } }
        val hit = gesture(session, 60) { f, page -> List(4) { i -> sample(100.0 + f * 12 + i * 3, 2000.0 + (f % 5) * 8, page) } }
        // The index the renderers use: built once per stroke list, queried per tile / page / sweep.
        val buildStart = System.nanoTime()
        val grid = StrokeGrid.build(doc.strokes, doc.sourceWidth, doc.sourceHeight)
        val build = (System.nanoTime() - buildStart) / 1e6
        val queryStart = System.nanoTime()
        var found = 0
        repeat(1000) { q -> found += grid.query(100.0, q * 15.0, 160.0, q * 15.0 + 60.0).size }
        val query = (System.nanoTime() - queryStart) / 1e6 / 1000
        val scanStart = System.nanoTime()
        var scanned = 0
        repeat(100) { q ->
            val sweep = doubleArrayOf(100.0, q * 150.0, 160.0, q * 150.0 + 60.0)
            for (stroke in doc.strokes) if (strokeMayBeTouched(stroke, sweep, 22.0, doc.sourceWidth, doc.sourceHeight)) scanned++
        }
        val scan = (System.nanoTime() - scanStart) / 1e6 / 100
        println("EraserHitBenchmark page: $total points in $strokes strokes")
        println("EraserHitBenchmark eraser frame, no ink hit: mean %.3f ms max %.3f ms".format(miss.drop(5).map { it.ms }.average(), miss.drop(5).maxOf { it.ms }))
        println("EraserHitBenchmark eraser frame, cutting ink: mean %.3f ms max %.3f ms, at most %d strokes walked".format(hit.drop(5).map { it.ms }.average(), hit.drop(5).maxOf { it.ms }, hit.maxOf { it.walked }))
        println("EraserHitBenchmark box reject of every stroke: %.3f ms per sweep; grid build %.1f ms, grid query %.4f ms".format(scan, build, query))
        // What keeps a frame cheap, counted instead of timed (a timing budget failed whenever the machine was busy):
        // a frame in the margin walks no stroke and changes nothing; a frame through the ink cuts it and walks only
        // the few strokes near the nib, never the page.
        assertTrue(miss.all { !it.changed && it.walked == 0 })
        assertTrue(hit.count { it.changed } > 0)
        assertTrue(hit.all { it.walked < strokes / 100 }, "most strokes walked by one frame: ${hit.maxOf { it.walked }} of $strokes")
        assertTrue(session.document.strokes.sumOf { it.pointCount } < total)
        // The grid and the box reject find the strokes of a region, and only a small share of the page.
        assertTrue(found > 0 && found < 1000 * strokes / 100, "grid: $found")
        assertTrue(scanned > 0 && scanned < 100 * strokes / 100, "box reject: $scanned")
    }

    private companion object {
        const val RADIUS = 22.0
    }
}
