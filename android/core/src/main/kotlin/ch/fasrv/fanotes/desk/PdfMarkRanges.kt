package ch.fasrv.fanotes.desk

/**
 * PDF text marks on the Android text layer.
 *
 * The desktop paints a mark on the pdf.js text spans that cover its quote (`spanIndexesForQuotes`,
 * `unmarkPdfSpans` in `fanotes/src/lib/pdfTextMarks.ts`). Android has no spans: `PdfRenderer` gives the page text
 * as one string and answers selections by character index. So the same rules run on character ranges here:
 *
 * - a quote is found in the page text regardless of white space (pdf.js and PDFium do not break lines and runs at
 *   the same places), case-sensitive like the desktop;
 * - a mark with `nth` paints only that occurrence (counted at every start, overlapping ones included), without it
 *   every non-overlapping occurrence;
 * - taking the highlight off a range keeps the rest of each touched passage as pieces pinned to their occurrence.
 *
 * Ranges are `[start, end)` indexes into the raw page text, the indexes `SelectionBoundary(int)` takes.
 */

/** One painted passage of a mark. */
data class PdfMarkRange(val markId: String, val kind: String, val start: Int, val end: Int, val color: String? = null)

/** The page text without white space, and where each kept character sits in the raw text. */
class PdfPageTextIndex(val raw: String) {
    val compact: String
    private val rawAt: IntArray

    init {
        val builder = StringBuilder(raw.length)
        val at = IntArray(raw.length)
        var count = 0
        for (index in raw.indices) {
            if (raw[index].isWhitespace()) continue
            builder.append(raw[index])
            at[count] = index
            count += 1
        }
        compact = builder.toString()
        rawAt = at.copyOf(count)
    }

    /** Raw range of the compact range `[from, to)`. */
    fun rawRange(from: Int, to: Int): IntRange? {
        if (from < 0 || to > rawAt.size || from >= to) return null
        return rawAt[from]..rawAt[to - 1]
    }

    /** First compact index at or after raw index [rawIndex]. */
    fun compactAtOrAfter(rawIndex: Int): Int {
        var low = 0
        var high = rawAt.size
        while (low < high) {
            val mid = (low + high) ushr 1
            if (rawAt[mid] < rawIndex) low = mid + 1 else high = mid
        }
        return low
    }
}

private fun compactOf(value: String) = value.filterNot { it.isWhitespace() }

/** Every start of [needle] in [text], overlapping ones included. */
internal fun quoteStarts(text: String, needle: String): List<Int> {
    if (needle.isEmpty()) return emptyList()
    val starts = ArrayList<Int>()
    var at = text.indexOf(needle)
    while (at >= 0) {
        starts += at
        at = text.indexOf(needle, at + 1)
    }
    return starts
}

/** The context stored next to a quote that starts at [start] and is [length] long in the compact page text. */
fun pdfContextAround(compact: String, start: Int, length: Int): Pair<String, String> {
    val end = (start + length).coerceAtMost(compact.length)
    return compact.substring((start - PDF_CONTEXT_LENGTH).coerceAtLeast(0), start) to
        compact.substring(end, (end + PDF_CONTEXT_LENGTH).coerceAtMost(compact.length))
}

private fun commonSuffix(left: String, right: String): Int {
    var length = 0
    while (length < left.length && length < right.length && left[left.length - 1 - length] == right[right.length - 1 - length]) length += 1
    return length
}

private fun commonPrefix(left: String, right: String): Int {
    var length = 0
    while (length < left.length && length < right.length && left[length] == right[length]) length += 1
    return length
}

/**
 * The occurrence an exact anchor points at: the one whose surroundings in the compact page text match the stored
 * context best (the longest shared run on both sides), the nearest to `nth` on a tie. Null when no occurrence has any
 * context in common, so the caller falls back to `nth` alone. Same rule as `anchoredOccurrence` on the desktop.
 */
private fun anchoredStart(compact: String, needle: String, mark: PdfTextMark): Int? {
    val pre = mark.pre.orEmpty()
    val post = mark.post.orEmpty()
    if (pre.isEmpty() && post.isEmpty()) return null
    var best = -1
    var bestRank = 0
    var bestScore = 0
    var rank = 0
    var at = compact.indexOf(needle)
    while (at >= 0) {
        val end = at + needle.length
        val score = commonSuffix(pre, compact.substring((at - pre.length).coerceAtLeast(0), at)) +
            commonPrefix(post, compact.substring(end, (end + post.length).coerceAtMost(compact.length)))
        val nth = mark.nth
        val nearer = best >= 0 && score == bestScore && nth != null && kotlin.math.abs(rank - nth) < kotlin.math.abs(bestRank - nth)
        if (score > bestScore || nearer) {
            best = at
            bestRank = rank
            bestScore = score
        }
        rank += 1
        at = compact.indexOf(needle, at + 1)
    }
    return best.takeIf { it >= 0 }
}

