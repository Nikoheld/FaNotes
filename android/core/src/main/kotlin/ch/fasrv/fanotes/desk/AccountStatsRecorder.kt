package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.sync.SyncPublicState
import ch.fasrv.fanotes.sync.SyncStatus
import ch.fasrv.fanotes.vault.VaultIo
import java.time.ZoneId
import java.security.SecureRandom

/**
 * This device's account statistics on Android (tablet app and Kanti+); desktop `accountStatsStore.ts`.
 * Activity collects in memory and is added to `.fanotes/stats/<device>.json` on [flush] (blocking: call it off the
 * main thread). Every write reads the stored file first, so nothing a sync brought in is lost. A device without a
 * file of its own creates one only when [canCreate] is set: signed in, the first sync cycle may bring it back.
 */
class AccountStatsRecorder(
    val io: VaultIo,
    val device: String,
    private val kind: String,
    private val clock: () -> Long = System::currentTimeMillis,
    private val zone: () -> ZoneId = ZoneId::systemDefault,
    private val onWritten: () -> Unit = {},
) {
    private val lock = Any()
    private val flushLock = Any()
    private var pending = emptyAccountStats(device, kind, clock())
    @Volatile var canCreate: Boolean = false
    @Volatile private var migrated = false

    val enabled: Boolean get() = isAccountStatsDevice(device)

    private fun pendingEmpty() = pending.days.isEmpty() && pending.moves.isEmpty() && pending.base == null

    fun record(activity: AccountActivity) {
        if (!enabled) return
        synchronized(lock) { recordAccountActivity(pending, activity, clock(), zone()) }
    }

    fun move(from: String, to: String) {
        if (!enabled) return
        synchronized(lock) { recordAccountMove(pending, from, to, clock(), zone()) }
    }

    fun hasPending(): Boolean = synchronized(lock) { !pendingEmpty() }

    private fun readOwn(): String? = try { io.read(accountStatsPath(device))?.decodeToString() } catch (_: Exception) { null }

    /** Adds the pending activity to the stored file. False when it could not be written yet (kept for the next try). */
    fun flush(): Boolean = synchronized(flushLock) {
        if (!enabled) return true
        val now = clock()
        val batch = synchronized(lock) {
            if (pendingEmpty()) return true
            pending.also { pending = settledPendingAccountStats(it, now, zone()) }
        }
        try {
            // A read error (it throws) or an unparsable file is not "no file": recreating it would reset the stored days
            // and the baseline, and the reset would sync to the other devices. The batch stays pending instead.
            val ownText = io.read(accountStatsPath(device))?.decodeToString()
            var stored = ownText?.let { parseAccountStats(it, device) }
            if (ownText != null && stored == null) error("the stored statistics file cannot be read")
            if (stored == null && !canCreate) error("waiting for the first sync cycle")
            stored = stored ?: emptyAccountStats(device, kind, now)
            applyPendingAccountStats(stored, batch)
            compactAccountStats(stored, now, zone())
            val text = serializeAccountStats(stored)
            if (text != ownText) {
                if (!io.exists(ACCOUNT_STATS_DIR)) io.mkdir(ACCOUNT_STATS_DIR)
                io.write(accountStatsPath(device), text.encodeToByteArray())
                onWritten()
            }
            true
        } catch (_: Exception) {
            synchronized(lock) { pending = applyPendingAccountStats(batch, pending) }
            false
        }
    }

    /** Every device file of the vault, with this device's unsaved activity added to its own. */
    fun snapshot(): List<AccountStatsDoc> {
        val out = mutableListOf<AccountStatsDoc>()
        var own: AccountStatsDoc? = null
        val listing = try { io.list(ACCOUNT_STATS_DIR) } catch (_: Exception) { emptyList() }
        for (entry in listing.take(200)) {
            if (entry.directory || entry.size > ACCOUNT_STATS_MAX_BYTES) continue
            val id = deviceOfAccountStatsPath(entry.path) ?: deviceOfAccountStatsPath("$ACCOUNT_STATS_DIR/${entry.path.substringAfterLast('/')}") ?: continue
            val text = try { io.read("$ACCOUNT_STATS_DIR/$id.json")?.decodeToString() } catch (_: Exception) { null } ?: continue
            val doc = parseAccountStats(text, id) ?: continue
            if (id == device) own = doc else out += doc
        }
        if (enabled) {
            val pendingCopy = synchronized(lock) { copyAccountStats(pending) }
            out += applyPendingAccountStats(own ?: emptyAccountStats(device, kind, clock()), pendingCopy)
        }
        return out
    }

    /**
     * Once: this device's page statistics from before account statistics become its baseline. Idempotent: a file with
     * a baseline never gets a second one; copies of one note's history on several devices count once.
     */
    fun migrate(entries: () -> List<Pair<String, JsonValue.Obj>>, wordsFromDocument: Boolean): Boolean {
        if (migrated || !enabled || !canCreate) return migrated
        val own = readOwn()?.let { parseAccountStats(it, device) }
        if (own?.base != null || synchronized(lock) { pending.base != null }) {
            migrated = true
            return true
        }
        val base = buildAccountBaseline(entries(), clock(), from = "$kind-page-stats", wordsFromDocument = wordsFromDocument)
        synchronized(lock) { if (pending.base == null) pending.base = base }
        migrated = true
        flush()
        return true
    }

    fun totals(scopeDevice: Boolean, exists: ((String) -> Boolean)? = null): AccountTotals {
        val docs = snapshot()
        return mergeAccountStats(if (scopeDevice) docs.filter { it.device == device } else docs, exists)
    }

    companion object {
        private const val ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz"

        /** A new per-install id (10 base-36 characters, as the desktop's). */
        fun newDeviceId(random: SecureRandom = SecureRandom()): String = buildString { repeat(10) { append(ALPHABET[random.nextInt(ALPHABET.length)]) } }

        /**
         * True when a device may create its own stats file: no account sync, notes on hold for another account (nothing
         * is uploaded then), or a sync cycle finished since the app started ([lastSyncAtAtStart]).
         */
        fun mayCreate(state: SyncPublicState, lastSyncAtAtStart: String?): Boolean =
            state.status == SyncStatus.UNAVAILABLE || state.status == SyncStatus.SIGNED_OUT || state.account == null ||
                state.foreignVault != null || (state.lastSyncAt != null && state.lastSyncAt != lastSyncAtAtStart)
    }
}

