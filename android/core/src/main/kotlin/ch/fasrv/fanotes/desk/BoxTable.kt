package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.text.findPipeTables

/** [text] with a new table, and which table of the text it is. */
data class BoxTableInsert(val text: String, val table: Int)

/**
 * Puts an empty table into a text box below the line (or the table) the caret is in. Markdown reads a table only
 * after an empty line, so one is added where the text does not have it.
 */
fun insertBoxTable(text: String, caret: Int): BoxTableInsert {
    val at = caret.coerceIn(0, text.length)
    val inside = findPipeTables(text).firstOrNull { at >= it.from && at <= it.to }
    val lineEnd = text.indexOf('\n', at).let { if (it < 0) text.length else it }
    val end = inside?.to ?: lineEnd
    val before = text.substring(0, end).trimEnd('\n', ' ')
    val after = text.substring(end).trimStart('\n')
    val head = if (before.isEmpty()) "" else "$before\n\n"
    val tail = if (after.isEmpty()) "\n" else "\n\n$after"
    val next = head + EMPTY_BOX_TABLE + tail
    return BoxTableInsert(next, findPipeTables(next).indexOfFirst { it.from == head.length }.coerceAtLeast(0))
}

private const val EMPTY_BOX_TABLE = "|  |  |\n| --- | --- |\n|  |  |"
