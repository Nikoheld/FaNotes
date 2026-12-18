package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class AiAnswerMarkdownTest {
    @Test fun formulasAreCutOutAndTheTextKeepsItsPlaces() {
        val parts = aiAnswerParts("1. Zuerst \$a_1 * b_1\$ rechnen.\n\n\$\$\n2x = 4\n\$\$\n\n**x = 2**")
        assertEquals(3, parts.size)
        val first = parts[0] as AiAnswerPart.Text
        assertEquals(listOf("a_1 * b_1"), first.formulas)
        assertEquals("1. Zuerst $AI_FORMULA_BASE rechnen.", first.markdown)
        assertEquals(AiAnswerPart.Formula("2x = 4"), parts[1])
        assertEquals("**x = 2**", (parts[2] as AiAnswerPart.Text).markdown.trim())
    }

    @Test fun latexBracketsWorkAndPricesAndCodeStayText() {
        assertEquals(AiAnswerPart.Formula("x^2"), aiAnswerParts("\\[x^2\\]").single())
        assertEquals(listOf("y"), (aiAnswerParts("Wert \\(y\\).").single() as AiAnswerPart.Text).formulas)
        assertTrue((aiAnswerParts("Das kostet 5\$ und 6\$ mehr.").single() as AiAnswerPart.Text).formulas.isEmpty())
        assertTrue((aiAnswerParts("`\$PATH\$` und\n```\n\$\$a\$\$\n```").single() as AiAnswerPart.Text).formulas.isEmpty())
        assertEquals(emptyList(), aiAnswerParts("  \n"))
    }

    @Test fun aScreenReaderGetsTheFormulaNotItsPlaceholder() {
        val part = aiAnswerParts("Die Lösung ist \$x = 2\$ und \$y\$.").single() as AiAnswerPart.Text
        assertEquals("Die Lösung ist x = 2 und y.", aiAnswerSpoken(part.markdown, part.formulas))
        assertEquals(null, aiAnswerSpoken("Ohne Formel.", emptyList()))
    }
}
