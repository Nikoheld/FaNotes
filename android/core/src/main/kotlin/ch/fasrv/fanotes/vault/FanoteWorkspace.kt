package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FamdIntegrity
import ch.fasrv.fanotes.famd.famdIntegrity
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import ch.fasrv.fanotes.fanote.FanoteArchive
import ch.fasrv.fanotes.fanote.FanoteEntryData
import ch.fasrv.fanotes.fanote.FanoteEntryRecord
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteStreamInput
import ch.fasrv.fanotes.fanote.fanoteContentHash
import ch.fasrv.fanotes.fanote.isStoredByName
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.openFanoteFile
import ch.fasrv.fanotes.fanote.writeFanoteTo
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/*
 * The working model of FANOTE_FORMAT.md section 7 on Android: a `.fanote` is edited unpacked in app storage and the
 * archive is written at safe points (idle, periodically, leaving the note, the app going to the background, recovery
 * at start). The working copy of `Bio/Zelle.fanote` is a tiny legacy vault (`tree/Bio/Zelle.md`, `tree/Bio/Zelle.famd`,
 * `tree/.fanotes/worksheets/...`), so the existing NoteStore reads and saves it unchanged; packing maps it back with
 * the fixed mapping of FanoteFamily. Archives are written deterministically, read back before they replace the note,
 * and never written when the content did not change.
 */

/** "Never rendered" preview source: the contentHash of no entries. Always differs from a real note's hash (stale). */
val UNRENDERED_PREVIEW_SOURCE: String = fanoteContentHash(emptyMap())

/** Stored data above which a note packs less often (FANOTE_FORMAT.md 7.3). */
const val LARGE_FANOTE_BYTES = 32L * 1024 * 1024

/** The message when a copy of a damaged note was refused. */
const val FANOTE_DAMAGED_COPY_MESSAGE = "Diese Notiz ist beschädigt und wurde nicht kopiert."

/** The message for a `.fanote` that a newer FaNotes wrote (minReaderVersion) and that has no preview to show. */
const val FANOTE_NEEDS_UPDATE_MESSAGE = "Diese Notiz wurde mit einer neueren FaNotes-Version erstellt. Bitte aktualisiere FaNotes, um sie zu öffnen."

/** A save of a note whose name another one has, with nothing left to put it into: the editor keeps the edit. */
const val FANOTE_OTHER_NOTE_MESSAGE = "Unter diesem Namen liegt jetzt eine andere Notiz. Deine Änderungen sind noch nicht gespeichert."

/** A save into a working copy that was packed and closed meanwhile: the editor saves again into a fresh one. */
const val FANOTE_SESSION_CLOSED_MESSAGE = "Die Notiz wurde inzwischen gespeichert und neu geöffnet. Bitte noch einmal speichern."

/** The message for an edit of a `.fanote` while writing the new format is switched off. */
const val FANOTE_READ_ONLY_MESSAGE = "Notizen im neuen Format (.fanote) lassen sich erst bearbeiten, wenn unter Einstellungen → Konto & Sync „Neues Notizformat“ eingeschaltet ist."

