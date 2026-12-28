package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.stripFamdPayload
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import java.text.Normalizer
import java.util.Locale

/**
 * What a link takes from a loose note: [files] (archive entry -> vault path) are the only ones it reads. [inkLeftOut]: there is
 * handwriting of the name that may be this note's or another one's, so it stays out and the owner is told.
 * [shared]: other notes have the name too.
 */
data class ShareFiles(val files: Map<String, String>, val inkLeftOut: Boolean = false, val shared: Boolean = false) {
    val withInk get() = ENTRY_NOTE_FAMD in files

    /** Whether the reader looks for the handwriting: not when it stays out. When there is none, it finds out whether some is still to come. */
    val looksForInk get() = withInk || !shared
}

private const val SHARE_INK_BYTES = 32 * 1024 * 1024
private val COMMENT = Regex("<!--.*?-->", RegexOption.DOT_MATCHES_ALL)

/**
 * The files a link of the note at [main] takes. The one place that says so: the proof and the upload both ask it. A PDF and texts of
 * one name share `X.famd`; it goes out only with the note it surely belongs to ([looseContentFiles] has the rule).
 */
fun shareFilesOf(io: VaultIo, main: String): ShareFiles {
    val files = looseContentFiles(io, main)
    val famd = main.substringBeforeLast('.') + FAMD_EXTENSION
    if (main.endsWith(FAMD_EXTENSION, ignoreCase = true) || !io.exists(famd)) return ShareFiles(files)
    fun leaf(path: String) = Normalizer.normalize(path.trim('/').substringAfterLast('/'), Normalizer.Form.NFC).lowercase(Locale.ROOT)
    val stem = leaf(main).substringBeforeLast('.')
    val names = listOf("$stem.md", "$stem.markdown", "$stem.fanote", "$stem.pdf")
    val without = files - ENTRY_NOTE_FAMD
    val unsure = ShareFiles(without, inkLeftOut = true, shared = true)
    val beside = runCatching { io.list(main.trim('/').substringBeforeLast('/', "")) }.getOrNull()?.map { it.path.trim('/') }
        ?.filter { it != main.trim('/') && leaf(it) in names } ?: return unsure
    fun textOf(path: String) = runCatching { io.readHead(path, SHARE_INK_BYTES) }.getOrNull()?.takeIf { it.complete }?.bytes?.decodeToString()
    // Alone, a note's handwriting that cannot be read stops the upload as before: the server keeps the last version.
    val ink = textOf(famd) ?: return if (beside.isEmpty()) ShareFiles(files) else unsure
    if (beside.isEmpty() && (main.endsWith(".pdf", ignoreCase = true) || "\"pdfFrame\"" !in ink)) return ShareFiles(files)
    val texts = (beside + main).filter { leaf(it).endsWith(".md") || leaf(it).endsWith(".markdown") }
        .associateWith { textOf(it) ?: return unsure }
    val mirrors = texts.filterValues { famdMirrors(it, ink) }.keys
    if (mirrors.isNotEmpty()) return when {
        main !in mirrors -> ShareFiles(without, shared = true)
        mirrors.size == 1 && ENTRY_NOTE_FAMD in files -> ShareFiles(files, shared = true)
        else -> unsure
    }
    // An ink line names its note's handwriting, though the text has changed since.
    val named = noteInkId(stripFamdPayload(ink))
    val claims = texts.filterValues { text -> noteInkId(text)?.let { it == named || "\"$it\"" in ink } == true }.keys
    val typed = stripFamdPayload(ink).replace(COMMENT, "").trim { it.isWhitespace() || it == '\uFEFF' }.isNotEmpty()
    val pdf = (beside + main).any { leaf(it).endsWith(".pdf") }
    return when {
        main.endsWith(".pdf", ignoreCase = true) -> if (claims.isEmpty() && !typed) ShareFiles(files, shared = true) else unsure
        pdf -> if (claims.isEmpty() && !typed) ShareFiles(without, shared = true) else unsure
        claims == setOf(main) -> ShareFiles(files, shared = true)
        else -> unsure
    }
}
