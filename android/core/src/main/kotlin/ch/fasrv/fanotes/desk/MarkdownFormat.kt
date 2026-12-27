package ch.fasrv.fanotes.desk

/**
 * Markdown formatting actions from the desktop keyboard toolbar.
 * The selection is replaced the same way CodeMirror wraps or prefixes lines.
 */

/** Every action [applyMarkdownFormat] knows, in the order of the desktop formatting toolbar. */
val MARKDOWN_FORMAT_ACTIONS = listOf(
    "heading1", "heading2", "heading3", "heading4", "heading5", "heading6",
    "bold", "italic", "strike", "subscript", "superscript", "inlineCode", "link",
    "bulletList", "numberedList", "checklist", "quote",
    "table", "mathBlock", "details", "codeBlock", "horizontalRule",
)

data class MarkdownEdit(val text: String, val selectionStart: Int, val selectionEnd: Int)

/**
 * Desktop editor shortcuts: Ctrl-B bold, Ctrl-I italic, Ctrl-K link.
 * Shift-Ctrl-K stays the delete-line command, so Shift does not format.
 */
fun markdownFormatShortcut(ctrl: Boolean, shift: Boolean, alt: Boolean, meta: Boolean, letter: Char): String? {
    if (!ctrl || shift || alt || meta) return null
    return when (letter.lowercaseChar()) {
        'b' -> "bold"
        'i' -> "italic"
        'k' -> "link"
        else -> null
    }
}

fun applyMarkdownFormat(text: String, rawStart: Int, rawEnd: Int, action: String): MarkdownEdit {
    val start = rawStart.coerceIn(0, text.length)
    val end = rawEnd.coerceIn(start, text.length)
    return when (action) {
        "subscript" -> wrap(text, start, end, "<sub>", "</sub>", "tiefgestellt")
        "superscript" -> wrap(text, start, end, "<sup>", "</sup>", "hochgestellt")
        "bold" -> wrap(text, start, end, "**", "**", "fetter Text")
        "italic" -> wrap(text, start, end, "*", "*", "kursiver Text")
        "strike" -> wrap(text, start, end, "~~", "~~", "durchgestrichener Text")
        "inlineCode" -> {
            if (text.substring(start, end).contains('\n')) insertTemplate(text, start, end, "\n```\n{{selection}}\n```\n", "Code")
            else wrap(text, start, end, "`", "`", "Code")
        }
        "link" -> {
            val label = text.substring(start, end).ifEmpty { "Linktext" }
            val url = "https://"
            val insert = "[$label]($url)"
            replace(text, start, end, insert, start + insert.length - url.length - 1, start + insert.length - 1)
        }
        in LINE_FORMATS -> formatSelectedLines(text, start, end, action)
        "codeBlock" -> insertTemplate(text, start, end, "\n```\n{{selection}}\n```\n", "Code")
        "table" -> insertTemplate(text, start, end, "\n| Thema | Notiz |\n| --- | --- |\n| {{selection}} |  |\n", "Eintrag")
        "mathBlock" -> insertTemplate(text, start, end, "\n$$\n{{selection}}\n$$\n", "f(x) = x^2")
        "details" -> insertTemplate(text, start, end, "\n<details>\n<summary>Titel</summary>\n\n{{selection}}\n\n</details>\n", "Einklappbarer Inhalt")
        "horizontalRule" -> insertTemplate(text, start, end, "\n\n---\n\n{{selection}}", "")
        else -> MarkdownEdit(text, start, end)
    }
}

private fun wrap(text: String, start: Int, end: Int, before: String, after: String, placeholder: String): MarkdownEdit {
    val body = text.substring(start, end).ifEmpty { placeholder }
    val insert = "$before$body$after"
    return replace(text, start, end, insert, start + before.length, start + before.length + body.length)
}

private fun insertTemplate(text: String, start: Int, end: Int, template: String, placeholder: String): MarkdownEdit {
    val body = text.substring(start, end).ifEmpty { placeholder }
    val insert = template.replace("{{selection}}", body)
    // Where the text went in; the template itself may hold the same letters.
    val offset = template.indexOf("{{selection}}")
    return replace(text, start, end, insert, start + offset, start + offset + body.length)
}

/** A block button on the lines of the selection. The caret stays at its letter: a selected line was replaced by the next key. */
private fun formatSelectedLines(text: String, start: Int, end: Int, action: String): MarkdownEdit {
    // A selection that ends at the start of a line does not touch that line.
    val last = if (end > start && text[end - 1] == '\n') end - 1 else end
    val from = lineStart(text, start)
    val to = lineEnd(text, last)
    val old = text.substring(from, to).split('\n')
    val fenceOpen = from > 0 && text.substring(0, from).split('\n').count(::isFenceLine) % 2 == 1
    val next = formatLines(old, action, fenceOpen)
    fun place(position: Int): Int {
        var before = from
        var after = from
        for ((index, line) in old.withIndex()) {
            if (position <= before + line.length) return after + caretAfterLineFormat(line, next[index], position - before)
            before += line.length + 1
            after += next[index].length + 1
        }
        return position + after - before
    }
    return replace(text, from, to, next.joinToString("\n"), place(start), place(end))
}

private fun lineStart(text: String, index: Int): Int {
    if (text.isEmpty() || index <= 0) return 0
    val at = index.coerceAtMost(text.length)
    val newline = text.lastIndexOf('\n', at - 1)
    return if (newline < 0) 0 else newline + 1
}

private fun lineEnd(text: String, index: Int): Int {
    val at = index.coerceIn(0, text.length)
    val newline = text.indexOf('\n', at)
    return if (newline < 0) text.length else newline
}

private fun replace(text: String, from: Int, to: Int, insert: String, selectionStart: Int, selectionEnd: Int): MarkdownEdit {
    val next = text.substring(0, from) + insert + text.substring(to)
    return MarkdownEdit(next, selectionStart.coerceIn(0, next.length), selectionEnd.coerceIn(0, next.length))
}
