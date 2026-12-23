package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ByteArrayFanoteSource
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_MANIFEST
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import ch.fasrv.fanotes.fanote.FanoteArchive
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanoteManifest
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.parseManifest
import java.util.zip.Inflater

/*
 * Reading a `.fanote` without unpacking it: the tree's icon, search, statistics and list previews read the manifest
 * from the file's first kilobytes, or single entries by their offsets (stored entries such as document.pdf are the
 * file's own bytes). Nothing here writes, so it is always on, independent of the feature flag.
 */

private const val PEEK_BYTES = 16 * 1024
private const val MAX_PEEK_MANIFEST = 1024 * 1024

private fun le16(b: ByteArray, at: Int) = (b[at].toInt() and 0xff) or ((b[at + 1].toInt() and 0xff) shl 8)
private fun le32(b: ByteArray, at: Int): Long = le16(b, at).toLong() or (le16(b, at + 2).toLong() shl 16)

/**
 * The manifest from the start of an archive, found by walking the local headers (FaNotes writes `mimetype`, then
 * `manifest.json`). Only for display: the full checks of [openFanote] run when the note is opened. Null when the head
 * does not hold a readable manifest (another tool repacked the file, a data descriptor, a cut head).
 */
fun peekFanoteManifest(head: ByteArray): FanoteManifest? {
    var at = 0
    repeat(4) {
        if (at + 30 > head.size || le32(head, at) != 0x04034b50L) return null
        val flags = le16(head, at + 6)
        val method = le16(head, at + 8)
        val compressed = le32(head, at + 18)
        val size = le32(head, at + 22)
        val nameLength = le16(head, at + 26)
        val extraLength = le16(head, at + 28)
        if (flags and 0x0009 != 0) return null
        val nameEnd = at + 30 + nameLength
        if (nameEnd > head.size) return null
        val name = String(head, at + 30, nameLength, Charsets.UTF_8)
        val dataAt = nameEnd + extraLength
        if (dataAt + compressed > head.size) return null
        if (name == ENTRY_MANIFEST) {
            if (size > MAX_PEEK_MANIFEST) return null
            val bytes = when (method) {
                0 -> head.copyOfRange(dataAt, dataAt + compressed.toInt())
                8 -> {
                    val inflater = Inflater(true)
                    try {
                        inflater.setInput(head, dataAt, compressed.toInt())
                        val out = ByteArray(size.toInt())
                        var produced = 0
                        while (produced < out.size) {
                            val n = inflater.inflate(out, produced, out.size - produced)
                            if (n == 0) return null
                            produced += n
                        }
                        out
                    } catch (_: Exception) {
                        return null
                    } finally {
                        inflater.end()
                    }
                }
                else -> return null
            }
            return runCatching { parseManifest(bytes) }.getOrNull()
        }
        at = dataAt + compressed.toInt()
    }
    return null
}

private val kindCache = object : LinkedHashMap<String, FanoteKind?>(256, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, FanoteKind?>?) = size > 4096
}

/**
 * The kind of a listed `.fanote` (null when unknown), remembered per size and time: from its first 16 KiB, or from its
 * directory when they do not tell (a long manifest of a note with many pictures, an archive packed by another tool).
 */
fun fanoteKindOf(io: VaultIo, entry: VaultEntry): FanoteKind? {
    val key = "${entry.path}\u0000${entry.size}\u0000${entry.mtimeMs}"
    synchronized(kindCache) { if (kindCache.containsKey(key)) return kindCache[key] }
    val kind = runCatching { io.readHead(entry, PEEK_BYTES)?.bytes?.let(::peekFanoteManifest)?.let { FanoteKind.of(it.kind) } }.getOrNull()
        ?: runCatching { openListedFanote(io, entry)?.use { it.kind } }.getOrNull()
    // Unknown is not remembered: a folder that was offline for a moment would hide the note until the file changes.
    if (kind != null) synchronized(kindCache) { kindCache[key] = kind }
    return kind
}

/** [openVaultFanote] for a listed file: by the listing's handle, without looking the path up again (SAF). */
private fun openListedFanote(io: VaultIo, entry: VaultEntry): FanoteArchive? {
    val source = io.openSource(entry)
        ?: io.readHead(entry, Int.MAX_VALUE - 16)?.takeIf { it.complete }?.let { ByteArrayFanoteSource(it.bytes) }
        ?: return null
    return try {
        openFanote(source, ownsSource = true)
    } catch (_: Exception) {
        source.close()
        null
    }
}

/** Opens [path] for ranged reads (fully checked directory and manifest); null when it is missing or refused. */
fun openVaultFanote(io: VaultIo, path: String): FanoteArchive? {
    val source = io.sourceOf(path) ?: return null
    return try {
        openFanote(source, ownsSource = true)
    } catch (_: Exception) {
        source.close()
        null
    }
}

/** Uncompressed size of one entry of the archive at [path], or -1 (missing entry, unreadable archive). */
fun fanoteEntrySize(io: VaultIo, path: String, name: String): Long =
    openVaultFanote(io, path)?.use { it.sizeOf(name) } ?: -1L

/**
 * The parts of a note that indexes and previews read. An entry above [maxEntryBytes] is left out (null) and
 * [complete] is false, the way a `readHead` that did not reach the end works for legacy files.
 */
class FanoteParts(
    val manifest: FanoteManifest,
    val kind: FanoteKind?,
    val markdown: ByteArray?,
    val famd: ByteArray?,
    val sidePages: ByteArray?,
    /** Offset and length of a stored `document.pdf` in the archive (read it in place; null when there is none). */
    val pdfRange: LongArray?,
    val pdfSize: Long,
    val complete: Boolean,
)

