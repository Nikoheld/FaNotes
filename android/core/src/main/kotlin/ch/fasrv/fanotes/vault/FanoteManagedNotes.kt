package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.fanote.FanoteArchive
import ch.fasrv.fanotes.fanote.FanoteEntryData
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanoteManifest
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteStreamInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.fanote.writeFanoteTo
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString

/*
 * App data notes (`Hausaufgaben.md`, `Kalender.md`) become `Hausaufgaben.fanote` / `Kalender.fanote` with the same
 * text in `note.md` (owner decision 2026-12-02: every note is converted). Homework, calendar, planner and reminders of
 * both apps read and write the text through these helpers, whichever format the vault holds. The archives are small,
 * so they are rewritten in memory, deterministically, and checked before they replace the file.
 */

/** `Hausaufgaben.md` -> `Hausaufgaben.fanote`. */
fun fanoteTwinOf(legacyPath: String): String = legacyPath.substringBeforeLast('.') + FANOTE_EXTENSION

/** The file that holds a managed note right now: the archive when there is one, else the legacy file. */
fun managedNotePath(io: VaultIo, legacyPath: String): String {
    val twin = fanoteTwinOf(legacyPath)
    return if (io.exists(twin)) twin else legacyPath
}

/** True for a managed note under either name (sync and reload hooks compare paths with it). */
fun isManagedNotePath(path: String, legacyPath: String): Boolean = path == legacyPath || path == fanoteTwinOf(legacyPath)

/**
 * The text bytes of a managed note, or null when there is none. An archive that cannot be read throws (the caller
 * must not treat a damaged file as "no tasks" and write an empty one over it). Another note that has the name is no list:
 * then the old file counts, and before a save [clearListName] moves that note aside.
 */
fun readManagedNote(io: VaultIo, legacyPath: String): ByteArray? =
    listArchive(io, legacyPath)?.second?.read(ENTRY_NOTE_MD) ?: io.read(legacyPath)

/**
 * Archive bytes of [archive] with [replace] entries swapped in. Everything else (other entries, unknown entries and
 * manifest keys, the preview, which stays as it was and so becomes stale) is kept. Null when nothing changes.
 */
fun replaceFanoteEntries(archive: ByteArray, replace: Map<String, ByteArray>, generator: FanoteGenerator, modified: String): ByteArray? {
    val opened = openFanote(archive)
    if (opened.readOnly) throw IllegalStateException(FANOTE_NEEDS_UPDATE_MESSAGE)
    val entries = opened.readAll()
    var changed = false
    for ((name, bytes) in replace) {
        if (!entries[name].contentEquals(bytes)) changed = true
        entries[name] = bytes
    }
    if (!changed) return null
    val manifest = opened.manifest
    val preview = if (entries.containsKey(ENTRY_PREVIEW_PDF)) FanotePreviewInput.Source(manifest.preview?.source ?: UNRENDERED_PREVIEW_SOURCE) else null
    val written = writeFanote(
        FanoteWriteInput(
            kind = manifest.kind,
            title = manifest.title,
            created = manifest.created,
            modified = modified,
            generator = generator,
            entries = entries,
            preview = preview,
            legacyExtension = manifest.legacyExtension,
            unknownKeys = manifest.unknownKeys,
        ),
    )
    verifyArchiveBytes(written.bytes, written.manifest.contentHash)
    return written.bytes
}

/**
 * [source] written to [out] as a note of its own, created [now]: the same entries and keys. A copy the user makes must
 * not pass for the note it was made from (see [archiveIdentity]). Stored entries are streamed, not held.
 */
fun writeAsNewNote(source: FanoteArchive, now: String, out: java.io.OutputStream): FanoteManifest {
    if (source.readOnly) throw IllegalStateException(FANOTE_NEEDS_UPDATE_MESSAGE)
    val manifest = source.manifest
    val entries = source.names.associateWith { name ->
        if (source.storedRange(name) != null) FanoteEntryData.Stream(source.sizeOf(name), { source.openStored(name)!! })
        else FanoteEntryData.Bytes(source.read(name))
    }
    val preview = if (ENTRY_PREVIEW_PDF in entries) FanotePreviewInput.Source(manifest.preview?.source ?: UNRENDERED_PREVIEW_SOURCE) else null
    return writeFanoteTo(
        FanoteStreamInput(
            kind = manifest.kind,
            title = manifest.title,
            created = now,
            modified = manifest.modified,
            generator = manifest.generator,
            entries = entries,
            preview = preview,
            legacyExtension = manifest.legacyExtension,
            unknownKeys = manifest.unknownKeys,
        ),
        out,
    ).first
}

/** The in-memory read-back of a rewritten archive: it opens, every entry passes its CRC, it holds the meant content. */
fun verifyArchiveBytes(bytes: ByteArray, contentHash: String) {
    val archive = openFanote(bytes)
    archive.verifyAll()
    if (archive.actualContentHash() != contentHash) throw IllegalStateException("The written archive does not hold the note's content")
}

