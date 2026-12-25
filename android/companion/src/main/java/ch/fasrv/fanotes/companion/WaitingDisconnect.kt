package ch.fasrv.fanotes.companion

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.parseJson
import java.util.concurrent.TimeUnit

/*
 * A disconnect made on this phone that the Kanti+ server has not confirmed yet. It is an intention only: which
 * connection, when, and what the user chose. It holds no password, cookie or token; the request is sent with the
 * sign-in the app holds anyway (the FaNotes account, or the connection's own Kanti+ identity).
 */

/**
 * When the user did something: the wall clock, and the time since the phone started for a clock set back. [boot]
 * counts the phone's starts and [autoClock] says the phone set its clock by itself then.
 */
data class UserAction(val at: Long, val uptime: Long, val boot: Int = 0, val autoClock: Boolean = true)

/** Older than any server record: an action whose time is not known undoes nothing that came after it. */
internal const val UNKNOWN_ACTION_AGE_S = 10L * 365 * 86_400

/**
 * Seconds since [action], sent so the server can order the user's actions whatever the phone's clock says. The longer
 * of the two clocks counts: taken for older than it was, an action never undoes a newer one.
 */
internal fun userActionAge(action: UserAction, now: UserAction): Long {
    if (action.at <= 0L || action.at - now.at > 5 * 60_000L) return UNKNOWN_ACTION_AGE_S
    val running = if (action.uptime in 1L..now.uptime) now.uptime - action.uptime else 0L
    return (maxOf(now.at - action.at, running, 0L) / 1000).coerceAtMost(UNKNOWN_ACTION_AGE_S)
}

/**
 * The age a disconnect is sent with: it must never pass for newer than it is, or it ends a sign-in made after it.
 * While the phone has not restarted, the time it ran says it exactly. After a restart only the wall clock is left,
 * and one set by hand may have been set back since.
 */
internal fun disconnectAge(made: UserAction, now: UserAction): Long = when {
    made.boot == now.boot && made.boot > 0 && made.uptime in 1L..now.uptime -> (now.uptime - made.uptime) / 1000
    made.boot != now.boot && !(made.autoClock && now.autoClock) -> UNKNOWN_ACTION_AGE_S
    else -> userActionAge(made, now)
}

internal data class WaitingDisconnect(
    /** The FaNotes account whose connection goes; blank for this connection's own Kanti+ identity. */
    val account: String,
    val made: UserAction,
    val history: UnlinkHistory,
    /** This phone hid new marks. */
    val hides: Boolean,
    /** A TAM share: only that may go, never a school the server reads itself. */
    val tam: Boolean,
    /** The connection was removed: its own identity goes too. */
    val remove: Boolean,
    /** The route key of the server connection (connectionRouteKey): a push of it is not shown any more. */
    val route: String,
)

internal fun waitingDisconnectsJson(list: List<WaitingDisconnect>): String = list.joinToString(",", "[", "]") {
    "{\"account\":${escapeJson(it.account)},\"at\":${it.made.at},\"uptime\":${it.made.uptime},\"boot\":${it.made.boot},\"autoClock\":${it.made.autoClock},\"history\":${escapeJson(it.history.name)}," +
        "\"hides\":${it.hides},\"tam\":${it.tam},\"remove\":${it.remove},\"route\":${escapeJson(it.route)}}"
}

internal fun parseWaitingDisconnects(text: String?): List<WaitingDisconnect> {
    if (text.isNullOrBlank()) return emptyList()
    val list = runCatching { parseJson(text) as? JsonValue.Arr }.getOrNull() ?: return emptyList()
    return list.items.mapNotNull { item ->
        val entry = item as? JsonValue.Obj ?: return@mapNotNull null
        val history = UnlinkHistory.entries.firstOrNull { it.name == entry.string("history") } ?: return@mapNotNull null
        WaitingDisconnect(
            account = entry.string("account").orEmpty(),
            made = UserAction(entry.double("at")?.toLong() ?: 0L, entry.double("uptime")?.toLong() ?: 0L, entry.double("boot")?.toInt() ?: 0, entry.bool("autoClock") != false),
            history = history,
            hides = entry.bool("hides") == true,
            tam = entry.bool("tam") == true,
            remove = entry.bool("remove") == true,
            route = entry.string("route").orEmpty(),
        )
    }
}

/** What the settings screen says about disconnects the server has not confirmed. */
enum class DisconnectNotice {
    NONE,
    /** Sent again until the server answers. */
    WAITING,
    /** The FaNotes account it belongs to is signed out: it can be sent after the next sign-in there. */
    NEEDS_ACCOUNT,
    /** The school was connected again since, on another device: it stays. */
    CONNECTED_AGAIN,
}

private const val DISCONNECT_WORK = "kanti-disconnect"

/** Sends a waiting disconnect as soon as the network allows, also with the app closed. */
internal fun enqueueDisconnectResend(context: Context) {
    val request = OneTimeWorkRequestBuilder<DisconnectWorker>()
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .setInitialDelay(30, TimeUnit.SECONDS)
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
        .build()
    runCatching { WorkManager.getInstance(context).enqueueUniqueWork(DISCONNECT_WORK, ExistingWorkPolicy.KEEP, request) }
}

class DisconnectWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as? CompanionApplication ?: return Result.success()
        app.graph.awaitBoot()
        return if (app.graph.sendWaitingDisconnects()) Result.success() else Result.retry()
    }
}
