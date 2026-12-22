package ch.fasrv.fanotes

import android.content.Context
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.recognition.appendMarkdownBlock
import kotlin.math.abs

/** Where [block] stands in [markdown] as lines of its own: at [near] if it is still there, else at its only place; -1 when unclear. */
internal fun conversionBlockAt(markdown: String, block: String, near: Int): Int {
    if (block.isEmpty()) return -1
    fun standsAt(at: Int): Boolean {
        val end = at + block.length
        return at >= 0 && end <= markdown.length && markdown.startsWith(block, at) &&
            (at == 0 || markdown[at - 1] == '\n') && (end == markdown.length || markdown[end] == '\n')
    }
    if (standsAt(near)) return near
    var found = -1
    var at = markdown.indexOf(block)
    while (at >= 0) {
        if (standsAt(at)) {
            if (found >= 0) return -1
            found = at
        }
        at = markdown.indexOf(block, at + 1)
    }
    return found
}

/** [block] stands somewhere in [markdown] as lines of its own. */
internal fun hasConversionBlock(markdown: String, block: String) = "\n$markdown\n".contains("\n$block\n")

/** Where an accepted text goes in the note. [known] is the text an unfinished replacement of the same ink left there. */
internal class ConversionPlacement(before: String, block: String, known: String?) {
    private val stands = known?.let { conversionBlockAt(before, it, near = -1) } ?: -1
    private val end = stands + known.orEmpty().length
    val after = if (stands >= 0) before.replaceRange(stands, end, block) else appendMarkdownBlock(before, block)
    val at = if (stands >= 0) stands else after.lastIndexOf(block)

    /** The note has no other line like this, so a later look for it cannot find one the user wrote. */
    val unique = !hasConversionBlock(if (stands >= 0) before.removeRange(stands, end) else before, block)
}

/**
 * One inserted conversion: the text before it, the block it put there (at [at]) and, once [ink] is set, the ink step that goes
 * with it. [replaced] is the handwriting it takes the place of.
 */
internal class ConversionStep(
    val before: String, val after: String, val block: String, val transcriptBefore: String, val transcriptAfter: String,
    private val at: Int = after.lastIndexOf(block), val replaced: List<InkStroke> = emptyList(),
) {
    internal var inkStamp = 0L
    internal var redoStamp = 0L
    internal var redoChanges = 0L
    /** The handwriting was replaced: its removal is the ink step [inkStamp]. */
    var ink = false
        internal set

    /** [current] without the block; what was typed since stays. Null when the block was changed or its place is not clear. */
    fun without(current: String): String? {
        if (current == after) return before
        val start = if (hasConversionBlock(before, block)) {
            // The user has lines like these: only the exact place of the insertion is not theirs.
            val same = at >= 0 && current.startsWith(after.substring(0, at + block.length)) && conversionBlockAt(current, block, at) == at
            if (same) at else -1
        } else conversionBlockAt(current, block, at)
        if (start < 0) return null
        val rest = current.substring(start + block.length)
        // Behind it a line follows directly: the empty line in front now belongs to that one.
        if (rest.length > 1 && rest[0] == '\n' && rest[1] != '\n') return current.substring(0, start) + rest.substring(1)
        return current.substring(0, start).let { if (it.endsWith("\n\n")) it.dropLast(2) else it } + rest
    }

    /** [current] with the block again. */
    fun again(current: String): String = if (current == before) after else appendMarkdownBlock(current, block)
}

/**
 * Undo and redo of inserted conversions. The text lives in the note's Markdown, the ink in the ink history; the two
 * interleave by the ink history's newest entry, like [ch.fasrv.fanotes.desk.SheetImageHistory]. A conversion that replaced
 * handwriting is tied to that ink step, so one "Rückgängig" brings the ink back and takes the text out.
 */
internal class ConversionHistory(private val limit: Int = 10) {
    private val undo = ArrayDeque<ConversionStep>()
    private val redo = ArrayDeque<ConversionStep>()
    var key: String? = null
        private set

