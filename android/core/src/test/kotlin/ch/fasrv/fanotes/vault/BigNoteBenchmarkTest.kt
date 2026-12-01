package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.SyntheticInk
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * Big handwriting notes (synthetic: a 720k-point, 32 MB v2 file, the most the 32 Mi-char cap allows, and a 1M-point
 * document in memory): open, save one added stroke, undo/redo and a
 * page grow, with their heap and time printed as `BENCH ...` lines (also appended to `build/bench.txt`). The budgets
 * are generous so a busy CI machine passes; they still catch the old behaviour (a note this size could not be opened
 * or saved, and a grow copied every point of every undo step).
 */
class BigNoteBenchmarkTest {
    private val now = "2026-12-01T09:00:00.000Z"
    private val points = (System.getProperty("fanotes.bench.points") ?: "1000000").toInt()

    /** The most points a v2 file holds under the 32 Mi-char payload cap is about 745k (45 chars each). */
    private val filePoints = minOf(points, 720_000)

    private fun used(): Long {
        repeat(3) { System.gc() }
        val r = Runtime.getRuntime()
        return r.totalMemory() - r.freeMemory()
    }

    private fun report(line: String) {
        println("BENCH $line")
        runCatching { java.io.File("build/bench.txt").appendText("BENCH $line\n") }
    }

    /** Runs [block] while a thread samples the heap; returns the result and the peak heap above [base]. */
    private fun <T> peakOf(base: Long, block: () -> T): Pair<T, Long> {
        var peak = 0L
        val sampler = Thread {
            while (!Thread.currentThread().isInterrupted) {
                val r = Runtime.getRuntime()
                peak = maxOf(peak, r.totalMemory() - r.freeMemory())
                try { Thread.sleep(1) } catch (_: InterruptedException) { break }
            }
        }.also { it.isDaemon = true; it.start() }
        val result = block()
        sampler.interrupt(); sampler.join()
        return result to maxOf(0L, peak - base)
    }

    private fun stroke(session: InkSession, x: Double, y: Double, n: Int = 40) {
        session.beginStroke()
        for (i in 0 until n) session.addSample(StrokePoint(x + i * 0.0004, y + (i % 5) * 0.0002, 10.0 + i, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#2457d6"), now)
    }

    @Test
    fun aMillionPointNoteOpensSavesAndUndoes() {
        val dir = Files.createTempDirectory("fanotes-big")
        try {
            val vault = DirectoryVault(dir)
            vault.write("Gross.famd", SyntheticInk.v2File(filePoints))
            val size = vault.size("Gross.famd")
            val store = NoteStore(vault, noteReadLimit = { Long.MAX_VALUE })

            val base = used()
            val started = System.nanoTime()
            val (note, peak) = peakOf(base) { store.readNote("Gross.famd") }
            val openMs = (System.nanoTime() - started) / 1_000_000
            val retained = used() - base
            val count = note.document.strokes.sumOf { it.points.size.toLong() }
            report("open points=$count file=$size ms=$openMs peakMB=${peak shr 20} retainedMB=${retained shr 20} " +
                "bytesPerPoint=${if (count > 0) retained / count else -1} peakFactor=${"%.2f".format(peak.toDouble() / size)} tooLarge=${note.inkTooLarge}")
            assertFalse(note.inkTooLarge, "a 1M-point note must open")
            assertEquals(filePoints.toLong(), count)
            assertTrue(retained / count <= 64, "retained ${retained / count} B per point")

            val session = InkSession(note.document)
            stroke(session, 0.4, 0.5)
            val saveStart = System.nanoTime()
            val saved = store.save(note, session.document, note.markdown, now, guardDisk = true)
            val saveMs = (System.nanoTime() - saveStart) / 1_000_000
            val written = vault.size("Gross.famd")
            val copied = ch.fasrv.fanotes.famd.FamdWriteStats.copiedStrokes
            val encoded = ch.fasrv.fanotes.famd.FamdWriteStats.encodedStrokes
            report("save-one-stroke ms=$saveMs bytesWritten=$written strokesCopied=$copied strokesEncoded=$encoded")
            assertEquals(1, encoded, "only the new stroke is encoded")
            assertEquals(note.document.strokes.size, copied)
            val again = store.readNote("Gross.famd")
            assertEquals(filePoints.toLong() + 40, again.document.strokes.sumOf { it.points.size.toLong() })
            assertTrue(saveMs < 60_000, "save took $saveMs ms")

            // A second save of the reopened note writes the same bytes (fixed point).
            val bytesBefore = vault.read("Gross.famd")!!
            store.save(again, again.document, again.markdown, again.document.updatedAt, guardDisk = true)
            val bytesAfter = vault.read("Gross.famd")!!
            // The page statistics count saves; everything in front of them (text, ink) is the same.
            fun inkPart(bytes: ByteArray): String {
                val text = bytes.decodeToString()
                return text.substring(text.indexOf("-->\n{") + 4, text.indexOf(",\"pageStats\""))
            }
            assertEquals(bytesBefore.size, bytesAfter.size)
            assertTrue(inkPart(bytesBefore) == inkPart(bytesAfter), "re-save of an unedited big note must keep its ink byte-identical")
            assertEquals(again.document.strokes.size, ch.fasrv.fanotes.famd.FamdWriteStats.copiedStrokes)
            assertTrue(saved.diskStamp != null)
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun undoRedoAndGrowOnAMillionPointsStayBounded() {
        val document = SyntheticInk.document(strokes = points / 200, pointsPerStroke = 200)
        val session = InkSession(document)
        val base = used()
        val started = System.nanoTime()
        repeat(1000) { stroke(session, 0.2 + (it % 20) * 0.02, 0.3 + (it / 20) * 0.001, n = 20) }
        val drawMs = (System.nanoTime() - started) / 1_000_000
        val afterDraw = used() - base
        val undoStart = System.nanoTime()
        var undone = 0
        while (session.undo()) undone++
        var redone = 0
        while (session.redo()) redone++
        val undoMs = (System.nanoTime() - undoStart) / 1_000_000
        val afterUndo = used() - base
        report("undo-redo strokes=1000 drawMs=$drawMs undoRedoMs=$undoMs undone=$undone redone=$redone heapAfterDrawMB=${afterDraw shr 20} heapAfterUndoRedoMB=${afterUndo shr 20}")
        assertTrue(afterDraw < 256L shl 20, "1000 strokes on a big note held ${afterDraw shr 20} MB")

        // A grow at the right edge: every stroke and every undo step keeps its page pixel.
        val growBase = used()
        val growStart = System.nanoTime()
        val (_, growPeak) = peakOf(growBase) {
            session.beginStroke()
            session.addSample(StrokePoint(0.995, 0.5, 1.0, 0.5, 0.0, 0.0, "pen"))
            session.addSample(StrokePoint(0.996, 0.5, 2.0, 0.5, 0.0, 0.0, "pen"))
            session.endStroke(StrokeStyle(), now)
        }
        val growMs = (System.nanoTime() - growStart) / 1_000_000
        val growRetained = used() - growBase
        report("grow points=$points ms=$growMs peakMB=${growPeak shr 20} retainedMB=${growRetained shr 20} width=${session.document.sourceWidth}")
        assertTrue(session.document.sourceWidth > document.sourceWidth, "the page grew")
        assertTrue(growRetained < 128L shl 20, "a grow retained ${growRetained shr 20} MB")
    }
}
