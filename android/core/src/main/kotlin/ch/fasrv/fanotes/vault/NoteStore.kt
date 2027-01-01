package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.isActiveV2
import ch.fasrv.fanotes.famd.applyLineEnding
import ch.fasrv.fanotes.famd.attachNoteInk
import ch.fasrv.fanotes.famd.detectLineEnding
import ch.fasrv.fanotes.famd.payloadIsStatsOnly
import ch.fasrv.fanotes.famd.toLf
import ch.fasrv.fanotes.famd.safeWorksheetSource
import ch.fasrv.fanotes.famd.worksheetRecordPath
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.famd.EditableFamd
import ch.fasrv.fanotes.famd.INK_HELD_KEY
import ch.fasrv.fanotes.famd.documentHasMarks
import ch.fasrv.fanotes.famd.inkJsonBytes
import ch.fasrv.fanotes.famd.inkShell
import ch.fasrv.fanotes.famd.readFamdForEdit
import ch.fasrv.fanotes.famd.readFamdPayloadWithoutInk
import ch.fasrv.fanotes.famd.sameStrokes
import ch.fasrv.fanotes.famd.writeFamdFile
import ch.fasrv.fanotes.famd.FamdIntegrity
import ch.fasrv.fanotes.famd.famdIntegrity
import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.famdEncodingForSaveBytes
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.stripFamdPayload
import ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown
import ch.fasrv.fanotes.desk.mergePageStats
import ch.fasrv.fanotes.desk.parsePageStats
import ch.fasrv.fanotes.desk.recordPageSaved
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.json.JsonLimitException
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.famd.MAX_SYNC_DOCUMENT_BYTES
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.stringify
import java.nio.channels.FileChannel
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.StandardOpenOption
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.util.UUID
import kotlin.io.path.exists
import kotlin.io.path.isDirectory
import kotlin.io.path.isRegularFile
import kotlin.io.path.name

/**
 * The note text of a Markdown file. A file with an embedded FaNotes payload is cut at it, as before; a plain
 * file is kept as it is, minus the one final newline every saved note ends with.
 */
private fun plainMarkdownBody(text: String): String =
    if (text.contains("fanotes-famd")) stripFamdPayload(text) else text.removeSuffix("\n").removeSuffix("\r")

internal fun famdHeaderStored(bytes: ByteArray) =
    ch.fasrv.fanotes.famd.lastIndexOf(bytes, ch.fasrv.fanotes.famd.V1_TOKEN_BYTES) >= 0 ||
        ch.fasrv.fanotes.famd.lastIndexOf(bytes, ch.fasrv.fanotes.famd.V2_TOKEN_BYTES) >= 0

private const val NOTE_UNREAD_MESSAGE = "This note could not be read and was left unchanged."

/**
 * A note file read for editing, its ink straight into the model (see [readFamdForEdit]). A stored header whose payload
 * will not parse must not become an empty note.
 */
private fun readStoredFamd(bytes: ByteArray, title: String, sha256: String?): EditableFamd {
    val parsed = readFamdForEdit(bytes, title, sha256)
    if (famdHeaderStored(bytes) && parsed.payload == null) {
        throw IllegalStateException(NOTE_UNREAD_MESSAGE)
    }
    return parsed
}

/**
 * Told around what the user does with a note or folder of its own, so that a folder link can follow the user's rename,
 * move or deletion (which the files themselves do not announce).
 */
interface NoteChanges {
    /** [move] takes the note or folder at [from] to [to], or trashes or deletes it (null). */
    fun moving(from: String, to: String?, move: () -> Unit) = move()

    /**
     * These files or folders are about to leave their place: told before the first of them moves. Until [gone] or [stayed]
     * the sync neither brings them back nor deletes them in the account. Must not wait, like [gone].
     */
    fun going(paths: List<String>) = Unit

    /** The end of [going]: those of [paths] that [gone] did not name are where they were, or belong there. */
    fun stayed(paths: List<String>) = Unit

    /**
     * What the store really took from its place: the picked file, the files that went with it, a folder as a whole. The sync
     * deletes exactly these in the account; a file that is missing for another reason is brought back. The history of a note
     * follows when it has moved, which can be later and from another thread. Called while the caller may hold locks: must not wait.
     */
    fun gone(paths: List<String>) = Unit

    companion object {
        val NONE: NoteChanges = object : NoteChanges {}
    }
}

/** Announces [paths], then runs [work], which tells what really went ([NoteChanges.gone]). The rest is taken back, also after a failure. */
internal inline fun <T> NoteChanges.leaving(paths: List<String>, work: () -> T): T {
    if (paths.isEmpty()) return work()
    going(paths)
    try {
        return work()
    } finally {
        stayed(paths)
    }
}

interface VaultIo {
    fun read(path: String): ByteArray?
    fun write(path: String, bytes: ByteArray)

    /**
     * Writes a file from a stream, refusing more than [maxBytes] with [FileTooLargeException] and leaving
     * nothing behind. Returns the size written. The default holds the file in memory; a directory vault streams.
     */
    fun writeStream(path: String, input: java.io.InputStream, maxBytes: Long): Long {
        val bytes = readBounded(input, maxBytes)
        write(path, bytes)
        return bytes.size.toLong()
    }
    fun delete(path: String)
    fun move(from: String, to: String)
    fun exists(path: String): Boolean
    fun mtime(path: String): Long

    /** Size in bytes of a file, or -1 when it is missing (or not a file). Lets a caller refuse a huge file before reading it. */
    fun size(path: String): Long
    fun list(directory: String): List<VaultEntry>
    fun walkFiles(): List<VaultEntry>
    fun mkdir(path: String)

    /** The histories of renamed folders that are still to be moved in this vault; null: they are moved with the folder. */
    val historyMoves: HistoryMoves? get() = null

    /** For the working copy of a `.fanote`: the `created` of the note, which its versions in the history carry. */
    val noteCreated: String? get() = null

    /** Bytes free for the vault, or -1 when unknown. Large history snapshots are only kept with room to spare. */
    fun freeBytes(): Long = -1L

    /** An existing file that is flagged read-only (chmod 444): a save must not replace it silently. */
    fun isReadOnly(path: String): Boolean = false

    /**
     * Whether a file can be stored under exactly this path. A provider that changes names it cannot hold (the shared
     * storage replaces `:` `?` `*` ... with `_`) says no, so sync leaves such a note on the server instead of writing a
     * renamed copy that would travel back as a new note.
     */
    fun holdsName(path: String): Boolean = true

    /**
     * A write of this file was cut off and is not completed yet (see [WriteJournal]): the file may be short. The
     * sync neither uploads it nor writes over it meanwhile. A vault with atomic writes never has one.
     */
    fun hasUnfinishedWrite(path: String): Boolean = false

    /**
     * Settles what a killed process left half done ([recoverStaged] for every swap still recorded). The sync calls it
     * first thing in each cycle; a vault with atomic writes has nothing to settle.
     */
    fun settleInterruptedWrites() {}

    /**
     * The children of a directory entry that [list] returned. A provider that addresses documents by
     * id (SAF) uses the entry's [VaultEntry.handle] and skips the path lookup; the default reads the path.
     */
    fun list(directory: VaultEntry): List<VaultEntry> = list(directory.path)

    /**
     * The first [maxBytes] of a file, or null when it is not there. For callers that must not hold a
     * whole file in memory (the statistics page). The default reads everything; both vaults override it.
     */
    fun readHead(path: String, maxBytes: Int): VaultHead? = read(path)?.let { all ->
        if (all.size <= maxBytes) VaultHead(all, complete = true) else VaultHead(all.copyOf(maxBytes), complete = false)
    }

    /** [readHead] for an entry that [list] returned: opens it by [VaultEntry.handle] when there is one. */
    fun readHead(entry: VaultEntry, maxBytes: Int): VaultHead? = readHead(entry.path, maxBytes)

    /**
     * Random access to a file for archive reads (a `.fanote` is read by its directory and entry offsets, never
     * whole), or null when the file is missing or this vault cannot seek; callers then fall back to [read].
     */
    fun openSource(path: String): ch.fasrv.fanotes.fanote.FanoteSource? = null

    /** [openSource] for an entry that [list] returned: opens it by [VaultEntry.handle] when there is one. */
    fun openSource(entry: VaultEntry): ch.fasrv.fanotes.fanote.FanoteSource? = openSource(entry.path)

    /** A stream of a file's bytes, or null when it is missing. The default holds the file in memory. */
    fun openInput(path: String): java.io.InputStream? = read(path)?.inputStream()

    /**
     * Writes [size] bytes from [open] and makes sure the file then holds exactly the bytes whose SHA-256 is
     * [sha256], throwing (and keeping the previous file where the vault can) otherwise. A directory vault checks the
     * temp file before it replaces the target; the default reads the written file back.
     */
    fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) {
        open().use { writeStream(path, it, size) }
        val back = openInput(path) ?: throw java.io.IOException("$path is missing after it was written")
        val actual = back.use { streamSha256(it) }
        if (actual.first != sha256 || actual.second != size) throw java.io.IOException("$path did not read back intact")
    }

    /**
     * [writeVerified] for a path that must be free: false, and nothing written, when there is a file. A directory vault
     * finds out in the same step that puts the file there; the default asks right before.
     */
    fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
        if (exists(path)) return false
        writeVerified(path, open, size, sha256)
        return true
    }

    /**
     * [writeVerified] for a sync download, whose complete bytes stay in the app's download cache until this returns
     * (so a failed write is simply tried again from there). A vault that cannot stream its notes' writes (SAF, which
     * journals the bytes in memory) streams these through a staging document instead ([writeStaged]).
     */
    fun writeDownloaded(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) = writeVerified(path, open, size, sha256)
}

/** SHA-256 (hex) and length of a stream, read in 64 KiB steps. */
fun streamSha256(input: java.io.InputStream): Pair<String, Long> {
    val digest = java.security.MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    var total = 0L
    while (true) {
        val n = input.read(buffer)
        if (n < 0) break
        digest.update(buffer, 0, n)
        total += n
    }
    return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) } to total
}

/**
 * One file or directory of a listing. [handle] is the provider's own id (a SAF document id) so a
 * later read or listing of this entry does not have to look the path up again; it is null for a plain
 * directory and only valid for the listing that produced it.
 */
data class VaultEntry(val path: String, val directory: Boolean, val size: Long, val mtimeMs: Long, val handle: String? = null)

/**
 * STORY: a writing-mode project folder (`Name.story/`), shown and opened as one document.
 * IMAGE, AUDIO, VIDEO and FILE are plain files; they only appear in a tree built with `includeFiles`.
 */
enum class NoteKind {
    MARKDOWN, PDF, FOLDER, STORY, IMAGE, AUDIO, VIDEO,

    /** Any other plain file a user put in the vault (a Word file, an archive, ...). Opened in another app. */
    FILE;

    /** A note has text and handwriting ([NoteStore.readNote] works on it). A story, a media file and a folder are not notes. */
    val isNote: Boolean get() = this == MARKDOWN || this == PDF
}

data class VaultNode(
    val name: String,
    val path: String,
    val kind: NoteKind,
    val modifiedAt: Long,
    val children: List<VaultNode> = emptyList(),
)

data class NoteCensus(val notes: Int, val folders: Int, val perFolder: Map<String, Int>)

fun folderExists(tree: List<VaultNode>, folder: String): Boolean {
    if (folder.isBlank()) return true
    fun find(nodes: List<VaultNode>): Boolean {
        for (node in nodes) {
            if (node.kind != NoteKind.FOLDER) continue
            if (node.path == folder) return true
            if (find(node.children)) return true
        }
        return false
    }
    return find(tree)
}

/** Notes and folders directly inside [folder]. An empty folder is the vault root. */
fun folderChildren(tree: List<VaultNode>, folder: String): List<VaultNode> {
    if (folder.isBlank()) return tree
    fun find(nodes: List<VaultNode>): List<VaultNode>? {
        for (node in nodes) {
            if (node.kind != NoteKind.FOLDER) continue
            if (node.path == folder) return node.children
            val nested = find(node.children)
            if (nested != null) return nested
        }
        return null
    }
    return find(tree).orEmpty()
}

/** Every user note and folder. [skip] hides desk files such as Hausaufgaben.md. */
fun censusNotes(nodes: List<VaultNode>, skip: Set<String> = emptySet()): NoteCensus {
    var notes = 0
    var folders = 0
    val perFolder = linkedMapOf<String, Int>()
    fun walk(list: List<VaultNode>, folder: String) {
        var here = 0
        for (node in list) {
            when (node.kind) {
                NoteKind.FOLDER -> {
                    folders += 1
                    walk(node.children, node.path)
                }
                NoteKind.MARKDOWN, NoteKind.PDF, NoteKind.STORY -> if (node.path !in skip) {
                    notes += 1
                    here += 1
                }
                // Plain media files are listed on request only and are not notes.
                NoteKind.IMAGE, NoteKind.AUDIO, NoteKind.VIDEO, NoteKind.FILE -> Unit
            }
        }
        perFolder[folder.ifBlank { "/" }] = here
    }
    walk(nodes, "")
    return NoteCensus(notes, folders, perFolder)
}

data class OpenNote(
    val path: String,
    val kind: NoteKind,
    val title: String,
    val markdown: String,
    val document: InkDocument,
    val payload: JsonValue.Obj,
    val worksheets: List<String>,
    val inkId: String,
    /**
     * The body references handwriting (an ink marker) but its `.famd` is not on this device yet, e.g.
     * still syncing. Shown as such, never as an empty note, and never saved: a save would write an
     * empty sidecar that could replace the real handwriting on the other devices.
     */
    val inkPending: Boolean = false,
    /**
     * The handwriting file is too large to open on a phone (over [MAX_SYNC_DOCUMENT_BYTES], too many nodes, or the heap ran
     * out). The note comes back with an empty document and payload and is never saved: a save would replace the real handwriting.
     */
    val inkTooLarge: Boolean = false,
    /**
     * What the note's files held when this note was read or last saved. [NoteStore.save] with `guardDisk` compares it
     * with the disk and never writes over a version it has not seen. Null: not tracked (no check).
     */
    val diskStamp: NoteDiskStamp? = null,
    /** [document] was found in the note's drawing record, its own file has no page ([InkCopies]). The next save writes it there. */
    val inkFromCopy: Boolean = false,
    /** Of a `.fanote`: when the note was made. It tells this note from another one that gets its name later ([FanoteWorkspace.saving]). */
    val created: String? = null,
    /** Of a loose PDF note: which PDF it had when it was read. The handwriting is never written beside another one ([OpenedPdf]). */
    val pdf: OpenedPdf? = null,
    /** [payload] as it was read or last saved: an editor puts its boxes, links and pictures into [payload] before the save. */
    val storedPayload: JsonValue.Obj? = null,
    /** A PDF without the handwriting of its name, because that is not certainly its own. Nothing is written for it. */
    val inkHeld: PdfInkHeld? = null,
)

/** SHA-256 (hex) of a note's `.famd` sidecar and of its Markdown file; null when that file was missing. */
data class NoteDiskStamp(val famd: String?, val markdown: String?)

/**
 * The note's files changed on disk since it was read (another device, the desktop, a sync), so the edit was not
 * written over them: it was saved as the conflict copy [conflictPath] beside the note, which stays as it was on disk.
 */
class NoteChangedOnDiskException(val conflictPath: String) : IllegalStateException(
    "This note was changed elsewhere meanwhile. Your version was saved as “${conflictPath.substringAfterLast('/')}”.",
)

private const val MAX_TRASHED_ASSET_BYTES = 512L * 1024 * 1024

/** Largest `.fanotes/assets/<id>.json` the desktop reads (`MAX_DRAWING_JSON_BYTES` in electron/main.cjs). */
const val MAX_INK_ASSET_BYTES = 24 * 1024 * 1024

/** Bytes an unpacked point takes in an ink asset at least (`{"x":…,"y":…,"t":…,…}`), for a check before stringify. */
private const val MIN_ASSET_BYTES_PER_POINT = 80

private fun sha256OrNull(bytes: ByteArray?): String? = bytes?.let { ch.fasrv.fanotes.sync.sha256Hex(it) }

/** The message [NoteStore.save] throws for a note whose handwriting has not arrived yet. */
const val INK_PENDING_MESSAGE = "This note's handwriting has not reached this device yet. It was left unchanged."

/** The message [NoteStore.save] throws for a note whose handwriting is too large to open here. */
const val INK_TOO_LARGE_MESSAGE = "This note's handwriting is too large to open on this device. It was left unchanged."
/** A PDF and a note share the name, and one of the files cannot be read: whose handwriting it is is not known. */
const val FAMD_UNREADABLE_MESSAGE = "Die Dateien dieser Notiz lassen sich gerade nicht lesen. Nichts wurde geändert."
const val FAMD_COPY_MESSAGE = "Von der Handschrift konnte keine Kopie angelegt werden. Nichts wurde geändert."
/** A damaged `.famd` is not shared: a link would replace the last good state with it. */
const val FAMD_DAMAGED_SHARE_MESSAGE = "Die Handschrift dieser Notiz ist beschädigt. Darum wird nichts geteilt."
/** The note claims a `.famd` that says it was made on the PDF (11.3, step 3): a link could show the one's handwriting with the other. */
const val FAMD_CONTRADICTS_SHARE_MESSAGE = "Es ist nicht sicher, ob die Handschrift zu dieser Notiz oder zum PDF mit demselben Namen gehört. Darum wird nichts geteilt."