/** Compact starts a mark paints: its one occurrence, or every non-overlapping one. */
private fun paintedStarts(index: PdfPageTextIndex, mark: PdfTextMark): Pair<String, List<Int>> {
    val needle = compactOf(mark.quote)
    val nth = mark.nth
    // A single character is a mark too, but only on an exact occurrence: every "e" on the page is never meant.
    if (needle.isEmpty() || cleanQuote(mark.quote).length < (if (nth != null) 1 else 2)) return needle to emptyList()
    if (nth != null || mark.pre != null || mark.post != null) {
        anchoredStart(index.compact, needle, mark)?.let { return needle to listOf(it) }
        val at = if (nth == null) null else quoteStarts(index.compact, needle).getOrNull(nth)
        return needle to listOfNotNull(at)
    }
    val starts = ArrayList<Int>()
    var from = 0
    while (from < index.compact.length) {
        val at = index.compact.indexOf(needle, from)
        if (at < 0) break
        starts += at
        from = at + needle.length
    }
    return needle to starts
}

/** Raw ranges the marks of [page] paint on its text. */
fun pdfMarkRanges(pageText: String, marks: List<PdfTextMark>, page: Int): List<PdfMarkRange> =
    pdfMarkRanges(PdfPageTextIndex(pageText), marks, page)

/**
 * Where marks overlap, the one later in the list wins every shared character (the mark added last is on top); the
 * others keep the characters it does not cover. So the ranges never overlap, and exactly the marked characters are
 * painted: one letter, a part of a word, or a passage over several lines.
 */
fun pdfMarkRanges(index: PdfPageTextIndex, marks: List<PdfTextMark>, page: Int): List<PdfMarkRange> {
    val onPage = marks.filter { it.page == page }
    if (onPage.isEmpty()) return emptyList()
    val owner = IntArray(index.compact.length) { -1 }
    onPage.forEachIndexed { rank, mark ->
        val (needle, starts) = paintedStarts(index, mark)
        for (start in starts) for (cursor in start until minOf(start + needle.length, owner.size)) owner[cursor] = rank
    }
    val ranges = ArrayList<PdfMarkRange>()
    var cursor = 0
    while (cursor < owner.size) {
        val rank = owner[cursor]
        if (rank < 0) {
            cursor += 1
            continue
        }
        var end = cursor
        while (end < owner.size && owner[end] == rank) end += 1
        val raw = index.rawRange(cursor, end)
        val mark = onPage[rank]
        if (raw != null) ranges += PdfMarkRange(mark.id, mark.kind, raw.first, raw.last + 1, mark.color)
        cursor = end
    }
    return ranges
}

/** What a selection `[start, end)` of the page text becomes as a mark: its quote and the exact anchor. */
data class PdfSelectionAnchor(val quote: String, val nth: Int, val pre: String, val post: String)

/**
 * The exact occurrence a selection `[start, end)` of the page text stands for, for a new mark. Null for an empty
 * selection. Always carries `nth`, even when the quote occurs once, so a later copy of the words does not light up.
 */
fun pdfSelectionAnchor(pageText: String, start: Int, end: Int): PdfSelectionAnchor? {
    val index = PdfPageTextIndex(pageText)
    val from = index.compactAtOrAfter(start)
    val to = index.compactAtOrAfter(end)
    if (to <= from) return null
    val needle = index.compact.substring(from, to)
    val raw = index.rawRange(from, to) ?: return null
    val quote = cleanQuote(pageText.substring(raw.first, raw.last + 1))
    val nth = quoteStarts(index.compact, needle).indexOf(from)
    if (quote.isEmpty() || nth < 0) return null
    val (pre, post) = pdfContextAround(index.compact, from, needle.length)
    return PdfSelectionAnchor(quote, nth, pre, post)
}

/** The mark that is painted on character [rawIndex] of the page text, or null. */
fun pdfMarkAt(ranges: List<PdfMarkRange>, rawIndex: Int): PdfMarkRange? = ranges.firstOrNull { rawIndex >= it.start && rawIndex < it.end }

