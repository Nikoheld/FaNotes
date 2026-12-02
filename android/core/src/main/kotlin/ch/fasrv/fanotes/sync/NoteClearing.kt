package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.ink.InkDocument

private val INK_MARKER = Regex("<!--\\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\\s*-->")

/**
 * Nothing is left of the note: no prose (the ink marker aside), no stroke and no text box with text. An editor save
 * of such a note is the user clearing it, and the sync engine is told so ([SyncEngine.markCleared]); without that it
 * treats a blank file as damage and puts the server copy back. Mirrors the desktop's save (App.tsx).
 */
fun noteIsBlank(text: String, document: InkDocument, fields: List<NoteTextField>): Boolean {
    if (text.replace(INK_MARKER, "").isNotBlank()) return false
    if (document.strokes.any { it.pointCount > 0 || it.figurePaths.isNotEmpty() }) return false
    return fields.none { it.text.isNotBlank() }
}

/** The files a save of the note at [path] writes, which a clearing save empties: the note and its companion. */
fun clearedSyncPaths(path: String): List<String> {
    val lower = path.lowercase()
    return when {
        lower.endsWith(".pdf") -> listOf(companionPath(path, ".famd"))
        lower.endsWith(".famd") -> listOf(path, companionPath(path, ".md"))
        else -> listOf(path, companionPath(path, ".famd"))
    }
}