/** Handwriting this version cannot read whole is never sent: a link would lose or misplace it. */
const val FAMD_NEWER_SHARE_MESSAGE = "Die Handschrift dieser Notiz kommt von einer neueren Version der App. Darum wird nichts geteilt."

/** Most text a note body may have before only its start is shown (the same cap as a sync document). */
private const val NOTE_TEXT_HEAD_BYTES = 1024 * 1024

/**
 * Peak heap a decode of a v1 (JSON) or unknown-format handwriting file needs per file byte, rounded up (measured in
 * NoteReadMemoryTest: 3.1x for a 21 MB v1 file, 4.6x for a 7 MB one, up to 9x while the rest of the test suite
 * allocates beside it; the points go straight into arrays, no JSON tree of the ink). It was 40 while the ink was decoded
 * into a JSON tree (measured 17-31x).
 */
const val NOTE_DECODE_EXPANSION = 12

/**
 * The same for a compact v2 file (measured 2.5x for 8 and 31 MB files, 2.7x for a 2 MB one: the file's bytes plus
 * the point arrays, about 0.7x of the file). A phone with 512 MB free opens the largest v2 note any client writes.
 */
const val NOTE_DECODE_EXPANSION_V2 = 5

/** How much of a file's start is read to tell v2 from the older format (the Markdown text precedes the header). */
private const val FORMAT_SNIFF_BYTES = 64 * 1024

/**
 * The file size [limit] (a v1 budget, see [noteReadLimitFor]) allows for a v2 file: the same heap at the v2 expansion.
 * Saturates so a limit of [Long.MAX_VALUE] stays unlimited.
 */
fun v2ReadLimit(limit: Long): Long =
    if (limit > Long.MAX_VALUE / NOTE_DECODE_EXPANSION) Long.MAX_VALUE else limit * NOTE_DECODE_EXPANSION / NOTE_DECODE_EXPANSION_V2

/** Smallest read limit: a phone with almost no free heap still opens ordinary notes and refuses only big ones. */
private const val MIN_NOTE_READ_BYTES = 1024L * 1024

/**
 * Largest handwriting file that may be decoded when [availableHeap] bytes are free: a decode peaks at
 * [NOTE_DECODE_EXPANSION] times the file, and it may use at most half of the free heap so the UI keeps its room. This
 * is the budget for the JSON format; [NoteStore.readNote] lifts it to [v2ReadLimit] for a v2 file.
 */
fun noteReadLimitFor(availableHeap: Long): Long = maxOf(MIN_NOTE_READ_BYTES, availableHeap.coerceAtLeast(0) / (NOTE_DECODE_EXPANSION * 2))

/** [noteReadLimitFor] for the heap that is free right now. A note above it is shown as too large, never decoded. */
fun defaultNoteReadLimit(): Long {
    val runtime = Runtime.getRuntime()
    return noteReadLimitFor(runtime.maxMemory() - (runtime.totalMemory() - runtime.freeMemory()))
}

internal const val PDF_SIDE_ROOT = ".fanotes/pdf-side"

const val NOT_A_PDF_MESSAGE = "Die Datei ist kein gültiges PDF."

/** A PDF starts with `%PDF` within its first kilobyte (readers accept a short junk header). */
fun looksLikePdf(bytes: ByteArray): Boolean {
    val limit = minOf(bytes.size, 1024) - 4
    for (index in 0..limit) {
        if (bytes[index] == 0x25.toByte() && bytes[index + 1] == 0x50.toByte() && bytes[index + 2] == 0x44.toByte() && bytes[index + 3] == 0x46.toByte()) return true
    }
    return false
}

