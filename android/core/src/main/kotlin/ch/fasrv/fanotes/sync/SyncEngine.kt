package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH
import ch.fasrv.fanotes.famd.NoteSyncKind
import ch.fasrv.fanotes.famd.SyncDocumentLimitException
import ch.fasrv.fanotes.famd.requireSyncDocumentBudget
import ch.fasrv.fanotes.json.JsonLimitException
import ch.fasrv.fanotes.famd.canonicalSyncBytes
import ch.fasrv.fanotes.famd.identitySyncBytes
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.famd.isFamdSyncPath
import ch.fasrv.fanotes.famd.isOnlyZeros
import ch.fasrv.fanotes.famd.noteSyncKind
import ch.fasrv.fanotes.famd.withLocalPageStats
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.schulnetz.safeLogToken
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExecutorCoroutineDispatcher
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.transform
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.Locale
import java.util.concurrent.Executors
import kotlin.math.roundToInt

const val AUTO_INTERVAL_MS = 60_000L

/** How long a "the account uses .fanote" answer is reused before archives or legacy deletes go up again. */
const val ARCHIVE_ALLOWED_REUSE_MS = 15_000L

/** How long a "the account does not use .fanote" answer is reused while archives wait (a recheck drops it). */
const val ARCHIVE_REFUSED_REUSE_MS = 5 * 60_000L

const val LOCAL_DEBOUNCE_MS = 2_500L
/** Coming back to the app syncs at once when the last cycle is at least this old; a quick app switch does not. */
const val RESUME_SYNC_AFTER_MS = 20_000L
const val OFFLINE_RETRY_MS = 30_000L

/**
 * A logout or vault switch first lets the file in flight finish. A transfer that is still running after this long
 * (a hung server, a large file on a slow line) is given up, so the user is not kept waiting. That is safe: an aborted
 * upload is sent again by the next cycle, an aborted download writes nothing. Desktop `STOP_ABORT_MS` (engine.ts).
 */
const val STOP_ABORT_MS = 3_000L
/** Automatic cycles hide transient failures until this many in a row, or until [TRANSIENT_VISIBLE_AFTER_MS] of failing. */
const val TRANSIENT_VISIBLE_FAILURES = 3
const val TRANSIENT_VISIBLE_AFTER_MS = 120_000L
val TRANSIENT_RETRY_BACKOFF_MS = listOf(5_000L, 15_000L, 45_000L)
const val MAX_FILE_BYTES = 100L * 1024L * 1024L

/**
 * A file whose ciphertext is larger than this is not downloaded inside the sync cycle: the cycle finishes with the
 * notes (and reports "synced"), and the file follows in the background, streamed to disk and resumable
 * ([SyncEngineOptions.downloadDirectory]). Smaller files keep the in-memory path with its merges.
 */
const val LARGE_DOWNLOAD_BYTES = 8L * 1024L * 1024L

/** Up to this size an added file goes up at once, beside whatever the running cycle is busy with ([SyncEngine.notifyFilesAdded]). */
const val SMALL_UPLOAD_BYTES = 8L * 1024L * 1024L

/** How often a long push saves what it has uploaded: a killed app does not start over. */
private const val PUSH_SAVE_EVERY_MS = 5_000L

/**
 * How many large files may wait for their background download on the persisted list ([LARGE_DOWNLOAD_BYTES]). Beyond
 * it a listed large file holds the pull cursor instead, so the server lists it again once there is room: none is
 * ever forgotten.
 */
const val LARGE_WAITING_LIMIT = 10_000

/** The skip list's cap. Builds before the large-file list kept large files on it, and a full one may have lost some. */
private const val SKIP_LIST_LIMIT = 1_000

/** A note of at least this size that shrinks below a quarter (or to 1 KiB) without an edit here counts as damaged. */
private const val SHRINK_GUARD_BYTES = 4096L

/** The cap of builds that dropped the oldest entry of a full skip list. */
private const val OLD_SKIP_LIST_LIMIT = 200

/** Waits before a stored sign-in that could not be read is read again. */
private val SECRETS_RETRY_MS = listOf(5_000L, 15_000L, 60_000L)

/** How long a background job (WorkManager, at most 10 minutes) waits for large downloads after its cycle. */
const val BACKGROUND_DOWNLOAD_WAIT_MS = 8L * 60_000L

/**
 * Waits before a file that could not be taken from the server (skipped) or a background download that failed is
 * tried again: 1, 5, 15, 60 minutes, then every 3 hours. A manual sync tries them at once. Without it the same
 * files were downloaded again on every cycle (every minute in the foreground).
 */
val SKIP_RETRY_BACKOFF_MS = listOf(60_000L, 5 * 60_000L, 15 * 60_000L, 60 * 60_000L, 3 * 60 * 60_000L)

/**
 * The per-file limit in force: the server's `usage.maxFileBytes` once `GET /account` sent it (1 GiB since 2026.12.1, capped
 * here at 1 GiB; 256 MiB before), [MAX_FILE_BYTES] before. Also bounds a download's body.
 */
@Volatile
var syncMaxFileBytes: Long = MAX_FILE_BYTES
    private set

/** What encryption adds to a file; the server's `maxFileBytes` counts the ciphertext (FANOTE-SERVER-API.md 2). */
const val SYNC_ENCRYPTION_OVERHEAD_BYTES = 28L

internal fun adoptServerFileLimit(limit: Long?) {
    if (limit != null && limit > SYNC_ENCRYPTION_OVERHEAD_BYTES) syncMaxFileBytes = minOf(limit - SYNC_ENCRYPTION_OVERHEAD_BYTES, 1024L * 1024 * 1024)
}

/** How often a cycle asks `GET /account` for the limit and the `.fanote` state. */
private const val ACCOUNT_REFRESH_MS = 60L * 60_000L

/** The least time between two statuses a collector of [SyncEngine.fileSyncStatuses] gets. */
private const val FILE_STATUS_STEP_MS = 100L
/** Shown after the name of a file that waits, and as the reason in the state of a single file. */
const val DAMAGED_NOTE_MESSAGE = "Die Notiz ist beschädigt oder unvollständig und wird nicht hochgeladen."
private const val MAX_LOG = 120

/** A round without changes is only told ([SyncEngineOptions.onEvent]) when it took this long. */
private const val SLOW_ROUND_MS = 5_000L

enum class SyncStatus { UNAVAILABLE, SIGNED_OUT, IDLE, SYNCING, OFFLINE, ERROR, PAUSED }

data class SyncProgress(
    val phase: String,
    val done: Int,
    val total: Int,
    /** Ciphertext bytes of the chunked uploads running now, sent and in all; 0 when none runs. */
    val bytesDone: Long = 0L,
    val bytesTotal: Long = 0L,
)
data class SyncConflict(val path: String, val copyPath: String, val at: String)
data class SyncLogEntry(val at: String, val level: String, val text: String)

/** The protocol card shows the newest 40 lines, newest first. */
const val SYNC_LOG_VISIBLE = 40
const val SYNC_LOG_MAX_DP = 240
const val SYNC_LOG_TIME_DP = 110

fun visibleSyncLog(log: List<SyncLogEntry>): List<SyncLogEntry> = log.asReversed().take(SYNC_LOG_VISIBLE)

fun syncLogToggleLabel(count: Int, open: Boolean) = if (open) "Einklappen" else "$count Einträge"

fun syncLogTone(level: String) = when (level) {
    "error" -> "danger"
    "warn", "warning" -> "warning"
    else -> "soft"
}

/**
 * What the engine did, in fixed words, for a journal on the device ([SyncEngineOptions.onEvent]). Never one of the sentences of
 * [SyncLogEntry]: they hold names. [path] is there to become a pseudonym and is never to be written as it is.
 */
data class SyncEvent(val level: String, val word: String, val path: String? = null, val code: String? = null, val ms: Long? = null, val numbers: Map<String, Int> = emptyMap())
data class SyncAccount(val email: String, val accountId: String, val deviceId: String)
data class SyncScanEntry(val path: String, val size: Long, val mtimeMs: Long)

data class SyncPublicState(
    val status: SyncStatus = SyncStatus.UNAVAILABLE,
    val account: SyncAccount? = null,
    val vaultId: String? = null,
    val lastSyncAt: String? = null,
    val error: String? = null,
    val progress: SyncProgress? = null,
    val pendingLocal: Int = 0,
    val trackedFiles: Int = 0,
    val conflicts: List<SyncConflict> = emptyList(),
    val log: List<SyncLogEntry> = emptyList(),
    val info: SyncAccountInfo? = null,
    /** A logout or vault switch asked the running cycle to stop; it ends after the file in flight. */
    val stopping: Boolean = false,
    /**
     * The notes on this device were last synced with another account (its name, or "" when unknown). Nothing is
     * uploaded to or downloaded from the account signed in now until the user takes the notes over
     * ([SyncEngine.adoptForeignVault]), so one person's notes never land in another person's account. Desktop
     * `SyncPublicState.foreignVault`.
     */
    val foreignVault: String? = null,
    /**
     * Notes held on this device: `.fanote` archives (and the legacy deletes they replace) that wait until the account
     * uses `.fanote`, or until their own upload went through.
     */
    val heldNotes: Int = 0,
    /** Large files still being downloaded in the background after the cycle finished (see [LARGE_DOWNLOAD_BYTES]). */
    val backgroundDownloads: Int = 0,
)

/** Desktop `syncStatusLabel` for the account card and the status line. */
fun syncStatusLabel(state: SyncPublicState): String = if (state.stopping && state.status == SyncStatus.SYNCING) "Synchronisierung angehalten …" else when (state.status) {
    SyncStatus.SYNCING -> state.progress?.let { progress ->
        if (progress.total > 0) {
            val verb = when (progress.phase) {
                "pull" -> "Holt"
                "push" -> "Lädt hoch"
                else -> "Prüft"
            }
            // A large file goes up in chunks: its share is shown, so a long upload visibly moves.
            val share = if (progress.bytesTotal > 0) " · ${(progress.bytesDone * 100 / progress.bytesTotal).coerceIn(0, 100)} %" else ""
            "$verb ${progress.done}/${progress.total}$share"
        } else {
            "Synchronisiert …"
        }
    } ?: "Synchronisiert …"
    SyncStatus.IDLE -> when {
        state.heldNotes == 1 -> "Synchron · 1 Notiz wartet auf das neue Format"
        state.heldNotes > 1 -> "Synchron · ${state.heldNotes} Notizen warten auf das neue Format"
        else -> "Synchron"
    }
    SyncStatus.OFFLINE -> "Offline – wartet auf Verbindung"
    SyncStatus.ERROR -> "Sync-Fehler"
    SyncStatus.PAUSED -> "Sync pausiert"
    SyncStatus.SIGNED_OUT -> "Nicht angemeldet"
    SyncStatus.UNAVAILABLE -> "Sync nicht verfügbar"
}

/** Desktop `formatBytes`: two decimals for GB, one for MB, rounded KB. */
fun syncByteLabel(bytes: Long): String = when {
    bytes >= 1024L * 1024L * 1024L -> String.format(Locale.US, "%.2f GB", bytes / (1024.0 * 1024.0 * 1024.0))
    bytes >= 1024L * 1024L -> String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
    bytes >= 1024L -> "${(bytes.toDouble() / 1024.0).roundToInt()} KB"
    else -> "$bytes B"
}

fun syncUsagePercent(bytes: Long, quotaBytes: Long): Int =
    if (quotaBytes <= 0L) 0 else minOf(100, (bytes.toDouble() / quotaBytes * 100.0).roundToInt())

fun syncUsageLabel(files: Int, bytes: Long, quotaBytes: Long): String =
    "$files Dateien · ${syncByteLabel(bytes)} von ${syncByteLabel(quotaBytes)}"

interface SyncHost {
    suspend fun vaultId(): String
    suspend fun scan(): List<SyncScanEntry>
    suspend fun read(path: String): ByteArray

    /** Size and time of one file as [scan] lists it, or null when there is none. A host that can look at one file overrides it. */
    suspend fun stat(path: String): SyncScanEntry? = scan().firstOrNull { it.path == path }
    suspend fun write(path: String, bytes: ByteArray, mtimeMs: Long): SyncScanEntry

    /**
     * Compare-and-swap for the engine's pull: writes only while the file still holds bytes with SHA-256
     * [expectedSha256] (null: the file must not exist) and returns null when it does not, so a save that landed after
     * the engine's last look is never replaced. Hosts with a per-file write lock should override this and check inside it.
     */
    suspend fun writeIfUnchanged(path: String, bytes: ByteArray, mtimeMs: Long, expectedSha256: String?): SyncScanEntry? {
        val current = try {
            read(path)
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: NoSuchElementException) {
            null
        } catch (_: Exception) {
            return null
        }
        val matches = if (expectedSha256 == null) current == null else current != null && sha256Hex(current) == expectedSha256
        return if (matches) write(path, bytes, mtimeMs) else null
    }

    /**
     * [writeIfUnchanged] over [here], the bytes the file must still have, once they are in the note's version history. Throws
     * [ch.fasrv.fanotes.vault.VersionNotKeptException] when they cannot be kept; then nothing is written. Hosts with a
     * per-file write lock do all of it inside.
     */
    suspend fun writeKeeping(path: String, bytes: ByteArray, mtimeMs: Long, here: ByteArray): SyncScanEntry? {
        val expected = sha256Hex(here)
        if (!stillIs(path, expected)) return null
        if (!keepBeforeMerge(path, here, bytes, lasting = true)) throw ch.fasrv.fanotes.vault.VersionNotKeptException(path)
        return writeIfUnchanged(path, bytes, mtimeMs, expected)
    }

    /**
     * Writes [size] bytes from [open] whose SHA-256 must be [sha256], replacing the file only once the new bytes are
     * complete and checked (a large download is never held whole where the host streams: the apps use
     * [ch.fasrv.fanotes.vault.VaultIo.writeVerified]). Throws, leaving the previous file, when the bytes differ.
     */
    suspend fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, mtimeMs: Long): SyncScanEntry {
        val bytes = open().use { it.readBytes() }
        if (bytes.size.toLong() != size || sha256Hex(bytes) != sha256) throw java.io.IOException("The download of $path did not read back intact")
        return write(path, bytes, mtimeMs)
    }

    /**
     * [writeVerified] only while the file still is [expectedSha256] (null: while there is none), else null and nothing
     * is written. See [writeIfUnchanged].
     */
    suspend fun writeVerifiedIfUnchanged(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, mtimeMs: Long, expectedSha256: String?): SyncScanEntry? =
        if (stillIs(path, expectedSha256)) writeVerified(path, open, size, sha256, mtimeMs) else null

    suspend fun remove(path: String)

    /** [remove] only while the file still is [expectedSha256]; false when it is not. See [writeIfUnchanged]. */
    suspend fun removeIfUnchanged(path: String, expectedSha256: String): Boolean = stillIs(path, expectedSha256).also { if (it) remove(path) }

    /** [trash] only while the file still is [expectedSha256]; false when it is not. */
    suspend fun trashIfUnchanged(path: String, expectedSha256: String): Boolean = stillIs(path, expectedSha256).also { if (it) trash(path) }

    private suspend fun stillIs(path: String, expectedSha256: String?): Boolean {
        val current = try {
            read(path)
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: NoSuchElementException) {
            return expectedSha256 == null
        } catch (_: Exception) {
            return false
        }
        return sha256Hex(current) == expectedSha256
    }

    suspend fun readState(vaultId: String): String?
    suspend fun writeState(vaultId: String, json: String?)

    /**
     * Where the engine keeps the merge base of a note (the version both devices last had), one small record per
     * [slot]. A host that cannot keep them returns null and ignores writes: a clash of that note then keeps both
     * copies instead of merging (the safe answer).
     */
    suspend fun readMergeBase(slot: String): String? = null
    suspend fun writeMergeBase(slot: String, json: String?) {}

    /**
     * Keeps this device's own version of a note ([bytes], the file at [path]) in its version history before [merged] is written
     * over it ([ch.fasrv.fanotes.vault.keepVersionBeforeMerge]). False: it could not be kept, so both versions stay as files.
     * [lasting]: the version may be the only place of what it holds, and is not cleaned up after two days.
     */
    suspend fun keepBeforeMerge(path: String, bytes: ByteArray, merged: ByteArray, lasting: Boolean = false): Boolean = true
    /** The stored sign-in, or null when there is none. Throws when there is one that cannot be read now. */
    suspend fun readSecrets(): String?
    suspend fun writeSecrets(json: String?)

    /**
     * A write of this file was cut off and is not completed yet, so it may be short (`VaultIo.hasUnfinishedWrite`).
     * It is treated like a note open in the editor: not uploaded, not deleted on the server, not written over.
     */
    fun unfinishedWrite(path: String): Boolean = false

    /**
     * Puts right what a killed process left half done in the vault (`VaultIo.settleInterruptedWrites`), first thing in
     * every cycle: a file whose replacement was cut off between its renames is back before the cycle looks at it, so
     * it is never taken for a local delete.
     */
    suspend fun settleInterruptedWrites() {}

    /** Whether the vault stores a file under exactly this name ([ch.fasrv.fanotes.vault.VaultIo.holdsName]). */
    fun holdsName(path: String): Boolean = true

    /**
     * A stream of the file, for an upload too large to hold in memory (a chunked upload reads it in pieces, more than
     * once). Null: this host has no streams, and the file is read whole as before.
     */
    fun openStream(path: String): java.io.InputStream? = null

    /** Whether [openStream] works on this host. */
    val streams: Boolean get() = false

    /** Random access to the file (a large `.fanote` is checked by offset), or null. */
    fun openSource(path: String): ch.fasrv.fanotes.fanote.FanoteSource? = null

    /**
     * Moves a vault file into this device's trash, so it can be restored (the apps use their trash,
     * [ch.fasrv.fanotes.vault.trashVaultFile]). The default keeps a copy under `.fanotes/trash/sync/`, which never
     * syncs, before the file is removed.
     */
    suspend fun trash(path: String) {
        val bytes = read(path)
        write("$SYNC_TRASH_DIRECTORY/${System.currentTimeMillis()}/$path", bytes, System.currentTimeMillis())
        remove(path)
    }
}

/** Free storage kept beyond twice a large file's size before its background download starts. */
private const val BACKGROUND_SPACE_MARGIN_BYTES = 64L * 1024 * 1024

/** The files whose name says whose a `.famd` is (FANOTE_FORMAT.md 11.6). */
private val COMING_NAMES = listOf(".md", ".markdown", ".famd", ".pdf", ".fanote")

/** A server file id as a file name in the download directory (the ids are hex). */
private val SAFE_FILE_ID = Regex("[A-Za-z0-9_-]{1,200}")

/** Reads that stop once [job] is cancelled (a logout or a vault switch stops a large download or decryption). */
private class CancellableInput(input: java.io.InputStream, private val job: Job?) : java.io.FilterInputStream(input) {
    override fun read(): Int {
        job?.ensureActive()
        return super.read()
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
        job?.ensureActive()
        return super.read(b, off, len)
    }
}

/** Where [SyncHost.trash] keeps a file on a host without its own trash. */
const val SYNC_TRASH_DIRECTORY = ".fanotes/trash/sync"

/**
 * The device's own storage failed (full, read-only, the folder gone), not the network: the cycle reports it at once
 * instead of retrying it quickly as "offline" and downloading the same files again (B-19).
 */
class LocalVaultIoFailure(cause: java.io.IOException) : IllegalStateException(
    if (cause is java.nio.file.AccessDeniedException || cause.message.orEmpty().contains("EROFS") || cause.message.orEmpty().contains("Read-only", ignoreCase = true)) {
        "Der Vault-Ordner kann nicht beschrieben werden."
    } else if (cause.message.orEmpty().contains("ENOSPC") || cause.message.orEmpty().contains("No space left", ignoreCase = true)) {
        "Der Speicher des Geräts ist voll."
    } else {
        "Der Vault-Ordner konnte nicht gelesen oder beschrieben werden."
    },
    cause,
)

/** [SyncHost] whose storage errors come out as [LocalVaultIoFailure], so they never pass for network trouble. */
private class LocalIoGuardHost(private val inner: SyncHost) : SyncHost by inner {
    private inline fun <T> local(block: () -> T): T = try {
        block()
    } catch (error: java.io.IOException) {
        throw LocalVaultIoFailure(error)
    }

    override suspend fun scan(): List<SyncScanEntry> = local { inner.scan() }
    override suspend fun read(path: String): ByteArray = local { inner.read(path) }
    override suspend fun stat(path: String): SyncScanEntry? = local { inner.stat(path) }
    override suspend fun write(path: String, bytes: ByteArray, mtimeMs: Long): SyncScanEntry = local { inner.write(path, bytes, mtimeMs) }
    override suspend fun writeIfUnchanged(path: String, bytes: ByteArray, mtimeMs: Long, expectedSha256: String?): SyncScanEntry? = local { inner.writeIfUnchanged(path, bytes, mtimeMs, expectedSha256) }
    override suspend fun writeKeeping(path: String, bytes: ByteArray, mtimeMs: Long, here: ByteArray): SyncScanEntry? = local { inner.writeKeeping(path, bytes, mtimeMs, here) }
    override suspend fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, mtimeMs: Long): SyncScanEntry = local { inner.writeVerified(path, open, size, sha256, mtimeMs) }
    override suspend fun writeVerifiedIfUnchanged(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, mtimeMs: Long, expectedSha256: String?): SyncScanEntry? =
        local { inner.writeVerifiedIfUnchanged(path, open, size, sha256, mtimeMs, expectedSha256) }
    override suspend fun remove(path: String) = local { inner.remove(path) }
    override suspend fun removeIfUnchanged(path: String, expectedSha256: String): Boolean = local { inner.removeIfUnchanged(path, expectedSha256) }
    override suspend fun trashIfUnchanged(path: String, expectedSha256: String): Boolean = local { inner.trashIfUnchanged(path, expectedSha256) }
    override suspend fun readState(vaultId: String): String? = local { inner.readState(vaultId) }
    override suspend fun writeState(vaultId: String, json: String?) = local { inner.writeState(vaultId, json) }
}

class SyncEngineOptions(
    val platform: String = "android",
    val deviceName: () -> String = { "Android tablet" },
    val automatic: () -> Boolean = { true },
    /** Delay between automatic cycles; tests shorten it. */
    val autoIntervalMs: Long = AUTO_INTERVAL_MS,
    /** Tests shorten the waits before a stored sign-in is read again. */
    val secretsRetryScale: Double = 1.0,
    /** True while the note is dirty, so a remote change waits for the next cycle. */
    val isPathBusy: (String) -> Boolean = { false },
    val excludedPrefixes: () -> List<String> = { emptyList() },
    val includeRecognitionModel: () -> Boolean = { false },
    val includeHistory: () -> Boolean = { false },
    val onApplied: (written: List<String>, removed: List<String>) -> Unit = { _, _ -> },
    /** A local edit was reported ([SyncEngine.notifyLocalChange]), whether or not a sync follows. Called on the caller's thread. */
    val onLocalChange: () -> Unit = {},
    val onConflict: (SyncConflict) -> Unit = {},
    val onSignedOut: (String) -> Unit = {},
    /** Fixed numeric/enum diagnostics only: never paths, metadata, or document contents. */
    val onDiagnostic: (String) -> Unit = {},
    val now: () -> Long = { System.currentTimeMillis() },
    /** Delays before the quick retries of an automatic cycle that hit a transient failure. */
    val retryBackoffMs: List<Long> = TRANSIENT_RETRY_BACKOFF_MS,
    /** How long a logout or vault switch waits for the requests in flight before it gives up on them; tests shorten it. */
    val stopAbortMs: Long = STOP_ABORT_MS,
    /**
     * Where large files are downloaded to before they are checked and moved into the vault (app cache storage).
     * Null: every file is downloaded in memory inside the cycle, as before.
     */
    val downloadDirectory: () -> java.io.File? = { null },
    /** See [LARGE_DOWNLOAD_BYTES]; tests lower it. */
    val largeDownloadBytes: Long = LARGE_DOWNLOAD_BYTES,
    /** See [SKIP_RETRY_BACKOFF_MS]; tests shorten it. */
    val skipRetryBackoffMs: List<Long> = SKIP_RETRY_BACKOFF_MS,
    /** See [LARGE_WAITING_LIMIT]; tests lower it. */
    val largeWaitingLimit: Int = LARGE_WAITING_LIMIT,
    /** For a journal on this device. Null: nothing is made for it. Called on the engine's thread, so it must return at once. */
    val onEvent: ((SyncEvent) -> Unit)? = null,
)

internal data class LocalBase(
    val id: String,
    val revision: Long,
    val sha256: String,
    val size: Long,
    val mtimeMs: Long,
    val contentSha256: String = "",
    val blank: Boolean = false,
    /**
     * The date in the manifest of the archive here. It is another one than the common version's when the note was converted on
     * two devices: a file with equal content is left in place. "" is not known (also: written by an older build), "-" is no date.
     */
    val created: String = "",
)

private data class EngineState(
    val accountId: String,
    var cursor: Long,
    var lastSyncAt: String?,
    val files: LinkedHashMap<String, LocalBase>,
    var conflicts: MutableList<SyncConflict>,
    val pendingDeletes: MutableList<String> = mutableListOf(),
    val skipped: MutableList<SyncRemoteEntry> = mutableListOf(),
    /** The folders kept on this device at the last pull, so a folder that syncs again is pulled in full. Null: none (or an older build). */
    var excluded: List<String>? = null,
    /** See [SyncPublicState.foreignVault]; same field as the desktop's state. Older builds ignore it. */
    var foreignVault: String? = null,
    /** The account [foreignVault] names. */
    var foreignAccountId: String? = null,
    /** `.fanotes/` data files as this device last synced them, for the per-key merge (MetaMerge.kt). Older builds ignore it. */
    val metaBases: LinkedHashMap<String, MetaBase> = linkedMapOf(),
    /** Chunked uploads in progress by path (FANOTE-CHUNKED-UPLOAD.md 3), so they resume after the process died. */
    val uploads: LinkedHashMap<String, PendingUpload> = linkedMapOf(),
    /**
     * Legacy files a `.fanote` conversion removed here, with the archive that holds them now. The server copy is
     * deleted only once the account uses `.fanote` and that archive is on the server; until then the file is neither
     * deleted nor brought back (FANOTE-REVIEW-1 blockers 1 and 8).
     */
    val conversionDeletes: LinkedHashMap<String, String> = linkedMapOf(),
    /** Versions (size, time) of files the server refused as too large, so a restart does not send them again. */
    val tooLarge: LinkedHashMap<String, Pair<Long, Long>> = linkedMapOf(),
    /**
     * Large files the cursor has passed whose background download has not put them in place yet, by file id. Their own
     * list, not the capped skip list: a trimmed entry was never pulled again. Each pull hands the ones not waiting in
     * this process's lane to the lane again, so they survive a restart.
     */
    val largeWaiting: LinkedHashMap<String, SyncRemoteEntry> = linkedMapOf(),
    /** False for a state an older build wrote (no [largeWaiting]): its large files still sit on the skip list. */
    var largeMigrated: Boolean = true,
    /** An older build's skip list was full, so large files may be lost behind the cursor: see [SyncEngine.rescanLostLarge]. */
    var largeRescan: Boolean = false,
    /** Written by a build that never drops an entry of [skipped]. */
    var skipsHeld: Boolean = false,
    /** Notes an editor of this device saved and that are not uploaded yet: a much shorter version of them is meant. */
    val edited: MutableSet<String> = linkedSetOf(),
    /**
     * Paths the user freed (renamed, moved, trashed or deleted what was there) and where another file stands now that is not
     * uploaded yet: a new note, not a damaged version of the one the account still has there. See [SyncEngine.noteReplaced].
     */
    val replaced: MutableSet<String> = linkedSetOf(),
    /** `.famd` files whose merged drawing still has to go into its record: see [SyncEngine.writeInkRecords]. */
    val inkRecords: MutableSet<String> = linkedSetOf(),
    /** What a rename, move or deletion of this device was taking away when this was written: see [SyncEngine.goingFrom]. Older builds ignore it. */
    val leaving: MutableSet<String> = linkedSetOf(),
    /** Random; names the records of uploads without an answer ([SyncEngine.rememberSent]). Null until the first one. Older builds ignore it. */
    var sentKey: String? = null,
    /** What handwriting whose delete arrives later is decided with: see [ArrivingInk]. */
    val ink: InkMemory = InkMemory(),
)

/** A metadata file's text at [revision] ([sha256] of its bytes): the version both devices had, for [mergeMetaJson]. */
private data class MetaBase(val revision: Long, val sha256: String, val text: String)

/** A metadata file larger than this is not kept as a base; its clashes are settled without one. */
private const val MAX_META_BASE_BYTES = 256 * 1024
private const val MAX_NOTE_BASE_BYTES = 8 * 1024 * 1024
/** How much one cycle reads at most to add the dates an older build did not record ([SyncEngine.addMissingDates]). */
private const val DATES_PER_CYCLE_BYTES = 64L * 1024 * 1024
/** All bases of a vault together; the state file is written on every cycle. */
private const val MAX_META_BASES_TOTAL = 2 * 1024 * 1024

/** Names the per-account KDF iteration memory in the host's small-record store (the desktop keeps the same record). */
private const val KDF_MEMORY_SLOT = "fanotes-sync-kdf-floor-v1"

private data class Secrets(
    val accountId: String,
    val deviceId: String,
    val token: String,
    val expiresAt: String,
    val email: String,
    val vaultSecret: String,
)

/**
 * Pull, then scan, then push. A 409 keeps the server copy on the original path
 * and writes the local bytes beside it as a conflict copy, which the next push
 * uploads so every device ends up with both. See `fanotes/src/lib/sync/engine.ts`.
 *
 * A 409 is resolved in the same cycle from the entry the server sends with it,
 * never by waiting for the pull: the cursor can already be past that entry. A
 * refused (guard) body is never sent again, a tombstone is recreated once, and a
 * newer live entry is applied like a pulled change.
 *
 * File-table updates run on one engine thread. Downloads inside a cycle are
 * sequential so a revision cursor cannot move past a deferred note. Uploads run
 * in parallel (see `runLimited`): each touches only its own file entry.
 */
