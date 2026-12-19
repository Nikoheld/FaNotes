package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.fanote.FanoteKind

/*
 * The file endings a note can have. This is the only list: whatever shows a note's name, compares two names or lists
 * "every note" uses the functions below, so a new form of a note cannot be forgotten in one of the places
 * (NoteEndingsTest looks for lists of their own).
 */

/** Every ending of a note, the form that wins first: a converted note, then text, a handwriting page, a PDF. */
val NOTE_ENDINGS: List<String> = listOf(FANOTE_EXTENSION, ".md", ".markdown", FAMD_EXTENSION, ".pdf")

private val MARKDOWN_ENDINGS = setOf(".md", ".markdown")

/** The ending of a note file in lower case, or "" when [path] is no note file (`Kapitel 1.2` has no ending). */
fun noteEndingOf(path: String): String = NOTE_ENDINGS.firstOrNull { path.endsWith(it, ignoreCase = true) }.orEmpty()

/** [path] or a bare file name without the note's ending. Other endings stay. */
fun withoutNoteEnding(path: String): String = path.dropLast(noteEndingOf(path).length)

fun isMarkdownFile(path: String): Boolean = noteEndingOf(path) in MARKDOWN_ENDINGS

/**
 * The file that holds the note a remembered path means (a shared link, a note linked to a scene). `X.md` is the
 * converted note of that name once there is one, also while an old `X.md` still lies beside it, as in
 * [markdownNoteFiles]. Any other path stays what it is; [NoteStore.readNote] finds its archive when the file is gone.
 */
fun noteFileOf(io: VaultIo, path: String): String {
    if (!isMarkdownFile(path)) return path
    convertedPathOf(io, path)?.let { return it }
    val converted = fanoteTwinOf(path)
    return if (io.exists(converted) && readFanoteParts(io, converted, 0)?.kind == FanoteKind.MARKDOWN) converted else path
}

/**
 * A Markdown note of the vault. [path] is the file. [textPath] is the path the note has outside this device's files (a
 * shared link, a note linked to a scene, the desktop's tree): `A/X.md` also for `A/X.fanote`.
 */
data class MarkdownNoteFile(val path: String, val textPath: String, val entry: VaultEntry)

/**
 * Every Markdown note among [files] in either form: `.md`, `.markdown`, and the `.fanote` archives that hold one (PDF
 * notes and handwriting pages are not among them). Hidden folders and the files of stories are left out. When a
 * converted note's old file (`.md` or `.markdown`) is still there, only the converted note is listed.
 */
fun markdownNoteFiles(io: VaultIo, files: List<VaultEntry> = io.walkFiles()): List<MarkdownNoteFile> {
    val notes = files.filter { !it.directory && isVisibleNotePath(it.path) }
    val converted = notes.filter { isFanotePath(it.path) && fanoteKindOf(io, it) == FanoteKind.MARKDOWN }.mapTo(HashSet()) { fanoteStem(it.path) }
    return notes.mapNotNull { entry ->
        when {
            isFanotePath(entry.path) -> fanoteStem(entry.path).takeIf { it in converted }?.let { MarkdownNoteFile(entry.path, "$it.md", entry) }
            isMarkdownFile(entry.path) -> MarkdownNoteFile(entry.path, entry.path, entry).takeIf { withoutNoteEnding(entry.path) !in converted }
            else -> null
        }
    }
}

/** False for what no list of notes shows: hidden folders (the recycle bin, the sync state) and the files of a story. */
fun isVisibleNotePath(path: String): Boolean = path.split('/').none { it.startsWith('.') } && !path.contains(".story/", ignoreCase = true)

/**
 * The path [path] has outside this device's files: a converted note keeps the name its text or PDF file had. Only for
 * what is sent: an old file of that name may still exist, so never read the note by it.
 */
fun notePathOutside(io: VaultIo, path: String): String {
    if (!isFanotePath(path)) return path
    val parts = readFanoteParts(io, path, 0) ?: return path
    val kind = parts.kind ?: return path
    return legacyMainPath(kind, path.substringBeforeLast('/', ""), fanoteStem(path).substringAfterLast('/'), parts.manifest.legacyExtension)
}

/** The page statistics of a Markdown note: in its `.famd` companion, or inside the archive. Null when there are none. */
fun pageStatsOf(io: VaultIo, note: MarkdownNoteFile, maxBytes: Long = 24L * 1024 * 1024): ch.fasrv.fanotes.json.JsonValue.Obj? = runCatching {
    val famd = if (isFanotePath(note.path)) readFanoteParts(io, note.path, maxBytes)?.famd
    else io.readHead(companionPath(note.path, FAMD_EXTENSION), maxBytes.toInt())?.takeIf { it.complete }?.bytes
    famd?.let { ch.fasrv.fanotes.famd.parseFamd(it.decodeToString(), unpackPoints = false).payload?.obj("pageStats") }
}.getOrNull()