class NoteStore(
    private val io: VaultIo,
    private val onSaved: (String) -> Unit = {},
    private val noteReadLimit: () -> Long = ::defaultNoteReadLimit,
    /** Names this device in a conflict copy (`<note> (Konflikt <device> <time>).md`), as the sync does. */
    private val deviceName: () -> String = { "Android" },
    /**
     * Working copies of `.fanote` notes (FANOTE_FORMAT.md 7.2). Null: `.fanote` notes are listed but cannot be
     * opened. Whether they can be edited is the workspace's flag.
     */
    val fanote: FanoteWorkspace? = null,
    /**
     * Non-null (the generator to name in the manifest) when a note created or taken in now must be a `.fanote` archive:
     * the flag is on and the account is converted (or the vault is local). Null: the note is created as a legacy file.
     * A legacy file created while the account uses `.fanote` is a leftover every device converts again.
     */
    private val newArchiveGenerator: () -> ch.fasrv.fanotes.fanote.FanoteGenerator? = { null },
    /** Insertions of a note that are not on the disk yet: the save that carries one is completed after a kill. */
    private val pendingInserts: PendingInserts? = null,
    /** Told around what this device does with the user's own files (see [NoteChanges]). */
    private val changes: NoteChanges = object : NoteChanges {},
    /** Runs the work a renamed or moved folder leaves behind ([HistoryMoves.finish]); at once, or later in the background. */
    private val afterMove: (work: () -> Unit) -> Unit = { it() },
    /** The vault around the working copy this store edits: its drawing records belong to the note as well ([InkCopies]). */
    vaultAround: VaultIo? = null,
    /** Vault paths that are on their way here (a download that waits): whose `.famd` a shared name has is not known then. */
    private val awaited: () -> Collection<String> = { emptyList() },
) {
    /** Not the store of a working copy: what an archive holds is its note's, no PDF shares the name there. */
    private val inVault = vaultAround == null
    private val inkCopies = InkCopies(io, vaultAround)

    /** [includeFiles] also lists images, audio and video as [NoteKind.IMAGE], [NoteKind.AUDIO] and [NoteKind.VIDEO]. */
    fun tree(includeFiles: Boolean = false): List<VaultNode> = buildTree("", includeFiles)

    /** The read limit in force right now, in bytes (see [noteReadLimitFor]). */
    fun readLimit(): Long = noteReadLimit()

    /** Size of the handwriting file a note decodes (its `.famd` sidecar, or the file itself for a plain note), or -1 when there is none. */
    fun inkFileBytes(path: String): Long {
        val normalized = normalize(path)
        if (isFanotePath(normalized)) return fanoteEntrySize(io, normalized, ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD)
        return io.size(if (extensionOf(normalized) == FAMD_EXTENSION) normalized else companionPath(normalized, FAMD_EXTENSION))
    }

    /** True when the head of [path] shows a v2 payload (the compact format). Reads only the first 64 KiB. */
    private fun isV2Stored(path: String): Boolean {
        val head = try { io.readHead(path, FORMAT_SNIFF_BYTES) } catch (_: OutOfMemoryError) { null } ?: return false
        // The header follows the Markdown text, so a long text pushes it out of the head; then the v1 budget applies.
        return isActiveV2(head.bytes.decodeToString())
    }

    /** The largest size [path] may have under [limit]: [limit] for the JSON format, [v2ReadLimit] for a v2 file. */
    private fun allowedBytes(path: String, size: Long, limit: Long): Long {
        if (size <= limit) return limit
        val relaxed = v2ReadLimit(limit)
        return if (size <= relaxed && isV2Stored(path)) relaxed else limit
    }

    /**
     * [limit] is the largest handwriting file this call decodes. A list preview passes a small one, so a big note
     * comes back with [OpenNote.inkTooLarge] (and only the head of its text) instead of being parsed.
     */
    /**
     * A note read to look at, not to edit (previews, tags, backlinks, search): a `.fanote` that is not open is read
     * from its entries without a working copy ([readFanoteNoteSnapshot]), so listing a vault never unpacks every note.
     * Never save a note read this way; use [readNote] for the editor.
     */
    fun peekNote(path: String, limit: Long = noteReadLimit()): OpenNote {
        val normalized = normalize(path)
        val workspace = fanote
        if (workspace == null || !isFanotePath(normalized) || workspace.sessionIfOpen(normalized) != null) return readNote(normalized, limit, exact = false, look = true)
        // A note the snapshot cannot read (an entry past the limit holds the main text) opens the normal way.
        return readFanoteNoteSnapshot(io, normalized, limit) ?: readNote(normalized, limit)
    }

    /**
     * The text of a `.fanote` alone, for scans over the whole vault (flashcards): the ink is not parsed. An open note
     * is read from its working copy, which is newer than its archive.
     */
    fun peekFanoteText(path: String, limit: Long): String? {
        val normalized = normalize(path)
        return if (fanote?.sessionIfOpen(normalized) != null) readNote(normalized).markdown else fanoteNoteText(io, normalized, limit)
    }

    fun readNote(path: String, limit: Long = noteReadLimit()): OpenNote = readNote(path, limit, exact = false)

    /**
     * [peekNote] for an upload: the file [path] itself and no other ([readNote] follows a file that is gone to an
     * archive), and only with all it holds. Throws when it is gone, cannot be read or was not read completely (text cut
     * at the read limit, handwriting too large, not here yet or damaged): an upload never sends less than the note.
     * [sidecar] is the `.famd` a loose note is read with; null: none is looked at, the one beside it is another note's ([shareFilesOf]).
     */
    fun peekExactNote(path: String, sidecar: String? = companionPath(normalize(path), FAMD_EXTENSION)): OpenNote {
        val normalized = normalize(path)
        if (!io.exists(normalized)) throw java.io.IOException("$normalized is gone")
        val limit = noteReadLimit()
        val snapshot = if (isFanotePath(normalized) && (fanote == null || fanote.sessionIfOpen(normalized) == null)) {
            readFanoteNoteSnapshot(io, normalized, limit, exact = true)
        } else null
        val note = snapshot ?: readNote(normalized, limit, exact = true, sidecar = sidecar)
        if (note.inkTooLarge || note.inkPending) throw java.io.IOException("$normalized was not read completely")
        return note
    }

    /**
     * [peekExactNote] of an archive for an upload, with what says which note it is: text, identity and proof come from
     * one open of the file (or from the one working copy of an open note), so that a swap in between cannot mix them.
     */
    fun peekSharedArchive(path: String, wantProof: Boolean): SharedArchiveNote {
        val normalized = normalize(path)
        if (!io.exists(normalized)) throw java.io.IOException("$normalized is gone")
        val limit = noteReadLimit()
        val workspace = fanote
        val read = (if (workspace == null || workspace.sessionIfOpen(normalized) == null) sharedSnapshot(io, normalized, limit, wantProof) else null)
            ?: (workspace ?: throw java.io.IOException("$normalized was not read completely")).editing(normalized) { session ->
                val opened = session.store.readNote(session.mainTreePath, limit, exact = true)
                SharedArchiveNote(
                    opened.copy(path = normalized, kind = if (session.kind == ch.fasrv.fanotes.fanote.FanoteKind.PDF) NoteKind.PDF else NoteKind.MARKDOWN),
                    session.meta.created.takeIf(String::isNotEmpty),
                    if (wantProof && !session.readOnly) contentProofOf(session) else null,
                    folderIdentity(session.meta.created, session.meta.unknownKeys),
                )
            }
        if (read.note.inkTooLarge || read.note.inkPending) throw java.io.IOException("$normalized was not read completely")
        return read
    }

    internal fun readNote(path: String, limit: Long, exact: Boolean, copies: Boolean = true, sidecar: String? = companionPath(normalize(path), FAMD_EXTENSION), look: Boolean = false): OpenNote {
        val normalized = normalize(path)
        if (isFanotePath(normalized)) return readFanoteNote(normalized, limit, exact)
        // A path from before the conversion (a link, a reminder, a tab kept open) opens its archive, so an edit never
        // brings back a legacy file beside it.
        if (!exact && fanote != null) convertedPathOf(io, normalized)?.let { return readFanoteNote(it, limit, exact) }
        val extension = extensionOf(normalized)
        // Media and story folders are no notes: never decode them as text.
        if (fileKindOf(normalized) != null || StoryFiles.isStoryFolder(normalized)) {
            throw IllegalArgumentException("Dieser Eintrag ist keine Notiz.")
        }
        // A PDF shows only what is certainly its own (11.6). An upload has asked already ([shareFilesOf]); a list has nothing to ask
        // about a PDF that has no handwriting beside it.
        if (extension == ".pdf" && inVault && !exact && sidecar != null && (!look || io.exists(sidecar))) {
            pdfInkHeld(io, normalized, awaited())?.let { held ->
                return readNote(normalized, limit, exact, copies, sidecar = null).copy(inkHeld = held, inkPending = held == PdfInkHeld.ARRIVING)
            }
        }
        val famdPath = if (extension == FAMD_EXTENSION) normalized else sidecar ?: companionPath(normalized, FAMD_EXTENSION)
        val markdownPath = when (extension) {
            ".pdf" -> null
            FAMD_EXTENSION -> companionPath(normalized, ".md").takeIf { io.exists(it) }
            else -> normalized
        }
        var tooLarge = false
        val title = titleOf(normalized)
        // Before the handwriting: a PDF that comes between the two is then seen as another one.
        val pdf = if (extension == ".pdf") OpenedPdf.at(io, normalized) else null
        // A sidecar over the read limit is never decoded: the phone could not hold the file and the parsed document.
        val famdSize = if (sidecar != null) io.size(famdPath) else -1L
        var famdBytes = if (sidecar == null) null else if (famdSize > allowedBytes(famdPath, famdSize, limit)) {
            tooLarge = true
            null
        } else try {
            io.read(famdPath)
        } catch (_: OutOfMemoryError) {
            tooLarge = true
            null
        }
        val famdFound = famdBytes != null
        val famdSha = sha256OrNull(famdBytes)
        var famd: EditableFamd? = null
        if (famdBytes != null) {
            try {
                famd = readStoredFamd(famdBytes, title, famdSha)
                // Of a format after v2: shown as an empty page, it would be written over.
                if (famd.payload == null && ch.fasrv.fanotes.famd.newerPayloadIndex(famdBytes.decodeToString()) >= 0) throw IllegalStateException(NOTE_UNREAD_MESSAGE)
            } catch (_: JsonLimitException) {
                tooLarge = true
            } catch (_: OutOfMemoryError) {
                tooLarge = true
            }
            famdBytes = null // The file is in the model now; it is not held twice.
        }
        // A Markdown file that embeds a payload counts like a sidecar; for a huge one only its start is read.
        val mdSize = if (markdownPath != null) io.size(markdownPath) else -1L
        val mdTooBig = markdownPath != null && mdSize > allowedBytes(markdownPath, mdSize, limit)
        if (mdTooBig) tooLarge = true
        val mdBytes = when {
            markdownPath == null -> null
            mdTooBig -> io.readHead(markdownPath, NOTE_TEXT_HEAD_BYTES)?.bytes
            else -> try { io.read(markdownPath) } catch (_: OutOfMemoryError) { tooLarge = true; null }
        }
        // The text, or the handwriting beside it, is there but was not handed over (an offline cloud folder).
        if (exact && ((markdownPath != null && mdBytes == null) || (sidecar != null && !tooLarge && !famdFound && io.exists(famdPath)))) {
            throw java.io.IOException("$normalized could not be read")
        }
        // Ink that lives only inside the markdown, with no sidecar yet, is still the note.
        var embedded: EditableFamd? = null
        if (!tooLarge && !famdFound && mdBytes != null && famdHeaderStored(mdBytes)) {
            try {
                embedded = readStoredFamd(mdBytes, title, null)
            } catch (_: JsonLimitException) {
                tooLarge = true
            } catch (_: OutOfMemoryError) {
                tooLarge = true
            }
        }
        val markdown = when {
            mdBytes != null -> toLf(plainMarkdownBody(mdBytes.decodeToString()))
            famd != null -> toLf(famd.markdown)
            else -> ""
        }
        // The payload holds the ink as a shell; the strokes are in the document only (never twice in memory).
        val stored = if (famd?.payload != null) famd else if (embedded?.payload != null) embedded else null
        val payload = if (tooLarge) emptyFamdPayload(isoNow()) else stored?.payload ?: emptyFamdPayload(isoNow())
        val own = if (tooLarge || stored == null) newInkDocument(title, "dots", isoNow()) else stored.document
        val marker = noteInkId(markdown)
        val inkId = marker ?: UUID.randomUUID().toString()
        // An upload ([exact]) gets the note's own file or nothing: a record beside a missing or damaged one may be older.
        val copy = if (!copies || sidecar == null || exact && stored == null || tooLarge || marker == null || documentHasMarks(own) || emptiedOnPurpose(own)) InkCopy.None else inkCopies.pageFor(marker, title, limit)
        val document = (copy as? InkCopy.Page)?.document ?: own
        // The text names handwriting, and what lies beside it holds none: damaged, or not here yet.
        if (exact && sidecar != null && !tooLarge && extension != ".pdf" && stored == null && marker != null && copy !is InkCopy.Page) {
            throw java.io.IOException("The handwriting of $normalized could not be read")
        }
        // What lies beside it holds no page, whatever the text says: a PDF has no ink line, and a text may have lost its own. Damaged,
        // cut off, empty, or of a newer version. A whole file without strokes has a payload.
        if (exact && sidecar != null && !tooLarge && extension != FAMD_EXTENSION && famdFound && famd?.payload == null) {
            throw java.io.IOException("The handwriting beside $normalized could not be read")
        }
        // A marker is only written together with its sidecar, so a marker without one means it has not arrived.
        val inkPending = copy === InkCopy.Unreadable ||
            sidecar != null && !tooLarge && extension != ".pdf" && extension != FAMD_EXTENSION && !famdFound && embedded == null && marker != null && copy !is InkCopy.Page
        val markdownNote = extension != ".pdf" && extension != FAMD_EXTENSION
        val stamp = if (tooLarge) null else NoteDiskStamp(
            famd = famdSha,
            markdown = if (markdownNote) sha256OrNull(mdBytes) else null,
        )
        return OpenNote(
            path = normalized,
            kind = if (extension == ".pdf") NoteKind.PDF else NoteKind.MARKDOWN,
            title = title,
            markdown = markdown,
            document = document,
            payload = payload,
            worksheets = worksheetIdsFromMarkdown(markdown),
            inkId = inkId,
            inkPending = inkPending,
            inkTooLarge = tooLarge || copy === InkCopy.TooLarge,
            diskStamp = stamp,
            inkFromCopy = copy is InkCopy.Page,
            pdf = pdf,
            storedPayload = payload,
        )
    }

    /**
     * [textFieldBase] is the list of text boxes as this device last read or saved them. When given and the file on
     * disk holds other boxes (another device or the desktop wrote it meanwhile), the boxes are merged box by box
     * instead of overwritten, the way the desktop merges its windows.
     *
     * With [guardDisk], a note whose files changed on disk since [note] was read is never written over: the edit goes
     * to a conflict copy and [NoteChangedOnDiskException] says where. Only a change of the text boxes (or page
     * statistics) alone is merged as above.
     *
     * Every file is computed and checked before the first one is replaced, so a refusal ([FamdTooLargeException], a
     * payload that would not read back) leaves the disk as it was; each file is replaced atomically on its own.
     *
     * [payloadPatch] changes the payload this save writes (text boxes, the `pdfFrame` marker) while [note]'s payload
     * stays what was read: the disk check compares the file with that, never with this device's own changes.
     */
    fun save(
        note: OpenNote,
        document: InkDocument,
        markdown: String,
        now: String = isoNow(),
        textFieldBase: List<ch.fasrv.fanotes.desk.NoteTextField>? = null,
        guardDisk: Boolean = false,
        payloadPatch: ((JsonValue.Obj) -> Unit)? = null,
    ): OpenNote {
        val inserts = pendingInserts
        val expected = inserts?.expected(note.path) ?: return saveFiles(note, document, markdown, now, textFieldBase, guardDisk, payloadPatch, before = null)
        return try {
            // A try that failed between its files (a full disk) has changed them itself: that is no edit from elsewhere.
            val own = { file: String, sha: String? -> inserts.wrote(note.path, file, sha) }
            saveFiles(note, document, markdown, now, textFieldBase, guardDisk, payloadPatch, own) { root, files -> inserts.saving(note.path, root, files) }
                .also { inserts.settled(note.path, expected) }
        } catch (changed: NoteChangedOnDiskException) {
            // The insertion is in the conflict copy, with its pictures.
            inserts.settled(note.path, expected)
            throw changed
        }
    }

    /** [before] hears of the files right before the first one is replaced, with the working copy they are in. */
    private fun saveFiles(
        opened: OpenNote,
        document: InkDocument,
        text: String,
        now: String,
        textFieldBase: List<ch.fasrv.fanotes.desk.NoteTextField>?,
        guardDisk: Boolean,
        payloadPatch: ((JsonValue.Obj) -> Unit)?,
        own: (String, String?) -> Boolean = { _, _ -> false },
        /** False inside a working copy: its folder says nothing about the names beside the note. */
        inVault: Boolean = true,
        before: ((java.io.File?, List<NoteFileChange>) -> Unit)?,
    ): OpenNote {
        fun write() = writeFiles(opened, document, text, now, textFieldBase, guardDisk, payloadPatch, own, inVault, before)
        // Whose handwriting it is, and the write, are one step also for the sync. So are the look at a text note, its version in the
        // history and the write: the sync keeps and replaces it under the same lock.
        return if (inVault && !isFanotePath(opened.path)) NameLocks.holding(opened.path, ::write) else write()
    }

    private fun writeFiles(
        opened: OpenNote,
        document: InkDocument,
        text: String,
        now: String,
        textFieldBase: List<ch.fasrv.fanotes.desk.NoteTextField>?,
        guardDisk: Boolean,
        payloadPatch: ((JsonValue.Obj) -> Unit)?,
        own: (String, String?) -> Boolean,
        inVault: Boolean,
        before: ((java.io.File?, List<NoteFileChange>) -> Unit)?,
    ): OpenNote {
        if (isFanotePath(opened.path)) return saveFanoteNote(opened, document, text, now, textFieldBase, guardDisk, payloadPatch, own, before)
        // The editor's text may still have the line it was opened with: there is one line, and it names this note's record.
        val inkId = if (opened.inkFromCopy) inkCopies.ownId(opened.path, opened.inkId) else opened.inkId
        val note = if (inkId == opened.inkId) opened else opened.copy(inkId = inkId)
        val markdown = noteInkId(text)?.takeIf { it != inkId }?.let { withFreshInkId(text, inkId) } ?: text
        if (note.inkTooLarge) throw IllegalStateException(INK_TOO_LARGE_MESSAGE)
        note.inkHeld?.let { throw IllegalStateException(it.sentence) }
        val famdPath = if (note.path.endsWith(FAMD_EXTENSION)) note.path else companionPath(note.path, FAMD_EXTENSION)
        if (note.inkPending && (!io.exists(famdPath) || note.diskStamp?.famd != null)) throw IllegalStateException(INK_PENDING_MESSAGE)
        val markdownNote = note.kind == NoteKind.MARKDOWN && !note.path.endsWith(FAMD_EXTENSION)
        // A plain Markdown note that never had ink stays a plain file: no marker, no sidecar, no asset.
        val plain = markdownNote &&
            noteInkId(markdown) == null &&
            !io.exists(famdPath) &&
            payloadIsStatsOnly(
                payloadPatch?.let { patch -> (note.payload.deepCopy() as JsonValue.Obj).also(patch) } ?: note.payload,
                markdown, document.strokes.isNotEmpty(), document.paperStyle,
            )
        if (plain) return savePlainMarkdown(note, document, markdown, now, guardDisk, before)
        val famdOnDisk = io.read(famdPath)
        // What the `.famd` of a shared name holds may be the PDF's (11.3). A text is typed into the text file alone then.
        val mdOnDisk = if (markdownNote) io.read(note.path) else null
        val another = if (inVault && markdownNote) anothersFamd(note, mdOnDisk, famdOnDisk) else null
        if (another != null && onlyTextEdited(opened, document, payloadPatch)) return saveTextAlone(opened, document, text, now, guardDisk, before)
        val withMarker = attachNoteInk(markdown, note.inkId)
        // Reading takes one final newline off. An empty last line above a worksheet counts in its place: it is kept.
        val fileBody = if (markdown.endsWith("\n") && withMarker == markdown && worksheetIdsFromMarkdown(markdown).isNotEmpty() && !markdown.contains("fanotes-famd")) markdown
            else markdownFileBody(withMarker)
        // The ink as written: the document's strokes, the note's title and this save's time.
        val page = (if (inVault) withPdfRecordAllowed(note, document) else document).copy(title = note.title, updatedAt = now)
        // Emptied by the person, not only empty: the note was read with strokes, or it already said so.
        val ink = withoutEmptiedSign(if (documentHasMarks(note.document) || emptiedOnPurpose(note.document)) withEmptiedSign(page) else page)
        // A copy is a PDF note on its own: no text note has its name, so it says by which column its strokes were drawn.
        val key = ch.fasrv.fanotes.ink.PDF_INK_LAYOUT_KEY
        val ofItsOwn = document.extras.fields[key]?.takeIf { note.kind == NoteKind.PDF && key !in ink.extras.fields }
            ?.let { record -> ink.copy(extras = (ink.extras.deepCopy() as JsonValue.Obj).also { it.fields[key] = record }) } ?: ink
        val historyPath = if (note.kind == NoteKind.PDF || note.path.endsWith(FAMD_EXTENSION)) famdPath else note.path
        // Desktop parity: the temp-file replace would bypass a read-only flag, so refuse instead.
        if (io.isReadOnly(famdPath) || (note.kind == NoteKind.MARKDOWN && io.isReadOnly(note.path))) {
            throw java.nio.file.ReadOnlyFileSystemException()
        }
        val famdOnDiskSha = sha256OrNull(famdOnDisk)
        val payload = payloadForSave(note, document, ink, withMarker, now)
        if (payloadPatch != null) {
            payloadPatch(payload)
            // Boxes written unchanged keep their stored JSON (desktop side-page boxes stay byte for byte).
            ch.fasrv.fanotes.desk.keepStoredTextFieldItems(payload, note.payload.array("textFields"))
        }
        // A text note of the name came since the PDF was opened, or its record went: the `.famd` is not certainly the PDF's any more.
        // What was drawn goes into a copy with the PDF. By the files that are here: a sync that only brings some stops no writing.
        if (inVault && note.kind == NoteKind.PDF && pdfInkHeld(io, note.path) != null) {
            throw NoteChangedOnDiskException(writeConflictCopy(note, withMarker, payload, ofItsOwn, now))
        }
        // The sidecar of an own failed try holds this device's boxes already: nothing there to merge in.
        var mergeBase = textFieldBase.takeUnless { own(famdPath, famdOnDiskSha) }
        val stamp = note.diskStamp
        if (guardDisk && stamp != null) {
            val famdChanged = famdOnDiskSha != stamp.famd && !own(famdPath, famdOnDiskSha)
            val mdSha = sha256OrNull(mdOnDisk)
            val mdChanged = markdownNote && mdSha != stamp.markdown && !own(note.path, mdSha)
            // The PDF alone can be another note's or gone, too: before the first stroke there is no handwriting that could differ.
            val pdfReplaced = note.pdf?.isAnother(io, note.path, stamp.famd) == true
            if (mdChanged || pdfReplaced || (famdChanged && !onlyTextBoxesChanged(note, famdOnDisk))) {
                throw NoteChangedOnDiskException(writeConflictCopy(note, withMarker, payload, ofItsOwn, now))
            }
            // Only boxes or statistics changed there: merge the boxes against the version this edit started from.
            if (famdChanged && mergeBase == null) mergeBase = ch.fasrv.fanotes.desk.parseNoteTextFields(note.payload.array("textFields"))
        }
        if (mergeBase != null && famdOnDisk != null) mergeTextFieldsFromDisk(payload, famdOnDisk, mergeBase, now)
        // The merge wrote every box again: the unchanged ones get their stored JSON back.
        if (mergeBase != null && famdOnDisk != null) {
            val disk = runCatching { readFamdPayloadWithoutInk(famdOnDisk) }.getOrNull()
            ch.fasrv.fanotes.desk.keepStoredTextFieldItems(payload, disk?.array("textFields"), note.payload.array("textFields"))
        }
        // Everything that can fail is done before the first file is replaced. Strokes whose text is unchanged in the
        // file on disk are copied from it, not encoded again.
        val written = writeFamdFile(withMarker, payload, ink, famdEncodingForSaveBytes(famdOnDisk), famdOnDisk, famdOnDiskSha)
        val famdBytes = written.bytes
        requireIntact(famdPath, famdBytes)
        val mdBytes = if (markdownNote) markdownFileBytes(note, mdOnDisk, fileBody, famdBeside = famdOnDisk != null || io.exists(famdPath)) else null
        val assetPath = inkCopyPath(note.inkId)
        val previous = if (historyPath == famdPath) famdOnDisk else mdOnDisk
        // A page that was only in the record goes into the history before a save that has less of it.
        val found = if (note.inkFromCopy && !sameStrokes(note.document, document)) note.document else null
        val foundBytes = found?.let { writeFamdFile(withMarker, payload, it, "v2").bytes }
        val historyCompanion = if (historyPath == famdPath) null else foundBytes ?: famdOnDisk
        if (previous != null || (historyCompanion != null && !blankBytes(historyCompanion))) {
            runCatching { recordNoteHistoryBytes(io, historyPath, foundBytes.takeIf { historyPath == famdPath } ?: previous ?: ByteArray(0), companion = historyCompanion) }
        }
        val assetBytes = inkAssetBytes(ink)?.takeIf {
            inkCopies.mayReplace(note.inkId, ink, note.document, noteReadLimit()) { old ->
                val page = writeFamdFile(withMarker, payload, old, "v2").bytes
                if (historyPath == famdPath) recordNoteHistoryBytes(io, historyPath, page, must = true)
                else recordNoteHistoryBytes(io, historyPath, mdOnDisk ?: ByteArray(0), companion = page, must = true)
            }
        }
        // Drawn into it all the same: what it held stays as a copy beside it.
        if (another != null && (another.worthACopy || another.answer.unreadable)) {
            // The note's own claim says that it drew here before, so what the PDF had was kept then.
            if (another.claim == null || nameKey(another.claim) != nameKey(note.path) || !hasKeptFamdCopy(io, famdPath)) onSaved(keepFamdCopy(io, famdPath))
        }
        if (before != null) {
            before(null, listOfNotNull(
                NoteFileChange(famdPath, famdOnDisk, famdBytes),
                mdBytes?.let { NoteFileChange(note.path, mdOnDisk, it) },
                assetBytes?.let { NoteFileChange(assetPath, io.read(assetPath), it, soft = true) },
            ))
        }
        // The sidecar first: it holds the ink. The Markdown file then, and the asset (a copy for the desktop) last.
        io.write(famdPath, famdBytes)
        val famdSha = sha256OrNull(famdBytes)!!
        written.adoptOrigins(famdSha)
        if (mdBytes != null) io.write(note.path, mdBytes)
        // The asset only mirrors the sidecar; the desktop reads it only for a sidecar whose page is empty, and an empty
        // page always fits. A missing or failed asset write therefore never fails a save that has already landed.
        if (assetBytes != null) runCatching { io.write(assetPath, assetBytes) }.onSuccess { inkCopies.wrote(assetPath, assetBytes) }
        onSaved(famdPath)
        return note.copy(
            markdown = withMarker,
            document = document.copy(updatedAt = now, extras = ink.extras),
            payload = payload,
            storedPayload = payload,
            worksheets = worksheetIdsFromMarkdown(withMarker),
            inkFromCopy = false,
            diskStamp = NoteDiskStamp(famdSha, if (markdownNote) sha256OrNull(mdBytes) else null),
        )
    }

    /**
     * [document] as a save of [note] writes it. A layout record the PDF note did not have (`ink.pdfLayout`) says the
     * `.famd` is the PDF's (FANOTE_FORMAT.md 11.3, step 9), so none is written while a text note has its name, or where
     * the folder cannot be listed. Looked at by the save itself. No stroke moves: without the record the column comes
     * from the sheet's height. A record the note was read with stays.
     */
    private fun withPdfRecordAllowed(note: OpenNote, document: InkDocument): InkDocument {
        val key = ch.fasrv.fanotes.ink.PDF_INK_LAYOUT_KEY
        if (note.kind != NoteKind.PDF || key !in document.extras.fields || key in note.document.extras.fields) return document
        if (!runCatching { textNoteBeside(io, note.path) }.getOrDefault(true)) return document
        return document.copy(extras = (document.extras.deepCopy() as JsonValue.Obj).also { it.fields.remove(key) })
    }

    private fun workspaceFor(): FanoteWorkspace = fanote ?: throw IllegalStateException(FANOTE_READ_ONLY_MESSAGE)

    /**
     * A `.fanote` note: its working copy is read like a legacy note, under the archive's path. A store without a
     * workspace (an app that does not edit archives) reads it from its entries, to show it; it cannot save it.
     */
    private fun readFanoteNote(path: String, limit: Long, exact: Boolean): OpenNote {
        if (fanote == null) {
            readFanoteNoteSnapshot(io, path, limit, exact)?.let { return it }
            if (exact) throw java.io.IOException("$path was not read completely")
            throw IllegalStateException("Notizen im neuen Format (.fanote) können hier nicht geöffnet werden.")
        }
        return workspaceFor().editing(path) { session ->
            val opened = session.store.readNote(session.mainTreePath, limit, exact)
            opened.copy(path = path, kind = if (session.kind == ch.fasrv.fanotes.fanote.FanoteKind.PDF) NoteKind.PDF else NoteKind.MARKDOWN, created = session.meta.created, pdf = null)
        }
    }

    /**
     * Saves into the working copy; the archive is written at the next pack. An edit over a version this editor has
     * not seen (sync replaced the archive of a clean working copy) always becomes a conflict copy beside the note.
     */
    private fun saveFanoteNote(
        note: OpenNote,
        document: InkDocument,
        markdown: String,
        now: String,
        textFieldBase: List<ch.fasrv.fanotes.desk.NoteTextField>?,
        guardDisk: Boolean,
        payloadPatch: ((JsonValue.Obj) -> Unit)?,
        own: (String, String?) -> Boolean,
        before: ((java.io.File?, List<NoteFileChange>) -> Unit)?,
    ): OpenNote {
        val workspace = workspaceFor()
        // Under the note's lock: no pack can replace the working copy while this save writes into it.
        return workspace.saving(note.path, note.created) { session, guarded ->
            if (session.readOnly || !workspace.writable) throw IllegalStateException(FANOTE_READ_ONLY_MESSAGE)
            val inner = note.copy(path = session.mainTreePath, diskStamp = note.diskStamp.takeIf { guarded })
            val allowed = withPdfRecordAllowed(note, document)
            val saved = try {
                session.store.saveFiles(inner, allowed, markdown, now, textFieldBase, guardDisk || note.diskStamp != null, payloadPatch, own, inVault = false, before = before?.let { hear -> { _, files -> hear(session.treeRoot, files) } })
            } catch (changed: NoteChangedOnDiskException) {
                throw NoteChangedOnDiskException(workspace.adoptTreeConflict(session, changed.conflictPath))
            }
            saved.copy(path = note.path)
        }
    }

    /**
     * The payload to write, without the ink's strokes: the ink is a shell of the document's own fields (see
     * [INK_HELD_KEY]); [writeFamdFile] writes the strokes from [ink].
     */
    private fun payloadForSave(note: OpenNote, document: InkDocument, ink: InkDocument, withMarker: String, now: String): JsonValue.Obj {
        val payload = JsonValue.Obj()
        for ((key, value) in note.payload.fields) payload.fields[key] = if (key == "ink") JsonValue.Null else value.deepCopy()
        payload.put("schema", jsonString("fanotes-famd-v1"))
        payload.put("updatedAt", jsonString(now))
        payload.put("ink", inkShell(ink.toJsonShell(JsonValue.Null), documentHasMarks(ink)))
        val sheets = worksheetIdsFromMarkdown(withMarker)
        payload.put("worksheets", JsonValue.Arr(sheets.map { jsonString(it) }.toMutableList()))
        payload.put("paperStyle", jsonString(document.paperStyle))
        val nowMs = runCatching { java.time.Instant.parse(now).toEpochMilli() }.getOrElse { System.currentTimeMillis() }
        val stats = recordPageSaved(
            parsePageStats(note.payload.obj("pageStats"), nowMs),
            stripFamdPayload(withMarker),
            document.strokes,
            document.sourceWidth,
            document.sourceHeight,
            nowMs,
        )
        payload.put("pageStats", mergePageStats(note.payload.obj("pageStats"), stats))
        return payload
    }

    /** Refuses bytes whose payload would not read back (header, length, checksum), before anything is replaced. */
    private fun requireIntact(path: String, bytes: ByteArray) {
        if (famdIntegrity(bytes) != FamdIntegrity.INTACT) {
            throw IllegalStateException("The note could not be prepared for saving ($path). The file was left unchanged.")
        }
    }

    /**
     * True when the sidecar on disk differs from the one [note] was read from only in its text boxes, page statistics
     * and time stamps: the ink, the worksheets and (for a `.famd` note) the text are the same, so merging the boxes
     * loses nothing. Anything else, or anything that cannot be compared, is a conflict.
     */
    private fun onlyTextBoxesChanged(note: OpenNote, famdOnDisk: ByteArray?): Boolean {
        val disk = famdOnDisk ?: return false
        return try {
            val parsed = readFamdForEdit(disk, note.title, null)
            val payload = parsed.payload ?: return false
            if (note.path.endsWith(FAMD_EXTENSION) && toLf(parsed.markdown).trimEnd() != note.markdown.trimEnd()) return false
            comparablePayload(payload) == comparablePayload(note.payload) && sameStrokes(parsed.document, note.document)
        } catch (_: Exception) {
            false
        }
    }

    private fun comparablePayload(payload: JsonValue.Obj): String {
        val copy = JsonValue.Obj(LinkedHashMap(payload.fields))
        for (key in listOf("schema", "updatedAt", "pageStats", "textFields", "textFieldTombstones")) copy.fields.remove(key)
        copy.obj("ink")?.let { ink -> copy.put("ink", JsonValue.Obj(LinkedHashMap(ink.fields)).also { it.fields.remove("updatedAt") }) }
        return copy.stringify()
    }

    /**
     * Writes this device's version of [note] beside it as `<name> (Konflikt <device> <time>)` (the sync's naming),
     * with its own ink id, and returns its path. The note's own files are not touched.
     */
    private fun writeConflictCopy(note: OpenNote, withMarker: String, payload: JsonValue.Obj, ink: InkDocument, now: String): String {
        val at = runCatching { java.time.Instant.parse(now) }.getOrElse { java.time.Instant.now() }
        // An editor whose note is gone saves again and again: its work goes on in the copy it has, unless somebody changed that one.
        val had = note.pdf?.copy?.takeIf { io.exists(it.path) && sha256OrNull(io.read(companionPath(it.path, FAMD_EXTENSION))) == it.famd }
        val copyPath = had?.path ?: freeConflictCopyPath(note.path, at)
        val copyFamd = if (copyPath.endsWith(FAMD_EXTENSION)) copyPath else companionPath(copyPath, FAMD_EXTENSION)
        val inkId = had?.inkId ?: UUID.randomUUID().toString()
        val body = withFreshInkId(withMarker, inkId)
        val famdBytes = writeFamdFile(body, payload, ink, "v2").bytes
        requireIntact(copyFamd, famdBytes)
        if (note.kind == NoteKind.PDF && had == null) {
            // Only the PDF this was drawn on. Without it nothing is written: the caller keeps the work in a recovery copy.
            val pdf = (if (note.pdf != null) note.pdf.find(io, note) else io.read(note.path)) ?: throw IllegalStateException(note.pdf?.whyNotFound(io, note.path) ?: if (io.exists(note.path)) PDF_UNCHECKED else PDF_MISSING)
            io.write(copyPath, pdf)
        }
        try {
            io.write(copyFamd, famdBytes)
            // The page is let go for this copy.
            if (note.kind == NoteKind.PDF && io.read(copyFamd)?.contentEquals(famdBytes) != true) throw java.io.IOException("$copyFamd was not written")
        } catch (error: Throwable) {
            // The next try would make another one: a PDF without the handwriting stays nowhere.
            if (note.kind == NoteKind.PDF && had == null) for (file in listOf(copyFamd, copyPath)) runCatching { io.delete(file) }
            throw error
        }
        note.pdf?.copy = OpenedPdf.Copy(copyPath, inkId, sha256OrNull(famdBytes)!!)
        if (note.kind == NoteKind.MARKDOWN && !copyPath.endsWith(FAMD_EXTENSION)) {
            io.write(copyPath, markdownFileText(null, markdownFileBody(body)).encodeToByteArray())
        }
        onSaved(copyFamd)
        return copyPath
    }

    /** [text] as a conflict copy beside the task list or calendar [path], for an edit that cannot be merged. Returns its path. */
    fun keepListCopy(path: String, text: String): String {
        val copy = freeConflictCopyPath(path, java.time.Instant.now())
        io.write(copy, text.encodeToByteArray())
        onSaved(copy)
        return copy
    }

    private fun freeConflictCopyPath(path: String, at: java.time.Instant): String {
        val first = ch.fasrv.fanotes.sync.conflictCopyPath(path, deviceName(), at)
        val names = namesBeside(first)
        fun free(candidate: String) = !nameTaken(candidate, names)
        if (free(first)) return first
        val leaf = first.substringAfterLast('/')
        val dot = leaf.lastIndexOf('.')
        val extension = if (dot > 0) leaf.substring(dot) else ""
        val stem = first.removeSuffix(extension).removeSuffix(")")
        for (number in 2..999) {
            val candidate = "$stem $number)$extension"
            if (free(candidate)) return candidate
        }
        throw IllegalStateException("No free name for a conflict copy of $path.")
    }

    /**
     * The `.fanotes/assets/<id>.json` mirror of the ink, or null when the desktop would refuse it as too large
     * ([MAX_INK_ASSET_BYTES]); estimated from the point count first, so a huge page is never stringified for it.
     */
    private fun inkAssetBytes(ink: InkDocument): ByteArray? {
        val points = ink.strokes.sumOf { it.pointCount.toLong() } +
            ink.opaqueStrokes.sumOf { ((it.raw as? JsonValue.Obj)?.array("points")?.items?.size ?: 0).toLong() }
        if (points * MIN_ASSET_BYTES_PER_POINT > MAX_INK_ASSET_BYTES) return null
        val bytes = try {
            inkJsonBytes(ink)
        } catch (_: JsonLimitException) {
            return null
        }
        return bytes.takeIf { it.size <= MAX_INK_ASSET_BYTES }
    }

    /**
     * The Markdown file's body for [text]: cut at an embedded payload as before, otherwise kept as it is apart from the
     * one final newline [markdownFileText] adds back, so reading it again gives the same text (no trimming).
     */
    private fun markdownFileBody(text: String): String =
        if (text.contains("fanotes-famd")) stripFamdPayload(text) else text.removeSuffix("\n")

    /** The file text of a note body: a final newline, and the line ending the file on disk ([existing]) already has. */
    private fun markdownFileText(existing: ByteArray?, body: String): String {
        val lf = toLf(body)
        val text = if (lf.isEmpty()) lf else "$lf\n"
        return applyLineEnding(text, if (existing != null) detectLineEnding(existing.decodeToString()) else "lf")
    }

    /**
     * The Markdown file to write. With an `X.famd` beside it the ink block in the file [onDisk] stays (InkInsideText.kt).
     * One that was there when the note was read counts too: a look that fails now must not cut the block out.
     */
    private fun markdownFileBytes(note: OpenNote, onDisk: ByteArray?, body: String, famdBeside: Boolean): ByteArray {
        if (famdBeside || note.diskStamp?.famd != null) {
            if (onDisk == null && io.exists(note.path)) throw java.io.IOException("${note.path} could not be read")
            textWithBlock(onDisk)?.let { return it.withText(it.withLineEndings(body)) }
        }
        return markdownFileText(onDisk, body).encodeToByteArray()
    }

    /**
     * The answer of 11.3 where [famd], the bytes of the `.famd` beside the text note [note], is not certainly this note's:
     * the PDF's, unclear, or not to be found out (also a file that is there and gave no bytes). Null: it is this note's. A note that names its drawing and shares it with no
     * PDF is known by the bytes the save has read anyway.
     */
    private fun anothersFamd(note: OpenNote, markdown: ByteArray?, famd: ByteArray?): FamdName? {
        val main = note.path
        val famdPath = companionPath(main, FAMD_EXTENSION)
        if (if (famd == null) !io.exists(famdPath) else plainlyClaimedBy(markdown, famd)) return null
        val name = famdName(object : VaultIo by io {
            override fun read(path: String) = if (path == famdPath) famd else io.read(path)
            override fun readHead(path: String, maxBytes: Int) =
                if (path == main && markdown != null && markdown.size <= maxBytes) VaultHead(markdown, complete = true) else io.readHead(path, maxBytes)
        }, main, awaited(), onlyAsked = true)
        // There, and it gave no bytes when the note was opened either: it may be a PDF's that is not here yet. One that was read
        // then is a conflict, as ever.
            ?: return if (famd != null || note.diskStamp?.famd != null) null
            else FamdName(famdPath, listOf(main), null, false, false, FamdOwner(FamdSide.UNCLEAR, 1, unreadable = true), holdsMarks = true)
        return name.takeIf { it.answer.noteSide != FamdSide.NOTE || nameKey(it.answer.note ?: main) != nameKey(main) }
    }

    /** Nothing but the text of [note] is changed by this save: no stroke, paper, box, mark or link. */
    private fun onlyTextEdited(note: OpenNote, document: InkDocument, payloadPatch: ((JsonValue.Obj) -> Unit)?): Boolean {
        if (document.paperStyle != note.document.paperStyle || document.originX != note.document.originX || document.originY != note.document.originY) return false
        if (document.extras.stringify() != note.document.extras.stringify() || !sameStrokes(document, note.document)) return false
        val stored = note.storedPayload ?: return false
        if (payloadPatch == null && note.payload === stored) return true
        val patched = note.payload.deepCopy() as JsonValue.Obj
        payloadPatch?.invoke(patched)
        ch.fasrv.fanotes.desk.keepStoredTextFieldItems(patched, stored.array("textFields"))
        fun content(payload: JsonValue.Obj) = payload.fields
            .filter { (key, value) -> key !in listOf("schema", "updatedAt", "pageStats", "ink") && value !is JsonValue.Null && (value as? JsonValue.Arr)?.items?.isEmpty() != true }
            .mapValues { it.value.stringify() }
        return content(patched) == content(stored)
    }

    /**
     * The text of a note whose `X.famd` is not its own: the text file alone is written. It keeps the ink line it had and gets
     * no other one, and the `.famd` stays byte for byte, so nothing says that the note claims it.
     */
    private fun saveTextAlone(note: OpenNote, document: InkDocument, text: String, now: String, guardDisk: Boolean, before: ((java.io.File?, List<NoteFileChange>) -> Unit)?): OpenNote {
        val had = io.read(note.path)?.let { inkLines(it.decodeToString()) }.orEmpty()
        val line = had.firstOrNull()
        // A line the file did not have (a worksheet brings one, or it was pasted) names a drawing that is not there, or the PDF's.
        val own = if (line == null || inkLines(text).any { it in had }) text else withFreshInkId(text, line)
        val body = withoutInkLines(own, had)
        return savePlainMarkdown(note, document, if (line == null) body else attachNoteInk(body, line).removeSuffix("\n"), now, guardDisk, before)
    }

    private fun savePlainMarkdown(note: OpenNote, document: InkDocument, markdown: String, now: String, guardDisk: Boolean, before: ((java.io.File?, List<NoteFileChange>) -> Unit)?): OpenNote {
        // Same rule as the sidecar path: a temp-file replace would bypass a read-only flag.
        if (io.isReadOnly(note.path)) throw java.nio.file.ReadOnlyFileSystemException()
        val body = if (markdown.contains("fanotes-famd")) stripFamdPayload(markdown) else markdown
        val onDisk = io.read(note.path)
        val stamp = note.diskStamp
        if (guardDisk && stamp != null && sha256OrNull(onDisk) != stamp.markdown) {
            val at = runCatching { java.time.Instant.parse(now) }.getOrElse { java.time.Instant.now() }
            val copyPath = freeConflictCopyPath(note.path, at)
            io.write(copyPath, markdownFileText(null, body).encodeToByteArray())
            onSaved(copyPath)
            throw NoteChangedOnDiskException(copyPath)
        }
        val bytes = markdownFileBytes(note, onDisk, body, famdBeside = io.exists(companionPath(note.path, FAMD_EXTENSION)))
        val previous = onDisk?.decodeToString()
        if (previous != null) runCatching { recordNoteHistory(io, note.path, previous, companion = null) }
        before?.invoke(null, listOf(NoteFileChange(note.path, onDisk, bytes)))
        io.write(note.path, bytes)
        onSaved(note.path)
        return note.copy(
            markdown = markdown,
            document = document.copy(updatedAt = now),
            diskStamp = NoteDiskStamp(stamp?.famd, sha256OrNull(bytes)),
        )
    }

    private fun mergeTextFieldsFromDisk(payload: JsonValue.Obj, previousFamd: ByteArray, base: List<ch.fasrv.fanotes.desk.NoteTextField>, now: String) {
        // The boxes only: the ink on disk is skipped, not decoded.
        val disk = runCatching { readFamdPayloadWithoutInk(previousFamd) }.getOrNull() ?: return
        val nowMs = runCatching { java.time.Instant.parse(now).toEpochMilli() }.getOrElse { System.currentTimeMillis() }
        val merged = ch.fasrv.fanotes.desk.noteTextFieldsForSave(
            base = base,
            local = ch.fasrv.fanotes.desk.parseNoteTextFields(payload.array("textFields")),
            localTombstones = ch.fasrv.fanotes.desk.parseNoteTextFieldTombstones(payload.array("textFieldTombstones")),
            disk = ch.fasrv.fanotes.desk.parseNoteTextFields(disk.array("textFields")),
            diskTombstones = ch.fasrv.fanotes.desk.parseNoteTextFieldTombstones(disk.array("textFieldTombstones")),
            now = nowMs,
        )
        val written = ch.fasrv.fanotes.desk.writeNoteTextFieldsAndTombstones(payload, merged.fields, merged.tombstones)
        payload.put("textFields", written.fields["textFields"])
        payload.put("textFieldTombstones", written.fields["textFieldTombstones"])
    }

    /** Set when a new note in [folder] is an archive; shares stay legacy (FANOTE-REVIEW-1). */
    private fun newNoteArchiveGenerator(folder: String): ch.fasrv.fanotes.fanote.FanoteGenerator? {
        val sharedInbox = folder == SHARED_INBOX_FOLDER || folder.startsWith("$SHARED_INBOX_FOLDER/")
        return if (sharedInbox) null else newArchiveGenerator()
    }

    /** A new note of this text as `<stem>.fanote` when the vault uses the new format (and the folder is no share); else null. */
    private fun createMarkdownArchive(folder: String, path: String, name: String, body: String, now: String): String? {
        val generator = newNoteArchiveGenerator(folder) ?: return null
        io.write(fanoteTwinOf(path), newMarkdownFanote(name, body.toByteArray(Charsets.UTF_8), generator, now))
        return path
    }

    fun createMarkdown(directory: String, title: String, now: String = isoNow(), paper: String = "dots"): String {
        val name = safeNoteName(title)
        val folder = directory.trim('/')
        val path = if (folder.isEmpty()) "$name.md" else "$folder/$name.md"
        if (nameTaken(path)) {
            throw IllegalStateException("A note named $name already exists")
        }
        val body = "# $name\n"
        createMarkdownArchive(folder, path, name, body, now)?.let { return it }
        val document = newInkDocument(name, paper, now)
        val note = OpenNote(path, NoteKind.MARKDOWN, name, body, document, emptyFamdPayload(now), emptyList(), UUID.randomUUID().toString())
        save(note, document, body, now)
        return path
    }

    /**
     * A Markdown note with the given text, from a file another app shared. The name is numbered when taken; a
     * FaNotes payload inside the text is not carried over (the note starts without ink).
     */
    fun importMarkdownNote(directory: String, fileName: String, text: String, now: String = isoNow(), paper: String = "dots"): String {
        val folder = directory.trim('/')
        val stem = nextFreeLeaf(folder, safeNoteName(fileName.substringBeforeLast('.').ifBlank { "Geteilte Notiz" }), ".md")
        val path = if (folder.isEmpty()) "$stem.md" else "$folder/$stem.md"
        val body = stripFamdPayload(text).let { if (it.isBlank()) "# $stem\n" else it }
        createMarkdownArchive(folder, path, stem, body, now)?.let { return it }
        val document = newInkDocument(stem, paper, now)
        val note = OpenNote(path, NoteKind.MARKDOWN, stem, body, document, emptyFamdPayload(now), emptyList(), UUID.randomUUID().toString())
        save(note, document, body, now)
        return path
    }

    /** Creates `Unbenannte Notiz`, then `Unbenannte Notiz 2`, the way the desktop vault does. */
    fun createUniqueMarkdown(directory: String, preferred: String = "Unbenannte Notiz", now: String = isoNow(), paper: String = "dots"): String {
        val stem = nextFreeLeaf(directory, safeNoteName(preferred), ".md")
        return createMarkdown(directory, stem, now, paper)
    }

    /** Creates `Neuer Ordner`, then `Neuer Ordner 2`, inside the chosen folder. */
    fun createUniqueFolder(directory: String, preferred: String = "Neuer Ordner") {
        val stem = nextFreeLeaf(directory, safeNoteName(preferred), "")
        createFolder(directory, stem)
    }

    /** The names in the folder of [path], as [nameKey] compares them. */
    private fun namesBeside(path: String): Set<String> = io.namesBeside(path)

    private fun nameTaken(path: String, names: Set<String> = namesBeside(path), own: Set<String> = emptySet()): Boolean = io.nameTaken(path, names, own)

    /** Any file of the note family [archive] would belong to. */
    private fun archiveNameTaken(archive: String): Boolean =
        namesBeside(archive).let { names -> FAMILY_ENDINGS.any { io.standsIn(names, fanoteStem(archive) + it) } }

    private fun nextFreeLeaf(directory: String, stem: String, extension: String, alsoTaken: (String) -> Boolean = { false }): String {
        val names = namesBeside(joinLeaf(directory, stem + extension))
        // A PDF and a Markdown note of one name would share one .famd (desktop `stemGroupTaken`).
        fun taken(name: String): Boolean = nameTaken(joinLeaf(directory, name + extension), names) || alsoTaken(name)
        if (!taken(stem)) return stem
        var index = 2
        while (taken("$stem $index")) index += 1
        return "$stem $index"
    }

    /**
     * Stores one uploaded file as a plain file in [directory] under its own name made safe; a taken name
     * (compared case-insensitively, as on the desktop) becomes "name 2.ext". The bytes are streamed to disk
     * and at most [maxBytes] are accepted ([FileTooLargeException] otherwise, nothing is left behind).
     */
    fun importFile(directory: String, fileName: String, input: java.io.InputStream, maxBytes: Long): String {
        val (stem, extension) = uploadNameParts(fileName)
        if (extension.equals(".tmp", ignoreCase = true)) throw IllegalArgumentException("A .tmp file cannot be uploaded")
        val folder = directory.trim('/')
        fun path(leaf: String) = if (folder.isEmpty()) leaf else "$folder/$leaf"
        val taken = namesBeside(path(stem + extension))
        val listName = extension.equals(ch.fasrv.fanotes.fanote.FANOTE_EXTENSION, ignoreCase = true) && takesManagedPlace(path(stem + extension))
        fun clash(leaf: String) = nameTaken(path(leaf), taken) ||
            // What it is shows once it is here: it may have the name of a list only when it is one.
            (listName && takesManagedPlace(path(leaf)))
        var leaf = stem + extension
        var index = 2
        while (clash(leaf)) {
            leaf = uploadLeaf(stem, " $index", extension)
            index += 1
            if (index > 10_000) throw IllegalArgumentException("Es konnte kein eindeutiger Name erzeugt werden.")
        }
        io.writeStream(path(leaf), input, maxBytes)
        if (listName) {
            val wanted = path(stem + extension)
            val target = openVaultFanote(io, path(leaf))?.use { archive ->
                if (archive.readOnly || archive.kind == null) null
                else if (wrongAtManagedPlace(wanted, archive)) labelledArchive(wanted, archive.kind, ::archiveNameTaken)
                else wanted.takeIf { nameKey(wanted) !in taken && !archiveNameTaken(wanted) }
            }
            if (target != null) {
                io.move(path(leaf), target)
                return target
            }
        }
        return path(leaf)
    }

    fun createFolder(directory: String, title: String) {
        val name = safeNoteName(title)
        val folder = directory.trim('/')
        val path = if (folder.isEmpty()) "$name/.keep" else "$folder/$name/.keep"
        io.write(path, ByteArray(0))
    }

    /** Imports a PDF into a folder, numbering the stem the way the desktop book import does. */
    /**
     * A `.fanote` opened from another app. It is checked first (it opens, every entry passes its CRC). With [asArchive]
     * (the `.fanote` flag is on) it is stored as a note of its own ([writeAsNewNote]); otherwise it becomes the legacy family of section 3, so this
     * vault keeps one format. Returns the note's path.
     */
    fun importFanote(directory: String, fileName: String, bytes: ByteArray, asArchive: Boolean): String {
        val archive = ch.fasrv.fanotes.fanote.openFanote(bytes)
        archive.verifyAll()
        val folder = directory.trim('/')
        val preferred = safeNoteName(fileName.substringBeforeLast('.').ifBlank { archive.manifest.title.ifBlank { "Notiz" } })
        // Shares stay legacy (FANOTE-REVIEW-1): never an archive inside the shared inbox, whatever the flag says.
        val sharedInbox = folder == SHARED_INBOX_FOLDER || folder.startsWith("$SHARED_INBOX_FOLDER/")
        if ((asArchive && !sharedInbox) || archive.readOnly) {
            // A note of a newer format stays an archive: this app shows it read-only and never rewrites it.
            val stem = nextFreeLeaf(folder, preferred, ch.fasrv.fanotes.fanote.FANOTE_EXTENSION)
            val wanted = joinLeaf(folder, preferred + ch.fasrv.fanotes.fanote.FANOTE_EXTENSION)
            val path = if (wrongAtManagedPlace(wanted, archive)) labelledArchive(wanted, archive.kind, ::archiveNameTaken)
            else joinLeaf(folder, stem + ch.fasrv.fanotes.fanote.FANOTE_EXTENSION)
            if (!writeNewCopy(archive, path, isoNow())) io.write(path, bytes)
            return path
        }
        val kind = ch.fasrv.fanotes.fanote.FanoteKind.of(archive.manifest.kind) ?: throw IllegalArgumentException("Dieser Eintrag ist keine Notiz.")
        val main = legacyMainPath(kind, "", "x", archive.manifest.legacyExtension)
        // Side pages can lie under a name no file has any more: the import never writes over their handwriting.
        val stem = nextFreeLeaf(folder, preferred, main.substring(1)) { name ->
            kind == ch.fasrv.fanotes.fanote.FanoteKind.PDF && io.exists(pdfSidePagesPath(joinLeaf(folder, "$name.pdf")))
        }
        val scratch = java.nio.file.Files.createTempDirectory("fanote-import")
        try {
            java.nio.file.Files.write(scratch.resolve("in.fanote"), bytes)
            convertBack(DirectoryVault(scratch), "in.fanote", io, folder, stem)
        } finally {
            scratch.toFile().deleteRecursively()
        }
        return legacyMainPath(kind, folder, stem, archive.manifest.legacyExtension)
    }

    fun importUniquePdf(directory: String, fileName: String, bytes: ByteArray): String {
        val preferred = safeNoteName(fileName.substringBeforeLast('.').ifBlank { "Buch" })
        // The archive of a PDF called like a list gets the label of its kind, in [importPdf].
        val labelled = takesManagedPlace(joinLeaf(directory, "$preferred.pdf")) && newNoteArchiveGenerator(directory.trim('/')) != null
        val stem = if (labelled) preferred else nextFreeLeaf(directory, preferred, ".pdf")
        return importPdf(directory, "$stem.pdf", bytes)
    }

    /** A PDF as a new note: a `.fanote` where new notes are archives, else the PDF with its handwriting file. Returns the file written. */
    fun importPdf(directory: String, fileName: String, bytes: ByteArray): String {
        // A text, empty or cut-off file named .pdf would become a broken note that syncs to every device (A-42).
        if (!looksLikePdf(bytes)) throw IllegalArgumentException(NOT_A_PDF_MESSAGE)
        val stem = safeNoteName(fileName.substringBeforeLast('.').ifBlank { "Document" })
        val folder = directory.trim('/')
        val path = if (folder.isEmpty()) "$stem.pdf" else "$folder/$stem.pdf"
        val generator = newNoteArchiveGenerator(folder)
        val labelled = generator != null && takesManagedPlace(path)
        if (nameTaken(path)) {
            if (!labelled) throw IllegalStateException("A note named $stem already exists")
        }
        val now = isoNow()
        generator?.let { generator ->
            val archive = if (labelled) labelledArchive(path, ch.fasrv.fanotes.fanote.FanoteKind.PDF, ::archiveNameTaken) else fanoteTwinOf(path)
            io.write(archive, newPdfFanote(titleOf(archive), bytes, generator, now))
            return archive
        }
        io.write(path, bytes)
        val document = newInkDocument(stem, "blank", now)
        val note = OpenNote(path, NoteKind.PDF, stem, "", document, emptyFamdPayload(now), emptyList(), UUID.randomUUID().toString())
        save(note, document, "", now)
        return path
    }

    /**
     * Image worksheet in the desktop layout: bytes under `.fanotes/worksheets`,
     * a JSON record, and a Markdown note that points at it.
     */
    data class StoredWorksheet(val id: String, val title: String)

    private fun worksheetTitle(fileName: String): String {
        val base = fileName.substringAfterLast('/').substringAfterLast('\\')
        return safeNoteName(base.substringBeforeLast('.').ifBlank { "Arbeitsblatt" })
    }

    /** Writes image or PDF bytes and the desktop worksheet JSON. It does not create a note. */
    fun storeWorksheet(fileName: String, bytes: ByteArray, mime: String = ""): StoredWorksheet {
        val error = worksheetImportError(fileName, mime, bytes)
        if (error != null) throw IllegalArgumentException(error)
        val format = worksheetFileFormat(fileName, mime) ?: throw IllegalArgumentException(WORKSHEET_FORMAT_UNSUPPORTED)
        val id = UUID.randomUUID().toString()
        val title = worksheetTitle(fileName)
        val source = ".fanotes/worksheets/$id${format.extension}"
        val data = ".fanotes/worksheets/$id.json"
        io.write(source, bytes)
        val now = isoNow()
        val record = jsonObject(
            "schemaVersion" to jsonNumber(1.0),
            "id" to jsonString(id),
            "title" to jsonString(title),
            "kind" to jsonString(format.kind),
            "mimeType" to jsonString(format.mime),
            "sourceRelativePath" to jsonString(source),
            "dataRelativePath" to jsonString(data),
            "createdAt" to jsonString(now),
            "updatedAt" to jsonString(now),
            "textBoxes" to jsonArray(),
            "highlights" to jsonArray(),
        )
        io.write(data, record.stringify().encodeToByteArray())
        return StoredWorksheet(id, title)
    }

    fun storeImageWorksheet(fileName: String, bytes: ByteArray, mime: String): StoredWorksheet =
        storeWorksheet(fileName, bytes, mime)

    /**
     * Attaches a stored worksheet to the note at [path] on disk. Used when the import finished after the user
     * switched to another note: the result belongs to the note it was started for, never to the one on screen.
     * Returns the saved note.
     */
    fun attachWorksheetOnDisk(path: String, worksheetId: String): OpenNote {
        val note = readNote(path)
        val next = ch.fasrv.fanotes.famd.attachWorksheetToOpenNote(note.markdown, worksheetId, note.inkId)
        return save(note, note.document, next)
    }

    /** Deletes the worksheet JSON and its image or PDF, and nothing else in the vault. */
    fun deleteWorksheet(id: String) {
        val record = worksheetRecordPath(id) ?: return
        val raw = io.read(record)?.decodeToString()
        val source = raw?.let {
            runCatching { (parseJson(it) as? JsonValue.Obj)?.string("sourceRelativePath") }.getOrNull()
        }
        safeWorksheetSource(id, source)?.let { path -> if (io.exists(path)) io.delete(path) }
        if (io.exists(record)) io.delete(record)
    }

    fun importWorksheetNote(directory: String, fileName: String, bytes: ByteArray, mime: String = "", paper: String = "dots"): String {
        // Check the name before anything is stored: a taken name must not leave a worksheet file behind, and a note
        // must not take the `.famd` of a PDF of the same name.
        val title = worksheetTitle(fileName)
        val folder = directory.trim('/')
        val path = if (folder.isEmpty()) "$title.md" else "$folder/$title.md"
        if (io.exists(path) || io.exists(companionPath(path, FAMD_EXTENSION))) throw IllegalStateException("A note named $title already exists")
        val stored = storeWorksheet(fileName, bytes, mime)
        val id = stored.id
        val now = isoNow()
        val body = "# $title\n\n<!-- fanotes-worksheet:$id -->\n"
        val document = newInkDocument(title, paper, now)
        val note = OpenNote(path, NoteKind.MARKDOWN, title, body, document, emptyFamdPayload(now), listOf(id), UUID.randomUUID().toString())
        try {
            save(note, document, body, now)
        } catch (error: Exception) {
            runCatching { deleteWorksheet(id) }
            throw error
        }
        return path
    }

    fun importImageWorksheet(directory: String, fileName: String, bytes: ByteArray, mime: String): String =
        importWorksheetNote(directory, fileName, bytes, mime, "blank")

    /**
     * Makes a handwriting note from a picture that stays where it is: a taken note name becomes "name 2".
     * Returns the new note's path.
     */
    fun importUniqueImageWorksheet(directory: String, fileName: String, bytes: ByteArray, mime: String): String {
        val stem = worksheetTitle(fileName)
        val extension = extensionOf(fileName)
        val folder = directory.trim('/')
        fun taken(name: String): Boolean {
            val path = if (folder.isEmpty()) "$name.md" else "$folder/$name.md"
            return nameTaken(path)
        }
        var name = stem
        var index = 2
        while (taken(name)) { name = "$stem $index"; index += 1 }
        return importImageWorksheet(directory, name + extension, bytes, mime)
    }

    fun rename(path: String, title: String): String {
        fanote?.closeUnder(normalize(path))
        val folder = isDirectory(path)
        val next = besideTheLists(path, renamedVaultPath(path, title, folder), folder)
        if (next == path) return path
        // Its own files go along: `blatt` may become `Blatt`.
        val own = if (folder) setOf(nameKey(path)) else (listOf(path) + companionFiles(path)).mapTo(HashSet(), ::nameKey)
        val others = listedFirst { namesBeside(next) } - own
        if (io.exists(next) || (if (folder) nameKey(next) in others else nameTaken(next, others, own))) {
            throw IllegalArgumentException("An diesem Ort existiert bereits ein Eintrag mit diesem Namen.")
        }
        takeTo(path, next, folder)
        return next
    }

    /**
     * The title for "Give the PDF its own name": `X (PDF)`, `X (PDF 2)`, ... of the PDF at [path], the first one no note, PDF or
     * `.famd` has, here or on its way. For [rename].
     */
    fun pdfOwnTitle(path: String): String {
        val normalized = normalize(path)
        val taken = namesBeside(normalized) + awaited().map { nameKey(it) }
        val stem = normalized.substringAfterLast('/').substringBeforeLast('.')
        return (1..10_000).asSequence().map { "$stem (PDF${if (it == 1) "" else " $it"})" }
            .first { !nameTaken(joinLeaf(normalized.substringBeforeLast('/', ""), "$it.pdf"), taken) }
    }

    /** The note or folder with all that goes along. The sync hears of all of it before the first file moves. */
    private fun takeTo(path: String, next: String, folder: Boolean) {
        // The sync is told first: nothing of the name is replaced by it between the look at the files and the move.
        changes.leaving(goingWith(path, folder, if (folder) null else mayLeave(path))) {
            val leaves = if (folder) null else leaves(path, Leaving.MOVES).also(::keepFirst)
            var gone = listOf(path)
            changes.moving(normalize(path), normalize(next)) { if (leaves == null) io.move(path, next) else gone = moveNoteFiles(path, next, leaves) }
            reportGone(gone)
            relocatePdfSide(path, next, folder)
            relocateHistory(path, next, folder, leaves?.famdStays == true)
        }
    }

    /** What leaves its place with [path]; the histories of a folder's notes follow later and are told one by one. */
    private fun goingWith(path: String, folder: Boolean, leaves: Leaves?, history: Boolean = true): List<String> {
        val files = leaves?.ordered(path) ?: listOf(path)
        val side = listOfNotNull(pdfSidePath(path, folder)?.takeIf { io.exists(it) })
        val histories = if (folder || !history) emptyList()
        else historyNames(path, leaves?.famdStays == true).map { historyDirectory(normalize(it)) }.filter { io.exists(it) }
        return (files + side + histories).map(::normalize).distinct()
    }

    /** What of the name of a note or PDF leaves with it (FANOTE_FORMAT.md 11.6). */
    private class Leaves(
        /** The other files that go along. */
        val files: List<String>,
        /**
         * The name is shared with a PDF, or the `.famd` was made on one: the `.famd` moves before the file it goes with. A kill
         * between the two then leaves it under a name of its own, never beside the one that must not show it.
         */
        val famdFirst: Boolean = false,
        /** The `.famd` to keep as a conflict copy before anything changes. */
        val keep: String? = null,
        /** The `.famd` of the name stays where it is, and so does its history. */
        val famdStays: Boolean = false,
        /** The `.famd` that goes along is damaged: it is copied only as it is. */
        val damaged: Boolean = false,
    ) {
        fun ordered(path: String) = if (famdFirst) files + path else listOf(path) + files
    }

    private enum class Leaving { MOVES, REMOVED, COPIED }

    /** All that could leave with [path], before anything is decided about the `.famd`. */
    private fun mayLeave(path: String) = Leaves(companionFiles(path).filter { io.exists(it) })

    /** Decided from the files as they are now, so right before the change. Throws where nothing may be done. */
    private fun leaves(path: String, how: Leaving): Leaves {
        fun usual() = Leaves(companionFiles(path).filter { io.exists(it) })
        val normalized = normalize(path)
        val extension = extensionOf(normalized)
        if (extension !in NOTE_FAMILY_EXTENSIONS && extension != ch.fasrv.fanotes.fanote.FANOTE_EXTENSION) return usual()
        val name = famdName(io, normalized, awaited(), onlyAsked = true) ?: return usual()
        val famd = name.famd
        if (extension == ".pdf") {
            // Under another name the PDF would not know whether handwriting was left behind. Deleting it keeps the file.
            if (name.answer.unreadable && how == Leaving.MOVES) throw IllegalStateException(FAMD_UNREADABLE_MESSAGE)
            if (name.goesWithPdf()) return Leaves(listOfNotNull(famd), famdFirst = true)
            return Leaves(emptyList(), keep = famd?.takeIf { how == Leaving.MOVES && name.copyBeforePdfLeaves }, famdStays = true)
        }
        if (name.answer.unreadable) throw IllegalStateException(FAMD_UNREADABLE_MESSAGE)
        // A typed archive does not take an unclear file (11.6), so there is nothing of it to keep first.
        val keep = famd?.takeIf { how != Leaving.COPIED && extension != ch.fasrv.fanotes.fanote.FANOTE_EXTENSION && name.copyBeforeChange }
        // The `.famd` itself: the text that has it goes along, as it did.
        if (extension == FAMD_EXTENSION) {
            val note = name.answer.note?.takeIf { name.answer.noteSide == FamdSide.NOTE && io.exists(it) }
            return Leaves(listOfNotNull(note), keep = keep)
        }
        return if (famd != null && name.goesWithNote(normalized)) Leaves(listOf(famd), famdFirst = true, keep = keep, damaged = name.damaged)
        else Leaves(emptyList(), famdStays = true)
    }

    private fun keepFirst(leaves: Leaves) {
        leaves.keep?.let { famd -> keepFamdCopy(io, famd).let { onSaved(it); keptCopies += it } }
    }

    private val keptCopies = java.util.concurrent.ConcurrentLinkedQueue<String>()

    /** The conflict copies a rename, move or trash kept since this was last asked: the app names them ([KEPT_COPY_NOTICE]). */
    fun takeKeptCopies(): List<String> = generateSequence { keptCopies.poll() }.toList().distinct()

    /** [next], or with the label of its kind when the archive at [path] is no list and would get the name of one. One nobody can read stays where it is. */
    private fun besideTheLists(path: String, next: String, folder: Boolean): String {
        if (folder || !isFanotePath(next) || !takesManagedPlace(next)) return next
        val archive = openVaultFanote(io, path) ?: throw IllegalArgumentException("An diesem Ort existiert bereits ein Eintrag mit diesem Namen.")
        return archive.use {
            if (it.kind != null && !wrongAtManagedPlace(next, it)) next
            else labelledArchive(next, it.kind) { name -> name != path.trim('/') && archiveNameTaken(name) }
        }
    }

    fun moveEntry(path: String, destFolder: String): String {
        fanote?.closeUnder(normalize(path))
        val dest = destFolder.trim('/').replace('\\', '/')
        if (dest.isNotEmpty() && !isDirectory(dest)) {
            throw IllegalArgumentException("Der Zielordner wurde nicht gefunden.")
        }
        val folder = isDirectory(path)
        val wanted = joinLeaf(dest, path.trim('/').substringAfterLast('/'))
        val next = besideTheLists(path, wanted, folder).takeIf { it != wanted } ?: listedFirst { namesBeside(wanted) }.let { names ->
            movedVaultPath(path, dest) { if (folder) io.standsIn(names, it) else nameTaken(it, names) }
        }
        if (next == path) return path
        takeTo(path, next, folder)
        return next
    }

    /**
     * `.fanotes/pdf-side/<pdf path>.famd` (a folder: `.fanotes/pdf-side/<folder>`): the desktop's blank side pages
     * beside a PDF. The tree mirrors the vault, so they follow a renamed or moved PDF or folder like the desktop's
     * `relocatePdfSidePages`; an existing destination is left alone, a missing source is nothing to move.
     */
    private fun pdfSidePath(path: String, folder: Boolean): String? {
        val normalized = path.trim('/')
        if (normalized.isEmpty()) return null
        val segments = normalized.split('/')
        if (segments.any { it == "." || it == ".." || it.startsWith(".") || it.contains('\\') }) return null
        if (!folder && extensionOf(normalized) != ".pdf") return null
        return if (folder) "$PDF_SIDE_ROOT/$normalized" else "$PDF_SIDE_ROOT/$normalized$FAMD_EXTENSION"
    }

    /** The older versions of a note follow it; those of an archive under its own path, and under the names its files have when it is open. */
    private fun relocateHistory(from: String, to: String, folder: Boolean, famdStays: Boolean) {
        val moves = io.historyMoves
        if (folder) {
            val work = moves ?: HistoryMoves(io)
            work.moved(from, to, changes)
            if (moves == null) work.finish() else afterMove(work::finish)
            return
        }
        for (name in historyNames(from, famdStays)) {
            val next = companionPath(fanoteStem(to), extensionOf(name))
            moves?.settle(name)
            moves?.settle(next)
            relocateNoteHistory(io, name, next, changes)
        }
    }

    private fun historyNames(path: String, famdStays: Boolean = false): List<String> =
        (if (extensionOf(path) == ch.fasrv.fanotes.fanote.FANOTE_EXTENSION) listOf(path) + listOf(".md", ".markdown", FAMD_EXTENSION).map { fanoteStem(path) + it }
        else listOf(path) + companionFiles(path))
            .filter { !famdStays || it == path || extensionOf(it) != FAMD_EXTENSION }

    /** Before a note or folder is trashed or deleted: its histories have to be under its path, where they are found when it comes back. */
    private fun settleHistory(path: String, folder: Boolean) {
        val moves = io.historyMoves ?: return
        if (!moves.touches(path)) return
        if (folder) moves.finish() else historyNames(path).forEach(moves::settle)
    }

    /**
     * The path the history of [note] is kept under: the file with its text, or its `.famd` (a PDF, a handwriting note).
     * For an archive that is the name the file has in its working copy, not the archive's own.
     */
    fun historyPath(note: OpenNote): String {
        if (isFanotePath(note.path) && !io.exists(note.path)) {
            // The note is gone and cannot be opened, but its versions are still there.
            val stem = fanoteStem(note.path)
            if (note.kind == NoteKind.PDF) return stem + FAMD_EXTENSION
            return listOf(".md", ".markdown", FAMD_EXTENSION).map { stem + it }.firstOrNull { io.exists(historyDirectory(it)) } ?: "$stem.md"
        }
        val main = if (isFanotePath(note.path)) fanote?.editing(normalize(note.path)) { it.mainTreePath } ?: (fanoteStem(note.path) + ".md") else note.path
        return if (note.kind == NoteKind.PDF) companionPath(main, FAMD_EXTENSION) else main
    }

    /**
     * The saved state of [note] goes into its history now, however recent the last snapshot is: something is about to take
     * its place. Throws when it cannot be kept.
     */
    fun keepInHistory(note: OpenNote) {
        if (isFanotePath(note.path)) {
            val workspace = fanote ?: throw java.io.IOException("${note.path} cannot be opened")
            return workspace.editing(normalize(note.path)) { session -> session.store.keepInHistory(note.copy(path = session.mainTreePath)) }
        }
        val famdPath = if (note.path.endsWith(FAMD_EXTENSION)) note.path else companionPath(note.path, FAMD_EXTENSION)
        val famd = io.read(famdPath)
        if (note.kind == NoteKind.PDF || note.path == famdPath) recordNoteHistoryBytes(io, famdPath, famd ?: return, must = true)
        else recordNoteHistoryBytes(io, note.path, io.read(note.path) ?: ByteArray(0), companion = famd, must = true)
    }

    private fun relocatePdfSide(from: String, to: String, folder: Boolean) {
        val source = pdfSidePath(from, folder) ?: return
        val destination = pdfSidePath(to, folder) ?: return
        if (source == destination || !io.exists(source) || io.exists(destination)) return
        if (runCatching { io.move(source, destination) }.isSuccess) changes.gone(listOf(source))
    }

    /** A look at a folder before anything is moved or removed: when it fails, the user gets a sentence and not the storage's own words. */
    private fun <T> listedFirst(look: () -> T): T = try {
        look()
    } catch (error: Exception) {
        throw IllegalStateException(FAMD_UNREADABLE_MESSAGE, error)
    }

    private fun isDirectory(path: String): Boolean {
        if (path.isBlank()) return true
        val parent = path.substringBeforeLast('/', "")
        return listedFirst { io.list(parent) }.any { it.directory && it.path.trim('/') == path.trim('/') }
    }

    /**
     * The other files of one note, as the desktop's `companionPaths`: a `.famd` belongs to its `.md` or `.markdown`
     * prose; prose and a PDF belong to one `.famd`. A same-name `.md` beside a PDF is another note.
     */
    private fun companionFiles(path: String): List<String> = when (extensionOf(path)) {
        FAMD_EXTENSION -> listOf(".md", ".markdown").map { companionPath(path, it) }
        ".md", ".markdown", ".pdf" -> listOf(companionPath(path, FAMD_EXTENSION))
        else -> emptyList()
    }

    /**
     * Moves a note and the companions that go with it (the `.famd` with the ink, the `.md` prose) to the new name as one unit.
     * Every destination is checked before the first move, and a move that fails halfway puts the moved files back,
     * so a failure never leaves the ink behind under the old name while the prose has gone to the new one.
     */
    private fun moveNoteFiles(path: String, next: String, leaves: Leaves): List<String> {
        val pairs = leaves.ordered(path).map { it to if (it == path) next else companionPath(fanoteStem(next), extensionOf(it)) }
        for ((_, to) in pairs) {
            if (io.exists(to)) throw IllegalArgumentException("An diesem Ort existiert bereits ein Eintrag mit diesem Namen.")
        }
        val done = ArrayList<Pair<String, String>>()
        try {
            for (pair in pairs) {
                io.move(pair.first, pair.second)
                done += pair
            }
        } catch (failure: Throwable) {
            for ((from, to) in done.asReversed()) runCatching { io.move(to, from) }
            throw failure
        }
        return done.map { it.first }
    }

    /** Tells what really went when a note or folder was moved, trashed or deleted. */
    private fun reportGone(files: List<String>) {
        if (files.isNotEmpty()) changes.gone(files.map(::normalize))
    }

    fun delete(path: String) {
        fanote?.closeUnder(normalize(path))
        val folder = isDirectory(path)
        settleHistory(path, folder)
        changes.leaving(goingWith(path, folder, if (folder) null else mayLeave(path), history = false)) {
            val leaves = if (folder) null else leaves(path, Leaving.REMOVED).also(::keepFirst)
            val gone = ArrayList<String>()
            changes.moving(normalize(path), null) {
                for (file in leaves?.ordered(path) ?: listOf(path)) {
                    if (file != path && !io.exists(file)) continue
                    io.delete(file)
                    gone += file
                }
            }
            pdfSidePath(path, folder)?.takeIf { io.exists(it) }?.let { io.delete(it); gone += it }
            reportGone(gone)
        }
    }

    /**
     * Moves a note or folder into `.fanotes/trash`. Worksheet files stay, because another note can still point at them. So
     * does the ink asset, as on the desktop: a copied note names the one of its original, which may have its handwriting
     * nowhere else. The trash gets a copy of it.
     */
    @Synchronized
    fun trashEntry(path: String, id: String, now: String): TrashItem {
        val normalized = normalize(path)
        if (normalized == ".fanotes" || normalized.startsWith(".fanotes/")) {
            throw IllegalArgumentException("Dieser Eintrag kann nicht in den Papierkorb.")
        }
        fanote?.closeUnder(normalized)
        val bundle = trashBundle(id)
        if (io.exists(bundle) || io.exists(TRASH_INDEX) && readTrashItems(io).any { it.id == id }) {
            throw IllegalArgumentException("Der Papierkorb-Eintrag existiert schon.")
        }
        val folder = isDirectory(normalized)
        settleHistory(normalized, folder)
        val item = TrashItem(id, normalized, folder, now, titleOf(normalized))
        val all = if (folder) io.walkFiles().map { it.path } else emptyList()
        changes.leaving(goingWith(normalized, folder, if (folder) null else mayLeave(normalized), history = false)) {
            val leaves = if (folder) null else leaves(normalized, Leaving.REMOVED)
            val files = if (leaves == null) all.filter { it == normalized || it.startsWith("$normalized/") }
            else leaves.ordered(normalized).distinct().filter { io.exists(it) }
            if (files.isEmpty() && (!folder || !io.exists(normalized))) throw IllegalArgumentException("Der Eintrag wurde nicht gefunden.")
            val assets = referencedAssets(files)
            leaves?.let(::keepFirst)
            io.mkdir(bundle)
            try {
                writeTrashMeta(io, item, trashProof(normalized, folder, files, assets, all))
            } catch (failure: Throwable) {
                runCatching { io.delete(bundle) }
                throw failure
            }
            // A failure half way (an asset that cannot move, a full disk for the index) puts every moved file back. The bundle
            // is deleted only when it holds nothing any more: a file that could not go back stays in the trash, listed there.
            // The share links are told only when the whole of it went: put back, it is still where they know it.
            val moved = ArrayList<Pair<String, String>>()
            changes.moving(normalized, null) {
                val copied = ArrayList<String>()
                try {
                    if (folder) {
                        val destParent = if (normalized.contains('/')) "$bundle/${normalized.substringBeforeLast('/')}" else bundle
                        if (destParent != bundle) io.mkdir(destParent)
                        // Recorded before the move: a move that took effect and then reported a failure must still be put back.
                        moved += normalized to "$bundle/$normalized"
                        io.move(normalized, "$bundle/$normalized")
                        moveAside(listOfNotNull(pdfSidePath(normalized, true)), bundle, moved)
                    } else {
                        moveAside(files + listOfNotNull(pdfSidePath(normalized, false)), bundle, moved)
                    }
                    for (asset in assets) {
                        val copy = "$bundle/$asset"
                        io.mkdir(copy.substringBeforeLast('/'))
                        copied += copy
                        io.openInput(asset)?.use { io.writeStream(copy, it, MAX_TRASHED_ASSET_BYTES) }
                    }
                    addToTrashIndex(io, item)
                } catch (failure: Throwable) {
                    for (copy in copied) runCatching { if (io.exists(copy)) io.delete(copy) }
                    for ((from, to) in moved.asReversed()) runCatching { if (io.exists(to) && !io.exists(from)) io.move(to, from) }
                    // The bundle goes only when all of it is found at home again: that it looks empty proves nothing (see [listTrashItems]).
                    val home = runCatching { moved.all { (from, _) -> io.exists(from) } }.getOrDefault(false)
                    if (home) runCatching { pruneEmptyBundleFolders(io, bundle, moved.map { it.second }.filter { io.exists(it) }.toSet()) }
                    if (home && !bundleHolds(io, bundle)) runCatching { io.delete(bundle) } else runCatching { addToTrashIndex(io, item) }
                    throw failure
                }
            }
            // Not the histories: they stay where they are, for the note that comes back.
            reportGone(moved.map { it.first })
        }
        return item
    }

    @Synchronized
    fun listTrash(): List<TrashItem> = listTrashItems(io)

    /** How many entries [emptyTrash] deletes that [listTrash] does not show, because they look empty or cannot be read. */
    @Synchronized
    fun hiddenTrash(): Int = listTrashItems(io).size.let { shown -> (readTrashItems(io).size - shown).coerceAtLeast(0) }

    /** Read before anything moves: a restore proves by it which files a killed trash left behind are the entry's own. */
    private fun trashProof(path: String, folder: Boolean, files: List<String>, assets: List<String>, all: List<String>): TrashProof {
        val ink = if (folder) emptyList() else files
            .filter { extensionOf(it) in setOf(".md", ".markdown", FAMD_EXTENSION) }
            .mapNotNull { file -> io.read(file)?.decodeToString()?.let(::noteInkId) }
        // Side pages carry no ink id, so their bytes are what proves them.
        val side = pdfSidePath(path, folder)?.takeIf { io.exists(it) }
        val sides = when {
            side == null -> emptyList()
            folder -> all.filter { it.startsWith("$side/") }
            else -> listOf(side)
        }
        return TrashProof(ink.toSet(), sides.mapNotNull { file -> io.openInput(file)?.use { file to streamSha256(it).first } }.toMap(), (files + assets + sides).toSet())
    }

    /**
     * Puts the entry back under its old name, or the whole note under `Name 2` when something else took it
     * ([TrashRestore]). Returns the restored path.
     */
    @Synchronized
    fun restoreTrash(id: String): String {
        val item = readTrashItems(io).find { it.id == id } ?: throw IllegalArgumentException("Der Eintrag ist nicht mehr im Papierkorb.")
        val outcome = TrashRestore(io, item, readTrashProof(io, id), changes).run()
        if (outcome.leftBehind || !outcome.complete) {
            // The rest keeps its place in the trash and stays listed (what looks empty is hidden until it can be read).
            addToTrashIndex(io, item)
            if (!io.exists(outcome.path)) throw IllegalStateException("Wiederherstellen ist fehlgeschlagen.")
            return outcome.path
        }
        val bundle = trashBundle(id)
        if (io.exists(bundle)) {
            // Should the delete fail, the list may finish it.
            runCatching { io.write("$bundle/$TRASH_RESTORED", "{}".encodeToByteArray()) }
            io.delete(bundle)
        }
        writeTrashIndex(io, readTrashItems(io).filter { it.id != id })
        return outcome.path
    }

    @Synchronized
    fun purgeTrash(id: String) {
        val bundle = trashBundle(id)
        if (io.exists(bundle)) io.delete(bundle)
        writeTrashIndex(io, readTrashItems(io).filter { it.id != id })
    }

    @Synchronized
    fun emptyTrash() {
        for (item in readTrashItems(io)) {
            val bundle = trashBundle(item.id)
            if (io.exists(bundle)) io.delete(bundle)
        }
        writeTrashIndex(io, emptyList())
    }

    /** A new note with its own ink id and its own worksheet files. */
    fun duplicateNote(path: String, now: String = isoNow()): String {
        val normalized = normalize(path)
        if (isFanotePath(normalized)) return duplicateFanote(normalized, now)
        if (!io.exists(normalized) && !io.exists(companionPath(normalized, FAMD_EXTENSION))) {
            throw IllegalArgumentException("Die Notiz wurde nicht gefunden.")
        }
        val leaves = if (extensionOf(normalized) in setOf(".md", ".markdown")) leaves(normalized, Leaving.COPIED) else null
        // A damaged file that goes along cannot be rewritten: both files are copied as they are.
        if (leaves?.damaged == true && !leaves.famdStays) return duplicateAsItIs(normalized)
        // A `.famd` that is not this note's (11.3) is no part of the copy.
        val textAlone = leaves?.famdStays == true && io.exists(companionPath(normalized, FAMD_EXTENSION))
        val note = if (textAlone) readTextAlone(normalized, now) else readNote(normalized)
        if (note.inkTooLarge) throw IllegalStateException(INK_TOO_LARGE_MESSAGE)
        if (note.kind == NoteKind.PDF) throw IllegalArgumentException(PDF_DUPLICATE_REFUSED)
        val parent = normalized.substringBeforeLast('/', "")
        val extension = if (note.kind == NoteKind.PDF) ".pdf" else ".md"
        val stem = duplicateLeaf(parent, note.title, extension)
        val newPath = if (parent.isEmpty()) "$stem$extension" else "$parent/$stem$extension"
        if (note.kind == NoteKind.PDF) {
            val bytes = io.read(normalized) ?: throw IllegalArgumentException("Die Notiz wurde nicht gefunden.")
            io.write(newPath, bytes)
        }
        val inkId = UUID.randomUUID().toString()
        val body = copyWorksheets(withFreshInkId(note.markdown, inkId))
        val payload = (note.payload.deepCopy() as JsonValue.Obj).also {
            it.put("pageStats", null)
            it.put("noteBackups", null)
            val links = ch.fasrv.fanotes.desk.parseNoteLinkMarks(it).map { link ->
                link.copy(
                    id = "nl-${UUID.randomUUID().toString().replace("-", "").take(12)}",
                    sourcePath = newPath,
                )
            }
            if (links.isEmpty()) it.put("noteLinks", null) else it.put("noteLinks", ch.fasrv.fanotes.desk.noteLinksJson(links))
        }
        val copy = OpenNote(
            newPath,
            note.kind,
            stem,
            body,
            note.document,
            payload,
            worksheetIdsFromMarkdown(body),
            inkId,
        )
        save(copy, note.document, body, now)
        // The ink block of the text file goes along (never into a copy without an `X.famd`: it would be shown there).
        if (io.exists(companionPath(newPath, FAMD_EXTENSION))) guardedText(io, normalized)?.let { source ->
            io.write(newPath, source.withText(io.read(newPath) ?: throw java.io.IOException("$newPath could not be read")))
        }
        return newPath
    }

    /** A copy of the note at [path] and its `.famd`, byte for byte. */
    private fun duplicateAsItIs(path: String): String {
        val parent = path.substringBeforeLast('/', "")
        val stem = duplicateLeaf(parent, titleOf(path), ".md")
        val target = joinLeaf(parent, "$stem.md")
        for ((from, to) in listOf(companionPath(path, FAMD_EXTENSION) to companionPath(target, FAMD_EXTENSION), path to target)) {
            val bytes = io.read(from) ?: throw IllegalStateException(FAMD_UNREADABLE_MESSAGE)
            io.writeVerified(to, { bytes.inputStream() }, bytes.size.toLong(), streamSha256(bytes.inputStream()).first)
            onSaved(to)
        }
        return target
    }

    /**
     * The text note at [path] without the `.famd` of its name: its handwriting is what the text file embeds (an old
     * note), else what the record of its own ink line holds.
     */
    private fun readTextAlone(path: String, now: String): OpenNote {
        val bytes = io.read(path) ?: throw IllegalArgumentException("Die Notiz wurde nicht gefunden.")
        val markdown = toLf(plainMarkdownBody(bytes.decodeToString()))
        val title = titleOf(path)
        val marker = noteInkId(markdown)
        val embedded = if (famdHeaderStored(bytes)) readStoredFamd(bytes, title, null) else null
        val own = embedded?.document
        val page = if (own != null && (documentHasMarks(own) || emptiedOnPurpose(own))) null
        else when (val copy = marker?.let { inkCopies.pageFor(it, title, noteReadLimit()) }) {
            is InkCopy.Page -> copy.document
            InkCopy.TooLarge -> throw IllegalStateException(INK_TOO_LARGE_MESSAGE)
            InkCopy.Unreadable -> throw IllegalStateException(FAMD_UNREADABLE_MESSAGE)
            InkCopy.None, null -> null
        }
        return OpenNote(
            path, NoteKind.MARKDOWN, title, markdown, page ?: own ?: newInkDocument(title, "dots", now),
            embedded?.payload ?: emptyFamdPayload(now), worksheetIdsFromMarkdown(markdown), marker ?: UUID.randomUUID().toString(),
        )
    }

    private fun duplicateLeaf(directory: String, title: String, extension: String): String {
        val preferred = duplicatePreferredStem(title)
        var stem = nextFreeLeaf(directory, preferred, extension)
        if (extension != ".pdf") return stem
        var index = 2
        while (io.exists(companionPath(joinLeaf(directory, "$stem$extension"), FAMD_EXTENSION))) {
            stem = nextFreeLeaf(directory, "$preferred $index", extension)
            index += 1
            if (index > 10_000) throw IllegalArgumentException("Es konnte kein eindeutiger Name erzeugt werden.")
        }
        return stem
    }

    private fun joinLeaf(directory: String, leaf: String): String {
        val folder = directory.trim('/')
        return if (folder.isEmpty()) leaf else "$folder/$leaf"
    }

    private fun moveAside(files: List<String>, bundle: String, moved: MutableList<Pair<String, String>> = ArrayList()) {
        for (file in files.distinct()) {
            if (!io.exists(file)) continue
            val dest = "$bundle/$file"
            val parent = dest.substringBeforeLast('/', "")
            if (parent.isNotEmpty()) io.mkdir(parent)
            moved += file to dest
            io.move(file, dest)
        }
    }

    private fun referencedAssets(files: List<String>): List<String> {
        val found = linkedSetOf<String>()
        for (file in files) {
            if (extensionOf(file) !in setOf(".md", ".markdown", ".famd")) continue
            val text = io.read(file)?.decodeToString() ?: continue
            val id = noteInkId(text) ?: continue
            val asset = ".fanotes/assets/$id.json"
            if (io.exists(asset)) found += asset
        }
        return found.toList()
    }

    /** Brings the archive at [path] up to date with its working copy, for a reader of the file itself. */
    internal fun packForReading(path: String) {
        fanote?.let { workspace -> if (workspace.writable) workspace.pack(path) }
    }

    /**
     * A `.fanote` is one file: its working copy is packed first, then the archive is written under a free name as a
     * note of its own ([writeAsNewNote]). One this version cannot rewrite (a newer format, damaged) is copied as it is.
     */
    private fun duplicateFanote(path: String, now: String): String {
        fanote?.let { workspace -> if (workspace.writable) workspace.pack(path) }
        val size = io.size(path)
        if (size < 0) throw IllegalArgumentException("Die Notiz wurde nicht gefunden.")
        val parent = path.substringBeforeLast('/', "")
        val stem = duplicateLeaf(parent, titleOf(path), ch.fasrv.fanotes.fanote.FANOTE_EXTENSION)
        val target = if (parent.isEmpty()) "$stem${ch.fasrv.fanotes.fanote.FANOTE_EXTENSION}" else "$parent/$stem${ch.fasrv.fanotes.fanote.FANOTE_EXTENSION}"
        if (openVaultFanote(io, path)?.use { writeNewCopy(it, target, now) } != true) {
            val sha = io.openInput(path)?.use { streamSha256(it).first } ?: throw IllegalArgumentException("Die Notiz wurde nicht gefunden.")
            io.writeVerified(target, { io.openInput(path) ?: throw java.io.IOException("$path is gone") }, size, sha)
        }
        onSaved(target)
        return target
    }

    /**
     * [source] written to [target] through a temporary file as a note of its own; false when it cannot be rewritten.
     * A damaged entry throws: a rewrite would give the damaged bytes a checksum that fits, and the copy would pass.
     */
    private fun writeNewCopy(source: ch.fasrv.fanotes.fanote.FanoteArchive, target: String, now: String): Boolean {
        if (source.readOnly) return false
        try {
            source.verifyAll()
        } catch (error: Exception) {
            throw IllegalStateException(FANOTE_DAMAGED_COPY_MESSAGE, error)
        }
        val temp = java.io.File.createTempFile("fanote-copy", ".tmp")
        try {
            val written = runCatching { temp.outputStream().buffered().use { writeAsNewNote(source, now, it) } }.getOrNull() ?: return false
            if (runCatching { verifyArchiveFile(temp, written.contentHash) }.isFailure) return false
            val sha = temp.inputStream().use { streamSha256(it).first }
            io.writeVerified(target, { temp.inputStream() }, temp.length(), sha)
            return true
        } finally {
            temp.delete()
        }
    }

    private fun withFreshInkId(markdown: String, id: String): String {
        val current = noteInkId(markdown) ?: return ch.fasrv.fanotes.famd.attachNoteInk(markdown, id)
        return markdown.replaceFirst(
            Regex("""<!--\s*fanotes-ink:${Regex.escape(current)}\s*-->"""),
            "<!-- fanotes-ink:$id -->",
        )
    }

    private fun copyWorksheets(markdown: String): String {
        val copied = linkedMapOf<String, String>()
        for (id in worksheetIdsFromMarkdown(markdown).distinct()) {
            val recordPath = worksheetRecordPath(id) ?: continue
            val raw = io.read(recordPath)?.decodeToString() ?: continue
            val obj = (runCatching { parseJson(raw) }.getOrNull() as? JsonValue.Obj)?.deepCopy() as? JsonValue.Obj ?: continue
            val source = ch.fasrv.fanotes.famd.safeWorksheetSource(id, obj.string("sourceRelativePath")) ?: continue
            val bytes = io.read(source) ?: continue
            val newId = UUID.randomUUID().toString()
            val extension = source.substringAfterLast('.', "")
            val newSource = ".fanotes/worksheets/$newId.$extension"
            if (ch.fasrv.fanotes.famd.safeWorksheetSource(newId, newSource) == null) continue
            val newRecord = worksheetRecordPath(newId) ?: continue
            obj.put("id", jsonString(newId))
            obj.put("sourceRelativePath", jsonString(newSource))
            obj.put("dataRelativePath", jsonString(newRecord))
            io.write(newSource, bytes)
            io.write(newRecord, obj.stringify().encodeToByteArray())
            copied[id] = newId
        }
        if (copied.isEmpty()) return markdown
        return Regex("""<!--\s*fanotes-worksheet:([a-zA-Z0-9_-]{1,96})\s*-->""").replace(markdown) { match ->
            val next = copied[match.groupValues[1]] ?: return@replace match.value
            "<!-- fanotes-worksheet:$next -->"
        }
    }

    /** PDF for a `.fanote` PDF note (its manifest says so, read from the file's first kilobytes), else a text note. */
    private fun fanoteNodeKind(entry: VaultEntry): NoteKind =
        if (fanoteKindOf(io, entry) == ch.fasrv.fanotes.fanote.FanoteKind.PDF) NoteKind.PDF else NoteKind.MARKDOWN

    private fun buildTree(directory: String, includeFiles: Boolean): List<VaultNode> {
        return io.list(directory)
            .filter { !it.path.substringAfterLast('/').startsWith(".") }
            .mapNotNull { entry ->
                val name = entry.path.substringAfterLast('/')
                if (entry.directory && StoryFiles.isStoryFolder(entry.path)) {
                    VaultNode(name.removeSuffix(".story").removeSuffix(".STORY"), entry.path, NoteKind.STORY, entry.mtimeMs)
                } else if (entry.directory) {
                    VaultNode(name, entry.path, NoteKind.FOLDER, entry.mtimeMs, buildTree(entry.path, includeFiles))
                } else {
                    val extension = extensionOf(name)
                    when (extension) {
                        ".md", ".markdown" -> VaultNode(titleOf(name), entry.path, NoteKind.MARKDOWN, entry.mtimeMs)
                        ".pdf" -> VaultNode(titleOf(name), entry.path, NoteKind.PDF, entry.mtimeMs)
                        ch.fasrv.fanotes.fanote.FANOTE_EXTENSION -> VaultNode(titleOf(name), entry.path, fanoteNodeKind(entry), entry.mtimeMs)
                        // A `.famd` next to prose or a PDF is that note's companion, not a second note (desktop `famdSiblingPaths`).
                        FAMD_EXTENSION -> if (FAMD_SIBLING_EXTENSIONS.any { io.exists(companionPath(entry.path, it)) }) null
                            else VaultNode(titleOf(name), entry.path, NoteKind.MARKDOWN, entry.mtimeMs)
                        else -> if (includeFiles) listedFileKind(name)?.let { VaultNode(name, entry.path, it, entry.mtimeMs) } else null
                    }
                }
            }
            .sortedWith { left, right ->
                ch.fasrv.fanotes.desk.compareVaultEntries(
                    left.kind == NoteKind.FOLDER,
                    left.name,
                    right.kind == NoteKind.FOLDER,
                    right.name,
                )
            }
    }

}

