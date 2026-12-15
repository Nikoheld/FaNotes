package ch.fasrv.fanotes.schulnetz

/*
 * When Kanti+ refreshes. The fast path for news is the server: it reads Schulnetz every few minutes
 * on school days and pushes a high-priority FCM message as soon as something changed. The phone
 * therefore never polls Schulnetz in a loop. It refreshes when the user opens or returns to the app
 * (cheap: the server's change feed and snapshot), reads Schulnetz itself only when the server copy
 * is old or the app has not read for a while, and keeps one periodic WorkManager check as a fallback
 * for a missed push.
 */

/** A foreground sync is skipped when a successful one finished this recently. */
const val FOREGROUND_DEBOUNCE_MS = 30_000L

/** The server's copy is fresh enough to show when it is younger than this. */
const val SERVER_FRESH_MS = 10 * 60_000L

/**
 * The app reads Schulnetz itself on opening at most this often while the server copy is fresh. The server reads
 * the same pages every few minutes, so the phone's own read is only a safety net: each one loads nine pages in a
 * hidden browser and the whole school year's timetable (2.3 MB), which costs far more battery than it brings.
 */
const val OWN_READ_EVERY_MS = 6 * 3_600_000L

/** Without a server link the app is the only reader; it reads at most this often on opening. */
const val LOCAL_READ_EVERY_MS = 60_000L

/** True when opening or returning to the app should sync now. */
fun foregroundSyncDue(lastSuccessAt: Long, now: Long, inFlight: Boolean): Boolean {
    if (inFlight) return false
    if (lastSuccessAt <= 0L || now < lastSuccessAt) return true
    return now - lastSuccessAt >= FOREGROUND_DEBOUNCE_MS
}

/**
 * True when the app should also read Schulnetz itself after taking the server's copy: there is no
 * server link, the server has not read recently (or needs a new sign-in), or the app's own read is
 * old. [serverFetchedAt] is the server snapshot's read time (0 when unknown).
 */
fun ownReadDue(serverLinked: Boolean, serverFetchedAt: Long, serverNeedsReauth: Boolean, lastOwnReadAt: Long, now: Long): Boolean {
    if (!serverLinked) return lastOwnReadAt <= 0L || now - lastOwnReadAt >= LOCAL_READ_EVERY_MS || now < lastOwnReadAt
    if (serverNeedsReauth) return true
    if (serverFetchedAt <= 0L || now - serverFetchedAt >= SERVER_FRESH_MS) return true
    return lastOwnReadAt <= 0L || now - lastOwnReadAt >= OWN_READ_EVERY_MS || now < lastOwnReadAt
}

/**
 * True when a pull-to-refresh should ask the server to read Schulnetz now (POST /refresh) instead of
 * running the phone's own, slower read inside the spinner: the server is linked, the connection is
 * Schulnetz and the server's own sign-in works.
 */
fun serverReadFirst(serverLinked: Boolean, serverNeedsReauth: Boolean, schulnetz: Boolean): Boolean =
    serverLinked && schulnetz && !serverNeedsReauth

/**
 * True when the server snapshot must be fetched: the change feed's revision ([statusRevision]) differs
 * from the one already pulled ([pulledRevision]), or either is unknown (not > 0).
 */
fun serverSnapshotNeeded(statusRevision: Long, pulledRevision: Long): Boolean =
    !(statusRevision > 0L && pulledRevision > 0L && statusRevision == pulledRevision)

/**
 * True when the phone's own read has to run inside the spinner: without a server link, with a signed-out
 * server, or when the server copy is unknown or older than [SERVER_FRESH_MS]. The periodic
 * [OWN_READ_EVERY_MS] reason alone is not urgent; it may run after the spinner stopped.
 */
fun ownReadUrgent(serverLinked: Boolean, serverFetchedAt: Long, serverNeedsReauth: Boolean, now: Long): Boolean =
    !serverLinked || serverNeedsReauth || serverFetchedAt <= 0L || now - serverFetchedAt >= SERVER_FRESH_MS

/** "Hintergrund-Aktualisierung" in the notification settings. */
enum class BackgroundMode(val wire: String) {
    NORMAL("normal"),
    SAVER("saver");

    companion object {
        fun of(raw: String?): BackgroundMode = entries.firstOrNull { it.wire == raw } ?: NORMAL
    }
}

/**
 * Minutes between the periodic background checks (WorkManager's minimum is 15). Each check asks the
 * server for its change feed only; it never reads Schulnetz. With push working the check only catches
 * a missed push, so it is very rare; without push it is the only way news arrives. [pushReady] is false
 * too after a check found news no push had brought (see the app's pushTrusted), until the next push arrives.
 */
fun backgroundCheckMinutes(mode: BackgroundMode, pushReady: Boolean): Long = when (mode) {
    BackgroundMode.NORMAL -> if (pushReady) 240L else 30L
    BackgroundMode.SAVER -> if (pushReady) 480L else 120L
}

/** Flex window: WorkManager may run the check anywhere in the last part of the period, batched with other jobs. */
fun backgroundFlexMinutes(intervalMinutes: Long): Long = (intervalMinutes / 4).coerceIn(5L, 60L)

/** Checks per day at most, for the battery budget. */
fun backgroundChecksPerDay(mode: BackgroundMode, pushReady: Boolean): Int = (24 * 60 / backgroundCheckMinutes(mode, pushReady)).toInt()

/**
 * Notices already shown, by stable change id. The server push and the app's own read produce the
 * same id for the same school change, so whichever arrives second is dropped. Keeps the newest [cap].
 */
class NoticeLedger(seen: Iterable<String> = emptyList(), private val cap: Int = 2000) {
    private val ids = LinkedHashSet<String>().apply { addAll(seen) }

    /** True the first time [id] is seen. */
    fun firstTime(id: String): Boolean {
        if (id.isBlank() || id in ids) return false
        ids.add(id)
        while (ids.size > cap) ids.remove(ids.first())
        return true
    }

    fun ids(): List<String> = ids.toList()
}
