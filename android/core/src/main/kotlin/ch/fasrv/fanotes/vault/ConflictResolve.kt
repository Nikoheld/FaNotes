package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.isMarkdownConflictPath
import ch.fasrv.fanotes.desk.resolveMarkdownConflict
import ch.fasrv.fanotes.sync.managedKindOf
import ch.fasrv.fanotes.sync.managedKindOfPath
import ch.fasrv.fanotes.sync.mergeManagedText

/**
 * Applies the choice made in the conflict review. [path] is the note under its own name (the server copy), [copyPath]
 * the conflict copy that holds this device's version. The files are handled as bytes: a conflict can be a PDF or an
 * image, and a text round trip would damage those. Throws when the choice cannot be applied, so nothing is dropped
 * silently and the conflict stays listed.
 *
 * [copyRemoved] is told the copy's path once the chosen content is in the note and the copy is gone. The caller passes
 * it to `SyncEngine.markDeleted`: for the sync a file that is merely missing is not a delete, so without the mark the
 * next cycle fetched the copy again and the conflict was back.
 */
fun resolveConflictFiles(io: VaultIo, path: String, copyPath: String, choice: String, copyRemoved: (String) -> Unit) {
    when (choice) {
        "remote" -> {
            // The copy would be the only version left, and its removal now goes to the other devices.
            if (!io.exists(path)) throw IllegalStateException("Die Serverfassung fehlt.")
            io.delete(copyPath)
        }
        "local" -> {
            val local = io.read(copyPath) ?: throw IllegalStateException("Die lokale Fassung fehlt.")
            // A drawing inside the note's text file stays, unless the chosen version has one of its own.
            val kept = if (textWithBlock(local) == null) guardedText(io, path) else null
            io.write(path, kept?.withText(local) ?: local)
            io.delete(copyPath)
        }
        "both" -> {
            if (!isMarkdownConflictPath(path)) throw IllegalArgumentException("Nur Textnotizen lassen sich zusammenführen.")
            val remote = io.read(path)?.decodeToString() ?: throw IllegalStateException("Die Serverfassung fehlt.")
            val local = io.read(copyPath)?.decodeToString() ?: throw IllegalStateException("Die lokale Fassung fehlt.")
            // The task list and the calendar are JSON: entry by entry, or not at all. Two blocks in one file cannot be read.
            val managed = managedKindOf(remote, local) ?: managedKindOfPath(path)
            val refused = "Die beiden Fassungen lassen sich nicht sicher vereinen."
            val kept = if (managed == null) guardedText(io, path) else null
            val both = if (kept != null) {
                // Joined are the texts; the drawing inside the note's file stays behind them. A second, other one has no place there.
                val other = textWithBlock(local.encodeToByteArray())
                if (other != null && other.block.decodeToString().trim() != kept.block.decodeToString().trim()) throw IllegalStateException(refused)
                kept.withText(kept.withLineEndings(resolveMarkdownConflict(kept.text.decodeToString(), other?.text?.decodeToString() ?: local, "both")))
            } else if (managed == null) resolveMarkdownConflict(remote, local, "both").encodeToByteArray()
            else (mergeManagedText(managed, null, local, remote) ?: throw IllegalStateException(refused)).encodeToByteArray()
            io.write(path, both)
            io.delete(copyPath)
        }
        else -> throw IllegalArgumentException("Unbekannte Konfliktlösung.")
    }
    if (!io.exists(copyPath)) copyRemoved(copyPath)
}

/**
 * Resolves a conflict while the open note holds edits that are not saved ([pendingText], the editor text of [path]).
 * The edits are written to a conflict copy of their own first, unless they equal the file on disk, so choosing a
 * version never discards them. Returns the path of that copy, or null when none was needed.
 */
fun resolveConflictKeepingPending(
    io: VaultIo,
    path: String,
    copyPath: String,
    choice: String,
    pendingText: String?,
    at: java.time.Instant,
    deviceName: String,
    copyRemoved: (String) -> Unit,
): String? {
    var kept: String? = null
    if (pendingText != null && pendingText != io.read(path)?.decodeToString()) {
        val first = ch.fasrv.fanotes.sync.conflictCopyPath(path, deviceName, at)
        val dot = first.substringAfterLast('/').lastIndexOf('.')
        val extension = if (dot > 0) first.substringAfterLast('/').substring(dot) else ""
        val stem = first.removeSuffix(extension).removeSuffix(")")
        var target = first
        var number = 2
        while ((io.nameTaken(target) || target == copyPath) && number < 100) {
            target = "$stem $number)$extension"
            number += 1
        }
        io.write(target, pendingText.encodeToByteArray())
        kept = target
    }
    resolveConflictFiles(io, path, copyPath, choice, copyRemoved)
    return kept
}
