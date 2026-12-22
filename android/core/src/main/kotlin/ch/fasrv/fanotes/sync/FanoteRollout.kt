package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.vault.FanoteLease
import ch.fasrv.fanotes.vault.FanoteMigration
import ch.fasrv.fanotes.vault.MigrationReport
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext

/** [FanoteRolloutStatus.Stopped] reason: notes stayed open in an editor; the rest is converted. */
const val FANOTE_NOTES_OPEN = "notes-open"

/** A run that left notes open in an editor is tried again soon (minutes), not at the next hourly round. */
fun FanoteRolloutStatus?.retrySoon(): Boolean = when (this) {
    is FanoteRolloutStatus.Stopped -> reason == FANOTE_NOTES_OPEN
    is FanoteRolloutStatus.Ran -> report.skipped > 0
    else -> false
}

/** [FanoteRolloutStatus.Stopped.reason] of a conversion that cannot start: the list of old note names cannot be read. */
const val FANOTE_ALIAS_LIST_UNREADABLE = "aliases-unreadable"

/** What a status line has to say about a conversion that ran: not every ended run converted everything. */
enum class FanoteRunOutcome { DONE, FAILED_NOTES, UNFINISHED, LIST_UNREADABLE }

fun fanoteRunOutcome(report: MigrationReport): FanoteRunOutcome = when {
    report.aliasListUnreadable -> FanoteRunOutcome.LIST_UNREADABLE
    report.failed.isNotEmpty() -> FanoteRunOutcome.FAILED_NOTES
    !report.finished -> FanoteRunOutcome.UNFINISHED
    else -> FanoteRunOutcome.DONE
}

/** What the conversion of this device's vault is doing (shown in the settings). */
sealed class FanoteRolloutStatus {
    /** The `.fanote` flag of this device is off: nothing is converted. */
    object FlagOff : FanoteRolloutStatus()

    /** The server does not allow conversions yet (its switch is off) or nothing is to be done now. */
    data class Waiting(val state: String) : FanoteRolloutStatus()

    /** Devices that still have to be updated (or removed) before the account can convert. */
    data class Blocked(val devices: List<FanoteBlockingDevice>) : FanoteRolloutStatus()

    /** Another device converts the account right now. */
    data class OtherLeader(val state: String) : FanoteRolloutStatus()

    /** A conversion ran on this device. */
    data class Ran(val report: MigrationReport, val state: String) : FanoteRolloutStatus()

    /** The server refused a step, or it could not be reached; the journal resumes the conversion next time. */
    data class Stopped(val reason: String) : FanoteRolloutStatus()
}

/**
 * The part of FANOTE-SERVER-API.md 4 a capable Android device plays. Every call of [step] looks at the account's
 * state once and does what is due:
 *
 * - no sync account (a local vault): the vault converts at once (owner decision 8);
 * - `none`/`pending`, ready: this device claims the lease and leads; not ready: the blocking devices are reported;
 *   after an undo (`revertedAt`) only once the flag was switched on again since then, never right away;
 * - `leader-leased`/`converting` led by this device, or with an expired lease: it (re)claims and continues from the
 *   journal (handover, 11.3.6);
 * - `converted`: notes that are still legacy here (written offline) are converted (stragglers, 11.4);
 * - `reverting` and everything else: nothing.
 *
 * The leader runs one full sync cycle first, reports `progress {0, N}` before the first archive is written, then
 * `progress` with every batch (which renews the lease), syncs again and sends `done`. A lost lease stops the
 * conversion between two notes; the journal makes the next leader's run continue idempotently.
 */
