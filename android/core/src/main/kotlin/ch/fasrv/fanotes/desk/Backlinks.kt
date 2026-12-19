package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.vault.NOTE_ENDINGS
import ch.fasrv.fanotes.vault.noteEndingOf
import ch.fasrv.fanotes.vault.withoutNoteEnding
import java.util.Locale

/**
 * Wiki links and the notes that point at the open note.
 * Ported from `fanotes/src/lib/backlinks.ts`.
 */

private val WIKILINK = Regex("""\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?]]""")
private val FENCE = Regex("""^ {0,3}(`{3,}|~{3,})(.*)$""")
private val GERMAN = Locale.forLanguageTag("de-DE")

/**
 * Spaces stand in for fenced and inline code. The result has the same length,
 * so a match index still points at the same place in the original note.
 */
fun maskMarkdownCode(markdown: String): String {
    val chars = markdown.toCharArray()
    // No fence opener anywhere: skip the regex-per-line scan (it runs on every edit of a long note).
    if (!markdown.contains("```") && !markdown.contains("~~~")) return maskInlineCode(chars)
    var offset = 0
    var fenceMarker = ""
    var fenceLength = 0
    for (rawLine in markdown.split('\n')) {
        val line = rawLine.removeSuffix("\r")
        val fence = FENCE.matchEntire(line)
        var hide = false
        if (fence != null) {
            val token = fence.groupValues[1]
            val marker = token.first().toString()
            val rest = fence.groupValues[2]
            if (fenceMarker.isEmpty()) {
                if (marker != "`" || !rest.contains('`')) {
                    fenceMarker = marker
                    fenceLength = token.length
                    hide = true
                }
            } else if (marker == fenceMarker && token.length >= fenceLength && rest.isBlank()) {
                fenceMarker = ""
                fenceLength = 0
                hide = true
            } else if (fenceMarker.isNotEmpty()) {
                hide = true
            }
        } else if (fenceMarker.isNotEmpty()) {
            hide = true
        }
        if (hide) {
            for (slot in rawLine.indices) chars[offset + slot] = ' '
        }
        offset += rawLine.length + 1
    }
    return maskInlineCode(chars)
}

private fun maskInlineCode(chars: CharArray): String {
    var index = 0
    while (index < chars.size) {
        if (chars[index] != '`') {
            index += 1
            continue
        }
        var length = 0
        while (index + length < chars.size && chars[index + length] == '`') length += 1
        var cursor = index + length
        var closed = -1
        while (cursor < chars.size) {
            if (chars[cursor] != '`') {
                cursor += 1
                continue
            }
            var run = 0
            while (cursor + run < chars.size && chars[cursor + run] == '`') run += 1
            if (run == length) {
                closed = cursor
                break
            }
            cursor += run
        }
        if (closed < 0) {
            index += length
            continue
        }
        for (slot in index until closed + length) chars[slot] = ' '
        index = closed + length
    }
    return String(chars)
}

data class Backlink(val path: String, val title: String, val excerpt: String)

/** Titles a note points at with wiki links such as `[[Mechanik]]`. Examples in code do not count. */
fun wikilinkTargets(markdown: String): List<String> {
    val found = linkedSetOf<String>()
    for (match in WIKILINK.findAll(maskMarkdownCode(markdown))) {
        val target = match.groupValues[1].trim()
        if (target.isNotEmpty()) found += target
    }
    return found.toList()
}

/**
 * A wiki target names this note by title (`[[Algebra]]`, `[[Algebra.md]]`)
 * or by vault path (`[[Mathe/Algebra]]`). The ending does not count: it says in which
 * form the note was stored when the link was written. A path does not match a different
 * folder that happens to use the same title. The same rule as the desktop's `backlinks.ts`
 * (`wiki-link-vectors.json` checks both).
 */