/** The `pageStats` of a note as the recorder needs it: stamps it once, see `accounted` in accountStats.ts. */
fun stampAccounted(pageStats: JsonValue.Obj, wordsFromDocument: Boolean): JsonValue.Obj {
    if (pageStats.obj("accounted") != null) return pageStats
    return JsonValue.Obj(LinkedHashMap(pageStats.fields)).put("accounted", accountedStamp(pageStats, wordsFromDocument))
}

/** The per-install id of the stats file, kept in [file] (no-backup storage: a restored backup on a new device gets its own). */
fun loadOrCreateAccountStatsDevice(file: java.io.File): String {
    val stored = runCatching { file.readText().trim() }.getOrNull()
    if (isAccountStatsDevice(stored)) return stored!!
    val created = AccountStatsRecorder.newDeviceId()
    runCatching {
        file.parentFile?.mkdirs()
        file.writeText(created)
    }
    return created
}

private const val MIGRATION_MAX_FAMD_BYTES = 48L * 1024 * 1024

/**
 * The page statistics in the vault's `.famd` files, keyed like the statistics page keys notes: `Name.md` (or
 * `.markdown`, `.pdf`) for a companion, the `.famd` itself for a handwriting page. For the one-time migration.
 */
fun famdPageStatsEntries(io: VaultIo): List<Pair<String, JsonValue.Obj>> {
    val files = try { io.walkFiles() } catch (_: Exception) { return emptyList() }
    val paths = files.mapTo(HashSet()) { it.path }
    val out = mutableListOf<Pair<String, JsonValue.Obj>>()
    for (entry in files) {
        if (entry.directory || !entry.path.endsWith(".famd", ignoreCase = true) || entry.size > MIGRATION_MAX_FAMD_BYTES) continue
        if (entry.path.split('/').any { it.startsWith(".") }) continue
        val stem = entry.path.dropLast(".famd".length)
        val note = listOf(".md", ".markdown", ".pdf").map { stem + it }.firstOrNull { it in paths } ?: entry.path
        val stats = try {
            ch.fasrv.fanotes.famd.parseFamd(io.read(entry.path)?.decodeToString() ?: continue, unpackPoints = false).payload?.obj("pageStats")
        } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null } ?: continue
        out += note to stats
    }
    return out
}