/** Extensions that take part in a note family (prose, PDF, `.famd` sidecar). */
private val NOTE_FAMILY_EXTENSIONS = setOf(".md", ".markdown", ".pdf", FAMD_EXTENSION)
private val FAMILY_ENDINGS = NOTE_FAMILY_EXTENSIONS + ch.fasrv.fanotes.fanote.FANOTE_EXTENSION

/**
 * A file name as notes compare it: capitals and the two ways to write an umlaut make no other name. Windows, macOS and the
 * shared storage of a tablet keep only one of them, and the desktop holds them for one (`lowerName` in note-companions.cjs).
 */
internal fun nameKey(path: String): String =
    java.text.Normalizer.normalize(path.trimEnd('/').substringAfterLast('/'), java.text.Normalizer.Form.NFC).lowercase(java.util.Locale.GERMAN)

/** The names in the folder of [path], as [nameKey] compares them. */
internal fun VaultIo.namesBeside(path: String): Set<String> =
    list(path.trim('/').substringBeforeLast('/', "")).mapTo(HashSet()) { nameKey(it.path) }

internal fun VaultIo.standsIn(names: Set<String>, path: String): Boolean = nameKey(path) in names || exists(path)

/**
 * Whether a new file at [path] would take the name of another one, or the handwriting of another note. A note stem is one
 * family: `.md`/`.markdown` text, a `.pdf` and the shared `.famd` (or the `.fanote` with all of it). A PDF or a text nobody has
 * written on has no `.famd` yet, so the files themselves block each other (desktop `entryNameBlocked`, `stemGroupTaken`).
 * [own]: the note's own files, as keys, which go along.
 */