/**
 * True when every non-space character of `[start, end)` is painted by a mark of [color] (null: of any colour; the
 * default yellow counts as [PDF_MARK_COLORS] first).
 */
fun pdfRangeMarkedIn(pageText: String, ranges: List<PdfMarkRange>, start: Int, end: Int, color: String?): Boolean {
    var any = false
    val want = color?.let { cleanMarkColor(it) ?: return false }?.let { if (it == PDF_MARK_COLORS[0]) null else it }
    for (index in start.coerceAtLeast(0) until end.coerceAtMost(pageText.length)) {
        if (pageText[index].isWhitespace()) continue
        val range = pdfMarkAt(ranges, index) ?: return false
        if (color != null && range.color != want) return false
        any = true
    }
    return any
}

/** The selection `[start, end)` widened to whole words, so a stroke over part of a word takes the word. */
fun pdfWordAlignedRange(pageText: String, start: Int, end: Int): IntRange? {
    var from = start.coerceIn(0, pageText.length)
    var to = end.coerceIn(0, pageText.length)
    if (from >= to) return null
    while (from > 0 && !pageText[from - 1].isWhitespace()) from -= 1
    while (to < pageText.length && !pageText[to].isWhitespace()) to += 1
    while (from < to && pageText[from].isWhitespace()) from += 1
    while (to > from && pageText[to - 1].isWhitespace()) to -= 1
    return if (from < to) from until to else null
}

/** Words (runs without white space) of `[start, end)`, as raw ranges. */
fun pdfWordRanges(pageText: String, start: Int, end: Int): List<IntRange> {
    val words = ArrayList<IntRange>()
    var index = start.coerceAtLeast(0)
    val stop = end.coerceAtMost(pageText.length)
    while (index < stop) {
        while (index < stop && pageText[index].isWhitespace()) index += 1
        val wordStart = index
        while (index < stop && !pageText[index].isWhitespace()) index += 1
        if (index > wordStart) words += wordStart until index
    }
    return words
}

/** True when some painted mark covers a non-space character of `[start, end)`. */
fun pdfRangeTouchesMarks(pageText: String, ranges: List<PdfMarkRange>, start: Int, end: Int): Boolean =
    ranges.any { range ->
        val from = maxOf(range.start, start)
        val to = minOf(range.end, end)
        (from until to).any { !pageText[it].isWhitespace() }
    }

/**
 * Takes the highlight off the characters `[start, end)` of [page] and nothing else. A mark that only partly lies on
 * them keeps the rest of its passage as new marks pinned to that occurrence (`nth`). Returns [marks] itself when no
 * mark lay on the range.
 */
fun unmarkPdfRange(marks: List<PdfTextMark>, page: Int, pageText: String, start: Int, end: Int): List<PdfTextMark> {
    if (start >= end || marks.none { it.page == page }) return marks
    val index = PdfPageTextIndex(pageText)
    val eraseFrom = index.compactAtOrAfter(start)
    val eraseTo = index.compactAtOrAfter(end)
    if (eraseFrom >= eraseTo) return marks
    var changed = false
    val next = ArrayList<PdfTextMark>()
    for (mark in marks) {
        if (mark.page != page) {
            next += mark
            continue
        }
        val (needle, starts) = paintedStarts(index, mark)
        fun touched(at: Int) = at < eraseTo && at + needle.length > eraseFrom
        if (starts.none(::touched)) {
            next += mark
            continue
        }
        changed = true
        fun keep(from: Int, to: Int) {
            if (to <= from) return
            val raw = index.rawRange(from, to) ?: return
            val quote = cleanQuote(pageText.substring(raw.first, raw.last + 1))
            if (quote.isEmpty()) return
            val nth = quoteStarts(index.compact, index.compact.substring(from, to)).indexOf(from)
            if (nth < 0) return
            val (pre, post) = pdfContextAround(index.compact, from, to - from)
            next += PdfTextMark(
                nextPdfMarkId(), page, quote, mark.kind, nth, mark.color,
                pre.takeIf { it.isNotEmpty() }, post.takeIf { it.isNotEmpty() },
            )
        }
        for (at in starts) {
            val stop = at + needle.length
            if (!touched(at)) {
                // Another occurrence of the same words keeps its highlight.
                keep(at, stop)
                continue
            }
            keep(at, minOf(stop, eraseFrom))
            keep(maxOf(at, eraseTo), stop)
        }
    }
    return if (changed) next else marks
}