class SyncEngine(
    private val api: SyncApi,
    private val options: SyncEngineOptions = SyncEngineOptions(),
) : AutoCloseable {
    @Volatile private var memoryPaused = false
    @Volatile private var memoryCooling = false
    private var memoryStrikes = 0
    private var emergencyReserve: ByteArray? = ByteArray(256 * 1024)
    private val memoryBudgetFailure = SyncDocumentLimitException()
    private val dispatcher: ExecutorCoroutineDispatcher = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "fanotes-sync").apply { isDaemon = true }
    }.asCoroutineDispatcher()
    private val scope = CoroutineScope(dispatcher + SupervisorJob())
    private val cycleLock = Mutex()
    private val _state = kotlinx.coroutines.flow.MutableStateFlow(SyncPublicState())
    val state: kotlinx.coroutines.flow.StateFlow<SyncPublicState> = _state

    private var host: SyncHost? = null
    private var session: SyncSession? = null
    private var keys: SyncKeys? = null
    private var vaultSecretBase64: String? = null
    private var vaultId: String? = null
    /** Note id -> "revision:sha256" of the base already stored this session (a base is not written twice). */
    private val keptNoteBases = HashMap<String, String>()
    private var engineState: EngineState? = null
    private var disposed = false
    private var queued = false
    /** Set by a logout, account removal or vault switch: the running cycle takes no further file after the one in flight. */
    @Volatile private var stopRequested = false
    /** A logout or account removal is under way: nothing new starts until the session is gone. */
    @Volatile private var leaving = false
    private var timer: Job? = null
    /** The timer job that is inside a sync cycle right now. It is never cancelled from outside. */
    private var cycleJob: Job? = null
    private var autoPaused = false
    private var debounce: Job? = null
    private val cleared = mutableSetOf<String>()
    private var failureStreak = 0
    private var failingSince = 0L
    private var userRequested = false
    /** When the last cycle ended (any outcome), from [SyncEngineOptions.now]. */
    @Volatile private var lastCycleAt = 0L
    @Volatile private var phase = "auth"
    private val arriving = ArrivingInk(object : InkAccess {
        private fun state() = checkNotNull(engineState)
        private fun host() = checkNotNull(host)
        override val table get() = state().files
        override val memory get() = state().ink
        override fun now() = options.now()
        override fun takenHere(path: String) = takenAway(state(), path)
        override fun busy(path: String) = pathBusy(path)
        override suspend fun scan() = host().scan().map { it.path }
        override suspend fun read(path: String) = host().read(path)
        override suspend fun look(path: String) = localSnapshot(path, host())?.let { inkHere(path, it, state()) }
        override fun metaOf(entry: SyncRemoteEntry) = entry.meta?.let { meta -> keys?.let { runCatching { decryptMeta(it, entry.id, meta) }.getOrNull() } }
        override suspend fun writeNew(path: String, bytes: ByteArray) = host().writeIfUnchanged(path, bytes, options.now(), null) != null
        override suspend fun takeAway(path: String, sha256: String, keep: Boolean) =
            if (keep) host().trashIfUnchanged(path, sha256) else host().removeIfUnchanged(path, sha256)
        override suspend fun save() = persistState()
        override fun log(text: String, word: String, path: String) = log("warn", text, word, path)
    })

    /** Tests shorten [INK_DELETE_WAIT_MS]. */
    internal var inkDeleteWaitMs by arriving::waitMs

    fun attach(host: SyncHost) {
        this.host = LocalIoGuardHost(host)
    }

    /**
     * Loads the stored session. With [syncNow] a cycle runs at once and the timer follows; without it the engine starts
     * paused: a process the system started for a push, a widget or a job must not sync all notes each time. Syncing begins
     * with [resumeAutomaticSync] (the app came to the front) or an explicit [syncNow] call (the notes job).
     */
    suspend fun start(syncNow: Boolean = true) = onEngine { startOnEngine(syncNow) }

    /**
     * Loads the stored session when this process has none yet: a background job (WorkManager) runs without the
     * screen that normally starts the engine. A running engine is left alone. Returns whether a session exists.
     */
    suspend fun startIfNeeded(): Boolean = onEngine {
        if (session == null) startOnEngine()
        session != null
    }

    private suspend fun startOnEngine(syncNow: Boolean = true) {
        val current = host ?: return
        disposed = false
        autoPaused = !syncNow
        vaultId = current.vaultId()
        val stored = try {
            current.readSecrets()
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            // The key store does not answer (right after a restart of the device): signed in all the same.
            publish(state.value.copy(status = SyncStatus.SIGNED_OUT, vaultId = vaultId))
            retrySecrets()
            return
        }
        secretsRetry?.cancel()
        secretsRetry = null
        secretsFailures = 0
        val secrets = parseSecrets(stored)
        if (secrets == null) {
            publish(state.value.copy(status = SyncStatus.SIGNED_OUT, vaultId = vaultId))
            return
        }
        adoptSecrets(secrets)
        log("info", "Signed in as ${secrets.email}.", "session-kept")
        // Not paused any more: the app came to the front while the session was loading, when [resumeAutomaticSync] had no
        // session to sync with yet.
        if (syncNow || !autoPaused) schedule(0)
    }

    /** Set while a stored sign-in could not be read: it is read again after 5, 15 and 60 s, and whenever the app comes to the front. */
    private var secretsRetry: Job? = null
    private var secretsFailures = 0

    private fun retrySecrets() {
        if (secretsFailures == 0) log("warn", "The sign-in stored on this device could not be read. It is tried again.", "sign-in-unreadable")
        val wait = SECRETS_RETRY_MS.getOrNull(secretsFailures)?.times(options.secretsRetryScale)?.toLong()
        secretsFailures += 1
        secretsRetry?.cancel()
        secretsRetry = if (wait == null) null else scope.launch {
            delay(wait)
            readSecretsAgain()
        }
    }

    private suspend fun readSecretsAgain() {
        // Signed in by hand meanwhile: that session stands.
        if (disposed || session != null || secretsFailures == 0) return
        secretsRetry = null
        startOnEngine(syncNow = !autoPaused)
    }

    /**
     * Stop the automatic timer so a background process does not keep syncing every minute. A local change that was
     * still waiting for its debounce (the user left the app right after an edit) is synced now instead of being
     * dropped until the app is opened again.
     */
    fun pauseAutomaticSync() {
        autoPaused = true
        cancelTimer()
        timer = null
        val pendingEdit = debounce?.isActive == true
        debounce?.cancel()
        debounce = null
        if (pendingEdit && session != null && !memoryPaused && !memoryCooling) scope.launch { syncNowOnEngine("local-change") }
    }

    /** The app came to the front: re-arms the timer only if a background job had paused it. */
    fun resumeAutomaticSyncIfPaused() {
        if (autoPaused) resumeAutomaticSync()
    }

    /**
     * The app came to the front: re-arms the timer and, with automatic sync on, syncs at once when the last cycle is
     * older than [RESUME_SYNC_AFTER_MS] (changes made on other devices meanwhile show up right away, not a minute later).
     */
    fun resumeAutomaticSync() {
        autoPaused = false
        scope.launch {
            if (secretsFailures > 0) {
                secretsRetry?.cancel()
                readSecretsAgain()
            }
            val retry = memoryPaused || memoryCooling
            if (retry) clearMemoryHold()
            val due = options.automatic() && session != null && !cycleLock.isLocked && options.now() - lastCycleAt >= RESUME_SYNC_AFTER_MS
            schedule(if (retry || due) 0L else options.autoIntervalMs)
        }
    }

    suspend fun switchVault() = onEngine {
        val current = host ?: return@onEngine
        stopCycleAndWait()
        // Large downloads waiting belong to the other vault, and so do their parts.
        backgroundQueue.clear()
        waitingPaths.clear()
        declinedBackground.clear()
        retries.clear()
        runCatching { sweepDownloads() }
        vaultId = current.vaultId()
        val active = session
        if (active != null) {
            engineState = parseState(current.readState(vaultId!!), active.accountId).also(::adoptTooLarge).also(::adoptLargeWaiting).also(::recallWaiting)
            publish(state.value.copy(vaultId = vaultId, lastSyncAt = engineState?.lastSyncAt, trackedFiles = engineState?.files?.size ?: 0, conflicts = engineState?.conflicts?.toList() ?: emptyList(), foreignVault = engineState?.foreignVault))
            schedule(0)
        } else {
            publish(state.value.copy(vaultId = vaultId))
        }
    }

    fun notifyLocalChange() {
        runCatching { options.onLocalChange() }
        if (session != null && !leaving) localChangeSeq.incrementAndGet()
        if (memoryPaused || memoryCooling || session == null || !options.automatic()) return
        debounce?.cancel()
        debounce = scope.launch {
            delay(LOCAL_DEBOUNCE_MS)
            syncNowOnEngine("local-change")
        }
    }

    /**
     * Files the user just added (an upload, a share into the app). Like [notifyLocalChange], but at once: such a file is
     * complete when it is reported, so there is no burst of saves to wait for. A small new file does not wait for the
     * cycle's turn either. It goes up beside a long pull or a big upload that is running.
     */
    fun notifyFilesAdded(paths: Collection<String>) {
        if (paths.isEmpty()) return
        runCatching { options.onLocalChange() }
        if (session != null && !leaving) localChangeSeq.incrementAndGet()
        if (memoryPaused || memoryCooling || session == null || !options.automatic()) return
        debounce?.cancel()
        debounce = null
        val added = paths.map { it.trim('/') }.distinct()
        synchronized(express) {
            express.removeAll { it.isCompleted }
            express += scope.launch { uploadAdded(added) }
        }
        scope.launch { syncNowOnEngine("local-change") }
    }

    /** The express uploads running now ([uploadAdded]); a stop waits for them. */
    private val express = mutableListOf<kotlinx.coroutines.Job>()

    /**
     * Paths an express upload is sending, each completed when that upload ended. The cycle's push waits for it and sends
     * the file itself if it failed, so a cycle that ends well carried the file ([hasUnsyncedLocalChanges], [completedCycles]).
     */
    private val expressPaths = java.util.concurrent.ConcurrentHashMap<String, kotlinx.coroutines.CompletableDeferred<Unit>>()

    /**
     * The express lane: sends small files this device just got and the server has never seen from here. Everything that
     * needs a decision stays with the cycle that follows: a tracked file, an archive (the format gate), a data file, a
     * name that clashes, and every refusal of the server. [notifyFilesAdded] always asks for that cycle.
     */
    private suspend fun uploadAdded(paths: List<String>) {
        val currentHost = host ?: return
        val table = engineState ?: return
        val syncKeys = keys ?: return
        val active = session ?: return
        if (table.foreignVault != null) return
        fun current() = !leaving && !disposed && session === active && engineState === table
        val entries = paths.mapNotNull { path ->
            if (!acceptsPath(path) || path.startsWith(".fanotes/") || ch.fasrv.fanotes.vault.isFanotePath(path)) return@mapNotNull null
            try {
                currentHost.stat(path)
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (_: Exception) {
                null
            }
        }.filter { it.size <= SMALL_UPLOAD_BYTES && !refusedAsTooLarge(it) }
        runLimited(entries, PUSH_CONCURRENCY, PUSH_BYTE_BUDGET, { it.size }) { entry ->
            val path = entry.path
            if (!current() || pathBusy(path) || table.files[path] != null || uploadingNow.containsKey(path)) return@runLimited
            val id = fileIdFor(syncKeys, path)
            // The same name in another Unicode form is a twin: the push names it and syncs one of them.
            if (table.files.values.any { it.id == id }) return@runLimited
            val ended = kotlinx.coroutines.CompletableDeferred<Unit>()
            if (expressPaths.putIfAbsent(path, ended) != null) return@runLimited
            uploadingNow[path] = 0L to entry.size + SYNC_ENCRYPTION_OVERHEAD_BYTES
            fileStatusMoved()
            try {
                val result = uploadPath(entry, table, syncKeys, active, currentHost, decide = false)
                if ((result == "uploaded" || result == "unchanged") && current()) persistState()
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                // The cycle meets the same error, decides and reports it.
                diagnostic("sync express upload failed class=${safeLogToken(error.javaClass.simpleName)}")
            } finally {
                uploadingNow.remove(path)
                expressPaths.remove(path)
                ended.complete(Unit)
                fileStatusMoved()
            }
        }
    }

    /** Files being uploaded now: encrypted bytes sent and in total. Written from the transport's thread too. */
    private val uploadingNow = java.util.concurrent.ConcurrentHashMap<String, Pair<Long, Long>>()

    /** Why the last attempt at a file did not upload it, for exactly the version (size, time) that was tried. */
    private class UploadProblem(val size: Long, val mtimeMs: Long, val problem: FileSyncProblem, val message: String)

    private val uploadProblems = java.util.concurrent.ConcurrentHashMap<String, UploadProblem>()

    /** Archives the last push held back until the account uses `.fanote`. */
    @Volatile private var heldArchives: Set<String> = emptySet()

    /** Moves on with every change of a file's status that [state] does not show by itself. */
    private val fileStatusTick = kotlinx.coroutines.flow.MutableStateFlow(0L)

    private fun fileStatusMoved() = fileStatusTick.update { it + 1 }

    private fun uploadSent(path: String, sent: Long, total: Long) {
        // A late report of a transfer that ended already must not bring it back.
        if (uploadingNow.computeIfPresent(path) { _, _ -> sent.coerceAtMost(total) to total } != null) fileStatusMoved()
    }

    private fun uploadProblem(entry: SyncScanEntry, problem: FileSyncProblem, message: String) {
        uploadProblems[entry.path] = UploadProblem(entry.size, entry.mtimeMs, problem, message)
    }

    /**
     * Whether the version of [path] on this device now is on the server: waiting, being sent (with bytes), done, or
     * failed with the reason. It asks the engine's own records (what the server confirmed), never the network, so it
     * also answers after a restart ([startIfNeeded] first). See [FileSyncStatus].
     */
    suspend fun fileSyncStatus(path: String): FileSyncStatus = onEngine { fileStatusOnEngine(path) }

    /** [fileSyncStatus] of every path in [paths], now and after each change. Never completes; collect it while it is shown. */
    fun fileSyncStatuses(paths: Collection<String>): kotlinx.coroutines.flow.Flow<Map<String, FileSyncStatus>> {
        val wanted = paths.toSet()
        // The log and the counters change `state` without moving a file; a fast upload reports often. A collector gets the
        // latest status at most ten times a second, and only when it differs.
        return kotlinx.coroutines.flow.combine(state, fileStatusTick) { _, _ -> }
            .conflate()
            .transform {
                emit(onEngine { wanted.associateWith { path -> fileStatusOnEngine(path) } })
                delay(FILE_STATUS_STEP_MS)
            }
            .distinctUntilChanged()
    }

    private suspend fun fileStatusOnEngine(raw: String): FileSyncStatus {
        val path = raw.trim('/')
        uploadingNow[path]?.let { (sent, total) -> return FileSyncStatus.Uploading(sent, total) }
        val currentHost = host ?: return FileSyncStatus.Waiting(FileSyncWait.SIGNED_OUT)
        if (!acceptsPath(path)) return FileSyncStatus.Failed(FileSyncProblem.NOT_SYNCED, "Diese Datei bleibt nur auf diesem Gerät.")
        val local = try {
            currentHost.stat(path)
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            return FileSyncStatus.Failed(FileSyncProblem.UNREADABLE, "Die Datei konnte nicht gelesen werden.")
        } ?: return FileSyncStatus.Failed(FileSyncProblem.MISSING, "Die Datei ist nicht mehr auf diesem Gerät.")
        val table = engineState
        if (session == null || table == null) return FileSyncStatus.Waiting(FileSyncWait.SIGNED_OUT)
        if (table.foreignVault != null) return FileSyncStatus.Waiting(FileSyncWait.PAUSED)
        val base = table.files[path]
        // The record of an upload the server answered (or of a version taken from it) names exactly this file.
        if (base != null && base.revision > 0 && base.sha256.isNotEmpty() && base.size == local.size && base.mtimeMs == local.mtimeMs && path !in table.replaced) {
            return FileSyncStatus.Done(base.revision)
        }
        unicodeTwins[path]?.let { return FileSyncStatus.Failed(FileSyncProblem.DUPLICATE_NAME, unicodeTwinReason(it)) }
        if (local.size > syncMaxFileBytes || refusedAsTooLarge(local)) return FileSyncStatus.Failed(FileSyncProblem.TOO_LARGE, syncFilesTooLargeMessage(listOf(path)))
        uploadProblems[path]?.takeIf { it.size == local.size && it.mtimeMs == local.mtimeMs }?.let { return FileSyncStatus.Failed(it.problem, it.message) }
        return FileSyncStatus.Waiting(
            when {
                pathBusy(path) -> FileSyncWait.BUSY
                path in heldArchives -> FileSyncWait.FORMAT
                state.value.status == SyncStatus.OFFLINE || failureStreak > 0 -> FileSyncWait.OFFLINE
                memoryPaused || (!options.automatic() && state.value.status != SyncStatus.SYNCING) -> FileSyncWait.PAUSED
                else -> FileSyncWait.QUEUED
            },
        )
    }

    /** The editor cleared this note on purpose. A blank file is not uploaded without it. */
    fun markCleared(path: String) {
        synchronized(cleared) { cleared += path }
    }

    /**
     * An editor of this device saved the note at [path]. A note cut to a fraction is then uploaded like any edit; without
     * the mark (a file some other program cut off) the server's version is put back and the short one kept beside it.
     * Kept in the state, so an edit made offline still counts after a restart.
     */
    fun markEdited(path: String) {
        val normal = normalMark(path) ?: return
        editCounts.merge(normal, 1, Int::plus)
        // A save never waits for the engine; a push that follows it comes after this mark.
        scope.launch {
            val table = engineState ?: return@launch
            if (normal in table.edited || (table.files[normal]?.size ?: 0L) < SHRINK_GUARD_BYTES) return@launch
            table.edited += normal
            persistState()
        }
    }

    /** Saves per path since the start, so that a save made while the note is uploaded keeps its mark. */
    private val editCounts = java.util.concurrent.ConcurrentHashMap<String, Int>()

    /**
     * How often the user took a path away since the start. A trash or rename while the file is on its way finds the older mark still
     * in the list and adds no other: only this tells that what is settled now is not that one.
     */
    private val goneCounts = java.util.concurrent.ConcurrentHashMap<String, Int>()

    private fun countGone(paths: List<String>) = paths.onEach { goneCounts.merge(it, 1, Int::plus) }

    private fun editUploaded(table: EngineState, path: String, seen: Int?, goneSeen: Int?) {
        if (editCounts[path] == seen) table.edited.remove(path)
        table.replaced.remove(path)
        listSettled(table, path, goneSeen)
    }

    /**
     * A new archive where another one was ([EngineState.replaced]) goes up although it may hold the same (both made from one
     * template): its date tells the other devices that it is another note.
     */
    private fun newArchiveAt(path: String, table: EngineState) = path in table.replaced && ch.fasrv.fanotes.vault.isFanotePath(path)

    /** Whether [markCleared] was called for [path] and its blank file is not uploaded yet. */
    fun markedCleared(path: String): Boolean = synchronized(cleared) { path in cleared }

    /** The user deleted or renamed this path. A missing file is not a delete. */
    suspend fun markDeleted(path: String) {
        val normal = normalMark(path) ?: return
        countGone(listOf(normal))
        editState { table -> markGone(table, listOf(normal)) }
        notifyLocalChange()
    }

    /** What [goneHere] was told and no cycle or state has taken over yet. */
    private val gone = java.util.concurrent.ConcurrentLinkedQueue<String>()

    /**
     * The user's rename, move or deletion took these files or folders away ([ch.fasrv.fanotes.vault.NoteChanges.gone]). Like
     * [markDeleted], but it never waits for the engine, so the caller may hold a lock. The next cycle knows of it at once.
     */
    fun goneHere(paths: List<String>) {
        val told = countGone(paths.mapNotNull(::normalMark))
        // In this order: a path is known as leaving or as gone at every moment.
        gone += told
        goingNow -= told.toSet()
        scope.launch {
            val told = takeGone()
            if (told.isNotEmpty()) editStateOnEngine { table -> markGone(table, told) }
            notifyLocalChange()
        }
    }

    private fun takeGone(): List<String> = generateSequence { gone.poll() }.toList()

    /** The files and folders a rename, move or deletion is taking away right now ([goingFrom]). */
    private val goingNow: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    /**
     * These files or folders are about to be taken away ([ch.fasrv.fanotes.vault.NoteChanges.going]). From here to [goneHere]
     * or [stayedHere] they count as busy: a cycle in the middle brings nothing back and deletes nothing in the account. Kept
     * in the state too, for an app that ends in between ([settleLeaving]). Never waits.
     */
    fun goingFrom(paths: List<String>) {
        val told = paths.mapNotNull(::normalMark)
        goingNow += told
        scope.launch { editStateOnEngine { table -> told.filterTo(table.leaving) { it in goingNow } } }
    }

    /** What of [paths] is not [goneHere] by now stays where it is ([ch.fasrv.fanotes.vault.NoteChanges.stayed]). */
    fun stayedHere(paths: List<String>) {
        val told = paths.mapNotNull(::normalMark).toSet()
        goingNow -= told
        scope.launch { editStateOnEngine { table -> table.leaving -= told } }
    }

    private fun leavingNow(path: String) = goingNow.isNotEmpty() && under(goingNow, path)

    private fun under(marks: Collection<String>, path: String) = marks.any { path == it || path.startsWith("$it/") }

    /** The user took [path] away, or is about to: a file missing there is not to come back. */
    private fun takenAway(table: EngineState, path: String) = leavingNow(path) || under(gone, path) || isPendingDelete(table, path)

    /**
     * What an app that ended in the middle of a rename or deletion had announced. Whatever still lies there was never moved, and
     * its mark is dropped; what is missing has gone, and is one the user took away. A look that finds nothing, or lacks other files
     * nobody took away, may be of a folder that is not really there (a card, a storage provider): it decides nothing.
     */
    private suspend fun settleLeaving(table: EngineState, currentHost: SyncHost) {
        // Before the scan: what ends while it runs is told by [goneHere] and [stayedHere].
        val left = table.leaving.filter { it !in goingNow }
        if (left.isEmpty()) return
        val present = currentHost.scan().mapTo(HashSet()) { it.path }
        fun known(path: String) = path in present || under(table.leaving, path) || path in table.conversionDeletes || takenAway(table, path) || !acceptsPath(path)
        if (present.isEmpty() || !table.files.keys.all(::known)) return
        for (path in left) {
            table.leaving -= path
            if (present.none { it == path || it.startsWith("$path/") } && !stillReadable(path, currentHost)) markGone(table, listOf(path))
        }
        persistState()
    }

    private fun markGone(table: EngineState, paths: List<String>) {
        for (path in paths) {
            table.conversionDeletes.remove(path)
            table.leaving.remove(path)
            if (path !in table.pendingDeletes) table.pendingDeletes += path
        }
    }

    /**
     * Finds what stands at a path under an open mark of the user ([EngineState.replaced]). The mark itself is gone after this
     * cycle, the new file may still be open in an editor or have failed to go up, so it is remembered until it is uploaded.
     * A file that is the known one (never gone, or put back unchanged) is none. The marks of a conversion do not count.
     * The task list and the calendar, loose or as an archive, are never one: the app writes them anew by itself, and a short or
     * empty list must not go up over the full one. They keep the rules they have.
     * Another note can have the size and the time of the old one (two of one template, written at once or on a drive that keeps
     * times in steps of two seconds), so under a mark an equal file is read as well: there are few of them.
     */
    private suspend fun noteReplaced(table: EngineState, entries: List<SyncScanEntry>, currentHost: SyncHost) {
        if (table.replaced.isNotEmpty()) entries.mapTo(HashSet()) { it.path }.let { present -> table.replaced.removeAll { it !in present || it !in table.files || managedKindOfPath(it) != null } }
        if (table.pendingDeletes.isEmpty()) return
        for (entry in entries) {
            val base = table.files[entry.path] ?: continue
            if (managedKindOfPath(entry.path) != null) continue
            if (entry.path in table.replaced || !isPendingDelete(table, entry.path)) continue
            if (base.size != entry.size || base.mtimeMs != entry.mtimeMs || holdsAnotherFile(entry, base, currentHost)) table.replaced += entry.path
        }
    }

    /** Whether the file here is not the one [base] tells of, by what is in it. One that cannot be read counts as another: the upload looks again. */
    private suspend fun holdsAnotherFile(entry: SyncScanEntry, base: LocalBase, currentHost: SyncHost): Boolean = try {
        val here = if (currentHost.streams) localStreamHash(entry.path, currentHost)?.first else sha256Hex(currentHost.read(entry.path))
        when {
            here == null || base.sha256.isEmpty() || here == base.sha256 -> false
            entry.size > MAX_FANOTE_MERGE_BYTES -> true
            else -> currentHost.read(entry.path).let { bytes ->
                // Converted on two devices, packed by another writer or with other line endings the same note has other bytes than the common version.
                identitySyncBytes(entry.path, bytes)?.let { sha256Hex(it) } != base.contentSha256 ||
                    // A record of an older build knows no date: the same content is then the same note.
                    (base.created.isNotEmpty() && dateHere(entry.path, bytes) != base.created)
            }
        }
    } catch (error: kotlinx.coroutines.CancellationException) {
        throw error
    } catch (_: Exception) {
        true
    }

    /**
     * A `.fanote` conversion removes [legacy], now held by [archive] (call it before the file goes). Its server copy
     * is deleted only once the account uses `.fanote` and the archive is on the server; until then the missing file is
     * neither deleted on the server nor downloaded again (which would make the conversion run in a loop).
     */
    suspend fun markConverted(legacy: String, archive: String) {
        val normal = normalMark(legacy) ?: return
        val target = normalMark(archive) ?: return
        editState { table -> table.conversionDeletes[normal] = target }
        notifyLocalChange()
    }

    /** [legacy] was written back (the conversion was undone): it is a file to sync again, not one to delete. */
    suspend fun unmarkConverted(legacy: String) {
        val normal = normalMark(legacy) ?: return
        editState { table -> table.conversionDeletes.remove(normal) }
    }

    /**
     * Whether this vault ever synced with an account (signed in now, the session expired, or signed out with the
     * marker that remembers the account). Such a vault never converts to `.fanote` as a local one (blocker 8).
     */
    suspend fun vaultHadAccount(): Boolean = onEngine {
        if (session != null || engineState != null) return@onEngine true
        val current = host ?: return@onEngine false
        val raw = current.readState(vaultId ?: current.vaultId())
        stateAccountId(raw) != null || formerAccountOf(raw) != null
    }

    private fun normalMark(path: String): String? {
        val normal = path.trim().trim('/')
        if (normal.isEmpty() || normal.split('/').any { it.isEmpty() || it == "." || it == ".." }) return null
        return normal
    }

    /** Changes the sync state now, or the kept state of a session that expired (it applies at the next sign-in, B-16). */
    private suspend fun editState(change: (EngineState) -> Unit) = onEngine { editStateOnEngine(change) }

    private suspend fun editStateOnEngine(change: (EngineState) -> Unit) {
        val table = engineState
        if (table == null) {
            val current = host ?: return
            val id = vaultId ?: current.vaultId()
            val raw = current.readState(id)
            val account = stateAccountId(raw) ?: return
            val kept = parseState(raw, account)
            change(kept)
            current.writeState(id, encodeState(kept))
            return
        }
        change(table)
        persistState()
    }

    /**
     * A chunked upload was started and is not complete (it resumes from the server's offset at the next cycle). The
     * apps then ask WorkManager for a cycle soon after they go to the background, instead of waiting for the periodic job.
     */
    fun hasPendingUploads(): Boolean = engineState?.uploads?.isNotEmpty() == true

    private val uploadProgressCount = java.util.concurrent.atomic.AtomicLong()

    /** Grows with every step a chunked upload makes (created, chunk stored, completed); the jobs compare it around a cycle. */
    fun uploadProgress(): Long = uploadProgressCount.get()

    /**
     * Whether a background job should follow a cycle that began at [mark] (see [uploadProgress]): only while an upload
     * is unfinished and that cycle moved it on. An upload that cannot advance (offline, a server that refuses it) is
     * left to the periodic job instead of a chain of jobs that send nothing.
     */
    fun continueUploadsAfter(mark: Long): Boolean = hasPendingUploads() && uploadProgress() != mark

    // Background jobs of the Kanti+ app: is anything unsynced, and did a cycle work.
    private val localChangeSeq = java.util.concurrent.atomic.AtomicLong()
    @Volatile private var syncedChangeSeq = 0L
    @Volatile private var cycleStartSeq = 0L
    private val cyclesOk = java.util.concurrent.atomic.AtomicLong()

    /**
     * A local change was reported ([notifyLocalChange], [notifyFilesAdded]) that no cycle has carried through since, or a
     * chunked upload or a delete is still open. Cheap (no scan); the apps ask it before they start a background job when
     * they are left. Changes made before this process started are not known here (the periodic job covers those).
     */
    fun hasUnsyncedLocalChanges(): Boolean =
        localChangeSeq.get() != syncedChangeSeq || hasPendingUploads() || engineState?.pendingDeletes?.isNotEmpty() == true

    /** Counts the cycles that ended without an error; a job compares it around its cycle to see whether it worked. */
    fun completedCycles(): Long = cyclesOk.get()

    /** The account's `.fanote` state is asked for again at the next push (a conversion or revert just moved it on). */
    fun recheckFanoteState() {
        archiveState = null
    }

    /** The answer of the last `.fanote` state check made because archives waited, and when it was asked for. */
    private class ArchiveStateCheck(val allowed: Boolean, val at: Long)

    @Volatile
    private var archiveState: ArchiveStateCheck? = null

    /**
     * Archives (and deletes of the legacy files they replaced) go to the server only while the account uses `.fanote`
     * (`converting` or `converted`): a vault converted as a local one must not upload them to an account in `none`.
     * The cached account info (up to an hour old) is never trusted for this: another device may have reverted the
     * account meanwhile. While some wait, the state is asked for again; a yes is reused for at most
     * [ARCHIVE_ALLOWED_REUSE_MS], a no (only delays uploads) for [ARCHIVE_REFUSED_REUSE_MS]. A failed check allows
     * nothing.
     */
    private suspend fun archivesAllowed(waiting: Boolean, active: SyncSession): Boolean {
        if (!waiting) return false
        val now = options.now()
        archiveState?.let { last ->
            val reuse = if (last.allowed) ARCHIVE_ALLOWED_REUSE_MS else ARCHIVE_REFUSED_REUSE_MS
            if (now >= last.at && now - last.at < reuse) return last.allowed
        }
        archiveState = null
        try {
            val info = api.account(active)
            adoptServerFileLimit(info.maxFileBytes)
            publish(state.value.copy(info = info))
            val allowed = info.fanote?.usesFanote == true
            archiveState = ArchiveStateCheck(allowed, now)
            return allowed
        } catch (error: SyncApiError) {
            if (error.unauthorized || error.upgradeRequired) throw error
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
        }
        return false
    }

    /** The archive's base is a stored revision of exactly the file on disk now (same size and time, a hash). */
    private fun archiveUploadedAsIs(base: LocalBase?, local: SyncScanEntry?): Boolean {
        if (base == null || local == null) return false
        if (base.revision <= 0 || base.sha256.isEmpty()) return false
        return local.mtimeMs != 0L && base.size == local.size && base.mtimeMs == local.mtimeMs && !refusedAsTooLarge(local)
    }

    /** Runs one cycle. Overlapping calls collapse into a single follow-up cycle. */
    suspend fun syncNow(reason: String = "manual") = onEngine { syncNowOnEngine(reason) }

    /** [who] is the account's username or e-mail address (an `@` means e-mail), as on the desktop. */
    suspend fun login(who: String, password: String) = onEngine {
        requireHost()
        val normalized = who.trim().let { if (it.contains('@')) it.lowercase() else it }
        val kdf = preloginKdf(normalized)
        val derived = deriveFromPassword(password, kdf)
        val result = api.login(normalized, derived.authKey, deviceInfo().first, deviceInfo().second)
        val secret = unwrapVaultSecret(result.vaultKeyWrap, derived.wrappingKey)
        rememberKdf(listOf(normalized, result.username, result.email), kdf.iterations)
        // The name the account is shown and signed in with later (password change, account removal): its username
        // when it has one, as on the desktop, else the address.
        val label = result.username?.takeIf { it.isNotBlank() } ?: result.email?.takeIf { it.isNotBlank() } ?: normalized
        try {
            signInWith(Secrets(result.accountId, result.deviceId, result.token, result.expiresAt, label, toBase64(secret)))
        } finally {
            secret.fill(0)
        }
        log("info", "Signed in as $label.", "signed-in")
        if (shouldUpgradeKdf(kdf.iterations)) upgradeKdf(password, listOf(normalized, result.username, result.email))
    }

    private var upgradingKdf = false

    /**
     * An account still on an older iteration count gets today's one right after a sign-in with its password, through
     * the change-password flow with the SAME password: fresh salt, [KDF_ITERATIONS], the same vault key re-wrapped (no
     * note is re-encrypted). Any failure is silent apart from a short log line and changes nothing; the next
     * sign-in tries again. The password is only held for this call.
     */
    private suspend fun upgradeKdf(password: String, names: List<String?>) {
        if (upgradingKdf) return
        upgradingKdf = true
        try {
            if (rekeyPassword(password, password, names, onlyIfOlder = true)) log("info", "The account's password hashing was upgraded.")
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (error: Exception) {
            log("warn", "Could not upgrade the key derivation (${if (error is SyncApiError) "server ${error.status}" else "error"}); it is retried at the next sign-in.")
        } finally {
            upgradingKdf = false
        }
    }

    /**
     * Derives the keys for the current and the new password, re-wraps the vault key for the new one and sends both.
     * With [onlyIfOlder] it returns false, sending nothing, when the server already names today's count.
     */
    private suspend fun rekeyPassword(currentPassword: String, nextPassword: String, names: List<String?> = emptyList(), onlyIfOlder: Boolean = false): Boolean {
        val active = session ?: throw IllegalStateException("Nicht angemeldet.")
        val secretText = vaultSecretBase64 ?: throw IllegalStateException("Nicht angemeldet.")
        val currentKdf = preloginKdf(active.email)
        if (onlyIfOlder && !shouldUpgradeKdf(currentKdf.iterations)) return false
        val current = deriveFromPassword(currentPassword, currentKdf)
        val kdf = newKdf()
        val next = deriveFromPassword(nextPassword, kdf)
        val secret = fromBase64(secretText)
        try {
            val wrap = wrapVaultSecret(secret, next.wrappingKey)
            api.changePassword(active, current.authKey, next.authKey, kdf, wrap, keepSessions = onlyIfOlder)
        } finally {
            secret.fill(0)
        }
        // Accepted: this device now expects at least the new count for the account.
        rememberKdf(listOf(active.email) + names, kdf.iterations)
        return true
    }

    /**
     * The key derivation the server names for an account, checked before the password goes near it: a count below the
     * floor or below what this account has signed in with before is refused, never silently used (engine.ts preloginKdf).
     */
    private suspend fun preloginKdf(who: String): SyncKdf {
        val kdf = api.prelogin(who)
        val remembered = readKdfMemory().accounts[who.trim().lowercase()] ?: 0
        if (isKdfDowngrade(kdf, remembered)) {
            log("warn", "The server offered weaker key parameters than this account has used; sign-in was cancelled.", "weaker-keys")
            throw IllegalArgumentException(KDF_DOWNGRADE_MESSAGE)
        }
        if (!isValidKdf(kdf)) throw IllegalArgumentException("The server sent unsupported key parameters.")
        return kdf
    }

    private suspend fun readKdfMemory(): KdfMemory = KdfMemory.parse(try { host?.readMergeBase(KDF_MEMORY_SLOT) } catch (_: Exception) { null })

    /** After a sign-in worked: the count it used becomes this account's floor on this device. */
    private suspend fun rememberKdf(names: List<String?>, iterations: Int) {
        val current = host ?: return
        try {
            val memory = readKdfMemory()
            if (memory.remember(names, iterations)) current.writeMergeBase(KDF_MEMORY_SLOT, memory.encode())
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            // The sign-in is fine; the floor of the app still applies.
        }
    }

    suspend fun register(email: String, password: String) = onEngine {
        requireHost()
        passwordProblems(password)?.let { throw IllegalArgumentException(it) }
        val normalized = email.trim().lowercase()
        val kdf = newKdf()
        val derived = deriveFromPassword(password, kdf)
        val secret = newVaultSecret()
        try {
            val wrap = wrapVaultSecret(secret, derived.wrappingKey)
            val result = api.register(normalized, derived.authKey, kdf, wrap, deviceInfo().first, deviceInfo().second)
            signInWith(Secrets(result.accountId, result.deviceId, result.token, result.expiresAt, normalized, toBase64(secret)))
        } finally {
            secret.fill(0)
        }
        log("info", "Account created. The vault key was generated on this device.")
    }

    suspend fun changePassword(currentPassword: String, nextPassword: String) = onEngine {
        if (session == null || vaultSecretBase64 == null) throw IllegalStateException("Nicht angemeldet.")
        passwordProblems(nextPassword)?.let { throw IllegalArgumentException(it) }
        rekeyPassword(currentPassword, nextPassword)
        log("info", "Passwort geändert; alle anderen Geräte müssen sich neu anmelden.")
    }

    suspend fun deleteAccount(password: String) = onEngine {
        val active = session ?: throw IllegalStateException("Nicht angemeldet.")
        val kdf = preloginKdf(active.email)
        val authKey = deriveFromPassword(password, kdf).authKey
        leaving = true
        try {
            stopCycleAndWait()
            api.deleteAccount(active, authKey)
            forgetSession()
        } finally {
            leaving = false
            // A failed delete keeps the session: the cycle and timer that stopped meanwhile must run again.
            if (session != null) schedule(options.autoIntervalMs)
        }
        log("info", "Konto und alle Daten auf dem Server gelöscht.")
    }

    suspend fun logout() = onEngine {
        requireHost()
        // The running cycle ends after the file in flight; no new cycle (timer, queued follow-up) starts meanwhile.
        leaving = true
        try {
            stopCycleAndWait()
            val active = session
            if (active != null) {
                // The server ends the session; a server that does not answer does not keep this device signed in.
                val abort = scope.launch { delay(options.stopAbortMs); api.abortInFlight() }
                try {
                    api.logout(active)
                } catch (_: Exception) {
                    // A failed logout still signs out locally. Notes stay on the device.
                } finally {
                    abort.cancel()
                }
            }
            forgetSession()
        } finally {
            leaving = false
            if (session != null) schedule(options.autoIntervalMs)
        }
        log("info", "Signed out. Notes stay on this device.", "signed-out")
    }

    suspend fun refreshAccount() = onEngine {
        val active = session ?: return@onEngine null
        try {
            val info = api.account(active)
            adoptServerFileLimit(info.maxFileBytes)
            publish(state.value.copy(info = info))
            info
        } catch (error: SyncApiError) {
            if (error.unauthorized) handleUnauthorized()
            throw error
        }
    }

    /** Bearer session for account-scoped APIs such as the Schulnetz link. Null when signed out. */
    suspend fun currentSession(): SyncSession? = onEngine { session }

    suspend fun removeDevice(deviceId: String) = onEngine {
        val active = session ?: throw IllegalStateException("Not signed in.")
        api.removeDevice(active, deviceId)
        refreshAccountOnEngine()
    }

    fun clearConflicts() {
        scope.launch {
            engineState?.conflicts?.clear()
            persistState()
            publish(state.value.copy(conflicts = emptyList()))
        }
    }

    fun dismissConflict(copyPath: String) {
        scope.launch {
            val current = engineState ?: return@launch
            current.conflicts.removeAll { it.copyPath == copyPath }
            persistState()
            publish(state.value.copy(conflicts = current.conflicts.toList()))
        }
    }

    override fun close() {
        disposed = true
        timer?.cancel()
        debounce?.cancel()
        scope.coroutineContext[Job]?.cancel()
        dispatcher.close()
    }

    private suspend fun refreshAccountOnEngine() {
        val active = session ?: return
        val info = api.account(active)
        publish(state.value.copy(info = info))
    }

    /** Asks the running cycle to end after its file in flight, drops queued follow-ups and waits until it has ended. */
    private suspend fun stopCycleAndWait() {
        stopRequested = true
        queued = false
        // A large download in the background stops too; what arrived is kept and continued later.
        stopBackgroundDownloads(join = true)
        debounce?.cancel()
        debounce = null
        // The file in flight may finish; a request that hangs past [SyncEngineOptions.stopAbortMs] is given up and
        // the cycle ends as stopped. Repeated, so a request that started just after one abort cannot hold the stop.
        val lanes = synchronized(express) { express.filterNot { it.isCompleted } }
        val abort = if (cycleLock.isLocked || lanes.isNotEmpty()) {
            publish(state.value.copy(stopping = true))
            scope.launch {
                while (true) {
                    delay(options.stopAbortMs)
                    api.abortInFlight()
                }
            }
        } else {
            null
        }
        try {
            cycleLock.withLock { }
            lanes.forEach { it.join() }
        } finally {
            abort?.cancel()
        }
        publish(state.value.copy(stopping = false))
    }

    /** Called before each file, never in the middle of one. */
    private fun checkStop() {
        if (stopRequested) throw SyncStopException()
    }

    private suspend fun syncNowOnEngine(reason: String) {
        if (leaving) return
        if (memoryPaused || memoryCooling) {
            if (reason != "manual" && reason != "phone" && reason != "resume") return
            clearMemoryHold()
        }
        if (session == null || host == null) {
            publish(state.value.copy(status = SyncStatus.SIGNED_OUT, error = "Nicht angemeldet."))
            return
        }
        // Mark the request before waiting. A cycle that is already running
        // sees [queued] and continues; a request that arrives as the lock is
        // released still runs, instead of being acknowledged and dropped.
        queued = true
        if (isUserReason(reason)) userRequested = true
        publish(state.value.copy(status = SyncStatus.SYNCING, error = null))
        cycleLock.withLock {
            var why = reason
            while (queued && !disposed && !leaving) {
                queued = false
                val manual = userRequested || isUserReason(why)
                userRequested = false
                runCycle(why, manual)
                why = "queued"
            }
        }
    }

    private suspend fun runCycle(reason: String, manual: Boolean = isUserReason(reason)) {
        if (session == null || host == null || engineState == null || keys == null || leaving) return
        val held = engineState?.foreignVault
        if (held != null) {
            // Another account's notes: nothing is pulled into them and nothing of them is pushed (see adoptForeignVault).
            publish(state.value.copy(status = SyncStatus.IDLE, progress = null, pendingLocal = 0, error = null, foreignVault = held))
            return
        }
        stopRequested = false
        phase = "auth"
        cycleStartSeq = localChangeSeq.get()
        publish(state.value.copy(status = SyncStatus.SYNCING, error = null, progress = null))
        try {
            runCycleBody(reason, manual)
        } finally {
            lastCycleAt = options.now()
        }
    }

    private var accountCheckedAt = 0L

    /**
     * Files the server (or its proxy) refused with 413, by path, with the size and mtime that were refused. They are
     * not sent again until they change, and the user is told which ones stay on this device only.
     */
    private val refusedTooLarge = java.util.concurrent.ConcurrentHashMap<String, Pair<Long, Long>>()

    private fun refusedAsTooLarge(entry: SyncScanEntry): Boolean = refusedTooLarge[entry.path] == (entry.size to entry.mtimeMs)

    /**
     * Local files that share their server id with another local file (names that differ only in Unicode form, NFC/NFD,
     * as a macOS zip makes them) and are not tracked: twin -> the file that syncs. The twin is never uploaded, changed
     * or deleted, and nothing pulled is written onto it. Recomputed by every push.
     */
    @Volatile private var unicodeTwins: Map<String, String> = emptyMap()

    private fun findUnicodeTwins(paths: Collection<String>, table: EngineState): Map<String, String> {
        val groups = linkedMapOf<String, MutableList<String>>()
        for (path in paths) groups.getOrPut(java.text.Normalizer.normalize(path, java.text.Normalizer.Form.NFC)) { mutableListOf() }.add(path)
        val losers = linkedMapOf<String, String>()
        for (group in groups.values) {
            if (group.size < 2) continue
            group.sort()
            val winner = group.firstOrNull { table.files[it] != null } ?: group[0]
            for (path in group) if (path != winner && table.files[path] == null) losers[path] = winner
        }
        return losers
    }

    private fun unicodeTwinReason(winner: String) =
        "Ein Name, der sich nur in der Schreibweise von Umlauten/Akzenten von „$winner“ unterscheidet, wird schon synchronisiert. Benenne eine der Dateien um."

    /**
     * Files on this device that cannot be read as what they are and wait as they are: nothing is uploaded from them and nothing
     * written over them. Found anew by every push, so one that was mended or removed is out of it.
     */
    private val damagedHere = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** The notice shown under the sync status: files held back as too large, damaged ones and Unicode-form twins. Null when there are none. */
    private fun heldBackMessage(): String? {
        val parts = mutableListOf<String>()
        refusedTooLarge.keys.toList().takeIf { it.isNotEmpty() }?.let { parts += syncFilesTooLargeMessage(it) }
        damagedHere.sorted().takeIf { it.isNotEmpty() }?.let { paths ->
            parts += paths.take(3).joinToString(", ") { "„${it.substringAfterLast('/')}“" } + (if (paths.size > 3) " (+${paths.size - 3})" else "") + ": " + DAMAGED_NOTE_MESSAGE
        }
        for ((twin, winner) in unicodeTwins.entries.sortedBy { it.key }.take(3)) parts += "„${twin.substringAfterLast('/')}“: ${unicodeTwinReason(winner)}"
        if (unicodeTwins.size > 3) parts += "… und ${unicodeTwins.size - 3} weitere Dateien mit doppeltem Namen."
        return parts.joinToString(" ").ifEmpty { null }
    }

    /** The refusals kept in the sync state survive a restart (FANOTE-REVIEW-1): the file is not sent again. */
    private fun adoptTooLarge(table: EngineState) {
        refusedTooLarge.clear()
        refusedTooLarge.putAll(table.tooLarge)
    }

    /**
     * A state from a build that kept large files on the skip list: they move to [EngineState.largeWaiting] (the next pull
     * hands them to the background lane, or puts one back on the skip list if it is not a large download after all). A
     * skip list at its cap may have dropped entries the cursor had passed already: [rescanLostLarge] finds those, and
     * touches nothing else.
     */
    private fun adoptLargeWaiting(table: EngineState) {
        // A skip list at the old cap may have dropped entries the cursor had passed: one pull from the start finds them.
        // Notes tracked here are at their revision already and stay as they are.
        if (!table.skipsHeld && table.skipped.size >= OLD_SKIP_LIST_LIMIT) table.cursor = 0
        table.skipsHeld = true
        if (table.largeMigrated) return
        table.largeMigrated = true
        if (table.skipped.size >= OLD_SKIP_LIST_LIMIT) table.largeRescan = true
        for (entry in table.skipped) {
            if (!entry.deleted && entry.size > options.largeDownloadBytes && entry.id.isNotEmpty()) table.largeWaiting[entry.id] = entry
        }
        table.skipped.removeAll { it.id in table.largeWaiting }
    }

    /** The server's size rules (`GET /limits`), refreshed with the account; the documented fallbacks until then. */
    @Volatile
    private var limits = SyncLimits()

    /** Files whose single PUT a proxy refused (HTML 413): they go through the chunked upload from now on. */
    private val needsChunks = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** Sent and total ciphertext bytes of the chunked uploads running now, for the progress line. */
    private val chunkProgress = java.util.concurrent.ConcurrentHashMap<String, Pair<Long, Long>>()

    /** The server's file limit and `.fanote` state, at most hourly; a failure here never fails the cycle. */
    private suspend fun refreshLimits() {
        val active = session ?: return
        val now = options.now()
        if (now - accountCheckedAt < ACCOUNT_REFRESH_MS && accountCheckedAt != 0L) return
        accountCheckedAt = now
        try {
            val info = api.account(active)
            adoptServerFileLimit(info.maxFileBytes)
            publish(state.value.copy(info = info))
        } catch (error: SyncApiError) {
            if (error.unauthorized || error.upgradeRequired) throw error
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            // Keep the last known limit.
        }
        try {
            limits = api.limits()
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            // Keep the last known (or the documented) limits.
        }
    }

    private suspend fun runCycleBody(reason: String, manual: Boolean) {
        val began = options.now()
        try {
            refreshLimits()
            // A swap it cannot settle stays an unfinished write ([SyncHost.unfinishedWrite]): left alone, not deleted.
            try {
                host?.settleInterruptedWrites()
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (_: Exception) {
            }
            var conflicts = pull(manual)
            checkStop()
            val pushed = push()
            checkStop()
            if (pushed.conflicts > 0) conflicts += pull(manual)
            memoryStrikes = 0
            memoryCooling = false
            failureStreak = 0
            failingSince = 0L
            engineState?.lastSyncAt = isoNow(options.now())
            persistState()
            syncedChangeSeq = cycleStartSeq
            cyclesOk.incrementAndGet()
            publish(
                state.value.copy(
                    status = SyncStatus.IDLE, progress = null, pendingLocal = 0,
                    error = heldBackMessage(),
                    lastSyncAt = engineState?.lastSyncAt,
                ),
            )
            if (reason != "timer" || pushed.uploads > 0 || pushed.deletes > 0 || conflicts > 0) {
                log("info", "Sync finished (${pushed.uploads} uploaded, ${pushed.deletes} deleted${if (conflicts > 0) ", $conflicts conflict(s)" else ""}).")
            }
            val took = options.now() - began
            val moved = pushed.uploads > 0 || pushed.deletes > 0 || conflicts > 0
            // A round of the timer that found nothing and was quick is no news.
            if (moved || reason != "timer" || took >= SLOW_ROUND_MS) tell { SyncEvent("info", "round", ms = took, numbers = mapOf("uploads" to pushed.uploads, "deletes" to pushed.deletes, "conflicts" to conflicts)) }
            schedule(options.autoIntervalMs)
            // Large files follow in the background: the notes are in and the status says so already. Parts of files
            // that no longer wait (settled by this cycle, superseded) go first.
            runCatching { sweepDownloads() }
            startBackgroundDownloads()
        } catch (_: OutOfMemoryError) {
            memoryFailure()
        } catch (_: SyncStopException) {
            endStopped()
        } catch (error: kotlinx.coroutines.CancellationException) {
            // The cycle was stopped (app closed, engine disposed). That is neither a failure nor offline.
            publish(state.value.copy(status = SyncStatus.IDLE, progress = null, error = null))
            throw error
        } catch (error: Exception) {
            if (stopRequested && error is SyncApiError && error.aborted) {
                // A request given up because a stop was asked for (logout, vault switch) is part of that stop.
                endStopped()
                return
            }
            if (error is SyncDocumentLimitException || error is JsonLimitException) {
                // A single oversized file is skipped at the file boundary. What
                // reaches here is a process-wide failure. The first spikes retry;
                // a repeated failure still pauses below.
                diagnostic("sync memoryBudget rejected deepCopyDepth=0")
                memoryFailure()
                return
            }
            try {
                persistState()
            } catch (_: Exception) {
                // Keep the status that explains the original failure.
            }
            if (error is SyncApiError && error.unauthorized) {
                handleUnauthorized()
                return
            }
            handleCycleFailure(error, reason, manual)
        }
    }

    private suspend fun endStopped() {
        // What was done is saved; the next cycle goes on from the cursor and the bases.
        try {
            persistState()
        } catch (_: Exception) {
            // The state of the finished files is retried by the next cycle's scan.
        }
        publish(state.value.copy(status = if (session != null) SyncStatus.IDLE else state.value.status, progress = null, error = null, pendingLocal = 0))
        log("info", "Sync stopped.", "stopped")
        if (!leaving) schedule(options.autoIntervalMs)
    }

    /**
     * A transient failure of an automatic cycle retries quickly and stays out of the UI until
     * [TRANSIENT_VISIBLE_FAILURES] in a row or [TRANSIENT_VISIBLE_AFTER_MS] of failing. A manual
     * sync reports at once. Anything that is not transient keeps the old behaviour.
     */
    private fun handleCycleFailure(error: Exception, reason: String, manual: Boolean) {
        val api = error as? SyncApiError
        if (api?.upgradeRequired == true) {
            // The account converted to .fanote and this client is not allowed to sync it: say so plainly, keep the
            // local files, and only look again at the normal pace (FANOTE_FORMAT.md 11.2).
            failureStreak = 0
            failingSince = 0L
            diagnostic("sync cycle failed trigger=${safeLogToken(reason)} status=426 rejected=${api.reason?.let(::safeLogToken) ?: "none"}")
            publish(state.value.copy(status = SyncStatus.ERROR, error = SYNC_UPGRADE_REQUIRED_MESSAGE, progress = null))
            log("error", SYNC_UPGRADE_REQUIRED_MESSAGE, "upgrade-required", code = "426")
            schedule(AUTO_INTERVAL_MS)
            return
        }
        val offline = api?.offline == true
        val transient = api?.transient == true || isNetworkCause(error)
        val now = options.now()
        if (transient) {
            if (failureStreak == 0) failingSince = now
            failureStreak += 1
        } else {
            failureStreak = 0
            failingSince = 0L
        }
        val shown = !transient || manual || failureStreak >= TRANSIENT_VISIBLE_FAILURES || now - failingSince >= TRANSIENT_VISIBLE_AFTER_MS
        diagnostic(
            "sync cycle failed trigger=${safeLogToken(reason)} manual=${if (manual) 1 else 0} phase=${safeLogToken(phase)} " +
                "class=${safeLogToken(error.javaClass.simpleName)} status=${api?.status ?: -1} " +
                "rejected=${api?.reason?.let(::safeLogToken) ?: "none"} failures=$failureStreak transient=${if (transient) 1 else 0} shown=${if (shown) 1 else 0}",
        )
        val message = error.message ?: "Sync failed."
        tell { SyncEvent(if (transient) "warn" else "error", if (offline) "offline" else "failed", code = api?.let { "http-${it.status}" } ?: safeLogToken(error.javaClass.simpleName), numbers = mapOf("failures" to failureStreak)) }
        if (shown || offline) {
            publish(state.value.copy(status = if (offline) SyncStatus.OFFLINE else SyncStatus.ERROR, error = message, progress = null))
            log(if (offline) "warn" else "error", message)
        } else {
            publish(state.value.copy(status = SyncStatus.IDLE, error = null, progress = null))
        }
        schedule(
            if (transient) {
                val backoff = options.retryBackoffMs.getOrNull(failureStreak - 1)
                    ?: if (offline) OFFLINE_RETRY_MS else AUTO_INTERVAL_MS
                maxOf(backoff, api?.retryAfterMs ?: 0L)
            } else {
                AUTO_INTERVAL_MS
            },
        )
    }

    private fun isUserReason(reason: String) = reason == "manual" || reason == "phone"

    private fun isNetworkCause(error: Throwable): Boolean {
        var cause: Throwable? = error
        var depth = 0
        while (cause != null && depth < 6) {
            if (cause is LocalVaultIoFailure) return false
            if (cause is java.io.IOException) return true
            cause = cause.cause
            depth += 1
        }
        return false
    }

    private fun clearMemoryHold() {
        memoryPaused = false
        memoryCooling = false
        memoryStrikes = 0
        if (emergencyReserve == null) emergencyReserve = ByteArray(256 * 1024)
    }

    private fun memoryFailure() {
        emergencyReserve = null
        memoryStrikes += 1
        queued = false
        cancelTimer()
        debounce?.cancel()
        // Do not serialize state here. A transient spike retries on its own;
        // opening the app again and a manual sync both clear the hold.
        val pause = memoryStrikes >= 3 || !options.automatic()
        tell { SyncEvent("error", if (pause) "paused-memory" else "memory", numbers = mapOf("strikes" to memoryStrikes)) }
        if (!pause) {
            memoryCooling = true
            memoryPaused = false
            publish(state.value.copy(status = SyncStatus.IDLE, progress = null, error = null))
            timer = scope.launch {
                delay(OFFLINE_RETRY_MS)
                if (disposed || !memoryCooling) return@launch
                // Drop the cooling flag before the retry so this attempt keeps
                // the strike count. Success resets it. Manual and phone retry clear it.
                memoryCooling = false
                if (emergencyReserve == null) emergencyReserve = ByteArray(256 * 1024)
                syncNowOnEngine("resume")
            }
            return
        }
        memoryCooling = false
        memoryPaused = true
        publish(state.value.copy(status = SyncStatus.PAUSED, progress = null,
            error = "Sync paused because memory is low. Local and remote copies were kept. Retry manually."))
    }

    private suspend fun pull(manual: Boolean = false): Int = try { pullListed(manual) } finally { comingPaths.clear() }

    private suspend fun pullListed(manual: Boolean): Int {
        phase = "pull"
        val active = session ?: return 0
        val currentHost = host ?: return 0
        val table = engineState ?: return 0
        val syncKeys = keys ?: return 0
        followExcludedFolders(table)
        settleLeaving(table, currentHost)
        markGone(table, takeGone())
        if (table.pendingDeletes.isNotEmpty()) {
            noteReplaced(table, currentHost.scan().filter { acceptsPath(it.path) }, currentHost)
            persistState()
        }
        val pending = mutableListOf<SyncRemoteEntry>()
        var since = table.cursor
        var pages = 0
        var more = false
        while (pages < 2000) {
            checkStop()
            val page = api.changes(active, since)
            pending += page.entries
            since = page.nextSince
            pages += 1
            more = page.more
            if (!more) break
        }
        if (more) log("warn", "Sync pull stopped after $pages pages; more changes remain.", "more-pages", numbers = mapOf("pages" to pages))
        val listed = pending.size
        val seen = pending.map { it.id }.toMutableSet()
        // A manual sync tries every file that failed now, also the large ones waiting in the background.
        if (manual) retries.clear()
        val now = options.now()
        for (entry in table.skipped + table.largeWaiting.values) {
            // A file that failed waits before it is tried again ([SKIP_RETRY_BACKOFF_MS]); a manual sync tries it now.
            if (!manual && !retryDue(entry.id, now)) continue
            // A large file already waiting in this process's background lane needs no new look.
            if (backgroundQueue[entry.id]?.revision == entry.revision && table.largeWaiting[entry.id] == entry) continue
            if (seen.add(entry.id)) pending += entry
        }
        val idIndex = table.files.map { (path, base) -> base.id to path }.toMap(linkedMapOf())
        arriving.begin(pending + (table.skipped + table.largeWaiting.values).filter { it.id !in seen }, idIndex)
        if (pending.isEmpty()) {
            val dropped = mutableListOf<String>()
            arriving.dropSentAgain { dropped += it; markGone(table, listOf(it)) }
            if (dropped.isNotEmpty() || arriving.copies.isNotEmpty()) {
                persistState()
                options.onApplied(arriving.copies.toList(), dropped)
            }
            if (table.largeRescan) {
                rescanLostLarge(table, syncKeys, currentHost, active)
                persistState()
            }
            return 0
        }
        // Deletes of handwriting come last: whose it is, and whether its PDF goes too, is known once all else is here.
        val fresh = pending.take(listed).toSet()
        val (inkDeletes, others) = pending.partition { it.deleted && idIndex[it.id]?.endsWith(".famd", ignoreCase = true) == true }
        val order = others + inkDeletes
        for (entry in others) {
            if (entry.deleted || idIndex[entry.id]?.let { table.files[it] }?.let { it.revision >= entry.revision } == true) continue
            val path = runCatching { decryptMeta(syncKeys, entry.id, entry.meta ?: continue).path }.getOrNull() ?: continue
            if (COMING_NAMES.any { path.endsWith(it, ignoreCase = true) } && acceptsPath(path)) comingPaths[entry.id] = path
        }
        publish(state.value.copy(progress = SyncProgress("pull", 0, pending.size)))
        var conflicts = 0
        val written = mutableListOf<String>()
        val removed = mutableListOf<String>()
        var holdCursor = Long.MAX_VALUE
        var stopped = false
        for ((index, entry) in order.withIndex()) {
            if (index == others.size) arriving.last()
            if (stopRequested) {
                // The entries not reached yet keep the cursor back, so the next pull lists them again.
                for (rest in order.drop(index)) if (rest in fresh) holdCursor = minOf(holdCursor, rest.revision - 1)
                stopped = true
                break
            }
            val result = applyRemote(entry, idIndex, syncKeys, currentHost, active, table)
            if (result.result == "skipped" && !entry.deleted) result.path?.let { waitingPaths[entry.id] = it }
            // A file that is open in an editor was put off: it is not here yet.
            if (result.result != "deferred") comingPaths.remove(entry.id)
            if (result.result == "conflict") conflicts += 1
            if ((result.result == "written" || result.result == "conflict") && result.path != null) written += result.path
            if (result.result == "removed" && result.path != null) removed += result.path
            if (result.result == "deferred") holdCursor = minOf(holdCursor, entry.revision - 1)
            else if (result.result == "skipped") {
                if (!rememberSkip(table, entry)) holdCursor = minOf(holdCursor, entry.revision - 1)
                retryLater(entry.id)
            }
            // Asked again with every pull, without the wait of a file that failed.
            else if (result.result == "waits") {
                if (!rememberSkip(table, entry)) holdCursor = minOf(holdCursor, entry.revision - 1)
            }
            // Kept on the large-file list (so the cursor may pass it) until the background download has put it in place.
            // A full list holds the cursor instead, so the server lists it again.
            else if (result.result == "large") {
                if (!rememberLarge(table, entry)) holdCursor = minOf(holdCursor, entry.revision - 1)
            }
            else forgetSkip(table, entry.id)
            publish(state.value.copy(progress = SyncProgress("pull", index + 1, pending.size)))
        }
        if (table.inkRecords.isNotEmpty()) written += writeInkRecords(table, currentHost)
        if (!stopped) {
            if (inkDeletes.isEmpty()) arriving.last()
            arriving.dropSentAgain { removed += it; markGone(table, listOf(it)) }
        }
        written += arriving.copies
        table.cursor = maxOf(table.cursor, minOf(since, holdCursor))
        persistState()
        if (written.isNotEmpty() || removed.isNotEmpty()) options.onApplied(written, removed)
        if (stopped) throw SyncStopException()
        if (table.largeRescan) {
            rescanLostLarge(table, syncKeys, currentHost, active)
            persistState()
        }
        return conflicts
    }

    /**
     * Large files an older build lost from its full skip list ([adoptLargeWaiting]): one listing from the start, after
     * the regular pull. Only an entry that is large, not deleted, takes the background download, and is neither tracked
     * here at its revision nor waiting already is looked at; it joins the background lane. No other entry is applied,
     * nothing is downloaded or written here, and the cursor does not move. Done once a whole listing was read and every
     * such entry was taken; until then the next cycle tries again.
     */
    private suspend fun rescanLostLarge(table: EngineState, syncKeys: SyncKeys, currentHost: SyncHost, active: SyncSession) {
        // Only the newest listed revision of each id counts; a later delete or a small version ends a candidate.
        val found = LinkedHashMap<String, SyncRemoteEntry>()
        val newest = HashMap<String, Long>()
        var since = 0L
        var pages = 0
        var more = true
        while (more && pages < 2000) {
            checkStop()
            val page = api.changes(active, since)
            for (entry in page.entries) {
                if ((newest[entry.id] ?: Long.MIN_VALUE) >= entry.revision) continue
                newest[entry.id] = entry.revision
                if (!entry.deleted && entry.size > options.largeDownloadBytes) found[entry.id] = entry else found.remove(entry.id)
            }
            since = page.nextSince
            pages += 1
            more = page.more
        }
        if (more) return
        val idIndex = table.files.map { (path, base) -> base.id to path }.toMap(linkedMapOf())
        var complete = true
        var taken = 0
        for (entry in found.values) {
            checkStop()
            val tracked = idIndex[entry.id]?.let { table.files[it] }
            if (tracked != null && tracked.id == entry.id && tracked.revision >= entry.revision) continue
            if ((table.largeWaiting[entry.id]?.revision ?: Long.MIN_VALUE) >= entry.revision) continue
            if (table.skipped.any { it.id == entry.id && it.revision >= entry.revision }) continue
            val meta = entry.meta ?: continue
            val path = try { decryptMeta(syncKeys, entry.id, meta).path } catch (_: Exception) { continue }
            // Anything the in-memory path would apply is left alone: this only ever queues a background download.
            if (!takesBackgroundDownload(path, entry.size, currentHost, entry.id, entry.revision)) continue
            when (applyRemote(entry, idIndex, syncKeys, currentHost, active, table).result) {
                "large" -> if (rememberLarge(table, entry)) taken += 1 else complete = false
                "deferred" -> complete = false
                "skipped" -> {
                    if (!rememberSkip(table, entry)) complete = false
                    retryLater(entry.id)
                }
                else -> Unit
            }
        }
        if (complete) table.largeRescan = false
        diagnostic("sync large rescan listed=${found.size} taken=$taken complete=${if (complete) 1 else 0}")
    }

    private data class ApplyResult(val result: String, val path: String?)

    /**
     * A folder kept on this device ("Nur auf diesem Gerät") leaves the tracked table, so no server event (a delete,
     * a rename, an edit elsewhere) can act on its files through an old base. The files stay as they are. Once the
     * folder syncs again each one is uploaded without a base: the server answers with its copy, an equal file adopts
     * it, a different one keeps both (conflict copy), a tombstone is recreated. Nothing is lost on either side.
     * Desktop: `followExcludedFolders` in engine.ts.
     */
    private fun followExcludedFolders(table: EngineState) {
        val prefixes = options.excludedPrefixes().toList()
        // A folder that syncs again gets the server's notes it missed meanwhile (also ones deleted here while it was
        // kept local): one pull from the start. Notes tracked elsewhere are at their revision already and stay as they are.
        if (table.excluded.orEmpty().any { !pathIsSyncExcluded(it, prefixes) }) table.cursor = 0
        table.excluded = prefixes.ifEmpty { null }
        if (prefixes.isEmpty()) return
        table.files.keys.removeAll { pathIsSyncExcluded(it, prefixes) }
    }

    private suspend fun applyRemote(
        entry: SyncRemoteEntry,
        idIndex: MutableMap<String, String>,
        syncKeys: SyncKeys,
        currentHost: SyncHost,
        active: SyncSession,
        table: EngineState,
        rejected: Boolean = false,
    ): ApplyResult = try {
        val ink = idIndex[entry.id]?.takeIf { entry.deleted && it.endsWith(".famd", ignoreCase = true) }
        if (ink == null) applyRemoteDocument(entry, idIndex, syncKeys, currentHost, active, table, rejected)
        else try {
            applyRemoteDocument(entry, idIndex, syncKeys, currentHost, active, table, rejected).let { if (it.result == "deferred") ApplyResult("waits", it.path) else it }
        } catch (error: Exception) {
            // One file that cannot be read or taken away now holds back only itself.
            if (error !is LocalReadFailed && error !is LocalVaultIoFailure && error !is java.io.IOException) throw error
            arriving.putOff(ink)
            ApplyResult("waits", ink)
        }
    } catch (_: LocalReadFailed) {
        // The file is there but could not be read. Writing over it could lose a newer
        // local edit, so the entry waits and holds the cursor.
        diagnostic("sync applyRemote deferred reason=read deepCopyDepth=0")
        ApplyResult("deferred", null)
    } catch (error: RemoteEntryUnusable) {
        // One bad entry must not stop the pull or the push. The caller puts it on the skip
        // list, which is the only reason the cursor may pass it; every later pull retries it.
        diagnostic("sync applyRemote skipped reason=${error.why} deepCopyDepth=0")
        if (table.skipped.none { it.id == entry.id && it.revision == entry.revision }) {
            val subject = error.path?.let { "“$it”" } ?: "A note"
            log("warn", "$subject could not be taken from the server (${error.label}). It is tried again later.", "not-downloaded", error.path, error.why)
        }
        ApplyResult("skipped", error.path)
    } catch (_: OutOfMemoryError) {
        // Unwind document/crypto allocations before the cycle publishes its fixed failure state.
        emergencyReserve = null
        diagnostic("sync applyRemote rejected reason=oom deepCopyDepth=0")
        throw memoryBudgetFailure
    } catch (error: SyncDocumentLimitException) {
        // Headroom can return. Skipping here would advance the cursor past a
        // note that was never stored, so the entry waits and holds the cursor.
        // The rest of the pull continues: one large note must not stop every other file.
        if (error.transient) {
            diagnostic("sync applyRemote deferred reason=budget deepCopyDepth=0")
            ApplyResult("deferred", null)
        } else {
            diagnostic("sync applyRemote skipped reason=budget deepCopyDepth=0")
            ApplyResult("skipped", null)
        }
    } catch (error: JsonLimitException) {
        diagnostic("sync applyRemote skipped depth=${error.depth} nodes=${error.nodes} deepCopyDepth=0")
        ApplyResult("skipped", null)
    }

    /**
     * [rejected] is the server's current entry from a 409. It is applied even when its
     * revision is not above the tracked base, because the server just said the base is wrong.
     */
    private suspend fun applyRemoteDocument(
        entry: SyncRemoteEntry,
        idIndex: MutableMap<String, String>,
        syncKeys: SyncKeys,
        currentHost: SyncHost,
        active: SyncSession,
        table: EngineState,
        rejected: Boolean = false,
    ): ApplyResult {
        val knownPath = idIndex[entry.id]
        if (entry.deleted) {
            if (knownPath == null) return ApplyResult("noop", null)
            val base = table.files[knownPath] ?: return ApplyResult("noop", knownPath)
            if (!rejected && entry.revision <= base.revision) return ApplyResult("noop", knownPath)
            if (!acceptsPath(knownPath)) {
                // Kept on this device only (an excluded folder, a setting that is off): a delete from elsewhere never
                // removes it. The base goes, so the file stays here untracked and is uploaded again once it syncs again.
                table.files.remove(knownPath)
                idIndex.remove(entry.id)
                return ApplyResult("noop", knownPath)
            }
            // Handwriting that stays here whatever the delete says need not wait until its page is closed: what is drawn on it
            // meanwhile could not be sent so long, and would be on this device alone. Nothing below writes a file that stays.
            val ink = knownPath.endsWith(".famd", ignoreCase = true)
            val busy = pathBusy(knownPath)
            if (busy && (!ink || currentHost.unfinishedWrite(knownPath))) return ApplyResult("deferred", knownPath)
            val local = localSnapshot(knownPath, currentHost)
            if (local == null) {
                if (busy) return ApplyResult("deferred", knownPath)
                table.files.remove(knownPath)
                idIndex.remove(entry.id)
                return ApplyResult("noop", knownPath)
            }
            // The delete means the note both devices had. One the user wrote in its place since stays, also while it is still the
            // same template: known from the mark of the rename or trash here, or from its later date.
            if (isPendingDelete(table, knownPath) && managedKindOfPath(knownPath) == null) table.replaced += knownPath
            // Also our own deletion whose answer was lost, when the note was taken out of the trash or renamed back since; the lists too.
            if (ink) {
                val here = inkHere(knownPath, local, table)
                val verdict = arriving.decide(entry, knownPath, here)
                if (verdict == ArrivingInk.Verdict.SEND_AGAIN) {
                    // On top of the tombstone, as an edit that came after a delete.
                    table.files[knownPath] = base.copy(revision = entry.revision, sha256 = "", contentSha256 = "")
                    table.ink.held[knownPath] = SentAgain(here.content)
                    log("info", "“$knownPath” can be the handwriting of a PDF that stays. Another device deleted it with the note of the same name; it stays here and is sent again.", "ink-kept", knownPath)
                    return ApplyResult("noop", knownPath)
                }
                if (verdict == ArrivingInk.Verdict.WAIT || busy && (verdict == ArrivingInk.Verdict.ASIDE || !here.changed)) return ApplyResult("deferred", knownPath)
                if (verdict == ArrivingInk.Verdict.ASIDE || !here.changed) {
                    if (verdict == ArrivingInk.Verdict.ASIDE) arriving.setAside(knownPath, here)
                    if (!arriving.takeAway(knownPath, here)) return ApplyResult("deferred", knownPath)
                    table.files.remove(knownPath)
                    table.ink.held.remove(knownPath)
                    idIndex.remove(entry.id)
                    dropNoteBase(entry.id, currentHost)
                    return ApplyResult("removed", knownPath)
                }
            }
            val another = knownPath in table.replaced || isPendingDelete(table, knownPath) || isAnotherArchive(knownPath, table, local, syncKeys, currentHost)
            // Unchanged here, apart from what never counts as an edit (a new timestamp, a re-rendered preview): the delete applies.
            if (!another && local.kind != NoteSyncKind.UNREADABLE && (local.sha256 == base.sha256 || local.rawSha256 == base.sha256 ||
                    (base.contentSha256.isNotEmpty() && local.identity == base.contentSha256))
            ) {
                // A save or a pack since the look above is an edit: it is looked at again.
                if (!currentHost.removeIfUnchanged(knownPath, sha256Hex(local.bytes))) return ApplyResult("deferred", knownPath)
                table.files.remove(knownPath)
                idIndex.remove(entry.id)
                dropNoteBase(entry.id, currentHost)
                return ApplyResult("removed", knownPath)
            }
            // Edited here after another device deleted it: keep ours and re-upload over the tombstone.
            // The stored identity goes too, or the push would take the file for unchanged and it would stay on this device only.
            table.files[knownPath] = base.copy(revision = entry.revision, sha256 = "", contentSha256 = "")
            log("info", "“$knownPath” was deleted elsewhere but changed here. The local copy stays.", "deleted-elsewhere-kept", knownPath)
            return ApplyResult("noop", knownPath)
        }
        if (entry.meta.isNullOrEmpty() || entry.sha256.isNullOrEmpty()) return ApplyResult("skipped", null)
        val meta = try {
            decryptMeta(syncKeys, entry.id, entry.meta)
        } catch (_: Exception) {
            throw RemoteEntryUnusable("decrypt", null)
        }
        val path = meta.path
        if (!acceptsPath(path)) return ApplyResult("skipped", null)
        // A name over 255 bytes cannot be stored here. Only this file waits; the rest of the sync runs.
        if (!fitsNameLimit(path)) throw RemoteEntryUnusable("name", path)
        // A folder picked through the system file picker renames `a:b.md` to `a_b.md`; that copy would come back as a
        // new note and multiply every cycle. The note waits on the server, listed in the log, until renamed elsewhere.
        if (!currentHost.holdsName(path)) throw RemoteEntryUnusable("characters", path)
        diagnostic("sync applyRemote declaredBytes=${meta.size} deepCopyDepth=0")
        requireSyncDocumentBudget(path, meta.size)
        val base = table.files[path]
        if (!rejected && base != null && base.id == entry.id && entry.revision <= base.revision) return ApplyResult("noop", path)
        if (pathBusy(path)) return ApplyResult("deferred", path)
        // A local file that shares its server id with another local file (Unicode-form twin) is never written to.
        if (path in unicodeTwins) return ApplyResult("deferred", path)
        sentFrom(table, entry)?.takeIf { it.plainSha256 == meta.sha256 }?.let { sent ->
            // This device's own upload, whose answer was lost. The file here has been changed, renamed or trashed since (an unchanged one
            // is settled below): that is a change of the version sent. No mtime, so the next push compares the file with it.
            val here = localSnapshot(path, currentHost)
            if (here == null || (here.sha256 != meta.sha256 && here.rawSha256 != meta.sha256)) {
                if (here != null) fetchSentBase(path, entry, sent, table, syncKeys, active, currentHost)
                table.files[path] = LocalBase(entry.id, entry.revision, sent.plainSha256, sent.size, 0L, sent.identity, sent.blank, sent.created)
                if (here != null) listSettled(table, path, sent.goneSeen)
                table.uploads.remove(path)
                openSent.found(entry.id, sent.baseRevision)
                idIndex[entry.id] = path
                return ApplyResult("noop", path)
            }
        }
        table.uploads[path]?.takeIf { it.fileId == entry.id && it.plainSha256 == meta.sha256 }?.let { pending ->
            // This device's own chunked upload, whose `complete` answer was lost: the server's revision is this file.
            // It is adopted without reading the (large) file; the next push compares the file with it.
            table.files[path] = LocalBase(entry.id, entry.revision, pending.plainSha256, 0L, 0L, "", pending.blank)
            table.uploads.remove(path)
            idIndex[entry.id] = path
            return ApplyResult("noop", path)
        }
        // A large file is neither read here nor downloaded inside the cycle: it follows in the background. Not after a
        // 409: the local copy changed then, and that clash is settled here (merge or keep both).
        if (!rejected && takesBackgroundDownload(path, entry.size, currentHost, entry.id, entry.revision)) {
            queueBackgroundDownload(BackgroundDownload(entry.id, entry.revision, entry.size, path, meta.sha256, entry.sha256, restore = false))
            return ApplyResult("large", path)
        }
        val goneSeen = goneCounts[path]
        val local = localSnapshot(path, currentHost)
        // Match the server hash only. A stored identity means the local file still
        // matches the previous revision, which is when a newer remote edit must be applied.
        if (local != null && local.kind != NoteSyncKind.UNREADABLE && (local.sha256 == meta.sha256 || local.rawSha256 == meta.sha256)) {
            val stat = currentHost.scan().firstOrNull { it.path == path }
            table.files[path] = LocalBase(
                entry.id,
                entry.revision,
                local.sha256.ifEmpty { meta.sha256 },
                local.bytes.size.toLong(),
                stat?.mtimeMs ?: 0L,
                local.identity,
                local.kind == NoteSyncKind.BLANK,
                dateHere(path, local.bytes),
            )
            if (local.sha256 == meta.sha256) keepMetaBase(table, path, entry.revision, meta.sha256, local.bytes)
            keepNoteBase(path, entry.id, entry.revision, meta.sha256, local.bytes, syncKeys, currentHost)
            // Sent already, before the app ended: this is the common version from here on.
            listSettled(table, path, goneSeen)
            idIndex[entry.id] = path
            return ApplyResult("noop", path)
        }
        var changedLocal = local?.takeIf { snapshot ->
            base == null || snapshot.kind == NoteSyncKind.UNREADABLE || (
                // The bytes of the base itself are never a local change, whatever an older identity hash says.
                snapshot.sha256 != base.sha256 && snapshot.rawSha256 != base.sha256 &&
                    (base.contentSha256.isEmpty() || snapshot.identity != base.contentSha256 || newArchiveAt(path, table) ||
                        isAnotherArchive(path, table, snapshot, syncKeys, currentHost))
            )
        }
        // A new file at a path the user freed, and not readable: neither uploaded nor written over. It may stay so for ever, so the
        // entry goes on the skip list: the cursor passes it, and nothing is downloaded for it until the file is mended or gone.
        if (local != null && local.kind == NoteSyncKind.UNREADABLE && path in table.replaced) throw RemoteEntryUnusable("local", path)
        var result = "written"
        phase = "download"
        val response = try {
            api.download(active, entry.id, entry.size)
        } catch (error: SyncDocumentLimitException) {
            // The download does not fit this device's memory now. Named in the log and retried on every sync.
            throw RemoteEntryUnusable("size", path)
        } catch (error: SyncApiError) {
            // Sign-in, network, rate-limit, and server errors concern the whole cycle. Anything
            // else (a blob the server no longer has) concerns this file only.
            if (error.unauthorized || error.transient || error.upgradeRequired) throw error
            throw RemoteEntryUnusable("download", path)
        }
        when (val download = response) {
            is DownloadResult.Deleted -> return ApplyResult("noop", path)
            is DownloadResult.Blob -> {
                if (sha256Hex(download.bytes) != download.sha256) throw RemoteEntryUnusable("damaged", path)
                val plain = try {
                    decryptBytes(syncKeys, entry.id, download.bytes)
                } catch (_: Exception) {
                    throw RemoteEntryUnusable("decrypt", path)
                }
                if (sha256Hex(plain) != meta.sha256) throw RemoteEntryUnusable("checksum", path)
                val plainIdentity = remoteIdentity(path, plain, "download")
                val localIdentity = local?.identity.orEmpty()
                if (local != null && local.kind != NoteSyncKind.UNREADABLE && plainIdentity.isNotEmpty() && plainIdentity == localIdentity) {
                    val stat = currentHost.scan().firstOrNull { it.path == path }
                    table.files[path] = LocalBase(entry.id, download.revision, meta.sha256, local.bytes.size.toLong(), stat?.mtimeMs ?: 0L, plainIdentity, local.kind == NoteSyncKind.BLANK, dateHere(path, local.bytes))
                    keepMetaBase(table, path, download.revision, meta.sha256, plain)
                    keepNoteBase(path, entry.id, download.revision, meta.sha256, plain, syncKeys, currentHost)
                    idIndex[entry.id] = path
                    listSettled(table, path, goneSeen)
                    return ApplyResult("noop", path)
                }
                val remoteKind = noteSyncKind(path, plain)
                if (remoteKind == NoteSyncKind.UNREADABLE) throw RemoteEntryUnusable("unreadable", path)
                // The download took a while: an editor may have started on this file meanwhile (writing mode).
                // Nothing below writes before this point.
                if (pathBusy(path)) return ApplyResult("deferred", path)
                val body = if (local != null && isFamdSyncPath(path)) withLocalPageStats(plain, local.bytes, path) else plain
                // Finish all fallible document transforms before replacing the last good file.
                val storedIdentity = if (body === plain) plainIdentity else remoteIdentity(path, body, "stored")
                val storedKind = if (body === plain) remoteKind else noteSyncKind(path, body)
                val metaPolicy = metaSyncPolicy(path)
                if (metaPolicy != null && local != null && changedLocal != null && local.kind == NoteSyncKind.PRESENT && remoteKind == NoteSyncKind.PRESENT) {
                    settleMetaClash(path, metaPolicy, entry, meta, download.revision, plain, plainIdentity, local.bytes, base, idIndex, table, currentHost)?.let { return it }
                }
                val managedKind = managedKindOfPath(path)
                if (managedKind != null && local != null && changedLocal != null && local.kind != NoteSyncKind.UNREADABLE) {
                    val stored = loadNoteBase(path, base, syncKeys, currentHost)
                    // Written anew after the user trashed or renamed the old one: what it lacks was never deleted from it.
                    val mergedList = if (listWrittenAnew(table, managedKind, path, base, stored, local.bytes)) {
                        takeListInto(managedKind, path, local.bytes, plain, options.now())
                    } else mergeList(managedKind, path, base, stored, local.bytes, plain)
                    if (mergedList === plain) {
                        // Everything this device had is in the server's version already.
                        changedLocal = null
                    } else if (mergedList != null) {
                        // Entry-by-entry merge instead of a conflict copy. The base is the remote revision, so the next push uploads the merge.
                        // A save made while the remote copy downloaded is newer than the snapshot this merge was built from.
                        if (pathBusy(path) || changedSince(path, local.bytes, currentHost)) return ApplyResult("deferred", path)
                        replaceHere(path, mergedList, options.now(), local.bytes, currentHost) ?: return ApplyResult("deferred", path)
                        log("info", if (managedKind == ManagedKind.HOMEWORK) "“$path” was merged task by task." else "“$path” was merged event by event.", "merged", path)
                        // Size and mtime of the remote copy, so the push scan sees the merged file as changed.
                        table.files[path] = LocalBase(entry.id, download.revision, meta.sha256, plain.size.toLong(), 0L, plainIdentity, false)
                        keepNoteBase(path, entry.id, download.revision, meta.sha256, plain, syncKeys, currentHost)
                        listSettled(table, path, goneSeen)
                        idIndex[entry.id] = path
                        return ApplyResult("written", path)
                    }
                }
                // Another note came in place of the one both devices had, here or there: its date is none of that one's (.fanote only).
                val dates = if (local != null && changedLocal != null && managedKind == null) datesOf(path, table, local, syncKeys, currentHost) else emptyList()
                val remoteIsNew = isAnotherNote(fanoteCreated(plain), dates)
                val localIsNew = !remoteIsNew && local != null && isAnotherNote(fanoteCreated(local.bytes), dates)
                if (local != null && changedLocal != null && (path in table.replaced || localIsNew) &&
                    metaPolicy == null && managedKind == null && storyRoleOf(path) == null
                ) {
                    // Two different notes: the old one, changed elsewhere since, and the one the user wrote in its place. They are
                    // never merged. The new one keeps the name, the other stays beside it.
                    if (pathBusy(path) || changedSince(path, local.bytes, currentHost)) return ApplyResult("deferred", path)
                    var kept = "noop"
                    if (remoteKind == NoteSyncKind.PRESENT) {
                        val at = java.time.Instant.ofEpochMilli(options.now())
                        val copyPath = freeConflictCopyPath(path, at, currentHost)
                        currentHost.write(copyPath, plain, meta.mtimeMs.takeIf { it > 0 } ?: at.toEpochMilli())
                        val conflict = SyncConflict(path, copyPath, isoNow(at.toEpochMilli()))
                        table.conflicts.add(conflict)
                        if (table.conflicts.size > 50) table.conflicts.removeAt(0)
                        log("warn", "Conflict in “$path”. The new note on this device stays; the earlier one, changed on another device, is now “$copyPath”.", "conflict", path)
                        options.onConflict(conflict)
                        publish(state.value.copy(conflicts = table.conflicts.toList()))
                        kept = "conflict"
                    }
                    // The remote revision with the remote size and no mtime, so the push uploads the new note over it.
                    table.files[path] = LocalBase(entry.id, download.revision, meta.sha256, plain.size.toLong(), 0L, plainIdentity, remoteKind == NoteSyncKind.BLANK)
                    keepNoteBase(path, entry.id, download.revision, meta.sha256, plain, syncKeys, currentHost)
                    idIndex[entry.id] = path
                    return ApplyResult(kept, path)
                }
                var storyAdopt = false
                if (storyRoleOf(path) != null && local != null && changedLocal != null && local.kind == NoteSyncKind.PRESENT) {
                    // Story files merge instead of becoming whole-file conflict copies (StorySync.kt).
                    val localMtime = currentHost.scan().firstOrNull { it.path == path }?.mtimeMs ?: 0L
                    val outcome = mergeStoryFile(path, local.bytes, plain, localMtime, meta.mtimeMs)
                    // The base becomes the remote revision with the remote size and no mtime, so the push uploads what stays here.
                    val remoteBase = LocalBase(entry.id, download.revision, meta.sha256, plain.size.toLong(), 0L, plainIdentity, false)
                    when {
                        outcome is StoryMergeOutcome.Merged && outcome.sameAsRemote -> {
                            if (changedSince(path, local.bytes, currentHost)) return ApplyResult("deferred", path)
                            storyAdopt = true
                        }
                        outcome is StoryMergeOutcome.Merged -> {
                            if (!outcome.sameAsLocal) {
                                if (pathBusy(path) || changedSince(path, local.bytes, currentHost)) return ApplyResult("deferred", path)
                                currentHost.writeIfUnchanged(path, outcome.bytes, options.now(), sha256Hex(local.bytes)) ?: return ApplyResult("deferred", path)
                            }
                            table.files[path] = remoteBase
                            idIndex[entry.id] = path
                            log("info", if (outcome.conflicts > 0) "“$path” was merged paragraph by paragraph; ${outcome.conflicts} paragraph(s) changed on both devices are kept twice." else "“$path” was merged paragraph by paragraph.", "merged", path, numbers = mapOf("doubled" to outcome.conflicts))
                            return ApplyResult("written", path)
                        }
                        outcome is StoryMergeOutcome.KeepLocal || (outcome is StoryMergeOutcome.Pick && outcome.keepLocal) -> {
                            // The local version keeps the path; the remote one is kept beside it.
                            var kept = "written"
                            if (remoteKind == NoteSyncKind.PRESENT) {
                                val at = java.time.Instant.ofEpochMilli(options.now())
                                val copyPath = freeConflictCopyPath(path, at, currentHost)
                                currentHost.write(copyPath, plain, meta.mtimeMs.takeIf { it > 0 } ?: at.toEpochMilli())
                                val conflict = SyncConflict(path, copyPath, isoNow(at.toEpochMilli()))
                                table.conflicts.add(conflict)
                                if (table.conflicts.size > 50) table.conflicts.removeAt(0)
                                log("warn", "Conflict in “$path”. The newer copy on this device stays; the other one is now “$copyPath”.", "conflict", path)
                                options.onConflict(conflict)
                                publish(state.value.copy(conflicts = table.conflicts.toList()))
                                kept = "conflict"
                            }
                            table.files[path] = remoteBase
                            idIndex[entry.id] = path
                            return ApplyResult(kept, path)
                        }
                    }
                }
                // Handwriting that another device deleted, and that delete still waits here.
                val deleteWaits = path.endsWith(".famd", ignoreCase = true) && table.skipped.any { it.id == entry.id && it.deleted }
                // Both devices changed a note: merged against the version they last shared when that is provably lossless
                // (the desktop's rules, AutoMerge.kt / FanoteMerge.kt); anything else keeps both copies below.
                if (local != null && changedLocal != null && !storyAdopt && local.kind == NoteSyncKind.PRESENT && remoteKind == NoteSyncKind.PRESENT &&
                    metaPolicy == null && noteMergeable(path)
                ) {
                    var merged: ByteArray? = null
                    var remoteHoldsLocal = false
                    if (base != null && base.contentSha256.isNotEmpty() && plainIdentity == base.contentSha256 && !remoteIsNew) {
                        // The server's version differs from the one this device synced only in what is no edit (a preview,
                        // page statistics): the local edit stays on top of it and is uploaded next.
                        if (pathBusy(path) || changedSince(path, local.bytes, currentHost)) return ApplyResult("deferred", path)
                        // Without a preview of its own the archive takes that one: it is most of a short note's bytes, and an
                        // archive of a tenth of the size looks like a wiped note to the size guards here and on the server.
                        val previewed = if (!ch.fasrv.fanotes.vault.isFanotePath(path) || local.bytes.size > MAX_FANOTE_MERGE_BYTES || plain.size > MAX_FANOTE_MERGE_BYTES) null
                        else withPreviewOf(local.bytes, plain, ch.fasrv.fanotes.fanote.openFanote(local.bytes).manifest.generator)
                        if (previewed != null) currentHost.writeIfUnchanged(path, previewed, options.now(), sha256Hex(local.bytes)) ?: return ApplyResult("deferred", path)
                        table.files[path] = LocalBase(entry.id, download.revision, meta.sha256, plain.size.toLong(), 0L, plainIdentity, false, dateHere(path, local.bytes))
                        keepNoteBase(path, entry.id, download.revision, meta.sha256, plain, syncKeys, currentHost)
                        idIndex[entry.id] = path
                        return ApplyResult(if (previewed != null) "written" else "noop", path)
                    }
                    if (ch.fasrv.fanotes.vault.isFanotePath(path)) {
                        val baseRecord = loadNoteBase(path, base, syncKeys, currentHost)?.let { parseFanoteBase(it, base!!.sha256) }
                        val generator = try { ch.fasrv.fanotes.fanote.openFanote(local.bytes).manifest.generator } catch (_: Exception) { null }
                        // The task list and the calendar were refused above: no line merge decides over them, whatever they hold.
                        val outcome = if (managedKind == null && baseRecord != null && generator != null) mergeFanote(baseRecord, local.bytes, plain, generator, ch.fasrv.fanotes.vault.isoMillis(options.now()), dates = dates) else null
                        when (outcome) {
                            is FanoteMergeOutcome.Merged -> merged = outcome.bytes
                            FanoteMergeOutcome.Remote -> remoteHoldsLocal = true
                            // The same note packed by another writer (other key order or line endings in its text
                            // entries), also without a common version: the server's archive is taken, no copy.
                            null -> if (sameFanoteContent(local.bytes, plain)) remoteHoldsLocal = true
                        }
                    } else {
                        val localCanonical = canonicalSyncBytes(path, local.bytes)
                        if (sameTextIgnoringLineEndings(strictText(localCanonical) ?: "\u0000local", strictText(plain) ?: "\u0000remote")) {
                            // The same note with other line endings (a Windows editor) or a byte-order mark: not a conflict.
                            remoteHoldsLocal = true
                        } else if (sameNoteContent(localCanonical, plain)) {
                            // The same note as another writer stores it (the desktop orders the payload's keys
                            // differently), also without a common version: the server's version is taken, no copy.
                            remoteHoldsLocal = true
                        } else if (deleteWaits) {
                            // It was deleted there and drawn anew. Put together with the version before, what was here before the
                            // delete would go without a trace: unless the new one has all of it, this one becomes a conflict copy.
                            if (ch.fasrv.fanotes.vault.famdHolds(plain, local.bytes)) remoteHoldsLocal = true
                        } else {
                            var result = (if (managedKind == null) loadNoteBase(path, base, syncKeys, currentHost) else null)?.let { mergeNoteStrict(it, localCanonical, plain) }
                            if (result == null && base == null && path.endsWith(".famd", ignoreCase = true)) {
                                result = mergeFirstDrawing(path, localCanonical, plain, table, syncKeys, currentHost)
                                if (result != null && inkRecordOf(result) != null) table.inkRecords += path
                            }
                            if (result != null && result.contentEquals(plain)) remoteHoldsLocal = true
                            else if (result != null) merged = withLocalPageStats(result, local.bytes, path)
                        }
                    }
                    var mergedBytes = merged
                    if (mergedBytes != null) {
                        if (pathBusy(path) || changedSince(path, local.bytes, currentHost)) return ApplyResult("deferred", path)
                        // Loose files do not tell a new note of the old name from the old note, and an archive with another date may
                        // be one: this device's version is kept whole.
                        val doubtful = !ch.fasrv.fanotes.vault.isFanotePath(path) ||
                            listOf(local.bytes, plain).any { side -> fanoteCreated(side).let { made -> dates.all { differentDates(made, it) } } }
                        if (doubtful && !currentHost.keepBeforeMerge(path, local.bytes, mergedBytes)) mergedBytes = null
                    }
                    if (mergedBytes != null) {
                        currentHost.writeIfUnchanged(path, mergedBytes, options.now(), sha256Hex(local.bytes)) ?: return ApplyResult("deferred", path)
                        // The base is the remote revision with the remote size and no mtime, so the push uploads the merge.
                        table.files[path] = LocalBase(entry.id, download.revision, meta.sha256, plain.size.toLong(), 0L, plainIdentity, false, dateHere(path, mergedBytes))
                        keepNoteBase(path, entry.id, download.revision, meta.sha256, plain, syncKeys, currentHost)
                        idIndex[entry.id] = path
                        log("info", "“$path” was changed on both devices; the changes were merged.", "merged", path)
                        return ApplyResult("written", path)
                    }
                    // Everything this device had is in the server's version already.
                    if (remoteHoldsLocal) changedLocal = null
                }
                // Drawn elsewhere on the emptied PDF while the handwriting deleted there still waits here: that one is kept beside it.
                if (deleteWaits && local != null && changedLocal == null && !ch.fasrv.fanotes.vault.famdHolds(plain, local.bytes)) try {
                    arriving.setAside(path, inkHere(path, local, table))
                } catch (error: Exception) {
                    // No room for the copy: the one that waits stays as it is, only this file is tried again.
                    if (error !is LocalVaultIoFailure && error !is java.io.IOException) throw error
                    arriving.putOff(path)
                    return ApplyResult("deferred", path)
                }
                // A blank version over this device's unchanged note is the other device's deliberate clear (the server
                // takes a blank upload only with the clear flag). It applies without a conflict copy; the old version
                // goes to this device's trash first, so it stays recoverable. A note edited here as well keeps its copy.
                if (local != null && !storyAdopt && changedLocal == null && remoteKind == NoteSyncKind.BLANK && local.kind == NoteSyncKind.PRESENT) {
                    if (pathBusy(path) || changedSince(path, local.bytes, currentHost)) return ApplyResult("deferred", path)
                    if (blockGoesAt(path, local.bytes, body) && !currentHost.keepBeforeMerge(path, local.bytes, body, lasting = true)) {
                        tellNotKept(path)
                        return ApplyResult("deferred", path)
                    }
                    if (!currentHost.trashIfUnchanged(path, sha256Hex(local.bytes))) return ApplyResult("deferred", path)
                }
                val expectedSha = if (local != null && changedLocal == null && remoteKind == NoteSyncKind.BLANK && local.kind == NoteSyncKind.PRESENT) null else local?.let { sha256Hex(it.bytes) }
                var conflictToRecord: SyncConflict? = null
                var copyWritten: String? = null
                if (local != null && !storyAdopt && changedLocal != null && !isOnlyZeros(local.bytes)) {
                    val at = java.time.Instant.ofEpochMilli(options.now())
                    val copyPath = freeConflictCopyPath(path, at, currentHost)
                    try {
                        currentHost.write(copyPath, local.bytes, at.toEpochMilli())
                    } catch (error: Exception) {
                        if (!deleteWaits || error !is LocalVaultIoFailure && error !is java.io.IOException) throw error
                        arriving.putOff(path)
                        return ApplyResult("deferred", path)
                    }
                    copyWritten = copyPath
                    conflictToRecord = SyncConflict(path, copyPath, isoNow(at.toEpochMilli()))
                    result = "conflict"
                }
                // The write names the bytes this decision was made on: a save since the snapshot is not replaced.
                val mtimeMs = meta.mtimeMs.takeIf { it > 0 } ?: options.now()
                // Everything of this device's file is in the conflict copy or in the trash then.
                val stat = if (local == null || expectedSha == null || copyWritten != null) currentHost.writeIfUnchanged(path, body, mtimeMs, expectedSha)
                else replaceHere(path, body, mtimeMs, local.bytes, currentHost)
                if (stat == null) {
                    copyWritten?.let { runCatching { currentHost.remove(it) } }
                    return ApplyResult("deferred", path)
                }
                conflictToRecord?.let { conflict ->
                    table.conflicts.add(conflict)
                    if (table.conflicts.size > 50) table.conflicts.removeAt(0)
                    log("warn", "Conflict in “$path”. The local copy is now “${conflict.copyPath}”.", "conflict", path)
                    options.onConflict(conflict)
                    publish(state.value.copy(conflicts = table.conflicts.toList()))
                }
                rememberStoryBase(path, download.revision, plain)
                keepMetaBase(table, path, download.revision, meta.sha256, plain)
                keepNoteBase(path, entry.id, download.revision, meta.sha256, plain, syncKeys, currentHost)
                table.files[path] = LocalBase(entry.id, download.revision, meta.sha256, stat.size, stat.mtimeMs, storedIdentity, storedKind == NoteSyncKind.BLANK, dateHere(path, body))
                listSettled(table, path, goneSeen)
                idIndex[entry.id] = path
                return ApplyResult(result, path)
            }
        }
    }

    private fun blockGoesAt(path: String, here: ByteArray, next: ByteArray): Boolean =
        (path.endsWith(".md", ignoreCase = true) || path.endsWith(".markdown", ignoreCase = true)) && ch.fasrv.fanotes.vault.blockGoes(here, next)

    /** The files whose version could not be kept: said once. */
    private val notKept = HashSet<String>()

    private fun tellNotKept(path: String) {
        if (notKept.add(path)) log("warn", "“$path” holds handwriting that the version on the server lacks, and it could not be kept in the version history. Nothing was replaced; it is tried again later.", "not-downloaded", path, "history")
    }

    /**
     * Writes [next] in place of [here], the bytes it was decided on, and null when the file is another one by now. What an old `.md`
     * holds in itself (its block) and [next] lacks goes into the history of the note first. Where that fails nothing is written,
     * also null: the entry waits and holds the cursor.
     */
    private suspend fun replaceHere(path: String, next: ByteArray, mtimeMs: Long, here: ByteArray, currentHost: SyncHost): SyncScanEntry? {
        if (!blockGoesAt(path, here, next)) return currentHost.writeIfUnchanged(path, next, mtimeMs, sha256Hex(here))
        return try {
            currentHost.writeKeeping(path, next, mtimeMs, here).also { if (it != null) notKept.remove(path) }
        } catch (_: ch.fasrv.fanotes.vault.VersionNotKeptException) {
            tellNotKept(path)
            null
        }
    }

    private fun diagnostic(message: String) {
        try {
            options.onDiagnostic(message)
        } catch (_: OutOfMemoryError) {
            emergencyReserve = null
        } catch (_: Exception) {
            // Diagnostics must not affect stored data or sync state.
        }
    }

    private fun remoteIdentity(path: String, bytes: ByteArray, phase: String): String {
        diagnostic("sync applyRemote phase=$phase bytes=${bytes.size} deepCopyDepth=0")
        return identitySyncBytes(path, bytes) { shape ->
            diagnostic("sync applyRemote phase=$phase bytes=${bytes.size} depth=${shape.depth} nodes=${shape.nodes} deepCopyDepth=0")
        }?.let { sha256Hex(it) }.orEmpty()
    }

    private suspend fun push(): PushResult {
        phase = "push"
        val currentHost = host ?: return PushResult(0, 0, 0)
        val table = engineState ?: return PushResult(0, 0, 0)
        val syncKeys = keys ?: return PushResult(0, 0, 0)
        val active = session ?: return PushResult(0, 0, 0)
        publish(state.value.copy(progress = SyncProgress("scan", 0, 0)))
        var entries = currentHost.scan().filter { acceptsPath(it.path) }
        val leftovers = mergeLeftoverMetaCopies(entries.map { it.path }.toSet(), table, currentHost)
        if (leftovers.first.isNotEmpty() || leftovers.second.isNotEmpty()) {
            entries = currentHost.scan().filter { acceptsPath(it.path) }
            options.onApplied(leftovers.first, leftovers.second)
        }
        // The server id hashes the NFC form of the path: two local names that differ only in Unicode form share one id.
        // The tracked file (else the first in sort order) syncs; the other stays here, is listed and is never touched.
        val twins = findUnicodeTwins(entries.map { it.path }, table)
        for ((twin, winner) in twins) {
            if (unicodeTwins[twin] != winner) log("warn", "“$twin”: ${unicodeTwinReason(winner)}", "name-twin", twin)
        }
        unicodeTwins = twins
        entries = entries.filter { it.path !in twins }
        addMissingDates(entries, table, currentHost)
        val present = entries.map { it.path }.toSet()
        // Deletes the user asked for before this scan. One marked while the push runs waits for the next cycle.
        markGone(table, takeGone())
        val consideredDeletes = table.pendingDeletes.associateWith { goneCounts[it] }
        noteReplaced(table, entries, currentHost)
        if (consideredDeletes.isNotEmpty()) persistState()
        // A refusal is forgotten once its file changed or is gone; the new version is tried again.
        val byPath = entries.associateBy { it.path }
        refusedTooLarge.keys.removeAll { path -> byPath[path]?.let(::refusedAsTooLarge) != true }
        // Without the chunked upload an archive larger than one request is refused up front: a proxy (Cloudflare)
        // would refuse it anyway, and its legacy delete must wait for it (desktop re-review).
        if (!limits.chunked) {
            val tooLargeForOneRequest = entries.filter { entry ->
                ch.fasrv.fanotes.vault.isFanotePath(entry.path) && !refusedAsTooLarge(entry) &&
                    entry.size + SYNC_ENCRYPTION_OVERHEAD_BYTES > limits.maxSingleRequestBytes
            }
            for (entry in tooLargeForOneRequest) refusedTooLarge[entry.path] = entry.size to entry.mtimeMs
            if (tooLargeForOneRequest.isNotEmpty()) {
                diagnostic("sync upload refused reason=single-request count=${tooLargeForOneRequest.size}")
                log("error", syncFilesTooLargeMessage(tooLargeForOneRequest.map { it.path }), "too-large", numbers = mapOf("files" to tooLargeForOneRequest.size))
            }
        }
        // A file whose server version waits for its background download is not sent meanwhile: the download first
        // compares it (the same bytes are adopted without any transfer; a changed copy is settled by the pull).
        val awaitingDownload = backgroundQueue.values.mapTo(HashSet()) { it.path }
        val candidates = entries.filter { entry ->
            if (entry.size > syncMaxFileBytes || pathBusy(entry.path) || refusedAsTooLarge(entry)) return@filter false
            if (entry.path in awaitingDownload) return@filter false
            val base = table.files[entry.path]
            base == null || base.size != entry.size || base.mtimeMs != entry.mtimeMs || entry.mtimeMs == 0L || base.sha256.isEmpty() || entry.path in table.replaced
        }
        val missing = table.files.keys.filter { acceptsPath(it) && it !in present && !pathBusy(it) }
        // A conversion mark of a file the server no longer has (deleted elsewhere) has nothing left to do.
        table.conversionDeletes.keys.removeAll { it !in table.files && it !in present }
        val converted = missing.filter { !isPendingDelete(table, it) && it in table.conversionDeletes }
        val allowArchives = archivesAllowed(converted.isNotEmpty() || candidates.any { ch.fasrv.fanotes.vault.isFanotePath(it.path) }, active)
        val held = candidates.filter { !allowArchives && ch.fasrv.fanotes.vault.isFanotePath(it.path) }
        if (held.isNotEmpty() || (converted.isNotEmpty() && !allowArchives)) {
            diagnostic("sync fanote held archives=${held.size} legacyDeletes=${converted.size}")
        }
        heldArchives = held.mapTo(HashSet()) { it.path }
        uploadProblems.keys.retainAll(present)
        damagedHere.clear()
        // New small files first, the newest in front: what was just added does not wait behind a big upload.
        val changed = (candidates - held.toSet()).sortedWith(
            compareBy<SyncScanEntry> { if (it.size > SMALL_UPLOAD_BYTES) 2 else if (table.files[it.path] != null) 1 else 0 }
                .thenBy { if (it.size <= SMALL_UPLOAD_BYTES && table.files[it.path] == null) -it.mtimeMs else 0L },
        )
        abandonSettledUploads(table, byPath, changed.map { it.path }.toSet(), active)
        val deleted = missing.filter { isPendingDelete(table, it) }
        val vanished = missing.filter { !isPendingDelete(table, it) && it !in table.conversionDeletes }
        // Still undecided ([settleLeaving]): with everything else there it waits for the next cycle. In a folder that lacks more it is
        // brought back like the rest.
        val (announced, others) = vanished.partition { under(table.leaving, it) }
        val back = if (others.isEmpty() && present.isNotEmpty()) others else others + announced
        for (path in back) {
            checkStop()
            restoreVanished(path, table, syncKeys, active, currentHost)
        }
        // Files do come back, so the folder had been emptied: once the others are there, what was announced must not count as taken away.
        if (announced.isNotEmpty() && (back.any { currentHost.stat(it) != null } || backgroundQueue.values.any { it.path in back })) {
            table.leaving.removeAll { mark -> mark !in goingNow && announced.any { it == mark || it.startsWith("$mark/") } }
        }
        publish(state.value.copy(pendingLocal = changed.size + deleted.size, progress = SyncProgress("push", 0, changed.size + deleted.size)))
        var uploads = 0
        var deletes = 0
        var conflicts = 0
        var done = 0
        val total = changed.size + deleted.size
        var savedAt = options.now()
        // Uploads run in parallel (bounded count and byte budget) like desktop; the progress is live.
        val send: suspend (SyncScanEntry) -> Unit = send@{ entry ->
            // Once a stop is requested the files still waiting are left alone; the ones in flight finish normally.
            if (stopRequested) return@send
            expressPaths[entry.path]?.let { express ->
                // On its way already (notifyFilesAdded): this cycle is done only when the file is.
                express.await()
                if (stopRequested) return@send
                val sent = table.files[entry.path]
                if (sent != null && sent.size == entry.size && sent.mtimeMs == entry.mtimeMs && entry.path !in table.replaced) {
                    uploads += 1
                    done += 1
                    return@send
                }
            }
            uploadProblems.remove(entry.path)
            uploadingNow[entry.path] = 0L to entry.size + SYNC_ENCRYPTION_OVERHEAD_BYTES
            fileStatusMoved()
            try {
                val result = uploadPath(entry, table, syncKeys, active, currentHost)
                when (result) {
                    "uploaded" -> uploads += 1
                    "conflict" -> conflicts += 1
                }
                // Settled another way (unchanged after all, restored, a conflict): an upload begun earlier is of no use.
                if (result != "skipped") abandonUpload(entry.path, table, active)
                if (result == "uploaded" && options.now() - savedAt >= PUSH_SAVE_EVERY_MS) {
                    savedAt = options.now()
                    persistState()
                }
            } catch (error: SyncDocumentLimitException) {
                // Transient: the file keeps its base, so the next scan uploads it. The other uploads go on.
                diagnostic("sync upload ${if (error.transient) "deferred" else "skipped"} reason=budget deepCopyDepth=0")
            } catch (error: JsonLimitException) {
                diagnostic("sync upload skipped depth=${error.depth} nodes=${error.nodes} deepCopyDepth=0")
                uploadProblem(entry, FileSyncProblem.UNREADABLE, DAMAGED_NOTE_MESSAGE)
            } catch (error: SyncApiError) {
                // The server refused this one file. It must not keep every file after it from uploading, cycle after cycle:
                // it is named with its reason and the rest goes on (`failures` in engine.ts).
                if (cycleWide(error)) throw error
                diagnostic("sync upload refused status=${error.status} rejected=${error.reason?.let(::safeLogToken) ?: "none"}")
                uploadProblem(entry, FileSyncProblem.REFUSED, error.message ?: "Der Server hat die Datei abgelehnt.")
                log("error", "“${entry.path}” was not uploaded: ${error.message}", "refused", entry.path, "http-${error.status}")
            } finally {
                uploadingNow.remove(entry.path)
                fileStatusMoved()
                done += 1
                publish(state.value.copy(pendingLocal = (total - done).coerceAtLeast(0), progress = SyncProgress("push", done, total)))
            }
        }
        // The two lists last: one that got its name back from another note needs that note on the server first ([judgeMovedAside]).
        val (lists, notes) = changed.partition { managedKindOfPath(it.path) != null }
        runLimited(notes, PUSH_CONCURRENCY, PUSH_BYTE_BUDGET, { it.size }) { send(it) }
        for (entry in lists) send(entry)
        checkStop()
        for (path in deleted) {
            checkStop()
            try {
                when (deletePath(path, table, active)) {
                    "deleted" -> deletes += 1
                    "conflict" -> conflicts += 1
                }
            } catch (error: SyncApiError) {
                if (cycleWide(error)) throw error
                log("error", "“$path” could not be deleted on the server: ${error.message}", "not-deleted", path, "http-${error.status}")
            } finally {
                done += 1
                publish(state.value.copy(progress = SyncProgress("push", done, total)))
            }
        }
        // Notes held on this device (shown in the status): archives not sent and legacy deletes waiting for them.
        val heldNotes = held.map { it.path }.toMutableSet()
        if (!allowArchives) converted.mapNotNullTo(heldNotes) { table.conversionDeletes[it] }
        if (allowArchives) {
            for (path in converted) {
                checkStop()
                // The legacy copy goes from the server only once the archive holding it is there in its current
                // version (a device that is behind then gets the archive, never just the delete). An archive upload
                // that failed (413, 507, a refusal, offline) or an archive changed since its upload holds the delete.
                val archive = table.conversionDeletes[path] ?: continue
                if (!archiveUploadedAsIs(table.files[archive], byPath[archive])) {
                    heldNotes += archive
                    continue
                }
                when (deletePath(path, table, active)) {
                    "deleted" -> deletes += 1
                    "conflict" -> conflicts += 1
                }
                table.conversionDeletes.remove(path)
            }
        }
        publish(state.value.copy(heldNotes = heldNotes.size))
        settlePendingDeletes(table, consideredDeletes, currentHost)
        persistState()
        return PushResult(uploads, deletes, conflicts)
    }

    /** Remembers the bytes of a `.fanotes/` data file at [revision] as the base of its next merge (bounded, see [MetaBase]). */
    private fun keepMetaBase(table: EngineState, path: String, revision: Long, sha256: String, bytes: ByteArray) {
        val policy = metaSyncPolicy(path)
        if (policy != MetaSyncPolicy.MERGE && policy != MetaSyncPolicy.THREE_WAY) return
        table.metaBases.remove(path)
        if (bytes.size > MAX_META_BASE_BYTES || sha256.isEmpty()) return
        val text = try {
            Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString()
        } catch (_: java.nio.charset.CharacterCodingException) {
            return
        }
        if (table.metaBases.values.sumOf { it.text.length } + text.length > MAX_META_BASES_TOTAL) return
        table.metaBases[path] = MetaBase(revision, sha256, text)
    }

    /** The base of [path] when it is exactly the version [base] names, else null. */
    private fun metaBaseFor(table: EngineState, path: String, base: LocalBase?): ByteArray? {
        val stored = table.metaBases[path] ?: return null
        if (base == null || stored.revision != base.revision || stored.sha256 != base.sha256) return null
        val bytes = stored.text.toByteArray(Charsets.UTF_8)
        return bytes.takeIf { sha256Hex(it) == stored.sha256 }
    }

    /** Notes whose clash is merged against a remembered base: `.fanote`, `.famd`, `.md` (not data files or stories). */
    private fun noteMergeable(path: String): Boolean =
        (ch.fasrv.fanotes.vault.isFanotePath(path) || isFamdSyncPath(path)) && !isMetaJsonPath(path) && storyRoleOf(path) == null

    private fun noteBaseSlot(id: String): String = sha256Hex("fanotes-sync-merge-base\n${vaultId.orEmpty()}\n$id".toByteArray(Charsets.UTF_8))

    /**
     * Remembers revision [revision] of a note (the bytes the server holds, SHA-256 [sha256]) as the base of its next
     * three-way merge: the canonical bytes of a text note, the manifest facts and text entries of a `.fanote`. Best
     * effort: without a base the next clash keeps both copies.
     */
    private suspend fun keepNoteBase(path: String, id: String, revision: Long, sha256: String, bytes: ByteArray, syncKeys: SyncKeys, currentHost: SyncHost) {
        if (!noteMergeable(path) || sha256.isEmpty()) return
        val key = "$revision:$sha256"
        if (keptNoteBases[id] == key) return
        try {
            val stored: ByteArray? = if (ch.fasrv.fanotes.vault.isFanotePath(path)) {
                if (bytes.size > MAX_FANOTE_MERGE_BYTES || sha256Hex(bytes) != sha256) null else buildFanoteBase(bytes, sha256)
            } else {
                if (bytes.size > MAX_NOTE_BASE_BYTES) null else canonicalSyncBytes(path, bytes).takeIf { sha256Hex(it) == sha256 }
            }
            val slot = noteBaseSlot(id)
            if (stored == null) {
                keptNoteBases.remove(id)
                currentHost.writeMergeBase(slot, null)
                return
            }
            val record = jsonObject(
                "v" to JsonValue.Num("1", 1.0),
                "id" to jsonString(id),
                "revision" to JsonValue.Num(revision.toString(), revision.toDouble()),
                "sha256" to jsonString(sha256),
                "blob" to jsonString(java.util.Base64.getEncoder().encodeToString(encryptBytes(syncKeys, id, stored))),
            )
            currentHost.writeMergeBase(slot, record.stringify())
            keptNoteBases[id] = key
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            keptNoteBases.remove(id)
        } catch (_: OutOfMemoryError) {
            keptNoteBases.remove(id)
        }
    }

    /** The base of [path] when it is exactly the version [base] names, else null. */
    private suspend fun loadNoteBase(path: String, base: LocalBase?, syncKeys: SyncKeys, currentHost: SyncHost): ByteArray? {
        if (base == null || base.sha256.isEmpty() || !noteMergeable(path)) return null
        return try {
            val raw = currentHost.readMergeBase(noteBaseSlot(base.id)) ?: return null
            val record = parseJson(raw) as? JsonValue.Obj ?: return null
            if (record.double("v") != 1.0 || record.string("id") != base.id || record.double("revision")?.toLong() != base.revision || record.string("sha256") != base.sha256) return null
            val bytes = decryptBytes(syncKeys, base.id, java.util.Base64.getDecoder().decode(record.string("blob") ?: return null))
            // A text note's base is the version itself; a `.fanote` base names the archive it came from (checked on parse).
            if (!ch.fasrv.fanotes.vault.isFanotePath(path) && sha256Hex(bytes) != base.sha256) null else bytes
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            null
        }
    }

    /** Whether the archive here is surely another note than the one both sides had: its date is none of that note's. The lists are exempt. */
    private suspend fun isAnotherArchive(path: String, table: EngineState, local: Snapshot, syncKeys: SyncKeys, currentHost: SyncHost): Boolean =
        isAnotherNote(fanoteCreated(local.bytes), datesOf(path, table, local, syncKeys, currentHost))

    /**
     * The dates of the note both sides had at [path]: the common version's, and that of the file here, which is another one when
     * the note was converted on both devices. None for loose files and the lists, and where the common version is not known. A record of
     * an older build has only the first: the file here, unchanged since the last sync, is then the same note whatever its date
     * says, and its date is added. An open mark of the user's rename or trash goes before that.
     */
    private suspend fun datesOf(path: String, table: EngineState, local: Snapshot, syncKeys: SyncKeys, currentHost: SyncHost): List<String> {
        val base = table.files[path] ?: return emptyList()
        if (!ch.fasrv.fanotes.vault.isFanotePath(path) || isListArchivePath(path)) return emptyList()
        val common = loadNoteBase(path, base, syncKeys, currentHost)?.let { parseFanoteBase(it, base.sha256) }?.created ?: return emptyList()
        if (base.created.isEmpty() && path !in table.replaced && !isPendingDelete(table, path)) {
            val same = local.rawSha256 == base.sha256 || (base.contentSha256.isNotEmpty() && local.identity == base.contentSha256 && base.mtimeMs != 0L &&
                currentHost.scan().firstOrNull { it.path == path }?.let { it.size == base.size && it.mtimeMs == base.mtimeMs } == true)
            if (same) table.files[path] = base.copy(created = dateHere(path, local.bytes))
        }
        return listOfNotNull(common, table.files[path]?.created?.takeIf { it.length > 1 })
    }

    /** What [LocalBase.created] keeps of the file here. */
    private fun dateHere(path: String, bytes: ByteArray): String =
        if (!ch.fasrv.fanotes.vault.isFanotePath(path) || isListArchivePath(path)) "" else fanoteCreated(bytes)?.takeIf { it.length in 2..64 } ?: "-"

    /**
     * Records an older build wrote know no date of the file here ([LocalBase.created]). It is added while the file is unchanged,
     * a part of them in every cycle, because every archive has to be read for it once.
     */
    private suspend fun addMissingDates(entries: List<SyncScanEntry>, table: EngineState, currentHost: SyncHost) {
        var left = DATES_PER_CYCLE_BYTES
        for (entry in entries) {
            val base = table.files[entry.path] ?: continue
            if (base.created.isNotEmpty() || base.size != entry.size || base.mtimeMs != entry.mtimeMs || entry.mtimeMs == 0L || base.sha256.isEmpty()) continue
            if (!ch.fasrv.fanotes.vault.isFanotePath(entry.path) || isListArchivePath(entry.path) || entry.size > MAX_FANOTE_MERGE_BYTES) continue
            if (entry.path in table.replaced || pathBusy(entry.path) || isPendingDelete(table, entry.path)) continue
            if (left <= 0) return
            checkStop()
            left -= entry.size
            val bytes = try { currentHost.read(entry.path) } catch (error: kotlinx.coroutines.CancellationException) { throw error } catch (_: Exception) { continue }
            if (bytes.size.toLong() == entry.size) table.files[entry.path] = base.copy(created = dateHere(entry.path, bytes))
        }
    }

    /** Two first `.famd` files of one text note (FirstInkMerge.kt), with the text of the note beside it. */
    private suspend fun mergeFirstDrawing(path: String, local: ByteArray, remote: ByteArray, table: EngineState, syncKeys: SyncKeys, currentHost: SyncHost): ByteArray? {
        val stem = path.dropLast(".famd".length)
        val notePath = listOf("$stem.md", "$stem.markdown", "$stem.pdf").firstOrNull { it in table.files } ?: return null
        if (notePath.endsWith(".pdf")) return mergeFirstFamd(null, null, local, remote)
        val common = loadNoteBase(notePath, table.files[notePath], syncKeys, currentHost)?.let { strictText(it) }
        val now = try {
            currentHost.read(notePath)?.let { strictText(it) }
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            null
        }
        return mergeFirstFamd(common, now, local, remote)
    }

    /**
     * The drawing record of each note two first drawings were united in: the web app reads only that. It is written once
     * the other device's record is here, so it goes up as its next version. Returns the records written.
     */
    private suspend fun writeInkRecords(table: EngineState, currentHost: SyncHost): List<String> {
        val written = mutableListOf<String>()
        for (path in table.inkRecords.toList()) {
            try {
                val famd = currentHost.read(path)
                val record = famd?.let { inkRecordOf(it) }
                if (record == null) {
                    table.inkRecords -= path
                    continue
                }
                val target = ".fanotes/assets/${record.first}.json"
                if (target !in table.files || pathBusy(target) || pathBusy(path)) continue
                val current = currentHost.read(target) ?: continue
                table.inkRecords -= path
                fun strokes(bytes: ByteArray) = (parseJson(bytes.decodeToString()) as? JsonValue.Obj)?.array("strokes")?.items?.size ?: 0
                // A record with more in it is newer than this page: it is left alone.
                if (current.contentEquals(record.second) || strokes(current) > strokes(record.second)) continue
                currentHost.writeIfUnchanged(target, record.second, options.now(), sha256Hex(current)) ?: table.inkRecords.add(path)
                if (path !in table.inkRecords) written += target
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                diagnostic("sync ink record not written error=${error.javaClass.simpleName}")
            }
        }
        return written
    }

    private suspend fun dropNoteBase(id: String, currentHost: SyncHost) {
        keptNoteBases.remove(id)
        try {
            currentHost.writeMergeBase(noteBaseSlot(id), null)
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
        }
    }

    /** True when [path] no longer holds [snapshot] (an editor saved meanwhile) or cannot be read. */
    private suspend fun changedSince(path: String, snapshot: ByteArray, currentHost: SyncHost): Boolean = try {
        !currentHost.read(path).contentEquals(snapshot)
    } catch (error: kotlinx.coroutines.CancellationException) {
        throw error
    } catch (_: Exception) {
        true
    }

    /**
     * A `.fanotes/` data file changed here and on another device: shared data is merged per key, a per-note record
     * only against the base both devices had, derived files keep the newer copy whole (MetaMerge.kt). Null when that
     * is not possible: the caller keeps the conflict copy as before.
     */
    private suspend fun settleMetaClash(
        path: String,
        policy: MetaSyncPolicy,
        entry: SyncRemoteEntry,
        meta: SyncFileMeta,
        revision: Long,
        plain: ByteArray,
        plainIdentity: String,
        localBytes: ByteArray,
        base: LocalBase?,
        idIndex: MutableMap<String, String>,
        table: EngineState,
        currentHost: SyncHost,
    ): ApplyResult? {
        val tie = MetaMergeTie(
            currentHost.scan().firstOrNull { it.path == path }?.mtimeMs ?: 0L,
            meta.mtimeMs,
            session?.deviceId.orEmpty(),
            entry.deviceId.orEmpty(),
        )
        val merged = if (policy == MetaSyncPolicy.WHOLE) {
            if (metaLocalWins(tie)) localBytes else plain
        } else {
            val baseBytes = metaBaseFor(table, path, base)
            if (policy == MetaSyncPolicy.THREE_WAY && baseBytes == null) return null
            mergeMetaJson(baseBytes, localBytes, plain, tie, path) ?: return null
        }
        // An editor may have written the file meanwhile.
        if (pathBusy(path) || changedSince(path, localBytes, currentHost)) return ApplyResult("deferred", path)
        val message = if (policy == MetaSyncPolicy.WHOLE) "“$path” was rewritten on two devices; the newer version applies." else "“$path” was changed on both devices; the changes were merged."
        val sameAsRemote = merged.contentEquals(plain) || (policy != MetaSyncPolicy.WHOLE && canonicalMetaBytes(merged)?.let { data -> canonicalMetaBytes(plain)?.contentEquals(data) } == true)
        if (sameAsRemote) {
            // Everything this device had is in the other version already: take it as it is.
            val stat = currentHost.write(path, plain, meta.mtimeMs.takeIf { it > 0 } ?: options.now())
            keepMetaBase(table, path, revision, meta.sha256, plain)
            table.files[path] = LocalBase(entry.id, revision, meta.sha256, stat.size, stat.mtimeMs, plainIdentity, false)
            idIndex[entry.id] = path
            log("info", message, "merged", path)
            return ApplyResult("written", path)
        }
        if (!merged.contentEquals(localBytes)) currentHost.write(path, merged, options.now())
        // The base is the remote revision with the remote size and no mtime, so the push uploads what is here now.
        table.files[path] = LocalBase(entry.id, revision, meta.sha256, plain.size.toLong(), 0L, plainIdentity, false)
        keepMetaBase(table, path, revision, meta.sha256, plain)
        idIndex[entry.id] = path
        log("info", message, "merged", path)
        return ApplyResult("written", path)
    }

    /**
     * Conflict copies of `.fanotes/` data files left by earlier versions: each one is merged into its file (the file's
     * own values win where both differ) and moved to the trash ([SyncHost.trash]). A per-note record's copy goes only
     * when its file holds everything it had; a copy that cannot be merged, or whose file is gone, stays and stays
     * listed. Returns the files written and the copies removed.
     */
    private suspend fun mergeLeftoverMetaCopies(present: Set<String>, table: EngineState, currentHost: SyncHost): Pair<List<String>, List<String>> {
        val written = mutableListOf<String>()
        val removed = mutableListOf<String>()
        for (copyPath in present) {
            val parsed = parseConflictCopyName(copyPath) ?: continue
            val original = parsed
            if (!original.startsWith(".fanotes/")) continue
            val policy = metaSyncPolicy(original) ?: continue
            if (original !in present || pathBusy(original) || pathBusy(copyPath)) continue
            checkStop()
            val copy = try { currentHost.read(copyPath) } catch (error: kotlinx.coroutines.CancellationException) { throw error } catch (_: Exception) { null } ?: continue
            val current = try { currentHost.read(original) } catch (error: kotlinx.coroutines.CancellationException) { throw error } catch (_: Exception) { null } ?: continue
            // The file's own values win: it is the version every device has used since the copy was made.
            val tie = MetaMergeTie(1L, 0L, "", "")
            val next: ByteArray = when (policy) {
                MetaSyncPolicy.WHOLE -> current
                MetaSyncPolicy.MERGE -> mergeMetaJson(null, current, copy, tie, original) ?: continue
                MetaSyncPolicy.THREE_WAY -> {
                    // Without the common version a union could bring back what was erased, and a copy that holds less
                    // may be an edit that erased something. Only a copy with nothing new goes: for an ink mirror
                    // (`assets/<id>.json`, the note keeps the strokes) one the file covers, for any other per-note
                    // record (worksheets) the same data.
                    val before = canonicalMetaBytes(current) ?: continue
                    if (original.startsWith(".fanotes/assets/")) {
                        val union = mergeMetaJson(null, current, copy, tie) ?: continue
                        if (!before.contentEquals(canonicalMetaBytes(union) ?: continue)) continue
                    } else if (!before.contentEquals(canonicalMetaBytes(copy) ?: continue)) {
                        continue
                    }
                    current
                }
            }
            if (!next.contentEquals(current)) {
                currentHost.write(original, next, options.now())
                written += original
            }
            currentHost.trash(copyPath)
            removed += copyPath
            if (table.files.containsKey(copyPath) && copyPath !in table.pendingDeletes) table.pendingDeletes += copyPath
            table.conflicts.removeAll { it.copyPath == copyPath }
            publish(state.value.copy(conflicts = table.conflicts.toList()))
            log("info", "The conflict copy “$copyPath” was merged into “$original” and moved to the trash.", "conflict-settled", original)
        }
        return written to removed
    }

    private class SyncStopException : Exception("Sync stopped.")

    private data class PushResult(val uploads: Int, val deletes: Int, val conflicts: Int)

    /**
     * A delete mark lives only until it has been applied. It used to stay while any
     * tracked file was left under it: after a folder delete lost the race against a
     * newer edit from another device, the restored note kept the mark, and the next
     * time it was missing for another reason it was deleted on every device. A mark
     * set before this cycle's scan is dropped once nothing tracked under it is missing.
     */
    private suspend fun settlePendingDeletes(table: EngineState, considered: Map<String, Int?>, currentHost: SyncHost) {
        if (table.pendingDeletes.none { it in considered }) return
        val present = currentHost.scan().associateBy { it.path }
        val presentNow = present.keys
        // Not compared or sent yet (busy, or saved meanwhile): the mark still tells whether it was written anew.
        fun openList(path: String): Boolean {
            val (base, now) = (table.files[path] ?: return false) to (present[path] ?: return false)
            return managedKindOfPath(path) != null && (base.size != now.size || base.mtimeMs != now.mtimeMs)
        }
        val tracked = table.files.keys.toList()
        table.pendingDeletes.removeAll { entry ->
            // Taken away once more since: that is for the next cycle.
            entry in considered && goneCounts[entry] == considered[entry] && !openList(entry) && tracked.none { (it == entry || it.startsWith("$entry/")) && it !in presentNow }
        }
    }

    /** Server copies of story scenes seen this session, to check uploads against without a download. */
    private val storyBases = LinkedHashMap<String, Pair<Long, ByteArray>>()

    private fun rememberStoryBase(path: String, revision: Long, bytes: ByteArray) {
        if (storyRoleOf(path) != StoryRole.SCENE) return
        storyBases.remove(path)
        storyBases[path] = revision to bytes
        if (storyBases.size > 400) storyBases.remove(storyBases.keys.first())
    }

    private sealed class StoryCheck {
        data object Cut : StoryCheck()
        class Merge(val bytes: ByteArray) : StoryCheck()
        data object Guard : StoryCheck()
        data object Stale : StoryCheck()
    }

    /** What the server's copy says about a story upload (see `judgeStoryShrink`). */
    private suspend fun checkStoryUpload(entry: SyncScanEntry, base: LocalBase, raw: ByteArray, syncKeys: SyncKeys, active: SyncSession): StoryCheck {
        val cached = storyBases[entry.path]
        val server = if (cached != null && cached.first == base.revision) cached.second else {
            val download = when (val response = api.download(active, base.id, base.size)) {
                is DownloadResult.Deleted -> return StoryCheck.Stale
                is DownloadResult.Blob -> response
            }
            if (download.revision != base.revision) return StoryCheck.Stale
            if (sha256Hex(download.bytes) != download.sha256) return StoryCheck.Guard
            decryptBytes(syncKeys, base.id, download.bytes).also { rememberStoryBase(entry.path, download.revision, it) }
        }
        return when (val verdict = judgeStoryShrink(entry.path, raw, server)) {
            is ShrinkVerdict.Cut -> StoryCheck.Cut
            is ShrinkVerdict.Merge -> {
                log("warn", "“${entry.path}” was missing paragraphs of the copy on the server; they were put back.", "paragraphs-put-back", entry.path)
                StoryCheck.Merge(verdict.bytes)
            }
            is ShrinkVerdict.Guard -> StoryCheck.Guard
        }
    }

    /** Writes a merged story file here and uploads it once. A file the editor holds waits for the next cycle. */
    private suspend fun rewriteStory(entry: SyncScanEntry, bytes: ByteArray, depth: Int, table: EngineState, syncKeys: SyncKeys, active: SyncSession, currentHost: SyncHost): String {
        if (pathBusy(entry.path)) return "skipped"
        val stat = currentHost.write(entry.path, bytes, options.now())
        options.onApplied(listOf(entry.path), emptyList())
        if (depth > 0) return "conflict"
        return uploadPath(stat, table, syncKeys, active, currentHost, depth + 1)
    }

    /**
     * A file that is uploaded from a stream instead of from memory: large enough for the chunked upload, of a kind
     * whose sync bytes are the file itself (not a note the sync rewrites or parses), on a host that can stream it.
     */
    private fun streamsUpload(entry: SyncScanEntry, currentHost: SyncHost): Boolean {
        if (!limits.wantsChunked(entry.size + SYNC_ENCRYPTION_OVERHEAD_BYTES)) return false
        if (isFamdSyncPath(entry.path) || isMetaJsonPath(entry.path) || storyRoleOf(entry.path) != null) return false
        return currentHost.streams
    }

    private class HostUploadPlain(private val host: SyncHost, private val path: String, override val size: Long) : UploadPlain {
        override fun open(): java.io.InputStream = host.openStream(path) ?: throw java.io.FileNotFoundException(path)
    }

    /**
     * The upload of a large file read from its stream, never whole (FANOTE-CHUNKED-UPLOAD.md): the same checks as
     * [uploadPath] (an unreadable archive stays local; an unchanged file is not sent), then the chunked upload, and
     * the same conflict rules as a PUT. Null when a case needs the whole file (a severe shrink): [uploadPath] then
     * reads it as before.
     */
    private suspend fun uploadStreamed(entry: SyncScanEntry, table: EngineState, syncKeys: SyncKeys, active: SyncSession, currentHost: SyncHost): String? {
        val path = entry.path
        val plain = HostUploadPlain(currentHost, path, entry.size)
        val fanote = ch.fasrv.fanotes.vault.isFanotePath(path)
        val base = table.files[path]
        var identity: String? = null
        var here = ""
        if (fanote) {
            val source = currentHost.openSource(path) ?: return null
            val kind = source.use { ch.fasrv.fanotes.famd.fanoteSyncKind(it) }
            // An unreadable or blank archive goes the way [uploadPath] judges it (never uploaded; restored when it had content).
            if (kind == NoteSyncKind.UNREADABLE || kind == NoteSyncKind.BLANK) return null
            identity = currentHost.openSource(path)?.use { ch.fasrv.fanotes.famd.fanoteIdentityBytes(it) }?.let { sha256Hex(it) } ?: return null
            here = currentHost.openSource(path)?.use { ch.fasrv.fanotes.fanote.openFanote(it).manifest.created }?.takeIf { it.length in 2..64 } ?: "-"
            // A date that is not the common version's has to be judged, or kept from the account: [uploadPath] does both.
            val common = loadNoteBase(path, base, syncKeys, currentHost)?.let { parseFanoteBase(it, base!!.sha256) }?.created
            if (madeAtAnotherTime(here, common)) return null
        }
        val edits = editCounts[path]
        val goneSeen = goneCounts[path]
        // One pass over the file for its hash (the plain bytes are the sync bytes here).
        var zeros = false
        val (hash, size) = try {
            ch.fasrv.fanotes.famd.ZeroWatch(plain.open()).use { watch -> ch.fasrv.fanotes.vault.streamSha256(watch).also { zeros = watch.onlyZeros } }
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            return "skipped"
        }
        if (size != entry.size) return "skipped" // Changed while it was read: the next scan takes it.
        if (zeros) {
            // What a power cut left. A large file comes back in the background; without that, [uploadPath] restores it.
            val cipherBytes = (base?.size ?: 0L) + SYNC_ENCRYPTION_OVERHEAD_BYTES
            val back = base != null && !base.blank && path !in table.replaced
            if (back && !takesBackgroundDownload(path, cipherBytes, currentHost)) return null
            log("warn", "“$path” could not be read, so it was not uploaded.", "unreadable", path)
            uploadProblem(entry, FileSyncProblem.UNREADABLE, DAMAGED_NOTE_MESSAGE)
            if (back) queueBackgroundDownload(BackgroundDownload(base!!.id, base.revision, cipherBytes, path, base.sha256, null, restore = true))
            else damagedHere += path
            return "skipped"
        }
        val contentIdentity = identity ?: hash
        if (base != null && ((base.contentSha256 == contentIdentity && !newArchiveAt(path, table)) || base.sha256 == hash)) {
            table.files[path] = base.copy(size = entry.size, mtimeMs = entry.mtimeMs, contentSha256 = contentIdentity, blank = false, created = here)
            cleared.remove(path)
            editUploaded(table, path, edits, goneSeen)
            return "unchanged"
        }
        val severeShrink = base != null && !base.blank && base.size >= SHRINK_GUARD_BYTES && (size <= 1024 || size * 4 < base.size)
        if (severeShrink) return null
        val id = base?.id ?: fileIdFor(syncKeys, path)
        val meta = encryptMeta(syncKeys, id, SyncFileMeta(path, entry.mtimeMs, size, hash))
        var sentBase = base?.revision ?: 0L
        var recreating = false
        while (true) {
            try {
                phase = "upload"
                val revision = try {
                    sendChunked(path, id, sentBase, meta, plain, hash, contentIdentity, here, blank = false, clear = false, syncKeys, active, table)
                } catch (_: ChunkedUnavailable) {
                    // A server without the upload routes: the file goes by PUT as before (read whole, as before).
                    return null
                } catch (_: PlainChanged) {
                    diagnostic("sync upload deferred reason=changed")
                    return "skipped"
                }
                cleared.remove(path)
                editUploaded(table, path, edits, goneSeen)
                table.files[path] = LocalBase(id, revision, hash, entry.size, entry.mtimeMs, contentIdentity, false, here)
                if (recreating) log("info", "“$path” had been deleted on the server. The copy on this device was uploaded again.", "uploaded-again", path)
                return "uploaded"
            } catch (error: SyncApiError) {
                if (error.serverFull) {
                    log("warn", "“$path” was not uploaded, the server is full: ${error.message}", "server-full", path)
                    uploadProblem(entry, FileSyncProblem.SERVER_FULL, error.message.orEmpty())
                    return "skipped"
                }
                if (error.status == 507) {
                    log("error", "“$path” does not fit in the account: ${error.message}", "quota", path)
                    uploadProblem(entry, FileSyncProblem.QUOTA, error.message.orEmpty())
                    return "skipped"
                }
                if (error.tooLarge) {
                    refusedTooLarge[path] = entry.size to entry.mtimeMs
                    diagnostic("sync upload refused status=413 bytes=${size + SYNC_ENCRYPTION_OVERHEAD_BYTES}")
                    log("error", syncFilesTooLargeMessage(listOf(path)), "too-large", path)
                    return "skipped"
                }
                if (!error.conflict) throw error
                val remote = error.entry?.let { if (it.id.isEmpty()) it.copy(id = id) else it }?.takeIf { it.id == id } ?: return "conflict"
                val guard = !remote.deleted && (error.reason == "guard" || (error.reason == null && remote.revision == sentBase))
                when {
                    guard -> return keepBothOnFailure(path) {
                        restoreInstead(entry, base ?: LocalBase(id, remote.revision, "", 0L, 0L), currentHost.read(path), table, syncKeys, active, currentHost, refused = true)
                    }
                    remote.deleted && !recreating -> {
                        recreating = true
                        sentBase = remote.revision
                    }
                    remote.deleted -> {
                        table.files[path] = LocalBase(id, remote.revision, "", 0L, 0L)
                        return "conflict"
                    }
                    else -> return applyRejected(remote, table, syncKeys, active, currentHost)
                }
            }
        }
    }

    /** Sign-in, format, network, rate-limit and server errors concern every file, so they end the cycle (`cycleWide` in engine.ts). */
    private fun cycleWide(error: SyncApiError) = error.unauthorized || error.upgradeRequired || error.transient

    /** Raised when the server has no chunked upload (an older one): the file goes by PUT as before. */
    private class ChunkedUnavailable : Exception()

    /** Raised when the bytes read for the upload are not the ones hashed for its meta (the file changed meanwhile). */
    private class PlainChanged : Exception()

    /**
     * Sends a file's ciphertext: one PUT, or the chunked upload for a body over `chunkedUpload.minBytes` or one a
     * proxy refused as a single request (HTML 413). Throws [SyncApiError] exactly as a PUT would (409 with the entry,
     * 507, a real 413), so [uploadPath] judges both the same way.
     */
    private suspend fun sendBody(
        path: String,
        id: String,
        sentBase: Long,
        meta: String,
        plain: UploadPlain,
        plainSha: String,
        identity: String,
        created: String,
        blob: () -> ByteArray,
        blank: Boolean,
        clear: Boolean,
        syncKeys: SyncKeys,
        active: SyncSession,
        table: EngineState,
    ): Long {
        val pending = table.uploads[path]
        val resumable = pending != null && pending.plainSha256 == plainSha
        val chunked = limits.chunked && (path in needsChunks || limits.wantsChunked(plain.size + SYNC_ENCRYPTION_OVERHEAD_BYTES) || resumable)
        // An upload of an earlier version that this small file no longer needs is given up (at most one per file).
        if (!chunked && pending != null) dropUpload(path, table, pending, active)
        if (chunked) {
            try {
                return sendChunked(path, id, sentBase, meta, plain, plainSha, identity, created, blank, clear, syncKeys, active, table)
            } catch (_: ChunkedUnavailable) {
                // An older server: a single PUT below, as before.
            }
        }
        val body = blob()
        val bodySha = sha256Hex(body)
        rememberSent(table, id, SentUpload(bodySha, sentBase, plainSha, identity, plain.size, blank, created, goneCounts[path]))
        return try {
            api.upload(active, id, sentBase, meta, bodySha, body, blank, clear) { sent -> uploadSent(path, sent, body.size.toLong()) }
        } catch (error: SyncApiError) {
            // Cloudflare's own HTML page: the body is too large for one request, not for the account. Send it in chunks.
            if (!(error.tooLarge && error.notJson) || !limits.chunked) throw error
            needsChunks += path
            diagnostic("sync upload proxy413 bytes=${body.size} chunked=1")
            try {
                sendChunked(path, id, sentBase, meta, plain, plainSha, identity, created, blank, clear, syncKeys, active, table)
            } catch (_: ChunkedUnavailable) {
                throw error
            }
        }
    }

    /**
     * The uploads whose answer is not in the saved state yet are written down before they are sent: one small record per file beside
     * the state (the state is too large to write before every note). The server may have one although this device never learned it: the
     * app was killed or the connection broke. That version is then recognised by the SHA-256 of its encrypted bytes, which no other
     * upload has, and what was changed here since is an edit of it, not a clash with it.
     *
     * [EngineState.files] never tells of such an upload: it names only what the server confirmed. The record is named after a random
     * key inside the state ([EngineState.sentKey]), so a state that starts again never finds what an older one had sent.
     */
    private fun sentSlot(key: String, id: String) = sha256Hex("fanotes-sync-sent\n$key\n$id".toByteArray(Charsets.UTF_8))

    private val openSent = OpenSentRecords()
    private val sentKeyLock = Mutex()

    /** Best effort: without the record a lost answer ends with both versions kept. */
    private suspend fun rememberSent(table: EngineState, id: String, upload: SentUpload) {
        val current = host ?: return
        try {
            val key = sentKeyLock.withLock {
                table.sentKey ?: randomBytes(16).joinToString("") { "%02x".format(it) }.also {
                    // Known to the next start before the first upload that needs it.
                    table.sentKey = it
                    persistState()
                }
            }
            val slot = sentSlot(key, id)
            openSent.remember(id, upload.baseRevision) {
                val known = parseSentUploads(current.readMergeBase(slot)).filter { it.sha256 != upload.sha256 }
                current.writeMergeBase(slot, encodeSentUploads((known + upload).takeLast(MAX_SENT_PER_FILE)))
            }
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
        }
    }

    /** After [table] was written: a record of uploads that built on an older version than the one known now has done its work. */
    private suspend fun forgetSettledSent(table: EngineState) {
        val key = table.sentKey ?: return
        val current = host ?: return
        openSent.forgetSettled({ table.files.values.associate { it.id to it.revision } }) { id -> current.writeMergeBase(sentSlot(key, id), null) }
    }

    /** The upload of this device that [entry] is, or null. Throws [LocalReadFailed] when that cannot be told now: the entry waits. */
    private suspend fun sentFrom(table: EngineState, entry: SyncRemoteEntry): SentUpload? {
        val key = table.sentKey ?: return null
        val raw = try {
            host?.readMergeBase(sentSlot(key, entry.id))
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            throw LocalReadFailed()
        }
        return parseSentUploads(raw).lastOrNull { it.sha256 == entry.sha256 }
    }

    /** The version just recognised as sent becomes the base of the next merge: another device may write before the edit here goes up. */
    private suspend fun fetchSentBase(path: String, entry: SyncRemoteEntry, sent: SentUpload, table: EngineState, syncKeys: SyncKeys, active: SyncSession, currentHost: SyncHost) {
        if (!noteMergeable(path) && metaSyncPolicy(path) == null || sent.size > MAX_NOTE_BASE_BYTES) return
        try {
            val download = api.download(active, entry.id, entry.size) as? DownloadResult.Blob ?: return
            if (download.revision != entry.revision || sha256Hex(download.bytes) != sent.sha256) return
            val plain = decryptBytes(syncKeys, entry.id, download.bytes)
            keepMetaBase(table, path, entry.revision, sent.plainSha256, plain)
            keepNoteBase(path, entry.id, entry.revision, sent.plainSha256, plain, syncKeys, currentHost)
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (error: SyncApiError) {
            // Offline or signed out: nothing is decided yet.
            if (error.unauthorized || error.transient || error.upgradeRequired) throw error
        } catch (_: Exception) {
            // Without a base the next clash keeps both versions.
        }
    }

    private fun publishChunkProgress(path: String, sent: Long?, total: Long) {
        if (sent == null) chunkProgress.remove(path) else chunkProgress[path] = sent to total
        val values = chunkProgress.values.toList()
        val current = state.value.progress ?: return
        publish(state.value.copy(progress = current.copy(bytesDone = values.sumOf { it.first }, bytesTotal = values.sumOf { it.second })))
    }

    /** Gives up (and aborts on the server) the unfinished upload of [path], if there is one. */
    private suspend fun abandonUpload(path: String, table: EngineState, active: SyncSession) {
        val pending = table.uploads[path] ?: return
        dropUpload(path, table, pending, active)
    }

    /**
     * Unfinished uploads that nothing will complete are given up at the start of a push, so they neither keep their
     * size reserved on the server nor keep the background jobs coming: the file is gone, excluded, held (archives
     * waiting for the account), refused (too large) or unchanged against its base. One that is still to be sent, or
     * whose file is busy, stays.
     */
    private suspend fun abandonSettledUploads(table: EngineState, present: Map<String, SyncScanEntry>, toSend: Set<String>, active: SyncSession) {
        for ((path, pending) in table.uploads.toList()) {
            if (present.containsKey(path) && (path in toSend || pathBusy(path))) continue
            diagnostic("sync upload abandoned reason=${if (present.containsKey(path)) "settled" else "gone"}")
            dropUpload(path, table, pending, active)
        }
    }

    private suspend fun dropUpload(path: String, table: EngineState, abort: PendingUpload?, active: SyncSession) {
        if (abort != null) {
            try {
                api.abortUpload(active, abort.fileId, abort.uploadId)
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (_: Exception) {
                // An upload nobody completes expires on the server after a day.
            }
        }
        table.uploads.remove(path)
        persistState()
    }

    /**
     * The chunked upload (FANOTE-CHUNKED-UPLOAD.md): create (or resume the upload kept in the sync state), PATCH the
     * missing chunks in order, then complete. The state is saved after create and before complete, so a killed
     * process resumes where the server stands; a changed file aborts the old upload first. Returns the new revision.
     */
    private suspend fun sendChunked(
        path: String,
        id: String,
        sentBase: Long,
        meta: String,
        plain: UploadPlain,
        plainSha: String,
        identity: String,
        created: String,
        blank: Boolean,
        clear: Boolean,
        syncKeys: SyncKeys,
        active: SyncSession,
        table: EngineState,
    ): Long {
        var restarts = 0
        var rounds = 0
        try {
            while (true) {
                if (++rounds > 64) throw SyncApiError(0, "The upload did not finish.", abort = "timeout")
                var pending = table.uploads[path]
                if (pending != null && (pending.fileId != id || pending.plainSha256 != plainSha || pending.baseRevision != sentBase || pending.blank != blank || pending.clear != clear)) {
                    // The file (or the version it builds on) changed since the upload began: give that upload up.
                    dropUpload(path, table, pending, active)
                    pending = null
                }
                var offset: Long
                if (pending == null) {
                    val iv = randomBytes(GCM_IV_BYTES)
                    val sealed = StreamingGcm(syncKeys, id, iv).seal(plain)
                    // The file changed after it was hashed for the meta: nothing of it is sent (the next scan takes it).
                    if (sealed.plainSha256 != plainSha) throw PlainChanged()
                    val created = try {
                        api.createUpload(active, id, sentBase, meta, sealed.sha256, sealed.size, blank, clear)
                    } catch (error: SyncApiError) {
                        // No upload routes on this server (an older one): a single PUT, as before.
                        if (error.status == 404 || error.status == 405) {
                            limits = limits.copy(chunked = false)
                            throw ChunkedUnavailable()
                        }
                        throw error
                    }
                    pending = PendingUpload(id, created.uploadId, sealed.size, sealed.sha256, sentBase, toBase64(iv), toBase64(sealed.tag), plainSha, blank, clear)
                    table.uploads[path] = pending
                    persistState()
                    uploadProgressCount.incrementAndGet()
                    offset = created.offset
                } else if (pending.completing) {
                    offset = pending.size
                } else {
                    offset = try {
                        api.uploadStatus(active, id, pending.uploadId).offset
                    } catch (error: SyncApiError) {
                        if (error.status != 404 || restarts++ >= 2) throw error
                        dropUpload(path, table, null, active)
                        continue
                    }
                }
                val gcm = StreamingGcm(syncKeys, id, fromBase64(pending.iv))
                val tag = fromBase64(pending.tag)
                val chunkBytes = limits.sendChunkBytes()
                var hashRetries = 0
                var gone = false
                while (offset < pending.size) {
                    publishChunkProgress(path, offset, pending.size)
                    uploadSent(path, offset, pending.size)
                    val length = minOf(chunkBytes.toLong(), pending.size - offset).toInt()
                    val chunk = gcm.range(plain, tag, offset, length)
                    try {
                        val from = offset
                        val whole = pending.size
                        val stored = api.sendChunk(active, id, pending.uploadId, offset, chunk) { sent -> uploadSent(path, from + sent, whole) }.offset
                        if (stored > offset) uploadProgressCount.incrementAndGet()
                        offset = stored
                        uploadSent(path, offset, whole)
                        hashRetries = 0
                    } catch (error: SyncApiError) {
                        when {
                            // Not where the server stands (a lost answer, an earlier chunk lost): go on from its offset.
                            error.conflict && error.reason == "offset" && error.uploadOffset != null -> offset = error.uploadOffset!!
                            // Damaged on the way: nothing was stored; the same chunk again.
                            error.status == 400 && error.reason == "chunk-hash" && hashRetries++ < 3 -> Unit
                            error.status == 404 && restarts++ < 2 -> {
                                gone = true
                                break
                            }
                            else -> throw error
                        }
                    }
                }
                if (gone) {
                    dropUpload(path, table, null, active)
                    continue
                }
                publishChunkProgress(path, pending.size, pending.size)
                if (!pending.completing) {
                    rememberSent(table, id, SentUpload(pending.sha256, pending.baseRevision, plainSha, identity, plain.size, blank, created, goneCounts[path]))
                    pending = pending.copy(completing = true)
                    table.uploads[path] = pending
                    persistState()
                }
                try {
                    val revision = api.completeUpload(active, id, pending.uploadId, pending.baseRevision, meta, pending.sha256, pending.blank, pending.clear)
                    dropUpload(path, table, null, active)
                    uploadProgressCount.incrementAndGet()
                    return revision
                } catch (error: SyncApiError) {
                    val remote = error.entry
                    when {
                        error.conflict && error.reason == "incomplete" -> {
                            // Chunks are missing after all: send them, then complete again.
                            table.uploads[path] = pending.copy(completing = false)
                            persistState()
                        }
                        // The answer of an earlier complete was lost: the live note is this upload. Adopt its revision.
                        error.conflict && remote != null && !remote.deleted && remote.sha256 == pending.sha256 -> {
                            dropUpload(path, table, null, active)
                            uploadProgressCount.incrementAndGet()
                            return remote.revision
                        }
                        error.status == 404 && restarts++ < 2 -> dropUpload(path, table, null, active)
                        // The stored body does not match the hash: start over with a new upload.
                        error.status == 400 && restarts++ < 2 -> dropUpload(path, table, pending, active)
                        error.conflict -> {
                            // Stale or guard: judged like a PUT by the caller. This upload is of no use any more.
                            dropUpload(path, table, pending, active)
                            throw error
                        }
                        // Offline, a timeout: the upload stays `completing`; the next attempt repeats complete.
                        else -> throw error
                    }
                }
            }
        } catch (error: SyncApiError) {
            // Does not fit (the account's quota, the server's disk, the file size): the reserved space is given back
            // now, not after the server's 24 h sweep, and no job keeps coming back for it.
            if (error.status == 507 || (error.tooLarge && !error.notJson)) abandonUpload(path, table, active)
            throw error
        } finally {
            publishChunkProgress(path, null, 0L)
        }
    }

    private enum class MovedAside { KEPT, WAITS, STALE, GUARD }

    private fun isListArchivePath(path: String) = managedKindOfPath(path) != null && ch.fasrv.fanotes.vault.isFanotePath(path)

    private fun isListArchive(bytes: ByteArray) = try {
        ch.fasrv.fanotes.fanote.openFanote(bytes).let { !it.readOnly && it.kind == ch.fasrv.fanotes.fanote.FanoteKind.MARKDOWN }
    } catch (_: Exception) {
        false
    }

    /** The bytes of [entry] and whether the server has exactly them; null when they cannot be read now. */
    private suspend fun readOther(entry: SyncScanEntry, table: EngineState, currentHost: SyncHost): Pair<ByteArray, Boolean>? {
        val bytes = try {
            currentHost.read(entry.path)
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            null
        } ?: return null
        val synced = table.files[entry.path]
        return bytes to (synced != null && synced.revision > 0 && synced.sha256.isNotEmpty() && synced.sha256 == sha256Hex(bytes) && !uploadProblems.containsKey(entry.path))
    }

    /**
     * [path] is the task list or the calendar here, and the server's version under this name is a note of another kind
     * (fanotes/docs/MANAGED_NOTES_MERGE.md, "The two names"). KEPT: that very note is on the server under another name, so the
     * list may replace it here, with the clear flag. WAITS: it is here under its new name and not on the server yet. STALE:
     * the server has another version by now, which the upload finds out. GUARD: any other case, the size guard as ever.
     */
    private suspend fun judgeMovedAside(path: String, base: LocalBase, raw: ByteArray, table: EngineState, syncKeys: SyncKeys, active: SyncSession, currentHost: SyncHost): MovedAside {
        if (!isListArchive(raw)) return MovedAside.GUARD
        // The usual case, a list that lost most of its entries, needs no download: the kept version says it was a list.
        val known = loadNoteBase(path, base, syncKeys, currentHost)?.let { parseFanoteBase(it, base.sha256) }
        if (known?.kind == ch.fasrv.fanotes.fanote.FanoteKind.MARKDOWN.id) return MovedAside.GUARD
        val download = when (val response = api.download(active, base.id, base.size)) {
            is DownloadResult.Deleted -> return MovedAside.STALE
            is DownloadResult.Blob -> response
        }
        if (download.revision != base.revision) return MovedAside.STALE
        if (sha256Hex(download.bytes) != download.sha256) return MovedAside.GUARD
        val before = try {
            decryptBytes(syncKeys, base.id, download.bytes).takeIf { !isListArchive(it) }
        } catch (_: Exception) {
            null
        } ?: return MovedAside.GUARD
        val stem = path.dropLast(ch.fasrv.fanotes.fanote.FANOTE_EXTENSION.length)
        var waits = false
        for (other in currentHost.scan()) {
            if (other.path == path || !ch.fasrv.fanotes.vault.isFanotePath(other.path) || !acceptsPath(other.path)) continue
            val same = table.files[other.path]?.contentSha256?.let { it.isNotEmpty() && it == base.contentSha256 } == true
            if (!same && !other.path.startsWith("$stem (")) continue
            val (bytes, onServer) = readOther(other, table, currentHost) ?: continue
            if (!isNoteKept(bytes, before)) continue
            if (onServer) return MovedAside.KEPT
            waits = true
        }
        return if (waits) MovedAside.WAITS else MovedAside.GUARD
    }

    /**
     * [path] is a list whose name is a deleted one on the server, and a note of another kind that can have made room for it is
     * there. A PDF that merely has such a name is no proof: it must be older than the list.
     */
    private suspend fun isListAfterMove(path: String, raw: ByteArray, table: EngineState, currentHost: SyncHost): Boolean {
        if (!isListArchive(raw)) return false
        val stem = path.dropLast(ch.fasrv.fanotes.fanote.FANOTE_EXTENSION.length)
        return currentHost.scan().any { other ->
            other.path.startsWith("$stem (") && ch.fasrv.fanotes.vault.isFanotePath(other.path) &&
                readOther(other, table, currentHost)?.let { (bytes, onServer) -> onServer && isOlderOtherKind(bytes, raw) } == true
        }
    }

    /** [decide] false (the express lane): a version on the server that this upload would clash with is left to the cycle. */
    private suspend fun uploadPath(entry: SyncScanEntry, table: EngineState, syncKeys: SyncKeys, active: SyncSession, currentHost: SyncHost, depth: Int = 0, decide: Boolean = true): String {
        if (decide && streamsUpload(entry, currentHost)) uploadStreamed(entry, table, syncKeys, active, currentHost)?.let { return it }
        requireSyncDocumentBudget(entry.path, entry.size)
        val edits = editCounts[entry.path]
        val goneSeen = goneCounts[entry.path]
        val raw = try {
            currentHost.read(entry.path)
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            uploadProblem(entry, FileSyncProblem.UNREADABLE, "Die Datei konnte nicht gelesen werden.")
            return "skipped"
        }
        val kind = noteSyncKind(entry.path, raw)
        val baseEarly = table.files[entry.path]
        if (kind == NoteSyncKind.UNREADABLE) {
            log("warn", "“${entry.path}” could not be read, so it was not uploaded.", "unreadable", entry.path)
            uploadProblem(entry, FileSyncProblem.UNREADABLE, DAMAGED_NOTE_MESSAGE)
            // Of a new file at a path the user freed, the server has no earlier version to put back: it waits as it is.
            if (entry.path in table.replaced) {
                damagedHere += entry.path
                return "skipped"
            }
            if (baseEarly != null && !baseEarly.blank) return restoreInstead(entry, baseEarly, raw, table, syncKeys, active, currentHost)
            abandonUpload(entry.path, table, active)
            damagedHere += entry.path
            return "skipped"
        }
        val identityBytes = identitySyncBytes(entry.path, raw)
        if (identityBytes == null) {
            uploadProblem(entry, FileSyncProblem.UNREADABLE, DAMAGED_NOTE_MESSAGE)
            // Of a new file at a path the user freed, the server has no earlier version to put back: it waits as it is.
            if (entry.path in table.replaced) {
                damagedHere += entry.path
                return "skipped"
            }
            if (baseEarly != null && !baseEarly.blank) return restoreInstead(entry, baseEarly, raw, table, syncKeys, active, currentHost)
            abandonUpload(entry.path, table, active)
            damagedHere += entry.path
            return "skipped"
        }
        var bytes = canonicalSyncBytes(entry.path, raw)
        var hash = sha256Hex(bytes)
        val identity = sha256Hex(identityBytes)
        val dates = datesOf(entry.path, table, Snapshot(raw, hash, sha256Hex(raw), identity, kind), syncKeys, currentHost)
        val here = dateHere(entry.path, raw)
        val base = table.files[entry.path]
        // The same content with a date of its own is another note, from the same template: it goes up, so the others learn of it.
        if (base != null && ((base.contentSha256 == identity && !newArchiveAt(entry.path, table) && !isAnotherNote(here, dates)) || base.sha256 == hash || base.sha256 == sha256Hex(raw))) {
            table.files[entry.path] = base.copy(size = entry.size, mtimeMs = entry.mtimeMs, contentSha256 = identity, blank = kind == NoteSyncKind.BLANK, created = here)
            cleared.remove(entry.path)
            editUploaded(table, entry.path, edits, goneSeen)
            return "unchanged"
        }
        // Converted on two devices, this file has a date of its own ([datesOf]). The account keeps the one the other devices know: with
        // a new date they would take the next edit for another note.
        if (dates.size == 2 && here == dates[1] && madeAtAnotherTime(here, dates[0]) && !newArchiveAt(entry.path, table)) withDate(raw, dates[0])?.let {
            bytes = it
            hash = sha256Hex(it)
        }
        // A new note at a path the user freed is empty for its first moments. What was there before has left by the user's own hand.
        val clearing = entry.path in cleared || (kind == NoteSyncKind.BLANK && entry.path in table.replaced)
        // The user cut the note down in the editor, or wrote a new one where another had been: meant, not a file that lost its
        // content. The lists are never among the replaced ones ([noteReplaced]).
        val cutHere = kind == NoteSyncKind.PRESENT && (entry.path in table.edited || entry.path in table.replaced)
        var severeShrink = base != null && !base.blank && if (managedKindOfPath(entry.path) != null) shrunkSeverely(base.size, raw.size)
        else base.size >= SHRINK_GUARD_BYTES && (raw.size <= 1024 || raw.size * 4 < base.size)
        // The list that got its name back from a PDF (or another note) which is kept under a name of its own.
        var movedAside = if ((severeShrink || kind == NoteSyncKind.BLANK) && base != null && !base.blank && !clearing && !cutHere && isListArchivePath(entry.path)) {
            judgeMovedAside(entry.path, base, raw, table, syncKeys, active, currentHost)
        } else MovedAside.GUARD
        // Until the other note is on the server, or while the new list is still empty, this one waits.
        if (movedAside == MovedAside.WAITS || (movedAside == MovedAside.KEPT && kind == NoteSyncKind.BLANK)) return "skipped"
        if (movedAside != MovedAside.GUARD) severeShrink = false
        // Or only the preview is smaller (the size limit, another device's rendering): compared, entry by entry, with the
        // very revision this upload replaces. Without that version at hand it is not claimed.
        val previewCut = severeShrink && !cutHere && kind == NoteSyncKind.PRESENT && ch.fasrv.fanotes.vault.isFanotePath(entry.path) &&
            loadNoteBase(entry.path, base, syncKeys, currentHost)?.let { parseFanoteBase(it, base!!.sha256) }?.let { shorterOnlyByPreview(it, raw) } == true
        val cut = cutHere || previewCut
        val baseHoldsContent = base != null && !base.blank && (base.size > raw.size + 64 || kind == NoteSyncKind.BLANK || severeShrink)
        val storyRole = storyRoleOf(entry.path)
        val storyShrinkable = kind == NoteSyncKind.PRESENT && (storyRole == StoryRole.SCENE || storyRole == StoryRole.MANIFEST)
        var storyClear = false
        if (storyRole == StoryRole.SCENE && kind == NoteSyncKind.PRESENT && base != null && !base.blank && !clearing && !(severeShrink && baseHoldsContent)) {
            // Every scene upload keeps every paragraph of the server's copy (deleted ones as tombstones).
            val check = checkStoryUpload(entry, base, raw, syncKeys, active)
            if (check is StoryCheck.Merge) return rewriteStory(entry, check.bytes, depth, table, syncKeys, active, currentHost)
        }
        if (severeShrink && baseHoldsContent && !clearing && storyShrinkable && base != null) {
            // A cut the writer made is uploaded; a file that lost paragraphs is merged first.
            when (val check = checkStoryUpload(entry, base, raw, syncKeys, active)) {
                is StoryCheck.Merge -> return rewriteStory(entry, check.bytes, depth, table, syncKeys, active, currentHost)
                is StoryCheck.Guard -> return restoreInstead(entry, base, raw, table, syncKeys, active, currentHost)
                is StoryCheck.Cut -> storyClear = true
                is StoryCheck.Stale -> Unit
            }
        } else if ((kind == NoteSyncKind.BLANK || (severeShrink && !cut)) && baseHoldsContent && !clearing) {
            log("warn", "“${entry.path}” is empty and was not uploaded over the copy already on the server.", "empty-not-uploaded", entry.path)
            return restoreInstead(entry, base!!, raw, table, syncKeys, active, currentHost, depth = depth)
        }
        val id = base?.id ?: fileIdFor(syncKeys, entry.path)
        val meta = encryptMeta(syncKeys, id, SyncFileMeta(entry.path, entry.mtimeMs, bytes.size.toLong(), hash))
        val blob by lazy { encryptBytes(syncKeys, id, bytes) }
        val blank = kind == NoteSyncKind.BLANK
        var sentBase = base?.revision ?: 0L
        var recreating = false
        while (true) {
            try {
                phase = "upload"
                val revision = sendBody(
                    entry.path, id, sentBase, meta, BytesUploadPlain(bytes), hash, identity, here, { blob }, blank, (clearing && blank) || storyClear || (cut && base != null && raw.size < base.size && (!previewCut || sentBase == base.revision)) || movedAside == MovedAside.KEPT,
                    syncKeys, active, table,
                )
                cleared.remove(entry.path)
                editUploaded(table, entry.path, edits, goneSeen)
                rememberStoryBase(entry.path, revision, bytes)
                keepMetaBase(table, entry.path, revision, hash, bytes)
                keepNoteBase(entry.path, id, revision, hash, bytes, syncKeys, currentHost)
                table.files[entry.path] = LocalBase(id, revision, hash, entry.size, entry.mtimeMs, identity, blank, here)
                if (recreating) log("info", "“${entry.path}” had been deleted on the server. The copy on this device was uploaded again.", "uploaded-again", entry.path)
                return "uploaded"
            } catch (_: PlainChanged) {
                return "skipped"
            } catch (error: SyncApiError) {
                if (error.serverFull) {
                    log("warn", "“${entry.path}” was not uploaded, the server is full: ${error.message}", "server-full", entry.path)
                    uploadProblem(entry, FileSyncProblem.SERVER_FULL, error.message.orEmpty())
                    return "skipped"
                }
                if (error.status == 507) {
                    log("error", "“${entry.path}” does not fit in the account: ${error.message}", "quota", entry.path)
                    uploadProblem(entry, FileSyncProblem.QUOTA, error.message.orEmpty())
                    return "skipped"
                }
                if (error.tooLarge) {
                    // The server or its proxy refused the body (Cloudflare answers > 100 MB with its own HTML 413). The
                    // local file and its base stay as they are; this version is not sent again, so no retry loop.
                    refusedTooLarge[entry.path] = entry.size to entry.mtimeMs
                    diagnostic("sync upload refused status=413 bytes=${bytes.size + SYNC_ENCRYPTION_OVERHEAD_BYTES}")
                    log("error", syncFilesTooLargeMessage(listOf(entry.path)), "too-large", entry.path)
                    return "skipped"
                }
                if (!error.conflict) throw error
                // The pull cursor may already be past the entry that caused this 409
                // (an old tombstone, a skipped entry, or the same revision for a
                // guard refusal). Resolve it here, or the same 409 repeats every cycle.
                val remote = error.entry?.let { if (it.id.isEmpty()) it.copy(id = id) else it }
                    ?.takeIf { it.id == id }
                    ?: return "conflict"
                if (!decide && !remote.deleted) return "skipped"
                // Refused again with the flag: the server's version is another one by now. Nothing more is claimed.
                val flagged = movedAside == MovedAside.KEPT
                if (flagged) movedAside = MovedAside.GUARD
                // The other note's move was sent before the list was there: the name is a deleted one, and that note is on the server.
                if (!flagged && remote.deleted && error.reason == "guard" && kind == NoteSyncKind.PRESENT && isListArchivePath(entry.path) &&
                    isListAfterMove(entry.path, raw, table, currentHost)
                ) {
                    movedAside = MovedAside.KEPT
                    sentBase = remote.revision
                    continue
                }
                val guard = !remote.deleted && (error.reason == "guard" || (error.reason == null && remote.revision == sentBase))
                if (guard && storyShrinkable && base != null && !storyClear) {
                    // The server's guard counts encrypted bytes; check the story file the same way.
                    when (val check = checkStoryUpload(entry, base.copy(revision = remote.revision), raw, syncKeys, active)) {
                        is StoryCheck.Merge -> return rewriteStory(entry, check.bytes, depth, table, syncKeys, active, currentHost)
                        is StoryCheck.Cut -> { storyClear = true; continue }
                        else -> Unit
                    }
                }
                when {
                    guard -> return keepBothOnFailure(entry.path) {
                        // Never send this body again. The local bytes become a conflict copy and the server copy returns.
                        restoreInstead(entry, base ?: LocalBase(id, remote.revision, "", 0L, 0L), raw, table, syncKeys, active, currentHost, refused = true, depth = depth)
                    }
                    remote.deleted && !blank && !recreating -> {
                        // A tombstone holds no content, so recreating on top of it overwrites nothing. Once per cycle.
                        recreating = true
                        sentBase = remote.revision
                    }
                    remote.deleted -> {
                        // A blank file does not bring a deleted note back. Track it at the tombstone so it is
                        // uploaded only once it has content. A second tombstone in one cycle waits for the next.
                        table.files[entry.path] = if (blank) {
                            LocalBase(id, remote.revision, hash, entry.size, entry.mtimeMs, identity, true, here)
                        } else {
                            LocalBase(id, remote.revision, "", 0L, 0L)
                        }
                        return "conflict"
                    }
                    else -> {
                        val outcome = applyRejected(remote, table, syncKeys, active, currentHost)
                        if ((storyRole != null || metaSyncPolicy(entry.path) != null) && depth == 0 && table.files[entry.path]?.revision == remote.revision && table.files[entry.path]?.mtimeMs == 0L) {
                            // A story or `.fanotes/` data file was merged with the newer version: upload the merge in this cycle.
                            val fresh = currentHost.scan().firstOrNull { it.path == entry.path }
                            if (fresh != null) return if (uploadPath(fresh, table, syncKeys, active, currentHost, depth + 1) == "uploaded") "uploaded" else "conflict"
                        }
                        return outcome
                    }
                }
            }
        }
    }

    /**
     * Applies the server's current entry from a 409 right away, like a pulled change:
     * an unchanged local file adopts it, a changed one becomes a conflict copy first.
     * The pull cursor is not consulted, so an entry below it is not lost.
     */
    private suspend fun applyRejected(
        remote: SyncRemoteEntry,
        table: EngineState,
        syncKeys: SyncKeys,
        active: SyncSession,
        currentHost: SyncHost,
    ): String = keepBothOnFailure(null) {
        val idIndex = table.files.map { (filePath, item) -> item.id to filePath }.toMap(linkedMapOf())
        val result = applyRemote(remote, idIndex, syncKeys, currentHost, active, table, rejected = true)
        when (result.result) {
            "skipped", "waits" -> rememberSkip(table, remote)
            "deferred" -> Unit
            else -> forgetSkip(table, remote.id)
        }
        val path = result.path
        if (path != null && (result.result == "written" || result.result == "conflict")) options.onApplied(listOf(path), emptyList())
        if (path != null && result.result == "removed") options.onApplied(emptyList(), listOf(path))
        // A `.fanotes/` data file settled without a copy (merged, or the newer one taken) is not a conflict.
        if (path != null && result.result == "written" && metaSyncPolicy(path) != null) "resolved" else "conflict"
    }

    /**
     * A 409 that cannot be resolved now (damaged download, unreadable remote note)
     * leaves both copies as they are and lets the rest of the push continue.
     */
    private suspend fun keepBothOnFailure(path: String?, block: suspend () -> String): String = try {
        block()
    } catch (error: kotlinx.coroutines.CancellationException) {
        throw error
    } catch (error: SyncApiError) {
        throw error
    } catch (error: SyncDocumentLimitException) {
        throw error
    } catch (error: JsonLimitException) {
        throw error
    } catch (error: Exception) {
        val subject = path?.let { "“$it”" } ?: "A note"
        log("warn", "$subject changed on the server, but that copy could not be applied (${error.message ?: "unknown"}). The local copy stays.", "not-applied", path, safeLogToken(error.javaClass.simpleName))
        "conflict"
    }

    private suspend fun restoreInstead(
        entry: SyncScanEntry,
        base: LocalBase,
        localBytes: ByteArray,
        table: EngineState,
        syncKeys: SyncKeys,
        active: SyncSession,
        currentHost: SyncHost,
        refused: Boolean = false,
        depth: Int = 0,
    ): String {
        val download = when (val response = api.download(active, base.id, base.size)) {
            is DownloadResult.Deleted -> return "conflict"
            is DownloadResult.Blob -> response
        }
        if (sha256Hex(download.bytes) != download.sha256) return "skipped"
        val plain = decryptBytes(syncKeys, base.id, download.bytes)
        if (noteSyncKind(entry.path, plain) != NoteSyncKind.PRESENT) {
            val identity = identitySyncBytes(entry.path, localBytes)?.let { sha256Hex(it) }.orEmpty()
            table.files[entry.path] = base.copy(size = entry.size, mtimeMs = entry.mtimeMs, contentSha256 = identity, blank = true, created = dateHere(entry.path, localBytes))
            return "skipped"
        }
        if (pathBusy(entry.path)) return "skipped"
        val goneSeen = goneCounts[entry.path]
        // A save made during the download is newer than the bytes this restore decided on: the next scan looks again.
        if (changedSince(entry.path, localBytes, currentHost)) return "skipped"
        // A task list or calendar the app wrote anew after the user trashed or renamed the old one: its entries join the
        // server's. Only when that is not certain are both kept as files, also when most tasks are marked as deleted: the
        // size guard would hold that list back again on every sync, and the other devices would never hear of it.
        // A joined list that is refused all the same is not joined again: the copy below settles it.
        // A damaged list joins nothing: what is damaged would be in the joined one as well, and it would be put back again without end.
        managedKindOfPath(entry.path)?.takeIf { depth == 0 && noteSyncKind(entry.path, localBytes) != NoteSyncKind.UNREADABLE }?.let { kind ->
            val stored = loadNoteBase(entry.path, base, syncKeys, currentHost)
            val anew = listWrittenAnew(table, kind, entry.path, base, stored, localBytes)
            // The list both devices had, only shorter: what is missing was deleted from it, as long as the guard lets the result through.
            val merged = if (anew || stored == null) null else mergeList(kind, entry.path, base, stored, localBytes, plain)?.takeUnless { shrunkSeverely(plain.size.toLong(), it.size) }
            val united = merged ?: takeListInto(kind, entry.path, localBytes, plain, options.now())?.takeUnless { shrunkSeverely(plain.size.toLong(), it.size) }
            // Entries that come back although they were perhaps deleted: the short list stays as a copy.
            val copy = merged == null && !anew && lacksRowsOf(localBytes, plain, entry.path)
            if (united != null) return restoreListWith(entry, base, localBytes, plain, united, copy, goneSeen, download.revision, table, syncKeys, active, currentHost, depth)
        }
        val at = java.time.Instant.ofEpochMilli(options.now())
        // Of a file with nothing but zeros in it there is nothing to keep.
        val copyPath = if (isOnlyZeros(localBytes)) null else freeConflictCopyPath(entry.path, at, currentHost)
        if (copyPath != null) currentHost.write(copyPath, localBytes, at.toEpochMilli())
        val stat = currentHost.writeIfUnchanged(entry.path, plain, at.toEpochMilli(), sha256Hex(localBytes))
        if (stat == null) {
            if (copyPath != null) runCatching { currentHost.remove(copyPath) }
            return "skipped"
        }
        val conflict = copyPath?.let { SyncConflict(entry.path, it, isoNow(at.toEpochMilli())) }
        if (conflict != null) table.conflicts.add(conflict)
        if (table.conflicts.size > 50) table.conflicts.removeAt(0)
        if (conflict == null) {
            log("warn", "“${entry.path}” held nothing but zeros here, as after a power cut. The server copy was restored.", "restored", entry.path, "zeros")
        } else if (refused) {
            log("warn", "The server refused “${entry.path}” because it is empty or much shorter than the copy there. The local copy is now “$copyPath”, and the server copy was restored.", "conflict", entry.path, "refused-short")
        } else {
            log("warn", "“${entry.path}” was empty locally. That copy is now “$copyPath”, and the server copy was kept.", "conflict", entry.path, "was-empty")
        }
        if (conflict != null) options.onConflict(conflict)
        publish(state.value.copy(conflicts = table.conflicts.toList()))
        val identity = identitySyncBytes(entry.path, plain)?.let { sha256Hex(it) }.orEmpty()
        // The file now holds the downloaded revision, so that is the base the next upload names.
        table.files[entry.path] = base.copy(revision = download.revision, sha256 = sha256Hex(plain), size = stat.size, mtimeMs = stat.mtimeMs, contentSha256 = identity, blank = false, created = dateHere(entry.path, plain))
        options.onApplied(listOf(entry.path), emptyList())
        return if (copyPath == null) "resolved" else "conflict"
    }

    /** Whether the server's guard refuses a file of [now] bytes over one of [before]: it counts the encrypted sizes (sync-api.mjs). */
    private fun shrunkSeverely(before: Long, now: Int): Boolean {
        val (old, new) = before + SYNC_ENCRYPTION_OVERHEAD_BYTES to now + SYNC_ENCRYPTION_OVERHEAD_BYTES
        return old >= SHRINK_GUARD_BYTES && (new <= 1024 || new * 4 < old)
    }

    /**
     * Whether the user trashed or renamed the list at [path] and wrote a new one there: the mark of that is still open, and the list
     * passes [isListWrittenAnew] against [stored], what [loadNoteBase] gave for [base].
     */
    private fun listWrittenAnew(table: EngineState, kind: ManagedKind, path: String, base: LocalBase?, stored: ByteArray?, local: ByteArray): Boolean {
        if (!isPendingDelete(table, path)) return false
        val common = if (stored == null || !ch.fasrv.fanotes.vault.isFanotePath(path)) stored
        else parseFanoteBase(stored, base!!.sha256)?.texts?.get(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD)
        return isListWrittenAnew(kind, path, common, local) == true
    }

    private fun mergeList(kind: ManagedKind, path: String, base: LocalBase?, stored: ByteArray?, local: ByteArray, server: ByteArray): ByteArray? =
        if (ch.fasrv.fanotes.vault.isFanotePath(path)) mergeManagedFanote(kind, stored?.let { parseFanoteBase(it, base!!.sha256) }, local, server, options.now())
        else mergeManagedNote(kind, stored, local, server)

    /** Puts [united] in place of the short list: [server], the version there, with the entries of the local one, which go up at once. */
    private suspend fun restoreListWith(
        entry: SyncScanEntry,
        base: LocalBase,
        localBytes: ByteArray,
        server: ByteArray,
        united: ByteArray,
        /** The short list stays beside it as a copy. */
        keepShort: Boolean,
        goneSeen: Int?,
        revision: Long,
        table: EngineState,
        syncKeys: SyncKeys,
        active: SyncSession,
        currentHost: SyncHost,
        depth: Int,
    ): String {
        val path = entry.path
        val at = java.time.Instant.ofEpochMilli(options.now())
        val copyPath = if (keepShort) freeConflictCopyPath(path, at, currentHost) else null
        if (copyPath != null) currentHost.write(copyPath, localBytes, at.toEpochMilli())
        val stat = currentHost.writeIfUnchanged(path, united, options.now(), sha256Hex(localBytes))
        if (stat == null) {
            if (copyPath != null) runCatching { currentHost.remove(copyPath) }
            return "skipped"
        }
        if (copyPath != null) {
            val conflict = SyncConflict(path, copyPath, isoNow(at.toEpochMilli()))
            table.conflicts.add(conflict)
            if (table.conflicts.size > 50) table.conflicts.removeAt(0)
            log("warn", "“$path” is much shorter than the copy on the server, whose entries came back. The short list is now “$copyPath”.", "conflict", path)
            options.onConflict(conflict)
            publish(state.value.copy(conflicts = table.conflicts.toList()))
        }
        val sha = sha256Hex(server)
        val identity = identitySyncBytes(path, server)?.let { sha256Hex(it) }.orEmpty()
        listSettled(table, path, goneSeen)
        val more = united !== server
        // With entries of its own: the server's size and no mtime, so the push sees the list as changed.
        table.files[path] = LocalBase(base.id, revision, sha, if (more) server.size.toLong() else stat.size, if (more) 0L else stat.mtimeMs, identity, false)
        keepNoteBase(path, base.id, revision, sha, server, syncKeys, currentHost)
        if (more) log("info", "The entries of the new list “$path” were added to the list on the server.", "merged", path)
        else log("info", "“$path” was restored from the server; the short copy here held nothing else.", "restored", path)
        options.onApplied(listOf(path), emptyList())
        val result = if (copyPath != null) "conflict" else "written"
        if (!more || depth > 0) return result
        val fresh = currentHost.scan().firstOrNull { it.path == path } ?: return result
        return uploadPath(fresh, table, syncKeys, active, currentHost, depth + 1).let { if (copyPath != null) result else it }
    }

    private suspend fun deletePath(path: String, table: EngineState, active: SyncSession): String {
        val base = table.files[path] ?: return "skipped"
        return try {
            api.remove(active, base.id, base.revision)
            table.files.remove(path)
            host?.let { dropNoteBase(base.id, it) }
            "deleted"
        } catch (error: SyncApiError) {
            if (error.conflict) {
                val remote = error.entry?.let { if (it.id.isEmpty()) it.copy(id = base.id) else it }?.takeIf { it.id == base.id }
                val syncKeys = keys
                val currentHost = host
                if (remote != null && syncKeys != null && currentHost != null) {
                    // A newer remote edit wins over the local delete, even when it is below the pull cursor.
                    applyRejected(remote, table, syncKeys, active, currentHost)
                }
                "conflict"
            } else {
                throw error
            }
        }
    }

    /**
     * The account's version of the task list or calendar at [path] is the common one now: what the user takes out from here on is a
     * deletion. The mark of an earlier trash or rename must not call the list a new one any more. Only after the write or the upload
     * went through. [goneSeen] is [goneCounts] from before the file was read: a mark that came since stays, the list is gone again.
     */
    private fun listSettled(table: EngineState, path: String, goneSeen: Int?) {
        if (managedKindOfPath(path) != null && goneCounts[path] == goneSeen) table.pendingDeletes.remove(path)
    }

    private fun isPendingDelete(table: EngineState, path: String) =
        table.pendingDeletes.any { prefix -> path == prefix || path.startsWith("$prefix/") }

    /** False when the list is full: the caller keeps the cursor before [entry], so the server lists it again. Nothing is dropped. */
    private fun rememberSkip(table: EngineState, entry: SyncRemoteEntry): Boolean {
        if (entry.id.isEmpty()) return true
        val known = table.skipped.any { it.id == entry.id }
        if (!known && table.skipped.size >= SKIP_LIST_LIMIT) return false
        table.largeWaiting.remove(entry.id)
        table.skipped.removeAll { it.id == entry.id }
        table.skipped += entry
        return true
    }

    /**
     * Keeps [entry] on [EngineState.largeWaiting] until its background download put it in place. False when the list is
     * full ([SyncEngineOptions.largeWaitingLimit]): the caller holds the cursor before it, and the lane lets it go.
     */
    private fun rememberLarge(table: EngineState, entry: SyncRemoteEntry): Boolean {
        if (entry.id.isEmpty()) return true
        if (entry.id !in table.largeWaiting && table.largeWaiting.size >= options.largeWaitingLimit) {
            if (backgroundQueue[entry.id]?.revision == entry.revision) {
                backgroundQueue.remove(entry.id)
                publish(state.value.copy(backgroundDownloads = backgroundQueue.size))
            }
            return false
        }
        table.skipped.removeAll { it.id == entry.id }
        table.largeWaiting[entry.id] = entry
        return true
    }

    private fun forgetSkip(table: EngineState, id: String) {
        waitingPaths.remove(id)
        table.skipped.removeAll { it.id == id }
        table.largeWaiting.remove(id)
        retries.remove(id)
        if (backgroundQueue.remove(id) != null) publish(state.value.copy(backgroundDownloads = backgroundQueue.size))
    }

    /** File id -> failures in a row and when it may be tried again ([SKIP_RETRY_BACKOFF_MS]). */
    private val retries = HashMap<String, Pair<Int, Long>>()

    private fun retryDue(id: String, now: Long): Boolean = (retries[id]?.second ?: 0L) <= now

    private fun retryLater(id: String) {
        val failures = (retries[id]?.first ?: 0) + 1
        val steps = options.skipRetryBackoffMs
        val wait = steps.getOrNull(failures - 1) ?: steps.lastOrNull() ?: 0L
        retries[id] = failures to options.now() + wait
    }

    private suspend fun restoreVanished(path: String, table: EngineState, syncKeys: SyncKeys, active: SyncSession, currentHost: SyncHost) {
        val base = table.files[path] ?: return
        // A listing can miss a file (a storage-provider hiccup). If it still reads, it is
        // not gone, and writing the server copy over it could lose a newer local edit.
        if (stillReadable(path, currentHost) || takenAway(table, path)) return
        val cipherBytes = base.size + SYNC_ENCRYPTION_OVERHEAD_BYTES
        if (takesBackgroundDownload(path, cipherBytes, currentHost)) {
            // Brought back in the background, streamed to disk, like a large pulled file.
            queueBackgroundDownload(BackgroundDownload(base.id, base.revision, cipherBytes, path, base.sha256, null, restore = true))
            return
        }
        // A restore that failed waits like a skipped file, instead of being downloaded again on every cycle.
        if (!retryDue(base.id, options.now())) return
        try {
            when (val download = api.download(active, base.id, base.size)) {
                is DownloadResult.Deleted -> table.files.remove(path)
                is DownloadResult.Blob -> {
                    if (sha256Hex(download.bytes) != download.sha256) return
                    val plain = decryptBytes(syncKeys, base.id, download.bytes)
                    // The download took a while: the user may have renamed or deleted it by now.
                    if (pathBusy(path) || takenAway(table, path)) return
                    // Only where there still is no file.
                    val stat = currentHost.writeIfUnchanged(path, plain, options.now(), null) ?: return
                    if (takenAway(table, path)) {
                        // Taken away between the look and the write: exactly these bytes go again. The account still has them.
                        currentHost.removeIfUnchanged(path, sha256Hex(plain))
                        return
                    }
                    val identity = identitySyncBytes(path, plain)?.let { sha256Hex(it) }.orEmpty()
                    table.files[path] = base.copy(
                        revision = download.revision,
                        sha256 = sha256Hex(plain),
                        size = stat.size,
                        mtimeMs = stat.mtimeMs,
                        contentSha256 = identity,
                        blank = false,
                        created = dateHere(path, plain),
                    )
                    retries.remove(base.id)
                }
            }
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            // Leave the tracking entry. Do not upload and do not tombstone.
            retryLater(base.id)
        }
    }

    // ---- Large files in the background ----------------------------------------------------------------------------

    /** A large file waiting for its background download: a pulled entry, or a tracked file that vanished here. */
    private data class BackgroundDownload(
        val id: String,
        val revision: Long,
        /** Ciphertext bytes. */
        val size: Long,
        val path: String,
        /** SHA-256 of the plain bytes the change list (or the tracked base) names. */
        val plainSha256: String,
        /** SHA-256 of the ciphertext the change list names; null for a restore. */
        val cipherSha256: String?,
        val restore: Boolean,
    )

    /** File id -> path of the files the server has and this device still waits for (skipped, or a large download). */
    private val waitingPaths = java.util.concurrent.ConcurrentHashMap<String, String>()

    /**
     * The vault paths that are on their way here, from any thread. A note whose files may be among them is not renamed, shared
     * or converted as if it knew them all (FANOTE_FORMAT.md 11.3 step 1). After a restart they are known from the stored
     * entries at once, before the first pull ([recallWaiting]).
     */
    fun awaitedPaths(): Collection<String> = (comingPaths.values + waitingPaths.values).distinct()

    /** File id -> path of the notes and PDFs the running pull has listed and not written yet, from before its first write (11.6). */
    private val comingPaths = java.util.concurrent.ConcurrentHashMap<String, String>()

    /**
     * The paths of the entries a stored state still waits for, read from their encrypted names: nothing new in the state,
     * so an older build reads it, and one that wrote it in between loses nothing of this.
     */
    private fun recallWaiting(table: EngineState) {
        val syncKeys = keys ?: return
        for (entry in table.skipped + table.largeWaiting.values) {
            val meta = entry.meta.takeUnless { entry.deleted } ?: continue
            val path = runCatching { decryptMeta(syncKeys, entry.id, meta).path }.getOrNull() ?: continue
            if (acceptsPath(path)) waitingPaths[entry.id] = path
        }
    }

    /** By file id. Rebuilt by the pulls after a restart (the entries stay on [EngineState.largeWaiting] until they are in place). */
    private val backgroundQueue = LinkedHashMap<String, BackgroundDownload>()

    /** File id -> revision the background lane handed back to the in-memory path (the local copy changed too). */
    private val declinedBackground = HashMap<String, Long>()
    private var backgroundJob: Job? = null
    private var spaceWarned = false

    private fun takesBackgroundDownload(path: String, cipherBytes: Long, currentHost: SyncHost, id: String? = null, revision: Long? = null): Boolean {
        if (cipherBytes <= options.largeDownloadBytes || !currentHost.streams) return false
        if (options.downloadDirectory() == null) return false
        // Notes the cycle merges or checks as documents keep the in-memory path.
        if (isFamdSyncPath(path) || metaSyncPolicy(path) != null || storyRoleOf(path) != null) return false
        if (ch.fasrv.fanotes.vault.isManagedNotePath(path, HOMEWORK_NOTE_PATH)) return false
        if (id != null && revision != null && declinedBackground[id] == revision) return false
        return true
    }

    private fun queueBackgroundDownload(item: BackgroundDownload) {
        if (!SAFE_FILE_ID.matches(item.id)) return
        val current = backgroundQueue[item.id]
        if (current != null && current.revision >= item.revision) return
        backgroundQueue[item.id] = item
        waitingPaths[item.id] = item.path
        publish(state.value.copy(backgroundDownloads = backgroundQueue.size))
    }

    /** Starts the background downloads after a finished cycle (one at a time, smallest first), unless they run already. */
    private fun startBackgroundDownloads() {
        if (backgroundJob?.isActive == true || backgroundQueue.isEmpty() || session == null || disposed || leaving) return
        backgroundJob = scope.launch { runBackgroundDownloads() }
    }

    /** Waits (at most [timeoutMs]) for the background downloads of this process; a background job lets them finish. */
    suspend fun awaitBackgroundDownloads(timeoutMs: Long) {
        val job = onEngine { backgroundJob } ?: return
        kotlinx.coroutines.withTimeoutOrNull(timeoutMs) { job.join() }
    }

    private suspend fun stopBackgroundDownloads(join: Boolean) {
        val job = backgroundJob ?: return
        backgroundJob = null
        if (join && job !== kotlin.coroutines.coroutineContext[Job]) job.cancelAndJoin() else job.cancel()
    }

    private suspend fun runBackgroundDownloads() {
        val active = session ?: return
        val table = engineState ?: return
        val syncKeys = keys ?: return
        val currentHost = host ?: return
        val directory = options.downloadDirectory() ?: return
        var announced = false
        try {
            while (true) {
                if (session !== active || engineState !== table || disposed || leaving) return
                val now = options.now()
                val next = backgroundQueue.values.filter { retryDue(it.id, now) }.minByOrNull { it.size } ?: return
                if (!announced) {
                    announced = true
                    val count = backgroundQueue.size
                    log("info", if (count == 1) "1 large file is downloaded in the background." else "$count large files are downloaded in the background.")
                }
                val outcome = try {
                    downloadInBackground(next, active, table, syncKeys, currentHost, directory)
                } catch (error: kotlinx.coroutines.CancellationException) {
                    throw error
                } catch (error: SyncApiError) {
                    // A sign-in that ended, or a client the account no longer accepts: the next cycle reports it.
                    if (error.unauthorized || error.upgradeRequired) return
                    diagnostic("sync background download failed status=${error.status} transient=${if (error.transient) 1 else 0}")
                    "retry"
                } catch (_: SyncDecryptFailed) {
                    diagnostic("sync background download failed reason=decrypt")
                    "failed"
                } catch (error: LocalVaultIoFailure) {
                    diagnostic("sync background download failed reason=local")
                    "retry"
                } catch (error: OutOfMemoryError) {
                    diagnostic("sync background download failed reason=oom")
                    "retry"
                } catch (error: Exception) {
                    diagnostic("sync background download failed class=${safeLogToken(error.javaClass.simpleName)}")
                    if (isNetworkCause(error)) "retry" else "failed"
                }
                when (outcome) {
                    "done", "dropped" -> {
                        backgroundQueue.remove(next.id)
                        forgetAwaited(table, next)
                        sweepDownloads()
                    }
                    "declined" -> {
                        // The local copy changed as well: the cycle's in-memory path settles it (merge or keep both).
                        declinedBackground[next.id] = next.revision
                        backgroundQueue.remove(next.id)
                        // A vanished file that is here again waits for nothing; a new entry is the cycle's to settle.
                        if (next.restore) forgetAwaited(table, next)
                        retries.remove(next.id)
                        sweepDownloads()
                    }
                    "busy" -> retries[next.id] = (retries[next.id]?.first ?: 0) to options.now() + LOCAL_DEBOUNCE_MS * 4
                    "failed" -> {
                        retryLater(next.id)
                        log("warn", "“${next.path}” could not be taken from the server. It is tried again later.", "not-downloaded", next.path, "background")
                    }
                    else -> retryLater(next.id)
                }
                publish(state.value.copy(backgroundDownloads = backgroundQueue.size))
            }
        } finally {
            if (backgroundJob === kotlin.coroutines.coroutineContext[Job]) backgroundJob = null
            publish(state.value.copy(backgroundDownloads = backgroundQueue.size))
        }
    }

    /** A download that left the lane is not on its way any more, unless a list still holds the entry. */
    private fun forgetAwaited(table: EngineState, item: BackgroundDownload) {
        if (item.id !in table.largeWaiting && table.skipped.none { it.id == item.id }) waitingPaths.remove(item.id)
    }

    /** The entry is still the one to bring here: not superseded by a newer pull, not settled another way. */
    private fun backgroundStillWanted(item: BackgroundDownload, table: EngineState): Boolean {
        if (backgroundQueue[item.id] != item) return false
        if (!acceptsPath(item.path)) return false
        val base = table.files[item.path]
        return if (item.restore) {
            base != null && base.id == item.id && base.revision == item.revision
        } else {
            table.largeWaiting[item.id]?.revision == item.revision &&
                !(base != null && base.id == item.id && base.revision >= item.revision)
        }
    }

    /** SHA-256 and size of the local file, streamed; null when there is none. */
    private suspend fun localStreamHash(path: String, currentHost: SyncHost): Pair<String, Long>? = withContext(Dispatchers.IO) {
        val job = coroutineContext[Job]
        currentHost.openStream(path)?.use { ch.fasrv.fanotes.vault.streamSha256(CancellableInput(it, job)) }
    }

    private suspend fun fanoteFileIdentity(file: java.io.File): String? = withContext(Dispatchers.IO) {
        ch.fasrv.fanotes.fanote.ChannelFanoteSource(java.nio.channels.FileChannel.open(file.toPath(), java.nio.file.StandardOpenOption.READ)).use { source ->
            ch.fasrv.fanotes.famd.fanoteIdentityBytes(source)?.let { sha256Hex(it) }
        }
    }

    /**
     * One large file: the local copy is looked at first (the same file adopts the entry without a download; a copy
     * changed here goes back to the in-memory path, which merges or keeps both), then the ciphertext is streamed to
     * [directory] (continued with `Range` after an interruption), checked against its SHA-256, decrypted and
     * authenticated to a plain file, checked against the SHA-256 its metadata names, and only then moved into the
     * vault under the cycle lock. Nothing partial or unchecked ever reaches the vault.
     */
    private suspend fun downloadInBackground(
        item: BackgroundDownload,
        active: SyncSession,
        table: EngineState,
        syncKeys: SyncKeys,
        currentHost: SyncHost,
        directory: java.io.File,
    ): String {
        if (!backgroundStillWanted(item, table)) return "dropped"
        if (pathBusy(item.path) || item.path in unicodeTwins) return "busy"
        val fanote = ch.fasrv.fanotes.vault.isFanotePath(item.path)
        val local = localStreamHash(item.path, currentHost)
        if (local != null && !item.restore) {
            if (local.first == item.plainSha256) {
                // This device has the file already (the same bytes): no download.
                return cycleLock.withLock {
                    if (session !== active || engineState !== table || !backgroundStillWanted(item, table)) return@withLock "dropped"
                    if (localStreamHash(item.path, currentHost) != local) return@withLock "busy"
                    val identity = if (fanote) currentHost.openSource(item.path)?.use { source ->
                        withContext(Dispatchers.IO) { ch.fasrv.fanotes.famd.fanoteIdentityBytes(source) }?.let { sha256Hex(it) }
                    }.orEmpty() else item.plainSha256
                    val stat = currentHost.scan().firstOrNull { it.path == item.path }
                    table.files[item.path] = LocalBase(item.id, item.revision, item.plainSha256, local.second, stat?.mtimeMs ?: 0L, identity, false)
                    forgetSkip(table, item.id)
                    persistState()
                    "done"
                }
            }
            val base = table.files[item.path]
            val unchanged = base != null && base.id == item.id && (
                local.first == base.sha256 ||
                    (fanote && base.contentSha256.isNotEmpty() && currentHost.openSource(item.path)?.use { source ->
                        withContext(Dispatchers.IO) { ch.fasrv.fanotes.famd.fanoteIdentityBytes(source) }?.let { sha256Hex(it) }
                    } == base.contentSha256)
                )
            if (!unchanged) return "declined"
        } else if (local != null && currentHost.openStream(item.path)?.use { withContext(Dispatchers.IO) { isOnlyZeros(it) } } != true) {
            // A vanished file that is back: the next scan sees it.
            return "dropped"
        }
        directory.mkdirs()
        val free = directory.usableSpace
        // Room for the ciphertext (less what a kept part holds already) and the decrypted copy.
        val already = java.io.File(directory, "${item.id}.${item.revision}.part").length()
        if (free in 1 until item.size * 2 + BACKGROUND_SPACE_MARGIN_BYTES - already) {
            if (!spaceWarned) log("warn", "Not enough free storage to download “${item.path}”. It is tried again later.", "no-space", item.path)
            spaceWarned = true
            return "retry"
        }
        val part = java.io.File(directory, "${item.id}.${item.revision}.part")
        // The headers of a complete, checked part: a vault write that failed is tried again from it, without a download.
        val record = java.io.File(directory, "${item.id}.${item.revision}.done")
        // Leftovers of other revisions of this file are of no use.
        directory.listFiles()?.filter { it.name.startsWith("${item.id}.") && it.name != part.name && it.name != record.name }?.forEach { it.delete() }
        fun dropPart() {
            part.delete()
            record.delete()
        }
        val kept = readCompletePart(record, part)
        if (kept == null) record.delete()
        val download = kept ?: api.downloadToFile(active, item.id, item.revision, item.size, part)
        val blob = when (download) {
            is FileDownload.Deleted -> {
                // Deleted on the server: the pull of its tombstone settles the local copy.
                if (!item.restore) cycleLock.withLock { if (engineState === table) forgetLarge(table, item.id, item.revision) }
                return "dropped"
            }
            is FileDownload.Blob -> download
        }
        if (blob.revision < item.revision) {
            dropPart()
            return "retry"
        }
        val meta = try {
            decryptMeta(syncKeys, item.id, blob.meta)
        } catch (_: Exception) {
            dropPart()
            return "failed"
        }
        if (meta.path != item.path) {
            dropPart()
            return "failed"
        }
        val received = part.length()
        if (received < blob.size) return "retry" // Cut off: continued from here next time.
        val cipherHash = localFileHash(part)
        val listed = item.cipherSha256?.takeIf { blob.revision == item.revision }
        if (received != blob.size || cipherHash != blob.sha256 || (listed != null && listed != cipherHash)) {
            dropPart()
            return "failed"
        }
        if (kept == null) writePartRecord(record, blob)
        val plain = java.io.File(directory, "${item.id}.${blob.revision}.plain")
        try {
            val plainHash = try {
                withContext(Dispatchers.IO) {
                    val job = coroutineContext[Job]
                    java.io.FileOutputStream(plain).use { output ->
                        java.io.BufferedOutputStream(output, 64 * 1024).use { buffered ->
                            part.inputStream().use { input -> decryptStreaming(syncKeys, item.id, CancellableInput(input, job), received, buffered) }
                        }
                    }
                }
            } catch (error: SyncDecryptFailed) {
                // A part that does not authenticate is never tried again: the next attempt downloads anew.
                dropPart()
                throw error
            }
            if (plainHash != meta.sha256) {
                dropPart()
                return "failed"
            }
            // The part stays until the vault holds the file: a failed write (memory, storage) is tried again from it.
            val identity = if (fanote) {
                val kind = withContext(Dispatchers.IO) {
                    ch.fasrv.fanotes.fanote.ChannelFanoteSource(java.nio.channels.FileChannel.open(plain.toPath(), java.nio.file.StandardOpenOption.READ)).use {
                        ch.fasrv.fanotes.famd.fanoteSyncKind(it)
                    }
                }
                // An archive that does not read is never written over anything (the in-memory path refuses it too).
                if (kind == NoteSyncKind.UNREADABLE) {
                    dropPart()
                    return "failed"
                }
                if (kind == NoteSyncKind.BLANK && local != null) return "declined"
                fanoteFileIdentity(plain).orEmpty()
            } else {
                // What a power cut left on another device is no version of the file.
                if (withContext(Dispatchers.IO) { plain.inputStream().use { isOnlyZeros(it) } }) {
                    dropPart()
                    return "failed"
                }
                meta.sha256
            }
            val written = cycleLock.withLock {
                if (session !== active || engineState !== table || !backgroundStillWanted(item, table)) return@withLock false
                if (item.restore && takenAway(table, item.path)) return@withLock false
                if (pathBusy(item.path) || item.path in unicodeTwins) return@withLock null
                // The local file must be as it was looked at: a save since then is never replaced.
                if (localStreamHash(item.path, currentHost) != local) return@withLock null
                val stat = withContext(Dispatchers.IO) {
                    currentHost.writeVerifiedIfUnchanged(item.path, { plain.inputStream() }, plain.length(), meta.sha256, meta.mtimeMs.takeIf { it > 0 } ?: options.now(), local?.first)
                } ?: return@withLock null
                dropPart()
                table.files[item.path] = LocalBase(item.id, blob.revision, meta.sha256, stat.size, stat.mtimeMs, identity, false)
                forgetLarge(table, item.id, blob.revision)
                retries.remove(item.id)
                if (fanote && plain.length() <= MAX_FANOTE_MERGE_BYTES) {
                    // The version both devices now have, for a later merge (as the in-memory path keeps it).
                    try {
                        keepNoteBase(item.path, item.id, blob.revision, meta.sha256, withContext(Dispatchers.IO) { plain.readBytes() }, syncKeys, currentHost)
                    } catch (_: OutOfMemoryError) {
                        dropNoteBase(item.id, currentHost)
                    }
                }
                persistState()
                true
            } ?: return "busy"
            if (!written) return "dropped"
        } finally {
            plain.delete()
        }
        options.onApplied(listOf(item.path), emptyList())
        log("info", "“${item.path}” was downloaded (${syncByteLabel(item.size)}).", "downloaded", item.path)
        return "done"
    }

    /** The file is in place (or gone on the server) at [revision]: neither list waits for it any more. */
    private fun forgetLarge(table: EngineState, id: String, revision: Long) {
        table.skipped.removeAll { it.id == id && it.revision <= revision }
        if ((table.largeWaiting[id]?.revision ?: Long.MAX_VALUE) <= revision) table.largeWaiting.remove(id)
        if (id !in table.largeWaiting && table.skipped.none { it.id == id }) waitingPaths.remove(id)
    }

    /** A part the last attempt downloaded completely and checked, with its headers; null when there is none. */
    private fun readCompletePart(record: java.io.File, part: java.io.File): FileDownload.Blob? {
        if (!record.isFile || !part.isFile) return null
        val lines = runCatching { record.readLines() }.getOrNull() ?: return null
        if (lines.size != 4) return null
        val revision = lines[0].toLongOrNull() ?: return null
        val size = lines[2].toLongOrNull() ?: return null
        if (part.length() != size) return null
        return FileDownload.Blob(revision, lines[3], lines[1], resumedFrom = size, size = size)
    }

    private fun writePartRecord(record: java.io.File, blob: FileDownload.Blob) {
        runCatching { ch.fasrv.fanotes.vault.writeFileAtomically(record, "${blob.revision}\n${blob.sha256}\n${blob.size}\n${blob.meta}".toByteArray()) }
    }

    /**
     * Removes download files of ids no longer waiting (dropped, declined, settled by the cycle, another vault), so
     * large parts never pile up in the cache. One directory listing; called once per cycle and on a vault switch.
     */
    private fun sweepDownloads() {
        val directory = options.downloadDirectory() ?: return
        val files = directory.listFiles() ?: return
        val waiting = backgroundQueue.keys
        for (file in files) {
            if (file.name.substringBefore('.') !in waiting) file.delete()
        }
    }

    private suspend fun localFileHash(file: java.io.File): String = withContext(Dispatchers.IO) {
        val job = coroutineContext[Job]
        file.inputStream().use { ch.fasrv.fanotes.vault.streamSha256(CancellableInput(it, job)).first }
    }

    private suspend fun localSnapshot(path: String, currentHost: SyncHost): Snapshot? = try {
        if (isFamdSyncPath(path)) currentHost.scan().firstOrNull { it.path == path }?.let {
            requireSyncDocumentBudget(path, it.size)
        }
        val bytes = currentHost.read(path)
        val kind = noteSyncKind(path, bytes)
        if (kind == NoteSyncKind.UNREADABLE) {
            Snapshot(bytes, "", "", "", kind)
        } else {
            val identityBytes = identitySyncBytes(path, bytes)
            val canonical = canonicalSyncBytes(path, bytes)
            Snapshot(
                bytes,
                sha256Hex(canonical),
                sha256Hex(bytes),
                identityBytes?.let { sha256Hex(it) }.orEmpty(),
                if (identityBytes == null) NoteSyncKind.UNREADABLE else kind,
            )
        }
    } catch (error: JsonLimitException) {
        throw error
    } catch (error: SyncDocumentLimitException) {
        throw error
    } catch (_: NoSuchElementException) {
        null
    } catch (error: kotlinx.coroutines.CancellationException) {
        throw error
    } catch (_: Exception) {
        // Every host reports a missing file as NoSuchElementException. Anything else is a
        // failed read of a file that may hold unsynced edits; treating it as missing would
        // write the remote copy over it without a conflict copy.
        throw LocalReadFailed()
    }

    private fun inkHere(path: String, local: Snapshot, table: EngineState): InkHere {
        val base = table.files[path]
        val same = base != null && path !in table.replaced && !isPendingDelete(table, path) && local.kind != NoteSyncKind.UNREADABLE &&
            (local.sha256 == base.sha256 || local.rawSha256 == base.sha256 || base.contentSha256.isNotEmpty() && local.identity == base.contentSha256)
        val raw = sha256Hex(local.bytes)
        return InkHere(local.bytes, local.identity.ifEmpty { raw }, raw, !same)
    }

    private class LocalReadFailed : Exception("The local file could not be read.")

    /** A remote entry that cannot be applied now. [why] is a fixed word for diagnostics; no content. */
    private class RemoteEntryUnusable(val why: String, val path: String?) : Exception("Remote entry unusable: $why") {
        val label get() = when (why) {
            "damaged" -> "the download was damaged"
            "decrypt" -> "it could not be decrypted"
            "checksum" -> "its checksum did not match"
            "unreadable" -> "it could not be read as a note"
            "name" -> "its name is too long for this device; shorten it on the other device"
            "characters" -> "its name holds a character this folder cannot store (\" * : < > ? \\ |); rename it on the other device"
            "local" -> "the file of that name on this device is damaged or incomplete"
            "size" -> "it is too large for this device's memory right now"
            else -> "the server could not provide it"
        }
    }

    private suspend fun stillReadable(path: String, currentHost: SyncHost): Boolean = try {
        currentHost.read(path)
        true
    } catch (error: kotlinx.coroutines.CancellationException) {
        throw error
    } catch (_: NoSuchElementException) {
        false
    } catch (_: Exception) {
        // Present but unreadable: still not gone.
        true
    }

    /** [conflictCopyPath], numbered when a copy from the same minute already exists, so no copy is overwritten. */
    private suspend fun freeConflictCopyPath(path: String, at: java.time.Instant, currentHost: SyncHost): String {
        val first = conflictCopyPath(path, deviceInfo().first, at)
        if (!stillReadable(first, currentHost)) return first
        val name = path.substringAfterLast('/')
        val dot = name.lastIndexOf('.')
        val extension = if (dot > 0) name.substring(dot) else ""
        val stem = first.removeSuffix(extension).removeSuffix(")")
        for (number in 2..99) {
            val candidate = "$stem $number)$extension"
            if (!stillReadable(candidate, currentHost)) return candidate
        }
        return "$stem ${options.now()})$extension"
    }

    private data class Snapshot(val bytes: ByteArray, val sha256: String, val rawSha256: String, val identity: String, val kind: NoteSyncKind)

    /** Open in the editor with unsaved edits, being moved or deleted, or a write of it was cut off: nothing may act on it now. */
    private fun pathBusy(path: String) = options.isPathBusy(path) || leavingNow(path) || host?.unfinishedWrite(path) == true

    private fun acceptsPath(path: String) = isSyncablePath(
        path,
        SyncPathOptions(options.excludedPrefixes(), options.includeRecognitionModel(), options.includeHistory()),
    )

    private suspend fun signInWith(secrets: Secrets) {
        val current = host
        val id = vaultId ?: current?.vaultId()
        var former: FormerAccount? = null
        if (current != null && id != null) {
            val kept = current.readState(id)
            former = formerAccountOf(kept)
            // Signing in again to the account the kept bases belong to (after a session expired) resumes with them:
            // offline edits upload as edits and offline deletes stay deleted (B-16). Another account starts fresh.
            if (stateAccountId(kept) != secrets.accountId) current.writeState(id, null)
        }
        persistSecrets(secrets)
        adoptSecrets(secrets)
        val table = engineState
        if (former != null && former.accountId != secrets.accountId && table != null && table.foreignVault == null && vaultHoldsFiles()) {
            // Notes that synced with another account: nothing goes up (and nothing comes down into them) until the
            // user says they belong to this account. The desktop holds them the same way (engine.ts signInWith).
            table.foreignVault = former.label
            table.foreignAccountId = former.accountId
            persistState()
            publish(state.value.copy(foreignVault = former.label))
            log("warn", foreignVaultMessage(former.label), "foreign-vault")
        }
        schedule(0)
    }

    /** Whether the vault holds anything that would sync. A vault that cannot be listed counts as full. */
    private suspend fun vaultHoldsFiles(): Boolean {
        val current = host ?: return false
        return try {
            current.scan().any { acceptsPath(it.path) }
        } catch (_: Exception) {
            true
        }
    }

    /**
     * The user takes the notes on this device over into the account signed in now (they were last synced with
     * another account, see [SyncPublicState.foreignVault]): the hold ends and they sync with this account.
     */
    suspend fun adoptForeignVault() {
        onEngine {
            val table = engineState ?: return@onEngine
            if (table.foreignVault == null) return@onEngine
            table.foreignVault = null
            table.foreignAccountId = null
            persistState()
            publish(state.value.copy(foreignVault = null))
            log("info", "Die Notizen auf diesem Gerät gehören jetzt zu diesem Konto und werden synchronisiert.", "vault-adopted")
        }
        syncNow("manual")
    }

    private suspend fun adoptSecrets(secrets: Secrets) {
        val current = host ?: throw IllegalStateException("Sync is not attached.")
        val secret = fromBase64(secrets.vaultSecret)
        keys = deriveSyncKeys(secret)
        secret.fill(0)
        vaultSecretBase64 = secrets.vaultSecret
        session = SyncSession(secrets.accountId, secrets.deviceId, secrets.token, secrets.expiresAt, secrets.email)
        vaultId = vaultId ?: current.vaultId()
        engineState = parseState(current.readState(vaultId!!), secrets.accountId).also(::adoptTooLarge).also(::adoptLargeWaiting).also(::recallWaiting)
        publish(
            state.value.copy(
                status = SyncStatus.IDLE,
                account = SyncAccount(secrets.email, secrets.accountId, secrets.deviceId),
                vaultId = vaultId,
                lastSyncAt = engineState?.lastSyncAt,
                conflicts = engineState?.conflicts?.toList() ?: emptyList(),
                error = null,
                trackedFiles = engineState?.files?.size ?: 0,
                foreignVault = engineState?.foreignVault,
            ),
        )
    }

    /** [keepState]: the vault's bases, cursor and pending deletes stay for a sign-in to the same account. */
    private suspend fun forgetSession(keepState: Boolean = false) {
        stopBackgroundDownloads(join = false)
        backgroundQueue.clear()
        waitingPaths.clear()
        declinedBackground.clear()
        retries.clear()
        spaceWarned = false
        // Parts of large downloads are encrypted with this account's key; they go with it (a sign-in that only
        // expired keeps them, to continue).
        if (!keepState) runCatching { options.downloadDirectory()?.listFiles()?.forEach { it.delete() } }
        refusedTooLarge.clear()
        unicodeTwins = emptyMap()
        needsChunks.clear()
        failureStreak = 0
        failingSince = 0L
        // An account that never took these notes over (the hold was not lifted) leaves them with their owner.
        val held = engineState?.takeIf { it.foreignVault != null && it.foreignAccountId != null }
        val former = if (held != null) FormerAccount(held.foreignAccountId!!, held.foreignVault!!) else session?.let { FormerAccount(it.accountId, it.email) }
        // The remembered merge bases are note content sealed with this session's key: they go with it.
        if (!keepState) host?.let { current -> engineState?.files?.values?.toList()?.forEach { dropNoteBase(it.id, current) } }
        keptNoteBases.clear()
        session = null
        keys = null
        vaultSecretBase64 = null
        engineState = null
        val runningTimer = timer
        timer = null
        if (runningTimer != null && runningTimer != kotlin.coroutines.coroutineContext[Job]) runningTimer.cancel()
        persistSecrets(null)
        val current = host
        val id = vaultId
        // The state goes; what stays is which account these notes synced with, so the next sign-in with another
        // account does not upload them there without asking (the desktop writes the same marker).
        if (current != null && id != null && !keepState) current.writeState(id, former?.let { encodeSignedOutMarker(it) })
        publish(SyncPublicState(status = SyncStatus.SIGNED_OUT, vaultId = id, log = state.value.log))
    }

    private suspend fun handleUnauthorized() {
        val reason = "This sign-in expired or was ended from another device."
        // Only the session ends: nothing about the vault changed on the server (B-16).
        forgetSession(keepState = true)
        publish(state.value.copy(error = reason))
        log("warn", reason, "session-ended")
        options.onSignedOut(reason)
    }

    /** Cancels a pending timer delay, never a cycle that is already running. */
    private fun cancelTimer() {
        val current = timer
        if (current != null && current !== cycleJob) current.cancel()
    }

    private fun schedule(delay: Long) {
        if (memoryPaused || memoryCooling) return
        if (disposed || session == null) return
        // Paused while a cycle was running: the cycle finishes, but it does not re-arm the timer.
        if (autoPaused && delay > 0L) return
        cancelTimer()
        timer = scope.launch {
            if (delay > 0) delay(delay)
            if (!disposed && (options.automatic() || delay == 0L)) {
                // Marks this job as running a cycle, so pause and reschedule never cancel it mid-flight.
                cycleJob = kotlin.coroutines.coroutineContext[Job]
                try { syncNowOnEngine("timer") } finally { if (cycleJob === kotlin.coroutines.coroutineContext[Job]) cycleJob = null }
            }
            else if (!disposed) schedule(options.autoIntervalMs)
        }
    }

    private suspend fun persistSecrets(secrets: Secrets?) {
        host?.writeSecrets(secrets?.let { encodeSecrets(it) })
    }

    private val persistLock = Mutex()

    private suspend fun persistState() {
        val current = host ?: return
        val table = engineState ?: return
        val id = vaultId ?: return
        // One after the other: an older state must never land over a newer one.
        persistLock.withLock {
            arriving.remember()
            table.tooLarge.clear()
            table.tooLarge.putAll(refusedTooLarge.entries.take(500).associate { it.key to it.value })
            current.writeState(id, encodeState(table))
        }
        forgetSettledSent(table)
        publish(state.value.copy(trackedFiles = table.files.size, conflicts = table.conflicts.toList(), lastSyncAt = table.lastSyncAt))
    }

    private fun deviceInfo(): Pair<String, String> {
        val name = options.deviceName().trim().ifBlank { "Android tablet" }.take(80)
        val platform = options.platform.lowercase().replace(Regex("[^a-z0-9-]"), "").take(24).ifBlank { "android" }
        return name to platform
    }

    private fun requireHost() {
        if (host == null) throw IllegalStateException("Sync is not available in this environment.")
    }

    private fun tell(event: () -> SyncEvent) {
        val listener = options.onEvent ?: return
        try {
            listener(event())
        } catch (_: Exception) {
            // Whoever listens never stops a sync.
        }
    }

    /** One line for the owner to read. [word] and what follows it are the same for [SyncEngineOptions.onEvent]. */
    private fun log(level: String, text: String, word: String? = null, path: String? = null, code: String? = null, numbers: Map<String, Int> = emptyMap()) {
        if (word != null) tell { SyncEvent(level, word, path, code, null, numbers) }
        val entry = SyncLogEntry(isoNow(options.now()), level, text)
        publish(state.value.copy(log = (state.value.log + entry).takeLast(MAX_LOG)))
    }

    private fun publish(next: SyncPublicState) {
        _state.value = next
    }

    private suspend fun <T> onEngine(block: suspend () -> T): T {
        val done = CompletableDeferred<T>()
        scope.launch {
            try {
                done.complete(block())
            } catch (error: Throwable) {
                done.completeExceptionally(error)
            }
        }
        return done.await()
    }
}

/**
 * The files with a record of uploads not known to be settled, and the revision their last upload built on. Uploads run side by side
 * and each may save the state: saving it for one file must not take away the record another one has just written. The lock is
 * held while a record is written or removed, never during an upload.
 */
internal class OpenSentRecords {
    private val open = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val lock = Mutex()

    suspend fun remember(id: String, base: Long, write: suspend () -> Unit) = lock.withLock {
        write()
        open[id] = base
    }

    /** A record of an earlier start turned out to tell of the version the server has. */
    fun found(id: String, base: Long) {
        open[id] = base
    }

    /** Removes the records of the files whose version in [revisions] is newer than the one their last upload built on. */
    suspend fun forgetSettled(revisions: () -> Map<String, Long>, remove: suspend (String) -> Unit) {
        val seen = open.toList()
        if (seen.isEmpty()) return
        val known = revisions()
        for ((id, base) in seen) {
            // An upload can build on a newer version than the state has (a deletion the server just told of): not settled.
            if ((known[id] ?: continue) <= base) continue
            try {
                lock.withLock {
                    if (open[id] == base) {
                        remove(id)
                        open.remove(id)
                    }
                }
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (_: Exception) {
                // Left where it is: it names one version of one file and can settle nothing else.
            }
        }
    }
}

/** An upload on its way to the server: see [SyncEngine.rememberSent]. */
private data class SentUpload(
    /** SHA-256 of the encrypted bytes, as the server names the version. */
    val sha256: String,
    val baseRevision: Long,
    val plainSha256: String,
    /** With [size], [blank] and [created]: what [LocalBase] keeps of the version. */
    val identity: String,
    val size: Long,
    val blank: Boolean,
    val created: String,
    /** How often the path had been freed when the file was sent; not stored, a new start counts from the beginning. */
    val goneSeen: Int? = null,
)

private const val MAX_SENT_PER_FILE = 8

/** Holds hashes and sizes only, no path and no text. */
private fun encodeSentUploads(uploads: List<SentUpload>): String = jsonObject(
    "v" to jsonNumber(1.0),
    "sent" to JsonValue.Arr(
        uploads.mapTo(mutableListOf()) {
            jsonObject(
                "sha256" to jsonString(it.sha256),
                "base" to JsonValue.Num(it.baseRevision.toString(), it.baseRevision.toDouble()),
                "plain" to jsonString(it.plainSha256),
                "identity" to jsonString(it.identity),
                "size" to JsonValue.Num(it.size.toString(), it.size.toDouble()),
                "blank" to ch.fasrv.fanotes.json.jsonBool(it.blank),
                "created" to jsonString(it.created),
            )
        },
    ),
).stringify()

/** What is no record of this build (none, damaged, of a newer one) tells of nothing sent; waiting would not mend it. */
private fun parseSentUploads(raw: String?): List<SentUpload> {
    val record = runCatching { parseJson(raw ?: return emptyList()) as? JsonValue.Obj }.getOrNull()?.takeIf { it.double("v") == 1.0 } ?: return emptyList()
    return record.array("sent")?.items.orEmpty().mapNotNull { item ->
        val upload = item as? JsonValue.Obj ?: return@mapNotNull null
        SentUpload(
            upload.string("sha256") ?: return@mapNotNull null,
            upload.double("base")?.toLong() ?: return@mapNotNull null,
            upload.string("plain") ?: return@mapNotNull null,
            upload.string("identity") ?: return@mapNotNull null,
            upload.double("size")?.toLong() ?: return@mapNotNull null,
            upload.bool("blank") ?: return@mapNotNull null,
            upload.string("created") ?: return@mapNotNull null,
        )
    }
}

private fun encodeSecrets(secrets: Secrets): String = jsonObject(
    "v" to jsonNumber(1.0),
    "accountId" to jsonString(secrets.accountId),
    "deviceId" to jsonString(secrets.deviceId),
    "token" to jsonString(secrets.token),
    "expiresAt" to jsonString(secrets.expiresAt),
    "email" to jsonString(secrets.email),
    "vaultSecret" to jsonString(secrets.vaultSecret),
).stringify()

private fun parseSecrets(raw: String?): Secrets? {
    if (raw.isNullOrBlank()) return null
    return try {
        val parsed = parseJson(raw) as? JsonValue.Obj ?: return null
        if (parsed.double("v")?.toInt() != 1) return null
        Secrets(
            parsed.string("accountId") ?: return null,
            parsed.string("deviceId") ?: return null,
            parsed.string("token") ?: return null,
            parsed.string("expiresAt") ?: "",
            parsed.string("email") ?: return null,
            parsed.string("vaultSecret") ?: return null,
        )
    } catch (_: Exception) {
        null
    }
}

private fun encodeState(state: EngineState): String {
    val files = JsonValue.Obj()
    for ((path, base) in state.files) {
        files.put(
            path,
            jsonObject(
                "id" to jsonString(base.id),
                "revision" to jsonNumber(base.revision.toDouble()),
                "sha256" to jsonString(base.sha256),
                "size" to jsonNumber(base.size.toDouble()),
                "mtimeMs" to jsonNumber(base.mtimeMs.toDouble()),
                "contentSha256" to jsonString(base.contentSha256),
                "blank" to ch.fasrv.fanotes.json.jsonBool(base.blank),
                *(if (base.created.isNotEmpty()) arrayOf("created" to jsonString(base.created)) else emptyArray()),
            ),
        )
    }
    val conflicts = JsonValue.Arr()
    for (conflict in state.conflicts) {
        conflicts.items += jsonObject(
            "path" to jsonString(conflict.path),
            "copyPath" to jsonString(conflict.copyPath),
            "at" to jsonString(conflict.at),
        )
    }
    return jsonObject(
        "version" to jsonNumber(1.0),
        "accountId" to jsonString(state.accountId),
        "cursor" to jsonNumber(state.cursor.toDouble()),
        "lastSyncAt" to (state.lastSyncAt?.let { jsonString(it) } ?: ch.fasrv.fanotes.json.jsonNull()),
        "files" to files,
        "conflicts" to conflicts,
        "pendingDeletes" to JsonValue.Arr(state.pendingDeletes.map { jsonString(it) }.toMutableList()),
        "excluded" to (state.excluded?.let { list -> JsonValue.Arr(list.map { jsonString(it) }.toMutableList()) } ?: ch.fasrv.fanotes.json.jsonNull()),
        *foreignFields(state),
        *metaBaseFields(state),
        *uploadFields(state),
        *conversionDeleteFields(state),
        *tooLargeFields(state),
        "skipped" to JsonValue.Arr(state.skipped.map(::remoteEntryJson).toMutableList()),
        // Left out until an older state was migrated (adoptLargeWaiting), so the migration is not skipped.
        *(if (state.largeMigrated) arrayOf("largeWaiting" to JsonValue.Arr(state.largeWaiting.values.map(::remoteEntryJson).toMutableList())) else emptyArray()),
        *(if (state.skipsHeld) arrayOf("skipsHeld" to ch.fasrv.fanotes.json.jsonBool(true)) else emptyArray()),
        *(if (state.edited.isNotEmpty()) arrayOf("edited" to JsonValue.Arr(state.edited.map { jsonString(it) }.toMutableList())) else emptyArray()),
        *(if (state.replaced.isNotEmpty()) arrayOf("replaced" to JsonValue.Arr(state.replaced.map { jsonString(it) }.toMutableList())) else emptyArray()),
        *(if (state.leaving.isNotEmpty()) arrayOf("leaving" to JsonValue.Arr(state.leaving.map { jsonString(it) }.toMutableList())) else emptyArray()),
        *(if (state.inkRecords.isNotEmpty()) arrayOf("inkRecords" to JsonValue.Arr(state.inkRecords.map { jsonString(it) }.toMutableList())) else emptyArray()),
        *state.ink.fields(),
        *(state.sentKey?.let { arrayOf("sentKey" to jsonString(it)) } ?: emptyArray()),
        *(if (state.largeRescan) arrayOf("largeRescan" to ch.fasrv.fanotes.json.jsonBool(true)) else emptyArray()),
    ).stringify()
}

private fun remoteEntryJson(entry: SyncRemoteEntry): JsonValue = jsonObject(
    "id" to jsonString(entry.id),
    "revision" to jsonNumber(entry.revision.toDouble()),
    "deleted" to ch.fasrv.fanotes.json.jsonBool(entry.deleted),
    "size" to jsonNumber(entry.size.toDouble()),
    "sha256" to (entry.sha256?.let { jsonString(it) } ?: ch.fasrv.fanotes.json.jsonNull()),
    "meta" to (entry.meta?.let { jsonString(it) } ?: ch.fasrv.fanotes.json.jsonNull()),
    "updatedAt" to (entry.updatedAt?.let { jsonString(it) } ?: ch.fasrv.fanotes.json.jsonNull()),
    "deviceId" to (entry.deviceId?.let { jsonString(it) } ?: ch.fasrv.fanotes.json.jsonNull()),
)

private fun parseRemoteEntry(item: JsonValue): SyncRemoteEntry? {
    val obj = item as? JsonValue.Obj ?: return null
    val id = obj.string("id") ?: return null
    return SyncRemoteEntry(
        id,
        obj.double("revision")?.toLong() ?: 0L,
        obj.bool("deleted") == true,
        obj.double("size")?.toLong() ?: 0L,
        obj.string("sha256"),
        obj.string("meta"),
        obj.string("updatedAt"),
        obj.string("deviceId"),
    )
}

/** The account a stored sync state belongs to; null when there is none or it does not read. */
private fun stateAccountId(raw: String?): String? {
    if (raw.isNullOrBlank()) return null
    return runCatching { (parseJson(raw) as? JsonValue.Obj)?.string("accountId") }.getOrNull()?.takeIf { it.isNotBlank() }
}

private fun tooLargeFields(state: EngineState): Array<Pair<String, JsonValue>> {
    if (state.tooLarge.isEmpty()) return emptyArray()
    val out = JsonValue.Obj()
    for ((path, version) in state.tooLarge) {
        out.put(path, JsonValue.Arr(mutableListOf(jsonNumber(version.first.toDouble()), jsonNumber(version.second.toDouble()))))
    }
    return arrayOf("tooLarge" to out)
}

private fun parseTooLarge(raw: JsonValue.Obj?): LinkedHashMap<String, Pair<Long, Long>> {
    val out = linkedMapOf<String, Pair<Long, Long>>()
    for ((path, value) in raw?.fields.orEmpty()) {
        val items = (value as? JsonValue.Arr)?.items ?: continue
        val size = (items.getOrNull(0) as? JsonValue.Num)?.value?.toLong() ?: continue
        val mtime = (items.getOrNull(1) as? JsonValue.Num)?.value?.toLong() ?: continue
        if (path.isEmpty() || path.length > 1024) continue
        out[path] = size to mtime
        if (out.size >= 500) break
    }
    return out
}

private fun conversionDeleteFields(state: EngineState): Array<Pair<String, JsonValue>> {
    if (state.conversionDeletes.isEmpty()) return emptyArray()
    return arrayOf("conversionDeletes" to JsonValue.Obj(LinkedHashMap(state.conversionDeletes.mapValues { jsonString(it.value) })))
}

private fun parseConversionDeletes(raw: JsonValue.Obj?): LinkedHashMap<String, String> {
    val out = linkedMapOf<String, String>()
    for ((path, value) in raw?.fields.orEmpty()) {
        val archive = (value as? JsonValue.Str)?.value ?: continue
        if (path.isEmpty() || path.length > 1024 || archive.isEmpty() || archive.length > 1024) continue
        out[path] = archive
        if (out.size >= 20_000) break
    }
    return out
}

private fun metaBaseFields(state: EngineState): Array<Pair<String, JsonValue>> {
    // Only files still tracked: a base of a deleted or renamed file would never be used again.
    val kept = state.metaBases.filterKeys { it in state.files }
    if (kept.isEmpty()) return emptyArray()
    val out = JsonValue.Obj()
    for ((path, base) in kept) {
        out.put(path, jsonObject("revision" to jsonNumber(base.revision.toDouble()), "sha256" to jsonString(base.sha256), "text" to jsonString(base.text)))
    }
    return arrayOf("metaBases" to out)
}

private fun uploadFields(state: EngineState): Array<Pair<String, JsonValue>> {
    if (state.uploads.isEmpty()) return emptyArray()
    val out = JsonValue.Obj()
    for ((path, upload) in state.uploads) {
        out.put(
            path,
            jsonObject(
                "fileId" to jsonString(upload.fileId),
                "uploadId" to jsonString(upload.uploadId),
                "size" to jsonNumber(upload.size.toDouble()),
                "sha256" to jsonString(upload.sha256),
                "baseRevision" to jsonNumber(upload.baseRevision.toDouble()),
                "iv" to jsonString(upload.iv),
                "tag" to jsonString(upload.tag),
                "plainSha256" to jsonString(upload.plainSha256),
                "blank" to ch.fasrv.fanotes.json.jsonBool(upload.blank),
                "clear" to ch.fasrv.fanotes.json.jsonBool(upload.clear),
                "completing" to ch.fasrv.fanotes.json.jsonBool(upload.completing),
            ),
        )
    }
    return arrayOf("uploads" to out)
}

private fun parseUploads(raw: JsonValue.Obj?): LinkedHashMap<String, PendingUpload> {
    val out = linkedMapOf<String, PendingUpload>()
    for ((path, value) in raw?.fields.orEmpty()) {
        if (out.size >= 32 || !isSyncablePath(path)) continue
        val obj = value as? JsonValue.Obj ?: continue
        out[path] = PendingUpload(
            obj.string("fileId") ?: continue,
            obj.string("uploadId") ?: continue,
            obj.double("size")?.toLong() ?: continue,
            obj.string("sha256") ?: continue,
            obj.double("baseRevision")?.toLong() ?: continue,
            obj.string("iv") ?: continue,
            obj.string("tag") ?: continue,
            obj.string("plainSha256") ?: continue,
            obj.bool("blank") == true,
            obj.bool("clear") == true,
            obj.bool("completing") == true,
        )
    }
    return out
}

private fun parseMetaBases(raw: JsonValue.Obj?, tracked: Set<String>): LinkedHashMap<String, MetaBase> {
    val out = linkedMapOf<String, MetaBase>()
    var total = 0
    for ((path, value) in raw?.fields.orEmpty()) {
        val obj = value as? JsonValue.Obj ?: continue
        if (path !in tracked) continue
        val text = obj.string("text") ?: continue
        val sha = obj.string("sha256") ?: continue
        val revision = obj.double("revision")?.toLong() ?: continue
        total += text.length
        if (total > MAX_META_BASES_TOTAL) break
        out[path] = MetaBase(revision, sha, text)
    }
    return out
}

private fun foreignFields(state: EngineState): Array<Pair<String, JsonValue>> {
    val label = state.foreignVault ?: return emptyArray()
    val account = state.foreignAccountId ?: return emptyArray()
    return arrayOf("foreignVault" to jsonString(label), "foreignAccountId" to jsonString(account))
}

private data class FormerAccount(val accountId: String, val label: String)

/**
 * Which account the notes of this vault synced with last: the marker a sign-out leaves (`signedOutFrom`, desktop
 * and Android), a held state's [EngineState.foreignAccountId], or a kept state that tracks files.
 */
private fun formerAccountOf(raw: String?): FormerAccount? {
    if (raw.isNullOrBlank()) return null
    return try {
        val parsed = parseJson(raw) as? JsonValue.Obj ?: return null
        val marker = parsed.obj("signedOutFrom")
        val markerId = marker?.string("accountId")
        if (!markerId.isNullOrBlank()) return FormerAccount(markerId, marker.string("label").orEmpty().take(200))
        val heldId = parsed.string("foreignAccountId")
        if (!heldId.isNullOrBlank()) return FormerAccount(heldId, parsed.string("foreignVault").orEmpty().take(200))
        val accountId = parsed.string("accountId")
        if (!accountId.isNullOrBlank() && (parsed.obj("files")?.fields?.isNotEmpty() == true)) FormerAccount(accountId, "") else null
    } catch (_: Exception) {
        null
    }
}

/** What a sign-out leaves of the state: an empty state that only names the account (desktop `forgetSession`). */
private fun encodeSignedOutMarker(former: FormerAccount): String = jsonObject(
    "version" to jsonNumber(1.0),
    "accountId" to jsonString(""),
    "cursor" to jsonNumber(0.0),
    "lastSyncAt" to ch.fasrv.fanotes.json.jsonNull(),
    "files" to JsonValue.Obj(),
    "conflicts" to JsonValue.Arr(),
    "pendingDeletes" to JsonValue.Arr(),
    "skipped" to JsonValue.Arr(),
    "signedOutFrom" to jsonObject("accountId" to jsonString(former.accountId), "label" to jsonString(former.label)),
).stringify()

/** The settings card's explanation of the hold, the desktop's words (SyncSettingsSection.tsx), in German or English. */
fun foreignVaultNotice(label: String, english: Boolean): String = when {
    english && label.isNotBlank() -> "The notes on this device were last synced with the account “$label”. Nothing is uploaded or downloaded so they are not copied into this account. Only sync them if they belong to this account."
    english -> "The notes on this device were last synced with another account. Nothing is uploaded or downloaded so they are not copied into this account. Only sync them if they belong to this account."
    label.isNotBlank() -> "Die Notizen auf diesem Gerät wurden zuletzt mit dem Konto „$label“ synchronisiert. Nichts wird hoch- oder heruntergeladen, damit sie nicht in dieses Konto kopiert werden. Synchronisiere sie nur, wenn sie in dieses Konto gehören."
    else -> "Die Notizen auf diesem Gerät wurden zuletzt mit einem anderen Konto synchronisiert. Nichts wird hoch- oder heruntergeladen, damit sie nicht in dieses Konto kopiert werden. Synchronisiere sie nur, wenn sie in dieses Konto gehören."
}

/** The explanation of the hold in the sync log, word for word the desktop's (engine.ts signInWith). */
fun foreignVaultMessage(label: String): String = if (label.isNotBlank()) {
    "Die Notizen auf diesem Gerät wurden zuletzt mit dem Konto „$label“ synchronisiert. Cloud-Sync bleibt aus, bis du ihn für dieses Konto einschaltest."
} else {
    "Die Notizen auf diesem Gerät wurden zuletzt mit einem anderen Konto synchronisiert. Cloud-Sync bleibt aus, bis du ihn für dieses Konto einschaltest."
}

private fun parseState(raw: String?, accountId: String): EngineState {
    if (raw.isNullOrBlank()) return EngineState(accountId, 0, null, linkedMapOf(), mutableListOf())
    return try {
        val parsed = parseJson(raw) as? JsonValue.Obj ?: return EngineState(accountId, 0, null, linkedMapOf(), mutableListOf())
        if (parsed.double("version")?.toInt() != 1 || parsed.string("accountId") != accountId) {
            return EngineState(accountId, 0, null, linkedMapOf(), mutableListOf())
        }
        val files = linkedMapOf<String, LocalBase>()
        val fileObj = parsed.obj("files")
        if (fileObj != null) {
            for ((path, value) in fileObj.fields) {
                val base = value as? JsonValue.Obj ?: continue
                if (!isSyncablePath(path)) continue
                val id = base.string("id") ?: continue
                val hash = base.string("sha256") ?: continue
                files[path] = LocalBase(
                    id,
                    base.double("revision")?.toLong() ?: 0L,
                    hash,
                    base.double("size")?.toLong() ?: 0L,
                    base.double("mtimeMs")?.toLong() ?: 0L,
                    base.string("contentSha256").orEmpty(),
                    base.bool("blank") == true,
                    base.string("created").orEmpty().take(64),
                )
            }
        }
        val conflicts = parsed.array("conflicts")?.items.orEmpty().mapNotNull { item ->
            val obj = item as? JsonValue.Obj ?: return@mapNotNull null
            val path = obj.string("path") ?: return@mapNotNull null
            val copy = obj.string("copyPath") ?: return@mapNotNull null
            SyncConflict(path, copy, obj.string("at") ?: "")
        }.takeLast(50).toMutableList()
        val pendingDeletes = parsed.array("pendingDeletes")?.items.orEmpty().mapNotNull { item ->
            (item as? JsonValue.Str)?.value?.takeIf { it.isNotEmpty() && it.length <= 1024 }
        }.toMutableList()
        val skipped = parsed.array("skipped")?.items.orEmpty().mapNotNull(::parseRemoteEntry).toMutableList()
        val largeList = parsed.array("largeWaiting")
        val largeWaiting = linkedMapOf<String, SyncRemoteEntry>()
        for (entry in largeList?.items.orEmpty().mapNotNull(::parseRemoteEntry)) if (entry.id.isNotEmpty()) largeWaiting[entry.id] = entry
        val excluded = parsed.array("excluded")?.items?.mapNotNull { item ->
            (item as? JsonValue.Str)?.value?.takeIf { it.isNotEmpty() && it.length <= 1024 }
        }
        EngineState(
            accountId,
            parsed.double("cursor")?.toLong()?.coerceAtLeast(0) ?: 0L,
            parsed.string("lastSyncAt"),
            files,
            conflicts,
            pendingDeletes,
            skipped,
            excluded,
            parsed.string("foreignAccountId")?.takeIf { it.isNotBlank() }?.let { parsed.string("foreignVault")?.take(200) },
            parsed.string("foreignAccountId")?.takeIf { it.isNotBlank() && parsed.string("foreignVault") != null }?.take(64),
            parseMetaBases(parsed.obj("metaBases"), files.keys),
            parseUploads(parsed.obj("uploads")),
            parseConversionDeletes(parsed.obj("conversionDeletes")),
            parseTooLarge(parsed.obj("tooLarge")),
            largeWaiting,
            largeMigrated = largeList != null,
            largeRescan = parsed.bool("largeRescan") == true,
            sentKey = parsed.string("sentKey")?.takeIf { it.length in 16..64 },
            skipsHeld = parsed.bool("skipsHeld") == true,
            replaced = parsed.array("replaced")?.items.orEmpty().mapNotNullTo(linkedSetOf()) { (it as? JsonValue.Str)?.value },
            edited = parsed.array("edited")?.items.orEmpty().mapNotNullTo(linkedSetOf()) { (it as? JsonValue.Str)?.value },
            inkRecords = parsed.array("inkRecords")?.items.orEmpty().mapNotNullTo(linkedSetOf()) { (it as? JsonValue.Str)?.value },
            ink = InkMemory.of(parsed),
            leaving = parsed.array("leaving")?.items.orEmpty().mapNotNullTo(linkedSetOf()) { (it as? JsonValue.Str)?.value },
        )
    } catch (_: Exception) {
        EngineState(accountId, 0, null, linkedMapOf(), mutableListOf())
    }
}

private fun jsonObject(vararg pairs: Pair<String, JsonValue>) = JsonValue.Obj().also { obj ->
    for ((key, value) in pairs) obj.fields[key] = value
}
