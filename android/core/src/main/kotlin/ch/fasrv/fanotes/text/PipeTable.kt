package ch.fasrv.fanotes.text

/**
 * GFM pipe tables as a small editable model: a Kotlin mirror of the desktop `fanotes/src/lib/markdownTable.ts`, so a
 * table edited on either platform serializes to the same Markdown. The note keeps plain pipe tables; this file only
 * parses, edits and re-serializes them. Cell text is stored exactly as written between the pipes (escapes like `\|`
 * stay). Row 0 of the grid is the header.
 */
data class PipeTable(
    /** Leading whitespace of the first line, restored on serialization. */
    val indent: String,
    val header: List<String>,
    /** One entry per column; null is the unaligned default. */
    val align: List<TableAlign?>,
    val rows: List<List<String>>,
) {
    val rowCount: Int get() = rows.size + 1
    val columnCount: Int get() = header.size

    /** Reads a cell; row 0 is the header. Out of range reads give an empty cell. */
    fun cell(row: Int, column: Int): String = (if (row == 0) header else rows.getOrNull(row - 1))?.getOrNull(column) ?: ""

    fun withCell(row: Int, column: Int, value: String): PipeTable = when {
        column < 0 || column >= columnCount -> this
        row == 0 -> copy(header = header.replaced(column, value))
        row in 1..rows.size -> copy(rows = rows.mapIndexed { index, line -> if (index == row - 1) line.replaced(column, value) else line })
        else -> this
    }

    /** Inserts a body row so it ends up at grid index [at] (1 = right below the header). */
    fun withRowInserted(at: Int): PipeTable {
        val index = (at - 1).coerceIn(0, rows.size)
        return copy(rows = rows.toMutableList().apply { add(index, List(columnCount) { "" }) })
    }

    /** Deletes a body row by grid index. The header row cannot be removed. */
    fun withRowDeleted(row: Int): PipeTable {
        if (row < 1 || row > rows.size) return this
        return copy(rows = rows.toMutableList().apply { removeAt(row - 1) })
    }

    fun withColumnInserted(at: Int): PipeTable {
        val index = at.coerceIn(0, columnCount)
        return copy(
            header = header.toMutableList().apply { add(index, "") },
            align = align.toMutableList().apply { add(index.coerceAtMost(size), null) },
            rows = rows.map { line -> line.toMutableList().apply { add(index.coerceAtMost(size), "") } },
        )
    }

    fun withColumnDeleted(column: Int): PipeTable {
        if (columnCount <= 1 || column < 0 || column >= columnCount) return this
        return copy(
            header = header.toMutableList().apply { removeAt(column) },
            align = align.toMutableList().apply { if (column < size) removeAt(column) },
            rows = rows.map { line -> line.toMutableList().apply { removeAt(column) } },
        )
    }

    fun withAlign(column: Int, value: TableAlign?): PipeTable {
        if (column < 0 || column >= columnCount) return this
        return copy(align = align.toMutableList().apply { this[column] = value })
    }

    /** Writes a block of cells (for example pasted from a spreadsheet) from a cell on, growing the table when needed. */
    fun withCellsFilled(row: Int, column: Int, values: List<List<String>>): PipeTable {
        var next = this
        values.forEachIndexed { rowOffset, line ->
            while (next.rowCount <= row + rowOffset) next = next.withRowInserted(next.rowCount)
            line.forEachIndexed { columnOffset, value ->
                while (next.columnCount <= column + columnOffset) next = next.withColumnInserted(next.columnCount)
                next = next.withCell(row + rowOffset, column + columnOffset, escapePipeCell(value))
            }
        }
        return next
    }

    fun serialize(): String {
        fun line(cells: List<String>) = "$indent| ${cells.joinToString(" | ")} |"
        val rule = (0 until columnCount).map { delimiterCell(align.getOrNull(it)) }
        return (listOf(line(header), line(rule)) + rows.map { line(it) }).joinToString("\n")
    }

    private fun List<String>.replaced(index: Int, value: String): List<String> =
        mapIndexed { i, old -> if (i == index) value else old }
}

/** A table found in a document. [from] and [to] are offsets of the header line start and the last row's end. */
data class PipeTableBlock(
    val from: Int,
    val to: Int,
    /** 1-based line numbers, inclusive. */
    val startLine: Int,
    val endLine: Int,
    val table: PipeTable,
    /** The block's text exactly as it stands in the document. */
    val source: String,
)

private val ROW_RE = Regex("""^\s*\|.*\|\s*$""")
private val DELIMITER_CELL_RE = Regex("""^\s*:?-+:?\s*$""")
private val FENCE_RE = Regex("""^ {0,3}(`{3,}|~{3,})""")

private fun delimiterCell(align: TableAlign?): String = when (align) {
    TableAlign.CENTER -> ":---:"
    TableAlign.RIGHT -> "---:"
    TableAlign.LEFT -> ":---"
    null -> "---"
}

private fun alignOf(cell: String): TableAlign? {
    val text = cell.trim()
    val left = text.startsWith(':')
    val right = text.endsWith(':')
    return when {
        left && right -> TableAlign.CENTER
        right -> TableAlign.RIGHT
        left -> TableAlign.LEFT
        else -> null
    }
}