/** Placeholder preview (FANOTE_FORMAT.md 6.3): a one-page PDF saying the preview is made on the computer. */
fun placeholderPreviewPdf(): ByteArray {
    val text = "BT /F1 18 Tf 72 720 Td (Vorschau wird auf dem Computer erstellt.) Tj ET"
    val objects = listOf(
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        "<< /Length ${text.length} >>\nstream\n$text\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    )
    val out = StringBuilder("%PDF-1.4\n")
    val offsets = ArrayList<Int>()
    objects.forEachIndexed { index, body ->
        offsets.add(out.length)
        out.append("${index + 1} 0 obj\n$body\nendobj\n")
    }
    val xref = out.length
    out.append("xref\n0 ${objects.size + 1}\n0000000000 65535 f \n")
    for (offset in offsets) out.append("%010d 00000 n \n".format(offset))
    out.append("trailer\n<< /Size ${objects.size + 1} /Root 1 0 R >>\nstartxref\n$xref\n%%EOF\n")
    return out.toString().toByteArray(Charsets.US_ASCII)
}

/**
 * The sync's last look at the file [path] and its [change] (a write, a delete) in one step: [change] runs only while the
 * file still has the SHA-256 [expected] (null: while there is none), else null. For a `.fanote` both happen under the
 * lock of its note, which every save and pack of the working copy takes: neither side writes over what the other just
 * put there. The task list and the calendar share one lock under their old and their new name, as their writer
 * ([writeManagedNoteClosing]) does. Hold no lock of your own that a save or a pack could wait for, and download or merge before.
 */
fun <T : Any> ifFileUnchanged(io: VaultIo, workspace: FanoteWorkspace?, path: String, expected: String?, change: () -> T): T? {
    fun look(): T? {
        // A read that fails decides nothing: the sync looks again later.
        val current = try {
            if (io.exists(path)) io.openInput(path)?.use { streamSha256(it).first } ?: return null else null
        } catch (_: java.io.IOException) {
            return null
        }
        if (current != expected) return null
        // Told directly: its size and time could be those of the version before.
        return try { change() } finally { workspace?.fileReplaced(path) }
    }
    val locked = if (isFanotePath(path)) path else listArchiveOf(path)
    // A save asks whose the `.famd` of a shared name is and writes it in one step: no file of the name comes in between.
    fun alone() = NameLocks.holding(path, ::look)
    return if (workspace != null && locked != null) workspace.locked(locked, ::alone) else alone()
}

/** `Kalender.fanote` for `Kalender.md`, the same for the task list; null for every other file. */
private fun listArchiveOf(path: String): String? =
    normalize(path).let { clean -> ch.fasrv.fanotes.sync.ManagedKind.entries.firstOrNull { it.path == clean }?.let { fanoteTwinOf(it.path) } }

private fun isListArchive(path: String): Boolean =
    normalize(path).let { clean -> ch.fasrv.fanotes.sync.ManagedKind.entries.any { clean == it.path || clean == fanoteTwinOf(it.path) } }

class FanoteWorkspaceOptions(
    val generator: FanoteGenerator,
    /** Names this device in a conflict copy, as the sync does. */
    val deviceName: () -> String = { "Android" },
    /** The feature flag: without it `.fanote` notes open read-only and no archive is ever written. */
    val writable: () -> Boolean = { false },
    val now: () -> Long = System::currentTimeMillis,
    /**
     * Renders a preview for a note that has none (the tablet's `writeNotePdf`): gets the working-copy vault and the
     * main legacy path inside it. Null or a null result: the placeholder. Android previews are always stored stale,
     * so the next desktop renders the real one.
     */
    val renderPreview: ((VaultIo, String) -> ByteArray?)? = null,
    /** The sync's per-file limit (`usage.maxFileBytes`); an archive that would pass it gets the placeholder preview. */
    val maxArchiveBytes: () -> Long = { Long.MAX_VALUE },
    /** A note's archive was written (or a conflict copy beside it): sync and indexes are told as after a save. */
    val onPacked: (String) -> Unit = {},
    /** Where the work of a working copy goes whose session.json cannot be read any more ([FanoteWorkspace.recover]). */
    val recovery: () -> NoteRecovery? = { null },
    /** Diagnostics: a session that could not be recovered or packed is kept and reported, never deleted. */
    val onProblem: (String, Throwable) -> Unit = { _, _ -> },
    /** Test seam: runs after the new archive was written to its temp file, before it is checked. */
    val afterTempWrite: ((File) -> Unit)? = null,
)

sealed class FanotePackResult {
    /** Nothing changed since the archive was written: nothing written. */
    data object Clean : FanotePackResult()

    /** The archive was written with the working copy's content. */
    data class Written(val size: Long, val contentHash: String) : FanotePackResult()

    /** The archive changed meanwhile and both sides were merged entry by entry. */
    data class Merged(val contentHash: String) : FanotePackResult()

    /** Both sides changed the same entry: this device's version was kept as [copyPath] beside the note. */
    data class Conflict(val copyPath: String) : FanotePackResult()

    /** The session is read-only or the flag is off: nothing may be written. */
    data object ReadOnly : FanotePackResult()
}

/** One open `.fanote`: its working copy and what it was opened from. */
class FanoteSession internal constructor(
    val path: String,
    val dir: File,
    internal var meta: SessionMeta,
    vault: VaultIo,
    noteReadLimit: () -> Long,
    deviceName: () -> String,
    onEdited: (FanoteSession) -> Unit,
) {
    val treeRoot: File get() = File(dir, "tree")
    internal val treeVault = DirectoryVault(treeRoot.toPath())

    /** Set when the working copy was packed and removed: a late write must not land in a folder nobody packs. */
    @Volatile
    internal var closed = false

    /** Counts the edits reported for this working copy; a pack tells an edit made while it ran by it. */
    internal val edits = java.util.concurrent.atomic.AtomicLong()

    /** The working copy as a vault: history snapshots go to the real vault (keyed by the legacy path), the rest stays here. */
    val treeIo: VaultIo = SessionTreeIo(treeVault, vault, ::touched, { onEdited(this) }, { meta.created }) { if (closed) throw IllegalStateException(FANOTE_SESSION_CLOSED_MESSAGE) }
    val kind: FanoteKind get() = FanoteKind.of(meta.kind) ?: FanoteKind.PDF
    val readOnly: Boolean get() = meta.readOnly

    /** The legacy path of the note inside the working copy (`Bio/Zelle.md`, `.famd` or `.pdf`). */
    val mainTreePath: String get() = legacyMainPath(kind, folderOf(path), fanoteStem(path).substringAfterLast('/'), meta.legacyExtension)

    /** The legacy PDF path inside the working copy (`Bio/Zelle.pdf`) for side pages and the renderer. */
    val pdfTreePath: String get() = legacyMainPath(FanoteKind.PDF, folderOf(path), fanoteStem(path).substringAfterLast('/'), null)

    /** The store that edits the working copy. */
    val store: NoteStore = NoteStore(treeIo, onSaved = { onEdited(this) }, noteReadLimit = noteReadLimit, deviceName = deviceName, vaultAround = vault)

    /**
     * The app wrote or removed [treePath]: its stamp goes, and session.json says so with the mark of the edit. At the
     * next start a file that is missing or short although its stamp is there was lost in a power cut ([judgeLeftover]).
     */
    private fun touched(treePath: String) = synchronized(this) {
        val changed = normalize(treePath)
        val stem = fanoteStem(path).substringAfterLast('/')
        meta = meta.copy(stamps = meta.stamps.filterKeys { legacyPathOf(it, folderOf(path), stem, meta.legacyExtension) != changed })
    }

    /** A real file of the working copy (the extracted `document.pdf` for the renderer). */
    fun treeFile(treePath: String): File = treeVault.fileOf(treePath)

    val dirty: Boolean get() = meta.dirty
    val lastEditAt: Long get() = meta.lastEditAt
    val lastPackAt: Long get() = meta.lastPackAt
}

private fun folderOf(path: String) = path.substringBeforeLast('/', "")

/** The working copy's vault: `.fanotes/history/` goes to the real vault so snapshots outlive the session. */
private class SessionTreeIo(
    private val tree: DirectoryVault,
    private val vault: VaultIo,
    private val touched: (String) -> Unit,
    private val edited: () -> Unit,
    private val created: () -> String?,
    private val open: () -> Unit,
) : VaultIo by tree {
    private fun history(path: String) = normalize(path).startsWith(".fanotes/history/")
    override fun read(path: String) = if (history(path)) vault.read(path) else tree.read(path)
    override fun write(path: String, bytes: ByteArray) = if (history(path)) vault.write(path, bytes) else { open(); tree.write(path, bytes); touched(path) }
    override fun delete(path: String) {
        if (history(path)) return vault.delete(path)
        open()
        // Written down before the file goes: at the next start a file that is missing without it was lost and comes back.
        touched(path)
        edited()
        try {
            tree.delete(path)
        } finally {
            // Once more for a pack that read the working copy in between: it must not call the note saved.
            edited()
        }
    }
    override fun move(from: String, to: String) = if (history(from)) vault.move(from, to) else { open(); tree.move(from, to); touched(from); touched(to) }
    override fun exists(path: String) = if (history(path)) vault.exists(path) else tree.exists(path)
    override fun mtime(path: String) = if (history(path)) vault.mtime(path) else tree.mtime(path)
    override fun size(path: String) = if (history(path)) vault.size(path) else tree.size(path)
    // The top folder has no name: it is the working copy's own.
    override fun list(directory: String) = if (directory.isNotEmpty() && history("$directory/")) vault.list(directory) else tree.list(directory)
    override fun mkdir(path: String) = if (history("$path/")) vault.mkdir(path) else tree.mkdir(path)
    override fun readHead(path: String, maxBytes: Int) = if (history(path)) vault.readHead(path, maxBytes) else tree.readHead(path, maxBytes)
    override fun freeBytes(): Long = vault.freeBytes()
    override val historyMoves get() = vault.historyMoves
    override val noteCreated get() = created()
}

/** No file has this time: the archive is compared by its content at the next look. */
private const val ARCHIVE_TIME_UNKNOWN = -1L

/**
 * A file's time moves in steps (some ms, 2 s on FAT, whole seconds from some providers): two versions in one step have the
 * same time, and perhaps the same size. A time is trusted once the content was compared this long after it was first seen
 * ([FanoteWorkspace.settleTimes]). Only our own clock measures this span; it is never compared with a file's time, because the
 * clock of a network folder can be hours off.
 */
private const val ARCHIVE_TIME_SETTLES_MS = 3_000L

private class WrittenArchive(val contentHash: String, val size: Long, val sha256: String)

/** The files of the working copy [dir] by the entry of the archive each belongs to. [tree] is its folder of that name. */
internal fun workingCopyEntries(dir: File, tree: DirectoryVault, path: String, legacyExtension: String?): LinkedHashMap<String, File> {
    val result = LinkedHashMap<String, File>()
    val folder = folderOf(path)
    val stem = fanoteStem(path).substringAfterLast('/')
    for (name in listOf(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD, ENTRY_NOTE_FAMD, ENTRY_DOCUMENT_PDF, ENTRY_SIDE_PAGES)) {
        val file = tree.fileOf(legacyPathOf(name, folder, stem, legacyExtension)!!)
        if (file.isFile) result[name] = file
    }
    for ((from, prefix) in listOf(WORKSHEETS_DIR to ch.fasrv.fanotes.fanote.DIR_PICTURES, INK_ASSETS_DIR to ch.fasrv.fanotes.fanote.DIR_ASSETS)) {
        val files = File(dir, "tree/$from").listFiles()?.filter { it.isFile && !it.name.startsWith(".") }.orEmpty()
        for (file in files.sortedBy { it.name }) result[prefix + file.name] = file
    }
    val extra = File(dir, "extra")
    if (extra.isDirectory) {
        extra.walkTopDown().filter { it.isFile }.forEach { file -> result[file.relativeTo(extra).invariantSeparatorsPath] = file }
    }
    return result
}

/** session.json: what the working copy was opened from. Written atomically after every change. */
internal data class SessionMeta(
    val path: String,
    val kind: String,
    val readOnly: Boolean,
    val archiveSha256: String?,
    val archiveSize: Long,
    val archiveMtime: Long,
    /** When [archiveSize] and [archiveMtime] were first seen; 0 once they are trusted ([ARCHIVE_TIME_SETTLES_MS]). */
    val archiveSeenAt: Long,
    val baseContentHash: String,
    /** Entry -> SHA-256 as opened (the merge base of 7.5), preview excluded. */
    val baseHashes: Map<String, String>,
    val created: String,
    val title: String,
    val legacyExtension: String?,
    val previewSource: String?,
    val unknownKeys: Map<String, JsonValue>,
    val openedAt: Long,
    val dirty: Boolean,
    val lastEditAt: Long,
    val lastPackAt: Long,
    /** Working-copy file -> "size:mtime:sha256", so a pack hashes only what changed. */
    val stamps: Map<String, String> = emptyMap(),
) {
    fun toJson(): String {
        val obj = JsonValue.Obj()
        obj.put("v", jsonNumber(1.0))
        obj.put("path", jsonString(path))
        obj.put("kind", jsonString(kind))
        obj.put("readOnly", JsonValue.Bool(readOnly))
        obj.put("archiveSha256", archiveSha256?.let { jsonString(it) } ?: JsonValue.Null)
        obj.put("archiveSize", jsonNumber(archiveSize.toDouble()))
        obj.put("archiveMtime", jsonNumber(archiveMtime.toDouble()))
        obj.put("archiveSeenAt", jsonNumber(archiveSeenAt.toDouble()))
        obj.put("baseContentHash", jsonString(baseContentHash))
        obj.put("baseHashes", JsonValue.Obj(LinkedHashMap(baseHashes.toSortedMap().mapValues { jsonString(it.value) })))
        obj.put("created", jsonString(created))
        obj.put("title", jsonString(title))
        obj.put("legacyExtension", legacyExtension?.let { jsonString(it) } ?: JsonValue.Null)
        obj.put("previewSource", previewSource?.let { jsonString(it) } ?: JsonValue.Null)
        obj.put("unknownKeys", JsonValue.Obj(LinkedHashMap(unknownKeys)))
        obj.put("openedAt", jsonNumber(openedAt.toDouble()))
        obj.put("dirty", JsonValue.Bool(dirty))
        obj.put("lastEditAt", jsonNumber(lastEditAt.toDouble()))
        obj.put("lastPackAt", jsonNumber(lastPackAt.toDouble()))
        obj.put("stamps", JsonValue.Obj(LinkedHashMap(stamps.toSortedMap().mapValues { jsonString(it.value) })))
        return obj.stringify()
    }

    companion object {
        fun parse(text: String): SessionMeta {
            val obj = parseJson(text) as JsonValue.Obj
            fun str(key: String) = obj.string(key) ?: throw IllegalStateException("session.json lacks $key")
            fun num(key: String) = obj.double(key)?.toLong() ?: 0L
            fun bool(key: String) = (obj[key] as? JsonValue.Bool)?.value ?: false
            fun strings(key: String) = (obj[key] as? JsonValue.Obj)?.fields?.mapValues { (it.value as JsonValue.Str).value }.orEmpty()
            return SessionMeta(
                path = str("path"),
                kind = str("kind"),
                readOnly = bool("readOnly"),
                archiveSha256 = obj.string("archiveSha256"),
                archiveSize = num("archiveSize"),
                archiveMtime = num("archiveMtime"),
                // A working copy of an older version does not say: its next look compares the content.
                archiveSeenAt = obj.double("archiveSeenAt")?.toLong() ?: 1L,
                baseContentHash = str("baseContentHash"),
                baseHashes = strings("baseHashes"),
                created = str("created"),
                title = str("title"),
                legacyExtension = obj.string("legacyExtension"),
                previewSource = obj.string("previewSource"),
                unknownKeys = (obj["unknownKeys"] as? JsonValue.Obj)?.fields?.toMap().orEmpty(),
                openedAt = num("openedAt"),
                dirty = bool("dirty"),
                lastEditAt = num("lastEditAt"),
                lastPackAt = num("lastPackAt"),
                stamps = strings("stamps"),
            )
        }
    }
}

private fun sha256HexOf(text: String): String =
    MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it.toInt() and 0xff) }

