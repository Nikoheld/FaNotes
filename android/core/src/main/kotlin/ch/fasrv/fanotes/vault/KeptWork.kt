package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.DIR_ASSETS
import ch.fasrv.fanotes.fanote.DIR_PICTURES
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.fanote.fanoteContentHashOf
import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.json.ByteJsonReader
import ch.fasrv.fanotes.json.JsonValue
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

/** Set in a working-copy folder once its work was looked at and kept: a copy the user deleted does not come back. */
private const val LOOKED_AT = "recovered"

/** What can still be read of a session.json that was cut off: its members stand in a fixed order, the path first. */
private class SessionStart(val path: String?, val created: String?, val baseHashes: Set<String>, val contentHash: String?, private val cutHash: String?) {
    /** What the note was opened with, by what is left of the list: the last hash may be cut off itself. */
    fun opened(hash: String) = hash in baseHashes || (cutHash != null && hash.startsWith(cutHash))
}

private fun readSessionStart(bytes: ByteArray): SessionStart {
    val fields = JsonValue.Obj()
    var base = -1
    try {
        val reader = ByteJsonReader(bytes, 0, bytes.size)
        reader.expect('{')
        var first = true
        while (reader.nextMember(first)) {
            first = false
            val key = reader.readKey()
            if (key == "baseHashes") base = reader.index
            fields.fields[key] = reader.readValue(2)
        }
    } catch (_: Exception) {
        // Cut off here: what came before counts.
    }
    // Also those of a list that is itself cut off.
    val hashes = if (base < 0) emptySet() else HASH.findAll(bytes.decodeToString(base, bytes.size)).mapTo(HashSet()) { it.groupValues[1] }
    val cutHash = if (base < 0) null else CUT_HASH.find(bytes.decodeToString(base, bytes.size))?.groupValues?.get(1)
    return SessionStart(fields.string("path")?.takeIf { isFanotePath(it) }, fields.string("created")?.takeIf(String::isNotBlank), hashes, fields.string("baseContentHash"), cutHash)
}

private val HASH = Regex("\"([0-9a-f]{64})\"")

/** The end of a file cut inside a hash. Shorter pieces could be any other. */
private val CUT_HASH = Regex(":\\s*\"([0-9a-f]{12,64})$")

/** The main file of the note in the working copy [tree], as a path in it: the PDF, else the text, else the handwriting. */
private fun mainFileIn(tree: File): String? {
    val files = tree.walkTopDown().onEnter { it == tree || !it.name.startsWith(".") }.filter { it.isFile }.map { it.relativeTo(tree).invariantSeparatorsPath }.toList()
    return files.singleOrNull { it.endsWith(".pdf", ignoreCase = true) }
        ?: files.singleOrNull { !it.endsWith(FAMD_EXTENSION, ignoreCase = true) && !it.endsWith(".pdf", ignoreCase = true) }
        ?: files.singleOrNull { it.endsWith(FAMD_EXTENSION, ignoreCase = true) }
}

/** An empty file, or one of zeros only: what a power cut leaves, never work. */
private fun isBlank(file: File): Boolean = file.length() == 0L || FileInputStream(file).buffered().use { input ->
    generateSequence { input.read().takeIf { it >= 0 } }.all { it == 0 }
}

/**
 * Puts the work of [dir], a working copy whose session.json cannot be read any more, into [recovery]: text, handwriting and
 * what else the note itself holds (its pictures stay in the folder). Nothing when all of it is what the note was opened with
 * or what the note at its path holds now, or when the note's files cannot be read. Once for each folder; the folder and the
 * vault stay as they are. [nameOf] is the name a path's folder has. Returns the copy.
 */
internal fun keepWorkOf(dir: File, io: VaultIo, recovery: NoteRecovery, readLimit: Long, nameOf: (String) -> String): File? {
    val tree = File(dir, "tree")
    if (File(dir, LOOKED_AT).exists() || !tree.isDirectory) return null
    // A folder without one was never opened: nobody can have written into it. One write path deletes the old file first.
    val session = listOf("session.json", "session.json.tmp").map { File(dir, it) }.firstOrNull { it.isFile } ?: return null
    val start = readSessionStart(session.readBytes())
    val main = mainFileIn(tree) ?: return null
    val path = start.path ?: (main.substringBeforeLast('.') + FANOTE_EXTENSION).takeIf { dir.name.startsWith(nameOf(it)) } ?: return null

    val treeIo = DirectoryVault(tree.toPath())
    val parts = listOf(main, main.substringBeforeLast('.') + FAMD_EXTENSION).distinct().filterNot { it.endsWith(".pdf", ignoreCase = true) }
        .map(treeIo::fileOf).filter { it.isFile && !isBlank(it) }
    val edited = parts.filter { !start.opened(hashOf(it)) }
    if (edited.isEmpty()) return null
    // The list of hashes is gone, but the one hash of all entries stands before it.
    val legacy = File(main).extension.takeIf { it.equals("markdown", ignoreCase = true) }?.let { ".$it" }
    if (start.contentHash != null && start.contentHash == fanoteContentHashOf(workingCopyEntries(dir, treeIo, path, legacy).mapValues { hashOf(it.value) })) return null
    val now = try {
        currentHashes(io, path)
    } catch (error: Exception) {
        // The note does not answer. Without what it was opened with nothing says that this is work: the next start looks again.
        if (start.baseHashes.isEmpty()) throw error
        emptySet()
    }
    if (edited.all { hashOf(it) in now }) return null

    val note = NoteStore(treeIo).readNote(main, readLimit, exact = true)
    if (note.inkTooLarge || note.inkPending) throw java.io.IOException("The working copy ${dir.name} was not read completely")
    val pdf = if (note.kind == NoteKind.PDF) hashOf(treeIo.fileOf(main)) else null
    val mark = if (start.created == null && pdf == null) null else NoteMark(start.created, pdf)
    // The same name at a second try, should the app end before the folder is marked.
    val copy = recovery.write(path, note.markdown, note.document, isoMillis(edited.maxOf { it.lastModified() }), note.payload, recovery.keptFile(path, dir.name, parts.map(::hashOf)), mark)
    FileOutputStream(File(dir, LOOKED_AT)).use { it.fd.sync() }
    return copy
}

private fun hashOf(file: File): String = FileInputStream(file).use { streamSha256(it).first }

/** The hashes of what the note at [path] holds; empty when it is gone. Throws when that is not certain. */
private fun currentHashes(io: VaultIo, path: String): Set<String> {
    if (!io.exists(path)) {
        if (io.hasUnfinishedWrite(path) || io.list(path.substringBeforeLast('/', "")).any { !it.directory && it.path.trim('/') == path }) {
            throw java.io.IOException("$path did not answer")
        }
        return emptySet()
    }
    val archive = openVaultFanote(io, path) ?: throw java.io.IOException("$path did not answer")
    return archive.use { open ->
        open.names.filterNot { it == ENTRY_DOCUMENT_PDF || it.startsWith(DIR_PICTURES) || it.startsWith(DIR_ASSETS) }.mapTo(HashSet()) { open.sha256Of(it) }
    }
}
