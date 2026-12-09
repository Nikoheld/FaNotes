package ch.fasrv.fanotes.text

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class PipeTableTest {
    private val sample = listOf("| A | B |", "| :--- | ---: |", "| 1 | 2 |", "| 3 | 4 |")

    private fun table() = assertNotNull(parsePipeTable(sample))

    @Test
    fun parsesHeaderAlignmentAndRows() {
        val t = table()
        assertEquals(listOf("A", "B"), t.header)
        assertEquals(listOf(TableAlign.LEFT, TableAlign.RIGHT), t.align)
        assertEquals(listOf(listOf("1", "2"), listOf("3", "4")), t.rows)
        assertEquals(3, t.rowCount)
        assertEquals(2, t.columnCount)
    }

    @Test
    fun serializesLikeDesktop() {
        assertEquals("| A | B |\n| :--- | ---: |\n| 1 | 2 |\n| 3 | 4 |", table().serialize())
        val centered = table().withAlign(0, TableAlign.CENTER).withAlign(1, null)
        assertEquals("| A | B |\n| :---: | --- |\n| 1 | 2 |\n| 3 | 4 |", centered.serialize())
    }

    @Test
    fun keepsIndentAndPadsShortRows() {
        val t = assertNotNull(parsePipeTable(listOf("  | A | B |", "|---|---|", "| x |")))
        assertEquals("  ", t.indent)
        assertEquals(listOf(listOf("x", "")), t.rows)
        assertEquals("  | A | B |\n  | --- | --- |\n  | x |  |", t.serialize())
    }

    @Test
    fun rejectsTablesItCannotHold() {
        assertNull(parsePipeTable(listOf("| A | B |")))
        assertNull(parsePipeTable(listOf("| A | B |", "| --- |")))
        assertNull(parsePipeTable(listOf("| A | B |", "| x | y |")))
        assertNull(parsePipeTable(listOf("| A |", "| --- |", "| a | b |")))
    }

    @Test
    fun escapedPipesStayInsideTheCell() {
        val t = assertNotNull(parsePipeTable(listOf("| a \\| b | c |", "| --- | --- |")))
        assertEquals(listOf("a \\| b", "c"), t.header)
        assertEquals("a \\| b", escapePipeCell("a | b"))
        assertEquals("a \\| b", escapePipeCell("a \\| b"))
        assertEquals("a\\\\\\| b", escapePipeCell("a\\\\| b"))
        assertEquals("one<br>two", escapePipeCell("  one\ntwo "))
    }

    @Test
    fun setsACellKeepingShapeAndAlignment() {
        val t = table().withCell(2, 1, escapePipeCell("x|y")).withCell(0, 0, "Name")
        assertEquals("| Name | B |\n| :--- | ---: |\n| 1 | 2 |\n| 3 | x\\|y |", t.serialize())
        assertEquals(table(), table().withCell(9, 0, "z").withCell(1, 7, "z"))
    }

    @Test
    fun insertsRowsAtGridIndex() {
        assertEquals(listOf("", ""), table().withRowInserted(1).rows[0])
        assertEquals(listOf("1", "2"), table().withRowInserted(1).rows[1])
        assertEquals(listOf("", ""), table().withRowInserted(3).rows[2])
        assertEquals(listOf("", ""), table().withRowInserted(99).rows[2])
        assertEquals(listOf("", ""), table().withRowInserted(0).rows[0])
    }

    @Test
    fun deletesRowsButNotTheHeader() {
        assertEquals(listOf(listOf("3", "4")), table().withRowDeleted(1).rows)
        assertEquals(table(), table().withRowDeleted(0))
        assertEquals(table(), table().withRowDeleted(3))
    }

    @Test
    fun insertsAndDeletesColumns() {
        val left = table().withColumnInserted(0)
        assertEquals(listOf("", "A", "B"), left.header)
        assertEquals(listOf(null, TableAlign.LEFT, TableAlign.RIGHT), left.align)
        assertEquals(listOf("", "1", "2"), left.rows[0])
        val right = table().withColumnInserted(2)
        assertEquals(listOf("A", "B", ""), right.header)
        assertEquals(listOf("1", "2", ""), right.rows[0])
        val removed = right.withColumnDeleted(0)
        assertEquals(listOf("B", ""), removed.header)
        assertEquals(listOf(TableAlign.RIGHT, null), removed.align)
        val single = assertNotNull(parsePipeTable(listOf("| A |", "| --- |")))
        assertEquals(single, single.withColumnDeleted(0))
    }

    @Test
    fun fillsPastedCellsAndGrowsTheTable() {
        val filled = table().withCellsFilled(2, 1, listOf(listOf("a", "b|c"), listOf("d", "e")))
        assertEquals(3, filled.columnCount)
        assertEquals(listOf("3", "a", "b\\|c"), filled.rows[1])
        assertEquals(listOf("", "d", "e"), filled.rows[2])
    }

    @Test
    fun findsTablesAndSkipsFences() {
        val doc = "intro\n${sample.joinToString("\n")}\n\n```\n| X | Y |\n| - | - |\n```\ntail"
        val blocks = findPipeTables(doc)
        assertEquals(1, blocks.size)
        val block = blocks[0]
        assertEquals(2, block.startLine)
        assertEquals(5, block.endLine)
        assertEquals(sample.joinToString("\n"), doc.substring(block.from, block.to))
        assertEquals(sample.joinToString("\n"), block.source)
    }

    @Test
    fun rewritesOnlyTheTableRange() {
        val doc = "before\n${sample.joinToString("\n")}\nafter | pipe"
        val next = assertNotNull(setPipeTableCell(doc, 2, 1, 0, "one|"))
        assertEquals("before\n| A | B |\n| :--- | ---: |\n| one\\| | 2 |\n| 3 | 4 |\nafter | pipe", next)
        assertNull(setPipeTableCell(doc, 1, 1, 0, "x"))
        assertNull(setPipeTableCell(doc, 2, 9, 0, "x"))
        val replaced = assertNotNull(replacePipeTable(doc, 2, table().withRowDeleted(1)))
        assertEquals("before\n| A | B |\n| :--- | ---: |\n| 3 | 4 |\nafter | pipe", replaced)
    }

    @Test
    fun editedTableRoundTrips() {
        val once = table().withRowInserted(2).withColumnInserted(1).withCell(2, 1, "x").serialize()
        val again = assertNotNull(parsePipeTable(once.split('\n')))
        assertEquals(once, again.serialize())
    }

    @Test
    fun newTableMatchesDesktopLimits() {
        val t = newPipeTable(1, 0)
        assertEquals(2, t.rowCount)
        assertEquals(1, t.columnCount)
        assertEquals("|  |\n| --- |\n|  |", t.serialize())
    }

    @Test
    fun readsSpreadsheetClipboardAsGrid() {
        assertEquals(listOf(listOf("a", "b"), listOf("c", "d")), tabularText("a\tb\r\nc\td\n"))
        assertNull(tabularText("plain\ntext"))
    }
}
