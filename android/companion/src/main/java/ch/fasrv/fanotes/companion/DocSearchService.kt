package ch.fasrv.fanotes.companion

import android.content.Context
import android.os.BatteryManager
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import ch.fasrv.fanotes.vault.VaultEntry
import ch.fasrv.fanotes.vault.VaultNode
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

data class DocSearchStatus(
    val enabled: Boolean = false,
    val ready: Boolean = false,
    val running: Boolean = false,
    val paused: Boolean = false,
    val progress: DocProgress = DocProgress(0, 0),
    val stats: DocIndexStats = DocIndexStats(0, 0, 0, 0, 0, 0),
    val ocrAvailable: Boolean = true,
    val textLayer: Boolean = false,
    /** Documents the last pass did not reach (it stopped early); they are read in the background. */
    val remaining: Int = 0,
)

/** Battery state for the OCR tier. */
data class PowerState(val charging: Boolean, val batteryLow: Boolean, val powerSave: Boolean)

/** What the index needs from the app; tests supply their own. */
interface DocIndexHost {
    /** The signed-in FaNotes account, or null. */
    fun accountId(): String?
    val inForeground: Boolean
    /** One walk of the vault and the notes the library shows. */
    fun scan(): Pair<List<VaultEntry>, List<VaultNode>>
    fun readText(path: String): String?
    fun noteTitle(node: VaultNode): String
    /** Whether the PDF at [path], beside a text note of its name, shows no handwriting (FANOTE_FORMAT.md 11.6). */
    fun inkNotShown(path: String): Boolean = false
    /** The files the sync still waits for. */
    fun awaited(): Collection<String> = emptyList()
    fun extractor(ocr: () -> OcrEngine?): DocExtractor
    fun openOcr(): OcrEngine?
    fun power(): PowerState
    /** A sync cycle is running: a foreground pass waits for it (bounded). */
    fun syncBusy(): Boolean
}

class GraphDocIndexHost(private val context: Context, private val graph: CompanionGraph) : DocIndexHost {
    override fun accountId() = graph.engine.state.value.account?.accountId
    override val inForeground get() = graph.inForeground
    override fun scan() = graph.vault.walkFiles() to flattenNotes(graph.store.tree())
    override fun readText(path: String) = graph.vault.read(path)?.decodeToString()
    override fun noteTitle(node: VaultNode) = ch.fasrv.fanotes.vault.displayNoteTitle(node.name, t(R.string.untitled_note))
    override fun inkNotShown(path: String) = ch.fasrv.fanotes.vault.pdfInkHeld(graph.vault, path, graph.engine.awaitedPaths()) != null
    override fun awaited() = graph.engine.awaitedPaths()
    override fun extractor(ocr: () -> OcrEngine?): DocExtractor = KantiDocExtractor(graph, ocr)
    override fun openOcr(): OcrEngine? = TesseractOcr.open(context)
    override fun power() = androidPower(context)
    override fun syncBusy() = graph.engine.state.value.status == ch.fasrv.fanotes.sync.SyncStatus.SYNCING
}

/** Charging, battery at 15 % or less (and not charging), battery saver. */
fun androidPower(context: Context): PowerState {
    val battery = context.getSystemService(BatteryManager::class.java)
    val charging = runCatching { battery?.isCharging == true }.getOrDefault(false)
    val level = runCatching { battery?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: 100 }.getOrDefault(100)
    val saver = runCatching { context.getSystemService(PowerManager::class.java)?.isPowerSaveMode == true }.getOrDefault(false)
    return PowerState(charging, !charging && level in 0..15, saver)
}

/** When the expensive text-recognition tier may run. */
enum class OcrPolicy {
    /** Never in this pass. */
    Never,
    /** Background: only while charging (and never on low battery or battery saver). */
    Charging,
    /** In the app: only while the document-search page is open, or while charging; never on low battery or battery saver. */
    PageOpen,
}

/** The result of one pass, for the worker's follow-up decision. */
data class PassOutcome(val ran: Boolean, val cancelled: Boolean, val remaining: Int, val ocrWaiting: Int, val progressed: Boolean) {
    companion object { val NONE = PassOutcome(false, false, 0, 0, false) }
}