internal fun VaultIo.nameTaken(path: String, names: Set<String> = namesBeside(path), own: Set<String> = emptySet()): Boolean {
    if (nameKey(path) !in own && standsIn(names, path)) return true
    if (extensionOf(path) !in FAMILY_ENDINGS) return false
    return FAMILY_ENDINGS.map { companionPath(fanoteStem(path), it) }.any { nameKey(it) != nameKey(path) && nameKey(it) !in own && standsIn(names, it) }
}

/** Notes whose handwriting lives in a `.famd` of the same name. */
private val FAMD_SIBLING_EXTENSIONS = listOf(".md", ".markdown", ".pdf")

private fun jsonObject(vararg pairs: Pair<String, JsonValue>) = JsonValue.Obj().also { obj ->
    for ((key, value) in pairs) obj.fields[key] = value
}

/**
 * New path for a rename in the same folder. A file keeps its extension even
 * when the typed name includes `.md` or `.pdf`. A folder stays a folder.
 */
/**
 * Destination of a move into [destFolder]. A name that is already there,
 * or whose companion is already there, becomes "Name 2", then "Name 3".
 * Moving a folder into itself is refused. The same parent is a no-op.
 */
fun movedVaultPath(path: String, destFolder: String, occupied: (String) -> Boolean): String {
    val normalized = path.replace('\\', '/').trim('/')
    val dest = destFolder.replace('\\', '/').trim('/')
    if (normalized.isEmpty()) throw IllegalArgumentException("Der Eintrag wurde nicht gefunden.")
    if (dest == normalized || dest.startsWith("$normalized/")) {
        throw IllegalArgumentException("Ein Ordner kann nicht in sich selbst verschoben werden.")
    }
    if (normalized.substringBeforeLast('/', "") == dest) return normalized
    val name = normalized.substringAfterLast('/')
    val extension = extensionOf(name)
    val base = if (extension.isEmpty()) name else name.removeSuffix(extension)
    val companionExt = when {
        name.endsWith(".md", true) || name.endsWith(".markdown", true) || name.endsWith(".pdf", true) -> ".famd"
        name.endsWith(".famd", true) -> ".md"
        else -> ""
    }
    fun join(folder: String, leaf: String) = if (folder.isEmpty()) leaf else "$folder/$leaf"
    fun companionsOf(candidate: String): List<String> {
        if (companionExt.isEmpty()) return emptyList()
        val stem = candidate.replace(Regex("""\.[^.]+$"""), "")
        // A `.famd` pairs with a `.markdown` prose file as well as with a `.md` one.
        return if (companionExt == ".md") listOf("$stem.md", "$stem.markdown") else listOf(stem + companionExt)
    }
    for (index in 1..10_000) {
        val candidateName = if (index == 1) name else "$base $index$extension"
        val candidate = join(dest, candidateName)
        if (!occupied(candidate) && companionsOf(candidate).none(occupied)) return candidate
    }
    throw IllegalArgumentException("Es konnte kein eindeutiger Name erzeugt werden.")
}