private fun fileSha256(file: File): String = FileInputStream(file).use { streamSha256(it).first }

/**
 * The open `.fanote` sessions of one vault. [root] is `noBackupFilesDir/fanote-work/<vaultHash>` (not the cache,
 * which the system may purge). Thread-safe per session; the app calls it from its IO dispatcher.
 */
class FanoteWorkspace(
    val io: VaultIo,
    val root: File,
    val options: FanoteWorkspaceOptions,
    private val noteReadLimit: () -> Long = ::defaultNoteReadLimit,
) {
    private val sessions = ConcurrentHashMap<String, FanoteSession>()
    private val locks = ConcurrentHashMap<String, Any>()

    private fun lockOf(path: String): Any = locks.getOrPut(path) { Any() }

    private fun sessionDir(path: String): File = File(root, sha256HexOf(normalize(path)).take(24))

    /** Sessions open right now (paths). */
    fun openPaths(): Set<String> = sessions.keys.toSet()

    /** The open session of [path], if any (no I/O). */
    fun sessionIfOpen(path: String): FanoteSession? = sessions[normalize(path)]

    val writable: Boolean get() = options.writable()

    /**
     * The working copy of [path], unpacked on first use. A session left on disk (the app was killed) is reused when
     * the archive is still the one it was opened from; a clean session whose archive changed (sync) is opened again.
     */
    fun open(path: String): FanoteSession {
        val normalized = normalize(path)
        synchronized(lockOf(normalized)) {
            sessions[normalized]?.let { existing ->
                if (!archiveChanged(existing)) return existing
                // The note changed elsewhere (sync). A working copy without edits starts again from it; one with edits
                // (by its flag or, should a flag have been lost, by its content) is merged or kept as a copy first.
                if (!existing.dirty && !hasChangesLocked(existing)) return reopen(existing)
                packLocked(existing, force = true)
                sessions[normalized]?.let { if (!it.dirty && !hasChangesLocked(it)) return reopen(it) else return it }
                return unpack(normalized)
            }
            val dir = sessionDir(normalized)
            val metaFile = File(dir, "session.json")
            if (metaFile.isFile) {
                val restored = runCatching { attach(normalized, dir, SessionMeta.parse(metaFile.readText())) }.getOrNull()
                if (restored != null && restored.meta.path == normalized) {
                    // A read-only copy holds nothing but what the archive shows.
                    if (restored.readOnly && io.exists(normalized)) return reopen(restored)
                    if (repairLeftover(restored) != null) return unpack(normalized)
                    if (!archiveChanged(restored)) return restored
                    if (!restored.dirty && !hasChangesLocked(restored)) return reopen(restored)
                    // Edits and the archive moved on: merge or keep both (7.5), then start from the result.
                    packLocked(restored, force = true)
                    sessions[normalized]?.let { return it }
                } else if (restored != null) {
                    sessions.remove(normalized)
                }
            }
            return unpack(normalized)
        }
    }

    private fun attach(path: String, dir: File, meta: SessionMeta): FanoteSession {
        val session = FanoteSession(path, dir, meta, io, noteReadLimit, options.deviceName, ::edited)
        sessions[path] = session
        return session
    }

    /**
     * Runs [block] with the working copy of [path] while no pack, merge or close can run on it: a save goes into
     * the copy the next pack reads, never into one a pack is just replacing.
     */
    fun <T> editing(path: String, block: (FanoteSession) -> T): T {
        val normalized = normalize(path)
        synchronized(lockOf(normalized)) {
            return block(open(normalized))
        }
    }

    /** The sync has just written or removed the file of [path], under the note's lock: the next look compares the content. */
    internal fun fileReplaced(path: String) {
        val session = sessions[normalize(path)] ?: return
        synchronized(session) {
            session.meta = session.meta.copy(archiveMtime = ARCHIVE_TIME_UNKNOWN)
            if (!session.closed) writeMeta(session)
        }
    }

    /** Runs [block] under the lock of [path] (with the session open now, if any). */
    internal fun <T> locked(path: String, block: () -> T): T = synchronized(lockOf(normalize(path))) { block() }

    /**
     * Packs and closes the working copy of [path], then runs [action] with nobody saving into it or packing it. Not run
     * (this throws) while something of the copy is not in the archive.
     */
    fun alone(path: String, action: () -> Unit): Unit = locked(path) {
        close(path)
        check(!sessions.containsKey(normalize(path))) { "$path has unsaved changes" }
        action()
    }

    /** The working copy was saved: mark it dirty (the pack happens at the next safe point). */
    private fun edited(session: FanoteSession) {
        if (session.readOnly || !writable) return
        session.edits.incrementAndGet()
        synchronized(session) {
            val now = options.now()
            session.meta = session.meta.copy(dirty = true, lastEditAt = now)
            if (!session.closed) writeMeta(session)
        }
    }

    /**
     * True only when the note's file is really gone: the folder's listing lacks it too and no write of it is unfinished.
     * One "not there" of a storage can be wrong, and believing it would put the edits into a conflict copy and drop the
     * working copy. Throws then, for another try.
     */
    private fun isGone(path: String): Boolean {
        if (io.exists(path)) return false
        if (io.hasUnfinishedWrite(path) || io.list(folderOf(path)).any { !it.directory && it.path.trim('/') == path }) {
            throw java.io.IOException("$path did not answer")
        }
        return true
    }

    /**
     * True when the note's file is not the archive the session was opened from (size, time, then content). While the time is
     * too new to be trusted, a look [beforeWrite] compares the content all the same, so nothing is written over a version
     * nobody saw; any other look leaves that to [settleTimes].
     */
    private fun archiveChanged(session: FanoteSession, beforeWrite: Boolean = false): Boolean {
        val meta = session.meta
        if (isGone(session.path)) return meta.archiveSha256 != null
        val size = io.size(session.path)
        val mtime = io.mtime(session.path)
        val seenAt = options.now()
        val same = size == meta.archiveSize && mtime == meta.archiveMtime
        if (same && (meta.archiveSeenAt == 0L || !beforeWrite)) return false
        val sha = io.openInput(session.path)?.use { streamSha256(it).first }
        if (sha != meta.archiveSha256) return true
        if (!same) synchronized(session) {
            // On top of what is there now: an edit during the read has set its mark.
            session.meta = session.meta.copy(archiveSize = size, archiveMtime = mtime, archiveSeenAt = seenAt)
            writeMeta(session)
        }
        return false
    }

    /**
     * Compares the files whose time is new once more with what was opened or packed, [ARCHIVE_TIME_SETTLES_MS] after that time
     * was first seen, and trusts size and time from then on. The apps call it every few seconds. The file is read without the
     * note's lock, so no save or pack waits for it, however big the note is. If the file or the working copy's base changed
     * during the read, the result does not count.
     */
    fun settleTimes() {
        for (session in sessions.values.toList()) {
            val seen = session.meta
            val now = options.now()
            if (session.closed || seen.archiveSeenAt == 0L || seen.archiveMtime == ARCHIVE_TIME_UNKNOWN) continue
            // A clock that was set back counts as time passed.
            if (now >= seen.archiveSeenAt && now - seen.archiveSeenAt < ARCHIVE_TIME_SETTLES_MS) continue
            try {
                if (!hasStamp(session.path, seen)) continue
                val sha = io.openInput(session.path)?.use { streamSha256(it).first } ?: continue
                synchronized(lockOf(session.path)) {
                    if (sessions[session.path] === session && hasStamp(session.path, seen)) settle(session, seen, sha)
                }
            } catch (_: java.io.IOException) {
                // A file that cannot be read now decides nothing; the next call tries again.
            }
        }
    }

    private fun hasStamp(path: String, meta: SessionMeta) = io.size(path) == meta.archiveSize && io.mtime(path) == meta.archiveMtime

    private fun settle(session: FanoteSession, seen: SessionMeta, sha: String) = synchronized(session) {
        val meta = session.meta
        val sameBase = meta.archiveSha256 == seen.archiveSha256 && meta.archiveSize == seen.archiveSize &&
            meta.archiveMtime == seen.archiveMtime && meta.archiveSeenAt == seen.archiveSeenAt
        if (sameBase && !session.closed) {
            // Another content under the same size and time: the next look compares it and opens or merges it.
            session.meta = if (sha == meta.archiveSha256) meta.copy(archiveSeenAt = 0L) else meta.copy(archiveMtime = ARCHIVE_TIME_UNKNOWN)
            writeMeta(session)
        }
    }

    private fun reopen(session: FanoteSession): FanoteSession {
        if (takenByAnother(session)) keepOld(session) else discard(session)
        return unpack(session.path)
    }

    /** Whether the file of [session] holds another note by now ([isAnotherNote]). A file that cannot be read says nothing. */
    private fun takenByAnother(session: FanoteSession): Boolean = !session.readOnly && try {
        io.exists(session.path) && openArchive(session.path).use { isAnotherNote(session, it.manifest.created) }
    } catch (_: Exception) {
        false
    }

    private fun oldDir(path: String, created: String): File = File(root, "${sessionDir(path).name}-note-${sha256HexOf(created).take(12)}")

    /**
     * Another note has the name of [session]'s note. An editor can still hold strokes and text of the old one, so its
     * working copy moves aside: [saving] puts them in there and from there into a conflict copy with all of the old note.
     * [recover] packs or removes it at the next start, like any working copy.
     */
    private fun keepOld(session: FanoteSession) {
        val aside = oldDir(session.path, session.meta.created)
        if (session.dir == aside) return discard(session)
        // One of an earlier time goes, unless it still holds edits.
        if (runCatching { !SessionMeta.parse(File(aside, "session.json").readText()).dirty }.getOrDefault(false)) aside.deleteRecursively() else setAside(aside)
        session.closed = true
        sessions.remove(session.path)
        if (!session.dir.renameTo(aside)) {
            if (session.dirty) throw java.io.IOException("The working copy ${session.dir.name} could not be moved aside")
            session.dir.deleteRecursively()
        }
    }

    /**
     * Runs the save [block] of an editor whose note was made at [created] (null: not known), under the note's lock as
     * [editing]. When another note has the name by now, nothing of the save may reach that one, whatever the editor does:
     * it goes into the old note's working copy and as a whole into a conflict copy, which [NoteChangedOnDiskException]
     * names. Throws without a change when the old working copy is gone. [block] hears whether that copy may hold edits
     * the editor has not seen.
     */
    internal fun <T> saving(path: String, created: String?, block: (FanoteSession, Boolean) -> T): T {
        val normalized = normalize(path)
        synchronized(lockOf(normalized)) {
            if (created.isNullOrEmpty() || isListArchive(normalized)) return block(open(normalized), true)
            // What was saved before and not packed yet goes into the same copy.
            sessions[normalized]?.let { if (it.dirty && it.meta.created == created && takenByAnother(it)) keepOld(it) }
            val live = open(normalized)
            if (!ch.fasrv.fanotes.sync.madeAtAnotherTime(live.meta.created, created)) return block(live, true)
            val dir = oldDir(normalized, created)
            val old = runCatching { SessionMeta.parse(File(dir, "session.json").readText()) }.getOrNull()
                ?.let { FanoteSession(normalized, dir, it, io, noteReadLimit, options.deviceName, ::edited) }
                ?: throw IllegalStateException(FANOTE_OTHER_NOTE_MESSAGE)
            block(old, old.dirty)
            throw NoteChangedOnDiskException(packOld(old))
        }
    }

    /** Writes all of [old] into a conflict copy. Its working copy stays, without edits, for what the editor may still bring. */
    private fun packOld(old: FanoteSession): String {
        runCatching { importReferencedWorksheets(old) }
        checkTreeIntegrity(old)
        val (hashes, stamps) = stampTree(old)
        val copy = freeConflictCopy(old.path)
        writeArchive(old, copy, treeEntries(old).mapValues { streamOf(it.value) }, hashes, useCurrentPreview = false)
        old.meta = old.meta.copy(baseHashes = hashes, stamps = stamps, dirty = false)
        writeMeta(old)
        options.onPacked(copy)
        return copy
    }

    private fun discard(session: FanoteSession) {
        session.closed = true
        sessions.remove(session.path)
        session.dir.deleteRecursively()
    }

    /**
     * A working-copy folder that is about to be replaced but still holds a session.json (a session that could not be
     * read, or of another path) is moved aside, never deleted: recovery looks at it again at the next start.
     */
    private fun setAside(dir: File) {
        if (!dir.exists()) return
        if (!File(dir, "session.json").exists() && !File(dir, "tree").exists()) {
            dir.deleteRecursively()
            return
        }
        val aside = File(root, "${dir.name}-kept-${options.now()}-${java.util.UUID.randomUUID().toString().take(8)}")
        if (!dir.renameTo(aside)) throw java.io.IOException("The working copy ${dir.name} could not be moved aside")
        options.onProblem(dir.name, IllegalStateException("A working copy that could not be reopened was kept as ${aside.name}"))
    }

    private fun writeMeta(session: FanoteSession) {
        val file = File(session.dir, "session.json")
        val temp = File(session.dir, "session.json.tmp")
        FileOutputStream(temp).use { out ->
            out.write(session.meta.toJson().toByteArray(Charsets.UTF_8))
            out.flush()
            out.fd.sync()
        }
        if (!temp.renameTo(file)) {
            file.delete()
            if (!temp.renameTo(file)) throw java.io.IOException("session.json could not be written")
        }
    }

    private fun openArchive(path: String): FanoteArchive {
        val source = io.sourceOf(path) ?: throw IllegalArgumentException("Die Notiz wurde nicht gefunden.")
        try {
            return openFanote(source, ownsSource = true)
        } catch (error: Throwable) {
            source.close()
            throw error
        }
    }

    /** Extracts [path] into a fresh session (streamed entry by entry; CRC checked; nothing held in memory). */
    private fun unpack(path: String): FanoteSession {
        val dir = sessionDir(path)
        setAside(dir)
        val tree = File(dir, "tree")
        val extra = File(dir, "extra")
        tree.mkdirs()
        extra.mkdirs()
        // Stamp first, then hash: an archive written meanwhile leaves stamps that no longer match, so archiveChanged() looks again.
        val stampSize = io.size(path)
        val stampMtime = io.mtime(path)
        val stampSeenAt = options.now()
        val archiveSha = io.openInput(path)?.use { streamSha256(it).first } ?: throw IllegalArgumentException("Die Notiz wurde nicht gefunden.")
        try {
            openArchive(path).use { archive ->
                val manifest = archive.manifest
                val folder = folderOf(path)
                val stem = fanoteStem(path).substringAfterLast('/')
                val treeVault = DirectoryVault(tree.toPath())
                val hashes = LinkedHashMap<String, String>()
                // A newer format, or a kind Android only shows (a story): the preview, read-only.
                val readOnly = archive.readOnly || archive.kind?.editable != true
                if (readOnly) {
                    // A newer format: only the finished preview can be shown, as a read-only PDF.
                    if (!archive.has(ENTRY_PREVIEW_PDF)) throw IllegalStateException(FANOTE_NEEDS_UPDATE_MESSAGE)
                    val target = treeVault.fileOf(legacyMainPath(FanoteKind.PDF, folder, stem, null))
                    target.parentFile.mkdirs()
                    FileOutputStream(target).use { archive.copyTo(ENTRY_PREVIEW_PDF, it) }
                } else {
                    for (name in archive.names) {
                        if (name == ENTRY_PREVIEW_PDF) continue
                        val legacy = legacyPathOf(name, folder, stem, manifest.legacyExtension)
                        val target = if (legacy != null) treeVault.fileOf(legacy) else File(extra, name)
                        target.parentFile.mkdirs()
                        hashes[name] = FileOutputStream(target).use { archive.copyTo(name, it) }
                    }
                }
                val records = hashes.mapValues { FanoteEntryRecord(it.value, archive.sizeOf(it.key)) }
                val meta = SessionMeta(
                    path = path,
                    kind = if (readOnly) FanoteKind.PDF.id else manifest.kind,
                    readOnly = readOnly,
                    archiveSha256 = archiveSha,
                    archiveSize = stampSize,
                    archiveMtime = stampMtime,
                    archiveSeenAt = stampSeenAt,
                    baseContentHash = fanoteContentHash(records),
                    baseHashes = hashes,
                    created = manifest.created,
                    title = manifest.title,
                    legacyExtension = manifest.legacyExtension,
                    previewSource = manifest.preview?.source,
                    unknownKeys = manifest.unknownKeys,
                    openedAt = options.now(),
                    dirty = false,
                    lastEditAt = 0L,
                    lastPackAt = 0L,
                )
                val session = attach(path, dir, meta)
                session.meta = meta.copy(stamps = stampTree(session).second)
                writeMeta(session)
                return session
            }
        } catch (error: Throwable) {
            sessions.remove(path)
            dir.deleteRecursively()
            throw error
        }
    }

    /** Entry name -> working-copy file of everything a pack writes (tree mapped back, plus `extra/`). */
    private fun treeEntries(session: FanoteSession): LinkedHashMap<String, File> = workingCopyEntries(session.dir, session.treeVault, session.path, session.meta.legacyExtension)

    /** SHA-256 of each working-copy entry, re-hashing only files whose size or time changed since the last pass. */
    private fun stampTree(session: FanoteSession): Pair<LinkedHashMap<String, String>, Map<String, String>> {
        val hashes = LinkedHashMap<String, String>()
        val stamps = HashMap<String, String>()
        for ((name, file) in treeEntries(session)) {
            val key = "${file.length()}:${file.lastModified()}"
            val known = session.meta.stamps[name]
            val sha = if (known != null && known.substringBeforeLast(':') == key) known.substringAfterLast(':') else fileSha256(file)
            hashes[name] = sha
            stamps[name] = "$key:$sha"
        }
        return hashes to stamps
    }

    /** True when the working copy differs from what it was opened from. */
    fun hasChanges(path: String): Boolean {
        val session = sessions[normalize(path)] ?: return false
        synchronized(lockOf(session.path)) {
            val hashes = stampTree(session).first
            return hashes != session.meta.baseHashes
        }
    }

    /**
     * Writes the archive when the working copy changed (FANOTE_FORMAT.md 7.4/7.5). [force] packs also when the
     * session was not marked dirty (recovery checks the content, not the flag).
     */
    fun pack(path: String, force: Boolean = false): FanotePackResult {
        val normalized = normalize(path)
        synchronized(lockOf(normalized)) {
            val session = sessions[normalized] ?: run {
                val dir = sessionDir(normalized)
                val metaFile = File(dir, "session.json")
                if (!metaFile.isFile) return FanotePackResult.Clean
                attach(normalized, dir, SessionMeta.parse(metaFile.readText())).also { leftover -> repairLeftover(leftover)?.let { return it } }
            }
            return packLocked(session, force)
        }
    }

    /** An edit written to the working copy outside its store (side pages, worksheet records through the overlay). */
    fun markEdited(session: FanoteSession) = edited(session)

    /**
     * Worksheets the note shows whose files are still in the vault (stored by the app's picture import, or synced from
     * a device without the new format) are copied into the working copy, so the archive carries its pictures. The
     * vault files stay: another legacy note could still point at them.
     */
    private fun importReferencedWorksheets(session: FanoteSession) {
        val texts = treeEntries(session).filterKeys { it == ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD || it == ENTRY_NOTE_FAMD || it == ENTRY_SIDE_PAGES }
            .values.filter { it.length() <= 64L * 1024 * 1024 }.map { it.readText() }
        if (texts.isEmpty()) return
        val inTree = worksheetIndex(session.treeVault)
        val inVault = worksheetIndex(io).filterKeys { it !in inTree }
        for (file in referencedWorksheets(texts, inVault)) {
            val target = session.treeVault.fileOf(file)
            if (target.exists()) continue
            // Whole or not at all: a file cut off here would be packed as the picture.
            io.openInput(file)?.use { session.treeVault.writeStream(file, it, Long.MAX_VALUE) }
        }
    }

    private fun packLocked(session: FanoteSession, force: Boolean): FanotePackResult {
        if (session.readOnly) return FanotePackResult.ReadOnly
        if (!force && !session.dirty) return FanotePackResult.Clean
        // Edits made while writing was allowed are still packed after the flag went off: they must not stay stuck in
        // the working copy. Nothing new can be edited without the flag (the store refuses the save).
        val mayWrite = writable || session.dirty
        if (mayWrite) runCatching { importReferencedWorksheets(session) }
        val editsBefore = session.edits.get()
        val (localHashes, stamps) = stampTree(session)
        session.meta = session.meta.copy(stamps = stamps)
        if (localHashes == session.meta.baseHashes) {
            synchronized(session) {
                session.meta = session.meta.copy(dirty = session.edits.get() != editsBefore)
                writeMeta(session)
            }
            return FanotePackResult.Clean
        }
        if (!mayWrite) return FanotePackResult.ReadOnly
        checkTreeIntegrity(session)
        val files = treeEntries(session)
        var archiveSha: String? = null
        var archiveMtime = ARCHIVE_TIME_UNKNOWN
        var archiveSeenAt = 0L
        val result = if (isGone(session.path)) {
            // The note was removed or renamed elsewhere while this device still had edits: keep them beside it. Never
            // under its own name again: the folder there can be another one by now.
            val copy = freeConflictCopy(session.path)
            writeArchive(session, copy, files.mapValues { streamOf(it.value) }, localHashes, previewFrom = null)
            options.onPacked(copy)
            discard(session)
            return FanotePackResult.Conflict(copy)
        } else if (!archiveChanged(session, beforeWrite = true)) {
            val written = writeArchive(session, session.path, files.mapValues { streamOf(it.value) }, localHashes)
            archiveSha = written.sha256
            // The time the folder reports, not ours: it may round it or have another clock.
            archiveMtime = io.mtime(session.path)
            archiveSeenAt = options.now()
            FanotePackResult.Written(written.size, written.contentHash)
        } else {
            mergeWithArchive(session, files, localHashes)
        }
        when (result) {
            is FanotePackResult.Written -> {
                // The new base is what was written (the hashes read before the write), never a re-read of the folder:
                // an edit that landed while the archive was written stays an edit (dirty) and goes into the next pack.
                val sizes = stamps.mapValues { it.value.substringBefore(':').toLongOrNull() ?: 0L }
                val writtenHash = fanoteContentHash(localHashes.mapValues { FanoteEntryRecord(it.value, sizes[it.key] ?: 0L) })
                val after = stampTree(session)
                synchronized(session) {
                    val changedMeanwhile = after.first != localHashes || session.edits.get() != editsBefore || writtenHash != result.contentHash
                    session.meta = session.meta.copy(
                        // What this pack wrote, not what lies there now: another app may have replaced it already, and
                        // that version is a change to merge. The time can already be that version's, so it is not trusted yet.
                        archiveSha256 = archiveSha,
                        archiveSize = result.size,
                        archiveMtime = archiveMtime,
                        archiveSeenAt = archiveSeenAt,
                        baseHashes = localHashes,
                        baseContentHash = writtenHash,
                        dirty = changedMeanwhile,
                        lastPackAt = options.now(),
                        stamps = after.second,
                    )
                    writeMeta(session)
                }
                options.onPacked(session.path)
            }
            else -> {}
        }
        return result
    }

    /** A sidecar whose payload would not read back is never packed: the working copy stays as it is. */
    private fun checkTreeIntegrity(session: FanoteSession) {
        for ((name, file) in treeEntries(session)) {
            if (name != ENTRY_NOTE_FAMD && name != ENTRY_SIDE_PAGES) continue
            if (file.length() > 512L * 1024 * 1024) continue
            if (famdIntegrity(file.readBytes()) == FamdIntegrity.CORRUPT) {
                throw IllegalStateException("The note could not be prepared for saving ($name). The archive was left unchanged.")
            }
        }
    }

    private fun streamOf(file: File): FanoteEntryData =
        if (file.length() <= 256 * 1024 && !isStoredByName(file.name)) FanoteEntryData.Bytes(file.readBytes())
        else FanoteEntryData.Stream(file.length(), { FileInputStream(file) })

    /**
     * The preview for a write: the current archive's `preview.pdf` (read in place, kept stale), else the bare PDF of
     * a PDF note (current while it has no marks), else the app's renderer or the placeholder (stale).
     */
    private fun previewFor(
        session: FanoteSession,
        entries: Map<String, FanoteEntryData>,
        hashes: Map<String, String>,
        previewFrom: FanoteArchive?,
    ): Pair<FanoteEntryData, FanotePreviewInput> {
        if (previewFrom != null && previewFrom.has(ENTRY_PREVIEW_PDF)) {
            val source = previewFrom.manifest.preview?.source
            val sha = runCatching { previewFrom.sha256Of(ENTRY_PREVIEW_PDF) }.getOrNull()
            if (sha != null && source != null) {
                val crc = previewFrom.directory.byName.getValue(ENTRY_PREVIEW_PDF).crc32
                val size = previewFrom.sizeOf(ENTRY_PREVIEW_PDF)
                val opener = previewOpener(session.path, previewFrom)
                if (opener != null) return FanoteEntryData.Stream(size, opener, sha, crc) to FanotePreviewInput.Source(source)
            }
        }
        val pdf = entries[ENTRY_DOCUMENT_PDF]
        if (session.kind == FanoteKind.PDF && pdf != null) {
            val bare = fanoteContentHash(mapOf(ENTRY_DOCUMENT_PDF to FanoteEntryRecord(hashes.getValue(ENTRY_DOCUMENT_PDF), pdf.size)))
            return pdf to FanotePreviewInput.Source(bare)
        }
        val rendered = runCatching { options.renderPreview?.invoke(session.treeIo, session.mainTreePath) }.getOrNull()
        return FanoteEntryData.Bytes(rendered ?: placeholderPreviewPdf()) to FanotePreviewInput.Source(UNRENDERED_PREVIEW_SOURCE)
    }

    /** Re-opens the stored preview of the archive at [path] for each pass of the writer (never the whole archive). */
    private fun previewOpener(path: String, archive: FanoteArchive): (() -> java.io.InputStream)? {
        val range = archive.storedRange(ENTRY_PREVIEW_PDF)
        if (range != null) {
            return {
                val source = io.sourceOf(path) ?: throw java.io.IOException("$path is gone")
                object : java.io.FilterInputStream(ch.fasrv.fanotes.fanote.FanoteRangeStream(source, range[0], range[1])) {
                    override fun close() {
                        super.close()
                        source.close()
                    }
                }
            }
        }
        val bytes = runCatching { archive.read(ENTRY_PREVIEW_PDF) }.getOrNull() ?: return null
        return { bytes.inputStream() }
    }

    /**
     * Streams the archive to a temp file in the session, reads it back (directory, manifest, CRC of every entry, the
     * content hash), then replaces [target] through the vault, which checks the bytes again before the swap.
     */
    private fun writeArchive(
        session: FanoteSession,
        target: String,
        entries: Map<String, FanoteEntryData>,
        hashes: Map<String, String>,
        previewFrom: FanoteArchive? = null,
        useCurrentPreview: Boolean = true,
        created: String = session.meta.created,
        unknownKeys: Map<String, JsonValue> = session.meta.unknownKeys,
    ): WrittenArchive {
        val current = if (previewFrom == null && useCurrentPreview && io.exists(session.path)) runCatching { openArchive(session.path) }.getOrNull() else null
        try {
            val source = previewFrom ?: current
            var (previewData, previewInput) = previewFor(session, entries, hashes, source)
            val title = fanoteStem(target).substringAfterLast('/')
            val now = isoMillis(options.now())
            fun input(preview: FanoteEntryData, input: FanotePreviewInput) = FanoteStreamInput(
                kind = session.kind.id,
                title = title,
                created = created,
                modified = now,
                generator = options.generator,
                entries = entries + (ENTRY_PREVIEW_PDF to preview),
                preview = input,
                legacyExtension = session.meta.legacyExtension,
                // Any file but the note's own is a conflict copy, and says so in itself ([FANOTE_WRITTEN_BACK]).
                unknownKeys = if (target == session.path) unknownKeys else unknownKeys + writtenBackKey(),
            )
            val temp = File(session.dir, "pack.tmp")
            var written = writeTemp(temp, input(previewData, previewInput))
            if (written.second > options.maxArchiveBytes() && previewData.size > 4096) {
                // Past the sync limit: the preview becomes the placeholder (stale) instead of failing the sync (0.1).
                previewData = FanoteEntryData.Bytes(placeholderPreviewPdf())
                previewInput = FanotePreviewInput.Source(session.meta.previewSource ?: UNRENDERED_PREVIEW_SOURCE)
                written = writeTemp(temp, input(previewData, previewInput))
            }
            try {
                options.afterTempWrite?.invoke(temp)
                verifyArchiveFile(temp, written.first)
                val sha = fileSha256(temp)
                io.writeVerified(target, { FileInputStream(temp) }, temp.length(), sha)
                return WrittenArchive(written.first, temp.length(), sha)
            } finally {
                temp.delete()
            }
        } finally {
            current?.close()
        }
    }

    private fun writeTemp(temp: File, input: FanoteStreamInput): Pair<String, Long> {
        val (manifest, size) = FileOutputStream(temp).use { out ->
            val buffered = java.io.BufferedOutputStream(out, 256 * 1024)
            val result = writeFanoteTo(input, buffered)
            buffered.flush()
            out.fd.sync()
            result
        }
        if (temp.length() != size) throw java.io.IOException("The archive was not written completely")
        return manifest.contentHash to size
    }

    /**
     * Whether the file made at [created] is another note than the one [session] was opened from: a later one written in its
     * place, or an earlier one renamed or restored onto the name. The same note has two dates only when two devices converted
     * it, or it was converted twice; that cannot be told apart, so the work goes into a copy then too. The two lists stay
     * what they are.
     */
    private fun isAnotherNote(session: FanoteSession, created: String): Boolean =
        !isListArchive(session.path) && ch.fasrv.fanotes.sync.madeAtAnotherTime(created, session.meta.created)

    private fun mergeWithArchive(session: FanoteSession, files: Map<String, File>, local: Map<String, String>): FanotePackResult {
        val base = session.meta.baseHashes
        val opened = try {
            openArchive(session.path)
        } catch (error: Exception) {
            // The note's file cannot be read any more (damaged, or not an archive): the edits are kept beside it as a
            // conflict copy, never left stuck in the working copy.
            options.onProblem(session.path, error)
            null
        }
        if (opened == null) {
            val copy = freeConflictCopy(session.path)
            writeArchive(session, copy, files.mapValues { streamOf(it.value) }, local, useCurrentPreview = false)
            options.onPacked(copy)
            discard(session)
            return FanotePackResult.Conflict(copy)
        }
        // Another note stands under this name now (it has another date): the two are never one, whatever could be merged.
        if (isAnotherNote(session, opened.manifest.created)) {
            opened.close()
            val copy = packOld(session)
            keepOld(session)
            return FanotePackResult.Conflict(copy)
        }
        opened.use { remoteArchive ->
            val remote = LinkedHashMap<String, String>()
            val readable = runCatching {
                for (name in remoteArchive.names) if (name != ENTRY_PREVIEW_PDF) remote[name] = remoteArchive.sha256Of(name)
            }.isSuccess && !remoteArchive.readOnly && remoteArchive.kind?.id == session.kind.id
            val merged = LinkedHashMap<String, FanoteEntryData>()
            val mergedHashes = LinkedHashMap<String, String>()
            var conflict = !readable
            if (readable) {
                for (name in (base.keys + local.keys + remote.keys).toSortedSet()) {
                    val b = base[name]
                    val l = local[name]
                    val r = remote[name]
                    val pick = when {
                        l == r -> 'l'
                        l == b -> 'r'
                        r == b -> 'l'
                        else -> { conflict = true; 'x' }
                    }
                    if (conflict) break
                    when (pick) {
                        'l' -> if (l != null) { merged[name] = streamOf(files.getValue(name)); mergedHashes[name] = l }
                        'r' -> if (r != null) { merged[name] = remoteEntry(session.path, remoteArchive, name); mergedHashes[name] = r }
                    }
                }
            }
            if (!conflict) {
                // Lossless: every entry changed on one side only. The remote preview is kept (stale).
                // The file stays the note it is (as on the desktop): the working copy may be of one that had this name
                // before, and a folder link knows its notes by this date and the manifest's own keys.
                val hash = writeArchive(
                    session, session.path, merged, mergedHashes, previewFrom = remoteArchive,
                    created = remoteArchive.manifest.created, unknownKeys = remoteArchive.manifest.unknownKeys,
                ).contentHash
                options.onPacked(session.path)
                discard(session)
                return FanotePackResult.Merged(hash)
            }
            val copy = freeConflictCopy(session.path)
            writeArchive(session, copy, files.mapValues { streamOf(it.value) }, local, previewFrom = remoteArchive.takeIf { readable })
            options.onPacked(copy)
            discard(session)
            return FanotePackResult.Conflict(copy)
        }
    }

    private fun remoteEntry(path: String, archive: FanoteArchive, name: String): FanoteEntryData {
        val range = archive.storedRange(name)
        if (range != null && range[1] > 256 * 1024) {
            val sha = archive.sha256Of(name)
            val crc = archive.directory.byName.getValue(name).crc32
            return FanoteEntryData.Stream(range[1], {
                val source = io.sourceOf(path) ?: throw java.io.IOException("$path is gone")
                object : java.io.FilterInputStream(ch.fasrv.fanotes.fanote.FanoteRangeStream(source, range[0], range[1])) {
                    override fun close() {
                        super.close()
                        source.close()
                    }
                }
            }, sha, crc)
        }
        return FanoteEntryData.Bytes(archive.read(name))
    }

    private fun freeConflictCopy(path: String): String {
        val at = java.time.Instant.ofEpochMilli(options.now())
        val first = ch.fasrv.fanotes.sync.conflictCopyPath(path, options.deviceName(), at)
        if (!io.exists(first)) return first
        val stem = first.removeSuffix(ch.fasrv.fanotes.fanote.FANOTE_EXTENSION).removeSuffix(")")
        for (number in 2..999) {
            val candidate = "$stem $number)${ch.fasrv.fanotes.fanote.FANOTE_EXTENSION}"
            if (!io.exists(candidate)) return candidate
        }
        throw IllegalStateException("No free name for a conflict copy of $path.")
    }

    /**
     * A conflict copy the working copy's NoteStore wrote inside the session (an edit over a version it had not seen)
     * becomes a `.fanote` beside the note in the vault, so it is synced and never lost. Returns its vault path.
     */
    fun adoptTreeConflict(session: FanoteSession, treeCopyPath: String): String {
        synchronized(lockOf(session.path)) {
            val family = legacyFamilyFor(session.treeIo, treeCopyPath, worksheetIndex(session.treeIo))
            val target = freeConflictCopy(session.path)
            val entries = LinkedHashMap<String, FanoteEntryData>()
            val hashes = LinkedHashMap<String, String>()
            for ((name, treePath) in family.entryMap()) {
                val file = session.treeVault.fileOf(treePath)
                entries[name] = streamOf(file)
                hashes[name] = fileSha256(file)
            }
            writeArchive(session, target, entries, hashes)
            for (file in listOfNotNull(family.markdown, family.famd)) runCatching { session.treeVault.delete(file) }
            options.onPacked(target)
            return target
        }
    }

    /** Packs every session with edits (leaving the app, logout, vault switch). Returns the results per path. */
    fun packAll(): Map<String, FanotePackResult> {
        val results = LinkedHashMap<String, FanotePackResult>()
        for (path in sessions.keys.toList()) {
            results[path] = try {
                pack(path)
            } catch (error: Throwable) {
                options.onProblem(path, error)
                continue
            }
        }
        return results
    }

    /**
     * Paths whose pack is due at [now] (7.3): 10 s after the last edit (60 s for archives with more than 32 MiB of
     * stored data), and at least every 2 min (10 min) while the editing goes on.
     */
    fun duePacks(now: Long = options.now()): List<String> = sessions.values.filter { session ->
        if (!session.dirty || session.readOnly) return@filter false
        val large = File(session.dir, "tree").walkTopDown().filter { it.isFile }.sumOf { it.length() } > LARGE_FANOTE_BYTES
        val idle = if (large) 60_000L else 10_000L
        val every = if (large) 600_000L else 120_000L
        val since = maxOf(session.lastPackAt, session.meta.openedAt)
        now - session.lastEditAt >= idle || now - since >= every
    }.map { it.path }

    /** Packs [path] and drops its working copy when nothing is left to write (leaving the note). */
    fun close(path: String): FanotePackResult {
        val normalized = normalize(path)
        synchronized(lockOf(normalized)) {
            val session = sessions[normalized] ?: return FanotePackResult.Clean
            val result = packLocked(session, force = true)
            sessions[normalized]?.let { if (!it.dirty && !hasChangesLocked(it)) discard(it) }
            return result
        }
    }

    /** Packs and closes every session at or below [path] (before a rename, move, trash or delete of a note or folder). */
    fun closeUnder(path: String) {
        val normalized = normalize(path)
        for (open in sessions.keys.toList()) {
            if (open == normalized || open.startsWith("$normalized/") || normalized.isEmpty()) {
                val result = close(open)
                if (result is FanotePackResult.ReadOnly) sessions[open]?.let { if (!hasChanges(open)) discard(it) }
            }
        }
    }

    /**
     * Crash recovery at start (7.5): every session directory left behind is packed when it holds edits (merged or
     * kept as a conflict copy when the archive changed meanwhile) and removed when clean. A directory that cannot be
     * read is kept and reported, never deleted; the work in it becomes a recovery copy ([keepWorkOf]).
     */
    fun recover(): Map<String, FanotePackResult> {
        val results = LinkedHashMap<String, FanotePackResult>()
        val dirs = root.listFiles()?.filter { it.isDirectory }.orEmpty()
        for (dir in dirs) {
            val metaFile = File(dir, "session.json")
            val meta = try {
                SessionMeta.parse(metaFile.readText())
            } catch (error: Throwable) {
                options.onProblem(dir.name, error)
                // A file that did not answer says nothing: the next start looks again.
                if (error !is java.io.IOException || !metaFile.exists()) keepWork(dir)
                continue
            }
            if (sessions.containsKey(meta.path)) continue
            try {
                synchronized(lockOf(meta.path)) {
                    val session = attach(meta.path, dir, meta)
                    val result = if (session.readOnly) FanotePackResult.Clean else repairLeftover(session) ?: packLocked(session, force = true)
                    results[meta.path] = result
                    sessions[meta.path]?.let { if (!it.dirty && (result !is FanotePackResult.ReadOnly || !hasChangesLocked(it))) discard(it) }
                    sessions.remove(meta.path)
                }
            } catch (error: Throwable) {
                sessions.remove(meta.path)
                options.onProblem(meta.path, error)
            }
        }
        return results
    }

    private fun keepWork(dir: File) {
        val recovery = options.recovery() ?: return
        try {
            if (sessions.values.none { it.dir == dir }) keepWorkOf(dir, io, recovery, noteReadLimit()) { sessionDir(it).name }
        } catch (error: Throwable) {
            options.onProblem(dir.name, error)
        }
    }

    /**
     * A working copy left on disk: files a power cut emptied, shortened, zeroed or dropped ([judgeLeftover]) are taken
     * from the archive again, so they are never packed as edits. An entry that changed in a way neither a save nor a
     * power cut explains goes into a conflict copy; the archive stays. Returns what became of the session when it is
     * gone afterwards, or null when it can be used.
     */
    private fun repairLeftover(session: FanoteSession): FanotePackResult? {
        if (session.readOnly) return null
        var archive: FanoteArchive? = null
        try {
            val meta = session.meta
            val files = treeEntries(session)
            val suspects = (meta.baseHashes.keys + files.keys).filter { files[it]?.let(::fileSha256) != meta.baseHashes[it] }
            if (suspects.isEmpty()) return null
            val gone = isGone(session.path)
            fun opened() = archive ?: if (gone) null else openArchive(session.path).also { archive = it }
            val verdicts = suspects.associateWith { name ->
                judgeLeftover(name, files[name], meta.stamps[name]) {
                    opened()?.takeIf { it.has(name) && it.sha256Of(name) == meta.baseHashes[name] }?.let { it.openStored(name) ?: it.read(name).inputStream() }
                }
            }
            val lost = verdicts.filterValues { it == LeftoverVerdict.LOST }.keys
            if (lost.isNotEmpty() && gone) {
                // The note was removed elsewhere. Without edits there is nothing to keep; with edits the working copy
                // stays for another start, because the note could only be written back with blank parts.
                if (meta.dirty || lost.size < verdicts.size) throw IllegalStateException("Parts of the working copy were lost in a power cut and the note is gone")
                discard(session)
                return FanotePackResult.Clean
            }
            for (name in lost) takeFromArchive(session, opened()!!, name)
            if (lost.isNotEmpty()) options.onProblem(session.path, IllegalStateException("${lost.size} parts of the working copy were lost in a power cut and taken from the note again"))
            if (gone || !(writable || meta.dirty) || LeftoverVerdict.UNCLEAR !in verdicts.values) return null
            val now = treeEntries(session)
            val copy = freeConflictCopy(session.path)
            writeArchive(session, copy, now.mapValues { streamOf(it.value) }, now.mapValues { fileSha256(it.value) })
            options.onPacked(copy)
            discard(session)
            return FanotePackResult.Conflict(copy)
        } catch (error: Throwable) {
            sessions.remove(session.path)
            throw error
        } finally {
            archive?.close()
        }
    }

    /** Puts [name] of [archive] into the working copy, or removes it there when the archive has none. */
    private fun takeFromArchive(session: FanoteSession, archive: FanoteArchive, name: String) {
        val legacy = legacyPathOf(name, folderOf(session.path), fanoteStem(session.path).substringAfterLast('/'), session.meta.legacyExtension)
        val target = if (legacy != null) session.treeVault.fileOf(legacy) else File(session.dir, "extra/$name")
        if (!archive.has(name)) {
            target.delete()
            return
        }
        // Not beside the target: a long note name plus a suffix passes the 255-byte name limit.
        val temp = File(session.dir, "repair.tmp")
        FileOutputStream(temp).use { out ->
            archive.copyTo(name, out)
            out.fd.sync()
        }
        target.parentFile.mkdirs()
        java.nio.file.Files.move(temp.toPath(), target.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING)
    }

    private fun hasChangesLocked(session: FanoteSession): Boolean = stampTree(session).first != session.meta.baseHashes
}

/**
 * The read-back of a freshly written archive (7.4): it must open, every entry must inflate to its CRC, and it must
 * hold exactly the content that was meant ([contentHash]). A writer bug can then never replace a good note.
 */
fun verifyArchiveFile(file: File, contentHash: String) {
    openFanoteFile(file).use { archive ->
        if (archive.readOnly) throw IllegalStateException("The written archive opens read-only")
        val actual = archive.actualContentHash()
        if (actual != contentHash || archive.manifest.contentHash != contentHash) {
            throw IllegalStateException("The written archive does not hold the note's content")
        }
        archive.sha256Of(ENTRY_PREVIEW_PDF)
    }
}
