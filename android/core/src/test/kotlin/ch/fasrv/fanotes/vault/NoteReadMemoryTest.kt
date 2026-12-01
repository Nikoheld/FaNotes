package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.ink.SyntheticInk
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Measures what decoding a handwriting file costs, so [defaultNoteReadLimit] rests on a number.
 *
 * Measured (JVM, synthetic pen strokes, 2 GB test heap), peak heap above the baseline while [NoteStore.readNote] runs,
 * divided by the file size, since the ink is read straight into point arrays (no JSON tree): v1 3.1x (21 MB) to 4.6x
 * (7 MB; up to 9x while other tests allocate beside it) and 9.8x for a 2 MB file, where fixed costs and sampling
 * noise weigh more; v2 2.5x (8 and 31 MB) to 2.7x
 * (2 MB). The retained [ch.fasrv.fanotes.ink.InkDocument] is 0.2x (v1) and 0.7x (v2) of the file. Before, with a JSON
 * tree of the ink, it was 17-19x (v1) and 31x (v2), and v1 files over a million JSON nodes did not open at all.
 * [NOTE_DECODE_EXPANSION] (12) and [NOTE_DECODE_EXPANSION_V2] (5) are rounded up for noise. The measurement is printed by [measureExpansion] (run with
 * `FANOTES_MEASURE=1`); the ordinary run only checks that the factor stays below the constant from 8 MB on.
 */
class NoteReadMemoryTest {
    private fun used(): Long { System.gc(); System.gc(); val r = Runtime.getRuntime(); return r.totalMemory() - r.freeMemory() }

    private fun measureExpansion(encoding: String, targetBytes: Int): Pair<Long, Double> {
        val dir = Files.createTempDirectory("famd-mem")
        try {
            val vault = DirectoryVault(dir)
            val bytes = if (encoding == "v2") SyntheticInk.v2File(targetBytes / 46) else SyntheticInk.v1File(targetBytes / 150)
            vault.write("Big.famd", bytes)
            val store = NoteStore(vault, noteReadLimit = { Long.MAX_VALUE })
            val before = used()
            var peak = 0L
            val sampler = Thread {
                while (!Thread.currentThread().isInterrupted) {
                    val r = Runtime.getRuntime(); peak = maxOf(peak, r.totalMemory() - r.freeMemory())
                    try { Thread.sleep(2) } catch (_: InterruptedException) { break }
                }
            }.also { it.isDaemon = true; it.start() }
            val note = store.readNote("Big.famd")
            sampler.interrupt(); sampler.join()
            val retained = used() - before
            assertTrue(note.document.strokes.isNotEmpty())
            if (System.getProperty("fanotes.measure") != null || System.getenv("FANOTES_MEASURE") != null) {
                println("MEASURE $encoding file=${bytes.size} peakFactor=${"%.1f".format((peak - before).toDouble() / bytes.size)} retainedFactor=${"%.1f".format(retained.toDouble() / bytes.size)}")
            }
            return bytes.size.toLong() to (peak - before).toDouble() / bytes.size
        } finally { dir.toFile().deleteRecursively() }
    }

    @Test
    fun decodeStaysBelowTheExpansionConstant() {
        for ((encoding, sizes) in listOf("v1" to listOf(2, 8, 24), "v2" to listOf(2, 8, 30))) for (mb in sizes) {
            val constant = if (encoding == "v2") NOTE_DECODE_EXPANSION_V2 else NOTE_DECODE_EXPANSION
            // The peak is sampled while other JVM threads (Gradle, a busy machine) allocate too, so one sample can
            // overshoot; a real regression exceeds the constant on every try, noise doesn't.
            var size = 0L
            var factor = Double.MAX_VALUE
            for (attempt in 1..3) {
                val (s, f) = measureExpansion(encoding, mb * 1024 * 1024)
                size = s; factor = minOf(factor, f)
                if (factor < constant) break
            }
            assertTrue(size > mb * 1024 * 1024 / 2, "file too small")
            // A 2 MB file is measured too, against twice the constant: its fixed costs are a large part of it.
            val bound = if (mb < 8) constant * 2 else constant
            assertTrue(factor < bound, "$encoding ${mb}MB expands ${factor}x")
        }
    }

    @Test
    fun readLimitIsAHalfOfTheFreeHeapOverTheExpansion() {
        val gib = 1024L * 1024 * 1024
        assertEquals(1024L * 1024, noteReadLimitFor(0))
        assertEquals(1024L * 1024, noteReadLimitFor(10L * 1024 * 1024))
        assertEquals(gib / (NOTE_DECODE_EXPANSION * 2), noteReadLimitFor(gib))
        // 128 MB free: about 5 MB of v1, 12.8 MB of v2, so a 32 MB note is refused instead of crashing.
        assertTrue(noteReadLimitFor(128L * 1024 * 1024) < 6L * 1024 * 1024)
        assertTrue(v2ReadLimit(noteReadLimitFor(128L * 1024 * 1024)) < 13L * 1024 * 1024)
        // A large-heap phone with 512 MB free opens the largest v2 note any client writes (a 32 MiB payload).
        assertTrue(v2ReadLimit(noteReadLimitFor(512L * 1024 * 1024)) > 34L * 1024 * 1024)
        assertEquals(Long.MAX_VALUE, v2ReadLimit(Long.MAX_VALUE))
    }
}