fun renamedVaultPath(path: String, nextName: String, folder: Boolean): String {
    val trimmed = nextName.trim()
    if (trimmed.isEmpty()) throw IllegalArgumentException("Der Name darf nicht leer sein.")
    val story = folder && path.endsWith(".story", ignoreCase = true)
    val kept = path.substringAfterLast('/').let { leafName -> leafName.lastIndexOf('.').let { dot -> if (dot <= 0) "" else leafName.substring(dot) } }
    // A typed extension that repeats the file's own is dropped; a media file keeps its own extension, never `.famd`.
    val stemInput = when {
        story -> trimmed.replace(Regex("""\.story$""", RegexOption.IGNORE_CASE), "")
        folder -> trimmed
        else -> trimmed.replace(Regex("""\.(md|markdown|pdf|fanote)$""", RegexOption.IGNORE_CASE), "")
            .let { if (kept.isNotEmpty() && it.endsWith(kept, ignoreCase = true) && it.length > kept.length) it.dropLast(kept.length) else it }
    }
    val stem = safeNoteName(stemInput)
    val leaf = when {
        story -> "$stem.story"
        folder -> stem
        else -> stem + kept.ifBlank { ".md" }
    }
    val parent = path.substringBeforeLast('/', "")
    return if (parent.isEmpty()) leaf else "$parent/$leaf"
}

