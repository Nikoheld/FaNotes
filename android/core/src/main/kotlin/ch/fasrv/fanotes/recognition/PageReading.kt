package ch.fasrv.fanotes.recognition

import ch.fasrv.fanotes.ink.InkStroke
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max

/*
 * What the search knows about a handwritten page, the twin of `fanotes/src/lib/pageReading.ts`:
 * `fanotes/scripts/fixtures/page-reading-cases.json` holds both to the same results.
 */

/** Goes up when the reading gets better: a page read by an older reader is read again when its note is opened. */
const val SEARCH_READER_VERSION = 1

/** One written line: [y] its centre and [half] half its height, both as a fraction of the page. */
data class ReadLine(val y: Double, val half: Double, val text: String)

private val CORRECTED_LINE = Regex("^\\d+\\.\\d{5}\\t")
private val POSITIONED_LINE = Regex("^(\\d+(?:\\.\\d+)?)\\t(.*)$")
private val WORD = Regex("[\\p{L}\\p{N}]+")
private val SPACES = Regex("\\s+")

/** Every line has four decimals; a fifth one marks words the user corrected. Older versions read both the same way. */
fun isCorrectedLine(line: String): Boolean = CORRECTED_LINE.containsMatchIn(line.trim())

private fun parseLine(line: String): Pair<Double?, String> {
    val match = POSITIONED_LINE.find(line.trim()) ?: return null to line.trim()
    return match.groupValues[1].toDouble().coerceIn(0.0, 1.0) to match.groupValues[2].trim()
}

private fun line(y: Double, text: String, corrected: Boolean) =
    "${(if (corrected) "%.5f" else "%.4f").format(Locale.US, y.coerceIn(0.0, 1.0))}\t$text"

/** Line [at] of [lines] as one the user corrected; a line without a position gets the one its neighbours give it. */
fun markCorrectedLine(lines: List<String>, at: Int): String = markWritten(lines.filter { parseLine(it).second.isNotEmpty() }, lines.take(at).count { parseLine(it).second.isNotEmpty() })

private fun markWritten(lines: List<String>, at: Int): String {
    val parsed = lines.map(::parseLine)
    val before = (at downTo 0).firstOrNull { parsed[it].first != null }
    val after = (at until parsed.size).firstOrNull { parsed[it].first != null }
    val y = when {
        before != null && after != null && before != after -> {
            val from = parsed[before].first!!
            from + (parsed[after].first!! - from) * ((at - before).toDouble() / (after - before))
        }
        before != null -> parsed[before].first!!
        after != null -> parsed[after].first!!
        parsed.size == 1 -> 0.15
        else -> at.toDouble() / (parsed.size - 1)
    }
    return line(y, parsed[at].second, corrected = true)
}

private fun words(text: String): List<String> = WORD.findAll(text.lowercase(Locale.GERMAN)).map { it.value }.toList()
private fun plain(word: String) = words(word).joinToString("")

/** Pairs of equal words of two lines, in order (longest common subsequence). */
private fun commonWords(left: List<String>, right: List<String>): List<Pair<Int, Int>> {
    val best = Array(left.size + 1) { IntArray(right.size + 1) }
    for (a in left.indices.reversed()) for (b in right.indices.reversed()) {
        best[a][b] = if (left[a] == right[b]) best[a + 1][b + 1] + 1 else max(best[a + 1][b], best[a][b + 1])
    }
    val pairs = ArrayList<Pair<Int, Int>>()
    var a = 0
    var b = 0
    while (a < left.size && b < right.size) {
        if (left[a] == right[b]) pairs += a++ to b++ else if (best[a + 1][b] >= best[a][b + 1]) a++ else b++
    }
    return pairs
}

/** The corrected line with the words that were written onto it since. */
fun correctedWithNewWords(corrected: String, read: String): String {
    val own = corrected.split(SPACES).filter { it.isNotEmpty() }
    val fresh = read.split(SPACES).filter { it.isNotEmpty() }
    val out = ArrayList<String>()
    var a = 0
    var b = 0
    for ((nextA, nextB) in commonWords(own.map(::plain), fresh.map(::plain)) + (own.size to fresh.size)) {
        val kept = own.subList(a, nextA)
        out += kept
        // The new reading of the corrected words themselves is dropped; what is clearly longer than they are was written later.
        val length = plain(kept.joinToString("")).length
        var skip = b
        var seen = 0
        while (skip < nextB && kept.isNotEmpty() && seen < length - 1) seen += plain(fresh[skip++]).length
        out += fresh.subList(skip.coerceAtMost(nextB), nextB)
        if (nextA < own.size) out += own[nextA]
        a = nextA + 1
        b = nextB + 1
    }
    return out.joinToString(" ")
}

