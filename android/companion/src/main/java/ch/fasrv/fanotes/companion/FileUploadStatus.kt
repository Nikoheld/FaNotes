package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.sync.FileSyncProblem
import ch.fasrv.fanotes.sync.FileSyncStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * The files the user added and has not seen reach the server yet. What happens to each one comes from the sync engine
 * ([ch.fasrv.fanotes.sync.SyncEngine.fileSyncStatuses]: waiting, uploading with bytes, done once the server confirmed
 * exactly that version, failed with the reason); this class only keeps the watched paths, keeps them through a restart
 * ([persist]), hides "uploaded" after [doneShownMs] and lets a file that is gone (renamed, deleted) go. [clear] forgets
 * every path (sign-out, another account), so no file name outlives its account.
 *
 * All timing is coroutine delays, no clock reads, and there is no polling: the engine's flow moves with every change.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class UploadWatch(
    statuses: (Set<String>) -> Flow<Map<String, FileSyncStatus>>,
    private val scope: CoroutineScope,
    initial: Set<String> = emptySet(),
    persist: (Set<String>) -> Unit = {},
    private val doneShownMs: Long = DONE_SHOWN_MS,
    private val onRetry: () -> Unit = {},
) {
    private val paths = MutableStateFlow(initial)
    private val _states = MutableStateFlow<Map<String, FileSyncStatus>>(emptyMap())

    /** The status of every watched file, by path. A path leaves a moment after "uploaded", or when its file is gone. */
    val states: StateFlow<Map<String, FileSyncStatus>> = _states
    private val doneTimers = java.util.concurrent.ConcurrentHashMap<String, Job>()

    init {
        scope.launch { paths.collect { persist(it) } }
        scope.launch {
            paths.flatMapLatest { set -> if (set.isEmpty()) flowOf(emptyMap()) else statuses(set) }.collect { map -> apply(map) }
        }
    }

    fun add(added: Collection<String>) {
        if (added.isNotEmpty()) paths.update { it + added }
    }

    fun clear() {
        doneTimers.values.forEach { it.cancel() }
        doneTimers.clear()
        paths.value = emptySet()
        _states.value = emptyMap()
    }

    fun retry() = onRetry()

    private fun apply(map: Map<String, FileSyncStatus>) {
        val watched = paths.value
        val shown = LinkedHashMap<String, FileSyncStatus>()
        for ((path, status) in map) {
            if (path !in watched) continue
            when {
                status is FileSyncStatus.Failed && status.problem == FileSyncProblem.MISSING -> paths.update { it - path }
                status is FileSyncStatus.Done -> {
                    shown[path] = status
                    if (doneTimers[path]?.isActive != true) {
                        doneTimers[path] = scope.launch {
                            delay(doneShownMs)
                            paths.update { it - path }
                        }
                    }
                }
                else -> {
                    doneTimers.remove(path)?.cancel()
                    shown[path] = status
                }
            }
        }
        _states.value = shown
    }

    companion object {
        const val DONE_SHOWN_MS = 8_000L
    }
}

private const val UPLOAD_WATCH_PREFS = "kanti-upload-watch"
private const val UPLOAD_WATCH_KEY = "paths"
private const val UPLOAD_WATCH_ACCOUNT = "account"

/**
 * The watch the app uses. The unsettled paths are kept in app storage with the account they belong to, and dropped when
 * that account signs out or another one signs in (a sign-out is only a null account seen after a real one: the account
 * is still loading when the process starts).
 */
internal fun createUploadWatch(graph: CompanionGraph, context: android.content.Context, retry: () -> Unit): UploadWatch {
    val store = context.getSharedPreferences(UPLOAD_WATCH_PREFS, android.content.Context.MODE_PRIVATE)
    val storedAccount = store.getString(UPLOAD_WATCH_ACCOUNT, null)
    val watch = UploadWatch(
        statuses = { set -> graph.engine.fileSyncStatuses(set) },
        scope = graph.scope,
        initial = if (storedAccount == null) emptySet() else store.getStringSet(UPLOAD_WATCH_KEY, emptySet()).orEmpty().toSet(),
        persist = { paths ->
            val account = graph.engine.state.value.account?.accountId ?: storedAccount
            store.edit().putStringSet(UPLOAD_WATCH_KEY, paths).apply { if (paths.isEmpty()) remove(UPLOAD_WATCH_ACCOUNT) else putString(UPLOAD_WATCH_ACCOUNT, account) }.apply()
        },
        onRetry = retry,
    )
    graph.scope.launch {
        var seen: String? = null
        graph.engine.state.collect { sync ->
            val account = sync.account?.accountId
            val other = account != null && storedAccount != null && account != storedAccount && seen == null
            val signedOut = account == null && seen != null
            if (other || signedOut || (account != null && seen != null && account != seen)) watch.clear()
            if (account != null) seen = account
        }
    }
    return watch
}