/** Splits one table line into raw cells. Unescaped pipes separate cells. */
fun splitPipeRow(line: String): List<String>? {
    if (!ROW_RE.matches(line) || line.trim().length < 2) return null
    val text = line.trim()
    val cells = ArrayList<String>()
    val current = StringBuilder()
    var backslashes = 0
    for (index in 1 until text.length) {
        val char = text[index]
        if (char == '|' && backslashes % 2 == 0) {
            cells += current.toString().trim()
            current.setLength(0)
            backslashes = 0
            continue
        }
        backslashes = if (char == '\\') backslashes + 1 else 0
        current.append(char)
    }
    // The final pipe closes the row, so whatever remains is only trailing whitespace.
    if (current.toString().isNotBlank()) cells += current.toString().trim()
    return cells
}

/** Parses the lines of one table. Null when the text is not a table the model can hold without loss. */
fun parsePipeTable(lines: List<String>): PipeTable? {
    if (lines.size < 2) return null
    val header = splitPipeRow(lines[0])
    val delimiter = splitPipeRow(lines[1])
    if (header == null || delimiter == null || header.isEmpty() || header.size != delimiter.size) return null
    if (!delimiter.all { DELIMITER_CELL_RE.matches(it) }) return null
    val columns = header.size
    val rows = ArrayList<List<String>>()
    for (line in lines.drop(2)) {
        val cells = splitPipeRow(line)?.toMutableList() ?: return null
        if (cells.size > columns) return null
        while (cells.size < columns) cells += ""
        rows += cells
    }
    return PipeTable(lines[0].takeWhile { it.isWhitespace() }, header, delimiter.map(::alignOf), rows)
}

/** Finds the pipe tables of a document. Fenced code is skipped. */
fun findPipeTables(text: String): List<PipeTableBlock> {
    if (text.indexOf('|') < 0) return emptyList()
    val texts = ArrayList<String>()
    val starts = ArrayList<Int>()
    var from = 0
    for (value in text.split('\n')) {
        texts += value
        starts += from
        from += value.length + 1
    }
    val blocks = ArrayList<PipeTableBlock>()
    var fence: String? = null
    var index = 0
    while (index < texts.size) {
        val line = texts[index]
        val fenceMatch = FENCE_RE.find(line)
        if (fenceMatch != null) {
            val marker = fenceMatch.groupValues[1]
            val open = fence
            if (open == null) fence = marker
            else if (marker[0] == open[0] && marker.length >= open.length) fence = null
            index += 1
            continue
        }
        if (fence != null || !ROW_RE.matches(line) || index == texts.size - 1 || !ROW_RE.matches(texts[index + 1])) {
            index += 1
            continue
        }
        var end = index
        while (end < texts.size - 1 && ROW_RE.matches(texts[end + 1])) end += 1
        val chunk = texts.subList(index, end + 1)
        val table = parsePipeTable(chunk)
        if (table != null) {
            blocks += PipeTableBlock(starts[index], starts[end] + texts[end].length, index + 1, end + 1, table, chunk.joinToString("\n"))
        }
        index = end + 1
    }
    return blocks
}

/** Cell text as it is stored: no line breaks, no bare pipes. */
fun escapePipeCell(text: String): String {
    val result = StringBuilder()
    var backslashes = 0
    for (char in text.replace(Regex("\r?\n"), "<br>").trim()) {
        if (char == '|' && backslashes % 2 == 0) result.append("\\|") else result.append(char)
        backslashes = if (char == '\\') backslashes + 1 else 0
    }
    return result.toString()
}

/** A rows x columns table with empty cells (2..50 rows, 1..20 columns, like desktop). */
fun newPipeTable(rows: Int, columns: Int, indent: String = ""): PipeTable {
    val safeRows = rows.coerceIn(2, 50)
    val safeColumns = columns.coerceIn(1, 20)
    fun blank() = List(safeColumns) { "" }
    return PipeTable(indent, blank(), List(safeColumns) { null }, List(safeRows - 1) { blank() })
}

/**
 * [text] with the block that starts on [startLine] replaced by [table]. Only the block's own range is rewritten, so
 * the rest of the note is byte-identical. Null when no table starts on that line.
 */
fun replacePipeTable(text: String, startLine: Int, table: PipeTable): String? {
    val block = findPipeTables(text).firstOrNull { it.startLine == startLine } ?: return null
    return text.substring(0, block.from) + table.serialize() + text.substring(block.to)
}

/** [text] with one cell rewritten (escaped like desktop). Null when the table or cell does not exist. */
fun setPipeTableCell(text: String, startLine: Int, row: Int, column: Int, value: String): String? {
    val block = findPipeTables(text).firstOrNull { it.startLine == startLine } ?: return null
    if (row !in 0 until block.table.rowCount || column !in 0 until block.table.columnCount) return null
    return text.substring(0, block.from) + block.table.withCell(row, column, escapePipeCell(value)).serialize() + text.substring(block.to)
}

/** Tab-separated clipboard text (spreadsheets) as a grid, or null for ordinary text. Mirrors desktop `tabularText`. */
fun tabularText(text: String): List<List<String>>? {
    val lines = text.replace(Regex("\r\n?"), "\n").trimEnd('\n').split('\n')
    if (lines.none { it.contains('\t') }) return null
    return lines.map { it.split('\t') }
}