class FanoteRollout(
    private val api: SyncApi?,
    private val session: suspend () -> SyncSession?,
    private val migration: (FanoteLease?) -> FanoteMigration,
    private val syncCycle: suspend () -> Unit,
    private val flag: () -> Boolean,
    /**
     * Whether this vault ever synced with an account ([SyncEngine.vaultHadAccount]). Such a vault never converts as a
     * local one: an expired session, a sign-out or sync switched off would otherwise convert it, and the archives
     * would later go up to an account that does not use `.fanote` (FANOTE-REVIEW-1 blocker 8).
     */
    private val hadAccount: suspend () -> Boolean = { false },
    /**
     * When this device's flag was last switched on (ms since the epoch; 0 when unknown). An account that was reverted
     * after that is not converted again by this device: the undo was meant, and a new conversion needs the flag to be
     * switched on again.
     */
    private val flagOnSince: () -> Long = { 0L },
) {
    /**
     * One rollout step. It always runs on [Dispatchers.IO], whoever calls it: a conversion reads and writes the whole
     * vault, and on the main thread it would freeze the app (desktop beta.5: 33 s at start-up).
     */
    suspend fun step(): FanoteRolloutStatus = withContext(Dispatchers.IO) { stepHere() }

    private suspend fun stepHere(): FanoteRolloutStatus {
        if (!flag()) return FanoteRolloutStatus.FlagOff
        val api = api
        val active = session()
        if (api == null || active == null) {
            if (hadAccount()) return FanoteRolloutStatus.Waiting("signed-out")
            return FanoteRolloutStatus.Ran(migration(null).run(), "local")
        }
        val state = api.fanoteState(active)
        return when (state.state) {
            "none", "pending" -> when {
                !state.enabled -> FanoteRolloutStatus.Waiting(state.state)
                revertedSinceFlag(state) -> FanoteRolloutStatus.Waiting("reverted")
                !state.ready -> FanoteRolloutStatus.Blocked(state.blocking)
                else -> claimAndLead(api, active)
            }
            "leader-leased", "converting" ->
                if (state.youAreLeader || !state.leaseActive) claimAndLead(api, active) else FanoteRolloutStatus.OtherLeader(state.state)
            "converted" -> {
                // Stragglers: legacy notes written here while offline. Sync first, so nothing another device converted
                // is converted twice.
                syncCycle()
                val report = migration(null).run()
                if (report.converted > 0) syncCycle()
                FanoteRolloutStatus.Ran(report, state.state)
            }
            else -> FanoteRolloutStatus.Waiting(state.state)
        }
    }

    private fun revertedSinceFlag(state: FanoteFormatState): Boolean {
        val reverted = state.revertedAt ?: return false
        val at = runCatching { java.time.Instant.parse(reverted).toEpochMilli() }.getOrNull() ?: return true
        return at >= flagOnSince()
    }

    private suspend fun claimAndLead(api: SyncApi, active: SyncSession): FanoteRolloutStatus {
        val claimed = api.fanoteStep(active, "claim")
        if (claimed !is FanoteStepResult.Ok || !claimed.state.youAreLeader) {
            val refused = claimed as? FanoteStepResult.Refused
            if (refused?.reason == "not-ready") return FanoteRolloutStatus.Blocked(refused.state?.blocking.orEmpty())
            return FanoteRolloutStatus.Stopped(refused?.reason ?: "not-leader")
        }
        if (claimed.state.state == "converted") return FanoteRolloutStatus.Waiting("converted")
        // Old clients are refused from the claim on: one full cycle brings everything they sent before (11.3.1).
        syncCycle()
        val lostFlag = java.util.concurrent.atomic.AtomicBoolean(false)
        val lease = object : FanoteLease {
            override fun renew(done: Int, total: Int): Boolean {
                val result = runCatching { runBlocking { api.fanoteProgress(active, done, total) } }.getOrNull()
                if (result is FanoteStepResult.Refused) lostFlag.set(true)
                return !lostFlag.get()
            }
        }
        val conversion = migration(lease)
        val journal = conversion.prepare()
        val total = journal.items.size
        // The server learns the size before the first archive is written (this also moves it to `converting`).
        val started = api.fanoteProgress(active, journal.items.count { it.state == ch.fasrv.fanotes.vault.MigrationItemState.REMOVED }, total)
        if (started !is FanoteStepResult.Ok) return FanoteRolloutStatus.Stopped((started as FanoteStepResult.Refused).reason)
        val report = coroutineScope {
            // The lease is renewed on its own clock too: one big note must not let it run out (heartbeat every leaseMs/3).
            val beat = launch {
                while (isActive && !lostFlag.get()) {
                    delay((claimed.state.leaseMs / 3).coerceIn(10_000L, 300_000L))
                    val result = runCatching { api.fanoteStep(active, "heartbeat") }.getOrNull()
                    if (result is FanoteStepResult.Refused) lostFlag.set(true)
                }
            }
            try {
                conversion.run { !lostFlag.get() }
            } finally {
                beat.cancel()
            }
        }
        if (!report.finished) {
            return FanoteRolloutStatus.Stopped(
                when {
                    lostFlag.get() -> "lease-lost"
                    report.skipped > 0 -> FANOTE_NOTES_OPEN
                    report.aliasListUnreadable -> FANOTE_ALIAS_LIST_UNREADABLE
                    else -> "unfinished"
                },
            )
        }
        api.fanoteProgress(active, total, total)
        // Everything converted goes up before the account is marked converted.
        syncCycle()
        return when (val done = api.fanoteStep(active, "done")) {
            is FanoteStepResult.Ok -> FanoteRolloutStatus.Ran(report, done.state.state)
            is FanoteStepResult.Refused -> FanoteRolloutStatus.Stopped(done.reason)
        }
    }
}

/**
 * Tells [engine] what a conversion (or its undo) does to the vault's files (FANOTE-REVIEW-1 blocker 1), so a removed
 * legacy file is neither downloaded again nor deleted on the server before its archive is there. The conversion runs
 * on an IO thread, never on the engine's own, so waiting for the engine here is safe.
 */
fun syncHooksFor(engine: SyncEngine): ch.fasrv.fanotes.vault.MigrationSyncHooks = object : ch.fasrv.fanotes.vault.MigrationSyncHooks {
    override fun legacyRemoved(legacy: String, archive: String) = runBlocking { engine.markConverted(legacy, archive) }
    override fun archiveRemoved(archive: String) = runBlocking { engine.markDeleted(archive) }
    override fun legacyRestored(legacy: String) = runBlocking { engine.unmarkConverted(legacy) }
}

/**
 * Whether a note this device creates (or takes in from another app) may be stored as a `.fanote` archive, with the flag
 * on: only once the account is `converted`, or for a local vault that never synced. Otherwise it is created legacy and
 * the conversion takes it when the account converts, so an account in `none`, `pending` or `converting` (or one being
 * reverted) never gets an archive it cannot use. Shares stay legacy anyway (see `NoteStore.importFanote`).
 */
suspend fun archivesForNewNotes(engine: SyncEngine): Boolean {
    val state = engine.state.value
    if (state.account != null) return state.info?.fanote?.state == "converted"
    return !engine.vaultHadAccount()
}
