package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.fanoteTwinOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The pause between two rounds of the conversion ([FanoteRollout]) in both apps. The apps show only the archive of the task
 * list or calendar, so entries in a loose file beside it (written while the archive was in the trash) are invisible until the
 * conversion takes them into the archive. That must not wait for the hourly round.
 */
class ListsBesideArchives(
    /** The conversion leaves a file alone that was written a moment ago (tests shorten it). */
    @Volatile var quietMs: Long = ch.fasrv.fanotes.vault.MIGRATION_QUIET_MS + 5_000L,
    private val soonMs: Long = 5L * 60_000L,
    private val hourMs: Long = 60L * 60_000L,
    private val io: () -> VaultIo,
) {
    private val arrived = Channel<Unit>(Channel.CONFLATED)
    private var tries = 0

    /** The sync wrote these files. Never waits. */
    fun applied(paths: Collection<String>) {
        if (paths.any { managedKindOfPath(it) != null }) arrived.trySend(Unit)
    }

    private suspend fun beside(): Boolean = withContext(Dispatchers.IO) {
        runCatching { io().let { vault -> ManagedKind.entries.any { vault.exists(it.path) && vault.exists(fanoteTwinOf(it.path)) } } }.getOrDefault(false)
    }

    /** Returns when the next round is due: in an hour, in minutes with [soon] or while both files are still there, or shortly after they came. */
    suspend fun pause(soon: Boolean) {
        // Both files can stay for good (handwriting beside the list): after some tries the hourly round is enough.
        tries = if (beside()) tries + 1 else 0
        withTimeoutOrNull(if (soon || tries in 1..QUICK_TRIES) soonMs else hourMs) {
            do arrived.receive() while (!beside())
            tries = 0
            delay(quietMs)
        }
    }

    private companion object {
        const val QUICK_TRIES = 3
    }
}