/** A new small markdown archive (a managed note created in a vault that already uses `.fanote`). */
fun newMarkdownFanote(title: String, text: ByteArray, generator: FanoteGenerator, now: String): ByteArray =
    newFanote(FanoteKind.MARKDOWN, ENTRY_NOTE_MD, title, text, generator, now)

/** A new PDF note as the desktop creates it (`createFanotePdfNote`): the handwriting entry comes with the first save. */
fun newPdfFanote(title: String, pdf: ByteArray, generator: FanoteGenerator, now: String): ByteArray =
    newFanote(FanoteKind.PDF, ENTRY_DOCUMENT_PDF, title, pdf, generator, now)

private fun newFanote(kind: FanoteKind, entry: String, title: String, content: ByteArray, generator: FanoteGenerator, now: String): ByteArray {
    val written = writeFanote(
        FanoteWriteInput(
            kind = kind.id,
            title = title,
            created = now,
            modified = now,
            generator = generator,
            entries = mapOf(entry to content, ENTRY_PREVIEW_PDF to placeholderPreviewPdf()),
            preview = FanotePreviewInput.Source(UNRENDERED_PREVIEW_SOURCE),
        ),
    )
    verifyArchiveBytes(written.bytes, written.manifest.contentHash)
    return written.bytes
}

/**
 * Writes a managed note's text: into its archive when there is one (only `note.md` changes), as a new archive when
 * [createArchive] (the vault uses `.fanote` already), else as the legacy file. Returns the path written.
 */
fun writeManagedNote(
    io: VaultIo,
    legacyPath: String,
    text: ByteArray,
    generator: FanoteGenerator,
    now: String,
    createArchive: Boolean = false,
): String {
    val twin = fanoteTwinOf(legacyPath)
    if (io.exists(twin)) {
        val (current, _) = listArchive(io, legacyPath) ?: throw ManagedNameTakenException(legacyPath)
        val next = replaceFanoteEntries(current, mapOf(ENTRY_NOTE_MD to text), generator, now) ?: return twin
        io.write(twin, next)
        return twin
    }
    if (createArchive && !io.exists(legacyPath)) {
        io.write(twin, newMarkdownFanote(titleOf(legacyPath), text, generator, now))
        return twin
    }
    io.write(legacyPath, text)
    return legacyPath
}

/**
 * The text of a managed note for the task and calendar screens. An archive that cannot be read gives
 * [ch.fasrv.fanotes.desk.UNREADABLE_MANAGED_NOTE_TEXT], which their loaders refuse, so a damaged note is never shown
 * (or saved) as an empty list.
 */
fun readManagedNoteText(io: VaultIo, legacyPath: String): String? = try {
    readManagedNote(io, legacyPath)?.decodeToString()
} catch (error: Exception) {
    if (error is kotlinx.coroutines.CancellationException) throw error
    ch.fasrv.fanotes.desk.UNREADABLE_MANAGED_NOTE_TEXT
}

/**
 * Writes a managed note's text where it lives (see [writeManagedNote]). An archive is written only while the
 * `.fanote` flag is on ([writable]); otherwise this throws [FANOTE_READ_ONLY_MESSAGE] and nothing changes.
 */
fun writeManagedNoteText(io: VaultIo, legacyPath: String, text: String, generator: FanoteGenerator, now: String, writable: Boolean): String {
    if (io.exists(fanoteTwinOf(legacyPath)) && !writable) throw IllegalStateException(FANOTE_READ_ONLY_MESSAGE)
    return writeManagedNote(io, legacyPath, text.encodeToByteArray(), generator, now)
}

/**
 * [writeManagedNoteText] for the task and calendar screens with the working copy of the archive twin packed and
 * closed in the same locked step: no save into that copy, no pack and no merge can come between the close and the
 * read-modify-write of the archive (an edit there would otherwise end as a conflict copy or be overwritten).
 */
fun writeManagedNoteClosing(
    workspace: FanoteWorkspace,
    io: VaultIo,
    legacyPath: String,
    text: String,
    generator: FanoteGenerator,
    now: String,
    writable: Boolean,
): String {
    val twin = fanoteTwinOf(legacyPath)
    return workspace.locked(twin) {
        if (io.exists(twin)) workspace.close(twin)
        writeManagedNoteText(io, legacyPath, text, generator, now, writable)
    }
}

/** Runs [action] under the lock that every writer of the list [legacyPath] takes, the sync too ([ifFileUnchanged]). */
fun <T> withListLocked(workspace: FanoteWorkspace, legacyPath: String, action: () -> T): T =
    workspace.locked(fanoteTwinOf(legacyPath), action)

