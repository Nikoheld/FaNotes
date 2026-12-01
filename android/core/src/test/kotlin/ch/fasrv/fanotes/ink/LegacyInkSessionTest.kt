package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.stringify
import kotlin.math.abs
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The page-grow and undo rules as they were before strokes kept their stored numbers and were read through grows:
 * every grow rewrote every point of the page and of every undo snapshot. [InkSession] must give exactly (bit for bit)
 * the coordinates this reference gives, so a save stores what the old code stored.
 */
private class LegacySession(var document: InkDocument) {
    private var live = ArrayList<StrokePoint>()
    private val undo = ArrayDeque<List<InkStroke>>()
    private val redo = ArrayDeque<List<InkStroke>>()
    private var eraseCarry: EraserCarry? = null
    private var erasePushed = false

    private fun remap(strokes: List<InkStroke>, pw: Double, ph: Double, nw: Double, nh: Double, px: Double, py: Double) = strokes.map { stroke ->
        stroke.copy(points = stroke.points.map { it.copy(x = keepMarkOnPage(it.x, pw, nw, px), y = keepMarkOnPage(it.y, ph, nh, py)) })
    }

    fun beginStroke() { live = ArrayList() }

    fun addSample(point: StrokePoint): Boolean {
        val pw = document.sourceWidth
        val ph = document.sourceHeight
        val grown = growPageFromMark(pw, ph, document.originX, document.originY, point.x * pw / pw, point.y * ph / ph)
        var padX = 0.0
        var padY = 0.0
        if (!(grown.padX == 0.0 && grown.padY == 0.0 && grown.width == pw && grown.height == ph)) {
            padX = grown.padX
            padY = grown.padY
            document = document.copy(
                sourceWidth = grown.width, sourceHeight = grown.height,
                originX = document.originX + grown.padX.coerceAtLeast(0.0), originY = document.originY + grown.padY.coerceAtLeast(0.0),
                strokes = remap(document.strokes, pw, ph, grown.width, grown.height, grown.padX, grown.padY),
            )
            if (!(abs(grown.width - pw) < STAY_PUT_PAD_EPSILON && abs(grown.height - ph) < STAY_PUT_PAD_EPSILON && padX == 0.0 && padY == 0.0)) {
                val u = undo.map { remap(it, pw, ph, grown.width, grown.height, padX, padY) }
                val r = redo.map { remap(it, pw, ph, grown.width, grown.height, padX, padY) }
                undo.clear(); undo.addAll(u); redo.clear(); redo.addAll(r)
            }
            live = live.mapTo(ArrayList()) { it.copy(x = keepMarkOnPage(it.x, pw, grown.width, padX), y = keepMarkOnPage(it.y, ph, grown.height, padY)) }
        }
        val mapped = point.copy(
            x = keepMarkOnPage(point.x, pw, document.sourceWidth, padX),
            y = keepMarkOnPage(point.y, ph, document.sourceHeight, padY),
            pressure = point.pressure.coerceIn(0.0, 1.0),
        )
        val previous = live.lastOrNull()
        when {
            previous == null || !isInkCorridorLeap(previous, mapped) -> live.add(mapped)
            live.size == 1 && previous.y < INK_FIRST_POINT_RESTART_Y -> live = arrayListOf(mapped)
            else -> return false
        }
        return true
    }

    private fun push() {
        undo.addLast(document.strokes)
        if (undo.size > 100) undo.removeFirst()
        redo.clear()
    }

    fun endStroke(style: StrokeStyle) {
        val points = live
        live = ArrayList()
        if (points.isEmpty()) return
        val stroke = InkStroke(points, style.baseWidth, style.pressureEnabled, style.color, style.purpose, style.brush, style.opacity ?: brushOpacity(style.brush) ?: 1.0, style.colorEffect)
        push()
        document = document.copy(strokes = document.strokes + stroke)
    }

    fun undo(): Boolean {
        val previous = undo.removeLastOrNull() ?: return false
        redo.addLast(document.strokes)
        document = document.copy(strokes = previous)
        eraseCarry = null
        return true
    }

    fun redo(): Boolean {
        val next = redo.removeLastOrNull() ?: return false
        undo.addLast(document.strokes)
        document = document.copy(strokes = next)
        eraseCarry = null
        return true
    }

    fun erase(samples: List<StrokePoint>, radius: Double) {
        eraseCarry = null
        erasePushed = false
        val width = document.sourceWidth
        val height = document.sourceHeight
        val path = eraserSweep(eraseCarry, samples, width, height)
        eraseCarry = eraserCarryOf(samples, width, height) ?: eraseCarry
        val sweep = sweepBounds(path, width, height) ?: return
        var next: MutableList<InkStroke>? = null
        val strokes = document.strokes
        for (index in strokes.indices) {
            val stroke = strokes[index]
            val pieces = if (strokeMayBeTouched(stroke, sweep, radius, width, height)) splitStroke(stroke, path, radius, width, height) else null
            if (pieces == null) { next?.add(stroke); continue }
            if (next == null) next = ArrayList<InkStroke>().also { it.addAll(strokes.subList(0, index)) }
            next.addAll(pieces)
        }
        if (next == null) return
        push()
        document = document.copy(strokes = next)
        eraseCarry = null
    }
}

class LegacyInkSessionTest {
    private val now = "2026-12-01T08:00:00.000Z"

