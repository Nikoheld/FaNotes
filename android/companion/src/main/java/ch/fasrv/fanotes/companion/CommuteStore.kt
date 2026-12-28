package ch.fasrv.fanotes.companion

import android.content.Context
import ch.fasrv.fanotes.commute.CommuteSettings
import ch.fasrv.fanotes.commute.Provider
import ch.fasrv.fanotes.commute.Route
import ch.fasrv.fanotes.commute.RouteBoard
import ch.fasrv.fanotes.commute.commuteBody
import ch.fasrv.fanotes.commute.connectionsPath
import ch.fasrv.fanotes.commute.hiddenLabelsChanged
import ch.fasrv.fanotes.commute.parseBoardAnswer
import ch.fasrv.fanotes.commute.parseCommuteState
import ch.fasrv.fanotes.commute.relevantBoard
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File

/** What the screens and the widget show of Pendelstrecken. */
data class CommuteUi(
    /** The routes are known (from the cache or the server). Until then Heute shows nothing rather than an empty-state card. */
    val loaded: Boolean = false,
    val routes: List<Route> = emptyList(),
    val settings: CommuteSettings = CommuteSettings(),
    val provider: Provider = Provider(),
    val boards: List<RouteBoard> = emptyList(),
    /** Wall-clock millis of the last successful board answer; 0 when there is none. */
    val boardAt: Long = 0L,
    val refreshing: Boolean = false,
    /** The last board request failed; the boards shown are older. */
    val failed: Boolean = false,
    /** Routes made before signing in are not in the account yet: its list is neither shown as final nor saved. */
    val moving: Boolean = false,
) {
    fun board(routeId: String): RouteBoard? = boards.firstOrNull { it.routeId == routeId }
    fun relevant(nowMs: Long): RouteBoard? = relevantBoard(routes, boards, nowMs)
}

/**
 * Routes, settings and boards of Pendelstrecken. The server owns them; the phone keeps the last answers
 * in two files so Heute and the widget show something before (or without) a network. Every request runs
 * on the IO dispatcher and one at a time. [auth] names the Kanti+ identity (the shown connection's).
 */
