package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.text.findPipeTables
import kotlin.test.Test
import kotlin.test.assertEquals

class BoxTableTest {
    private val empty = "|  |  |\n| --- | --- |\n|  |  |"

    @Test
    fun anEmptyBoxBecomesATable() {
        assertEquals(BoxTableInsert("$empty\n", 0), insertBoxTable("", 0))
    }

    @Test
    fun theTableStartsBelowTheLineOfTheCaretWithAnEmptyLineBetween() {
        assertEquals(BoxTableInsert("eins\n\n$empty\n\nzwei", 0), insertBoxTable("eins\nzwei", 2))
    }

    @Test
    fun aCaretInsideATableAddsTheNewOneBelowIt() {
        val first = "| a | b |\n| --- | --- |\n| 1 | 2 |"
        val made = insertBoxTable("$first\nnach", 3)
        assertEquals("$first\n\n$empty\n\nnach", made.text)
        assertEquals(1, made.table)
        assertEquals(2, findPipeTables(made.text).size)
    }
}