private val WINDOWS_DEVICE_NAME = Regex("^(?:con|prn|aux|nul|conin\\$|conout\\$|com[0-9¹²³]|lpt[0-9¹²³])$", RegexOption.IGNORE_CASE)

fun safeNoteName(raw: String): String {
    val cleaned = raw.replace(Regex("""[\\/:*?"<>|\u0000-\u001F]"""), " ").replace(Regex("""\s+"""), " ").trim { it == ' ' || it == '.' }
    // Windows cannot store a name that ends in a space or a dot, nor one of its device names: the laptop would leave the file out.
    val name = cleaned.take(120).trimEnd(' ', '.')
    val base = name.substringBefore('.')
    return if (WINDOWS_DEVICE_NAME.matches(base.trim())) "${base.trim()}-${name.substring(base.length)}" else name.ifBlank { "Note" }
}

fun extensionOf(path: String): String {
    val name = path.substringAfterLast('/')
    val dot = name.lastIndexOf('.')
    return if (dot <= 0) "" else name.substring(dot).lowercase()
}

fun titleOf(path: String): String = withoutNoteEnding(path.substringAfterLast('/'))

private val untitledNoteTitle = Regex("""^Untitled(?: note)?(?: (\d+))?$""")
private val conflictNoteTitle = Regex("""^(.*?) \((?:${ch.fasrv.fanotes.sync.CONFLICT_WORDS}) (.+) (\d{4})-(\d{2})-(\d{2}) (\d{2})-(\d{2})\)$""")