class CommuteStore(
    private val dir: File,
    private val client: SchulnetzClient,
    private val auth: suspend () -> SchoolAuth,
    /** The identity the saved answers belong to ([writeAccount] stores it). */
    private val readAccount: () -> String,
    private val writeAccount: (String?) -> Unit,
    private val onBoard: () -> Unit = {},
    private val clock: () -> Long = System::currentTimeMillis,
    /** True while routes of this phone's own identity still wait to move to [auth]'s account. */
    private val waiting: suspend (SchoolAuth) -> Boolean = { false },
) {
    val state = MutableStateFlow(CommuteUi())
    private val lock = Mutex()
    private val deletions = java.util.concurrent.atomic.AtomicInteger()
    /** Raised by [clearLocal]: an answer asked for before belongs to the school or account that was left. */
    private val cleared = java.util.concurrent.atomic.AtomicInteger()
    private val files = Any()
    /** Counts [routesMoved]; [read] is the count the stored list was asked for at. */
    private val moves = java.util.concurrent.atomic.AtomicInteger()
    @Volatile private var read = 0
    private val outdated get() = read != moves.get()
    private val stateFile get() = File(dir, STATE_FILE)
    private val boardFile get() = File(dir, BOARD_FILE)

    /** Reads the last answers from disk. Safe to call more than once; never touches the network. */
    suspend fun loadCache() = withContext(Dispatchers.IO) {
        if (state.value.loaded) return@withContext
        val since = cleared.get()
        val cached = readCache(dir)
        if (cached.loaded) unlessCleared(since) { state.update { if (it.loaded) it else cached } }
    }

    /**
     * Brings the boards up to date. Routes are fetched first when they are not known yet or [withRoutes] asks.
     * Skipped when the boards are younger than [maxAgeSeconds] and [force] is off. Returns false when the
     * request failed (the older answers stay).
     */
    suspend fun refresh(force: Boolean = false, withRoutes: Boolean = false, maxAgeSeconds: Int = 30): Boolean = lock.withLock {
        val now = clock()
        val current = state.value
        if (!force && !withRoutes && !current.moving && current.loaded && current.boardAt > 0 && now - current.boardAt < maxAgeSeconds * 1000L) return true
        state.update { it.copy(refreshing = true) }
        val since = cleared.get()
        try {
            val session = auth()
            if (held(session, since)) return false
            withContext(Dispatchers.IO) {
                // Also when the list in hand was read as someone else and the phone is not cleared yet.
                if (!state.value.loaded || withRoutes || state.value.moving || outdated || readAccount() != session.accountId) fetchRoutes(session, since)
                val routes = state.value.routes
                if (routes.isEmpty()) {
                    unlessCleared(since) {
                        boardFile.delete()
                        state.update { it.copy(boards = emptyList(), boardAt = 0L, failed = false) }
                    }
                } else {
                    val body = client.commuteBoardRaw(session)
                    val answer = parseBoardAnswer(body) ?: throw java.io.IOException("unreadable board")
                    unlessCleared(since) {
                        writeAtomic(boardFile, body)
                        state.update { it.copy(boards = answer.boards, provider = answer.provider.takeIf { p -> p.name.isNotBlank() } ?: it.provider, boardAt = clock(), failed = false) }
                    }
                }
            }
            onBoard()
            true
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            unlessCleared(since) { state.update { it.copy(failed = true) } }
            false
        } finally {
            state.update { it.copy(refreshing = false) }
        }
    }

    /** Saves the whole list (the server cleans it) and shows the new boards. [delayThreshold] null keeps the saved one. */
    suspend fun save(routes: List<Route>, delayThreshold: Int? = null): Result<Unit> =
        edit({ routes }, delayThreshold) { true }.also { if (it.isSuccess) refresh(force = true) }

    /**
     * [change] applied to the list as it is when it is saved. Nothing is sent once [stillOwner] says the identity
     * changed. Returns once the list is stored; the old boards are gone then, and [refresh] reads the new ones.
     */
    suspend fun edit(change: (List<Route>) -> List<Route>, delayThreshold: Int? = null, stillOwner: () -> Boolean): Result<Unit> = deletions.get().let { since -> lock.withLock {
        try {
            val asked = cleared.get()
            val session = auth()
            // The server keeps the list of an account that has one: saving now would drop the routes still to come.
            check(!held(session, asked)) { t(R.string.commute_routes_moving) }
            withContext(Dispatchers.IO) {
                check(deletions.get() == since && stillOwner()) { t(R.string.commute_school_changed) }
                // Right after a switch the list is not read yet: saving over it would drop the routes the server has.
                if (!state.value.loaded || state.value.moving || outdated || readAccount() != session.accountId) fetchRoutes(session, asked)
                val routes = change(state.value.routes)
                val settings = state.value.settings.let { if (delayThreshold == null) it else it.copy(delayThreshold = delayThreshold) }
                // Cleared meanwhile: the list in hand may be empty or another one's, and saving it would replace this one's.
                check(cleared.get() == asked) { t(R.string.commute_school_changed) }
                val answer = client.saveCommuteRaw(session, commuteBody(routes, settings))
                // Switched while it was on the way: the answer is not this school's list.
                if (!stillOwner()) return@withContext
                unlessCleared(asked) {
                    store(session, answer)
                    boardFile.delete()
                    state.update { it.copy(boards = emptyList(), boardAt = 0L) }
                }
            }
            Result.success(Unit)
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            Result.failure(error)
        }
    } }

    /** The user's data is being deleted: a change still waiting is not sent afterwards, it would bring routes back. */
    fun discardWaiting() { deletions.incrementAndGet() }

    /** This phone's own routes moved into the account: the list is read again before it is shown or saved. */
    fun routesMoved() { moves.incrementAndGet() }

    /** [waiting], saying so in [state]. Not when the routes moved while it was being asked: then the list is read. */
    private suspend fun held(session: SchoolAuth, since: Int): Boolean {
        val before = moves.get()
        if (!waiting(session)) return false
        // Said first and looked second, as [routesMoved] and its caller do the other way round: one of both sees it.
        unlessCleared(since) { state.update { it.copy(moving = true) } }
        return moves.get() == before
    }

    /** Keeps `settings.hiddenLabels` current. Does nothing without routes or when nothing changed. */
    suspend fun syncHiddenLabels(labels: List<String>): Boolean {
        val current = state.value
        if (!current.loaded || current.routes.isEmpty() || !hiddenLabelsChanged(current.settings.hiddenLabels, labels)) return false
        val result = lock.withLock {
            val asked = cleared.get()
            val now = state.value
            if (now.routes.isEmpty() || !hiddenLabelsChanged(now.settings.hiddenLabels, labels)) return@withLock null
            runCatching {
                val session = auth()
                // Cleared for another school while the identity was being read: these routes are not for it.
                // Nor for an identity they were not read as.
                check(state.value.routes == now.routes && cleared.get() == asked && readAccount() == session.accountId)
                check(!waiting(session))
                withContext(Dispatchers.IO) {
                    val answer = client.saveCommuteRaw(session, commuteBody(now.routes, now.settings.copy(hiddenLabels = labels)))
                    unlessCleared(asked) { store(session, answer) }
                }
            }.onFailure { if (it is CancellationException) throw it }
        }
        if (result?.isSuccess == true) refresh(force = true)
        return result?.isSuccess == true
    }

    suspend fun searchStops(query: String): List<ch.fasrv.fanotes.commute.Stop> {
        val session = auth()
        return withContext(Dispatchers.IO) { client.commuteStops(session, query) }
    }

    suspend fun trips(routeId: String, at: String, arrive: Boolean): List<ch.fasrv.fanotes.commute.Trip> {
        val session = auth()
        return withContext(Dispatchers.IO) { client.commuteTrips(session, routeId, at, arrive) }
    }

    /**
     * The connection detail of one trip: every stop, real times, platforms and the vehicle position. Runs on the IO
     * dispatcher itself, so any caller (the screen's main-thread coroutine included) may call it. Throws on a failed request.
     * [back]: the trip is one of the way back of a both-ways route (the server looks there first).
     */
    suspend fun tripDetail(routeId: String, tripId: String, plannedDeparture: String, back: Boolean = false): ch.fasrv.fanotes.commute.TripDetail {
        val session = auth()
        return withContext(Dispatchers.IO) {
            client.commuteTripDetail(session, routeId, tripId, plannedDeparture, back) ?: throw java.io.IOException("unreadable trip detail")
        }
    }

    /** The connection picker's trips from [atIso] for the draft's ends and via stops. Nothing is stored. */
    suspend fun connections(route: Route, atIso: String): List<ch.fasrv.fanotes.commute.Trip> {
        val session = auth()
        val path = connectionsPath(route.from, route.to, route.vias, atIso)
        return withContext(Dispatchers.IO) { client.commuteConnections(session, path) }
    }

    /** Forgets everything on this phone (the server keeps its copy). */
    fun clearLocal() = synchronized(files) {
        cleared.incrementAndGet()
        stateFile.delete(); boardFile.delete()
        writeAccount(null)
        state.value = CommuteUi()
    }

    /** [write], unless the phone was cleared since [since] was read. */
    private fun unlessCleared(since: Int, write: () -> Unit) = synchronized(files) { if (cleared.get() == since) write() }

    /**
     * The list is the server's. What this phone holds is never sent to another identity: a guest's routes move into
     * the account that signs in on the server, and an account's routes stay with it.
     */
    private fun fetchRoutes(session: SchoolAuth, since: Int) {
        val asked = moves.get()
        val body = client.commuteRaw(session)
        unlessCleared(since) {
            store(session, body)
            read = asked
        }
    }

    private fun store(session: SchoolAuth, body: String) {
        val parsed = parseCommuteState(body) ?: throw java.io.IOException("unreadable routes")
        writeAtomic(stateFile, body)
        writeAccount(session.accountId)
        state.update { it.copy(loaded = true, moving = false, routes = parsed.routes, settings = parsed.settings, provider = parsed.provider.takeIf { p -> p.name.isNotBlank() } ?: it.provider) }
    }

    companion object {
        const val STATE_FILE = "commute-state.json"
        const val BOARD_FILE = "commute-board.json"

        /** The last answers on disk (blocking file I/O; call off the main thread). Boards are kept only when their routes still exist. */
        fun readCache(dir: File): CommuteUi {
            val routesBody = runCatching { File(dir, STATE_FILE).takeIf { it.isFile }?.readText() }.getOrNull() ?: return CommuteUi()
            val parsed = parseCommuteState(routesBody) ?: return CommuteUi()
            val boardFile = File(dir, BOARD_FILE)
            val answer = runCatching { boardFile.takeIf { it.isFile }?.readText()?.let(::parseBoardAnswer) }.getOrNull()
            val ids = parsed.routes.map { it.id }.toSet()
            return CommuteUi(
                loaded = true, routes = parsed.routes, settings = parsed.settings, provider = parsed.provider,
                boards = answer?.boards.orEmpty().filter { it.routeId in ids },
                boardAt = if (answer != null) boardFile.lastModified() else 0L,
            )
        }

        private fun writeAtomic(target: File, text: String) {
            target.parentFile?.mkdirs()
            val temp = File(target.parentFile, target.name + ".tmp")
            temp.writeText(text)
            if (!temp.renameTo(target)) { target.writeText(text); temp.delete() }
        }
    }
}
