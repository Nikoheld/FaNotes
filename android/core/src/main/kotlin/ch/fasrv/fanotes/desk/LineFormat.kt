package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.text.splitPipeRow

/*
 * The block buttons of the formatting bar (headings, lists, quote) as edits of whole lines, like the desktop's lineFormat.ts.
 *
 * - The button of the kind a line already has takes it off again, like in Word.
 * - A list keeps its levels: children are indented to the text of their new parent (two columns under `-`, three under `1.`).
 * - An item that is ticked keeps its tick.
 * - Of several lines, empty ones, code, tables and the hidden ink anchors stay as they are.
 */

internal val LINE_FORMATS = setOf("heading1", "heading2", "heading3", "heading4", "heading5", "heading6", "quote", "bulletList", "numberedList", "checklist")

private val LIST_FORMATS = setOf("bulletList", "numberedList", "checklist")
private val LINE_PREFIX = Regex("""^(\s*)(?:(#{1,6})[ \t]+|(>)[ \t]?|([-*+])[ \t]+\[[ xX]](?:[ \t]+|$)|([-*+])[ \t]+|(\d{1,9}[.)])[ \t]+)""")
private val HIDDEN_ANCHOR = Regex("""<!--[ \t]*fanotes-(?:ink|worksheet):[a-zA-Z0-9_-]{1,96}[ \t]*-->""")

private class FormattedLine(val indent: String, val prefix: String, val kind: String?, val text: String)

private fun parseLine(line: String): FormattedLine {
    val match = LINE_PREFIX.find(line) ?: return FormattedLine(line.takeWhile { it.isWhitespace() }, "", null, line.trimStart())
    fun has(group: Int) = match.groups[group] != null
    val kind = when {
        has(2) -> "heading${match.groupValues[2].length}"
        has(3) -> "quote"
        has(4) -> "checklist"
        has(5) -> "bulletList"
        else -> "numberedList"
    }
    val indent = match.groupValues[1]
    return FormattedLine(indent, match.value.substring(indent.length), kind, line.substring(match.value.length))
}

/** The indent an item had, the indent it and its children get now, and the number so far. */
private class ListLevel(val old: Int, val indent: Int) { var children = 0; var count = 0 }

/** The new text of each line. [fenceOpen]: the first line stands inside a code block. */
internal fun formatLines(lines: List<String>, action: String, fenceOpen: Boolean = false): List<String> {
    var fence = fenceOpen
    val parsed = lines.map { line ->
        when {
            isFenceLine(line) -> { fence = !fence; null }
            fence || HIDDEN_ANCHOR.containsMatchIn(line) || splitPipeRow(line) != null -> null
            line.isBlank() && lines.size > 1 -> null
            else -> parseLine(line)
        }
    }
    val touched = parsed.filterNotNull()
    val off = touched.isNotEmpty() && touched.all { it.kind == action }
    val levels = ArrayList<ListLevel>()
    return lines.mapIndexed { index, line ->
        val entry = parsed[index] ?: return@mapIndexed line
        val words = entry.text.trimStart()
        if (off) return@mapIndexed words
        if (action !in LIST_FORMATS) return@mapIndexed (if (action == "quote") ">" else "#".repeat(action.last().digitToInt())) + " " + words
        val old = if (entry.kind in LIST_FORMATS) entry.indent.replace("\t", "    ").length else 0
        while (levels.isNotEmpty() && levels.last().old > old) levels.removeAt(levels.size - 1)
        var level = levels.lastOrNull()
        if (level == null || level.old < old) {
            // The first line keeps where it stands: its parent may be above the selection.
            level = ListLevel(old, level?.children ?: old)
            levels += level
        }
        level.count += 1
        val marker = when (action) {
            "bulletList" -> "- "
            // An item that is ticked stays ticked when the lines beside it become items too.
            "checklist" -> if (entry.kind == "checklist") "- [${entry.prefix[entry.prefix.indexOf('[') + 1]}] " else "- [ ] "
            else -> "${level.count}. "
        }
        level.children = level.indent + if (action == "numberedList") marker.length else 2
        " ".repeat(level.indent) + marker + words
    }
}

/** Where a caret at [offset] of the old line stands in the new one: before the same letter, never inside the new prefix. */
internal fun caretAfterLineFormat(before: String, after: String, offset: Int): Int {
    val parsed = parseLine(after)
    return maxOf(parsed.indent.length + parsed.prefix.length, after.length - maxOf(0, before.length - offset))
}