    private fun assertSame(legacy: InkDocument, current: InkDocument, where: String) {
        assertEquals(legacy.sourceWidth, current.sourceWidth, "$where: width")
        assertEquals(legacy.sourceHeight, current.sourceHeight, "$where: height")
        assertEquals(legacy.originX, current.originX, "$where: originX")
        assertEquals(legacy.originY, current.originY, "$where: originY")
        assertEquals(legacy.strokes.size, current.strokes.size, "$where: strokes")
        for ((index, pair) in legacy.strokes.zip(current.strokes).withIndex()) {
            val (a, b) = pair
            assertEquals(a.pointCount, b.pointCount, "$where stroke $index")
            for (i in 0 until a.pointCount) {
                assertEquals(a.x(i).toRawBits(), b.x(i).toRawBits(), "$where stroke $index point $i x")
                assertEquals(a.y(i).toRawBits(), b.y(i).toRawBits(), "$where stroke $index point $i y")
                assertEquals(a.pressure(i), b.pressure(i), "$where stroke $index point $i pressure")
            }
            assertEquals(a.toJson().fields["points"]!!.stringify(), b.toJson().fields["points"]!!.stringify(), "$where stroke $index json")
        }
    }

    @Test
    fun growsUndoAndRedoGiveTheCoordinatesTheOldCodeGave() {
        var grows = 0
        repeat(60) { seed ->
            val random = Random(seed)
            val start = newInkDocument("Seite", "dots", now)
            val legacy = LegacySession(start)
            val session = InkSession(start)
            val style = StrokeStyle(color = "#2457d6")
            repeat(40) { step ->
                when (random.nextInt(10)) {
                    in 0..5 -> {
                        // A stroke, now and then into a margin so the page grows (right, bottom, left, top).
                        val edge = random.nextInt(6)
                        var x = when (edge) { 0 -> 0.97; 2 -> 0.02; else -> random.nextDouble(0.15, 0.85) }
                        var y = when (edge) { 1 -> 0.97; 3 -> 0.02; else -> random.nextDouble(0.15, 0.85) }
                        val before = session.document.sourceWidth * session.document.sourceHeight
                        legacy.beginStroke(); session.beginStroke()
                        repeat(random.nextInt(2, 25)) { i ->
                            val point = StrokePoint(x, y, i * 8.0, random.nextDouble(0.1, 1.0), 0.0, 0.0, "pen")
                            assertEquals(legacy.addSample(point), session.addSample(point), "seed $seed step $step sample")
                            x += random.nextDouble(-0.004, 0.006)
                            y += random.nextDouble(-0.002, 0.003)
                        }
                        legacy.endStroke(style)
                        session.endStroke(style, now)
                        if (session.document.sourceWidth * session.document.sourceHeight != before) grows++
                    }
                    6, 7 -> assertEquals(legacy.undo(), session.undo(), "seed $seed step $step undo")
                    8 -> assertEquals(legacy.redo(), session.redo(), "seed $seed step $step redo")
                    else -> {
                        val target = session.document.strokes.randomOrNull(random) ?: return@repeat
                        val hit = target.point(target.pointCount / 2)
                        legacy.erase(listOf(hit), 6.0)
                        session.erase(listOf(hit), 6.0, now)
                    }
                }
                assertSame(legacy.document, session.document, "seed $seed step $step")
            }
            // Everything undone and redone again: still the same numbers.
            while (legacy.undo()) assertTrue(session.undo())
            assertSame(legacy.document, session.document, "seed $seed all undone")
            while (legacy.redo()) assertTrue(session.redo())
            assertSame(legacy.document, session.document, "seed $seed all redone")
        }
        assertTrue(grows > 100, "the scenarios grow the page ($grows)")
    }

    @Test
    fun aGrowCopiesNoPointAndKeepsStrokeIds() {
        val document = SyntheticInk.document(strokes = 50, pointsPerStroke = 100).copy(sourceWidth = 900.0, sourceHeight = 1273.0)
        val session = InkSession(document)
        session.beginStroke()
        session.addSample(StrokePoint(0.99, 0.5, 0.0, 0.5, 0.0, 0.0, "pen"))
        assertTrue(session.document.sourceWidth > 900.0)
        for ((before, after) in document.strokes.zip(session.document.strokes)) {
            assertTrue(before.block === after.block, "the points are shared")
            assertEquals(before.id, after.id)
        }
    }

    @Test
    fun historyIsBoundedByMemoryAndTheNewestStepStays() {
        // 1200 strokes of 2000 points; each step drops 100 of them (200k points, about 5 MB the history alone keeps).
        val big = SyntheticInk.document(strokes = 1_200, pointsPerStroke = 2_000)
        val session = InkSession(big)
        repeat(12) { session.dropStrokes((0 until 100).toSet(), now) }
        assertEquals(0, session.document.strokes.size)
        session.undo()
        assertTrue(session.historyHeapBytes <= HISTORY_BUDGET_BYTES, "history holds ${session.historyHeapBytes shr 20} MB")
        val kept = session.undoDepth + 1
        assertTrue(kept in 2 until 12, "steps kept: $kept")
        while (session.undo()) Unit
        assertEquals(100 * kept, session.document.strokes.size)
        // A step larger than the whole budget (clearing the page) still stays undoable.
        val huge = InkSession(SyntheticInk.document(strokes = 1_000, pointsPerStroke = 2_000))
        huge.clearInk(now)
        huge.beginStroke()
        huge.addSample(StrokePoint(0.3, 0.3, 0.0, 0.5, 0.0, 0.0, "pen"))
        huge.endStroke(StrokeStyle(), now)
        assertTrue(huge.undo())
        assertTrue(huge.undo(), "the clear is still there right after it")
        assertEquals(1_000, huge.document.strokes.size)
    }
}
