package ch.fasrv.fanotes.ink

import kotlin.math.sin
import kotlin.test.Test
import kotlin.test.assertTrue

/** Eraser hit-testing on a 720k-point page: what one frame of an eraser gesture costs. Prints its numbers. */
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

    @Test
    fun eraserFramesOnABigPage() {
        val doc = bigPage()
        val total = doc.strokes.sumOf { it.pointCount }
        // Frames that touch no ink (the margin) and frames that cut strokes, each one gesture frame of 4 samples.
        val session = InkSession(doc)
        session.beginErase()
        val miss = ArrayList<Double>()
        repeat(60) { f ->
            val samples = List(4) { i -> sample(10.0, 100.0 + f * 40 + i * 10, session.document) }
            val start = System.nanoTime()
            session.eraseSamples(samples, 22.0, "2026-12-01T08:00:00.000Z")
            miss += (System.nanoTime() - start) / 1e6
        }
        session.endErase()
        session.beginErase()
        val hit = ArrayList<Double>()
        repeat(60) { f ->
            val samples = List(4) { i -> sample(100.0 + f * 12 + i * 3, 2000.0 + (f % 5) * 8, session.document) }
            val start = System.nanoTime()
            session.eraseSamples(samples, 22.0, "2026-12-01T08:00:00.000Z")
            hit += (System.nanoTime() - start) / 1e6
        }
        session.endErase()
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
        println("EraserHitBenchmark page: $total points in ${doc.strokes.size} strokes")
        println("EraserHitBenchmark eraser frame, no ink hit: mean %.3f ms max %.3f ms".format(miss.drop(5).average(), miss.drop(5).max()))
        println("EraserHitBenchmark eraser frame, cutting ink: mean %.3f ms max %.3f ms".format(hit.drop(5).average(), hit.drop(5).max()))
        println("EraserHitBenchmark box reject of every stroke: %.3f ms per sweep; grid build %.1f ms, grid query %.4f ms".format(scan, build, query))
        assertTrue(found > 0 && scanned > 0)
        // Generous CI budgets: one eraser frame stays far below a frame of 32 ms on this machine.
        assertTrue(hit.drop(5).max() < 60.0)
        assertTrue(miss.drop(5).max() < 30.0)
    }
}