/**
 * Owns the per-account index. Passes run on one background-priority thread, one at a time (the [lock]); a search
 * never waits for a pass (WAL, its own connection) and never sees another account's index.
 *
 * Triggers: the app's start (late, after first paint and sync), the library, the search page, vault changes from
 * sync and local edits ([onVaultChanged]: in the app a pass soon, in the background a debounced WorkManager run), a
 * periodic catch-up job, and sign-in (first build). A pass walks the vault only when something may have changed;
 * unchanged notes are not read (fingerprints, and worksheet ids cached by stamp in the index).
 *
 * Two tiers: cheap text first for every document, newest first; text recognition afterwards, only under good
 * conditions ([OcrPolicy]), resumable per page. Signing out deletes every index on the device.
 */
class DocSearchService(
    private val context: Context,
    private val host: DocIndexHost,
    private val scope: CoroutineScope,
    private val openDb: (File) -> IndexDb = { AndroidIndexDb(it) },
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
    private val firstPassDelayMs: Long = FIRST_PASS_DELAY_MS,
) {
    val status = MutableStateFlow(DocSearchStatus(paused = prefs().getBoolean(PAUSED, false), textLayer = runCatching { pdfTextLayerAvailable() }.getOrDefault(false)))
    private val dispatcher = Executors.newSingleThreadExecutor { runnable ->
        Thread({ Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND); runnable.run() }, "kanti-doc-index")
    }.asCoroutineDispatcher()
    private val lock = Mutex()

    private class Opened(val key: String, val db: IndexDb, val index: DocIndex)
    @Volatile private var opened: Opened? = null
    /** Set while a sign-out wipe is pending, so a running pass stops at the next page and a search returns nothing. */
    @Volatile private var forgetting = false
    private var ocrEngine: OcrEngine? = null
    private var ocrTried = false
    private var job: Job? = null
    @Volatile private var again = false
    @Volatile private var forceNext = false
    @Volatile private var pageOpen = false
    private val createdAt = elapsed()
    @Volatile private var lastWalkAt = Long.MIN_VALUE / 2

    /** Bumped by every vault change; [cleanSeq] is the value the last complete cheap pass started from. */
    private val changeSeq = AtomicLong(1)
    @Volatile private var cleanSeq = 0L
    @Volatile private var lastSources: List<DocSource>? = null
    /** A debounced background run is enqueued and has not started yet: further changes need no new request. */
    private val changeRunPending = AtomicBoolean(false)
    @Volatile private var changeRunAt = 0L

    /** Enqueues the debounced background run unless one from this process is still waiting to start. */
    private fun requestChangeRun(delaySeconds: Long) {
        // A request that never started (cancelled elsewhere, lost) stops blocking new ones after a while.
        if (changeRunPending.get() && elapsed() - changeRunAt > STALE_PENDING_MS) changeRunPending.set(false)
        if (!changeRunPending.compareAndSet(false, true)) return
        changeRunAt = elapsed()
        runCatching { DocIndexWork.changed(context, delaySeconds) }.onFailure { changeRunPending.set(false) }
    }

    private fun cancelWork() {
        changeRunPending.set(false)
        runCatching { DocIndexWork.cancelAll(context) }
    }

    private fun prefs() = context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
    private fun directory() = File(context.noBackupFilesDir, "doc-search").apply { mkdirs() }
    private fun keyFor(accountId: String) = MessageDigest.getInstance("SHA-256").digest(accountId.toByteArray()).joinToString("") { "%02x".format(it) }.take(24)
    private fun accountKey(): String? = host.accountId()?.takeIf { it.isNotBlank() }?.let(::keyFor)
    private fun built(key: String) = prefs().getString(BUILT, null) == key

    /** Caller holds [lock]: the index for the signed-in account, or null without one. Other accounts' indexes are deleted. */
    private fun openLocked(): Opened? {
        val key = accountKey()
        if (key == null) { if (opened != null || directory().listFiles()?.isNotEmpty() == true) wipeLocked(); return null }
        opened?.let { if (it.key == key) return it }
        closeIndex()
        directory().listFiles()?.filter { !it.name.startsWith(key) }?.forEach { it.delete() }
        val file = File(directory(), "$key.db")
        fun open(): Opened {
            val db = openDb(file)
            return try { Opened(key, db, DocIndex(db)) } catch (error: Exception) { runCatching { db.close() }; throw error }
        }
        val handle = try { open() } catch (error: Exception) {
            // A damaged index is rebuilt (database, WAL and shared memory files); it only holds text derived from the vault.
            directory().listFiles()?.filter { it.name.startsWith(key) }?.forEach { it.delete() }
            open()
        }
        opened = handle
        cleanSeq = 0
        lastSources = null
        status.value = status.value.copy(enabled = true, ready = built(key), stats = runCatching { handle.index.stats() }.getOrDefault(status.value.stats))
        return handle
    }

    private fun closeIndex() { val old = opened; opened = null; runCatching { old?.db?.close() } }

    /** Caller holds [lock]: closes the database and deletes every index file. */
    private fun wipeLocked() {
        closeIndex()
        directory().listFiles()?.forEach { it.delete() }
        prefs().edit().remove(BUILT).apply()
        cleanSeq = 0
        lastSources = null
        status.value = status.value.copy(enabled = false, ready = false, running = false, remaining = 0, stats = DocIndexStats(0, 0, 0, 0, 0, 0))
    }

    /**
     * Removes all indexed text from the device (sign-out, no account). In-process and WorkManager passes are stopped
     * first; the files go once the pass has released the database, so nothing writes to a closed or deleted one.
     */
    fun forgetAll() {
        forgetting = true
        job?.cancel()
        cancelWork()
        status.value = status.value.copy(enabled = false, ready = false, running = false)
        scope.launch(dispatcher) { lock.withLock { wipeLocked(); releaseOcr(); forgetting = false } }
    }

    private fun ocr(): OcrEngine? {
        if (!ocrTried) { ocrTried = true; ocrEngine = host.openOcr(); status.value = status.value.copy(ocrAvailable = ocrEngine != null) }
        return ocrEngine
    }

    /** The model takes tens of MB: it is closed after every OCR tier. */
    private fun releaseOcr() { runCatching { ocrEngine?.close() }; ocrEngine = null; ocrTried = false }

    /** Documents the Notes library shows, with worksheet ids from the index's cache (only changed notes are read). */
    private fun sources(index: DocIndex): List<DocSource> {
        val (files, notes) = host.scan()
        val cache = index.sourceCache()
        val changed = HashMap<String, SourceCacheEntry>()
        val list = docSources(files, notes, host::noteTitle, host::inkNotShown, awaited = host.awaited(), worksheetIds = { path, stamp ->
            cache[path]?.takeIf { it.stamp == stamp }?.worksheets
                ?: worksheetIdsIn(host.readText(path).orEmpty()).also { changed[path] = SourceCacheEntry(stamp, it) }
        })
        val live = HashSet<String>(notes.size * 2).apply { notes.forEach { add(it.path) } }
        index.updateSourceCache(changed, cache.keys.filter { it !in live })
        return list
    }

    /**
     * The vault changed (sync wrote or deleted [paths], or a local edit when null). In the app a pass follows soon;
     * in the background one debounced WorkManager run collects a whole burst of changes.
     */
    fun onVaultChanged(paths: Collection<String>? = null) {
        if (paths != null && paths.none(::docIndexRelevant)) return
        changeSeq.incrementAndGet()
        if (status.value.paused || forgetting || host.accountId().isNullOrBlank()) return
        if (host.inForeground) request(force = false) else requestChangeRun(DocIndexWork.CHANGE_DELAY_S)
    }

    /**
     * Asks for a pass in the app. [force] walks the vault even when no change was reported (app start, search page);
     * otherwise a pass with nothing changed costs nothing, and walks are at most every [SOFT_INTERVAL_MS].
     */
    @Synchronized
    fun request(force: Boolean = true) {
        if (status.value.paused) return
        if (force) forceNext = true
        if (job?.isActive == true) { again = true; return }
        job = scope.launch(dispatcher) {
            // Not during the app's first seconds: first paint and the first sync come first.
            delay(maxOf(REQUEST_DEBOUNCE_MS, firstPassDelayMs - (elapsed() - createdAt)))
            var waited = 0L
            while (host.syncBusy() && waited < SYNC_WAIT_MS) { delay(1_000); waited += 1_000 }
            do {
                again = false
                // Reported changes walk the vault at most every SOFT_INTERVAL_MS; a forced request cuts the wait short.
                while (!forceNext && elapsed() - lastWalkAt < SOFT_INTERVAL_MS && changeSeq.get() != cleanSeq) delay(500)
                val force = forceNext
                forceNext = false
                runPass(null, force, OcrPolicy.PageOpen)
            } while (again && !status.value.paused && host.inForeground)
        }
    }

    /** The document-search page is open: text recognition may run in the app (battery permitting). */
    fun setPageOpen(open: Boolean) {
        pageOpen = open
        if (open) request(force = true)
    }

    private fun ocrAllowed(policy: OcrPolicy): Boolean {
        if (policy == OcrPolicy.Never) return false
        val power = runCatching { host.power() }.getOrDefault(PowerState(false, true, true))
        if (power.batteryLow || power.powerSave) return false
        return when (policy) {
            OcrPolicy.Charging -> power.charging
            OcrPolicy.PageOpen -> pageOpen && host.inForeground
            OcrPolicy.Never -> false
        }
    }

    /**
     * One pass: the cheap tier (skipped when nothing changed since the last complete one, unless [force]), then the
     * OCR tier when [policy] allows. [deadline] (elapsed ms) bounds a background run.
     */
    suspend fun runPass(deadline: Long?, force: Boolean = true, policy: OcrPolicy = OcrPolicy.Never): PassOutcome = withContext(dispatcher) {
        lock.withLock {
            if (forgetting) return@withLock PassOutcome.NONE
            val handle = openLocked() ?: return@withLock PassOutcome.NONE
            val index = handle.index
            val keepGoing = { !forgetting && !status.value.paused && (deadline == null || elapsed() < deadline) && opened === handle }
            var reportedAt = elapsed() - 1_000
            val report = { progress: DocProgress ->
                // At most four updates a second reach the UI.
                val now = elapsed()
                if (now - reportedAt >= 250 || progress.done >= progress.total) { reportedAt = now; status.value = status.value.copy(progress = progress) }
            }
            // Shown as running only when there is work: a pass with nothing to do leaves the status alone.
            val busy = { status.value = status.value.copy(running = true, progress = DocProgress(0, 0)) }
            var cancelled = false
            var remaining = 0
            var progressed = false
            try {
                val seq = changeSeq.get()
                var sources = lastSources
                if (force || seq != cleanSeq || sources == null) {
                    busy()
                    sources = sources(index)
                    lastWalkAt = elapsed()
                    lastSources = sources
                    val cheap = DocIndexRunner(index, host.extractor { ocr() }).run(sources, keepGoing, report)
                    cancelled = cheap.cancelled
                    remaining = cheap.remaining
                    progressed = cheap.pages > 0 || cheap.removed > 0 || cheap.indexed > 0 || cheap.failed > 0
                    if (!cheap.cancelled) {
                        cleanSeq = seq
                        if (!built(handle.key)) prefs().edit().putString(BUILT, handle.key).apply()
                        status.value = status.value.copy(ready = true)
                    }
                }
                if (!cancelled && ocrAllowed(policy) && index.stats().ocrWaiting > 0) {
                    busy()
                    try {
                        val ocrRun = DocIndexRunner(index, host.extractor { ocr() }).recognizeDeferred(sources, { keepGoing() && ocrAllowed(policy) }, report)
                        progressed = progressed || ocrRun.pages > 0
                        cancelled = ocrRun.cancelled
                    } finally { releaseOcr() }
                }
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                // A broken pass must never take the app down; the next pass starts over.
                ch.fasrv.fanotes.schulnetz.DiagnosticTrace.record("docsearch", "pass", 0, "error", error.javaClass.simpleName)
                cancelled = true
            } finally {
                val stats = if (opened === handle) runCatching { index.stats() }.getOrDefault(status.value.stats) else status.value.stats
                status.value = status.value.copy(running = false, stats = stats, remaining = if (opened === handle) remaining else 0)
            }
            val waiting = status.value.stats.ocrWaiting
            if (waiting > 0 && !status.value.paused && !forgetting && opened === handle) runCatching { DocIndexWork.scheduleOcr(context) }
            PassOutcome(true, cancelled, remaining, waiting, progressed)
        }
    }

    /**
     * A WorkManager run ([DocIndexWork]): one bounded pass. True when a follow-up run should continue right after
     * (work left and this run moved it on; never a chain of runs that do nothing).
     */
    suspend fun runBackground(kind: String, deadline: Long): Boolean {
        if (kind == DocIndexWork.KIND_CHANGES) changeRunPending.set(false)
        if (status.value.paused) return false
        val outcome = runPass(deadline, force = kind == DocIndexWork.KIND_PERIODIC, policy = OcrPolicy.Charging)
        // Signed out during the pass: the wipe may already be done (forgetting is false again), so ask for the account too.
        if (!outcome.ran || status.value.paused || forgetting || host.accountId().isNullOrBlank()) return false
        val more = if (kind == DocIndexWork.KIND_OCR) outcome.ocrWaiting > 0 else outcome.remaining > 0
        return more && outcome.progressed
    }

    /** Sign-in state seen by the app (see [NotesSyncWork.action] for why only a seen sign-out cancels). */
    fun onAccount(signedIn: Boolean, seenSignedIn: Boolean) {
        if (signedIn) {
            if (status.value.paused) return
            runCatching { DocIndexWork.schedulePeriodic(context) }
            // First enable: build in the background right away, without waiting for the search page.
            val key = accountKey()
            if (key != null && !built(key)) runCatching { DocIndexWork.startNow(context) }
        } else if (seenSignedIn) {
            cancelWork()
        }
    }

    /** Searches what is indexed (also a partial index) without waiting for a running pass. */
    suspend fun search(query: String, limit: Int = 50): List<DocHit> = withContext(Dispatchers.IO) {
        val parsed = parseDocQuery(query)
        if (parsed.isEmpty) return@withContext emptyList()
        val handle = readable() ?: return@withContext emptyList()
        val hits = try { handle.index.search(parsed, limit) } catch (error: Exception) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            emptyList() // closed by a sign-out under our feet
        }
        // An index closed or replaced meanwhile (sign-out, other account) never answers.
        if (opened !== handle || forgetting || handle.key != accountKey()) emptyList() else hits
    }

    /** The open index of the signed-in account; opens it (under the lock) only when it is not open yet. */
    private suspend fun readable(): Opened? {
        if (forgetting) return null
        val key = accountKey() ?: return null
        opened?.let { if (it.key == key) return it }
        return withContext(dispatcher) { lock.withLock { if (forgetting) null else openLocked() } }
    }

    suspend fun problems(): List<Pair<DocRecord, List<PageEntry>>> = withContext(Dispatchers.IO) {
        val handle = readable() ?: return@withContext emptyList()
        runCatching { handle.index.problems() }.getOrDefault(emptyList())
    }

    fun setPaused(paused: Boolean) {
        prefs().edit().putBoolean(PAUSED, paused).apply()
        status.value = status.value.copy(paused = paused)
        if (paused) {
            job?.cancel()
            cancelWork()
        } else {
            if (!host.accountId().isNullOrBlank()) runCatching { DocIndexWork.schedulePeriodic(context) }
            request()
        }
    }

    /** Failed documents become due now; unsupported ones are read again too. */
    fun retryFailed() = scope.launch(dispatcher) {
        lock.withLock {
            val index = openLocked()?.index ?: return@withLock
            index.batch {
                index.documents().filter { it.status == DocStatus.Failed || it.status == DocStatus.Unsupported || it.status == DocStatus.Partial }
                    .forEach { index.putRecord(it.copy(fingerprint = "retry", nextRetryAt = 0)) }
            }
        }
        request()
    }

    fun rebuild() = scope.launch(dispatcher) { lock.withLock { wipeLocked() }; request() }

    /** The app left the foreground: stop in-process work; WorkManager continues within its limits when work is left. */
    fun handOff() {
        job?.cancel()
        if (status.value.paused || forgetting || host.accountId().isNullOrBlank()) return
        val dirty = changeSeq.get() != cleanSeq
        if (dirty || status.value.remaining > 0) {
            requestChangeRun(HANDOFF_DELAY_S)
        }
        if (status.value.stats.ocrWaiting > 0) runCatching { DocIndexWork.scheduleOcr(context) }
    }

    companion object {
        const val PAUSED = "doc-index-paused"
        /** The account key whose index finished its first cheap build. */
        const val BUILT = "doc-index-built"
        const val FIRST_PASS_DELAY_MS = 10_000L
        const val REQUEST_DEBOUNCE_MS = 1_500L
        const val SOFT_INTERVAL_MS = 30_000L
        const val SYNC_WAIT_MS = 20_000L
        const val HANDOFF_DELAY_S = 20L
        const val STALE_PENDING_MS = 15 * 60_000L
    }
}

/** Paths whose change can change the index: documents, note companions, worksheets and the desktop's PDF text. */
fun docIndexRelevant(path: String): Boolean {
    if (path.startsWith(".fanotes/")) return path.startsWith(".fanotes/worksheets/") || path.startsWith(".fanotes/pdf-ocr/")
    val lower = path.lowercase()
    return lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".famd") || lower.endsWith(".pdf") || lower.endsWith(".fanote") ||
        !lower.substringAfterLast('/').contains('.')
}
