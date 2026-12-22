package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.recognition.markCorrectedLine
import java.util.Locale

/**
 * The handwriting margin: positioned transcript lines and a one-word correction.
 * Ported from `fanotes/src/lib/marginTranscript.ts`.
 */

data class MarginLine(val y: Double?, val text: String)

fun formatTranscriptLine(y: Double, text: String): String {
    val clamped = y.coerceIn(0.0, 1.0)
    val body = text.replace(Regex("""\s+"""), " ").trim()
    return "${"%.4f".format(Locale.US, clamped)}\t$body"
}

/**
 * The transcript with [recognized] added, or null when the text is already stored. Stored lines have their whitespace
 * collapsed (see [formatTranscriptLine]), so a multi-line recognition is compared the same way, not line by line.
 */
fun mergeRecognizedTranscript(previous: String, anchorY: Double, recognized: String): String? {
    val folded = recognized.replace(Regex("""\s+"""), " ").trim().lowercase(Locale.GERMAN)
    val bodies = previous.split('\n').map { line -> line.substringAfter('\t', line).trim().lowercase(Locale.GERMAN) }
    if (bodies.any { it == folded }) return null
    return listOf(previous.trim(), formatTranscriptLine(anchorY, recognized)).filter { it.isNotEmpty() }.joinToString("\n")
}

fun marginLinesFromTranscript(transcript: String): List<MarginLine> =
    transcript.split('\n')
        .map { it.trim() }
        .filter { it.isNotEmpty() }
        .map { line ->
            val parsed = parseMarginLine(line)
            MarginLine(parsed.first, parsed.second)
        }
        .filter { it.text.isNotEmpty() }
        .take(80)

/**
 * Replace the first whole-word occurrence, or with [lineIndex] the first one on that line only (the n-th
 * non-empty line, the same numbering [marginLinesFromTranscript] uses). The line keeps its page position and is marked as corrected.
 * [to] is inserted literally: `$` and `\` are ordinary characters.
 */
fun replaceTranscriptWord(transcript: String, from: String, to: String, lineIndex: Int? = null): String {
    if (from.isEmpty()) return transcript
    val pattern = Regex("""(^|\s)${Regex.escape(from)}(?=\s|${'$'})""")
    val replacement = "\$1" + Regex.escapeReplacement(to)
    if (lineIndex == null) return pattern.replaceFirst(transcript, replacement)
    // Same filtering as marginLinesFromTranscript: blank lines and lines without text do not count.
    val rows = transcript.split('\n')
    var seen = -1
    for (i in rows.indices) {
        val trimmed = rows[i].trim()
        if (trimmed.isEmpty() || parseMarginLine(trimmed).second.isEmpty()) continue
        seen++
        if (seen < lineIndex) continue
        if (seen > lineIndex) break
        val replaced = pattern.replaceFirst(rows[i], replacement)
        if (replaced == rows[i]) return transcript
        val next = rows.mapIndexed { index, row -> if (index == i) replaced else row }
        return next.mapIndexed { index, row -> if (index == i) markCorrectedLine(next, i) else row }.joinToString("\n")
    }
    return transcript
}

private fun parseMarginLine(line: String): Pair<Double?, String> {
    val match = Regex("""^(\d+(?:\.\d+)?)\t(.*)$""").find(line.trim()) ?: return null to line.trim()
    val y = match.groupValues[1].toDoubleOrNull() ?: return null to line.trim()
    if (!y.isFinite()) return null to line.trim()
    return y.coerceIn(0.0, 1.0) to match.groupValues[2].trim()
}