    fun reset(key: String?) {
        this.key = key
        undo.clear()
        redo.clear()
    }

    fun record(step: ConversionStep, inkStamp: Long) {
        step.inkStamp = inkStamp
        redo.clear()
        undo.addLast(step)
        if (undo.size > limit) undo.removeFirst()
    }

    /** The text of [step] is in the note and was not undone. */
    fun holds(step: ConversionStep) = step in undo

    /** The handwriting of [step] was removed; that is the ink history's newest entry [inkStamp] now. */
    fun inkRemoved(step: ConversionStep, inkStamp: Long) {
        step.ink = true
        step.inkStamp = inkStamp
        // Strokes written meanwhile lie below it.
        if (undo.remove(step)) undo.addLast(step)
    }

    fun canUndo(inkStamp: Long) = undo.lastOrNull()?.inkStamp == inkStamp

    fun canRedo(inkStamp: Long, inkChanges: Long) = redo.lastOrNull()?.let { it.redoStamp == inkStamp && it.redoChanges == inkChanges } == true

    fun nextUndo(): ConversionStep? = undo.lastOrNull()

    fun nextRedo(): ConversionStep? = redo.lastOrNull()

    /** The newest step is undone; [inkStamp] and [inkChanges] are those of the ink history after that. */
    fun undone(inkStamp: Long, inkChanges: Long) {
        val step = undo.removeLastOrNull() ?: return
        step.redoStamp = inkStamp
        step.redoChanges = inkChanges
        redo.addLast(step)
    }

    /** The step is in the note again. Its ink step keeps the id it had. */
    fun redone() {
        undo.addLast(redo.removeLastOrNull() ?: return)
    }

    /** The newest step can no longer be undone or redone. */
    fun dropUndo() {
        undo.removeLastOrNull()
    }
}

/**
 * Remembers a replacement that is not finished: its text is saved first and the handwriting goes after that, so an app killed
 * in between has both. Converting the same ink again then takes the place of that text instead of adding it a second time.
 * One entry, in the app's own preferences; it is gone once the note without the handwriting is on disk.
 */
internal class PendingReplacement(context: Context) {
    private val preferences = context.getSharedPreferences("conversion-replacement", Context.MODE_PRIVATE)

    /** Waits for the disk: call it away from the main thread. */
    fun begin(path: String, block: String, ink: List<InkStroke>) {
        val print = inkPrint(ink) ?: return
        preferences.edit().putString(KEY, "{\"path\":${escapeJson(path)},\"block\":${escapeJson(block)},\"ink\":[${print.joinToString(",")}]}").commit()
    }

    fun finished() {
        preferences.edit().remove(KEY).apply()
    }

    /** The text that already stands in [path] for this very ink, or null. */
    fun blockFor(path: String, ink: List<InkStroke>): String? {
        val stored = runCatching { parseJson(preferences.getString(KEY, null) ?: return null) as? JsonValue.Obj }.getOrNull() ?: return null
        if (stored.string("path") != path) return null
        val print = inkPrint(ink) ?: return null
        val known = stored.array("ink")?.items.orEmpty().mapNotNull { (it as? JsonValue.Num)?.value }
        // Counts are exact; positions went through the file.
        val same = known.size == print.size && known.indices.all { abs(known[it] - print[it]) <= if (it < 2) 0.0 else 1e-4 }
        return if (same) stored.string("block") else null
    }

    private fun inkPrint(ink: List<InkStroke>): List<Double>? {
        val points = ink.sumOf { it.points.size }
        if (points == 0) return null
        var (left, top) = 1e9 to 1e9
        var (right, bottom) = -1e9 to -1e9
        for (stroke in ink) for (point in stroke.points) {
            left = minOf(left, point.x); right = maxOf(right, point.x)
            top = minOf(top, point.y); bottom = maxOf(bottom, point.y)
        }
        return listOf(ink.size.toDouble(), points.toDouble(), left, top, right, bottom)
    }

    private companion object { const val KEY = "open" }
}