/**
 * Display title only. The stored file name stays unchanged.
 * Desktop names such as "Untitled note" use [untitled]. A conflict copy shows a normal clock.
 */
fun displayNoteTitle(title: String, untitled: String): String {
    val conflict = conflictNoteTitle.matchEntire(title)
    if (conflict != null) {
        val stem = localizedUntitled(conflict.groupValues[1], untitled)
        val device = conflict.groupValues[2]
        val year = conflict.groupValues[3]
        val month = conflict.groupValues[4].toIntOrNull() ?: return title
        val day = conflict.groupValues[5].toIntOrNull() ?: return title
        val hour = conflict.groupValues[6]
        val minute = conflict.groupValues[7]
        return "$stem (Konflikt $device $day.$month.$year $hour:$minute)"
    }
    return localizedUntitled(title, untitled)
}

private fun localizedUntitled(title: String, untitled: String): String {
    val match = untitledNoteTitle.matchEntire(title) ?: return title
    val number = match.groupValues[1]
    return if (number.isBlank()) untitled else "$untitled $number"
}

fun normalize(path: String): String {
    val cleaned = path.replace('\\', '/').trim().trim('/')
    if (cleaned.isEmpty() || cleaned.length > 1024 || cleaned.contains('\u0000') || cleaned.contains("//")) {
        throw IllegalArgumentException("Invalid vault path")
    }
    if (cleaned.split('/').any { it.isEmpty() || it == "." || it == ".." }) throw IllegalArgumentException("Invalid vault path")
    return cleaned
}

/**
 * True when [path] is a FaNotes data file (`.fanotes/…json`) that already holds exactly [bytes]. Such a write is
 * skipped: rewriting unchanged data gives sync a new version to carry and another device a chance to clash with it.
 */
fun VaultIo.holdsSameDataFile(path: String, bytes: ByteArray): Boolean {
    val normal = path.replace('\\', '/').trim('/')
    if (!normal.startsWith(".fanotes/") || !normal.endsWith(".json", ignoreCase = true)) return false
    if (size(normal) != bytes.size.toLong()) return false
    return runCatching { read(normal)?.contentEquals(bytes) == true }.getOrDefault(false)
}

/** Real directory vault. Writes are temp-file plus move, and `*.tmp` is skipped by sync. */
class DirectoryVault(val root: Path) : VaultIo {
    override val historyMoves = HistoryMoves(this)

    override fun read(path: String): ByteArray? {
        val target = resolve(path)
        if (!Files.isRegularFile(target)) return null
        return Files.readAllBytes(target)
    }

    override fun readHead(path: String, maxBytes: Int): VaultHead? {
        val target = resolve(path)
        if (!Files.isRegularFile(target)) return null
        return Files.newInputStream(target).use { readHeadFrom(it, maxBytes, Files.size(target)) }
    }

    /**
     * Test seam: runs after the temp file is complete and synced, before it is checked and moved over the target.
     * Throwing there is a crash between the two steps; changing the file is a write that did not land as meant.
     */
    internal var afterTempWrite: ((Path) -> Unit)? = null

    /**
     * Temp file, synced to the device, read back and compared with [bytes] (a note's bytes were checked for header,
     * length and checksum by [NoteStore.save] already, so equal bytes read back intact), then moved over the target
     * and the directory synced. A crash at any point leaves either
     * the old file or the new one, never a short one; a temp file that did not read back is deleted and the old file
     * stays.
     */
    override fun write(path: String, bytes: ByteArray) {
        if (holdsSameDataFile(path, bytes)) return
        val target = resolve(path)
        Files.createDirectories(target.parent)
        // Not "<name>.<uuid>.tmp": a long name plus the suffix passes the 255-byte name limit.
        val temp = target.resolveSibling(".${UUID.randomUUID()}.tmp")
        try {
            FileChannel.open(temp, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE).use { channel ->
                val buffer = java.nio.ByteBuffer.wrap(bytes)
                while (buffer.hasRemaining()) channel.write(buffer)
                channel.force(true)
            }
            afterTempWrite?.invoke(temp)
            if (!sameBytes(temp, bytes)) throw java.io.IOException("The new version of $path did not read back intact")
        } catch (error: Throwable) {
            runCatching { Files.deleteIfExists(temp) }
            throw error
        }
        replaceWithTemp(temp, target)
    }

    override fun writeStream(path: String, input: java.io.InputStream, maxBytes: Long): Long {
        val target = resolve(path)
        Files.createDirectories(target.parent)
        val temp = target.resolveSibling(".${UUID.randomUUID()}.tmp")
        try {
            val written = java.io.FileOutputStream(temp.toFile()).use { stream ->
                val count = copyBounded(input, stream, maxBytes)
                stream.flush()
                stream.fd.sync()
                count
            }
            if (Files.size(temp) != written) throw java.io.IOException("The new version of $path did not read back intact")
            replaceWithTemp(temp, target)
            return written
        } catch (error: Throwable) {
            runCatching { Files.deleteIfExists(temp) }
            throw error
        }
    }

    override fun openSource(path: String): ch.fasrv.fanotes.fanote.FanoteSource? {
        val target = resolve(path)
        if (!Files.isRegularFile(target)) return null
        return ch.fasrv.fanotes.fanote.ChannelFanoteSource(FileChannel.open(target, StandardOpenOption.READ))
    }

    override fun openInput(path: String): java.io.InputStream? {
        val target = resolve(path)
        if (!Files.isRegularFile(target)) return null
        return Files.newInputStream(target)
    }

    /** The local file behind a vault path (for readers that need a real file, such as the PDF renderer). */
    fun fileOf(path: String): java.io.File = resolve(path).toFile()

    override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) =
        placeVerified(path, open, size, sha256, ::replaceWithTemp)

    override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
        if (exists(path)) return false
        try {
            placeVerified(path, open, size, sha256) { temp, target ->
                try {
                    Files.createLink(target, temp)
                    runCatching { Files.delete(temp) }
                } catch (error: java.nio.file.FileAlreadyExistsException) {
                    throw error
                } catch (_: Exception) {
                    // Shared storage has no links. A move without REPLACE_EXISTING looks once more itself.
                    Files.move(temp, target)
                }
                syncDirectory(target.parent)
            }
        } catch (_: java.nio.file.FileAlreadyExistsException) {
            return false
        }
        return true
    }

    private fun placeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, place: (Path, Path) -> Unit) {
        val target = resolve(path)
        Files.createDirectories(target.parent)
        val temp = target.resolveSibling(".${UUID.randomUUID()}.tmp")
        try {
            java.io.FileOutputStream(temp.toFile()).use { stream ->
                open().use { input -> copyBounded(input, stream, size) }
                stream.flush()
                stream.fd.sync()
            }
            afterTempWrite?.invoke(temp)
            val actual = Files.newInputStream(temp).use { streamSha256(it) }
            if (actual.first != sha256 || actual.second != size) throw java.io.IOException("The new version of $path did not read back intact")
            place(temp, target)
        } catch (error: Throwable) {
            runCatching { Files.deleteIfExists(temp) }
            throw error
        }
    }

    /** Streams [file] against [expected] without a second full copy in memory. */
    private fun sameBytes(file: Path, expected: ByteArray): Boolean {
        if (Files.size(file) != expected.size.toLong()) return false
        Files.newInputStream(file).use { input ->
            val buffer = ByteArray(64 * 1024)
            var offset = 0
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                if (offset + read > expected.size) return false
                for (index in 0 until read) if (buffer[index] != expected[offset + index]) return false
                offset += read
            }
            return offset == expected.size
        }
    }

    private fun replaceWithTemp(temp: Path, target: Path) {
        try {
            Files.move(temp, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } catch (_: AtomicMoveNotSupportedException) {
            Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING)
        }
        syncDirectory(target.parent)
    }

    /** Makes the rename itself durable. Not every file system lets a directory be opened for this; then it is skipped. */
    private fun syncDirectory(directory: Path?) {
        if (directory == null) return
        try {
            FileChannel.open(directory, StandardOpenOption.READ).use { it.force(true) }
        } catch (_: Exception) {
            // Directory fsync is not supported here (e.g. some FUSE mounts); the file itself is already synced.
        }
    }

    override fun isReadOnly(path: String): Boolean {
        val target = resolve(path)
        if (!Files.isRegularFile(target)) return false
        // The mode bits decide (desktop: `(mode & 0o222) === 0`); `isWritable` is the fallback off POSIX file systems.
        val bits = try {
            Files.getPosixFilePermissions(target)
        } catch (_: Exception) {
            return !Files.isWritable(target)
        }
        val writeBits = setOf(
            java.nio.file.attribute.PosixFilePermission.OWNER_WRITE,
            java.nio.file.attribute.PosixFilePermission.GROUP_WRITE,
            java.nio.file.attribute.PosixFilePermission.OTHERS_WRITE,
        )
        return bits.none { it in writeBits } || !Files.isWritable(target)
    }

    override fun delete(path: String) {
        val target = resolve(path)
        if (Files.isDirectory(target)) {
            deleteTree(target)
        } else {
            Files.deleteIfExists(target)
        }
    }

    override fun move(from: String, to: String) {
        val source = resolve(from)
        val target = resolve(to)
        if (!Files.exists(source)) return
        if (Files.exists(target)) throw IllegalArgumentException("An diesem Ort existiert bereits ein Eintrag mit diesem Namen.")
        Files.createDirectories(target.parent)
        Files.move(source, target)
    }

    override fun mkdir(path: String) {
        Files.createDirectories(resolve(path))
    }

    override fun freeBytes(): Long = runCatching { Files.getFileStore(root).usableSpace }.getOrDefault(-1L)

    override fun exists(path: String) = Files.exists(resolve(path))

    override fun size(path: String): Long {
        val target = resolve(path)
        return if (Files.isRegularFile(target)) target.toFile().length() else -1L
    }

    override fun mtime(path: String): Long {
        val target = resolve(path)
        return if (Files.exists(target)) Files.getLastModifiedTime(target).toMillis() else 0L
    }

    /** Test seam of [DirectoryLook]: runs before an entry is looked at, so that a test can move it away right then. */
    internal var beforeLook: ((Path) -> Unit)? = null

    override fun list(directory: String): List<VaultEntry> =
        DirectoryLook(root, beforeLook).entries(if (directory.isBlank()) root else resolve(directory))

    override fun walkFiles(): List<VaultEntry> = DirectoryLook(root, beforeLook).files()

    private fun resolve(path: String): Path {
        val normal = normalize(path)
        val target = root.resolve(normal).normalize()
        if (!target.startsWith(root)) throw IllegalArgumentException("Path escapes the vault")
        return target
    }
}
