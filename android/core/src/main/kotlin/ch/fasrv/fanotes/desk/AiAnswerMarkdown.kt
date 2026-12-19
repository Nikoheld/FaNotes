package ch.fasrv.fanotes.desk

/*
 * An AI answer cut into text and formulas, so the tablet can lay the formulas out. Inline formulas become one
 * placeholder character each: the Markdown parser then never reads `_` or `*` of a formula as emphasis.
 */

sealed class AiAnswerPart {
    /** Markdown; the character [AI_FORMULA_BASE] + n stands for the n-th entry of [formulas]. */
    data class Text(val markdown: String, val formulas: List<String>) : AiAnswerPart()
    /** A formula on a line of its own. */
    data class Formula(val source: String) : AiAnswerPart()
}

/** First character of a private-use range no note text uses. */
const val AI_FORMULA_BASE = '\uE000'
private const val MAX_FORMULAS = 6000

private val CODE_OR_MATH = Regex(
    "(```[\\s\\S]*?(?:```|$)|`[^`\\n]+`)" + // 1 code stays as it is
        "|\\$\\$([\\s\\S]+?)\\$\\$" + // 2 display
        "|\\\\\\[([\\s\\S]+?)\\\\\\]" + // 3 display
        "|\\\\\\((.+?)\\\\\\)" + // 4 inline
        "|(?<![\\\\$\\d])\\$(?![\\s$])([^$\\n]*[^\\s$\\\\])\\$(?!\\d)", // 5 inline, never a price ("5$ und 6$")
)

fun aiAnswerParts(markdown: String): List<AiAnswerPart> {
    val parts = ArrayList<AiAnswerPart>()
    val text = StringBuilder()
    var formulas = ArrayList<String>()
    fun flush() {
        if (text.isNotBlank()) parts.add(AiAnswerPart.Text(text.toString().trim('\n').trimEnd(), formulas))
        text.setLength(0)
        formulas = ArrayList()
    }
    var at = 0
    for (match in CODE_OR_MATH.findAll(markdown)) {
        text.append(markdown, at, match.range.first)
        at = match.range.last + 1
        val display = match.groups[2]?.value ?: match.groups[3]?.value
        val inline = match.groups[4]?.value ?: match.groups[5]?.value
        when {
            display != null && display.isNotBlank() -> { flush(); parts.add(AiAnswerPart.Formula(display.trim())) }
            inline != null && inline.isNotBlank() && formulas.size < MAX_FORMULAS -> { text.append(AI_FORMULA_BASE + formulas.size); formulas.add(inline.trim()) }
            else -> text.append(match.value)
        }
    }
    text.append(markdown, at, markdown.length)
    flush()
    return parts
}

/** [text] with the source of each formula in place of its character; null when it holds none. */
fun aiAnswerSpoken(text: CharSequence, formulas: List<String>): String? {
    if (text.none { formulas.getOrNull(it - AI_FORMULA_BASE) != null }) return null
    return buildString { for (char in text) append(formulas.getOrNull(char - AI_FORMULA_BASE) ?: char) }
}
