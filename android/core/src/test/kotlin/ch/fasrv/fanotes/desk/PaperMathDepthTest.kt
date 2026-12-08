package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals

class PaperMathDepthTest {
    @Test
    fun deeplyNestedBracesDoNotOverflowTheStack() {
        val source = "{".repeat(50_000) + "x" + "}".repeat(50_000)
        mathNodeShape(layoutDisplayMath(source))
    }

    @Test
    fun repeatedFracCommandsDoNotOverflowTheStack() {
        mathNodeShape(layoutDisplayMath("\\frac".repeat(50_000)))
    }

    @Test
    fun ordinaryNestingStillLaysOutFully() {
        assertEquals("(1)/((a)/(b))", mathNodeShape(layoutDisplayMath("\\frac{1}{\\frac{a}{b}}")))
    }
}