fun wikiTargetMatchesNote(target: String, path: String): Boolean {
    val link = target.trim().replace('\\', '/').trim('/')
    val note = path.trim().replace('\\', '/').trim('/')
    if (link.isEmpty() || note.isEmpty()) return false
    val linkBare = withoutNoteEnding(link).lowercase(GERMAN)
    if (link.contains('/')) return linkBare == withoutNoteEnding(note).lowercase(GERMAN)
    return linkBare == titleFromPath(note).lowercase(GERMAN)
}

fun backlinksFor(path: String, notes: List<Pair<String, String>>): List<Backlink> {
    return notes.flatMap { (notePath, content) ->
        if (notePath == path) return@flatMap emptyList()
        val hit = wikilinkTargets(content).find { target ->
            wikiTargetMatchesNote(target, path)
        } ?: return@flatMap emptyList()
        listOf(Backlink(notePath, titleFromPath(notePath), excerptAround(content, "[[$hit")))
    }
}

/**
 * The note a wiki target opens, in whichever form it is stored ([NOTE_ENDINGS]). An exact vault path wins.
 * Otherwise the note whose title matches, preferring the folder of the source, then the shortest path. Of one
 * note in several forms the converted one opens. A link that names a `.pdf` means the PDF when there is one,
 * any other ending a text note before a PDF of the same name.
 */
fun resolveWikiTarget(target: String, paths: List<String>, sourcePath: String? = null): String? {
    val link = target.trim().replace('\\', '/').trim('/')
    if (link.isEmpty()) return null
    val named = noteEndingOf(link)
    val bare = withoutNoteEnding(link)
    val forms = if (named == ".pdf") listOf(named) + (NOTE_ENDINGS - named) else NOTE_ENDINGS
    val best = { found: List<String> -> found.minByOrNull { forms.indexOf(noteEndingOf(it)) } }
    val notes = paths.filter { noteEndingOf(it).isNotEmpty() }
    // A story or a file is named in full.
    paths.firstOrNull { it == link && noteEndingOf(it).isEmpty() }?.let { return it }
    best(notes.filter { withoutNoteEnding(it) == bare })?.let { return it }
    val wanted = bare.lowercase(GERMAN)
    if (link.contains('/')) return best(notes.filter { withoutNoteEnding(it).lowercase(GERMAN) == wanted })
    val titled = notes.filter { titleFromPath(it).lowercase(GERMAN) == wanted }
    val preferred = when (named) {
        "" -> titled
        ".pdf" -> titled.filter { noteEndingOf(it) == ".pdf" }
        else -> titled.filter { noteEndingOf(it) != ".pdf" }
    }.ifEmpty { titled }
    val folder = sourcePath?.substringBeforeLast('/', "").orEmpty()
    best(preferred.filter { it.substringBeforeLast('/', "") == folder })?.let { return it }
    val nearest = preferred.minByOrNull { withoutNoteEnding(it).length } ?: return null
    return best(preferred.filter { withoutNoteEnding(it) == withoutNoteEnding(nearest) })
}

private fun titleFromPath(path: String): String = withoutNoteEnding(path.substringAfterLast('/')).ifEmpty { path }

/** Index in [text] of a German case match. `İ` lowercases to two units, so the folded index is not the original one. */
private fun localeIndex(text: String, needle: String): Int {
    val needleFold = needle.lowercase(GERMAN)
    if (needleFold.isEmpty()) return -1
    val origin = ArrayList<Int>(text.length)
    val folded = StringBuilder(text.length)
    text.forEachIndexed { index, character ->
        val piece = character.toString().lowercase(GERMAN)
        repeat(piece.length) { origin += index }
        folded.append(piece)
    }
    val found = folded.indexOf(needleFold)
    if (found < 0) return -1
    return origin[found]
}

private fun excerptAround(markdown: String, needle: String): String {
    val index = localeIndex(maskMarkdownCode(markdown), needle)
    if (index < 0) return ""
    val end = minOf(markdown.length, index + needle.length + 72)
    return markdown.substring(maxOf(0, index - 48), end).replace(Regex("\\s+"), " ").trim()
}
