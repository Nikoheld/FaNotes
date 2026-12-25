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
 */
fun resolveConflictFiles(io: VaultIo, path: String, copyPath: String, choice: String) {
    when (choice) {
        "remote" -> io.delete(copyPath)
        "local" -> {
            val local = io.read(copyPath) ?: throw IllegalStateException("Die lokale Fassung fehlt.")
            io.write(path, local)
            io.delete(copyPath)
        }
        "both" -> {
            if (!isMarkdownConflictPath(path)) throw IllegalArgumentException("Nur Markdown-Notizen lassen sich zusammenführen.")
            val remote = io.read(path)?.decodeToString() ?: throw IllegalStateException("Die Serverfassung fehlt.")
            val local = io.read(copyPath)?.decodeToString() ?: throw IllegalStateException("Die lokale Fassung fehlt.")
            // The task list and the calendar are JSON: entry by entry, or not at all. Two blocks in one file cannot be read.
            val managed = managedKindOf(remote, local) ?: managedKindOfPath(path)
            val both = if (managed == null) resolveMarkdownConflict(remote, local, "both")
            else mergeManagedText(managed, null, local, remote) ?: throw IllegalStateException("Die beiden Fassungen lassen sich nicht sicher vereinen.")
            io.write(path, both.encodeToByteArray())
            io.delete(copyPath)
        }
        else -> throw IllegalArgumentException("Unbekannte Konfliktlösung.")
    }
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
): String? {
    var kept: String? = null
    if (pendingText != null && pendingText != io.read(path)?.decodeToString()) {
        val first = ch.fasrv.fanotes.sync.conflictCopyPath(path, deviceName, at)
        val dot = first.substringAfterLast('/').lastIndexOf('.')
        val extension = if (dot > 0) first.substringAfterLast('/').substring(dot) else ""
        val stem = first.removeSuffix(extension).removeSuffix(")")
        var target = first
        var number = 2
        while ((io.exists(target) || target == copyPath) && number < 100) {
            target = "$stem $number)$extension"
            number += 1
        }
        io.write(target, pendingText.encodeToByteArray())
        kept = target
    }
    resolveConflictFiles(io, path, copyPath, choice)
    return kept
}