/** Old path to archive, for the notes that got a numbered name in the conversion (`Skript.pdf` beside `Skript.md`). */
fun noteAliases(io: VaultIo): Map<String, String> = runCatching {
    (ch.fasrv.fanotes.json.parseJson(io.read(FANOTE_ALIASES_PATH)?.decodeToString() ?: "{}") as? ch.fasrv.fanotes.json.JsonValue.Obj)
        ?.obj("aliases")?.let { map -> map.fields.keys.mapNotNull { old -> map.string(old)?.let { old to it } }.toMap() }
}.getOrNull().orEmpty().filterValues { isFanotePath(it) && isVisibleNotePath(it) && '\\' !in it && it.split('/').none(String::isEmpty) }

/**
 * LOOKUP FOR OPENING (a tapped link, a reminder, a remembered open note), never for an upload: [shareFileOf] is that.
 *
 * Where a path from before the conversion lives now: null when [path] exists or nothing took its place, else the archive
 * named in `.fanotes/fanote-aliases.json` or, searching more widely, the `.fanote` of the same stem. A PDF never becomes
 * a text note here and a text never a PDF: that archive holds the other note of the name.
 */
fun convertedPathOf(io: VaultIo, path: String): String? {
    val clean = path.trim('/')
    if (clean.isEmpty() || isFanotePath(clean) || io.exists(clean)) return null
    val ending = convertibleEnding(clean) ?: return null
    return listOfNotNull(noteAliases(io)[clean], fanoteTwinOf(clean)).firstOrNull { archiveFits(io, it, ending) }
}

/**
 * LOOKUP FOR UPLOADS (live links, folder shares): what goes out on its own must be the note the link was made for.
 * The exact file while it exists. Else the archive [remembered] in the share record, else the one of the alias. A
 * remembered or aliased archive that is gone means nothing, and a name that merely fits (`X.fanote` for a missing
 * `X.md`) never counts: it can be another note. So can a new file under the old name once the link follows an archive.
 * [otherArchive] is an archive that had the old name while the path was still a file of its own, so it is never that
 * file's conversion. Null = unknown: nothing is sent. Whether the archive found is still the same note says its
 * [archiveIdentity].
 */
fun shareFileOf(io: VaultIo, path: String, remembered: String = "", otherArchive: String = ""): String? {
    val clean = path.trim('/')
    if (clean.isEmpty()) return null
    if (io.exists(clean)) return clean.takeIf { remembered.isEmpty() }
    val ending = convertibleEnding(clean) ?: return null
    val archive = remembered.ifEmpty { noteAliases(io)[clean]?.takeIf { it != otherArchive } ?: return null }
    return archive.takeIf { isFanotePath(it) && isVisibleNotePath(it) && archiveFits(io, it, ending) }
}

/** The `created` of the archive at [path], which tells it from another one that gets its path later; null when unreadable. */
fun archiveIdentity(io: VaultIo, path: String): String? = openVaultFanote(io, path)?.use { it.manifest.created.takeIf(String::isNotEmpty) }

/**
 * Manifest key of an archive the app wrote as a conflict copy, or back after its file was gone: 16 random hex digits,
 * new each time (FANOTE_FORMAT.md, the desktop writes it too). `created` stays the note's, but that such an archive
 * lies in a folder says nothing about the folder. Only the shared-folder rule reads it.
 */
const val FANOTE_WRITTEN_BACK = "writtenBack"

internal fun writtenBackKey(): Pair<String, JsonValue> {
    val bytes = ByteArray(8).also { java.security.SecureRandom().nextBytes(it) }
    return FANOTE_WRITTEN_BACK to jsonString(bytes.joinToString("") { "%02x".format(it) })
}

/** What a shared folder remembers of an archive: `created`, and on a line of its own [FANOTE_WRITTEN_BACK] when it has one. */
fun folderIdentity(created: String, unknownKeys: Map<String, JsonValue>): String? {
    if (created.isEmpty()) return null
    val mark = (unknownKeys[FANOTE_WRITTEN_BACK] as? JsonValue.Str)?.value.orEmpty()
    return if (mark.isEmpty()) created else "$created\n$mark"
}

/** [folderIdentity] of the archive at [path]; null when unreadable. */
fun archiveFolderIdentity(io: VaultIo, path: String): String? = openVaultFanote(io, path)?.use { folderIdentity(it.manifest.created, it.manifest.unknownKeys) }

private fun convertibleEnding(clean: String): String? =
    clean.substringAfterLast('/').substringAfterLast('.', "").lowercase().takeIf { it in setOf("md", "markdown", "famd", "pdf") }

// An archive that cannot be read stays the answer: opening it says what is wrong with it.
private fun archiveFits(io: VaultIo, archive: String, ending: String): Boolean =
    io.exists(archive) && (ending == "famd" || openVaultFanote(io, archive)?.use { it.kind }?.let { (it == FanoteKind.PDF) == (ending == "pdf") } != false)