/** Reads the small parts of the note at [path] by offset; never the PDF or the preview. Null when unreadable. */
fun readFanoteParts(io: VaultIo, path: String, maxEntryBytes: Long = 8L * 1024 * 1024): FanoteParts? {
    return openVaultFanote(io, path)?.use { partsOf(it, maxEntryBytes) }
}

private fun partsOf(archive: FanoteArchive, maxEntryBytes: Long): FanoteParts {
    var complete = true
    fun part(name: String): ByteArray? {
        val size = archive.sizeOf(name)
        if (size < 0) return null
        if (size > maxEntryBytes) {
            complete = false
            return null
        }
        return runCatching { archive.read(name) }.getOrElse { complete = false; null }
    }
    return FanoteParts(
        manifest = archive.manifest,
        kind = archive.kind,
        markdown = part(ENTRY_NOTE_MD),
        famd = part(ENTRY_NOTE_FAMD),
        sidePages = part(ENTRY_SIDE_PAGES),
        pdfRange = archive.storedRange(ENTRY_DOCUMENT_PDF),
        pdfSize = archive.sizeOf(ENTRY_DOCUMENT_PDF),
        complete = complete,
    )
}

/** An archive's note and what says which note it is. */
class SharedArchiveNote(
    val note: OpenNote,
    /** The manifest's `created`, or null when it has none. */
    val identity: String?,
    /** [archiveContentProof] of the same content, when asked for. */
    val proof: String?,
    /** [folderIdentity] of the same open: what a shared folder knows this archive by. */
    val folderIdentity: String? = identity,
)

/** The snapshot, identity and proof of the archive at [path], all from one open of it; null when it cannot be read so. */
internal fun sharedSnapshot(io: VaultIo, path: String, maxEntryBytes: Long, wantProof: Boolean): SharedArchiveNote? =
    openVaultFanote(io, path)?.use { archive ->
        val note = snapshotOf(partsOf(archive, maxEntryBytes), path, exact = true) ?: return null
        SharedArchiveNote(
            note, archive.manifest.created.takeIf(String::isNotEmpty), if (wantProof) runCatching { contentProofOf(archive) }.getOrNull() else null,
            folderIdentity(archive.manifest.created, archive.manifest.unknownKeys),
        )
    }

/** The note text of the archive at [path] (prose of note.md, else the Markdown part of note.famd), or null. */
fun fanoteNoteText(io: VaultIo, path: String, maxEntryBytes: Long = 8L * 1024 * 1024): String? {
    val parts = readFanoteParts(io, path, maxEntryBytes) ?: return null
    parts.markdown?.let { return it.decodeToString() }
    parts.famd?.let { return ch.fasrv.fanotes.famd.stripFamdPayload(it.decodeToString()) }
    return null
}

/**
 * Streams the stored `document.pdf` of [path] to [out] (CRC-checked), for a renderer that needs a file of its own.
 * Returns false when the note has no PDF.
 */
fun copyFanotePdf(io: VaultIo, path: String, out: java.io.OutputStream): Boolean {
    val archive = openVaultFanote(io, path) ?: return false
    archive.use {
        if (!archive.has(ENTRY_DOCUMENT_PDF)) return false
        archive.copyTo(ENTRY_DOCUMENT_PDF, out)
        return true
    }
}

/**
 * The note in [path] as the editor would read it, without a working copy: `note.md` and `note.famd` (by offset, never
 * the PDF) are parsed in a scratch folder that is gone afterwards. For search indexes and previews that read many
 * notes; an editor opens the note through [NoteStore.readNote]. Null when the archive cannot be read.
 */
fun readFanoteNoteSnapshot(io: VaultIo, path: String, maxEntryBytes: Long = 8L * 1024 * 1024, exact: Boolean = false): OpenNote? {
    return snapshotOf(readFanoteParts(io, path, maxEntryBytes) ?: return null, path, exact)
}

/** [readFanoteNoteSnapshot] from parts already read, so that a caller can ask more of the same open archive. */
internal fun snapshotOf(parts: FanoteParts, path: String, exact: Boolean): OpenNote? {
    val kind = parts.kind?.takeIf { it.editable } ?: return null
    val scratch = java.nio.file.Files.createTempDirectory("fanote-peek")
    try {
        val main = legacyMainPath(kind, "", "n", parts.manifest.legacyExtension)
        parts.markdown?.let { java.nio.file.Files.write(scratch.resolve(legacyMainPath(FanoteKind.MARKDOWN, "", "n", parts.manifest.legacyExtension)), it) }
        parts.famd?.let { java.nio.file.Files.write(scratch.resolve("n.famd"), it) }
        if (kind == FanoteKind.PDF) java.nio.file.Files.write(scratch.resolve("n.pdf"), ByteArray(0))
        if (!java.nio.file.Files.exists(scratch.resolve(main))) return null
        // [exact]: null as well when the handwriting the text names is not in it (see [NoteStore.peekExactNote]).
        val scratchStore = NoteStore(DirectoryVault(scratch))
        val note = scratchStore.readNote(main, scratchStore.readLimit(), exact)
        // An entry past the limit was left out: the note shows as too large, never as one without handwriting.
        return note.copy(path = path, title = titleOf(path), inkTooLarge = note.inkTooLarge || !parts.complete)
    } catch (error: Exception) {
        if (error is kotlinx.coroutines.CancellationException) throw error
        return null
    } finally {
        scratch.toFile().deleteRecursively()
    }
}
