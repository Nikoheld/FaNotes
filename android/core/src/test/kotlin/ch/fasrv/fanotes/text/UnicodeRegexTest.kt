package ch.fasrv.fanotes.text

import java.io.File
import java.util.regex.PatternSyntaxException
import kotlin.test.Test
import kotlin.test.assertEquals

class UnicodeRegexTest {
    @Test fun theFlagIsLeftOutWhereTheEngineRefusesIt() {
        assertEquals("(?U)", unicodeFlag { Regex(it) })
        assertEquals("", unicodeFlag { throw PatternSyntaxException("U_REGEX_RULE_SYNTAX", it, 3) })
    }

    @Test fun classesAndWordBordersKnowUnicode() {
        for (space in "\u00A0\u202F\u2009\u3000") assertEquals("a b", "a${space}b".replace(unicodeRegex("\\s+"), " "))
        assertEquals(listOf("Übung", "über"), unicodeRegex("\\b\\w+\\b").findAll("Übung über").map { it.value }.toList())
        assertEquals("٣", unicodeRegex("\\d").find("Nr. ٣")?.value)
    }

    /**
     * Android refuses the flag when the pattern is made, and the file that holds it then never loads. Every other
     * pattern is checked with Android's own engine by `scripts/check-android-regex.py`.
     */
    @Test fun noOtherSourceFileUsesTheFlag() {
        val flag = Regex("""\(\?[a-z-]*U[a-zA-Z-]*[):]|UNICODE_CHARACTER_CLASS""")
        val users = listOf("src/main/kotlin", "../app/src/main/java", "../companion/src/main/java").flatMap { folder ->
            File(folder).also { check(it.isDirectory) { folder } }.walkTopDown().filter { it.extension == "kt" && flag.containsMatchIn(it.readText()) }
        }
        assertEquals(listOf("UnicodeRegex.kt"), users.map { it.name })
    }
}
