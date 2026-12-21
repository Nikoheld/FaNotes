package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.vault.NOTE_ENDINGS
import ch.fasrv.fanotes.vault.isMarkdownFile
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
 * The note a wiki target opens, in whichever form it is stored. First the rule for text and PDF files: an exact vault
 * path, then the title, preferring the folder of the source, then the shortest path. A `.fanote` archive counts there
 * as the file it was (`X.md` or `X.pdf`); a file that still has that name comes before it. Only when that finds nothing,
 * the ending in the link is the form the note had when the link was written ([noteInAnotherForm]).
 * So a link that already opened a file never changes its meaning.
 *
 * [oldPathOf] tells which file an archive was ([ch.fasrv.fanotes.vault.notePathOutside]); it is asked only for notes of
 * the same name. Without it [isPdf] tells a PDF from a text. [aliases] are the notes that got a numbered name in the conversion
 * ([ch.fasrv.fanotes.vault.noteAliases]): a link that names the old file with its ending means that note.
 */
fun resolveWikiTarget(
    target: String,
    paths: List<String>,
    sourcePath: String? = null,
    aliases: Map<String, String> = emptyMap(),
    oldPathOf: ((String) -> String)? = null,
    isPdf: (String) -> Boolean = { false },
): String? {
    val trimmed = target.trim()
    val link = trimmed.replace('\\', '/').trim('/')
    if (link.isEmpty()) return null
    val ending = noteEndingOf(link)
    if (ending == FANOTE_EXTENSION) paths.firstOrNull { it == link }?.let { return it }
    val names = setOf(titleFromPath(link).lowercase(GERMAN), link.substringAfterLast('/').lowercase(GERMAN))
    fun named(path: String) = titleFromPath(path).lowercase(GERMAN) in names
    val (archives, files) = paths.filter(::named).partition { noteEndingOf(it) == FANOTE_EXTENSION }
    val converted = archives.map { archive -> archive to (oldPathOf?.invoke(archive)?.takeIf { noteEndingOf(it) != FANOTE_EXTENSION } ?: textFormOf(archive, isPdf(archive))) }
    val renamed = if (aliases.isEmpty()) emptyList() else aliases.entries
        // Only the numbered ones say anything a name does not: the others would only change which of two equals wins.
        .filter { (old, archive) -> withoutNoteEnding(old) != withoutNoteEnding(archive) && named(old) && archive in paths && (noteEndingOf(oldPathOf?.invoke(archive) ?: textFormOf(archive, isPdf(archive))) == ".pdf") == (noteEndingOf(old) == ".pdf") }
        .map { (old, archive) -> archive to old }
    // Without an ending the link is a title, and the note that has the title now comes first.
    val forms = files.map { it to it } + if (ending.isEmpty() || ending == FANOTE_EXTENSION) converted + renamed else renamed + converted
    val found = textOrPdfNamed(trimmed, forms.map { it.second }, sourcePath) ?: noteInAnotherForm(link, forms.map { it.second }, sourcePath)
    return forms.firstOrNull { it.second == found }?.first
}

private fun textFormOf(path: String, pdf: Boolean): String =
    if (noteEndingOf(path) != FANOTE_EXTENSION) path else withoutNoteEnding(path) + if (pdf) ".pdf" else ".md"

/** The rule from before handwriting pages and `.fanote` names counted. BacklinksTest compares it with the original. */
private fun textOrPdfNamed(target: String, paths: List<String>, sourcePath: String?): String? {
    val ending = noteEndingOf(target)
    val named = if (isMarkdownFile(target) || ending == ".pdf") target else "$target.md"
    paths.firstOrNull { it == target || it == named }?.let { return it }
    // A handwriting page has its ending in its title here.
    fun title(path: String) = if (noteEndingOf(path) == FAMD_EXTENSION) path.substringAfterLast('/') else titleFromPath(path)
    val matches = paths.filter { title(it).lowercase(GERMAN) == target.lowercase(GERMAN) }
    return nearestTo(sourcePath, matches)
}

/**
 * The ending in [link] fits no file: it names a page or a form the note no longer has. A link with a folder means that
 * path only, any other the path from the vault's root first, then the title. A link that names a `.pdf` never means a
 * text or a page, and a link that names one of those never a PDF: that would be another note.
 */
private fun noteInAnotherForm(link: String, paths: List<String>, sourcePath: String?): String? {
    val named = noteEndingOf(link)
    val anyKind = named.isEmpty() || named == FANOTE_EXTENSION
    val wanted = withoutNoteEnding(link).lowercase(GERMAN)
    val notes = paths.filter { val ending = noteEndingOf(it); ending.isNotEmpty() && (anyKind || (ending == ".pdf") == (named == ".pdf")) }
        .sortedBy { NOTE_ENDINGS.indexOf(noteEndingOf(it)) }
    val exact = { found: List<String> -> found.firstOrNull { withoutNoteEnding(it).lowercase(GERMAN) == wanted } }
    if (link.contains('/')) return exact(notes)
    val titled = notes.filter { titleFromPath(it).lowercase(GERMAN) == wanted }
    val preferred = if (named.isEmpty()) titled else titled.filter { (noteEndingOf(it) == ".pdf") == (named == ".pdf") }.ifEmpty { titled }
    return exact(preferred) ?: nearestTo(sourcePath, preferred)
}

private fun nearestTo(sourcePath: String?, matches: List<String>): String? {
    val folder = sourcePath?.substringBeforeLast('/', "").orEmpty()
    return matches.firstOrNull { it.substringBeforeLast('/', "") == folder } ?: matches.minByOrNull { it.length }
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