private class StoredLine(val y: Double, val text: String, val corrected: Boolean)

/** How the page moved since the positions were stored (it grew): told by the lines that read the same now. */
private fun positionMap(stored: List<StoredLine>, fresh: List<ReadLine>): (Double) -> Double {
    val pairs = ArrayList<Pair<Double, Double>>()
    var from = 0
    for (line in stored) {
        val own = words(line.text)
        if (own.sumOf { it.length } < 6) continue
        val at = (from until fresh.size).firstOrNull { index ->
            val other = words(fresh[index].text)
            commonWords(own, other).size >= 0.6 * max(own.size, other.size)
        } ?: continue
        pairs += line.y to fresh[at].y
        from = at + 1
    }
    if (pairs.isEmpty()) return { it }
    val (firstOld, firstNew) = pairs.first()
    val (lastOld, lastNew) = pairs.last()
    if (lastOld - firstOld < 0.05) return { if (firstOld > 0) it * (firstNew / firstOld) else it }
    val scale = (lastNew - firstNew) / (lastOld - firstOld)
    return { firstNew + (it - firstOld) * scale }
}

/** A stored line with no stroke this close (page fraction) was erased. */
private const val SUPPORT_RADIUS = 0.04

/**
 * The note's transcript after the page was read: the read lines, except where the user corrected a line. A corrected
 * line goes only when its ink is gone. [strokeYs]: centre of every handwriting stroke.
 */
fun mergeReadLines(existing: String, fresh: List<ReadLine>, strokeYs: List<Double>): String {
    val stored = existing.split('\n').map { it.trim() }.filter { it.isNotEmpty() }.mapNotNull { raw ->
        val (y, text) = parseLine(raw)
        if (y == null || text.isEmpty()) null else StoredLine(y, text, isCorrectedLine(raw))
    }
    val out = fresh.map { StoredLine(it.y, it.text, false) }.toMutableList()
    if (stored.any { it.corrected }) {
        val moved = positionMap(stored, fresh)
        val taken = HashSet<Int>()
        for (entry in stored) {
            if (!entry.corrected) continue
            val y = moved(entry.y).coerceIn(0.0, 1.0)
            val best = fresh.indices
                .filter { it !in taken && abs(fresh[it].y - y) <= max(fresh[it].half, 0.004) }
                .minByOrNull { abs(fresh[it].y - y) }
            if (best != null) {
                taken += best
                out[best] = StoredLine(fresh[best].y, correctedWithNewWords(entry.text, fresh[best].text), true)
            } else if (strokeYs.any { abs(it - y) <= SUPPORT_RADIUS }) {
                out += StoredLine(y, entry.text, true)
            }
        }
    }
    return out.sortedBy { it.y }.take(TRANSCRIPT_MAX_LINES).joinToString("\n") { line(it.y, it.text, it.corrected) }
}

/** What the search looks through: the reading of this device's store, then the lines of the note that say something else. */
fun searchableTranscript(stored: String, reading: String?): String {
    if (reading.isNullOrBlank()) return stored
    val known = reading.split('\n').flatMap { words(parseLine(it).second) }.toHashSet()
    val extra = stored.split('\n').filter { raw -> words(parseLine(raw).second).any { it !in known } }
    return (listOf(reading) + extra).joinToString("\n")
}

fun strokeCentre(stroke: InkStroke): Double = stroke.points.sumOf { it.y } / stroke.points.size.coerceAtLeast(1)

/**
 * Name of a page's ink in the store of readings: SHA-256 over the reader version and every point on the 1/65535 grid
 * the note file keeps, so the same ink has the same name before and after a save, and changed ink never finds it.
 */
fun inkReadingKey(strokes: List<InkStroke>, version: Int = SEARCH_READER_VERSION): String {
    val digest = MessageDigest.getInstance("SHA-256")
    fun head(first: Int, second: Int) = digest.update(ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putInt(first).putInt(second).array())
    head(version, strokes.size)
    for (stroke in strokes) {
        head(stroke.points.size, 0)
        val buffer = ByteBuffer.allocate(stroke.points.size * 4).order(ByteOrder.LITTLE_ENDIAN)
        for (point in stroke.points) {
            buffer.putShort(Math.round(point.x.coerceIn(0.0, 1.0) * 65535).toInt().toShort())
            buffer.putShort(Math.round(point.y.coerceIn(0.0, 1.0) * 65535).toInt().toShort())
        }
        digest.update(buffer.array())
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
}
