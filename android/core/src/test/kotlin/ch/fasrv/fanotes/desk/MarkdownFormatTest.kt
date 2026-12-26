package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class MarkdownFormatTest {
    @Test
    fun wrapsPlaceholdersAndPrefixesWholeLines() {
        val bold = applyMarkdownFormat("Hallo", 0, 5, "bold")
        assertEquals("**Hallo**", bold.text)
        assertEquals(2, bold.selectionStart)
        assertEquals(7, bold.selectionEnd)
        val empty = applyMarkdownFormat("", 0, 0, "bold")
        assertEquals("**fetter Text**", empty.text)
        assertEquals("# Punkt", applyMarkdownFormat("- Punkt", 0, 7, "heading1").text)
        assertEquals("1. Eins\n2. Zwei", applyMarkdownFormat("Eins\nZwei", 0, 9, "numberedList").text)
        val link = applyMarkdownFormat("FaNotes", 0, 7, "link")
        assertEquals("[FaNotes](https://)", link.text)
        assertTrue(applyMarkdownFormat("", 0, 0, "table").text.contains("| Thema | Notiz |"))
        assertTrue(applyMarkdownFormat("a\nb", 0, 3, "inlineCode").text.contains("```"))
        assertEquals("> Zitat", applyMarkdownFormat("# Zitat", 0, 7, "quote").text)
    }

    @Test
    fun ctrlBIKMatchesTheDesktopFormatShortcuts() {
        assertEquals("bold", markdownFormatShortcut(true, false, false, false, 'b'))
        assertEquals("bold", markdownFormatShortcut(true, false, false, false, 'B'))
        assertEquals("italic", markdownFormatShortcut(true, false, false, false, 'i'))
        assertEquals("link", markdownFormatShortcut(true, false, false, false, 'k'))
        assertNull(markdownFormatShortcut(true, true, false, false, 'k'))
        assertNull(markdownFormatShortcut(false, false, false, false, 'b'))
        assertNull(markdownFormatShortcut(true, false, true, false, 'b'))
        assertNull(markdownFormatShortcut(true, false, false, true, 'i'))
        assertNull(markdownFormatShortcut(true, false, false, false, 'z'))
    }

    @Test
    fun everyListedActionChangesTheText() {
        for (action in MARKDOWN_FORMAT_ACTIONS) {
            val edit = applyMarkdownFormat("Wort", 0, 4, action)
            kotlin.test.assertNotEquals("Wort", edit.text, action)
        }
        assertEquals("<sub>Wort</sub>", applyMarkdownFormat("Wort", 0, 4, "subscript").text)
        assertEquals("<sup>Wort</sup>", applyMarkdownFormat("Wort", 0, 4, "superscript").text)
        assertEquals("#### Wort", applyMarkdownFormat("Wort", 0, 4, "heading4").text)
        assertEquals("###### Wort", applyMarkdownFormat("- Wort", 0, 6, "heading6").text)
        assertEquals("Wort", applyMarkdownFormat("Wort", 0, 4, "unknown").text)
    }

    /** `¦` marks the caret, `«` and `»` a selection. */
    private fun press(marked: String, action: String): String {
        val start = marked.indexOfFirst { it in "¦«" }
        val plain = marked.replace(Regex("[¦«»]"), "")
        val out = applyMarkdownFormat(plain, start, if ('»' in marked) marked.indexOf('»') - 1 else start, action)
        val (from, to) = out.selectionStart to out.selectionEnd
        return if (from == to) out.text.take(from) + "¦" + out.text.drop(from)
        else out.text.take(from) + "«" + out.text.substring(from, to) + "»" + out.text.drop(to)
    }

    private fun check(from: String, action: String, to: String) = assertEquals(to, press(from, action), "$action on $from")

    /**
     * The block buttons: the caret stays at its letter (the whole line was selected, and the next key replaced it), a second
     * press takes the format off, lists keep their levels. The cases are shared with the desktop.
     */
    @Test
    fun theBlockButtonsDoWhatTheyDoOnTheDesktop() {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }
            .map { File(it, "fanotes/scripts/fixtures/line-format-cases.json") }.first { it.isFile }
        val cases = (parseJson(file.readText()) as JsonValue.Obj).array("cases")!!.items.map { it as JsonValue.Obj }
        assertTrue(cases.size >= 24)
        for (case in cases) check(case.string("from")!!, case.string("action")!!, case.string("to")!!)
    }

    /** A word that is also in the template (`N` of `Notiz`) was selected there, not in its cell. */
    @Test
    fun aTemplateSelectsTheTextItTookIn() {
        check("«N»", "table", "\n| Thema | Notiz |\n| --- | --- |\n| «N» |  |\n")
    }
}
